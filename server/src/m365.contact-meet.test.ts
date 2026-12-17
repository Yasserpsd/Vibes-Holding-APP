import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import type { Me } from './auth/service.js';
import { loadConfig } from './config.js';
import { CONTACT_REQUEST_CATEGORY } from './directory/service.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import type { Mail, Mailer } from './mail/mailer.js';
import { availabilityKey, fitsAvailability, MAX_OFFERS_PER_DAY, MAX_ROUNDS, MEET_KEY, MEETING_MINUTES, MeetService, REMIND_BEFORE_MS, SUGGESTED_PER_DAY } from './meet/service.js';
import { localMoment } from './meet/time.js';
import type { PushMessage as ServicePush } from './push/service.js';
import { DAY_MS } from './riyadh.js';
import { MemoryKV } from './store.js';

// M365 (owner's approved 2.0.0 list, 2026-12-17), the three items on «طلب تواصل»:
//  (3)  accept / decline from the notification's buttons — the notification names its category and its request, and
//       the answer is idempotent whatever the phone repeats;
//  (19) «أوقات تواجدي» — a member's availability windows, read by nobody but him;
//  (8)  «اقترح موعد» — offer → pick / other times → confirmed → cancelled, each step told to the other side, one
//       reminder before the meeting and none for a cancelled or a missed one.
// Expo is a stub; the reminder is driven with its own `now` — nothing here sleeps for it.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'team@example.com', PUBLIC_URL: 'https://api.example.test' });

type Pushed = { to: string; title: string; body: string; data: Record<string, string>; categoryId?: string };
const pushed: Pushed[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(input) === 'https://exp.host/--/api/v2/push/send') {
    const messages = JSON.parse(String(init?.body)) as Pushed[];
    pushed.push(...messages);
    return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
  }
  return json({});
};

class CaptureMailer implements Mailer {
  readonly configured = true;
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<boolean> {
    this.sent.push(mail);
    return true;
  }
}

const kv = new MemoryKV();
/** The mock hub makes every verified account an admin; here only the team's own account is one. */
class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  private readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    if (op === 'admin_delete') return { ok: true, already: false, email: '', lang: 'ar' } as unknown as HubResponse;
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    if (contact && !contact.email.startsWith('m365.admin@')) return { ...response, contact: { ...contact, is_admin: 0, role: 'member', phone_verified: 1 } };
    if (contact) return { ...response, contact: { ...contact, phone_verified: 1 } };
    const account = (response as unknown as { account?: { email?: string; role?: string } }).account;
    if (op === 'admin_member' && account && !String(account.email ?? '').startsWith('m365.admin@')) return { ...response, account: { ...account, role: 'member' } } as unknown as HubResponse;
    return response;
  }
}
const mailer = new CaptureMailer();
let built: BuiltApp;
let app: BuiltApp['app'];

type Person = { key: string; token: string; me: Me; phone: string; email: string; device: string };
const people: Person[] = [];
const who = (key: string): Person => {
  const found = people.find((person) => person.key === key);
  assert.ok(found, `account ${key}`);
  return found;
};

let caller = 0;
const raw = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>, token?: string, lang?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.65.0.${(caller += 1) % 250}`, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(lang ? { 'x-app-lang': lang } : {}) } });

/** Every answer a member was given, with who it was given to: the privacy checks read them all. */
const answers: { viewer: string; url: string; body: string; cache: string }[] = [];
async function as(viewer: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>, lang?: string) {
  const response = await raw(method, url, payload, who(viewer).token, lang);
  answers.push({ viewer, url: `${method} ${url}`, body: response.body, cache: String(response.headers['cache-control'] ?? '') });
  return response;
}

async function signUp(key: string, name: string, email: string, phone: string, jobTitle: string): Promise<Person> {
  const registered = await raw('POST', '/api/auth/register', { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', jobTitle });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await raw('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const person: Person = { key, token: verified.json().token as string, me: verified.json().me as Me, phone, email, device: `ExponentPushToken[m365-device-${key}]` };
  assert.equal((await raw('POST', '/api/push/tokens', { token: person.device, platform: 'android' }, person.token)).statusCode, 200);
  people.push(person);
  return person;
}

const cardIdOf = async (key: string): Promise<string> => ((await raw('GET', '/api/directory/me', undefined, who(key).token)).json().card as { id: string }).id;
const adminRequests = async (): Promise<{ id: string; review: string }[]> => (await raw('GET', '/api/admin/directory', undefined, who('admin').token)).json().requests as { id: string; review: string }[];
/** A request sent and let through by the team: it reaches its member with his notification. Returns its id. */
async function reach(from: string, to: string): Promise<string> {
  const sent = await as(from, 'POST', '/api/directory/requests', { to: await cardIdOf(to) });
  assert.equal(sent.statusCode, 201, sent.body);
  const waiting = (await adminRequests()).filter((entry) => entry.review === 'waiting');
  assert.equal(waiting.length, 1);
  const id = (waiting[0] as { id: string }).id;
  assert.equal((await raw('POST', `/api/admin/directory/requests/${id}/approve`, {}, who('admin').token)).statusCode, 200);
  await settle();
  return id;
}
const pushesTo = (key: string) => pushed.filter((message) => message.to === who(key).device);
const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const QUARTER = 15 * 60_000;
/** An instant on a quarter hour, `hours` from now. */
const ahead = (hours: number, from = Date.now()): string => new Date(Math.ceil((from + hours * 3_600_000) / QUARTER) * QUARTER).toISOString();
type Meeting = { state: string; role: string; name: string; slots: string[]; at: string | null; round: number; canOffer: boolean; canPick: boolean; canAskOther: boolean; canCancel: boolean; cancelledByMe: boolean | null };
type Answer = { role: string; name: string; meeting: Meeting | null; canOffer: boolean; minutes: number; suggested: string[] };
const meetingFor = async (key: string, id: string, query = ''): Promise<Answer> => {
  const response = await as(key, 'GET', `/api/meet/requests/${id}${query}`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as Answer;
};

/** The accepted request between «a» (the requester) and «b»; and the one «c» sent to «a», still waiting for him. */
let accepted = '';

before(async () => {
  built = await buildApp({ config, kv, hub: new LeveledHub(), mailer, fetchImpl: fetchStub });
  app = built.app;
  await signUp('admin', 'ناصر العلي', 'm365.admin@gmail.com', '0558336510', 'مدير النادي');
  await signUp('a', 'سلمان الدوسري', 'm365.a+member@gmail.com', '0558336511', 'مدير استثمار');
  await signUp('b', 'خالد الشمري', 'm365.b+member@gmail.com', '0558336512', 'مؤسس شركة تقنية');
  await signUp('c', 'فهد المطيري', 'm365.c+member@gmail.com', '0558336513', 'مستشار مالي');
  await signUp('d', 'ماجد الحربي', 'm365.d+member@gmail.com', '0558336514', 'مطور عقاري');
  // Opening the directory gives each his card (M314).
  for (const key of ['a', 'b', 'c', 'd']) assert.equal((await raw('GET', '/api/directory', undefined, who(key).token)).statusCode, 200);
});

after(async () => {
  await app.close();
});

test('m365-3: the notification of a request names its category and its request; accept and decline from it are idempotent', async () => {
  const id = await reach('a', 'b');
  accepted = id;
  // What the app's «قبول» / «اعتذار» buttons hang on: the category, and the request the buttons answer.
  const told = pushesTo('b');
  assert.equal(told.length, 1);
  assert.deepEqual([told[0]?.title, told[0]?.categoryId, told[0]?.data.requestId, told[0]?.data.screen], ['طلب تواصل جديد', CONTACT_REQUEST_CATEGORY, id, '/directory/requests']);
  // Answered without the in-app dialog, so the notification itself says what an acceptance passes and what for.
  assert.ok(told[0]?.body.includes('سلمان الدوسري') && told[0].body.includes('واتساب') && told[0].body.includes('لأغراض الأعمال فقط'));
  assert.ok(!JSON.stringify(told).includes(who('a').phone.slice(1)));
  // No other notification of the server carries the category.
  assert.equal(pushed.filter((message) => message.categoryId).length, 1);

  // Only the member it reached may answer it — a stranger, the requester himself and no session at all are refused.
  assert.equal((await as('c', 'POST', `/api/directory/requests/${id}/accept`)).statusCode, 404);
  assert.equal((await as('a', 'POST', `/api/directory/requests/${id}/accept`)).statusCode, 404);
  assert.equal((await raw('POST', `/api/directory/requests/${id}/accept`)).statusCode, 401);

  // The button, pressed: accepted. The phone repeats it (the background task and the listener both fire, a retry
  // after a lost answer): the same 200, and nobody is told a second time.
  for (let press = 0; press < 3; press += 1) assert.equal((await as('b', 'POST', `/api/directory/requests/${id}/accept`)).statusCode, 200);
  await settle();
  const mine = (await as('b', 'GET', '/api/directory/requests')).json() as { incoming: { id: string; state: string }[] };
  assert.deepEqual(mine.incoming.map((entry) => [entry.id, entry.state]), [[id, 'accepted']]);
  assert.equal(pushesTo('a').filter((message) => message.title === 'قُبل طلب التواصل').length, 1);
  assert.equal(mailer.sent.filter((mail) => mail.subject.includes('قبول طلب تواصل')).length, 1);
  // «اعتذار» arriving after the acceptance (an old notification still on the screen) undoes nothing.
  assert.equal((await as('b', 'POST', `/api/directory/requests/${id}/decline`)).statusCode, 200);
  assert.equal(((await as('b', 'GET', '/api/directory/requests')).json() as { incoming: { state: string }[] }).incoming[0]?.state, 'accepted');

  // «اعتذار» from the notification, repeated: declined once, silent to the requester, and «قبول» after it changes nothing.
  const other = await reach('c', 'd');
  assert.equal(pushesTo('d')[0]?.data.requestId, other);
  for (let press = 0; press < 2; press += 1) assert.equal((await as('d', 'POST', `/api/directory/requests/${other}/decline`)).statusCode, 200);
  assert.equal((await as('d', 'POST', `/api/directory/requests/${other}/accept`)).statusCode, 200);
  await settle();
  assert.deepEqual(((await as('d', 'GET', '/api/directory/requests')).json() as { incoming: unknown[] }).incoming, []);
  assert.equal(pushesTo('c').length, 0);
  assert.equal(((await as('c', 'GET', '/api/directory/requests')).json() as { outgoing: { state: string }[] }).outgoing[0]?.state, 'pending');
});

test('m365-19: a member writes his availability windows; nobody else is ever given them', async () => {
  // «b» is free Sunday to Tuesday 10:00–13:00 and Thursday 16:00–18:00, on Dubai's clock.
  const mine = { timezone: 'Asia/Dubai', windows: [{ days: [2, 0, 1, 1], from: '10:00', to: '13:00' }, { days: [4], from: '16:00', to: '18:00' }] };
  const saved = await as('b', 'PUT', '/api/meet/availability', mine);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual([saved.json().timezone, saved.json().windows], ['Asia/Dubai', [{ days: [0, 1, 2], from: '10:00', to: '13:00' }, { days: [4], from: '16:00', to: '18:00' }]]);
  assert.deepEqual((await as('b', 'GET', '/api/meet/availability')).json().windows.length, 2);
  // Everybody else reads his own — empty — whatever he asks for; there is no address that names another member.
  assert.deepEqual([(await as('a', 'GET', '/api/meet/availability')).json().windows, (await as('a', 'GET', '/api/meet/availability')).json().timezone], [[], '']);
  assert.equal((await raw('GET', '/api/meet/availability')).statusCode, 401);
  assert.equal((await as('a', 'GET', `/api/meet/availability/${who('b').me.id}`)).statusCode, 404);

  // What is refused: a clock that is no clock, an end before the start, a range shorter than a meeting, no day, a
  // timezone nobody knows.
  for (const bad of [
    { timezone: 'Asia/Dubai', windows: [{ days: [0], from: '13:00', to: '10:00' }] },
    { timezone: 'Asia/Dubai', windows: [{ days: [0], from: '10:00', to: '10:00' }] },
    { timezone: 'Asia/Dubai', windows: [{ days: [0], from: '10:10', to: '12:00' }] },
    { timezone: 'Asia/Dubai', windows: [{ days: [0], from: '25:00', to: '26:00' }] },
    { timezone: 'Asia/Dubai', windows: [{ days: [], from: '10:00', to: '12:00' }] },
    { timezone: 'Mars/Olympus', windows: [{ days: [0], from: '10:00', to: '12:00' }] },
    { timezone: 'Asia/Dubai', windows: [{ days: [9], from: '10:00', to: '12:00' }] },
  ]) assert.equal((await as('a', 'PUT', '/api/meet/availability', bad)).statusCode, 400, JSON.stringify(bad));
  assert.equal((await as('a', 'PUT', '/api/meet/availability', { timezone: 'Asia/Riyadh', windows: [{ days: [0], from: '10:10', to: '12:00' }] }, 'en')).json().error.message, 'The end of a time range must be after its start.');
  assert.deepEqual((await as('a', 'GET', '/api/meet/availability')).json().windows, []);

  // The one use of the windows for somebody else: gold chips in the requester's picker — a few instants a day,
  // each inside the windows on «b»'s own clock.
  const stored = (await kv.get(availabilityKey(who('b').me.id))) as { timezone: string; windows: { days: number[]; from: string; to: string }[] };
  const first = await meetingFor('a', accepted, '?tz=Asia/Riyadh');
  assert.deepEqual([first.role, first.name, first.meeting, first.canOffer, first.minutes], ['requester', 'خالد الشمري', null, true, MEETING_MINUTES]);
  assert.ok(first.suggested.length > 0);
  const perDay = new Map<string, number>();
  for (const instant of first.suggested) {
    assert.ok(fitsAvailability(stored, Date.parse(instant)), instant);
    assert.ok(Date.parse(instant) > Date.now() + 59 * 60_000);
    const day = localMoment(Date.parse(instant), 'Asia/Riyadh')?.date as string;
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  for (const [day, count] of perDay) assert.ok(count <= SUGGESTED_PER_DAY, `${day}: ${count}`);
  // Six half hours fit a 10:00–13:00 window, and four are offered: the window's edges are not drawn.
  assert.ok([...perDay.values()].some((count) => count === SUGGESTED_PER_DAY));

  // The requester's own windows narrow the gold chips to what suits BOTH (Riyadh is an hour behind Dubai: his
  // 10:00–11:00 there is 09:00–10:00 on his own clock).
  assert.equal((await as('a', 'PUT', '/api/meet/availability', { timezone: 'Asia/Riyadh', windows: [{ days: [0, 1, 2], from: '09:00', to: '10:00' }] })).statusCode, 200);
  const both = (await meetingFor('a', accepted, '?tz=Asia/Riyadh')).suggested;
  assert.ok(both.length > 0 && both.length < first.suggested.length);
  for (const instant of both) assert.deepEqual([localMoment(Date.parse(instant), 'Asia/Dubai')?.minutes as number >= 600, (localMoment(Date.parse(instant), 'Asia/Dubai')?.minutes as number) + MEETING_MINUTES <= 660], [true, true], instant);
  assert.equal((await as('a', 'PUT', '/api/meet/availability', { timezone: 'Asia/Riyadh', windows: [] })).statusCode, 200);

  // The member who was asked gets no suggestions at all (he picks, he does not offer), and a member with nothing
  // written reads like one whose windows fit nothing: the same empty list.
  assert.deepEqual((await meetingFor('b', accepted)).suggested, []);

  // THE RULE: no answer given to anybody but «b» holds his windows, his timezone or a field that could carry them.
  for (const url of ['/api/directory', '/api/directory/requests', '/api/meet/meetings', `/api/directory/members/${await cardIdOf('b')}`]) await as('a', 'GET', url);
  for (const answer of answers.filter((entry) => entry.viewer !== 'b')) {
    // «b»'s timezone and the clock times only his windows hold are in nothing given to anybody else…
    assert.ok(!answer.body.includes('Asia/Dubai') && !answer.body.includes('"13:00"') && !answer.body.includes('"16:00"') && !answer.body.includes('"18:00"'), `${answer.url} → ${answer.viewer}`);
    // …and outside a member's own availability page no answer has a field that could carry windows at all.
    if (!answer.url.includes('/api/meet/availability')) assert.ok(!answer.body.includes('"windows"') && !answer.body.includes('"from"') && !answer.body.includes('"days"') && !answer.body.includes('"timezone"'), `${answer.url} → ${answer.viewer}`);
  }
  for (const answer of answers.filter((entry) => entry.url.includes('/api/meet/'))) assert.equal(answer.cache, 'no-store', answer.url);
});

test('m365-8: offer → other times → offer → pick → confirmed → cancelled; each step tells the other side once', async () => {
  const meetPushes = (key: string) => pushesTo(key).filter((message) => message.data.type === 'meeting');
  const slots = [ahead(30), ahead(26), ahead(50)];
  const sorted = [...slots].sort();

  // Who may do what. A request that is not accepted, and anybody outside the two, get the 404 of a missing request.
  const waiting = await reach('c', 'a');
  assert.equal((await as('c', 'GET', `/api/meet/requests/${waiting}`)).statusCode, 404);
  assert.equal((await as('c', 'POST', `/api/meet/requests/${waiting}/offer`, { slots })).statusCode, 404);
  assert.equal((await as('c', 'GET', `/api/meet/requests/${accepted}`)).statusCode, 404);
  assert.equal((await as('c', 'POST', `/api/meet/requests/${accepted}/cancel`)).statusCode, 404);
  assert.equal((await raw('GET', `/api/meet/requests/${accepted}`)).statusCode, 401);
  // Only the requester offers; the other member has nothing to pick yet.
  assert.equal((await as('b', 'POST', `/api/meet/requests/${accepted}/offer`, { slots })).statusCode, 403);
  assert.equal((await as('b', 'POST', `/api/meet/requests/${accepted}/pick`, { slot: slots[0] })).statusCode, 409);
  assert.equal((await as('b', 'POST', `/api/meet/requests/${accepted}/other-times`)).statusCode, 409);
  // Three different times, each on a quarter hour, an hour ahead at least and thirty days at most.
  for (const bad of [[slots[0], slots[1]], [slots[0], slots[0], slots[1]], [ahead(0.2), slots[0], slots[1]], [ahead(31 * 24), slots[0], slots[1]], [new Date(Date.parse(slots[0] as string) + 60_000).toISOString(), slots[1], slots[2]], ['tomorrow', slots[0], slots[1]]]) {
    assert.equal((await as('a', 'POST', `/api/meet/requests/${accepted}/offer`, { slots: bad })).statusCode, 400, JSON.stringify(bad));
  }
  assert.equal(meetPushes('b').length, 0);

  // OFFER. The other member is told once; the same three sent again (a second tap) tell nobody and change nothing.
  const offered = await as('a', 'POST', `/api/meet/requests/${accepted}/offer`, { slots });
  assert.equal(offered.statusCode, 200, offered.body);
  assert.deepEqual([offered.json().meeting.state, offered.json().meeting.slots, offered.json().meeting.round, offered.json().canOffer, offered.json().meeting.canCancel], ['offered', sorted, 1, false, true]);
  assert.equal((await as('a', 'POST', `/api/meet/requests/${accepted}/offer`, { slots: [...slots].reverse() })).statusCode, 200);
  await settle();
  assert.equal(meetPushes('b').length, 1);
  assert.deepEqual([meetPushes('b')[0]?.title, meetPushes('b')[0]?.data.screen, meetPushes('b')[0]?.data.requestId], ['مواعيد مقترحة للقاء', `/directory/meet/${accepted}`, accepted]);
  assert.ok(meetPushes('b')[0]?.body.includes('سلمان الدوسري'));
  // Other times while these wait are refused; the requester cannot pick for the other member.
  assert.equal((await as('a', 'POST', `/api/meet/requests/${accepted}/offer`, { slots: [ahead(70), ahead(71), ahead(72)] })).statusCode, 409);
  assert.equal((await as('a', 'POST', `/api/meet/requests/${accepted}/pick`, { slot: sorted[0] })).statusCode, 403);
  assert.equal((await as('a', 'POST', `/api/meet/requests/${accepted}/other-times`)).statusCode, 403);
  const seenByB = await meetingFor('b', accepted);
  assert.deepEqual([seenByB.role, seenByB.name, seenByB.meeting?.state, seenByB.meeting?.slots, seenByB.meeting?.canPick, seenByB.meeting?.canAskOther, seenByB.canOffer], ['listed', 'سلمان الدوسري', 'offered', sorted, true, true, false]);
  assert.deepEqual(((await as('b', 'GET', '/api/meet/meetings')).json() as { meetings: Meeting[] }).meetings.map((meeting) => [meeting.state, meeting.role, meeting.name]), [['offered', 'listed', 'سلمان الدوسري']]);
  assert.deepEqual(((await as('c', 'GET', '/api/meet/meetings')).json() as { meetings: Meeting[] }).meetings, []);

  // OTHER TIMES. The requester is told once, and may offer three new ones.
  for (let press = 0; press < 2; press += 1) assert.equal((await as('b', 'POST', `/api/meet/requests/${accepted}/other-times`)).statusCode, 200);
  await settle();
  assert.equal(meetPushes('a').length, 1);
  assert.equal(meetPushes('a')[0]?.title, 'طلب مواعيد أخرى');
  const asked = await meetingFor('a', accepted);
  assert.deepEqual([asked.meeting?.state, asked.meeting?.slots, asked.canOffer], ['reoffer', [], true]);
  assert.equal((await as('b', 'POST', `/api/meet/requests/${accepted}/pick`, { slot: sorted[0] })).statusCode, 409);
  const second = [ahead(28), ahead(52), ahead(76)];
  assert.equal((await as('a', 'POST', `/api/meet/requests/${accepted}/offer`, { slots: second })).statusCode, 200);
  await settle();
  assert.equal(meetPushes('b').length, 2);
  assert.equal((await meetingFor('b', accepted)).meeting?.round, 2);

  // PICK. A time that was not offered is refused; the pick confirms, tells the requester once, and repeats quietly.
  assert.equal((await as('b', 'POST', `/api/meet/requests/${accepted}/pick`, { slot: sorted[0] })).statusCode, 400);
  for (let press = 0; press < 2; press += 1) {
    const picked = await as('b', 'POST', `/api/meet/requests/${accepted}/pick`, { slot: second[1] });
    assert.equal(picked.statusCode, 200, picked.body);
    assert.deepEqual([picked.json().meeting.state, picked.json().meeting.at, picked.json().meeting.slots], ['confirmed', second[1], []]);
  }
  await settle();
  assert.equal(meetPushes('a').length, 2);
  assert.deepEqual([meetPushes('a')[1]?.title, meetPushes('a')[1]?.data.screen], ['تأكّد موعد اللقاء', `/directory/meet/${accepted}`]);
  // Confirmed: no new offer over it, and a different pick is refused.
  assert.equal((await as('a', 'POST', `/api/meet/requests/${accepted}/offer`, { slots })).statusCode, 409);
  assert.equal((await as('b', 'POST', `/api/meet/requests/${accepted}/pick`, { slot: second[0] })).statusCode, 409);
  const confirmed = await meetingFor('a', accepted);
  assert.deepEqual([confirmed.meeting?.state, confirmed.meeting?.at, confirmed.meeting?.canCancel, confirmed.canOffer, confirmed.suggested], ['confirmed', second[1], true, false, []]);

  // CANCEL, by either one: the other is told once; cancelled again, nobody is told.
  for (let press = 0; press < 2; press += 1) assert.equal((await as('b', 'POST', `/api/meet/requests/${accepted}/cancel`)).statusCode, 200);
  await settle();
  assert.equal(meetPushes('a').length, 3);
  assert.equal(meetPushes('a')[2]?.title, 'أُلغي موعد اللقاء');
  assert.equal(meetPushes('b').length, 2);
  const cancelled = await meetingFor('a', accepted);
  assert.deepEqual([cancelled.meeting?.state, cancelled.meeting?.cancelledByMe, cancelled.meeting?.at, cancelled.meeting?.canCancel, cancelled.canOffer], ['cancelled', false, null, false, true]);
  assert.equal((await meetingFor('b', accepted)).meeting?.cancelledByMe, true);

  // After it the requester may start again — up to the day's limit of offers for this member (two were sent above).
  assert.equal(MAX_OFFERS_PER_DAY, 3);
  assert.equal((await as('a', 'POST', `/api/meet/requests/${accepted}/offer`, { slots })).statusCode, 200);
  assert.equal((await as('a', 'POST', `/api/meet/requests/${accepted}/cancel`)).statusCode, 200);
  await settle();
  assert.equal(meetPushes('b')[3]?.title, 'أُلغي اقتراح الموعد');
  const refused = await as('a', 'POST', `/api/meet/requests/${accepted}/offer`, { slots }, 'en');
  assert.deepEqual([refused.statusCode, refused.json().error.code, refused.json().error.message], [429, 'daily_limit', "You have reached today's limit of suggestions to this member. You can try again tomorrow."]);

  // No contact detail, no account id and no e-mail rides on a meeting answer or a meeting notification.
  const meetAnswers = answers.filter((entry) => entry.url.includes('/api/meet/')).map((entry) => entry.body).join('\n') + JSON.stringify(pushed.filter((message) => message.data.type === 'meeting'));
  for (const person of people) assert.ok(!meetAnswers.includes(person.phone.slice(1)) && !meetAnswers.toLowerCase().includes(person.email), person.key);
  assert.ok(!meetAnswers.includes('contactId') && !meetAnswers.includes('requesterId') && !meetAnswers.includes('listedId'));
  // The team's support list: names, the state, the time — for the dashboard's account only.
  assert.equal((await as('a', 'GET', '/api/admin/meet')).statusCode, 403);
  const team = (await raw('GET', '/api/admin/meet', undefined, who('admin').token)).json() as { meetings: { requesterName: string; listedName: string; state: string }[] };
  assert.deepEqual(team.meetings.map((meeting) => [meeting.requesterName, meeting.listedName, meeting.state]), [['سلمان الدوسري', 'خالد الشمري', 'cancelled'], ['سلمان الدوسري', 'خالد الشمري', 'cancelled']]);
});

// The state machine and the reminder on their own clock: a service over its own store, the two members of one
// accepted request, and every notification kept.
function bench() {
  const store = new MemoryKV();
  const sent: { to: number; message: ServicePush }[] = [];
  const pair = { requestId: '11111111-1111-4111-8111-111111111111', requesterId: 7, listedId: 9, requesterName: 'سلمان', listedName: 'خالد' };
  const service = new MeetService({
    kv: store,
    directory: { acceptedPair: async (contactId, requestId) => (requestId !== pair.requestId || (contactId !== 7 && contactId !== 9) ? null : { ...pair, role: contactId === 7 ? 'requester' : 'listed' }) },
    push: { sendTo: async (to, messageOf) => void sent.push({ to, message: messageOf('ar') }) },
  });
  return { store, sent, service, id: pair.requestId };
}
const T0 = Date.parse('2026-12-20T08:00:00.000Z');
const at = (hours: number): string => new Date(T0 + hours * 3_600_000).toISOString();

test('m365-8: a thread ends by itself — offered times that went by, a meeting that took place, three rounds without a time', async () => {
  const { service, sent, id } = bench();
  // Every offered time went by unanswered: the thread reads «expired», nothing is left to pick, and the requester offers again.
  await service.offer(7, id, [at(2), at(3), at(4)], T0);
  assert.deepEqual((await service.read(9, id, '', T0 + 2.5 * 3_600_000)).meeting?.slots, [at(3), at(4)]);
  const gone = await service.read(7, id, '', T0 + 5 * 3_600_000);
  assert.deepEqual([gone.meeting?.state, gone.meeting?.slots, gone.canOffer, gone.meeting?.canCancel], ['expired', [], true, false]);
  await assert.rejects(service.pick(9, id, at(4), T0 + 5 * 3_600_000), { code: 'no_offer' });
  await assert.rejects(service.otherTimes(9, id, T0 + 5 * 3_600_000), { code: 'no_offer' });
  // A time that went by cannot be picked while a later one still stands.
  const day2 = T0 + DAY_MS;
  await service.offer(7, id, [at(26), at(30), at(31)], day2);
  await assert.rejects(service.pick(9, id, at(26), day2 + 2.5 * 3_600_000), { code: 'slot_passed' });
  await service.pick(9, id, at(30), day2 + 2.5 * 3_600_000);
  // The meeting took place: «past», and the requester may suggest another one.
  const held = await service.read(7, id, '', day2 + 6 * 3_600_000 + MEETING_MINUTES * 60_000);
  assert.deepEqual([held.meeting?.state, held.canOffer, held.meeting?.canCancel], ['past', true, false]);
  const before = sent.length;
  await service.cancel(7, id, day2 + 7 * 3_600_000);
  assert.equal(sent.length, before);

  // Three offers in one thread and still no time: the app stops there and points at WhatsApp (they hold each other's number).
  const day3 = T0 + 2 * DAY_MS;
  assert.equal(MAX_ROUNDS, 3);
  await service.offer(7, id, [at(60), at(61), at(62)], day3);
  await service.otherTimes(9, id, day3);
  await service.offer(7, id, [at(63), at(64), at(65)], day3);
  await service.otherTimes(9, id, day3);
  await service.offer(7, id, [at(66), at(67), at(68)], day3);
  const last = await service.read(9, id, '', day3);
  assert.deepEqual([last.meeting?.round, last.meeting?.canPick, last.meeting?.canAskOther], [3, true, false]);
  await assert.rejects(service.otherTimes(9, id, day3), { code: 'rounds_limit' });
  await service.pick(9, id, at(67), day3);
  assert.equal((await service.read(7, id, '', day3)).meeting?.state, 'confirmed');
});

test('m365-8: one reminder before a confirmed meeting — never twice, never late, never for a cancelled one', async () => {
  const reminders = (sent: { to: number; message: ServicePush }[]) => sent.filter((entry) => entry.message.data?.reason === 'reminder');
  const meetingAt = T0 + 48 * 3_600_000;

  const { service, sent, store, id } = bench();
  await service.offer(7, id, [at(24), at(48), at(72)], T0);
  await service.pick(9, id, at(48), T0 + 3_600_000);
  // Far from it: nothing. An hour away: one notification to each of the two, that opens the meeting.
  assert.deepEqual(await service.tick(meetingAt - REMIND_BEFORE_MS - 60_000), { reminded: 0 });
  assert.deepEqual(await service.tick(meetingAt - REMIND_BEFORE_MS + 60_000), { reminded: 1 });
  assert.deepEqual(reminders(sent).map((entry) => [entry.to, entry.message.title, entry.message.kind, entry.message.data?.screen]), [[7, 'تذكير بموعد اللقاء', 'booking', `/directory/meet/${id}`], [9, 'تذكير بموعد اللقاء', 'booking', `/directory/meet/${id}`]]);
  assert.ok(reminders(sent)[0]?.message.body.includes('خالد') && reminders(sent)[1]?.message.body.includes('سلمان'));
  // The next ticks, and a server that restarted on the same store, send nothing more.
  assert.deepEqual(await service.tick(meetingAt - 30 * 60_000), { reminded: 0 });
  const restarted = new MeetService({ kv: store, directory: { acceptedPair: async () => null }, push: { sendTo: async (to, messageOf) => void sent.push({ to, message: messageOf('ar') }) } });
  assert.deepEqual(await restarted.tick(meetingAt - 20 * 60_000), { reminded: 0 });
  assert.equal(reminders(sent).length, 2);

  // A server that was down through the whole hour sends no backlog after the meeting's time.
  const late = bench();
  await late.service.offer(7, late.id, [at(24), at(48), at(72)], T0);
  await late.service.pick(9, late.id, at(48), T0 + 3_600_000);
  assert.deepEqual(await late.service.tick(meetingAt + 60_000), { reminded: 0 });
  assert.deepEqual(await late.service.tick(meetingAt + 5 * DAY_MS), { reminded: 0 });
  assert.equal(reminders(late.sent).length, 0);

  // Cancelled before its hour: no reminder. And one confirmed inside its own last hour: the confirmation was the reminder.
  const off = bench();
  await off.service.offer(7, off.id, [at(24), at(48), at(72)], T0);
  await off.service.pick(9, off.id, at(48), T0 + 3_600_000);
  await off.service.cancel(7, off.id, T0 + 2 * 3_600_000);
  assert.deepEqual(await off.service.tick(meetingAt - 30 * 60_000), { reminded: 0 });
  const near = bench();
  await near.service.offer(7, near.id, [at(2), at(3), at(4)], T0);
  await near.service.pick(9, near.id, at(2), T0 + 90 * 60_000);
  assert.deepEqual(await near.service.tick(T0 + 100 * 60_000), { reminded: 0 });
  assert.equal(reminders(off.sent).length + reminders(near.sent).length, 0);
  // An offer nobody answered is no meeting: nothing to remind of.
  const open = bench();
  await open.service.offer(7, open.id, [at(2), at(3), at(4)], T0);
  assert.deepEqual(await open.service.tick(T0 + 90 * 60_000), { reminded: 0 });
});

test('m365-8: a deleted account takes its windows and its meetings with it', async () => {
  // «d» accepts «a» and keeps windows; the two hold a running offer.
  const id = await reach('a', 'd');
  assert.equal((await as('d', 'POST', `/api/directory/requests/${id}/accept`)).statusCode, 200);
  assert.equal((await as('d', 'PUT', '/api/meet/availability', { timezone: 'Asia/Riyadh', windows: [{ days: [3], from: '09:00', to: '11:00' }] })).statusCode, 200);
  // The day's limit of offers is counted per request: this one is a fresh count.
  assert.equal((await as('a', 'POST', `/api/meet/requests/${id}/offer`, { slots: [ahead(100), ahead(101), ahead(102)] })).statusCode, 200);
  const doc = async () => JSON.stringify(await kv.get(MEET_KEY));
  assert.ok((await doc()).includes(id));
  assert.ok(await kv.get(availabilityKey(who('d').me.id)));
  assert.ok(((await as('a', 'GET', '/api/meet/meetings')).json() as { meetings: { requestId: string }[] }).meetings.some((meeting) => meeting.requestId === id));

  // The dashboard's «حذف الحساب»: the directory forgets him, and with that one action so does this file.
  const removed = await raw('POST', `/api/admin/accounts/${who('d').me.id}/delete`, { note: 'طلب العضو حذف حسابه', confirm: true }, who('admin').token);
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal(await kv.get(availabilityKey(who('d').me.id)), null);
  assert.ok(!(await doc()).includes(id));
  assert.ok(!((await as('a', 'GET', '/api/meet/meetings')).json() as { meetings: { requestId: string }[] }).meetings.some((meeting) => meeting.requestId === id));
  assert.equal((await as('a', 'GET', `/api/meet/requests/${id}`)).statusCode, 404);
  // The other pair's history is untouched.
  assert.ok((await doc()).includes(accepted));
  // And no reminder is owed to anybody for a meeting that is gone.
  const reminder = new MeetService({ kv, directory: { acceptedPair: async () => null } });
  assert.deepEqual(await reminder.tick(Date.now() + 100 * 3_600_000), { reminded: 0 });
});
