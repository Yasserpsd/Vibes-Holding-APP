import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { MemoryKV } from './store.js';
import { nextMorning } from './whatsapp/tell.js';

// M347 (owner, 2026-12-10): a message first published between 22:00 and 08:00 Riyadh shows in the app and sends its
// app notification at once, as before — its WhatsApp notice waits for 08:00, leaves once (a restart loses nothing),
// and the dashboard's card says so. The clock is the mocked `Date`; nothing here sleeps for a time of day.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', AUTO_PUSH: '1', WHATSAPP_TOKEN: 'test-token-not-a-real-one-347', WHATSAPP_PHONE_ID: '100347', WHATSAPP_WABA_ID: '200347' });

type PushMessage = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: PushMessage[] = [];
const whatsapp: { to: string; template: string }[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  const url = String(input);
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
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
  const message = JSON.parse(String(init?.body ?? '{}')) as { to: string; template: { name: string } };
  whatsapp.push({ to: message.to, template: message.template.name });
  return json({ messages: [{ id: `wamid.m347n-${whatsapp.length}` }] });
};

const kv = new MemoryKV();
const hub = new MockHubClient();
let built: BuiltApp;
let app: BuiltApp['app'];
let adminToken = '';
let memberToken = '';
const MEMBER_WA = '966558347302';

/** A Riyadh wall-clock moment of December 2026. */
const riyadh = (day: number, time: string) => Date.parse(`2026-12-${String(day).padStart(2, '0')}T${time}:00+03:00`);
const clockTo = (day: number, time: string) => mock.timers.setTime(riyadh(day, time));

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown> | undefined, token?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), headers: bearer(token) });
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function signUp(name: string, email: string, phone: string): Promise<{ token: string; id: number }> {
  const registered = await send('POST', '/api/auth/register', { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', bio: 'حساب اختبار إشعار واتساب الصباحي.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

const input = (over: Record<string, unknown> = {}) => ({
  title: 'لقاء الأعضاء الشهري',
  body: 'نلتقي مساء الخميس في مقر النادي.',
  links: [],
  images: [],
  video: null,
  videoFile: null,
  status: 'published',
  pinned: false,
  kind: 'post',
  event: null,
  audience: { type: 'all' },
  ...over,
});

type Stored = { id: string; status: string; publishedAt: string | null; whatsappHeld?: { at: string; state: string } | null };
const stored = async (id: string): Promise<Stored> => {
  const list = await get('/api/admin/posts', adminToken);
  assert.equal(list.statusCode, 200, list.body);
  const found = (list.json().posts as Stored[]).find((post) => post.id === id);
  assert.ok(found, 'the post is in the dashboard list');
  return found;
};
const publish = async (title: string): Promise<string> => {
  const created = await send('POST', '/api/admin/posts', input({ title }), adminToken);
  assert.equal(created.statusCode, 201, created.body);
  return created.json().post.id as string;
};
const inFeed = async (id: string): Promise<boolean> => ((await get('/api/posts?limit=50', memberToken)).json().posts as { id: string }[]).some((post) => post.id === id);
const pushesOf = (id: string) => pushed.filter((message) => message.data.postId === id).length;
const toMember = () => whatsapp.filter((entry) => entry.to === MEMBER_WA).length;
/** The WhatsApp half runs in the background: wait for the count, never past two seconds. */
async function waitMember(count: number) {
  for (let i = 0; i < 200 && toMember() < count; i += 1) await settle(10);
  assert.equal(toMember(), count, 'WhatsApp notices to the member');
}

before(async () => {
  mock.timers.enable({ apis: ['Date'], now: riyadh(10, '12:00') });
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub });
  app = built.app;
  adminToken = (await signUp('ناصر العلي', 'm347.admin@gmail.com', '0558347301')).token;
  memberToken = (await signUp('سالم القحطاني', 'm347.member@gmail.com', '0558347302')).token;
  const device = await send('POST', '/api/push/tokens', { token: 'ExponentPushToken[m347-member-device]', platform: 'android' }, memberToken);
  assert.equal(device.statusCode, 200, device.body);
});

after(async () => {
  await app.close();
  mock.timers.reset();
});

test('M347: the coming 08:00 Riyadh — the same morning after midnight, the next one from 22:00', () => {
  assert.equal(nextMorning(riyadh(10, '23:30')), riyadh(11, '08:00'));
  assert.equal(nextMorning(riyadh(10, '22:00')), riyadh(11, '08:00'));
  assert.equal(nextMorning(riyadh(11, '00:10')), riyadh(11, '08:00'));
  assert.equal(nextMorning(riyadh(11, '07:59')), riyadh(11, '08:00'));
});

test('M347: by day a first publish announces on WhatsApp at once, as before', async () => {
  clockTo(10, '12:30');
  const id = await publish('رسالة النهار');
  await waitMember(1);
  assert.equal((await stored(id)).whatsappHeld ?? null, null);
  assert.deepEqual(await built.postsSchedule.releaseHeld(), { announced: null, late: [] });
});

test('M347: at night the message and its notification go out, the WhatsApp notice waits for 08:00 and leaves once', async () => {
  clockTo(10, '23:30');
  const reach = await send('POST', '/api/admin/posts/reach', { audience: { type: 'all' } }, adminToken);
  assert.equal(reach.statusCode, 200, reach.body);
  assert.equal(reach.json().channels.whatsapp.state, 'morning', 'the count before sending says the notice waits for the morning');

  const before_ = toMember();
  const id = await publish('رسالة الليل');
  assert.equal(await inFeed(id), true, 'the member reads it in the app now');
  assert.equal(pushesOf(id), 1, 'and hears its notification now');
  await settle(150);
  assert.equal(toMember(), before_, 'no WhatsApp at night');
  assert.deepEqual((await stored(id)).whatsappHeld, { at: new Date(riyadh(11, '08:00')).toISOString(), state: 'waiting' });

  // The timer asks every minute: nothing during the night.
  assert.deepEqual(await built.postsSchedule.releaseHeld(), { announced: null, late: [] });
  clockTo(11, '07:59');
  assert.deepEqual(await built.postsSchedule.releaseHeld(), { announced: null, late: [] });
  assert.equal(toMember(), before_);

  clockTo(11, '08:00');
  assert.deepEqual(await built.postsSchedule.releaseHeld(), { announced: id, late: [] });
  await waitMember(before_ + 1);
  assert.equal((await stored(id)).whatsappHeld ?? null, null, 'the card stops saying «يُرسل واتساب 8:00 ص»');

  // The next ticks find nothing: one notice, never two.
  clockTo(11, '08:01');
  assert.deepEqual(await built.postsSchedule.releaseHeld(), { announced: null, late: [] });
  await settle(150);
  assert.equal(toMember(), before_ + 1);
  assert.equal(pushesOf(id), 1, 'the app notification is not repeated in the morning');
});

test('M347: the wait survives a restart — a new process on the same store releases it', async () => {
  clockTo(11, '23:10');
  const before_ = toMember();
  const id = await publish('رسالة قبل إعادة التشغيل');
  const again = await buildApp({ config, kv, hub, fetchImpl: fetchStub });
  try {
    clockTo(12, '08:05');
    assert.deepEqual(await again.postsSchedule.releaseHeld(), { announced: id, late: [] });
    await waitMember(before_ + 1);
    assert.deepEqual(await built.postsSchedule.releaseHeld(), { announced: null, late: [] }, 'the first process finds it taken');
  } finally {
    await again.app.close();
  }
  await settle(150);
  assert.equal(toMember(), before_ + 1);
});

test('M347: after midnight the notice waits for the same morning; a morning the server missed by hours is marked, and the reminder carries it', async () => {
  clockTo(13, '01:00');
  const before_ = toMember();
  const id = await publish('رسالة بعد منتصف الليل');
  assert.equal((await stored(id)).whatsappHeld?.at, new Date(riyadh(13, '08:00')).toISOString());

  // The server was down all morning: at 13:00 the notice is five hours late and is not sent by itself.
  clockTo(13, '13:00');
  assert.deepEqual(await built.postsSchedule.releaseHeld(), { announced: null, late: [id] });
  await settle(150);
  assert.equal(toMember(), before_);
  assert.deepEqual((await stored(id)).whatsappHeld, { at: new Date(riyadh(13, '08:00')).toISOString(), state: 'missed' });
  assert.deepEqual(await built.postsSchedule.releaseHeld(), { announced: null, late: [] }, 'marked once');

  const reminded = await send('POST', `/api/admin/posts/${id}/notify`, undefined, adminToken);
  assert.equal(reminded.statusCode, 200, reminded.body);
  assert.equal(reminded.json().whatsapp, 'started');
  await waitMember(before_ + 1);
  assert.equal((await stored(id)).whatsappHeld ?? null, null);
});

test('M347: a message taken down before the morning announces nothing', async () => {
  clockTo(14, '22:30');
  const before_ = toMember();
  const id = await publish('رسالة أُلغي نشرها');
  assert.equal((await stored(id)).whatsappHeld?.state, 'waiting');
  const down = await send('PUT', `/api/admin/posts/${id}`, input({ title: 'رسالة أُلغي نشرها', status: 'draft' }), adminToken);
  assert.equal(down.statusCode, 200, down.body);
  clockTo(15, '08:10');
  assert.deepEqual(await built.postsSchedule.releaseHeld(), { announced: null, late: [] });
  await settle(150);
  assert.equal(toMember(), before_);
  assert.equal((await stored(id)).whatsappHeld ?? null, null);
});
