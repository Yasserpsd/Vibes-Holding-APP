import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, mock, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { SessionStore } from './auth/sessions.js';
import { loadConfig } from './config.js';
import { activityMs } from './dashboard/service.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { LogMailer } from './mail/mailer.js';
import { MemoryKV } from './store.js';

// M347 (owner, 2026-12-10): (4) the members LIST «آخر نشاط» says what the member sheet says (M336: the app's real
// last activity, the later of it and the last sign-in) and is ordered by it — from ONE read of the sessions, never a
// read per row. And (1), end to end: a refusal for an unpaid balance reaches the management's mail and the admins'
// phones, and the dashboard's notice route answers `refused`.

/** Counts what the list costs: whole-store searches, and reads of the per-account session lists. */
class CountingKV extends MemoryKV {
  searches = 0;
  indexReads = 0;
  override async textSearch(needle: string): Promise<string[]> {
    this.searches += 1;
    return super.textSearch(needle);
  }
  override async get<T>(key: string): Promise<T | null> {
    if (key.startsWith('session:index:')) this.indexReads += 1;
    return super.get<T>(key);
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 2026-12-10 12:00 in Riyadh: by day, so nothing here waits for a morning. */
const NOON = Date.parse('2026-12-10T09:00:00Z');

const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'management-m347@gmail.com', WHATSAPP_TOKEN: 'test-token-not-a-real-one-347m', WHATSAPP_PHONE_ID: '100347', WHATSAPP_WABA_ID: '200347' });

type PushMessage = { to: string; title: string; body: string };
const pushed: PushMessage[] = [];
/** Meta refuses every message for the unpaid balance once `meta.balance` is set. */
const meta = { balance: false, sends: 0 };
const fetchStub: typeof fetch = async (input, init) => {
  const url = String(input);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (url === 'https://exp.host/--/api/v2/push/send') {
    const messages = JSON.parse(String(init?.body)) as PushMessage[];
    pushed.push(...messages);
    return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
  }
  if (!url.startsWith('https://graph.facebook.com/')) return json({});
  if (url.includes('/message_templates')) {
    const name = new URL(url).searchParams.get('name') ?? '';
    return json({ data: ['ar', 'en'].map((language) => ({ name, language, status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: '{{1}}' }] })) });
  }
  meta.sends += 1;
  if (meta.balance) return json({ error: { message: '(#131042) Business eligibility payment issue', code: 131042 } }, 400);
  return json({ messages: [{ id: `wamid.m347m-${meta.sends}` }] });
};

const kv = new CountingKV();
// The seeded club dates its sign-ins from the clock it is built under: the test's fixed clock, not the hour the suite runs.
mock.timers.enable({ apis: ['Date'], now: NOON });
const hub = new MockHubClient({ seed: true });
const mailer = new LogMailer();
let built: BuiltApp;
let app: BuiltApp['app'];
type Account = { token: string; id: number };
let admin: Account;
let old: Account;
let fresh: Account;
let signedOut: Account;

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown> | undefined, token?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), headers: bearer(token) });
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function signUp(name: string, email: string, phone: string): Promise<Account> {
  const registered = await send('POST', '/api/auth/register', { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', bio: 'حساب اختبار آخر نشاط في قائمة الأعضاء.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

const sessionKey = (token: string) => `session:${createHash('sha256').update(token).digest('hex')}`;
/** As if the app's last request with this session came `ago` before now. */
async function lastSeen(account: Account, ago: number): Promise<string> {
  const record = await kv.get<{ lastSeenAt: string }>(sessionKey(account.token));
  assert.ok(record, 'the session is stored');
  const at = new Date(Date.now() - ago).toISOString();
  await kv.set(sessionKey(account.token), { ...record, lastSeenAt: at });
  return at;
}
/** The hub's own «last sign-in» of an account. */
const lastLogin = (account: Account, ago: number) => {
  (hub as unknown as { state: { contacts: Map<number, { lastLoginAt: number | null }> } }).state.contacts.get(account.id)!.lastLoginAt = Date.now() - ago;
};

type Row = { id: number; lastActiveAt?: string | null; last_login_at: string | null; created_at: string };
const list = async (query: string): Promise<{ items: Row[]; total: number }> => {
  const answer = await get(`/api/admin/accounts?${query}`, admin.token);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json();
};

before(async () => {
  built = await buildApp({ config, kv, hub, mailer, fetchImpl: fetchStub });
  app = built.app;
  admin = await signUp('ناصر العلي', 'm347list.admin@gmail.com', '0558347401');
  old = await signUp('سالم القحطاني', 'm347list.old+member@gmail.com', '0558347402');
  fresh = await signUp('فهد الدوسري', 'm347list.fresh+member@gmail.com', '0558347403');
  signedOut = await signUp('خالد العتيبي', 'm347list.out+member@gmail.com', '0558347404');
  // The mock hub makes every new account an admin (the test-environment gate); these three are plain members.
  const contacts = (hub as unknown as { state: { contacts: Map<number, { role: string }> } }).state.contacts;
  for (const account of [old, fresh, signedOut]) contacts.get(account.id)!.role = 'member';
});

after(async () => {
  await app.close();
  mock.timers.reset();
});

test('M347: the list carries the sheet\'s «آخر نشاط» for every row and is ordered by it, from one read of the sessions', async () => {
  // `old` signed in a month ago and last used the app three days ago; `fresh` signed in three weeks ago and is in
  // the app now; `signedOut` signed in yesterday and holds no session any more.
  lastLogin(old, 30 * DAY);
  const oldSeen = await lastSeen(old, 3 * DAY);
  lastLogin(fresh, 21 * DAY);
  const freshSeen = await lastSeen(fresh, 10 * MINUTE);
  lastLogin(signedOut, DAY);
  assert.equal((await send('POST', '/api/auth/logout', undefined, signedOut.token)).statusCode, 200);

  kv.searches = 0;
  kv.indexReads = 0;
  const mine = await list('q=m347list&per_page=100');
  assert.deepEqual(mine.items.map((item) => item.id), [admin.id, fresh.id, signedOut.id, old.id], 'the latest activity first — not the last sign-in, not the hub\'s order');
  const byId = new Map(mine.items.map((item) => [item.id, item]));
  assert.equal(byId.get(fresh.id)?.lastActiveAt, freshSeen);
  assert.equal(byId.get(old.id)?.lastActiveAt, oldSeen);
  assert.equal(byId.get(signedOut.id)?.lastActiveAt, null, 'no live session: the sign-in time is what both screens show');
  assert.ok(byId.get(signedOut.id)?.last_login_at);

  // The whole registry, and the other views of it: every row carries the field, and no row cost a read of its own.
  const whole = await list('state=all&per_page=100');
  assert.ok(whole.total > 4, 'the seeded club is listed');
  assert.ok(whole.items.every((item) => item.lastActiveAt === null || typeof item.lastActiveAt === 'string'));
  const order = whole.items.map((item) => activityMs(item.lastActiveAt, item.last_login_at));
  assert.deepEqual(order, [...order].sort((a, b) => b - a), 'ordered by the later of the app activity and the sign-in');
  assert.equal(whole.items[0]?.id, admin.id);
  await list('state=registered&per_page=100');
  await list('state=member&per_page=100');
  assert.equal(kv.searches, 1, 'one read of the sessions answers every list for five minutes');
  assert.equal(kv.indexReads, 0, 'never a read per row');

  // The sheet of each account says the same.
  for (const account of [old, fresh, signedOut]) {
    const sheet = (await get(`/api/admin/accounts/${account.id}`, admin.token)).json();
    assert.equal(sheet.lastActiveAt, byId.get(account.id)?.lastActiveAt, 'list and sheet agree');
  }
});

test('M347: the pages follow the same order; «الأحدث تسجيلًا» keeps its own order and still carries the field', async () => {
  const all = (await list('q=m347list&per_page=100')).items.map((item) => item.id);
  const first = await list('q=m347list&per_page=2&page=1');
  const second = await list('q=m347list&per_page=2&page=2');
  assert.equal(first.total, 4);
  assert.deepEqual([...first.items, ...second.items].map((item) => item.id), all);

  const newest = await list('q=m347list&per_page=100&sort=newest');
  assert.deepEqual(newest.items.map((item) => item.id), [signedOut.id, fresh.id, old.id, admin.id].sort((a, b) => b - a), 'sign-up order, newest first');
  assert.ok(newest.items.every((item) => 'lastActiveAt' in item));
});

test('M347: an expired session, a deleted account and a session signed out from another device do not count', async () => {
  const store = new MemoryKV();
  const sessions = new SessionStore(store, 30);
  const day = Date.now();
  const tokenA = await sessions.createSession('uuid-a', 1);
  await sessions.createSession('uuid-a2', 1);
  await sessions.createSession('uuid-b', 2);
  await sessions.createSession('uuid-c', 3);
  const key = sessionKey(tokenA);
  const record = await store.get<Record<string, unknown>>(key);
  await store.set(key, { ...record, lastSeenAt: new Date(day - 2 * HOUR).toISOString() });
  // Contact 2: its only session expired. Contact 3: deleted from the dashboard.
  for (const entry of await store.dump()) if ((entry.value as { uuid?: string }).uuid === 'uuid-b') await store.set(entry.key, { ...(entry.value as object), expiresAt: new Date(day - MINUTE).toISOString() });
  // Contact 4 pressed «sign out of the other devices»: a session from before the press that never came back does not count.
  const kept = await sessions.createSession('uuid-d', 4);
  const keptRecord = await store.get<{ sid: string }>(sessionKey(kept));
  assert.ok(keptRecord);
  await store.set(sessionKey(kept), { ...keptRecord, lastSeenAt: new Date(day - 5 * HOUR).toISOString() });
  await store.set('session:m347-left-behind', { uuid: 'uuid-d-old', contactId: 4, createdAt: new Date(day - 10 * DAY).toISOString(), expiresAt: new Date(day + 20 * DAY).toISOString(), lastSeenAt: new Date(day - HOUR).toISOString() });
  await sessions.endOthers(4, keptRecord.sid);
  await sessions.endAll(3);
  const active = await new SessionStore(store, 30).lastActiveAll();
  assert.deepEqual([...active.keys()].sort(), [1, 4]);
  assert.equal(active.get(4), new Date(day - 5 * HOUR).toISOString(), 'the kept session, not the one left behind');
  assert.equal(active.get(1), new Date(day).toISOString(), 'the newest of the contact\'s sessions');
  // A document that only mentions the word is not a session.
  await store.set('notes:m347', { lastSeenAt: 'yesterday', contactId: 'nine' });
  assert.deepEqual([...(await new SessionStore(store, 30).lastActiveAll()).keys()].sort(), [1, 4]);
});

test('M347: the notice route is the admins\' — and quiet while nothing is refused', async () => {
  assert.equal((await get('/api/admin/whatsapp/balance')).statusCode, 401);
  // The session remembers who it is for a while: ask afresh, as the m20 guard test does.
  assert.equal((await get('/api/me?fresh=1', old.token)).json().me.isAdmin, false);
  assert.equal((await get('/api/admin/whatsapp/balance', old.token)).statusCode, 403);
  const calm = await get('/api/admin/whatsapp/balance', admin.token);
  assert.equal(calm.statusCode, 200, calm.body);
  assert.equal(calm.headers['cache-control'], 'no-store');
  assert.deepEqual(calm.json(), { state: 'ok', since: null, lastRefusedAt: null, refused: 0, recoveredAt: null });
});

test('M347: a refusal for an unpaid balance reaches the management mail and the admins\' phones — not a member\'s', async () => {
  for (const [account, device] of [[admin, 'admin'], [old, 'member']] as const) {
    const saved = await send('POST', '/api/push/tokens', { token: `ExponentPushToken[m347-list-device-${device}]`, platform: 'android' }, account.token);
    assert.equal(saved.statusCode, 200, saved.body);
  }
  meta.balance = true;
  const created = await send('POST', '/api/admin/posts', { title: 'لقاء الأعضاء الشهري', body: 'نلتقي مساء الخميس في مقر النادي.', links: [], images: [], video: null, videoFile: null, status: 'published', pinned: false, kind: 'post', event: null, audience: { type: 'member', contactId: old.id } }, admin.token);
  assert.equal(created.statusCode, 201, created.body);
  for (let i = 0; i < 200 && !mailer.sent.some((mail) => mail.subject.includes('Meta ترفض رسائل واتساب النادي')); i += 1) await settle(10);
  const alerts = mailer.sent.filter((mail) => mail.subject.includes('Meta ترفض رسائل واتساب النادي'));
  assert.equal(alerts.length, 1);
  assert.deepEqual(alerts[0]?.to, ['management-m347@gmail.com']);
  assert.ok(alerts[0]?.text.includes('سداد الرصيد'), 'plain words on what to do');
  assert.ok(!/9665583474\d\d|05583474\d\d/.test(alerts[0]?.text ?? ''), 'no member number in the alert');

  for (let i = 0; i < 200 && !pushed.some((message) => message.title === 'تنبيه: رسائل واتساب النادي مرفوضة'); i += 1) await settle(10);
  const told = pushed.filter((message) => message.title === 'تنبيه: رسائل واتساب النادي مرفوضة');
  assert.deepEqual(told.map((message) => message.to), ['ExponentPushToken[m347-list-device-admin]']);

  const state = (await get('/api/admin/whatsapp/balance', admin.token)).json();
  assert.deepEqual([state.state, state.refused >= 1, typeof state.lastRefusedAt], ['refused', true, 'string']);
});
