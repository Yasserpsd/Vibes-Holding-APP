import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import type { FastifyBaseLogger } from 'fastify';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { FIXED_KINDS, readKind, SWITCHABLE_KINDS } from './push/kinds.js';
import { PREFS_KEY } from './push/prefs.js';
import { PushService, TOKENS_KEY, type PushMessage as ServerMessage, type PushToken } from './push/service.js';
import { MemoryKV } from './store.js';

// M297 «إعدادات الإشعارات»: the member chooses which kinds of app notification reach him. The choice is the
// account's, the push service obeys it in one place, and only the push is held — the content stays in the app.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });

type Sent = { to: string; title: string; body: string; data: Record<string, string> };
let pushed: Sent[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  if (String(input) !== 'https://exp.host/--/api/v2/push/send') throw new Error(`unexpected fetch: ${String(input)}`);
  const messages = JSON.parse(String(init?.body)) as Sent[];
  pushed.push(...messages);
  return new Response(JSON.stringify({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) }), { status: 200 });
};

const kv = new MemoryKV();
let built: BuiltApp;
let app: BuiltApp['app'];
let adminToken = '';
let member = { token: '', id: 0 };
let guest = { token: '', id: 0 };
const PHONE = 'ExponentPushToken[m297phone001]';
const TABLET = 'ExponentPushToken[m297tablet01]';
const NEW_PHONE = 'ExponentPushToken[m297newphone]';
const GUEST_PHONE = 'ExponentPushToken[m297guest001]';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>, token?: string) => app.inject({ method, url, payload, headers: bearer(token) });

async function signUp(name: string, email: string, phone: string): Promise<{ token: string; id: number }> {
  const registered = await send('POST', '/api/auth/register', { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', bio: 'حساب لاختبار إعدادات الإشعارات.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

const device = async (token: string, pushToken: string) => assert.equal((await send('POST', '/api/push/tokens', { token: pushToken, platform: 'ios' }, token)).statusCode, 200);
const prefs = async (token: string) => (await get('/api/push/prefs', token)).json().kinds as { key: string; on: boolean }[];
const choose = async (token: string, kinds: Record<string, boolean>) => {
  const answer = await send('PUT', '/api/push/prefs', { kinds }, token);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json().kinds as { key: string; on: boolean }[];
};
const offOf = (kinds: { key: string; on: boolean }[]) => kinds.filter((kind) => !kind.on).map((kind) => kind.key);
const everything = (on: boolean) => Object.fromEntries(SWITCHABLE_KINDS.map((kind) => [kind, on]));
const reached = () => [...new Set(pushed.map((message) => message.to))].sort();

const publish = async (title: string): Promise<string> => {
  const created = await send('POST', '/api/admin/posts', { status: 'published', title, body: 'نص الرسالة.' }, adminToken);
  assert.equal(created.statusCode, 201, created.body);
  return created.json().post.id as string;
};
/** The dashboard's notification button for a published message: the real sender of a management message. */
const announce = async (id: string) => {
  pushed = [];
  const answer = await send('POST', `/api/admin/posts/${id}/notify`, {}, adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json() as { sent: number; held?: number };
};
const feed = async (token: string) => (await get('/api/posts?limit=50', token)).json().posts as { id: string }[];
/** A wave to every device, as the daily senders do it. */
const wave = async (message: ServerMessage) => {
  pushed = [];
  return built.push.broadcastEach(() => message);
};
const project: ServerMessage = { title: 'مشروع اليوم', body: 'مشروع من بنك المشاريع.', data: { type: 'project', projectId: '7', screen: '/project/7' } };

before(async () => {
  built = await buildApp({ config, kv, hub: new MockHubClient(), fetchImpl: fetchStub });
  app = built.app;
  adminToken = (await signUp('ناصر العلي', 'm297.admin@gmail.com', '0558529701')).token;
  member = await signUp('خالد الحربي', 'm297.member@gmail.com', '0558529702');
  guest = await signUp('فهد القحطاني', 'm297.guest@gmail.com', '0558529703');
  await device(member.token, PHONE);
  await device(member.token, TABLET);
  await device(guest.token, GUEST_PHONE);
});

after(async () => {
  await app.close();
});

test('by default every kind is on, nothing is stored, and every device hears a management message', async () => {
  const kinds = await prefs(member.token);
  assert.deepEqual(kinds.map((kind) => kind.key), [...SWITCHABLE_KINDS]);
  assert.deepEqual(offOf(kinds), []);
  assert.equal(await kv.get(PREFS_KEY), null, 'an account that never chose has no row');
  assert.equal((await get('/api/push/prefs')).statusCode, 401, 'the choice belongs to a signed-in account');

  const outcome = await announce(await publish('رسالة للجميع'));
  assert.deepEqual(reached(), [GUEST_PHONE, PHONE, TABLET].sort());
  assert.equal(outcome.held, undefined);
});

test('a silenced kind sends no push and the message still sits in the inbox', async () => {
  assert.deepEqual(offOf(await choose(member.token, { management: false })), ['management']);
  assert.deepEqual(offOf(await prefs(member.token)), ['management'], 'the choice is read back from the server');

  const id = await publish('رسالة ثانية');
  const outcome = await announce(id);
  assert.deepEqual(reached(), [GUEST_PHONE], 'neither of his devices rang');
  assert.equal(outcome.held, 2);

  assert.equal((await feed(member.token)).some((post) => post.id === id), true, 'the message is in his inbox');
  assert.equal((await get(`/api/posts/${id}`, member.token)).statusCode, 200, 'and opens');

  // Only that kind is held: a project still reaches him.
  await wave(project);
  assert.deepEqual(reached(), [GUEST_PHONE, PHONE, TABLET].sort());

  // Back on: he hears the next reminder (he never opened the message through its notification).
  assert.deepEqual(offOf(await choose(member.token, { management: true })), []);
  assert.equal(await kv.get(PREFS_KEY).then((stored) => Object.keys((stored as { off: object }).off).length), 0, 'a choice put back leaves no row');
});

test('what concerns his own money, bookings, requests and account ignores the choice', async () => {
  assert.equal(offOf(await choose(member.token, everything(false))).length, SWITCHABLE_KINDS.length);
  pushed = [];
  built.push.paymentResult({ id: 'pay-1', contactId: member.id, serviceTitle: 'دراسة جدوى', amount: 500, currency: 'SAR', status: 'paid' });
  built.push.agendaConfirmed(member.id, 'ورشة التمويل', 'event-1');
  built.push.agendaReminder(member.id, { id: 'event-1', title: 'ورشة التمويل', date: '2027-01-10', time: '19:00' });
  built.push.hqVisitDecided({ id: 'visit-1', contactId: member.id, date: '2027-01-11', time: '10:00', endTime: '11:00', adminNote: null }, 'confirmed');
  built.push.profileDecided(member.id, true, 'profile-1');
  built.push.contactReplied(member.id);
  built.push.membershipActivated(member.id, { expiresAt: null, pending: true });
  await built.push.idle();
  // M294's sender: a waiting-list seat is his own booking, even though it speaks of an event.
  await built.push.notify('seat_offer', member.id, () => ({ title: 'مقعد متاح لك', body: 'أكّد حضورك من التطبيق.', data: { type: 'agenda', screen: '/agenda/event-1' } }));
  // The dashboard's test message.
  assert.equal((await send('POST', '/api/admin/push/test', { contactId: member.id }, adminToken)).statusCode, 200);

  const phone = pushed.filter((message) => message.to === PHONE);
  assert.equal(phone.length, 9, phone.map((message) => message.title).join(' | '));
  assert.equal(pushed.filter((message) => message.to === TABLET).length, 9);
  assert.equal(phone.every((message) => !('kind' in message)), true, 'the kind never travels to the phone');

  // The same account, a kind he may silence: held.
  const held = await built.push.notify('introductions', member.id, () => ({ title: 'طلب تعارف', body: 'عضو يرغب في التعارف بك.' }));
  assert.deepEqual({ sent: held.sent, held: held.held }, { sent: 0, held: 2 });
  await choose(member.token, everything(true));
});

test('the choice follows the account across devices, not the device', async () => {
  await choose(member.token, { projects: false });
  assert.equal((await wave(project)).held, 2);
  assert.deepEqual(reached(), [GUEST_PHONE]);

  // A phone he signs in on AFTER choosing is quiet from its first minute.
  await device(member.token, NEW_PHONE);
  await wave(project);
  assert.deepEqual(reached(), [GUEST_PHONE]);

  // His tablet changes hands: it now follows the guest's account, which silenced nothing.
  await device(guest.token, TABLET);
  await wave(project);
  assert.deepEqual(reached(), [GUEST_PHONE, TABLET].sort());

  // Workshop nudges and event announcements are two kinds though both open an agenda event.
  await choose(member.token, { projects: true, workshops: false });
  const agenda = { type: 'agenda', screen: '/agenda/event-1' };
  await wave({ title: 'ورشة قادمة', body: 'بقي يومان.', kind: 'workshops', data: agenda });
  assert.equal(reached().includes(PHONE), false);
  await wave({ title: 'أجندة النادي', body: 'فعالية جديدة.', data: agenda });
  assert.equal(reached().includes(PHONE), true);
  await choose(member.token, { workshops: true });
});

test('a guest who never chose is untouched by another account’s choice', async () => {
  const mine = async () => ((await kv.get<{ tokens: PushToken[] }>(TOKENS_KEY))?.tokens ?? []).filter((entry) => entry.contactId === guest.id);
  const beforeChoice = await mine();
  await choose(member.token, { management: false, events: false, projects: false });

  assert.deepEqual(await mine(), beforeChoice, 'his device rows are as they were');
  assert.deepEqual(offOf(await prefs(guest.token)), []);
  assert.deepEqual(Object.keys((await kv.get<{ off: Record<string, string[]> }>(PREFS_KEY))?.off ?? {}), [String(member.id)], 'only the account that chose has a row');

  await announce(await publish('رسالة ثالثة'));
  assert.deepEqual(reached(), [GUEST_PHONE, TABLET].sort());
  await wave(project);
  assert.deepEqual(reached(), [GUEST_PHONE, TABLET].sort());

  // A kind a newer app might send is ignored, a wrong value is refused; neither changes what is stored.
  assert.deepEqual(offOf(await choose(guest.token, { somethingNew: false })), []);
  assert.equal((await send('PUT', '/api/push/prefs', { kinds: { management: 'no' } }, guest.token)).statusCode, 400);
  assert.equal((await send('PUT', '/api/push/prefs', { kinds: { payment: false } }, guest.token)).statusCode, 200, 'a fixed kind is not a switch');
  assert.deepEqual(Object.keys((await kv.get<{ off: Record<string, string[]> }>(PREFS_KEY))?.off ?? {}), [String(member.id)]);
  await choose(member.token, everything(true));
});

test('the advisor switch is the M87b mute: one stored choice behind both doors', async () => {
  assert.deepEqual(offOf(await choose(member.token, { advisor: false })), ['advisor']);
  assert.equal((await get('/api/companion/me', member.token)).json().muted, true);
  assert.equal(await kv.get(PREFS_KEY).then((stored) => Object.keys((stored as { off: object } | null)?.off ?? {}).length), 0, 'no second copy in the new store');

  await wave({ title: 'نصيحة اليوم', body: 'من المستشار.', data: { type: 'companion', screen: '/advisor' } });
  assert.equal(reached().includes(PHONE), false);
  await wave({ title: 'السوق يتحرك', body: 'تاسي.', data: { type: 'market-alert', screen: '/advisor' } });
  assert.equal(reached().includes(PHONE), false);

  // The old switch in the account menu turns it back on, and the new screen shows it.
  assert.equal((await send('PUT', '/api/companion/me', { muted: false }, member.token)).statusCode, 200);
  assert.deepEqual(offOf(await prefs(member.token)), []);
  await wave({ title: 'نصيحة اليوم', body: 'من المستشار.', data: { type: 'companion', screen: '/advisor' } });
  assert.equal(reached().includes(PHONE), true);
});

test('a deleted account leaves no choice behind', async () => {
  await choose(guest.token, { membership: false });
  assert.equal(String(guest.id) in ((await kv.get<{ off: Record<string, string[]> }>(PREFS_KEY))?.off ?? {}), true);
  await built.push.forgetContact(guest.id);
  assert.equal(String(guest.id) in ((await kv.get<{ off: Record<string, string[]> }>(PREFS_KEY))?.off ?? {}), false);
});

test('every sender that existed before M297 has a kind; fixed kinds are never switches', () => {
  const kindOf = (type: string) => readKind({ data: { type } }).kind;
  assert.deepEqual(
    ['post', 'agenda', 'project', 'companion', 'market-alert', 'affiliate-reminder'].map(kindOf),
    ['management', 'events', 'projects', 'advisor', 'advisor', 'advisor'],
  );
  for (const type of ['payment', 'hq_visit', 'request', 'profile', 'persona', 'affiliate', 'advisor', 'contact', 'membership', 'test']) {
    const read = readKind({ data: { type } });
    assert.equal(read.known && !read.switchable, true, type);
  }
  assert.equal(FIXED_KINDS.some((kind) => (SWITCHABLE_KINDS as readonly string[]).includes(kind)), false);
  // What the sender says wins over what its data looks like.
  assert.equal(readKind({ kind: 'seat_offer', data: { type: 'agenda' } }).switchable, false);
});

test('an unknown kind is sent to everyone and logged; unreadable choices fail open too', async () => {
  const logged: { level: string; fields: Record<string, unknown>; text: string }[] = [];
  const line = (level: string) => (fields: Record<string, unknown>, text: string) => void logged.push({ level, fields, text });
  const log = { info: line('info'), warn: line('warn'), error: line('error'), debug: line('debug') } as unknown as FastifyBaseLogger;
  const sent: Sent[] = [];
  const capture: typeof fetch = async (_input, init) => {
    const messages = JSON.parse(String(init?.body)) as Sent[];
    sent.push(...messages);
    return new Response(JSON.stringify({ data: messages.map(() => ({ status: 'ok' })) }), { status: 200 });
  };
  const store = new MemoryKV();
  const service = new PushService({ kv: store, log, fetchImpl: capture });
  const DEVICE = 'ExponentPushToken[m297unknown1]';
  await service.register(77, { token: DEVICE, platform: 'android' });
  await service.prefs.change(77, everything(false));
  const warnings = () => logged.filter((entry) => entry.level === 'warn').map((entry) => `${entry.text} ${String(entry.fields.kind)}`);

  // A kind nobody listed (a caller's typo, or a sender newer than this file).
  const typo = await service.send(77, { title: 'جديد', body: 'نوع غير معروف.', kind: 'mystery' as never, data: { type: 'post' } });
  assert.deepEqual({ sent: typo.sent, held: typo.held }, { sent: 1, held: undefined });
  assert.deepEqual(warnings(), ['push of an unknown kind: sent to everyone kind:mystery']);

  // A sender that says nothing at all, and one whose data type means nothing here.
  assert.equal((await service.send(77, { title: 'بلا نوع', body: '…' })).sent, 1);
  assert.equal((await service.send(77, { title: 'نوع غريب', body: '…', data: { type: 'zzz' } })).sent, 1);
  assert.deepEqual(warnings().slice(1), ['push of an unknown kind: sent to everyone type:none', 'push of an unknown kind: sent to everyone type:zzz']);
  assert.equal(sent.length, 3);

  // A kind that IS known and silenced is held, quietly.
  const held = await service.send(77, { title: 'رسالة', body: '…', data: { type: 'post' } });
  assert.deepEqual({ sent: held.sent, held: held.held }, { sent: 0, held: 1 });
  assert.equal(warnings().length, 3);

  // The store of choices cannot be read: the notification goes out, and the log says why.
  const get = store.get.bind(store);
  store.get = (async (key: string) => {
    if (key === PREFS_KEY) throw new Error('store down');
    return get(key);
  }) as typeof store.get;
  assert.equal((await service.send(77, { title: 'رسالة', body: '…', data: { type: 'post' } })).sent, 1);
  assert.equal(logged.some((entry) => entry.level === 'error' && entry.text === 'push preferences unreadable: sent to everyone'), true);
});
