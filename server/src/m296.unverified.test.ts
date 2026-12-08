import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { DAY_MS, riyadhDay, riyadhDayStart } from './riyadh.js';
import { MemoryKV } from './store.js';

// M296 (owner, 2026-11-29): one press in the dashboard reminds every account whose number is not proven on WhatsApp —
// a management message for the «غير الموثّقين» audience and its WhatsApp notice. One notice per number per 7 days
// whatever the message and however often it is pressed, never between 22:00 and 08:00 Riyadh, never to the store
// reviewers, a vouched number or a number WhatsApp cannot reach. Meta is a stub: nothing here reaches a real number.
// The clock is the test's (`Date` only), so a press happens at the Riyadh hour each case names.
const REVIEWER = 'm296.reviewer+member@gmail.com';
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', AUTO_PUSH: '1', PHONE_CODE_MODE: 'on', PHONE_CODE_EXEMPT: REVIEWER, WHATSAPP_TOKEN: 'test-token-not-a-real-one-296', WHATSAPP_PHONE_ID: '100296', WHATSAPP_WABA_ID: '200296' });
const GATE = 'name,phone,persona,jobTitle,contactEmail,phoneCode,waCodes,phoneFirst';

type PushMessage = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: PushMessage[] = [];
const whatsapp: { to: string; template: string; language: string; text: string }[] = [];
/** A number Meta refuses, with the refusal it answers. */
const refused = new Map<string, string>();
/** Expo's push service and Meta's Graph API as the server sees them. The plain notice was deleted at Meta (M287), as in production. */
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
    if (/^club_(account_inbox|inbox_alert)/.test(name)) return json({ data: [] }); // M334: not filed with Meta in this test
    if (name === 'club_verify_number' && verifyTemplate === 'absent') return json({ data: [] });
    return json({ data: ['ar', 'en'].map((language) => ({ name, language, status: 'APPROVED', category: name === 'club_verify_number' ? verifyTemplate : name === 'club_login_code' ? 'AUTHENTICATION' : name === 'club_inbox_notice' ? 'MARKETING' : 'UTILITY', components: [{ type: 'BODY', text: '{{1}}' }] })) });
  }
  const message = JSON.parse(String(init?.body ?? '{}')) as { to: string; template: { name: string; language: { code: string }; components?: { type: string; parameters: { text: string }[] }[] } };
  const refusal = refused.get(message.to);
  if (refusal) return json({ error: { message: refusal, code: 131000 } }, 400);
  whatsapp.push({ to: message.to, template: message.template.name, language: message.template.language.code, text: message.template.components?.find((part) => part.type.toLowerCase() === 'body')?.parameters[0]?.text ?? '' });
  return json({ messages: [{ id: `wamid.m296-${whatsapp.length}` }] });
};

const kv = new MemoryKV();
const hub = new MockHubClient();
let built: BuiltApp;
let app: BuiltApp['app'];
let adminToken = '';

// Riyadh midnight of tomorrow: every case names its day and its hour from here.
const DAY0 = riyadhDayStart(riyadhDay(Date.now() + DAY_MS));
// M296b: how Meta holds «club_verify_number» — absent (production until it is approved), Utility, or re-classed as Marketing.
let verifyTemplate: 'absent' | 'UTILITY' | 'MARKETING' = 'absent';

const clock = (day: number, time: string) => {
  const [hours, minutes] = time.split(':').map(Number) as [number, number];
  mock.timers.setTime(DAY0 + day * DAY_MS + hours * 3_600_000 + minutes * 60_000);
};

const headers = (token?: string) => ({ 'x-app-gate': GATE, ...(token ? { authorization: `Bearer ${token}` } : {}) });
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: headers(token) });
const send = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown> | undefined, token?: string) => app.inject({ method, url, ...(payload ? { payload } : {}), headers: headers(token) });
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

type Account = { token: string; id: number; wa: string };
let seq = 0;
/** An account from the long form: its number is NOT proven on WhatsApp. */
async function signUp(name: string, email: string): Promise<Account> {
  const phone = `05583296${String(10 + (seq += 1))}`;
  // Every sign-up comes from its own address: the registration limit is per address.
  const remoteAddress = `10.96.0.${seq}`;
  const registered = await app.inject({ method: 'POST', url: '/api/auth/register', remoteAddress, payload: { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', bio: 'حساب اختبار تذكير غير الموثّقين.' } });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await app.inject({ method: 'POST', url: '/api/auth/verify', remoteAddress, payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE } });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number, wa: `966${phone.slice(1)}` };
}
/** The member proves his number inside the app, with the code WhatsApp carried. */
async function prove(account: Account): Promise<void> {
  const step = await send('POST', '/api/me/phone/confirm', {}, account.token);
  assert.equal(step.statusCode, 200, step.body);
  const code = whatsapp.filter((entry) => entry.template === 'club_login_code' && entry.to === account.wa).at(-1)?.text ?? '';
  const done = await send('POST', '/api/me/phone/verify', { stepToken: step.json().stepToken, code }, account.token);
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().me.phoneVerified, true);
}

const message = (over: Record<string, unknown> = {}) => ({
  title: 'توثيق رقم جوالك على واتساب',
  body: 'نأمل منك توثيق رقم جوالك على واتساب لإتمام الدخول إلى حسابك.',
  links: [],
  images: [],
  video: null,
  videoFile: null,
  status: 'published',
  pinned: false,
  kind: 'post',
  event: null,
  audience: { type: 'unverified' },
  ...over,
});

type Run = { at: string; state: string; sent: number; skipped: number; unreachable: number; failed: number };
type Stored = { id: string; status: string; unverifiedRun?: Run; whatsappSkipped?: boolean };
const listed = async (): Promise<Stored[]> => {
  const list = await get('/api/admin/posts', adminToken);
  assert.equal(list.statusCode, 200, list.body);
  return list.json().posts as Stored[];
};
/** The send runs in the background: the figures of the run started at the clock's moment, once it is over. */
async function runOf(id: string): Promise<Omit<Run, 'at' | 'state'>> {
  const at = new Date(Date.now()).toISOString();
  for (let i = 0; i < 300; i += 1) {
    const run = (await listed()).find((post) => post.id === id)?.unverifiedRun;
    if (run && run.at === at && run.state !== 'running') {
      assert.equal(run.state, 'done');
      return { sent: run.sent, skipped: run.skipped, unreachable: run.unreachable, failed: run.failed };
    }
    await settle();
  }
  throw new Error(`the reminder of ${id} did not finish`);
}
const publish = async (over: Record<string, unknown> = {}) => send('POST', '/api/admin/posts', message(over), adminToken);
const press = (id: string) => send('POST', `/api/admin/posts/${id}/notify`, undefined, adminToken);
const count = async () => {
  const reach = await send('POST', '/api/admin/posts/reach', { audience: { type: 'unverified' } }, adminToken);
  assert.equal(reach.statusCode, 200, reach.body);
  // M342: the answer also carries each channel's reach (m342.membersLive.test.ts); these are the reminder's own figures.
  const { channels: _channels, ...figures } = reach.json() as { channels: unknown; members: number | null; devices: number; unverified: { accounts: number; ready: number; held: number; unreachable: number; days: number; night: boolean; whatsapp: boolean } | null };
  return figures;
};
/** The reminder notices (never the sign-in codes) that left for a number. */
const noticesTo = (to: string) => whatsapp.filter((entry) => entry.to === to && entry.template !== 'club_login_code');
const notices = () => whatsapp.filter((entry) => entry.template !== 'club_login_code').length;
const inFeed = async (id: string, token?: string): Promise<boolean> => {
  const feed = await get('/api/posts?limit=50', token);
  assert.equal(feed.statusCode, 200, feed.body);
  return (feed.json().posts as { id: string }[]).some((post) => post.id === id);
};

let admin: Account;
let unprovenA: Account;
let unprovenB: Account;
let proven: Account;
let reviewer: Account;
let vouched: Account;
let noNumber: Account;
let firstPost = '';

before(async () => {
  mock.timers.enable({ apis: ['Date'], now: DAY0 + 10 * 3_600_000 });
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub });
  app = built.app;
  admin = await signUp('ناصر العلي', 'm296.admin@gmail.com');
  adminToken = admin.token;
  await prove(admin);
  unprovenA = await signUp('سالم القحطاني', 'm296.a+member@gmail.com');
  unprovenB = await signUp('فهد الدوسري', 'm296.b+member@gmail.com');
  proven = await signUp('خالد العتيبي', 'm296.c+member@gmail.com');
  await prove(proven);
  reviewer = await signUp('ماجد الحربي', REVIEWER);
  vouched = await signUp('تركي الشهري', 'm296.e+member@gmail.com');
  const waiver = await send('POST', `/api/admin/accounts/${vouched.id}/phone-waiver`, { on: true, confirm: true }, adminToken);
  assert.equal(waiver.statusCode, 200, waiver.body);
  // An account whose number is gone: nothing WhatsApp can reach.
  noNumber = await signUp('بدر المطيري', 'm296.f+member@gmail.com');
  (hub as unknown as { state: { contacts: Map<number, { phone: string }> } }).state.contacts.get(noNumber.id)!.phone = '';
  for (const [account, device] of [[unprovenA, 'a'], [proven, 'c']] as const) {
    const saved = await send('POST', '/api/push/tokens', { token: `ExponentPushToken[m296-account-device-${device}]`, platform: 'android' }, account.token);
    assert.equal(saved.statusCode, 200, saved.body);
  }
});

after(async () => {
  await app.close();
  mock.timers.reset();
});

test('m296: the count shown before sending — unproven numbers only, never the proven, the reviewer or a vouched one', async () => {
  clock(0, '10:00');
  assert.deepEqual(await count(), { members: 3, devices: 1, unverified: { accounts: 3, ready: 2, held: 0, unreachable: 1, days: 7, night: false, whatsapp: true } });
  // A moderator's question is the admin's alone, like every targeted audience; a guest gets nothing.
  assert.equal((await send('POST', '/api/admin/posts/reach', { audience: { type: 'unverified' } })).statusCode, 401);
});

test('m296: the first press — one notice per unproven number on the plain notice, the message only in their inboxes', async () => {
  clock(0, '10:00');
  // «رسالة الواتس اب: تحديث مهم» is chosen on purpose: the reminder never rides the post's own choice.
  const created = await publish({ notice: 'update' });
  assert.equal(created.statusCode, 201, created.body);
  firstPost = created.json().post.id as string;
  assert.deepEqual(await runOf(firstPost), { sent: 2, skipped: 0, unreachable: 1, failed: 0 });

  assert.deepEqual(noticesTo(unprovenA.wa).map((entry) => entry.template), ['club_inbox_notice']);
  assert.deepEqual(noticesTo(unprovenB.wa).map((entry) => entry.template), ['club_inbox_notice']);
  for (const account of [admin, proven, reviewer, vouched]) assert.equal(noticesTo(account.wa).length, 0, `no notice to ${account.wa}`);
  assert.equal(notices(), 2);

  // The app's notification: the unproven account's device only (the proven one holds a device too).
  for (let i = 0; i < 100 && pushed.filter((entry) => entry.data.postId === firstPost).length < 1; i += 1) await settle();
  assert.deepEqual(pushed.filter((entry) => entry.data.postId === firstPost).map((entry) => entry.to), ['ExponentPushToken[m296-account-device-a]']);

  // In the app: whoever must still prove his number reads it («لك خصيصًا»); nobody else knows it exists.
  const feed = await get('/api/posts?limit=50', unprovenA.token);
  assert.equal((feed.json().posts as { id: string; audience: string }[]).find((post) => post.id === firstPost)?.audience, 'member');
  assert.equal(await inFeed(firstPost, noNumber.token), true);
  for (const account of [proven, reviewer, vouched]) {
    assert.equal(await inFeed(firstPost, account.token), false);
    assert.equal((await get(`/api/posts/${firstPost}`, account.token)).statusCode, 404);
  }
  assert.equal(await inFeed(firstPost), false);
});

test('m296: a second press inside the week sends nothing again and says how many were skipped — the button and a new message alike', async () => {
  clock(0, '15:00');
  assert.deepEqual((await count()).unverified, { accounts: 3, ready: 0, held: 2, unreachable: 1, days: 7, night: false, whatsapp: true });
  const again = await press(firstPost);
  assert.equal(again.statusCode, 200, again.body);
  assert.equal(again.json().whatsapp, 'started');
  assert.deepEqual(await runOf(firstPost), { sent: 0, skipped: 2, unreachable: 1, failed: 0 });

  clock(2, '11:00');
  const other = await publish({ title: 'تذكير ثانٍ بتوثيق الرقم' });
  assert.equal(other.statusCode, 201, other.body);
  assert.deepEqual(await runOf(other.json().post.id as string), { sent: 0, skipped: 2, unreachable: 1, failed: 0 });
  assert.equal(notices(), 2);
});

test('m296: an account that proves its number between two presses drops out; a new unproven one is reminded', async () => {
  clock(3, '10:00');
  await prove(unprovenA);
  const late = await signUp('عمر الزهراني', 'm296.g+member@gmail.com');
  assert.deepEqual((await count()).unverified, { accounts: 3, ready: 1, held: 1, unreachable: 1, days: 7, night: false, whatsapp: true });

  assert.equal((await press(firstPost)).statusCode, 200);
  assert.deepEqual(await runOf(firstPost), { sent: 1, skipped: 1, unreachable: 1, failed: 0 });
  assert.equal(noticesTo(late.wa).length, 1);
  assert.equal(noticesTo(unprovenA.wa).length, 1, 'the account that proved its number hears nothing more');
  // And the message leaves his inbox: it did its work.
  assert.equal(await inFeed(firstPost, unprovenA.token), false);
  assert.equal(await inFeed(firstPost, late.token), true);
});

test('m296: refused at night (22:00, 03:00, 07:59 Riyadh), allowed at 08:00 and 21:59', async () => {
  const sentBefore = notices();
  const postsBefore = (await listed()).length;
  for (const [day, time] of [[3, '22:00'], [4, '03:00'], [4, '07:59']] as const) {
    clock(day, time);
    assert.equal((await count()).unverified?.night, true, time);
    const refusedNew = await publish({ title: `ليلًا ${time}` });
    assert.equal(refusedNew.statusCode, 400, `${time}: ${refusedNew.body}`);
    assert.deepEqual(refusedNew.json().error, { code: 'unverified_night', message: 'لا تُرسل رسائل واتساب بين 10 مساءً و8 صباحًا بتوقيت الرياض. أرسل التذكير بعد 8 صباحًا، أو جدوِله لوقت آخر.' });
    const refusedPress = await press(firstPost);
    assert.equal(refusedPress.statusCode, 400, `${time}: ${refusedPress.body}`);
    assert.equal(refusedPress.json().error.code, 'unverified_night');
  }
  // Nothing was saved and nothing left; a draft may still be written at night (it sends nothing).
  assert.equal((await listed()).length, postsBefore);
  assert.equal(notices(), sentBefore);
  assert.equal((await publish({ title: 'مسودة ليلية', status: 'draft' })).statusCode, 201);

  clock(4, '08:00');
  assert.equal((await count()).unverified?.night, false);
  const morning = await publish({ title: 'صباحًا 08:00' });
  assert.equal(morning.statusCode, 201, morning.body);
  // Allowed — and every number is still inside its week, so it says so instead of sending.
  assert.deepEqual(await runOf(morning.json().post.id as string), { sent: 0, skipped: 2, unreachable: 1, failed: 0 });

  clock(4, '21:59');
  const evening = await press(firstPost);
  assert.equal(evening.statusCode, 200, evening.body);
  assert.equal(evening.json().whatsapp, 'started');
  await runOf(firstPost);
  assert.equal(notices(), sentBefore);
});

test('m296: a try Meta refuses does not start the week; a number Meta calls undeliverable is not tried again', async () => {
  clock(5, '10:00');
  const outage = await signUp('ياسر العنزي', 'm296.h+member@gmail.com');
  const dead = await signUp('هاني السبيعي', 'm296.j+member@gmail.com');
  refused.set(outage.wa, '(#131000) Something went wrong');
  refused.set(dead.wa, '(#131026) Message undeliverable');
  assert.equal((await press(firstPost)).statusCode, 200);
  assert.deepEqual(await runOf(firstPost), { sent: 0, skipped: 2, unreachable: 1, failed: 2 });

  // The outage is over: that number is still owed its reminder; the undeliverable one is counted with the unreachable.
  refused.clear();
  clock(5, '12:00');
  assert.deepEqual((await count()).unverified, { accounts: 5, ready: 1, held: 2, unreachable: 2, days: 7, night: false, whatsapp: true });
  assert.equal((await press(firstPost)).statusCode, 200);
  assert.deepEqual(await runOf(firstPost), { sent: 1, skipped: 2, unreachable: 2, failed: 0 });
  assert.equal(noticesTo(outage.wa).length, 1);
  assert.equal(noticesTo(dead.wa).length, 0);
});

test('m296: when the week is over the same numbers may be reminded once more', async () => {
  // unprovenB was reminded on day 0 at 10:00: one minute before the week ends it is still held, one minute after it is not.
  clock(7, '09:59');
  assert.equal((await count()).unverified?.held, 3);
  clock(7, '10:01');
  assert.deepEqual((await count()).unverified, { accounts: 5, ready: 1, held: 2, unreachable: 2, days: 7, night: false, whatsapp: true });
  assert.equal((await press(firstPost)).statusCode, 200);
  assert.deepEqual(await runOf(firstPost), { sent: 1, skipped: 2, unreachable: 2, failed: 0 });
  assert.equal(noticesTo(unprovenB.wa).length, 2);
});

test('m296: a scheduled reminder follows the same rules at its moment; other kinds and the in-app composer are refused', async () => {
  clock(8, '09:00');
  const fresh = await signUp('راشد البقمي', 'm296.k+member@gmail.com');
  const at = new Date(DAY0 + 8 * DAY_MS + 13 * 3_600_000).toISOString();
  const scheduled = await publish({ title: 'تذكير مجدول', status: 'draft', schedule: { at, push: false, whatsapp: true } });
  assert.equal(scheduled.statusCode, 201, scheduled.body);
  const id = scheduled.json().post.id as string;
  assert.equal(notices(), 5);
  // A schedule that would send WhatsApp at night is refused by the scheduling rule itself (M293).
  const night = await publish({ title: 'مجدول ليلًا', status: 'draft', schedule: { at: new Date(DAY0 + 8 * DAY_MS + 23 * 3_600_000).toISOString(), push: false, whatsapp: true } });
  assert.equal(night.statusCode, 400, night.body);
  assert.equal(night.json().error.code, 'schedule_night');

  clock(8, '13:00');
  assert.equal((await built.postsSchedule.run(new Date(Date.now()))).published, id);
  // Only the number not reminded this week hears it; the others are skipped as on any press.
  assert.deepEqual(await runOf(id), { sent: 1, skipped: 3, unreachable: 2, failed: 0 });
  assert.equal(noticesTo(fresh.wa).length, 1);

  const event = await publish({ kind: 'event', event: { date: riyadhDay(Date.now() + 5 * DAY_MS), place: 'مقر النادي', onlineUrl: null } });
  assert.equal(event.statusCode, 400, event.body);
  assert.equal(event.json().error.code, 'unverified_kind');
  const inApp = await send('POST', '/api/admin/app/messages', { title: 'من التطبيق', body: 'نص', audience: { type: 'unverified' } }, adminToken);
  assert.equal(inApp.statusCode, 400, inApp.body);
  assert.equal(inApp.json().error.code, 'unverified_dashboard');
});

test('m296b: once Meta approves «club_verify_number» as Utility the reminder says it outright; re-classed as Marketing it rides the plain notice again', async () => {
  clock(20, '10:00');
  verifyTemplate = 'UTILITY';
  const before = noticesTo(unprovenB.wa).length;
  assert.equal((await press(firstPost)).statusCode, 200);
  await runOf(firstPost);
  assert.equal(noticesTo(unprovenB.wa).length, before + 1);
  assert.equal(noticesTo(unprovenB.wa).at(-1)?.template, 'club_verify_number');

  clock(30, '10:00');
  verifyTemplate = 'MARKETING';
  assert.equal((await press(firstPost)).statusCode, 200);
  await runOf(firstPost);
  assert.equal(noticesTo(unprovenB.wa).length, before + 2);
  assert.equal(noticesTo(unprovenB.wa).at(-1)?.template, 'club_inbox_notice');
});
