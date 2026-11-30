import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { AGENDA_REGISTRATIONS_KEY } from './agenda/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { DIRECTORY_KEY } from './directory/service.js';
import { HQ_VISITS_KEY } from './hq/service.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { APP_STORE_URL, PLAY_STORE_URL } from './legal/applink.js';
import { RENEWAL_KEY } from './renewal/service.js';
import { ANNIVERSARY_LATE_DAYS, anniversaryNear, dayGap, membershipStart, shiftYears, YEAR_SCREEN, yearWindow } from './renewal/year.js';
import { LEDGER_KEY } from './requests/service.js';
import { DAY_MS, riyadhDay, riyadhDayStart } from './riyadh.js';
import { MemoryKV } from './store.js';

// M305, on M299's renewal code: the club's greeting on the anniversary of joining, and «عامك مع النادي» with the
// text the member may share. The sweep is driven through `run(now)`; the mock hub's own clock is the real one, so
// every instant is placed against the first day derived from what the hub answered (`membershipStart`).
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', RENEWAL_REMINDERS: 'on' });
const HOUR = 3_600_000;

type Pushed = { to: string; title: string; body: string; data: Record<string, string> };
let pushed: Pushed[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  if (String(input) !== 'https://exp.host/--/api/v2/push/send') throw new Error(`unexpected fetch: ${String(input)}`);
  const messages = JSON.parse(String(init?.body)) as Pushed[];
  pushed.push(...messages);
  return new Response(JSON.stringify({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) }), { status: 200 });
};

const kv = new MemoryKV();
const hub = new MockHubClient();
let built: BuiltApp;
let caller = 0;
const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, token?: string, lang?: string) =>
  built.app.inject({ method, url, payload, remoteAddress: `10.98.0.${(caller += 1) % 250}`, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(lang ? { 'x-app-lang': lang } : {}) } });

type MockRow = { isMember: boolean; memberStartedAt: number | null; memberDays: number; honoraryAt?: number | null };
const mockRow = (id: number): MockRow => {
  const row = (hub as unknown as { contacts: Map<number, MockRow> }).contacts.get(id);
  assert.ok(row, 'the mock hub holds the account');
  return row;
};

let seq = 0;
type Member = { token: string; id: number; device: string; phone: string; email: string; name: string };

/** A new account with a running membership (`days` from now; null = never a member) and one device. */
async function member(name: string, days: number | null, lang?: string): Promise<Member> {
  seq += 1;
  const tail = String(seq).padStart(2, '0');
  const phone = `05533051${tail}`;
  const email = `m305.${tail}@gmail.com`;
  const registered = await call('POST', '/api/auth/register', { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', jobTitle: 'مدير استثمار' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const token = verified.json().token as string;
  const id = verified.json().me.id as number;
  if (days !== null) {
    await hub.call('activate_member', { contact_id: id, days, reference: `m305-${tail}`, product: 'annual' });
    assert.equal((await call('POST', '/api/membership/sync', {}, token)).statusCode, 200);
  }
  const device = `ExponentPushToken[m305device${tail}]`;
  assert.equal((await call('POST', '/api/push/tokens', { token: device, platform: 'ios' }, token, lang)).statusCode, 200);
  return { token, id, device, phone, email, name };
}

/** The membership began `ago` days before now (real time) and runs `days` days in all. */
const began = (who: Member, ago: number, days: number): void => {
  Object.assign(mockRow(who.id), { isMember: true, memberStartedAt: Date.now() - ago * DAY_MS, memberDays: days });
};

/** The first day of the membership, derived from the hub's own answer — the day the server will greet on. */
async function startOf(who: Member): Promise<string> {
  const contact = (await hub.call('member_status', { contact_id: who.id })).contact;
  assert.ok(contact, 'the hub knows the account');
  const start = membershipStart(contact);
  assert.ok(start, 'the hub gave a first day');
  return start;
}

/** An instant on a Riyadh day (plus `shift` days) at this hour. */
const on = (day: string, hour = 11, shift = 0): number => riyadhDayStart(day) + shift * DAY_MS + hour * HOUR;
const to = (who: Member): Pushed[] => pushed.filter((entry) => entry.to === who.device);
const greetings = (who: Member): Pushed[] => to(who).filter((entry) => entry.data.kind === 'anniversary');
const sentTo = (result: { sent: { contactId: number; kind: string }[] }, who: Member) => result.sent.filter((entry) => entry.contactId === who.id);
const daysAgo = (count: number): string => new Date(Date.now() - count * DAY_MS).toISOString();

before(async () => {
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub });
});

after(async () => {
  await built.app.close();
});

test('m305: the dates — the first day, its anniversaries, the window the year page counts', () => {
  assert.equal(shiftYears('2024-02-29', 1), '2025-02-28', '29 February lands on the 28th');
  assert.equal(shiftYears('2025-11-30', -1), '2024-11-30');
  assert.equal(dayGap('2026-11-28', '2026-11-30'), 2);
  assert.deepEqual(anniversaryNear('2025-11-30', '2026-11-30', 2), { date: '2026-11-30', years: 1 });
  assert.deepEqual(anniversaryNear('2024-11-30', '2026-12-02', 2), { date: '2026-11-30', years: 2 });
  assert.equal(anniversaryNear('2025-11-30', '2026-12-03', 2), null, 'three days late is too late');
  assert.equal(anniversaryNear('2025-11-30', '2026-11-29', 2), null, 'never before the day');
  assert.equal(anniversaryNear('2026-11-30', '2026-11-30', 2), null, 'the first day is not an anniversary');
  assert.deepEqual(anniversaryNear('2025-12-31', '2027-01-01', 2), { date: '2026-12-31', years: 1 }, 'a late day across the new year');
  // The first year counts from the first day; right after an anniversary the page still tells the year that ended.
  assert.deepEqual(yearWindow('2026-01-10', '2026-06-01'), { from: '2026-01-10', years: 0, whole: true });
  assert.deepEqual(yearWindow('2025-11-30', '2026-11-30'), { from: '2025-11-30', years: 1, whole: true });
  assert.deepEqual(yearWindow('2024-11-30', '2026-12-20'), { from: '2025-11-30', years: 2, whole: false });
  assert.deepEqual(yearWindow('2024-11-30', '2026-06-01'), { from: '2025-11-30', years: 1, whole: false });
  // A paid period of whole years is taken back by calendar years: its anniversary is its end date.
  const paid = { honorary: 0, partner: 0, member_end: '2028-03-10', member_days: 365 } as Parameters<typeof membershipStart>[0];
  assert.equal(membershipStart(paid), '2027-03-10');
  assert.equal(membershipStart({ ...paid, member_days: 100 }), '2027-12-01');
  assert.equal(membershipStart({ ...paid, member_days: 0 }), null);
  assert.equal(membershipStart({ ...paid, honorary: 1, honorary_since: '2025-05-01' }), '2025-05-01');
  assert.equal(membershipStart({ ...paid, honorary: 1, honorary_since: '' }), null, 'an honorary membership with no known day has no anniversary');
});

test('m305: the greeting goes once on the anniversary — not twice that day, not the next days, and again a year later', async () => {
  const who = await member('فيصل الدوسري', 365);
  began(who, 800, 1500);
  const start = await startOf(who);
  const first = shiftYears(start, 1);
  pushed = [];
  assert.deepEqual(sentTo(await built.renewal.run(on(first, 11, -1)), who), [], 'the day before: nothing');
  assert.deepEqual(sentTo(await built.renewal.run(on(first)), who), [{ contactId: who.id, kind: 'anniversary' }]);
  assert.equal(to(who).length, 1);
  const note = to(who)[0];
  assert.equal(note?.title, 'عام على انضمامك إلى النادي');
  assert.match(note?.body ?? '', /نهنئك بذكرى انضمامك إلى نادي المستثمرين/);
  assert.deepEqual(note?.data, { type: 'renewal', kind: 'anniversary', screen: YEAR_SCREEN });
  // A later tick the same day, a restart, the days after: the anniversary is spent.
  assert.equal((await built.renewal.run(on(first, 15))).ran, false);
  for (const shift of [1, 2, 3, 30]) assert.deepEqual(sentTo(await built.renewal.run(on(first, 11, shift)), who), []);
  assert.equal(to(who).length, 1, 'once');
  // The next anniversary is a new one.
  assert.deepEqual(sentTo(await built.renewal.run(on(shiftYears(start, 2))), who), [{ contactId: who.id, kind: 'anniversary' }]);
  assert.equal(greetings(who).length, 2);
  assert.equal(greetings(who)[1]?.title, 'عامان على انضمامك إلى النادي');
  const row = (await kv.get<{ members: Record<string, { since?: string; sent: Record<string, string> }> }>(RENEWAL_KEY))?.members[String(who.id)];
  assert.equal(row?.since, start, 'the first day is the hub’s, cached beside the end date');
  assert.equal(row?.sent.anniversary, shiftYears(start, 2));
});

test('m305: a one-year membership is greeted on the day its year completes, alone', async () => {
  const who = await member('عمر الشمري', 365);
  began(who, 100, 365);
  const start = await startOf(who);
  const contact = (await hub.call('member_status', { contact_id: who.id })).contact;
  assert.equal(shiftYears(start, 1), contact?.member_end, 'the anniversary of a whole-year period is its end date');
  pushed = [];
  assert.deepEqual(sentTo(await built.renewal.run(on(shiftYears(start, 1))), who), [{ contactId: who.id, kind: 'anniversary' }]);
  assert.equal(to(who).length, 1);
});

test('m305: no greeting at night or before the morning hour; the same day sends it later', async () => {
  const who = await member('ماجد الشهري', 365);
  began(who, 790, 1500);
  const day = shiftYears(await startOf(who), 1);
  pushed = [];
  for (const hour of [0, 3, 7, 9, 22, 23]) {
    assert.equal((await built.renewal.run(on(day, hour))).ran, false, `held at ${hour}:00`);
    assert.equal(to(who).length, 0);
  }
  assert.deepEqual(sentTo(await built.renewal.run(on(day, 10)), who), [{ contactId: who.id, kind: 'anniversary' }]);
  assert.equal(to(who).length, 1);
});

test('m305: an anniversary that passed while the server was away is skipped, never sent late; a day or two late still goes', async () => {
  const stale = await member('سعود المطيري', 365);
  const late = await member('تركي القحطاني', 365);
  began(stale, 780, 1500);
  began(late, 770, 1500);
  const staleStart = await startOf(stale);
  const lateStart = await startOf(late);
  pushed = [];
  // The first sweep that meets him comes three days after his day.
  // (The two first days are ten days apart: none of these sweeps falls inside the other member's days.)
  for (const shift of [ANNIVERSARY_LATE_DAYS + 1, ANNIVERSARY_LATE_DAYS + 2, ANNIVERSARY_LATE_DAYS + 4]) {
    assert.deepEqual(sentTo(await built.renewal.run(on(shiftYears(staleStart, 1), 11, shift)), stale), []);
  }
  assert.equal(to(stale).length, 0, 'no backlog');
  // Two days late (a short outage, a hub that did not answer): it still goes, once.
  assert.deepEqual(sentTo(await built.renewal.run(on(shiftYears(lateStart, 1), 11, ANNIVERSARY_LATE_DAYS)), late), [{ contactId: late.id, kind: 'anniversary' }]);
  assert.deepEqual(sentTo(await built.renewal.run(on(shiftYears(lateStart, 1), 11, ANNIVERSARY_LATE_DAYS + 1)), late), []);
  assert.equal(to(late).length, 1);
  // The skipped year stays skipped; the next anniversary is greeted on its day.
  assert.deepEqual(sentTo(await built.renewal.run(on(shiftYears(staleStart, 2))), stale), [{ contactId: stale.id, kind: 'anniversary' }]);
  assert.equal(greetings(stale).length, 1);
  assert.equal(greetings(stale)[0]?.title, 'عامان على انضمامك إلى النادي');
});

test('m305: an expired membership, a revoked one and a guest get no greeting and no year page', async () => {
  const expired = await member('خالد الحربي', 365);
  const revoked = await member('بندر الزهراني', 365);
  const guest = await member('راكان السبيعي', null);
  // Its year ended yesterday in real time (the anniversary of a whole-year period is its end date).
  Object.assign(mockRow(expired.id), { memberStartedAt: Date.now() - 366 * DAY_MS, memberDays: 365 });
  const ended = (await hub.call('member_status', { contact_id: expired.id })).contact?.member_end ?? '';
  began(revoked, 800, 1500);
  const revokedStart = await startOf(revoked);
  Object.assign(mockRow(revoked.id), { isMember: false, memberStartedAt: null, memberDays: 0 });
  pushed = [];
  for (const now of [on(ended), on(ended, 11, 1), on(shiftYears(revokedStart, 1)), on(shiftYears(revokedStart, 2))]) await built.renewal.run(now);
  for (const who of [expired, revoked, guest]) {
    assert.equal(greetings(who).length, 0);
    const year = (await call('GET', '/api/renewal/year', undefined, who.token)).json();
    assert.equal(year.available, false);
    assert.deepEqual(year.lines, []);
    assert.equal(year.share, null);
    assert.equal((await call('GET', '/api/renewal', undefined, who.token)).json().year, false);
  }
  // What the expired one hears is M299's «انتهت عضويتك», never a greeting.
  assert.equal(to(expired).every((entry) => entry.data.kind === 'ended'), true);
  assert.equal(to(revoked).length + to(guest).length, 0);
});

test('m305: the greeting never shares a day with a renewal notice — the reminder goes, the greeting is not sent later', async () => {
  const who = await member('نايف العنزي', 365);
  // The membership began 300 days ago and ends three days after its first anniversary.
  began(who, 300, 365);
  const base = await startOf(who);
  Object.assign(mockRow(who.id), { memberDays: dayGap(base, shiftYears(base, 1)) + 3 });
  const start = await startOf(who);
  assert.equal(start, base);
  const day = shiftYears(start, 1);
  pushed = [];
  assert.deepEqual(sentTo(await built.renewal.run(on(day)), who), [{ contactId: who.id, kind: 'renew3' }], 'the more urgent one wins the day');
  assert.equal(to(who).length, 1);
  assert.equal(to(who)[0]?.data.screen, '/membership');
  for (const shift of [1, 2]) assert.deepEqual(sentTo(await built.renewal.run(on(day, 11, shift)), who), []);
  assert.equal(greetings(who).length, 0, 'the anniversary was spent with that day');
  const row = (await kv.get<{ members: Record<string, { sent: Record<string, string> }> }>(RENEWAL_KEY))?.members[String(who.id)];
  assert.equal(row?.sent.anniversary, day);
});

test('m305: an honorary member is greeted on the day the membership was given, and is never asked to renew', async () => {
  const who = await member('سلطان الرويلي', 30);
  const given = riyadhDay(Date.now() - 760 * DAY_MS);
  Object.assign(mockRow(who.id), { honoraryAt: Date.parse(`${given}T12:00:00.000Z`) });
  assert.equal(await startOf(who), given);
  pushed = [];
  assert.deepEqual(sentTo(await built.renewal.run(on(shiftYears(given, 2))), who), [{ contactId: who.id, kind: 'anniversary' }]);
  assert.equal(to(who).length, 1);
  assert.equal(to(who)[0]?.title, 'عامان على انضمامك إلى النادي');
  // The paid clock under the honorary membership ends in 30 days: no reminder of any kind follows.
  for (const shift of [1, 5, 20]) assert.deepEqual(sentTo(await built.renewal.run(on(riyadhDay(Date.now()), 11, shift)), who), []);
  assert.equal(to(who).length, 1);
  const year = (await call('GET', '/api/renewal/year', undefined, who.token)).json();
  assert.equal(year.available, true);
  assert.equal(year.since, given);
  assert.equal(year.years, 2);
  assert.equal(year.renew, false, 'never asked to renew');
  assert.equal((await call('GET', '/api/renewal', undefined, who.token)).json().year, true);
});

test('m305: the trace stands in the inbox for the week, in the reader’s language, and opens the year page', async () => {
  const who = await member('يوسف البقمي', 365, 'en');
  // His first anniversary is today.
  const today = riyadhDay(Date.now());
  Object.assign(mockRow(who.id), { memberStartedAt: Date.parse(`${shiftYears(today, -1)}T12:00:00.000Z`), memberDays: 500 });
  const day = shiftYears(await startOf(who), 1);
  assert.ok(dayGap(day, today) >= 0 && dayGap(day, today) <= 1);
  pushed = [];
  assert.deepEqual(sentTo(await built.renewal.run(on(day, 11, dayGap(day, today))), who), [{ contactId: who.id, kind: 'anniversary' }]);
  assert.equal(to(who)[0]?.title, 'One year with the club', 'an English device hears English');
  const english = await call('GET', '/api/renewal', undefined, who.token, 'en');
  assert.equal(english.headers['cache-control'], 'no-store');
  assert.equal(english.json().year, true);
  assert.deepEqual(
    (english.json().notices as { kind: string; title: string; screen: string }[]).map((notice) => [notice.kind, notice.title, notice.screen]),
    [['anniversary', 'One year with the club', YEAR_SCREEN]],
  );
  const arabic = (await call('GET', '/api/renewal', undefined, who.token, 'ar')).json().notices as { title: string; body: string }[];
  assert.equal(arabic[0]?.title, 'عام على انضمامك إلى النادي');
  // The year page carries the greeting on top while the anniversary is near, and tells the year that just ended.
  const year = (await call('GET', '/api/renewal/year', undefined, who.token, 'en')).json();
  assert.equal(year.available, true);
  assert.equal(year.greeting?.title, 'One year with the club');
  assert.equal(year.years, 1);
  assert.equal(year.from, year.since);
  // Nobody else reads it.
  const stranger = await member('مشعل الخالدي', 365);
  assert.deepEqual((await call('GET', '/api/renewal', undefined, stranger.token)).json().notices, []);
  for (const text of [...pushed.map((entry) => `${entry.title} ${entry.body}`), english.body, JSON.stringify(arabic), JSON.stringify(year.greeting)]) {
    assert.doesNotMatch(text, /https?:|ريال|\bSAR\b|\$|مجان|سعر|price/i);
  }
});

test('m305: the year page tells only what this member did in the year — no zero line, nothing of another member; the shared text is his alone', async () => {
  const mine = await member('سلمان العتيبي', 365);
  const other = await member('هشام الرشيد', 365);
  const fresh = await member('وليد الجهني', 365);
  const young = await member('أنس الفيفي', 365);
  // Memberships that began 200 days ago; the young one 40 days ago.
  for (const who of [mine, other, fresh]) began(who, 200, 400);
  began(young, 40, 400);
  const seat = (id: string, contactId: number, paid: boolean, ago: number) => ({ id, eventId: 'event-1', contactId, name: 'عضو', phone: '', email: '', personaLabel: 'مستثمر', attendance: 'hq', member: true, paid, paymentId: null, createdAt: daysAgo(ago), confirmedAt: paid ? daysAgo(ago) : null });
  const seats = (await kv.get<{ registrations: unknown[] }>(AGENDA_REGISTRATIONS_KEY)) ?? { registrations: [] };
  await kv.set(AGENDA_REGISTRATIONS_KEY, {
    ...seats,
    registrations: [
      ...seats.registrations,
      seat('11111111-1111-4111-8111-111111111111', mine.id, true, 40),
      seat('22222222-2222-4222-8222-222222222222', mine.id, true, 10),
      // Not confirmed, and before the membership began: neither is counted.
      seat('33333333-3333-4333-8333-333333333333', mine.id, false, 5),
      seat('44444444-4444-4444-8444-444444444444', mine.id, true, 300),
      seat('55555555-5555-4555-8555-555555555555', other.id, true, 30),
      seat('66666666-6666-4666-8666-666666666666', other.id, true, 20),
      seat('77777777-7777-4777-8777-777777777777', other.id, true, 10),
    ],
  });
  const entry = (id: string, kind: 'service' | 'golden', contactId: number, status = 'pending') => ({ id, kind, contactId, name: 'عضو', phone: '', email: '', lang: 'ar', title: 'طلب', ref: 'ref', rows: [], status, createdAt: daysAgo(15), updatedAt: null, decidedBy: null, adminNote: null });
  const ledger = (await kv.get<{ entries: unknown[] }>(LEDGER_KEY)) ?? { entries: [] };
  await kv.set(LEDGER_KEY, { entries: [...ledger.entries, entry('a1', 'service', mine.id), entry('a2', 'service', mine.id, 'cancelled'), entry('a3', 'golden', mine.id, 'done'), entry('b1', 'service', other.id), entry('b2', 'service', other.id)] });
  const visit = (id: string, contactId: number, status: string, hours: number, ago: number) => ({ id, contactId, name: 'عضو', phone: '', email: '', date: daysAgo(ago - 2).slice(0, 10), time: '10:00', purpose: 'قاعة الاجتماعات', note: '', status, createdAt: daysAgo(ago), decidedAt: status === 'confirmed' ? daysAgo(ago) : null, decidedBy: null, adminNote: null, passCode: null, space: 'meeting', hours, walletYear: null });
  const visits = (await kv.get<{ visits: unknown[] }>(HQ_VISITS_KEY)) ?? { visits: [] };
  await kv.set(HQ_VISITS_KEY, {
    visits: [
      ...visits.visits,
      visit('v1', mine.id, 'confirmed', 3, 20),
      // Still waiting, and booked before the membership began: neither is counted.
      visit('v2', mine.id, 'pending', 4, 6),
      visit('v3', mine.id, 'confirmed', 2, 250),
      visit('v4', other.id, 'confirmed', 6, 25),
    ],
  });
  const intro = (id: string, fromId: number, toId: number, state: string, ago: number) => ({ id, fromId, toId, fromName: 'عضو أول', fromPersona: 'investor', fromJobTitle: '', fromCardNumber: '', toName: 'عضو ثانٍ', toPersona: 'investor', toJobTitle: '', toCardNumber: '', note: '', fromContact: {}, toContact: state === 'accepted' ? {} : null, state, createdAt: daysAgo(ago + 1), decidedAt: state === 'pending' ? null : daysAgo(ago), introducedAt: null, introducedBy: null });
  const directory = (await kv.get<{ requests?: unknown[] }>(DIRECTORY_KEY)) ?? {};
  await kv.set(DIRECTORY_KEY, {
    ...directory,
    requests: [
      ...(directory.requests ?? []),
      intro('i1', mine.id, other.id, 'accepted', 30),
      intro('i2', fresh.id, mine.id, 'accepted', 12),
      // Waiting, declined, and accepted before the membership began: none is counted.
      intro('i3', mine.id, young.id, 'pending', 3),
      intro('i4', young.id, mine.id, 'declined', 4),
      intro('i5', mine.id, young.id, 'accepted', 260),
    ],
  });

  const answer = await call('GET', '/api/renewal/year', undefined, mine.token);
  assert.equal(answer.statusCode, 200);
  assert.equal(answer.headers['cache-control'], 'no-store');
  const year = answer.json();
  assert.equal(year.available, true);
  assert.equal(year.years, 0);
  assert.equal(year.since, await startOf(mine));
  assert.equal(year.from, year.since);
  assert.equal(year.greeting, null, 'no greeting away from the anniversary');
  assert.equal(year.renew, false, 'the end is far: no renewal pointer');
  const lines = year.lines as { key: string; count: number; text: string }[];
  assert.deepEqual(
    lines.map((line) => [line.key, line.count]),
    [['introductions', 2], ['meetups', 2], ['hqVisits', 1], ['hqHours', 3], ['partnerships', 1], ['services', 1]],
    'the relationships and the meetups lead; a line with nothing behind it is absent',
  );
  assert.equal(lines.every((line) => line.count > 0 && line.text.length > 0), true, 'a zero is never shown');
  assert.equal(lines[0]?.text, 'تعارفات تمّت بينك وبين أعضاء النادي');

  // The shared text: his first name and his own numbers, the public download line at the end — nothing else.
  const text = year.share.text as string;
  const rows = text.split('\n');
  assert.equal(rows[0], 'عامي مع Investors Club');
  assert.match(rows[1] ?? '', /^سلمان — عضو في نادي المستثمرين منذ /);
  assert.equal(text.includes('العتيبي'), false, 'the first name only');
  assert.deepEqual(rows.filter((row) => row.startsWith('• ')).map((row) => Number(row.split(': ').pop())), [2, 2, 1, 3, 1, 1]);
  assert.deepEqual(rows.slice(-3), ['حمّل التطبيق:', `iPhone: ${APP_STORE_URL}`, `Android: ${PLAY_STORE_URL}`]);
  assert.deepEqual(text.match(/https?:\/\/\S+/g), [APP_STORE_URL, PLAY_STORE_URL], 'no link but the two store pages');
  for (const who of [mine, other, fresh, young]) {
    assert.equal(text.includes(who.phone) || text.includes(who.phone.slice(1)), false, 'no phone');
    assert.equal(answer.body.includes(who.phone.slice(1)) || answer.body.includes(who.email), false);
  }
  // Everything but the two store pages: no e-mail, no price, no pay link, no number long enough to be a phone.
  const prose = (value: string): string => value.replace(APP_STORE_URL, '').replace(PLAY_STORE_URL, '');
  assert.doesNotMatch(prose(text), /@|https?:|ريال|\bSAR\b|﷼|\$|سعر|رسوم|مجان|خصم|ادفع|الدفع|paymob|moyasar|\bpay|price|checkout|invoice|vcmem/i);
  assert.doesNotMatch(prose(text), /\d{7,}/, 'no number long enough to be a phone');
  for (const name of ['هشام', 'الرشيد', 'وليد', 'الجهني', 'أنس', 'الفيفي']) assert.equal(answer.body.includes(name), false, 'never another member');

  // English: the same numbers, English words, the same two store pages.
  const english = (await call('GET', '/api/renewal/year', undefined, mine.token, 'en')).json();
  assert.equal((english.lines as { text: string }[])[1]?.text, 'Meetups and workshops you confirmed');
  const shared = (english.share.text as string).split('\n');
  assert.equal(shared[0], 'My year with Investors Club');
  assert.ok(shared.includes('• Meetups and workshops I confirmed: 2'));
  assert.deepEqual(shared.slice(-3), ['Download the app:', `iPhone: ${APP_STORE_URL}`, `Android: ${PLAY_STORE_URL}`]);
  assert.doesNotMatch(prose(english.share.text as string), /@|https?:|\bSAR\b|\$|price|\bfees?\b|\bfree\b|\bpay|checkout|invoice|vcmem|\d{7,}/i);

  // The other member reads his own numbers, never these.
  const theirs = (await call('GET', '/api/renewal/year', undefined, other.token)).json().lines as { key: string; count: number }[];
  assert.deepEqual(theirs.map((line) => [line.key, line.count]), [['introductions', 1], ['meetups', 3], ['hqVisits', 1], ['hqHours', 6], ['services', 2]]);
  // A member with one introduction and nothing else; then one with nothing at all — an empty list, nothing to share.
  assert.deepEqual(((await call('GET', '/api/renewal/year', undefined, fresh.token)).json().lines as { key: string; count: number }[]).map((line) => [line.key, line.count]), [['introductions', 1]]);
  const nothing = await member('زياد الحازمي', 365);
  began(nothing, 150, 400);
  const empty = (await call('GET', '/api/renewal/year', undefined, nothing.token)).json();
  assert.equal(empty.available, true);
  assert.deepEqual(empty.lines, []);
  assert.equal(empty.share, null);
  // A membership of a few weeks is not offered the page yet.
  assert.equal((await call('GET', '/api/renewal/year', undefined, young.token)).json().available, false);
  assert.equal((await call('GET', '/api/renewal', undefined, young.token)).json().year, false);
  assert.equal((await call('GET', '/api/renewal', undefined, mine.token)).json().year, true);
  // No session, no page.
  assert.equal((await call('GET', '/api/renewal/year')).statusCode, 401);
});
