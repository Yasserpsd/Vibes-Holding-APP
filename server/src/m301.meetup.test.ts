import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { AGENDA_GUESTS_PER_MEMBER, AGENDA_REGISTRATIONS_KEY, FEEDBACK_FROM_HOUR, FEEDBACK_UNTIL_HOUR, type AgendaRegistration } from './agenda/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { LogMailer } from './mail/mailer.js';
import { DAY_MS, riyadhDay, riyadhDayStart } from './riyadh.js';
import { MemoryKV } from './store.js';

// M301 (owner, 2026-11-29, the approved queue): (a) «دعوة ضيف مع العضو للملتقى» — a member with a confirmed in-person
// booking asks to bring ONE guest; the team approves or declines from the dashboard; an approved guest takes a seat
// under the M294 rules and the member holds a guest ticket the door accepts. (b) «سؤال واحد بعد الحضور» — whoever was
// verified at the door hears one notification the day after, 10:00–20:00 Riyadh; a happy answer leads to the store
// rating, an unhappy one's words reach the management. Sweeps are driven with their own `now`; nothing here sleeps.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', AUTO_PUSH: '1', NOTIFY_EMAIL: 'team@club.test' });

type PushMessage = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: PushMessage[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(input) !== 'https://exp.host/--/api/v2/push/send') return json({});
  const messages = JSON.parse(String(init?.body)) as PushMessage[];
  pushed.push(...messages);
  return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
};

const kv = new MemoryKV();
const hub = new MockHubClient();
const mailer = new LogMailer();
let built: BuiltApp;
let app: BuiltApp['app'];

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
let caller = 0;
const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown> | undefined, token?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.31.${Math.floor((caller += 1) / 250)}.${(caller % 250) + 1}`, headers: bearer(token) });
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

type Account = { token: string; id: number; device: string; name: string };
const NAMES = ['ناصر العلي', 'سالم القحطاني', 'فهد الدوسري', 'خالد المطيري', 'ماجد الشهري', 'تركي الحربي', 'بندر الزهراني', 'سعود الغامدي', 'نايف العتيبي'];
let serial = 0;
async function account(): Promise<Account> {
  serial += 1;
  const name = NAMES[(serial - 1) % NAMES.length] ?? 'ناصر العلي';
  const registered = await send('POST', '/api/auth/register', { name, country: 'sa', phone: `05583301${String(serial).padStart(2, '0')}`, email: `m301.a${serial}@gmail.com`, password: 'secret123', persona: 'investor', bio: 'حساب اختبار دعوة الضيف.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const token = verified.json().token as string;
  const device = `ExponentPushToken[m301-member-device-${serial}]`;
  assert.equal((await send('POST', '/api/push/tokens', { token: device, platform: 'android' }, token)).statusCode, 200);
  return { token, id: verified.json().me.id as number, device, name };
}

const riyadhAt = (days: number, time: string): number => riyadhDayStart(riyadhDay(Date.now() + days * DAY_MS)) + Number(time.slice(0, 2)) * 3_600_000 + Number(time.slice(3)) * 60_000;
const NOON = riyadhAt(1, '12:00');
const day = (days: number) => riyadhDay(Date.now() + days * DAY_MS);

const TICKET_READY = 'تذكرة ضيفك جاهزة';
const GUEST_WAITS = 'تمت الموافقة على ضيفك';
const GUEST_SORRY = 'بخصوص دعوة ضيفك';
const SEAT_OFFER = 'أصبح مقعدك متاحًا';
const QUESTION = 'كيف كانت الفعالية؟';
const pushesTo = (who: Account, title: string) => pushed.filter((message) => message.to === who.device && message.title === title);
async function waitPushes(who: Account, title: string, count: number) {
  for (let i = 0; i < 40 && pushesTo(who, title).length < count; i += 1) await settle(25);
  await settle(40);
  assert.equal(pushesTo(who, title).length, count, `«${title}» to this account`);
}

let admin: Account;
/** The first test's event: it is moved to today and its member is verified at the door, so he is asked the question too. */
let doorEvent = '';
async function event(over: Record<string, unknown> = {}): Promise<string> {
  const created = await send('POST', '/api/admin/agenda', { title: 'ملتقى الأعضاء الشهري', date: day(6), time: '19:00', mode: 'hq', feeSar: 0, open: true, ...over }, admin.token);
  assert.equal(created.statusCode, 201, created.body);
  return created.json().event.id as string;
}
type Guest = { canInvite: boolean; mine: { id: string; name: string; state: string } | null };
type Seen = { full: boolean; guest: Guest; feedback: 'ask' | null; mine: { attendance: string; paid: boolean } | null };
const seen = async (id: string, who?: Account): Promise<Seen> => {
  const answer = await get(`/api/agenda/${id}`, who?.token);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json().event as Seen;
};
const book = (id: string, who: Account, attendance: 'hq' | 'online' = 'hq') => send('POST', `/api/agenda/${id}/register`, { attendance }, who.token);
const invite = (id: string, who: Account, name = 'عبدالله الراشد', phone = '055 123 4567') => send('POST', `/api/agenda/${id}/guest`, { name, phone }, who.token);
type SheetGuest = { id: string; hostId: number; hostName: string; name: string; phone: string; state: string; cancelledBy?: string; attendedAt: string | null; passCode?: string };
type Sheet = { guests: SheetGuest[]; seats: { limit: number; taken: number }; feedback: { asked: number; happy: number; unhappy: number }; registrations: { id: string; contactId: number; attendedAt?: string | null }[] };
const sheet = async (id: string): Promise<Sheet> => {
  const answer = await get(`/api/admin/agenda/${id}/registrations`, admin.token);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json() as Sheet;
};
const decide = (id: string, guestId: string, approve: boolean) => send('POST', `/api/admin/agenda/${id}/guests/${guestId}/decision`, { approve }, admin.token);
const verify = (code: string) => send('POST', '/api/admin/agenda/verify', { code }, admin.token);
const ticketCode = async (id: string, who: Account, guest = false): Promise<string> => {
  const answer = await get(`/api/agenda/${id}/${guest ? 'guest-ticket' : 'ticket'}`, who.token);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json().ticket.code as string;
};
const guestMails = () => mailer.sent.filter((mail) => mail.subject.includes('طلب دعوة ضيف')).length;

before(async () => {
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub, mailer });
  app = built.app;
  admin = await account();
});

after(async () => {
  await app.close();
});

test('m301: a guest — the request, one only, the approval, the guest ticket verified at the door', async () => {
  assert.equal(AGENDA_GUESTS_PER_MEMBER, 1);
  const id = await event();
  const host = await account();

  // No booking, no guest: the button is not offered and the server refuses.
  assert.deepEqual((await seen(id, host)).guest, { canInvite: false, mine: null });
  const early = await invite(id, host);
  assert.deepEqual([early.statusCode, early.json().error.code], [409, 'not_confirmed']);

  assert.equal((await book(id, host)).statusCode, 201);
  assert.deepEqual((await seen(id, host)).guest, { canInvite: true, mine: null });
  assert.equal((await invite(id, host, 'ع', '0551234567')).statusCode, 400, 'a name is needed');
  assert.equal((await invite(id, host, 'عبدالله الراشد', 'رقم')).statusCode, 400, 'a mobile number is needed');

  const mailsBefore = guestMails();
  const asked = await invite(id, host);
  assert.equal(asked.statusCode, 201, asked.body);
  assert.deepEqual([asked.json().guest.canInvite, asked.json().guest.mine.state, asked.json().guest.mine.name], [false, 'pending', 'عبدالله الراشد']);
  await settle(60);
  assert.equal(guestMails(), mailsBefore + 1, 'the management is mailed about the request');
  assert.match(mailer.sent.filter((mail) => mail.subject.includes('طلب دعوة ضيف')).at(-1)?.text ?? '', /جوال الضيف: 0551234567/);

  // One guest per member per event.
  const second = await invite(id, host, 'سلطان الفهد', '0559876543');
  assert.deepEqual([second.statusCode, second.json().error.code], [409, 'guest_limit']);
  // A request is not a seat and not a ticket.
  assert.equal((await get(`/api/agenda/${id}/guest-ticket`, host.token)).statusCode, 404);

  // The dashboard: the request on the event sheet (never the ticket secret), and its count on the events table.
  const pending = await sheet(id);
  assert.equal(pending.guests.length, 1);
  const row = pending.guests[0] as SheetGuest;
  assert.deepEqual([row.state, row.name, row.phone, row.hostId, row.hostName, 'passCode' in row], ['pending', 'عبدالله الراشد', '0551234567', host.id, host.name, false]);
  const list = await get('/api/admin/agenda', admin.token);
  assert.equal((list.json().events as { id: string; counts: { guestRequests: number } }[]).find((entry) => entry.id === id)?.counts.guestRequests, 1);

  // The approval: no seats number on this event, so the guest is seated at once. The HOST hears; the guest has no account and nothing is sent to him.
  const pushesBefore = pushed.length;
  const approved = await decide(id, row.id, true);
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal(approved.json().guest.state, 'approved');
  await waitPushes(host, TICKET_READY, 1);
  assert.deepEqual(pushed.slice(pushesBefore).map((message) => message.to), [host.device], 'one notification, to the host only');
  // A second tap on «موافقة» changes nothing and repeats nothing.
  assert.equal((await decide(id, row.id, true)).json().guest.state, 'approved');
  await settle(80);
  assert.equal(pushesTo(host, TICKET_READY).length, 1);
  assert.equal((await seen(id, host)).guest.mine?.state, 'approved');

  // «تذكرة ضيف»: its own code, beside the member's ticket.
  const guestTicket = await get(`/api/agenda/${id}/guest-ticket`, host.token);
  assert.equal(guestTicket.statusCode, 200, guestTicket.body);
  const ticket = guestTicket.json().ticket as { name: string; guestOf: string; code: string; qr: string; attendance: string };
  assert.deepEqual([ticket.name, ticket.guestOf, ticket.attendance], ['عبدالله الراشد', host.name, 'hq']);
  assert.match(ticket.code, /^VCEV:/);
  assert.match(ticket.qr, /^data:image\/png;base64,/);
  const ownCode = await ticketCode(id, host);
  assert.notEqual(ticket.code, ownCode);

  // The door, before the day: the code is known and named as a guest, but entry is not open yet.
  const tooEarly = await verify(ticket.code);
  assert.deepEqual([tooEarly.json().valid, tooEarly.json().attendee.guestOf, tooEarly.json().attendee.name], [false, host.name, 'عبدالله الراشد']);
  assert.equal((await sheet(id)).guests[0]?.attendedAt, null);

  // The day of the event (the team moves it to today): the door accepts the guest ticket and names whose guest he is.
  assert.equal((await send('PUT', `/api/admin/agenda/${id}`, { date: day(0), time: '00:00' }, admin.token)).statusCode, 200);
  doorEvent = id;
  const door = await verify(ticket.code);
  assert.equal(door.statusCode, 200, door.body);
  assert.deepEqual([door.json().valid, door.json().attendee.guestOf, door.json().attendee.attendance], [true, host.name, 'hq']);
  assert.match(door.json().text, new RegExp(`ضيف العضو ${host.name}`));
  const own = await verify(ownCode);
  assert.deepEqual([own.json().valid, own.json().attendee.name, own.json().attendee.guestOf], [true, host.name, undefined]);
  // Attendance is recorded at the first scan, for both.
  const after = await sheet(id);
  assert.ok(after.guests[0]?.attendedAt, 'the guest came');
  assert.ok(after.registrations.find((entry) => entry.contactId === host.id)?.attendedAt, 'the member came');
  // The event has started: no new guest, no withdrawal.
  assert.equal((await seen(id, host)).guest.canInvite, false);
  assert.equal((await send('DELETE', `/api/agenda/${id}/guest`, undefined, host.token)).statusCode, 409);
});

test('m301: an online booking and an online-only event take no guest', async () => {
  const both = await event({ mode: 'both', onlineUrl: 'https://meet.example.com/room' });
  const viewer = await account();
  assert.equal((await book(both, viewer, 'online')).statusCode, 201);
  assert.equal((await seen(both, viewer)).guest.canInvite, false);
  const refused = await invite(both, viewer);
  assert.deepEqual([refused.statusCode, refused.json().error.code], [409, 'not_confirmed']);
  const online = await event({ mode: 'online', onlineUrl: 'https://meet.example.com/room' });
  assert.equal((await book(online, viewer, 'online')).statusCode, 201);
  assert.equal((await invite(online, viewer)).statusCode, 400);
});

test('m301: a full event — the approved guest waits, never jumps the line, and takes a freed seat in his turn', async () => {
  const id = await event({ seats: 2 });
  const [host, b, c] = [await account(), await account(), await account()];
  assert.equal((await book(id, host)).statusCode, 201);
  assert.equal((await book(id, b)).statusCode, 201);
  assert.equal((await send('POST', `/api/agenda/${id}/waitlist`, {}, c.token)).statusCode, 201);

  // The team approves on a FULL event: the guest waits for a seat, holds none, and has no ticket.
  assert.equal((await invite(id, host)).statusCode, 201);
  const guestId = (await sheet(id)).guests[0]?.id as string;
  const approved = await decide(id, guestId, true);
  assert.equal(approved.json().guest.state, 'waiting');
  await waitPushes(host, GUEST_WAITS, 1);
  assert.equal((await get(`/api/agenda/${id}/guest-ticket`, host.token)).statusCode, 404);
  assert.deepEqual((await sheet(id)).seats, { limit: 2, taken: 2 });
  assert.equal((await seen(id, host)).guest.mine?.state, 'waiting');

  // A seat frees: it goes to the member who was already in the line, not to the guest.
  assert.equal((await send('POST', `/api/agenda/${id}/cancel`, {}, b.token)).statusCode, 200);
  const first = await built.waitlist.sweep(NOON);
  assert.equal(first.agenda.offered.length, 1);
  await waitPushes(c, SEAT_OFFER, 1);
  assert.equal((await sheet(id)).guests[0]?.state, 'waiting');
  assert.equal((await book(id, c)).statusCode, 201);

  // Someone joins the line AFTER the approval: the guest is ahead of him. The next free seat is the guest's.
  const late = await account();
  assert.equal((await send('POST', `/api/agenda/${id}/waitlist`, {}, late.token)).statusCode, 201);
  assert.equal((await send('PUT', `/api/admin/agenda/${id}`, { seats: 3 }, admin.token)).statusCode, 200);
  // …and while that seat waits for the guest, nobody outside takes it (the page still reads full for a newcomer).
  assert.equal((await seen(id, b)).full, true);
  const second = await built.waitlist.sweep(NOON + 60_000);
  assert.deepEqual(second.agenda.offered, [], 'no offer to the one who came after the guest');
  await waitPushes(host, TICKET_READY, 1);
  assert.equal(pushesTo(late, SEAT_OFFER).length, 0);
  const seated = await sheet(id);
  assert.deepEqual([seated.guests[0]?.state, seated.seats], ['approved', { limit: 3, taken: 3 }]);
  assert.equal((await get(`/api/agenda/${id}/guest-ticket`, host.token)).statusCode, 200);
  // A second tick seats nobody twice and tells the host nothing more.
  await built.waitlist.sweep(NOON + 120_000);
  await settle(80);
  assert.equal(pushesTo(host, TICKET_READY).length, 1);

  // One more seat: now it is the turn of the member who came after.
  assert.equal((await send('PUT', `/api/admin/agenda/${id}`, { seats: 4 }, admin.token)).statusCode, 200);
  assert.equal((await built.waitlist.sweep(NOON + 180_000)).agenda.offered.length, 1);
  await waitPushes(late, SEAT_OFFER, 1);
});

test('m301: cancelling the member’s booking cancels his guest’s; a withdrawn request frees the limit, a declined one does not', async () => {
  const id = await event({ seats: 2 });
  const [host, other] = [await account(), await account()];
  assert.equal((await book(id, host)).statusCode, 201);
  assert.equal((await invite(id, host)).statusCode, 201);
  const guestId = (await sheet(id)).guests[0]?.id as string;
  assert.equal((await decide(id, guestId, true)).json().guest.state, 'approved');
  // The member and his guest hold the two seats.
  assert.deepEqual((await sheet(id)).seats, { limit: 2, taken: 2 });
  assert.equal((await seen(id, other)).full, true);
  const guestCode = await ticketCode(id, host, true);

  // The member cancels his own booking (he paid nothing): the guest goes with it, and both seats free.
  assert.equal((await send('POST', `/api/agenda/${id}/cancel`, {}, host.token)).statusCode, 200);
  const cancelled = await sheet(id);
  assert.deepEqual([cancelled.guests[0]?.state, cancelled.guests[0]?.cancelledBy, cancelled.seats], ['cancelled', 'booking', { limit: 2, taken: 0 }]);
  assert.equal((await get(`/api/agenda/${id}/guest-ticket`, host.token)).statusCode, 404);
  assert.equal((await verify(guestCode)).json().valid, false, 'the cancelled guest ticket opens no door');
  assert.equal((await seen(id, other)).full, false);
  // A cancelled request cannot be approved again.
  assert.equal((await decide(id, guestId, true)).statusCode, 409);

  // The team removes a booking: a request still under review goes with it too.
  const second = await account();
  assert.equal((await book(id, second)).statusCode, 201);
  assert.equal((await invite(id, second, 'سلطان الفهد', '+966559876543')).statusCode, 201);
  const row = (await sheet(id)).registrations.find((entry) => entry.contactId === second.id);
  assert.equal((await send('DELETE', `/api/admin/agenda/${id}/registrations/${row?.id}`, undefined, admin.token)).statusCode, 200);
  assert.deepEqual((await sheet(id)).guests.map((guest) => guest.state), ['cancelled', 'cancelled']);

  // The member takes his request back, then invites someone else: a withdrawn request does not count.
  const third = await account();
  assert.equal((await book(id, third)).statusCode, 201);
  assert.equal((await invite(id, third)).statusCode, 201);
  assert.equal((await send('DELETE', `/api/agenda/${id}/guest`, undefined, third.token)).statusCode, 200);
  assert.deepEqual((await seen(id, third)).guest, { canInvite: true, mine: null });
  assert.equal((await invite(id, third, 'سلطان الفهد', '0559876543')).statusCode, 201);
  // The team declines: the host is told once, his own booking stands, and he does not ask again for this event.
  const again = (await sheet(id)).guests.find((guest) => guest.hostId === third.id && guest.state === 'pending') as SheetGuest;
  assert.equal((await decide(id, again.id, false)).json().guest.state, 'declined');
  await waitPushes(third, GUEST_SORRY, 1);
  const mine = await seen(id, third);
  assert.deepEqual([mine.mine?.paid, mine.guest.canInvite, mine.guest.mine?.state], [true, false, 'declined']);
  assert.equal((await invite(id, third)).json().error.code, 'guest_limit');
  // A decline also takes back an approval already given: the seat frees.
  const fourth = await account();
  assert.equal((await book(id, fourth)).statusCode, 201);
  assert.equal((await invite(id, fourth)).statusCode, 201);
  const last = (await sheet(id)).guests.find((guest) => guest.hostId === fourth.id) as SheetGuest;
  assert.equal((await decide(id, last.id, true)).json().guest.state, 'waiting', 'third + fourth hold the two seats');
  assert.equal((await send('PUT', `/api/admin/agenda/${id}`, { seats: 3 }, admin.token)).statusCode, 200);
  await built.waitlist.sweep(NOON + 240_000);
  assert.deepEqual((await sheet(id)).seats, { limit: 3, taken: 3 });
  assert.equal((await decide(id, last.id, false)).json().guest.state, 'declined');
  assert.deepEqual((await sheet(id)).seats, { limit: 3, taken: 2 });
});

// ── the question after attending ─────────────────────────────────────────────

let asked: { id: string; a: Account; b: Account; c: Account; online: Account };

test('m301: the question — only the verified, once, never at night, never a burst over old events', async () => {
  assert.deepEqual([FEEDBACK_FROM_HOUR, FEEDBACK_UNTIL_HOUR], [10, 20]);
  // An event that ended before this feature ever ran, with an attendee the door did verify.
  const oldEvent = await event({ date: day(-3) });
  const veteran = await account();
  const stored = (await kv.get<{ registrations: AgendaRegistration[] }>(AGENDA_REGISTRATIONS_KEY))?.registrations ?? [];
  stored.push({ id: '5b1d6f0e-2f5c-4c0e-9a51-0d8f2f0a3301', eventId: oldEvent, contactId: veteran.id, name: veteran.name, phone: '0558330199', email: 'm301.old@gmail.com', personaLabel: '', attendance: 'hq', member: false, paid: true, paymentId: null, createdAt: new Date(Date.now() - 5 * DAY_MS).toISOString(), confirmedAt: new Date(Date.now() - 5 * DAY_MS).toISOString(), attendedAt: new Date(Date.now() - 3 * DAY_MS).toISOString() });
  await kv.set(AGENDA_REGISTRATIONS_KEY, { registrations: stored });
  // The very first run, in the middle of the asking hours: it only marks what is already over.
  assert.deepEqual(await built.meetup.sweepFeedback(riyadhAt(0, '12:00')), { asked: 0, events: [] });

  // Today's meetup: a and b come (the door scans their tickets), c booked and did not come, one attends online.
  const id = await event({ date: day(0), time: '', mode: 'both', onlineUrl: 'https://meet.example.com/room' });
  const [a, b, c, online] = [await account(), await account(), await account(), await account()];
  for (const who of [a, b, c]) assert.equal((await book(id, who)).statusCode, 201);
  assert.equal((await book(id, online, 'online')).statusCode, 201);
  for (const who of [a, b]) assert.equal((await verify(await ticketCode(id, who))).json().valid, true);
  // A second scan of the same ticket changes nothing.
  assert.equal((await verify(await ticketCode(id, a))).json().valid, true);
  asked = { id, a, b, c, online };

  // A two-day workshop that ends tomorrow, with one verified attendee: its question is due the day after tomorrow.
  const workshop = await event({ date: day(0), dates: [day(0), day(1)], time: '' });
  const student = await account();
  assert.equal((await book(workshop, student)).statusCode, 201);
  assert.equal((await verify(await ticketCode(workshop, student))).json().valid, true);

  const count = (who: Account) => pushesTo(who, QUESTION).length;
  // The same evening: the event is not over. The night after, and the early morning: nothing leaves.
  for (const when of [riyadhAt(0, '21:00'), riyadhAt(1, '00:30'), riyadhAt(1, '03:00'), riyadhAt(1, '09:59')]) {
    assert.deepEqual(await built.meetup.sweepFeedback(when), { asked: 0, events: [] });
  }
  await settle(80);
  assert.deepEqual([count(a), count(b)], [0, 0]);
  assert.equal((await seen(id, a)).feedback, null);

  // 10:00 the day after: the two who came hear ONE notification each; nobody else does.
  // (The first test's member was verified at today's door as well: he is the third. His guest has no account and is never asked.)
  const round = await built.meetup.sweepFeedback(riyadhAt(1, '10:00'));
  assert.deepEqual([round.asked, [...round.events].sort()], [3, [id, doorEvent].sort()]);
  await waitPushes(a, QUESTION, 1);
  await waitPushes(b, QUESTION, 1);
  const message = pushesTo(a, QUESTION)[0];
  assert.equal(message?.data.screen, `/agenda/${id}`);
  assert.deepEqual([count(c), count(online), count(veteran), count(student)], [0, 0, 0, 0]);
  assert.deepEqual([(await seen(id, a)).feedback, (await seen(id, c)).feedback, (await seen(id, online)).feedback, (await seen(id)).feedback], ['ask', null, null, null]);

  // Asked once: later ticks never ask again. The workshop's turn has not come: its last day is tomorrow.
  for (const when of [riyadhAt(1, '10:30'), riyadhAt(1, '19:59'), riyadhAt(2, '03:00')]) {
    assert.deepEqual(await built.meetup.sweepFeedback(when), { asked: 0, events: [] });
  }
  await settle(80);
  assert.equal(count(student), 0);
  // The day after the workshop's LAST day, inside the hours: its one attendee is asked, and nobody of the first event again.
  assert.deepEqual(await built.meetup.sweepFeedback(riyadhAt(2, '12:00')), { asked: 1, events: [workshop] });
  await waitPushes(student, QUESTION, 1);
  assert.deepEqual(await built.meetup.sweepFeedback(riyadhAt(8, '12:00')), { asked: 0, events: [] });
  await settle(80);
  assert.deepEqual([count(a), count(b), count(student), count(veteran)], [1, 1, 1, 0]);
  assert.equal((await sheet(id)).feedback.asked, 2);
});

test('m301: an event whose asking hours were missed is passed over, never asked late', async () => {
  // Its own store, so the order of the sweeps is this test's alone.
  const ownKv = new MemoryKV();
  const own = await buildApp({ config, kv: ownKv, hub: new MockHubClient(), fetchImpl: fetchStub, mailer: new LogMailer() });
  try {
    const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, token?: string) =>
      own.app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.32.0.${(caller += 1) % 250}`, headers: bearer(token) });
    const registered = await call('POST', '/api/auth/register', { name: 'راشد السبيعي', country: 'sa', phone: '0558330288', email: 'm301.late@gmail.com', password: 'secret123', persona: 'investor', bio: 'حساب اختبار السؤال.' });
    const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
    const token = verified.json().token as string;
    const device = 'ExponentPushToken[m301-late-device]';
    assert.equal((await call('POST', '/api/push/tokens', { token: device, platform: 'android' }, token)).statusCode, 200);
    assert.deepEqual(await own.meetup.sweepFeedback(riyadhAt(0, '12:00')), { asked: 0, events: [] });
    const created = await call('POST', '/api/admin/agenda', { title: 'لقاء المستثمرين', date: day(0), time: '', mode: 'hq', feeSar: 0, open: true }, token);
    const id = created.json().event.id as string;
    assert.equal((await call('POST', `/api/agenda/${id}/register`, { attendance: 'hq' }, token)).statusCode, 201);
    const code = (await call('GET', `/api/agenda/${id}/ticket`, undefined, token)).json().ticket.code as string;
    assert.equal((await call('POST', '/api/admin/agenda/verify', { code }, token)).json().valid, true);
    // The first look after the event is at 20:00 the day after (the hours are over), then the following noon.
    assert.deepEqual(await own.meetup.sweepFeedback(riyadhAt(1, '20:00')), { asked: 0, events: [] });
    assert.deepEqual(await own.meetup.sweepFeedback(riyadhAt(2, '12:00')), { asked: 0, events: [] });
    await settle(80);
    assert.equal(pushed.filter((entry) => entry.to === device && entry.title === QUESTION).length, 0);
    assert.equal((await call('POST', `/api/agenda/${id}/feedback`, { happy: true }, token)).statusCode, 404, 'nobody asked him');
  } finally {
    await own.app.close();
  }
});

test('m301: the answers — a happy one is counted, an unhappy one’s words reach the management once, two figures on the sheet', async () => {
  const { id, a, b, c } = asked;
  const answer = (who: Account, happy: boolean, text?: string) => send('POST', `/api/agenda/${id}/feedback`, { happy, ...(text === undefined ? {} : { text }) }, who.token);
  const managementMails = () => mailer.sent.filter((mail) => mail.text.includes('ملاحظة بعد حضور')).length;

  // Not asked (he did not come): no answer is taken.
  const stranger = await answer(c, true);
  assert.deepEqual([stranger.statusCode, stranger.json().error.code], [404, 'not_asked']);

  // Happy: counted, the card leaves his event page; a second answer changes nothing.
  const happy = await answer(a, true);
  assert.equal(happy.statusCode, 200, happy.body);
  assert.deepEqual(happy.json().answer, { happy: true, text: null });
  assert.equal((await seen(id, a)).feedback, null);
  assert.deepEqual((await answer(a, false, 'غيّرت رأيي')).json().answer, { happy: true, text: null });

  // Unhappy: counted at the tap, with no words yet nothing goes to the management.
  const mailsBefore = managementMails();
  assert.deepEqual((await answer(b, false)).json().answer, { happy: false, text: null });
  await settle(60);
  assert.equal(managementMails(), mailsBefore);
  assert.deepEqual((await sheet(id)).feedback, { asked: 2, happy: 1, unhappy: 1 });

  // His optional words: into his thread with the management (the dashboard row) and one mail.
  const words = 'القاعة كانت مزدحمة والصوت غير واضح';
  assert.deepEqual((await answer(b, false, words)).json().answer, { happy: false, text: words });
  await settle(80);
  assert.equal(managementMails(), mailsBefore + 1);
  const thread = await get('/api/contact', b.token);
  assert.equal(thread.statusCode, 200, thread.body);
  const messages = thread.json().messages as { from: string; text: string }[];
  assert.equal(messages.length, 1);
  assert.match(messages[0]?.text ?? '', /^ملاحظة بعد حضور «ملتقى الأعضاء الشهري»: القاعة كانت مزدحمة/);
  const rows = await get('/api/admin/contact', admin.token);
  assert.equal(rows.statusCode, 200, rows.body);
  assert.ok((rows.json().threads as { contactId: number; lastText: string }[]).some((row) => row.contactId === b.id && row.lastText.includes('القاعة كانت مزدحمة')));

  // Words are taken once; the figures stay one and one.
  assert.deepEqual((await answer(b, false, 'ملاحظة ثانية')).json().answer, { happy: false, text: words });
  await settle(60);
  assert.equal(managementMails(), mailsBefore + 1);
  assert.equal(((await get('/api/contact', b.token)).json().messages as unknown[]).length, 1);
  assert.deepEqual((await sheet(id)).feedback, { asked: 2, happy: 1, unhappy: 1 });
});
