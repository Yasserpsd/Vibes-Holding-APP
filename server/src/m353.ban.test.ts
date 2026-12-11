import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import type { Me } from './auth/service.js';
import { activeBanOf, BAN_DAYS, BanStore } from './bans/store.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import { DAY_MS } from './riyadh.js';
import { MemoryKV } from './store.js';

// M353 (owner, 2026-12-11): the club's ban. The account stays signed in; while the ban runs the server answers it
// without an active membership (so every members-only gate closes by its own rule) and tells the app why, with the
// end date for the days counter. Only an admin sets or lifts one; the hub's membership is never touched.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PUBLIC_URL: 'https://api.example.test' });
const fetchStub: typeof fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });

/** The mock hub makes every verified account an admin; here only the team's own account is one. */
class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  private readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    if (contact && !contact.email.startsWith('m353.admin@')) return { ...response, contact: { ...contact, is_admin: 0, role: 'member', phone_verified: 1 } };
    const account = (response as unknown as { account?: { email?: string } }).account;
    if (op === 'admin_member' && account && !String(account.email ?? '').startsWith('m353.admin@')) return { ...response, account: { ...account, role: 'member' } } as unknown as HubResponse;
    return response;
  }
}

const kv = new MemoryKV();
let built: BuiltApp;
let app: BuiltApp['app'];
type Person = { token: string; me: Me };
const people = new Map<string, Person>();
const who = (key: string): Person => {
  const found = people.get(key);
  assert.ok(found, `account ${key}`);
  return found;
};

let caller = 0;
const call = (key: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.96.0.${(caller += 1) % 250}`, headers: { authorization: `Bearer ${who(key).token}` } });

async function signUp(key: string, name: string, email: string, phone: string): Promise<void> {
  const registered = await app.inject({ method: 'POST', url: '/api/auth/register', remoteAddress: `10.96.1.${(caller += 1) % 250}`, payload: { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', jobTitle: 'مدير استثمار' } });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await app.inject({ method: 'POST', url: '/api/auth/verify', remoteAddress: `10.96.1.${(caller += 1) % 250}`, payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE } });
  assert.equal(verified.statusCode, 200, verified.body);
  people.set(key, { token: verified.json().token as string, me: verified.json().me as Me });
}

const meOf = async (key: string): Promise<Me> => {
  const response = await call(key, 'GET', '/api/me?fresh=1');
  assert.equal(response.statusCode, 200, response.body);
  return (response.json().me ?? response.json()) as Me;
};
const ban = (by: string, target: string, kind: 'days' | 'permanent' | 'lift', note = '') => call(by, 'POST', `/api/admin/accounts/${who(target).me.id}/ban`, { kind, note, confirm: true });
type Sheet = { ban: { active: { permanent: boolean; until: string | null; by: string; note: string } | null; earlier: number } };
const sheetOf = async (target: string): Promise<Sheet> => (await call('admin', 'GET', `/api/admin/accounts/${who(target).me.id}`)).json() as Sheet;

before(async () => {
  built = await buildApp({ config, kv, hub: new LeveledHub(), fetchImpl: fetchStub });
  app = built.app;
  // The mock hub's first account is the admin; «+member@» makes an account an active member.
  await signUp('admin', 'ناصر العلي', 'm353.admin@gmail.com', '0558329610');
  await signUp('a', 'سلمان الدوسري', 'm353.a+member@gmail.com', '0558329611');
  await signUp('b', 'خالد الشمري', 'm353.b+member@gmail.com', '0558329612');
});

after(async () => {
  await app.close();
});

test('m353: only an admin bans; a 30-day ban closes the membership, keeps the sign-in and tells the app when it ends', async () => {
  const start = await meOf('a');
  assert.equal(start.membership.status, 'active');
  assert.equal(start.ban ?? null, null);

  // A member cannot ban anybody; the admin cannot ban himself.
  assert.equal((await ban('b', 'a', 'days')).statusCode, 403);
  assert.equal((await ban('admin', 'admin', 'days')).statusCode, 403);
  assert.equal((await meOf('a')).membership.status, 'active');

  const before = Date.now();
  const done = await ban('admin', 'a', 'days', 'تواصل غير تجاري مع عضوة');
  assert.equal(done.statusCode, 200, done.body);

  // The very next request of the member: still signed in, no active membership, the ban with its end date.
  const banned = await meOf('a');
  assert.equal(banned.membership.status, 'unactivated');
  assert.equal(banned.ban?.permanent, false);
  const until = Date.parse(banned.ban?.until ?? '');
  assert.ok(until >= before + BAN_DAYS * DAY_MS && until <= Date.now() + BAN_DAYS * DAY_MS, 'thirty days from now');
  // The admin's note and name are the team's: nothing of them is in what the member's app receives.
  const body = (await call('a', 'GET', '/api/me?fresh=1')).body;
  assert.ok(!body.includes('تواصل غير تجاري') && !body.includes('ناصر'), 'the note and the admin stay with the team');

  // A members-only route answers him like an account without a membership; the other member no longer finds him.
  const directory = (await call('a', 'GET', '/api/directory')).json() as { locked: boolean; reason?: string };
  assert.deepEqual([directory.locked, directory.reason], [true, 'membership']);
  const seen = ((await call('b', 'GET', '/api/directory')).json() as { members: { name: string }[] }).members.map((card) => card.name);
  assert.ok(!seen.includes('سلمان الدوسري'), 'a banned member is out of the directory');

  // The team's sheet shows the running ban with its note; the other member is untouched.
  const sheet = await sheetOf('a');
  assert.equal(sheet.ban.active?.note, 'تواصل غير تجاري مع عضوة');
  assert.equal(sheet.ban.earlier, 0);
  assert.equal((await meOf('b')).membership.status, 'active');
});

test('m353: lifting restores the membership at once; a repeat is banned for good; a ban ends by itself after its days', async () => {
  assert.equal((await ban('b', 'a', 'lift')).statusCode, 403);
  assert.equal((await ban('admin', 'a', 'lift')).statusCode, 200);
  const free = await meOf('a');
  assert.equal(free.membership.status, 'active');
  assert.equal(free.ban ?? null, null);
  assert.equal((await ban('admin', 'a', 'lift')).statusCode, 409);
  const seen = ((await call('b', 'GET', '/api/directory')).json() as { members: { name: string }[] }).members.map((card) => card.name);
  assert.ok(seen.includes('سلمان الدوسري'), 'back in the directory');

  // The repeat: permanent, no end date; the sheet counts the earlier one.
  assert.equal((await ban('admin', 'a', 'permanent')).statusCode, 200);
  const forever = await meOf('a');
  assert.deepEqual([forever.membership.status, forever.ban?.permanent, forever.ban?.until], ['unactivated', true, null]);
  const sheet = await sheetOf('a');
  assert.deepEqual([sheet.ban.active?.permanent, sheet.ban.earlier], [true, 1]);
  assert.equal((await ban('admin', 'a', 'lift')).statusCode, 200);

  // Thirty-one days after it began a 30-day ban closes nothing any more, with no admin action.
  const store = new BanStore(kv);
  const id = who('b').me.id;
  await store.ban({ contactId: id, name: 'خالد الشمري', kind: 'days', note: '', by: 'test' }, Date.now() - 31 * DAY_MS);
  assert.equal(activeBanOf(id), null);
  await store.ban({ contactId: id, name: 'خالد الشمري', kind: 'days', note: '', by: 'test' }, Date.now() - 29 * DAY_MS);
  assert.equal(activeBanOf(id)?.permanent, false);
  await store.lift(id, 'test');
  assert.equal(activeBanOf(id), null);
});
