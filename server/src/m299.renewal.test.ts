import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { AGENDA_REGISTRATIONS_KEY } from './agenda/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { PURCHASES_KEY } from './membership/service.js';
import { nightHour, RENEWAL_KEY } from './renewal/service.js';
import { LEDGER_KEY } from './requests/service.js';
import { DAY_MS, riyadhDayStart } from './riyadh.js';
import { MemoryKV } from './store.js';

// M299 «قبل التجديد»: the renewal reminder, the unused HQ hours a month before the end, and the member's recap.
// Every rule here answers the M252 incident (four notices at once): once per reminder, one a day, never at night,
// no backlog on a first run. Time is driven through `run(now)`; the mock hub's own clock is the real one, so each
// instant is placed against the end date the hub answered.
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
  built.app.inject({ method, url, payload, remoteAddress: `10.99.0.${(caller += 1) % 250}`, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(lang ? { 'x-app-lang': lang } : {}) } });

type MockRow = { isMember: boolean; memberStartedAt: number | null; memberDays: number };
const mockRow = (id: number): MockRow => {
  const row = (hub as unknown as { contacts: Map<number, MockRow> }).contacts.get(id);
  assert.ok(row, 'the mock hub holds the account');
  return row;
};

let seq = 0;
type Member = { token: string; id: number; device: string; end: string };

/** A new account; `days` = an annual membership that ends that many days from now; a device is registered after it. */
async function member(name: string, days: number | null, lang?: string): Promise<Member> {
  seq += 1;
  const tail = String(seq).padStart(2, '0');
  const registered = await call('POST', '/api/auth/register', { name, country: 'sa', phone: `05529930${tail}`, email: `m299.${tail}@gmail.com`, password: 'secret123', persona: 'investor', jobTitle: 'مدير استثمار' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const token = verified.json().token as string;
  const id = verified.json().me.id as number;
  if (days !== null) {
    await hub.call('activate_member', { contact_id: id, days, reference: `m299-${tail}`, product: 'annual' });
    // What the app does after a purchase: the server re-reads the account, so the device registers as a member's.
    assert.equal((await call('POST', '/api/membership/sync', {}, token)).statusCode, 200);
  }
  const device = `ExponentPushToken[m299device${tail}]`;
  assert.equal((await call('POST', '/api/push/tokens', { token: device, platform: 'ios' }, token, lang)).statusCode, 200);
  return { token, id, device, end: await endOf(id) };
}

async function endOf(id: number): Promise<string> {
  return (await hub.call('member_status', { contact_id: id })).contact?.member_end ?? '';
}

/** The instant `daysLeft` days before the end date, at this Riyadh hour. */
const before_ = (end: string, daysLeft: number, hour = 11): number => riyadhDayStart(end) - daysLeft * DAY_MS + hour * HOUR;
const to = (who: Member): Pushed[] => pushed.filter((entry) => entry.to === who.device);
const SCREENS = ['/membership', '/recap', '/hq/book?kind=meeting'];

before(async () => {
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub });
});

after(async () => {
  await built.app.close();
});

test('m299: each reminder goes once — the hours a month before, the renewal at 14 and 3 days, one notice a day', async () => {
  const who = await member('فيصل الدوسري', 60);
  pushed = [];
  assert.deepEqual((await built.renewal.run(before_(who.end, 45))).sent, [], 'nothing is due 45 days before the end');
  const month = await built.renewal.run(before_(who.end, 30));
  assert.deepEqual(month.sent, [{ contactId: who.id, kind: 'hours' }]);
  assert.equal(to(who).length, 1);
  assert.equal(to(who)[0]?.data.screen, '/hq/book?kind=meeting');
  assert.equal(to(who)[0]?.data.type, 'renewal');
  assert.match(to(who)[0]?.body ?? '', /رصيد ساعاتك السنوي في مقر النادي: 24 ساعة/);
  // The same day again, a later tick, a restart: the day is spent.
  assert.equal((await built.renewal.run(before_(who.end, 30, 15))).ran, false);
  for (const left of [29, 22, 15]) assert.deepEqual((await built.renewal.run(before_(who.end, left))).sent, [], `nothing on day ${left}`);
  assert.deepEqual((await built.renewal.run(before_(who.end, 14))).sent, [{ contactId: who.id, kind: 'renew14' }]);
  assert.equal(to(who)[1]?.data.screen, '/recap', 'the first renewal notice opens the recap');
  for (const left of [13, 8, 4]) assert.deepEqual((await built.renewal.run(before_(who.end, left))).sent, []);
  assert.deepEqual((await built.renewal.run(before_(who.end, 3))).sent, [{ contactId: who.id, kind: 'renew3' }]);
  assert.equal(to(who)[2]?.data.screen, '/membership');
  assert.equal(to(who)[2]?.title, 'باقٍ 3 أيام على نهاية عضويتك');
  for (const left of [2, 1]) assert.deepEqual((await built.renewal.run(before_(who.end, left))).sent, []);
  assert.equal(to(who).length, 3, 'three reminders in a whole period, each once');
  assert.equal(new Set(to(who).map((entry) => entry.data.kind)).size, 3);
});

test('m299: a first run that finds a member deep inside every window sends ONE notice, never the backlog', async () => {
  const who = await member('تركي القحطاني', 12);
  pushed = [];
  // Two days before the end: the hours notice, the 14-day and the 3-day reminders are all «due».
  const first = await built.renewal.run(before_(who.end, 2));
  assert.deepEqual(first.sent.filter((entry) => entry.contactId === who.id), [{ contactId: who.id, kind: 'renew3' }]);
  assert.equal(to(who).length, 1);
  assert.equal(to(who)[0]?.title, 'باقٍ يومان على نهاية عضويتك');
  // The rest of the backlog is spent with it: the next day sends nothing.
  assert.deepEqual((await built.renewal.run(before_(who.end, 1))).sent.filter((entry) => entry.contactId === who.id), []);
  assert.equal(to(who).length, 1);
});

test('m299: nothing leaves at night or before the morning hour; the same day sends it later', async () => {
  const who = await member('ماجد الشهري', 80);
  pushed = [];
  assert.equal(nightHour(before_(who.end, 30, 22)), true);
  assert.equal(nightHour(before_(who.end, 30, 7)), true);
  assert.equal(nightHour(before_(who.end, 30, 8)), false);
  for (const hour of [0, 3, 7, 9, 22, 23]) {
    const held = await built.renewal.run(before_(who.end, 30, hour));
    assert.equal(held.ran, false, `held at ${hour}:00 Riyadh`);
  }
  assert.equal(to(who).length, 0);
  const sent = await built.renewal.run(before_(who.end, 30, 10));
  assert.deepEqual(sent.sent.filter((entry) => entry.contactId === who.id), [{ contactId: who.id, kind: 'hours' }]);
  assert.equal(to(who).length, 1);
});

test('m299: a member with no hours left hears nothing about hours; the renewal reminder still comes', async () => {
  const who = await member('سعود المطيري', 90);
  await kv.set(`hq:hours:${who.id}`, { year: who.end, used: 999 });
  pushed = [];
  assert.deepEqual((await built.renewal.run(before_(who.end, 30))).sent.filter((entry) => entry.contactId === who.id), []);
  assert.deepEqual((await built.renewal.run(before_(who.end, 20))).sent.filter((entry) => entry.contactId === who.id), []);
  assert.deepEqual((await built.renewal.run(before_(who.end, 14))).sent.filter((entry) => entry.contactId === who.id), [{ contactId: who.id, kind: 'renew14' }]);
  assert.equal(to(who).some((entry) => entry.data.kind === 'hours'), false);
});

test('m299: an expired membership gets no hours notice and no recap — one «انتهت عضويتك», then nothing; an old one nothing at all', async () => {
  const recent = await member('خالد الحربي', 365);
  const old = await member('نايف العنزي', 365);
  const revoked = await member('بندر الزهراني', 365);
  const guest = await member('راكان السبيعي', null);
  // The memberships end in real time: yesterday, three weeks ago; the third is taken back by the management.
  Object.assign(mockRow(recent.id), { memberStartedAt: Date.now() - 366 * DAY_MS, memberDays: 365 });
  Object.assign(mockRow(old.id), { memberStartedAt: Date.now() - 386 * DAY_MS, memberDays: 365 });
  Object.assign(mockRow(revoked.id), { isMember: false, memberStartedAt: null, memberDays: 0 });
  const ended = await endOf(recent.id);
  pushed = [];
  const now = before_(ended, -1);
  const swept = await built.renewal.run(now);
  assert.deepEqual(swept.sent.filter((entry) => [recent.id, old.id, revoked.id, guest.id].includes(entry.contactId)), [{ contactId: recent.id, kind: 'ended' }]);
  assert.equal(to(recent).length, 1);
  assert.equal(to(recent)[0]?.data.screen, '/membership');
  assert.equal(to(recent)[0]?.title, 'انتهت عضويتك');
  assert.equal(to(old).length + to(revoked).length + to(guest).length, 0);
  for (const later of [-2, -3, -9]) await built.renewal.run(before_(ended, later));
  assert.equal(to(recent).length, 1, 'said once');
  assert.equal(pushed.some((entry) => entry.data.kind === 'hours' && [recent.device, old.device, revoked.device, guest.device].includes(entry.to)), false);
  for (const who of [recent, old, revoked, guest]) {
    const recap = (await call('GET', '/api/renewal/recap', undefined, who.token)).json();
    assert.equal(recap.available, false);
    assert.deepEqual(recap.lines, []);
    assert.equal((await call('GET', '/api/renewal', undefined, who.token)).json().recap, false);
  }
});

test('m299: a store subscription that renews by itself is not asked to renew; its unused hours are still mentioned', async () => {
  const who = await member('عبد العزيز الغامدي', 100);
  const stored = (await kv.get<{ events: unknown[] }>(PURCHASES_KEY))?.events ?? [];
  const event = { id: 'evt-m299', type: 'RENEWAL', appUserId: `vc-${who.id}`, contactId: who.id, productId: 'annual', store: 'APP_STORE', environment: 'PRODUCTION', purchasedAt: null, expiresAt: null, transactionId: 't1', days: 365, receivedAt: new Date().toISOString(), activation: 'activated', reason: null };
  await kv.set(PURCHASES_KEY, { events: [...stored, event] });
  assert.ok((await built.membership.list()).some((entry) => entry.id === 'evt-m299'), 'the store event is on record');
  pushed = [];
  assert.deepEqual((await built.renewal.run(before_(who.end, 30))).sent.filter((entry) => entry.contactId === who.id), [{ contactId: who.id, kind: 'hours' }]);
  for (const left of [14, 3, 1]) assert.deepEqual((await built.renewal.run(before_(who.end, left))).sent.filter((entry) => entry.contactId === who.id), []);
  assert.equal(to(who).length, 1);
});

test('m299: the recap shows only what this member truly did — no zero line, nothing of another member', async () => {
  const mine = await member('سلمان العتيبي', 20);
  const other = await member('هشام الرشيد', 20);
  const fresh = await member('وليد الجهني', 20);
  // A membership that began 100 days ago and ends in 20.
  for (const who of [mine, other]) Object.assign(mockRow(who.id), { memberStartedAt: Date.now() - 100 * DAY_MS, memberDays: 120 });
  mine.end = await endOf(mine.id);
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString();
  const seat = (id: string, contactId: number, paid: boolean, daysAgo: number) => ({ id, eventId: 'event-1', contactId, name: 'عضو', phone: '', email: '', personaLabel: 'مستثمر', attendance: 'hq', member: true, paid, paymentId: null, createdAt: at(daysAgo), confirmedAt: paid ? at(daysAgo) : null });
  const stored = (await kv.get<{ registrations: unknown[] }>(AGENDA_REGISTRATIONS_KEY)) ?? { registrations: [] };
  await kv.set(AGENDA_REGISTRATIONS_KEY, {
    ...stored,
    registrations: [
      ...stored.registrations,
      seat('11111111-1111-4111-8111-111111111111', mine.id, true, 40),
      seat('22222222-2222-4222-8222-222222222222', mine.id, true, 10),
      // Not confirmed: it is not counted. Before the membership began: it is not counted either.
      seat('33333333-3333-4333-8333-333333333333', mine.id, false, 5),
      seat('44444444-4444-4444-8444-444444444444', mine.id, true, 300),
      seat('55555555-5555-4555-8555-555555555555', other.id, true, 30),
      seat('66666666-6666-4666-8666-666666666666', other.id, true, 20),
      seat('77777777-7777-4777-8777-777777777777', other.id, true, 10),
    ],
  });
  const entry = (id: string, kind: 'service' | 'golden', contactId: number, status = 'pending') => ({ id, kind, contactId, name: 'عضو', phone: '', email: '', lang: 'ar', title: 'طلب', ref: 'ref', rows: [], status, createdAt: at(15), updatedAt: null, decidedBy: null, adminNote: null });
  const ledger = (await kv.get<{ entries: unknown[] }>(LEDGER_KEY)) ?? { entries: [] };
  await kv.set(LEDGER_KEY, { entries: [...ledger.entries, entry('a1', 'service', mine.id), entry('a2', 'service', mine.id, 'cancelled'), entry('a3', 'golden', mine.id, 'done'), entry('b1', 'service', other.id), entry('b2', 'service', other.id), entry('b3', 'golden', other.id), entry('b4', 'golden', other.id)] });
  await kv.set(`hq:hours:${mine.id}`, { year: mine.end, used: 5 });

  const recap = (await call('GET', '/api/renewal/recap', undefined, mine.token)).json();
  assert.equal(recap.available, true);
  const lines = recap.lines as { key: string; count: number }[];
  assert.deepEqual(lines.map((line) => line.key), ['meetups', 'hqHours', 'partnerships', 'services', 'days'], 'meetups lead; the lines with nothing behind them are absent');
  const count = (key: string) => lines.find((line) => line.key === key)?.count;
  assert.equal(count('meetups'), 2);
  assert.equal(count('hqHours'), 5);
  assert.equal(count('partnerships'), 1);
  assert.equal(count('services'), 1);
  assert.ok((count('days') ?? 0) >= 99 && (count('days') ?? 0) <= 101);
  assert.equal(lines.every((line) => line.count > 0), true, 'a zero is never shown');
  assert.deepEqual(recap.action, { screen: '/membership' });
  // The other member reads his own numbers, never these.
  const theirs = (await call('GET', '/api/renewal/recap', undefined, other.token)).json().lines as { key: string; count: number }[];
  assert.equal(theirs.find((line) => line.key === 'meetups')?.count, 3);
  assert.equal(theirs.find((line) => line.key === 'services')?.count, 2);
  assert.equal(theirs.some((line) => line.key === 'hqHours'), false);
  // A member who has done nothing yet: an empty list, not a row of zeros.
  const empty = (await call('GET', '/api/renewal/recap', undefined, fresh.token)).json();
  assert.equal(empty.available, true);
  // (Its first day may already count as one, by the hour of the run; nothing else may appear.)
  assert.deepEqual((empty.lines as { key: string }[]).filter((line) => line.key !== 'days'), []);
  assert.equal((empty.lines as { count: number }[]).every((line) => line.count > 0), true);
  // No session, no recap.
  assert.equal((await call('GET', '/api/renewal/recap')).statusCode, 401);
  assert.equal((await call('GET', '/api/renewal')).statusCode, 401);
});

test('m299: the inbox trace and every answer stay inside the app — the membership page, no price, no link', async () => {
  const who = await member('يوسف البقمي', 25, 'en');
  pushed = [];
  // Inside the last month the membership page offers the recap.
  const early = (await call('GET', '/api/renewal', undefined, who.token)).json();
  assert.equal(early.recap, true);
  assert.deepEqual(early.notices, []);
  const sent = await built.renewal.run(before_(who.end, 10));
  assert.deepEqual(sent.sent.filter((entry) => entry.contactId === who.id), [{ contactId: who.id, kind: 'renew14' }]);
  // The device's app runs in English: the notification speaks English.
  assert.equal(to(who)[0]?.title, 'Your membership ends soon');
  const arabic = (await call('GET', '/api/renewal', undefined, who.token)).json();
  assert.equal(arabic.notices.length, 1, 'what was sent stands in the inbox');
  assert.equal(arabic.notices[0].kind, 'renew14');
  assert.equal(arabic.notices[0].title, 'عضويتك تنتهي قريبًا');
  assert.equal(arabic.notices[0].screen, '/recap');
  const english = (await call('GET', '/api/renewal?lang=en', undefined, who.token)).json();
  assert.equal(english.notices[0].title, 'Your membership ends soon');
  // Another member reads none of it.
  const stranger = await member('مشعل الخالدي', 200);
  assert.deepEqual((await call('GET', '/api/renewal', undefined, stranger.token)).json().notices, []);

  const recap = await call('GET', '/api/renewal/recap', undefined, who.token);
  assert.equal(recap.headers['cache-control'], 'no-store');
  const everything = [JSON.stringify(arabic), JSON.stringify(english), recap.body, JSON.stringify(pushed)].join('\n');
  assert.doesNotMatch(everything, /https?:\/\/|www\.|wa\.me|paymob|moyasar/i, 'no link from outside the app');
  assert.doesNotMatch(everything, /ريال|ر\.س|SAR|\$|price|سعر|مجان/i, 'no price, and never «مجاني»');
  for (const entry of pushed) assert.ok(SCREENS.includes(entry.data.screen ?? ''), `an in-app screen: ${entry.data.screen}`);
  for (const notice of [...arabic.notices, ...english.notices]) assert.ok(SCREENS.includes(notice.screen));
  assert.deepEqual(recap.json().action, { screen: '/membership' });
  // Every word a reminder can say, in both languages: the same rule.
  const { renewalMessage } = await import('./renewal/service.js');
  for (const kind of ['hours', 'renew14', 'renew3', 'ended'] as const) {
    for (const lang of ['ar', 'en'] as const) {
      const message = renewalMessage(kind, lang, { end: who.end, left: 3, hours: 7 });
      assert.doesNotMatch(`${message.title} ${message.body}`, /https?:\/\/|ريال|SAR|\$|مجان|free/i);
      assert.ok(SCREENS.includes(message.data?.screen ?? ''));
      if (kind !== 'hours') assert.ok(['/membership', '/recap'].includes(message.data?.screen ?? ''));
    }
  }
});

test('m299: the switch stops the sweep; the state keeps one row per followed member', async () => {
  const off = await buildApp({ config: loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', RENEWAL_REMINDERS: 'off' }), kv: new MemoryKV(), hub: new MockHubClient(), fetchImpl: fetchStub });
  try {
    assert.equal((await off.renewal.run(Date.now() + 400 * DAY_MS)).ran, false);
  } finally {
    await off.app.close();
  }
  const state = await kv.get<{ lastDay: string; members: Record<string, { sent: Record<string, string>; notices: unknown[] }> }>(RENEWAL_KEY);
  assert.ok(state?.lastDay);
  assert.ok(Object.keys(state?.members ?? {}).length >= 5);
});
