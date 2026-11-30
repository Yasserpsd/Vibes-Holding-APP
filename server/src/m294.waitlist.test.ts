import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { AGENDA_FULL_TEXT } from './agenda/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { DAY_MS, riyadhDay, riyadhDayStart } from './riyadh.js';
import { MemoryKV } from './store.js';
import { offersOpen, WAITLIST_HOLD_MS } from './waitlist.js';

// M294 (owner, 2026-11-29) «قائمة الانتظار»: a full event or a full HQ time offers a place in line; a freed seat is
// offered ONCE to the first in line by an app notification, held for him 12 hours, then goes to the next; offers
// leave only 08:00–22:00 Riyadh. Time is driven by the `now` handed to the sweep (the method the one-minute timer
// calls); nothing here sleeps for a hold. Every sweep time is in the future of the real clock, so what the routes
// answer (they read the real clock) agrees with what the sweeps did.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', AUTO_PUSH: '1' });

type PushMessage = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: PushMessage[] = [];
/** Expo's push service as the server sees it: every send accepted and kept. Nothing else leaves the process. */
const fetchStub: typeof fetch = async (input, init) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(input) !== 'https://exp.host/--/api/v2/push/send') return json({});
  const messages = JSON.parse(String(init?.body)) as PushMessage[];
  pushed.push(...messages);
  return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
};

const kv = new MemoryKV();
const hub = new MockHubClient();
let built: BuiltApp;
let app: BuiltApp['app'];

const bearer = (token?: string, lang?: 'en') => ({ ...(token ? { authorization: `Bearer ${token}` } : {}), ...(lang ? { 'x-app-lang': lang } : {}) });
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
/** Every call comes from its own address: the sign-up limiter counts per address, and this file opens many accounts. */
let caller = 0;
const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown> | undefined, token?: string, lang?: 'en') =>
  app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.94.${Math.floor((caller += 1) / 250)}.${(caller % 250) + 1}`, headers: bearer(token, lang) });
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

type Account = { token: string; id: number; device: string };
const NAMES = ['ناصر العلي', 'سالم القحطاني', 'فهد الدوسري', 'خالد المطيري', 'ماجد الشهري', 'تركي الحربي', 'بندر الزهراني', 'سعود الغامدي', 'نايف العتيبي'];
let serial = 0;
/** A verified account with one device; `member` makes it an active annual member (the mock hub's «+member@» rule). */
async function account(member = false): Promise<Account> {
  serial += 1;
  const name = NAMES[(serial - 1) % NAMES.length] ?? 'ناصر العلي';
  const registered = await send('POST', '/api/auth/register', { name, country: 'sa', phone: `05583294${String(serial).padStart(2, '0')}`, email: `m294.a${serial}${member ? '+member' : ''}@gmail.com`, password: 'secret123', persona: 'investor', bio: 'حساب اختبار قائمة الانتظار.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const token = verified.json().token as string;
  const device = `ExponentPushToken[m294-member-device-${serial}]`;
  assert.equal((await send('POST', '/api/push/tokens', { token: device, platform: 'android' }, token)).statusCode, 200);
  return { token, id: verified.json().me.id as number, device };
}

/** Riyadh wall-clock instants on the days after today: every sweep below runs at one of these. */
const riyadhAt = (days: number, time: string): number => riyadhDayStart(riyadhDay(Date.now() + days * DAY_MS)) + Number(time.slice(0, 2)) * 3_600_000 + Number(time.slice(3)) * 60_000;
const NOON = riyadhAt(1, '12:00');
const day = (days: number) => riyadhDay(Date.now() + days * DAY_MS);

const OFFER_AR = 'أصبح مقعدك متاحًا';
const HQ_OFFER_AR = 'الوقت الذي تنتظره أصبح متاحًا';
const offersTo = (who: Account, title = OFFER_AR) => pushed.filter((message) => message.to === who.device && message.title === title);
/** The offer leaves in the background: wait for the count, never past a second. */
async function waitOffers(who: Account, count: number, title = OFFER_AR) {
  for (let i = 0; i < 40 && offersTo(who, title).length < count; i += 1) await settle(25);
  await settle(40);
  assert.equal(offersTo(who, title).length, count, 'offers to this account');
}

let admin: Account;
async function event(over: Record<string, unknown> = {}): Promise<string> {
  const created = await send('POST', '/api/admin/agenda', { title: 'ملتقى الأعضاء الشهري', date: day(6), time: '19:00', mode: 'hq', feeSar: 0, open: true, ...over }, admin.token);
  assert.equal(created.statusCode, 201, created.body);
  return created.json().event.id as string;
}
type Seen = { full: boolean; waitlist: { id: string; place: number; state: string; holdUntil: string | null } | null; mine: { attendance: string; paid: boolean } | null; cancellable: boolean };
const seen = async (id: string, who?: Account): Promise<Seen> => {
  const answer = await get(`/api/agenda/${id}`, who?.token);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json().event as Seen;
};
const book = (id: string, who: Account, attendance: 'hq' | 'online' = 'hq', lang?: 'en') => send('POST', `/api/agenda/${id}/register`, { attendance }, who.token, lang);
const join = (id: string, who: Account) => send('POST', `/api/agenda/${id}/waitlist`, {}, who.token);

before(async () => {
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub });
  app = built.app;
  admin = await account();
});

after(async () => {
  await app.close();
});

test('m294: the sweep times of this file are real offer hours and real night hours', () => {
  assert.equal(offersOpen(NOON), true);
  assert.equal(offersOpen(riyadhAt(2, '00:01')), false);
  assert.equal(offersOpen(riyadhAt(2, '07:59')), false);
  assert.equal(offersOpen(riyadhAt(2, '08:00')), true);
  assert.equal(offersOpen(riyadhAt(2, '21:59')), true);
  assert.equal(offersOpen(riyadhAt(2, '22:00')), false);
  assert.equal(WAITLIST_HOLD_MS, 12 * 3_600_000);
});

test('m294: an event with no seats number behaves as before', async () => {
  const id = await event();
  const [a, b, c] = [await account(), await account(), await account()];
  for (const who of [a, b, c]) assert.equal((await book(id, who)).statusCode, 201);
  const mine = await seen(id, a);
  assert.deepEqual([mine.full, mine.waitlist, mine.mine?.paid], [false, null, true]);
  assert.equal((await seen(id)).full, false);
  // No line to join where nothing is limited, and the sweep has nothing to do.
  const refused = await join(id, admin);
  assert.deepEqual([refused.statusCode, refused.json().error.code], [409, 'not_full']);
  assert.deepEqual(await built.waitlist.sweep(NOON), { agenda: { offered: [], expired: [] }, hq: { offered: [], expired: [] } });
  const list = await get('/api/admin/agenda', admin.token);
  const row = (list.json().events as { id: string; seats?: number; counts: { hq: number; waiting: number } }[]).find((entry) => entry.id === id);
  assert.deepEqual([row?.seats ?? 0, row?.counts.hq, row?.counts.waiting], [0, 3, 0]);
});

test('m294: full → join → place in line → a seat frees → ONE offer → hold → expiry → the next, never at night', async () => {
  const id = await event({ seats: 2 });
  const [a, b, c, d, late] = [await account(), await account(), await account(), await account(), await account()];
  assert.equal((await book(id, a)).statusCode, 201);
  assert.equal((await book(id, b)).statusCode, 201);

  // Full for everyone else. An older bundle taps «تأكيد الحضور» and reads ONE clear sentence, in its language.
  assert.equal((await seen(id, c)).full, true);
  assert.equal((await seen(id)).full, true);
  const refused = await book(id, c);
  assert.deepEqual([refused.statusCode, refused.json().error.code, refused.json().error.message], [409, 'full', AGENDA_FULL_TEXT]);
  const refusedEn = await book(id, c, 'hq', 'en');
  assert.match(refusedEn.json().error.message, /^The in-person seats for this event are taken\./);

  // The line: places in order of arrival, a second tap answers the same place, a booked attendee cannot join.
  const first = await join(id, c);
  assert.deepEqual([first.statusCode, first.json().waitlist.place, first.json().waitlist.state], [201, 1, 'waiting']);
  assert.equal((await join(id, d)).json().waitlist.place, 2);
  assert.equal((await join(id, c)).json().waitlist.place, 1);
  assert.equal((await join(id, a)).json().error.code, 'already_registered');
  assert.deepEqual((await seen(id, d)).waitlist?.place, 2);

  // The dashboard reads the line by name and the seats taken.
  const admins = await get(`/api/admin/agenda/${id}/registrations`, admin.token);
  assert.deepEqual((admins.json().waitlist as { contactId: number; place: number }[]).map((row) => [row.contactId, row.place]), [[c.id, 1], [d.id, 2]]);
  assert.deepEqual(admins.json().seats, { limit: 2, taken: 2 });

  // Nothing is free: a sweep offers nothing and nobody hears anything.
  assert.deepEqual((await built.waitlist.sweep(NOON)).agenda, { offered: [], expired: [] });

  // A cancels (he paid nothing). The seat is the line's: someone new still finds the event full.
  assert.equal((await seen(id, a)).cancellable, true);
  assert.equal((await send('POST', `/api/agenda/${id}/cancel`, {}, a.token)).statusCode, 200);
  assert.equal((await seen(id, a)).mine, null);
  assert.equal((await seen(id, late)).full, true);
  assert.equal((await book(id, late)).json().error.code, 'full');

  // ONE offer, to the first in line; a second tick (and a third) repeats nothing.
  const offered = await built.waitlist.sweep(NOON);
  assert.deepEqual(offered.agenda, { offered: [first.json().waitlist.id], expired: [] });
  await waitOffers(c, 1);
  assert.deepEqual(await Promise.all([built.waitlist.sweep(NOON + 60_000), built.waitlist.sweep(NOON + 60_000)]).then((runs) => runs.map((run) => run.agenda.offered.length)), [0, 0]);
  assert.deepEqual((await built.waitlist.sweep(NOON + 3_600_000)).agenda, { offered: [], expired: [] });
  await waitOffers(c, 1);
  assert.equal(offersTo(d).length, 0);
  const offer = offersTo(c)[0];
  assert.equal(offer?.data.screen, `/agenda/${id}`);
  assert.match(offer?.body ?? '', /محجوز لك حتى/);

  // The held seat is C's for 12 hours: the app shows it, D is now first, and nobody else can take it.
  const held = await seen(id, c);
  assert.deepEqual([held.full, held.waitlist?.state, held.waitlist?.holdUntil], [false, 'offered', new Date(NOON + WAITLIST_HOLD_MS).toISOString()]);
  const waiting = await seen(id, d);
  assert.deepEqual([waiting.full, waiting.waitlist?.place, waiting.waitlist?.state], [true, 1, 'waiting']);
  assert.equal((await book(id, d)).json().error.code, 'full');
  // «طلباتي» carries the trace: the held seat for C, the place in line for D.
  const timeline = async (who: Account) => ((await get('/api/me/requests', who.token)).json().requests as { kind: string; status: string; rows: { label: string; value: string }[] }[]).filter((row) => row.kind === 'agenda');
  assert.deepEqual((await timeline(c)).map((row) => row.status), ['in_progress']);
  assert.deepEqual((await timeline(d)).map((row) => [row.status, row.rows.find((line) => line.label === 'ترتيبك في القائمة')?.value]), [['pending', '1']]);

  // C never confirms. The hold runs out after midnight: C leaves the line, and D is NOT woken at night.
  const midnight = NOON + WAITLIST_HOLD_MS + 60_000;
  assert.deepEqual((await built.waitlist.sweep(midnight)).agenda, { offered: [], expired: [first.json().waitlist.id] });
  assert.deepEqual((await built.waitlist.sweep(riyadhAt(2, '07:59'))).agenda, { offered: [], expired: [] });
  assert.equal(offersTo(d).length, 0);
  // 08:00: the seat goes to the next, once.
  assert.equal((await built.waitlist.sweep(riyadhAt(2, '08:00'))).agenda.offered.length, 1);
  assert.equal((await built.waitlist.sweep(riyadhAt(2, '08:01'))).agenda.offered.length, 0);
  await waitOffers(d, 1);
  await waitOffers(c, 1);

  // D confirms: the booking is his, the line is empty, and later sweeps stay silent.
  const confirmed = await book(id, d);
  assert.deepEqual([confirmed.statusCode, confirmed.json().registration.paid], [201, true]);
  const done = await seen(id, d);
  assert.deepEqual([done.mine?.paid, done.waitlist, done.full], [true, null, false]);
  assert.deepEqual((await get(`/api/admin/agenda/${id}/registrations`, admin.token)).json().waitlist, []);
  assert.deepEqual((await built.waitlist.sweep(riyadhAt(2, '09:00'))).agenda, { offered: [], expired: [] });
});

test('m294: raising the seats number offers the new seat; leaving a held seat passes it on; online takes no seat', async () => {
  const id = await event({ seats: 1, mode: 'both', onlineUrl: 'https://meet.example.com/m294' });
  const [a, b, c, online] = [await account(), await account(), await account(), await account()];
  assert.equal((await book(id, a)).statusCode, 201);
  // Online attendance is not limited: it confirms while the in-person seat is taken, and takes no seat.
  assert.equal((await seen(id, online)).full, true);
  assert.equal((await book(id, online, 'online')).statusCode, 201);
  assert.equal((await book(id, b)).json().error.code, 'full');
  const first = (await join(id, b)).json().waitlist as { id: string };
  const second = (await join(id, c)).json().waitlist as { id: string; place: number };
  assert.equal(second.place, 2);

  const start = riyadhAt(3, '10:00');
  assert.deepEqual((await built.waitlist.sweep(start)).agenda.offered, []);
  assert.equal((await send('PUT', `/api/admin/agenda/${id}`, { seats: 2 }, admin.token)).statusCode, 200);
  assert.deepEqual((await built.waitlist.sweep(start + 60_000)).agenda.offered, [first.id]);
  await waitOffers(b, 1);

  // B gives the held seat up himself: the next sweep hands it to C, with no wait for the 12 hours.
  assert.equal((await send('DELETE', `/api/agenda/${id}/waitlist`, undefined, b.token)).statusCode, 200);
  assert.equal((await seen(id, b)).waitlist, null);
  assert.deepEqual((await built.waitlist.sweep(start + 120_000)).agenda.offered, [second.id]);
  await waitOffers(c, 1);
  assert.equal(offersTo(b).length, 1);

  // The team takes C out of the line from the dashboard: the seat is free for anyone again.
  assert.equal((await send('DELETE', `/api/admin/agenda/${id}/waitlist/${second.id}`, undefined, admin.token)).statusCode, 200);
  assert.equal((await seen(id, b)).full, false);
  assert.equal((await book(id, b)).statusCode, 201);
});

test('m294: a checkout in progress holds the last seat; the member cancels only what he paid nothing for; the team removes a paid seat', async () => {
  const id = await event({ seats: 1, feeSar: 150 });
  const [payer, other, member] = [await account(), await account(), await account(true)];

  // The last seat is in a checkout: nobody else can start paying for it, but he may wait behind it.
  const started = await book(id, payer);
  assert.equal(started.statusCode, 201, started.body);
  const payment = started.json().payment as { id: string; status: string };
  assert.equal(payment.status, 'created');
  assert.equal((await book(id, other)).json().error.code, 'full');
  assert.equal((await join(id, other)).statusCode, 201);
  assert.deepEqual((await built.waitlist.sweep(Date.now())).agenda.offered, []);
  assert.equal((await send('POST', `/pay/mock/${payment.id}/complete`, { result: 'success' })).statusCode, 303);
  await built.payments.status();
  for (let i = 0; i < 40 && !(await seen(id, payer)).mine?.paid; i += 1) await settle(25);

  // A paid seat is not the member's to cancel: one sentence, and nothing changes.
  const paid = await seen(id, payer);
  assert.deepEqual([paid.mine?.paid, paid.cancellable], [true, false]);
  const refused = await send('POST', `/api/agenda/${id}/cancel`, {}, payer.token);
  assert.deepEqual([refused.statusCode, refused.json().error.code], [409, 'paid_booking']);
  assert.equal((await seen(id, payer)).mine?.paid, true);

  // The team removes it from the dashboard: the member hears once, the booking is kept as cancelled, the seat goes to the line.
  const rows = (await get(`/api/admin/agenda/${id}/registrations`, admin.token)).json().registrations as { id: string; contactId: number }[];
  const row = rows.find((entry) => entry.contactId === payer.id);
  const before = pushed.filter((message) => message.to === payer.device && message.data.type === 'request').length;
  assert.equal((await send('DELETE', `/api/admin/agenda/${id}/registrations/${row?.id}`, undefined, admin.token)).statusCode, 200);
  for (let i = 0; i < 40 && pushed.filter((message) => message.to === payer.device && message.data.type === 'request').length === before; i += 1) await settle(25);
  assert.equal(pushed.filter((message) => message.to === payer.device && message.data.type === 'request').length, before + 1);
  assert.equal((await seen(id, payer)).mine, null);
  const after_ = (await get(`/api/admin/agenda/${id}/registrations`, admin.token)).json() as { cancelled: { contactId: number; cancelledBy: string; amountSar: number }[] };
  assert.deepEqual(after_.cancelled.map((entry) => [entry.contactId, entry.cancelledBy, entry.amountSar]), [[payer.id, 'team', 150]]);
  const trace = ((await get('/api/me/requests', payer.token)).json().requests as { kind: string; status: string }[]).filter((entry) => entry.kind === 'agenda');
  assert.deepEqual(trace.map((entry) => entry.status), ['cancelled']);
  assert.equal((await built.waitlist.sweep(NOON)).agenda.offered.length, 1);
  await waitOffers(other, 1);

  // Inside the membership (nothing paid): the member cancels himself, before the event starts.
  const free = await event({ feeSar: 150, memberFeeSar: 0 });
  assert.equal((await book(free, member)).json().registration.paid, true);
  assert.equal((await seen(free, member)).cancellable, true);
  assert.equal((await send('POST', `/api/agenda/${free}/cancel`, {}, member.token)).statusCode, 200);
  assert.equal((await seen(free, member)).mine, null);
  assert.equal((await send('POST', `/api/agenda/${free}/cancel`, {}, member.token)).statusCode, 404);
  // He may book it again.
  assert.equal((await book(free, member)).statusCode, 201);

  // An event that already started is no longer his to cancel.
  const running = await event({ date: day(0), time: '00:00' });
  assert.equal((await book(running, member)).statusCode, 201);
  assert.equal((await seen(running, member)).cancellable, false);
  assert.equal((await send('POST', `/api/agenda/${running}/cancel`, {}, member.token)).json().error.code, 'started');
  // …and it has no waiting line either.
  const runningFull = await event({ date: day(0), time: '00:00', seats: 1 });
  assert.equal((await book(runningFull, member)).statusCode, 201);
  assert.equal((await join(runningFull, other)).json().error.code, 'closed');
});

test('m294: a full HQ time — the meeting room: join, place, ONE offer, hold, night, the next books', async () => {
  const [m1, m2, m3, m4] = [await account(true), await account(true), await account(true), await account(true)];
  const overview = await get('/api/hq', m1.token);
  const date = (overview.json().days as { date: string }[]).find((entry) => entry.date >= day(6))?.date ?? '';
  assert.ok(date, 'a bookable day a week ahead');
  type Slot = { time: string; available: boolean; waitable: boolean; waitlist: { id: string; place: number; state: string; holdUntil: string | null } | null };
  const slot = async (who: Account, time = '10:00'): Promise<Slot> => {
    const answer = await get(`/api/hq/slots?date=${date}&space=meeting&hours=1`, who.token);
    assert.equal(answer.statusCode, 200, answer.body);
    return (answer.json().slots as Slot[]).find((entry) => entry.time === time) as Slot;
  };
  const bookRoom = (who: Account) => send('POST', '/api/hq/visits', { date, time: '10:00', note: '', space: 'meeting', hours: 1 }, who.token);
  const wait = (who: Account, time = '10:00') => send('POST', '/api/hq/waitlist', { date, time, space: 'meeting', hours: 1 }, who.token);

  // Free: no line to join. Booked: full for the others, who may wait.
  assert.deepEqual([(await slot(m2)).available, (await slot(m2)).waitable], [true, false]);
  assert.equal((await wait(m2)).json().error.code, 'not_full');
  const booked = await bookRoom(m1);
  assert.equal(booked.statusCode, 200, booked.body);
  assert.deepEqual([(await slot(m2)).available, (await slot(m2)).waitable], [false, true]);
  assert.equal((await bookRoom(m2)).json().error.code, 'full');

  const first = await wait(m2);
  assert.deepEqual([first.statusCode, first.json().waitlist.place, first.json().waitlist.state], [201, 1, 'waiting']);
  assert.equal((await wait(m3)).json().waitlist.place, 2);
  assert.equal((await wait(m2)).json().waitlist.place, 1);
  // One place a day: the booking rule is one visit a day.
  assert.equal((await wait(m2, '11:00')).json().error.code, 'already_waiting');
  assert.equal((await wait(m1)).json().error.code, 'duplicate');
  assert.deepEqual((await slot(m3)).waitlist?.place, 2);
  assert.deepEqual(((await get('/api/hq/waitlist', m3.token)).json().waitlist as { place: number; date: string; time: string; endTime: string }[]).map((row) => [row.place, row.date, row.time, row.endTime]), [[2, date, '10:00', '11:00']]);
  const line = (await get('/api/admin/hq/waitlist', admin.token)).json().waitlist as { contactId: number; place: number; state: string }[];
  assert.deepEqual(line.map((row) => [row.contactId, row.place, row.state]), [[m2.id, 1, 'waiting'], [m3.id, 2, 'waiting']]);

  // Nothing free: nothing offered.
  assert.deepEqual((await built.waitlist.sweep(NOON)).hq, { offered: [], expired: [] });

  // The team cancels the booking from the dashboard (the member hears once): the time goes to the line, not to a newcomer.
  const cancelled = await send('POST', `/api/admin/hq/visits/${booked.json().visit.id}/cancel`, { note: '' }, admin.token);
  assert.deepEqual([cancelled.statusCode, cancelled.json().visit.status, cancelled.json().visit.cancelledBy], [200, 'cancelled', 'team']);
  assert.equal((await slot(m4)).available, false);
  assert.equal((await bookRoom(m4)).json().error.code, 'full');

  const offered = await built.waitlist.sweep(NOON);
  assert.deepEqual(offered.hq, { offered: [first.json().waitlist.id], expired: [] });
  await waitOffers(m2, 1, HQ_OFFER_AR);
  assert.deepEqual((await Promise.all([built.waitlist.sweep(NOON + 60_000), built.waitlist.sweep(NOON + 60_000)])).map((run) => run.hq.offered.length), [0, 0]);
  await waitOffers(m2, 1, HQ_OFFER_AR);
  assert.equal(offersTo(m3, HQ_OFFER_AR).length, 0);
  assert.equal(offersTo(m2, HQ_OFFER_AR)[0]?.data.screen, `/hq/book?kind=meeting&date=${date}&time=10:00&hours=1`);

  // Held for M2: his to book, taken for everyone else; M3 is first of those still waiting.
  const held = await slot(m2);
  assert.deepEqual([held.available, held.waitlist?.state, held.waitlist?.holdUntil], [true, 'offered', new Date(NOON + WAITLIST_HOLD_MS).toISOString()]);
  const waiting = await slot(m3);
  assert.deepEqual([waiting.available, waiting.waitlist?.place], [false, 1]);
  assert.equal((await bookRoom(m3)).json().error.code, 'full');
  const trace = ((await get('/api/me/requests', m2.token)).json().requests as { kind: string; status: string }[]).filter((row) => row.kind === 'hq');
  assert.deepEqual(trace.map((row) => row.status), ['in_progress']);

  // M2 lets it pass: out after the hold, M3 not woken at night, offered at 08:00, once.
  assert.deepEqual((await built.waitlist.sweep(NOON + WAITLIST_HOLD_MS + 60_000)).hq, { offered: [], expired: [first.json().waitlist.id] });
  assert.equal(offersTo(m3, HQ_OFFER_AR).length, 0);
  assert.equal((await built.waitlist.sweep(riyadhAt(2, '08:00'))).hq.offered.length, 1);
  assert.equal((await built.waitlist.sweep(riyadhAt(2, '08:05'))).hq.offered.length, 0);
  await waitOffers(m3, 1, HQ_OFFER_AR);

  // M3 books the held time (the usual pending booking); his place in line ends.
  const mine = await bookRoom(m3);
  assert.deepEqual([mine.statusCode, mine.json().visit.status], [200, 'pending']);
  assert.deepEqual((await get('/api/hq/waitlist', m3.token)).json().waitlist, []);
  assert.deepEqual((await get('/api/admin/hq/waitlist', admin.token)).json().waitlist, []);
  assert.deepEqual((await built.waitlist.sweep(riyadhAt(2, '09:00'))).hq, { offered: [], expired: [] });
});

test('m294: a full HQ visit time counts heads — the sixth waits, a member leaves the line himself', async () => {
  const members = [await account(true), await account(true), await account(true), await account(true), await account(true), await account(true), await account(true)];
  const overview = await get('/api/hq', members[0]?.token);
  const date = (overview.json().days as { date: string }[]).find((entry) => entry.date >= day(9))?.date ?? '';
  const purpose = (overview.json().content.purposes as string[])[1] ?? '';
  const visit = (who: Account) => send('POST', '/api/hq/visits', { date, time: '13:00', purpose, note: '' }, who.token);
  const wait = (who: Account) => send('POST', '/api/hq/waitlist', { date, time: '13:00' }, who.token);
  const [sixth, seventh] = [members[5] as Account, members[6] as Account];

  const visits: string[] = [];
  for (const who of members.slice(0, 5)) {
    const booked = await visit(who);
    assert.equal(booked.statusCode, 200, booked.body);
    visits.push(booked.json().visit.id as string);
  }
  assert.equal((await visit(sixth)).json().error.message, 'هذا الوقت مكتمل، اختر وقتًا آخر');
  const first = (await wait(sixth)).json().waitlist as { id: string; place: number };
  const second = (await wait(seventh)).json().waitlist as { id: string; place: number };
  assert.deepEqual([first.place, second.place], [1, 2]);

  // The sixth leaves the line himself; a member cancels his visit; the freed head goes to the seventh.
  assert.equal((await send('DELETE', `/api/hq/waitlist/${first.id}`, undefined, sixth.token)).statusCode, 200);
  assert.equal((await send('POST', `/api/hq/visits/${visits[0]}/cancel`, {}, members[0]?.token)).statusCode, 200);
  assert.deepEqual((await built.waitlist.sweep(NOON)).hq, { offered: [second.id], expired: [] });
  await waitOffers(seventh, 1, HQ_OFFER_AR);
  assert.equal(offersTo(sixth, HQ_OFFER_AR).length, 0);
  // The sixth comes back: the head is held for the seventh, so he waits again.
  assert.equal((await visit(sixth)).json().error.code, 'full');
  assert.equal((await visit(seventh)).statusCode, 200);
});
