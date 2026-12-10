import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import { PROFILES_KEY, type Profile } from './profiles/service.js';
import { MemoryKV } from './store.js';

// M345 «رحلة الطلب» (the 1.5.0 app's receipt screen): the two things the receipt reads that the API did not answer
// yet — a form answer's own field key in the member's timeline, and the day «شخصية ومسيرة» was last sent. Both are
// additions: a bundle that does not know them reads the same answer as before.
const base = { LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'team@example.com' };

/** The mock hub makes every verified account an admin with no membership; a chosen id becomes a plain subscribed member (as in m11). */
class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  readonly members = new Set<number>();
  private readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    if (contact && this.members.has(contact.id)) return { ...response, contact: { ...contact, is_admin: 0, role: 'member' } };
    return response;
  }
}

const kv = new MemoryKV();
const hub = new LeveledHub();
let built: BuiltApp;
let token = '';
let adminToken = '';
let caller = 0;
const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, headers: Record<string, string> = {}, as = token) =>
  built.app.inject({ method, url, payload, remoteAddress: `10.94.0.${(caller += 1) % 250}`, headers: { authorization: `Bearer ${as}`, ...headers } });
/** The dashboard's side of a request. */
const manage = (url: string, payload: Record<string, unknown>) => call('POST', url, payload, {}, adminToken);

async function signUp(email: string, phone: string): Promise<{ token: string; id: number }> {
  const body = { name: 'سلمان الدوسري', country: 'sa', phone, email, password: 'secret123', persona: 'entrepreneur', jobTitle: 'مؤسس شركة' };
  const registered = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: body, remoteAddress: `10.94.1.${(caller += 1) % 250}` });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await built.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE }, remoteAddress: `10.94.1.${(caller += 1) % 250}` });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

type Row = { label: string; labelEn: string; value: string; key?: string };
type Entry = { kind: string; id: string; number: string; status: string; note: string | null; screen: string | null; rows: Row[] };

before(async () => {
  built = await buildApp({ config: loadConfig(base), kv, hub });
  const member = await signUp('m345+member@gmail.com', '0552913345');
  token = member.token;
  adminToken = (await signUp('m345.admin@gmail.com', '0552913346')).token;
  hub.members.add(member.id);
  await call('GET', '/api/me?fresh=1');
});

after(async () => {
  await built.app.close();
});

test('m345: a form request in the timeline names each answer by its field key, in both languages', async () => {
  const sent = await call('POST', '/api/forms/founder-meeting', { answers: { method: 'عن بُعد عبر الإنترنت' } });
  assert.equal(sent.statusCode, 201, sent.body);
  const id = sent.json().submission.id as string;

  const mine = ((await call('GET', '/api/me/requests')).json().requests as Entry[]).find((entry) => entry.kind === 'form' && entry.id === id);
  assert.ok(mine);
  // What an older bundle reads is unchanged: the label, the value, the page of the form.
  assert.deepEqual([mine.status, mine.screen, mine.number.length], ['pending', '/form/founder-meeting', 8]);
  assert.deepEqual(mine.rows, [{ label: 'طريقة اللقاء', labelEn: 'طريقة اللقاء', value: 'عن بُعد عبر الإنترنت', key: 'method' }]);

  const english = ((await call('GET', '/api/me/requests', undefined, { 'x-app-lang': 'en' })).json().requests as Entry[]).find((entry) => entry.id === id);
  assert.equal(english?.rows[0]?.key, 'method');

  // The management's reply is what the dashboard records: the status and its note, on the same entry.
  assert.equal((await manage(`/api/admin/forms/${id}/status`, { status: 'rejected', note: 'الموعد غير متاح هذا الشهر' })).statusCode, 200);
  const answered = ((await call('GET', '/api/me/requests')).json().requests as Entry[]).find((entry) => entry.id === id);
  assert.deepEqual([answered?.status, answered?.note, answered?.rows[0]?.key], ['rejected', 'الموعد غير متاح هذا الشهر', 'method']);
});

test('m345: «شخصية ومسيرة» answers the day it was last sent; a row from before has none', async () => {
  const application = {
    title: 'رئيس تنفيذي',
    company: 'شركة الاختبار',
    specialty: 'إدارة المشاريع الاستثمارية',
    city: 'الرياض',
    bio: 'مسيرة ممتدة في بناء الشركات الناشئة وقيادة فرق الاستثمار داخل المملكة.',
    milestones: ['تأسيس أول شركة عام 2015'],
    achievements: [],
    benefit: [],
    seeking: '',
    phone: '',
    email: '',
    links: [],
  };
  const before = Date.now();
  const applied = await call('POST', '/api/profiles/apply', application);
  assert.equal(applied.statusCode, 201, applied.body);
  const first = applied.json().profile as { id: string; appliedAt: string | null };
  assert.ok(first.appliedAt && Date.parse(first.appliedAt) >= before - 1000);
  assert.equal((await call('GET', '/api/profiles/me')).json().profile.appliedAt, first.appliedAt);

  // The timeline entry the receipt reads its number and state from carries the same id.
  const entry = ((await call('GET', '/api/me/requests')).json().requests as Entry[]).find((item) => item.kind === 'profile');
  assert.deepEqual([entry?.id, entry?.status], [first.id, 'pending']);

  // Sent back with a note and sent again: the day moves to the new sending.
  assert.equal((await manage(`/api/admin/profiles/${first.id}/decision`, { action: 'reject', note: 'أضف تفاصيل أدق عن مسيرتك.' })).statusCode, 200);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const again = await call('POST', '/api/profiles/apply', application);
  assert.equal(again.statusCode, 201, again.body);
  assert.ok(Date.parse(again.json().profile.appliedAt as string) > Date.parse(first.appliedAt));

  // A profile stored before M345 has no such day: the app shows no date instead of a wrong one.
  const stored = await kv.get<{ items: Profile[] }>(PROFILES_KEY);
  assert.ok(stored);
  await kv.set(PROFILES_KEY, { items: stored.items.map(({ appliedAt: _appliedAt, ...rest }) => rest) });
  assert.equal((await call('GET', '/api/profiles/me')).json().profile.appliedAt, null);
});
