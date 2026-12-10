import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M293 (owner, 2026-11-29): a management message written now goes out at the time he picked — published once and
// announced once with the notices he chose, never from a backlog, never on WhatsApp at night. Time is driven by the
// `now` handed to the scheduler's run (the method the one-minute timer calls); nothing here sleeps for a schedule.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', AUTO_PUSH: '1', WHATSAPP_TOKEN: 'test-token-not-a-real-one-293', WHATSAPP_PHONE_ID: '100293', WHATSAPP_WABA_ID: '200293' });

type PushMessage = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: PushMessage[] = [];
const whatsapp: { to: string; template: string }[] = [];
/** Expo's push service and Meta's Graph API as the server sees them: every send accepted and kept. */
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
  return json({ messages: [{ id: `wamid.m293-${whatsapp.length}` }] });
};

const kv = new MemoryKV();
const hub = new MockHubClient();
let built: BuiltApp;
let app: BuiltApp['app'];
let adminToken = '';
let memberToken = '';
const MEMBER_WA = '966558329302';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown> | undefined, token?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), headers: bearer(token) });
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function signUp(name: string, email: string, phone: string): Promise<{ token: string; id: number }> {
  const registered = await send('POST', '/api/auth/register', { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', bio: 'حساب اختبار جدولة رسائل الإدارة.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

/** A Riyadh wall-clock moment some days ahead, as the dashboard sends it. Every test takes its own day. */
const riyadhAt = (days: number, time: string) => `${riyadhDay(Date.now() + days * DAY_MS)}T${time}:00+03:00`;
const after_ = (at: string, minutes: number) => new Date(Date.parse(at) + minutes * 60_000);

const input = (over: Record<string, unknown> = {}) => ({
  title: 'لقاء الأعضاء الشهري',
  body: 'نلتقي مساء الخميس في مقر النادي.',
  links: [],
  images: [],
  video: null,
  videoFile: null,
  status: 'draft',
  pinned: false,
  kind: 'post',
  event: null,
  audience: { type: 'all' },
  ...over,
});

type Stored = { id: string; title: string; status: string; publishedAt: string | null; notifiedAt: string | null; schedule?: { at: string; push: boolean; whatsapp: boolean; state: string; reason?: string } | null; whatsappSkipped?: boolean };
const stored = async (id: string, token = adminToken): Promise<Stored> => {
  const list = await get('/api/admin/posts', token);
  assert.equal(list.statusCode, 200, list.body);
  const found = (list.json().posts as Stored[]).find((post) => post.id === id);
  assert.ok(found, 'the post is in the dashboard list');
  return found;
};
const pending = async (): Promise<number> => ((await get('/api/admin/posts', adminToken)).json().posts as Stored[]).filter((post) => post.schedule?.state === 'pending').length;

const scheduleIt = async (at: string, over: Record<string, unknown> = {}, channels: { push?: boolean; whatsapp?: boolean } = {}): Promise<string> => {
  const created = await send('POST', '/api/admin/posts', input({ schedule: { at, push: channels.push ?? true, whatsapp: channels.whatsapp ?? true }, ...over }), adminToken);
  assert.equal(created.statusCode, 201, created.body);
  return created.json().post.id as string;
};

const inFeed = async (id: string, token?: string): Promise<boolean> => {
  const feed = await get('/api/posts?limit=50', token);
  assert.equal(feed.statusCode, 200, feed.body);
  return (feed.json().posts as { id: string }[]).some((post) => post.id === id);
};
const pushesOf = (id: string) => pushed.filter((message) => message.data.postId === id).length;
const whatsappTo = (to: string) => whatsapp.filter((entry) => entry.to === to).length;
/** The WhatsApp half runs in the background: wait for the count, never past two seconds. */
async function waitWhatsapp(to: string, count: number) {
  for (let i = 0; i < 200 && whatsappTo(to) < count; i += 1) await settle(10);
  assert.equal(whatsappTo(to), count, `WhatsApp notices to ${to}`);
}

before(async () => {
  // M347: a first publish at night keeps its WhatsApp notice for 08:00. This file is about the day, whenever it runs.
  mock.timers.enable({ apis: ['Date'], now: Date.parse(`${riyadhDay(Date.now())}T12:00:00+03:00`) });
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub });
  app = built.app;
  adminToken = (await signUp('ناصر العلي', 'm293.admin@gmail.com', '0558329301')).token;
  memberToken = (await signUp('سالم القحطاني', 'm293.member@gmail.com', '0558329302')).token;
  const device = await send('POST', '/api/push/tokens', { token: 'ExponentPushToken[m293-member-device]', platform: 'android' }, memberToken);
  assert.equal(device.statusCode, 200, device.body);
});

after(async () => {
  await app.close();
  mock.timers.reset();
});

test('m293: a scheduled message is invisible, then published once and announced once; a second tick does nothing', async () => {
  const at = riyadhAt(2, '12:00');
  const id = await scheduleIt(at);

  // Saved as an unpublished message that carries its time and its notices.
  const waiting = await stored(id);
  assert.deepEqual([waiting.status, waiting.publishedAt, waiting.schedule], ['draft', null, { at: new Date(at).toISOString(), push: true, whatsapp: true, state: 'pending' }]);

  // The app does not know it: not in the feed (member or guest), and its page answers like a missing one.
  assert.equal(await inFeed(id, memberToken), false);
  assert.equal(await inFeed(id), false);
  assert.equal((await get(`/api/posts/${id}`, memberToken)).statusCode, 404);
  assert.equal((await get(`/api/posts/${id}`)).statusCode, 404);

  // A minute before its time nothing happens.
  assert.deepEqual(await built.postsSchedule.run(after_(at, -1)), { published: null, missed: [] });
  assert.equal(await inFeed(id, memberToken), false);
  assert.equal(pushesOf(id), 0);

  // Its minute came.
  const sentBefore = whatsappTo(MEMBER_WA);
  assert.deepEqual(await built.postsSchedule.run(after_(at, 0.5)), { published: id, missed: [] });
  const out = await stored(id);
  assert.deepEqual([out.status, out.schedule ?? null, out.publishedAt], ['published', null, after_(at, 0.5).toISOString()]);
  assert.equal(await inFeed(id, memberToken), true);
  assert.equal((await get(`/api/posts/${id}`, memberToken)).statusCode, 200);
  assert.equal(pushesOf(id), 1, 'one notification on the one registered device');
  await waitWhatsapp(MEMBER_WA, sentBefore + 1);
  assert.ok((await stored(id)).notifiedAt, 'the notification is recorded on the post');

  // The next ticks — and a tick after a restart reads the same stored state — find nothing to do.
  assert.deepEqual(await built.postsSchedule.run(after_(at, 1.5)), { published: null, missed: [] });
  assert.deepEqual(await built.postsSchedule.run(after_(at, 20)), { published: null, missed: [] });
  await settle();
  assert.equal(pushesOf(id), 1);
  assert.equal(whatsappTo(MEMBER_WA), sentBefore + 1);
  assert.equal(await pending(), 0);
});

test('m293: two ticks at the same moment publish and announce once', async () => {
  const at = riyadhAt(3, '12:00');
  const id = await scheduleIt(at);
  const sentBefore = whatsappTo(MEMBER_WA);
  const results = await Promise.all([built.postsSchedule.run(after_(at, 1)), built.postsSchedule.run(after_(at, 1))]);
  assert.equal(results.filter((result) => result.published === id).length, 1);
  await waitWhatsapp(MEMBER_WA, sentBefore + 1);
  await settle();
  assert.equal(pushesOf(id), 1);
  assert.equal(whatsappTo(MEMBER_WA), sentBefore + 1);
});

test('m293: a schedule the server missed by more than 30 minutes is not sent; it is marked and waits for the owner', async () => {
  const at = riyadhAt(4, '12:00');
  const late = await scheduleIt(at, { title: 'رسالة فات موعدها' });
  const sentBefore = whatsappTo(MEMBER_WA);

  // The server was down and came back 31 minutes after the time.
  assert.deepEqual(await built.postsSchedule.run(after_(at, 31)), { published: null, missed: [late] });
  await settle();
  const missed = await stored(late);
  assert.deepEqual([missed.status, missed.publishedAt, missed.schedule?.state, missed.schedule?.reason], ['draft', null, 'missed', 'late']);
  assert.equal(await inFeed(late, memberToken), false);
  assert.equal((await get(`/api/posts/${late}`, memberToken)).statusCode, 404);
  assert.equal(pushesOf(late), 0);
  assert.equal(whatsappTo(MEMBER_WA), sentBefore);
  // It never goes out by itself later.
  assert.deepEqual(await built.postsSchedule.run(after_(at, 90)), { published: null, missed: [] });
  assert.equal((await stored(late)).status, 'draft');

  // The owner decides: he publishes it now, and it is announced like any first publish.
  const now = await send('PUT', `/api/admin/posts/${late}`, input({ title: 'رسالة فات موعدها', status: 'published' }), adminToken);
  assert.equal(now.statusCode, 200, now.body);
  assert.deepEqual([now.json().post.status, now.json().post.schedule ?? null], ['published', null]);
  await waitWhatsapp(MEMBER_WA, sentBefore + 1);
  await settle();
  assert.equal(pushesOf(late), 1);

  // Inside the 30 minutes (the server restarted 29 minutes late) the message still goes out.
  const soon = riyadhAt(5, '12:00');
  const kept = await scheduleIt(soon);
  assert.deepEqual(await built.postsSchedule.run(after_(soon, 29)), { published: kept, missed: [] });
  await waitWhatsapp(MEMBER_WA, sentBefore + 2);
  assert.equal(pushesOf(kept), 1);
  assert.equal(await pending(), 0);
});

test('m293: a time in the past is refused with a clear sentence', async () => {
  for (const at of [new Date(Date.now() - 60_000).toISOString(), riyadhAt(-1, '12:00')]) {
    const refused = await send('POST', '/api/admin/posts', input({ schedule: { at, push: true, whatsapp: false } }), adminToken);
    assert.deepEqual([refused.statusCode, refused.json().error.code, refused.json().error.message], [400, 'schedule_past', 'هذا الموعد قد مضى. اختر وقتًا قادمًا لجدولة الرسالة.']);
  }
  // A time with no zone, or no time at all, is not a schedule.
  for (const at of [riyadhAt(2, '12:00').slice(0, 16), riyadhAt(2, '12:00').slice(0, 10), 'غدًا']) {
    assert.equal((await send('POST', '/api/admin/posts', input({ schedule: { at, push: true, whatsapp: false } }), adminToken)).statusCode, 400, at);
  }
  assert.equal(await pending(), 0);
});

test('m293: a night time is refused with WhatsApp and accepted without it', async () => {
  const night = 'لا تُرسل رسائل واتساب بين 10 مساءً و8 صباحًا بتوقيت الرياض. اختر وقتًا آخر، أو ألغِ اختيار واتساب لهذه الرسالة.';
  for (const time of ['22:00', '23:30', '03:00', '07:59']) {
    const refused = await send('POST', '/api/admin/posts', input({ schedule: { at: riyadhAt(6, time), push: true, whatsapp: true } }), adminToken);
    assert.deepEqual([refused.statusCode, refused.json().error.code, refused.json().error.message], [400, 'schedule_night', night], time);
  }
  // The edges of the day are allowed with WhatsApp.
  for (const time of ['08:00', '21:59']) {
    const allowed = await scheduleIt(riyadhAt(6, time), { title: `حدّ النهار ${time}` });
    assert.equal((await send('DELETE', `/api/admin/posts/${allowed}`, undefined, adminToken)).statusCode, 200);
  }

  // The app's notification alone, or no notice at all, may leave at any hour.
  const at = riyadhAt(6, '23:30');
  const pushOnly = await scheduleIt(at, { title: 'إشعار التطبيق فقط' }, { push: true, whatsapp: false });
  const silent = await scheduleIt(at, { title: 'بدون إشعار' }, { push: false, whatsapp: false });
  const sentBefore = whatsappTo(MEMBER_WA);
  // One message a tick.
  const first = await built.postsSchedule.run(after_(at, 1));
  const second = await built.postsSchedule.run(after_(at, 2));
  assert.deepEqual([first.published, second.published].sort(), [pushOnly, silent].sort());
  await settle(150);
  assert.deepEqual([(await stored(pushOnly)).status, (await stored(silent)).status], ['published', 'published']);
  assert.deepEqual([pushesOf(pushOnly), pushesOf(silent)], [1, 0]);
  assert.equal(whatsappTo(MEMBER_WA), sentBefore, 'no WhatsApp left at night');
  assert.equal(await inFeed(silent, memberToken), true);
  assert.equal(await pending(), 0);
});

test('m293: the scheduler itself never starts WhatsApp at night, even inside the 30 minutes', async () => {
  // 21:50 is a day time; the server restarted and reached it at 22:10.
  const at = riyadhAt(7, '21:50');
  const id = await scheduleIt(at);
  const sentBefore = whatsappTo(MEMBER_WA);
  assert.deepEqual(await built.postsSchedule.run(after_(at, 20)), { published: null, missed: [id] });
  await settle();
  const held = await stored(id);
  assert.deepEqual([held.status, held.schedule?.state, held.schedule?.reason], ['draft', 'missed', 'night']);
  assert.equal(pushesOf(id), 0);
  assert.equal(whatsappTo(MEMBER_WA), sentBefore);
  assert.equal((await send('DELETE', `/api/admin/posts/${id}`, undefined, adminToken)).statusCode, 200);
});

test('m293: cancelling the schedule returns the message to a draft', async () => {
  const at = riyadhAt(8, '12:00');
  const id = await scheduleIt(at);
  const cancelled = await send('PUT', `/api/admin/posts/${id}`, input({ schedule: null }), adminToken);
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.deepEqual([cancelled.json().post.status, cancelled.json().post.schedule], ['draft', null]);
  assert.deepEqual(await built.postsSchedule.run(after_(at, 1)), { published: null, missed: [] });
  await settle();
  assert.equal((await stored(id)).status, 'draft');
  assert.equal(await inFeed(id, memberToken), false);
  assert.equal(pushesOf(id), 0);
});

test('m293: an edit keeps the schedule; the time and the notices can be changed', async () => {
  const at = riyadhAt(9, '12:00');
  const id = await scheduleIt(at);
  // The words change; the save says nothing about the schedule.
  const edited = await send('PUT', `/api/admin/posts/${id}`, input({ title: 'لقاء الأعضاء (محدَّث)' }), adminToken);
  assert.equal(edited.statusCode, 200, edited.body);
  assert.deepEqual([edited.json().post.title, edited.json().post.status, edited.json().post.schedule], ['لقاء الأعضاء (محدَّث)', 'draft', { at: new Date(at).toISOString(), push: true, whatsapp: true, state: 'pending' }]);

  // A new time, the app's notification only.
  const later = riyadhAt(9, '15:30');
  const moved = await send('PUT', `/api/admin/posts/${id}`, input({ title: 'لقاء الأعضاء (محدَّث)', schedule: { at: later, push: true, whatsapp: false } }), adminToken);
  assert.equal(moved.statusCode, 200, moved.body);
  assert.deepEqual(moved.json().post.schedule, { at: new Date(later).toISOString(), push: true, whatsapp: false, state: 'pending' });
  // The old time passes in silence; the new one publishes the edited words.
  assert.deepEqual(await built.postsSchedule.run(after_(at, 1)), { published: null, missed: [] });
  const sentBefore = whatsappTo(MEMBER_WA);
  assert.deepEqual(await built.postsSchedule.run(after_(later, 1)), { published: id, missed: [] });
  await settle(150);
  assert.equal(pushed.find((message) => message.data.postId === id)?.title, 'لقاء الأعضاء (محدَّث)');
  assert.equal(whatsappTo(MEMBER_WA), sentBefore);
});

test('m293: «نشر الآن» on a scheduled message announces it once, and its old time does nothing', async () => {
  const at = riyadhAt(10, '12:00');
  const id = await scheduleIt(at);
  const sentBefore = whatsappTo(MEMBER_WA);
  const now = await send('PUT', `/api/admin/posts/${id}`, input({ status: 'published' }), adminToken);
  assert.equal(now.statusCode, 200, now.body);
  assert.deepEqual([now.json().post.status, now.json().post.schedule], ['published', null]);
  await waitWhatsapp(MEMBER_WA, sentBefore + 1);
  await settle();
  assert.equal(pushesOf(id), 1);
  assert.deepEqual(await built.postsSchedule.run(after_(at, 1)), { published: null, missed: [] });
  await settle();
  assert.equal(pushesOf(id), 1);
  assert.equal(whatsappTo(MEMBER_WA), sentBefore + 1);
});

test('m293: a save that arrives after the scheduler published neither pulls the message back nor announces it again', async () => {
  const at = riyadhAt(11, '12:00');
  const id = await scheduleIt(at);
  const sentBefore = whatsappTo(MEMBER_WA);
  assert.equal((await built.postsSchedule.run(after_(at, 1))).published, id);
  await waitWhatsapp(MEMBER_WA, sentBefore + 1);

  // The composer was still open on the scheduled copy: a new time, or a cancel, is refused in words.
  for (const schedule of [{ at: riyadhAt(12, '12:00'), push: true, whatsapp: true }, null]) {
    const stale = await send('PUT', `/api/admin/posts/${id}`, input({ schedule }), adminToken);
    assert.deepEqual([stale.statusCode, stale.json().error.code], [409, 'already_published'], stale.body);
    assert.match(stale.json().error.message, /نُشرت هذه الرسالة في موعدها/);
  }
  assert.equal((await stored(id)).status, 'published');
  // «نشر الآن» from that stale copy saves the words and sends nothing more.
  const again = await send('PUT', `/api/admin/posts/${id}`, input({ status: 'published' }), adminToken);
  assert.equal(again.statusCode, 200, again.body);
  await settle(150);
  assert.equal(pushesOf(id), 1);
  assert.equal(whatsappTo(MEMBER_WA), sentBefore + 1);
});

test('m293: a poll and a popup are not scheduled, and are saved and published exactly as before', async () => {
  const at = riyadhAt(13, '12:00');
  const poll = { kind: 'poll', poll: { options: [{ label: 'نعم' }, { label: 'لا' }], closesAt: null, resultsVisible: true } };
  const popup = { kind: 'popup', popup: { until: null } };
  for (const kind of [poll, popup]) {
    const refused = await send('POST', '/api/admin/posts', input({ ...kind, schedule: { at, push: false, whatsapp: false } }), adminToken);
    assert.deepEqual([refused.statusCode, refused.json().error.code, refused.json().error.message], [400, 'schedule_kind', 'الجدولة متاحة لرسائل الإدارة والفعاليات فقط'], refused.body);
    const published = await send('POST', '/api/admin/posts', input({ ...kind, status: 'published' }), adminToken);
    assert.equal(published.statusCode, 201, published.body);
    assert.deepEqual([published.json().post.status, published.json().post.schedule], ['published', null]);
  }
  // A scheduled message cannot be turned into a poll while its schedule stands.
  const id = await scheduleIt(at);
  assert.equal((await send('PUT', `/api/admin/posts/${id}`, input(poll), adminToken)).json().error.code, 'schedule_kind');
  // An event is scheduled like a message.
  const event = await scheduleIt(at, { kind: 'event', event: { date: riyadhAt(20, '19:00'), place: 'مقر النادي', onlineUrl: null } });
  assert.equal((await stored(event)).schedule?.state, 'pending');
  for (const leftover of [id, event]) assert.equal((await send('DELETE', `/api/admin/posts/${leftover}`, undefined, adminToken)).statusCode, 200);
  assert.equal(await pending(), 0);
});

test('m293: the admin who scheduled signed out — the message still goes out, and the WhatsApp notice that could not start is marked', async () => {
  // A second admin (the mock hub makes every verified account one) schedules, then signs out: the hub forgets his id.
  const other = await signUp('ماجد العمري', 'm293.other@gmail.com', '0558329303');
  const at = riyadhAt(14, '12:00');
  // Let the background WhatsApp of the tests before this one finish: this test counts every send.
  await settle(400);
  const created = await send('POST', '/api/admin/posts', input({ title: 'رسالة من مدير خرج', schedule: { at, push: true, whatsapp: true } }), other.token);
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().post.id as string;
  assert.equal((await send('POST', '/api/auth/logout', undefined, other.token)).statusCode, 200);

  const sentBefore = whatsapp.length;
  assert.deepEqual(await built.postsSchedule.run(after_(at, 1)), { published: id, missed: [] });
  await settle(150);
  const out = await stored(id);
  assert.deepEqual([out.status, out.whatsappSkipped], ['published', true]);
  assert.equal(pushesOf(id), 1, 'the app notification needs no registry');
  assert.equal(whatsapp.length, sentBefore, 'no registry, no WhatsApp broadcast');

  // Once another admin has used the dashboard, his id is the fallback and the notice leaves.
  assert.equal((await get('/api/admin/accounts', adminToken)).statusCode, 200);
  await settle();
  const next = riyadhAt(15, '12:00');
  const third = await signUp('فهد الدوسري', 'm293.third@gmail.com', '0558329304');
  const relayed = await send('POST', '/api/admin/posts', input({ title: 'رسالة ثانية من مدير خرج', schedule: { at: next, push: false, whatsapp: true } }), third.token);
  assert.equal(relayed.statusCode, 201, relayed.body);
  const relayedId = relayed.json().post.id as string;
  assert.equal((await send('POST', '/api/auth/logout', undefined, third.token)).statusCode, 200);
  const memberBefore = whatsappTo(MEMBER_WA);
  assert.equal((await built.postsSchedule.run(after_(next, 1))).published, relayedId);
  await waitWhatsapp(MEMBER_WA, memberBefore + 1);
  assert.equal((await stored(relayedId)).whatsappSkipped ?? false, false);
  assert.equal(pushesOf(relayedId), 0, 'the owner chose WhatsApp only');
});
