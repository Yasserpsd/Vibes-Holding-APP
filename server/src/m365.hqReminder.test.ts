import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { FastifyBaseLogger } from 'fastify';

import { HQ_REMINDERS_KEY, HqReminders, parseLeadHours, quietHour, reminderMessage, type RemindableVisit } from './hq/reminders.js';
import type { AppLang } from './lang.js';
import type { PushMessage } from './push/service.js';
import { MemoryKV } from './store.js';

// M365-4: the reminder before a confirmed HQ booking (a day and two hours before). The M252 incident is the reason
// for every rule tested here: once per booking and time, nothing for a cancelled booking, a moved booking afresh,
// no backlog at the first run, nothing for a booking made inside the lead window.
const HOUR = 3_600_000;
const MIN = 60_000;
const log = { info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as FastifyBaseLogger;
/** 10:00 Riyadh on Sunday 2026-12-20 = 07:00 UTC. */
const at = (day: string, time: string): number => Date.parse(`${day}T${time}:00+03:00`);

function visit(id: string, contactId: number, date: string, time: string, decidedAt: number, extra: Partial<RemindableVisit> = {}): RemindableVisit {
  const start = at(date, time);
  return { id, contactId, date, time, endTime: `${String(Number(time.slice(0, 2)) + 1).padStart(2, '0')}:00`, space: null, start, end: start + HOUR, createdAt: new Date(decidedAt - HOUR).toISOString(), decidedAt: new Date(decidedAt).toISOString(), ...extra };
}

function rig(leadHours: number[] = [24, 2]) {
  const kv = new MemoryKV();
  const state = { visits: [] as RemindableVisit[], enabled: true, sent: [] as { contactId: number; kind: string; ar: PushMessage; en: PushMessage }[] };
  const reminders = new HqReminders({
    kv,
    log,
    leadHours,
    enabled: () => state.enabled,
    visits: async (now) => state.visits.filter((entry) => entry.end > now),
    push: {
      notify: async (kind, contactId, messageOf: (lang: AppLang) => PushMessage) => {
        state.sent.push({ contactId, kind, ar: messageOf('ar'), en: messageOf('en') });
        return { sent: 1, failed: 0, dropped: 0 };
      },
    },
  });
  return { kv, state, reminders };
}

/** Runs the job every 5 minutes from `from` to `to`. */
async function tickThrough(reminders: HqReminders, from: number, to: number): Promise<void> {
  for (let now = from; now <= to; now += 5 * MIN) await reminders.run(now);
}

test('M365-4 normal send: one reminder a day before and one two hours before, deep-linked to the pass, ar + en', async () => {
  const { state, reminders } = rig();
  // The job has been running since Friday; the booking is confirmed on Saturday for Monday 11:00.
  await reminders.run(at('2026-12-18', '12:00'));
  state.visits = [visit('v1', 7, '2026-12-21', '11:00', at('2026-12-19', '12:00'))];
  await tickThrough(reminders, at('2026-12-19', '12:05'), at('2026-12-21', '12:00'));
  assert.equal(state.sent.length, 2);
  const [day, near] = state.sent;
  assert.equal(day?.contactId, 7);
  assert.equal(day?.kind, 'booking');
  assert.equal(day?.ar.data?.screen, '/hq/pass/v1');
  assert.equal(day?.ar.data?.type, 'hq_visit');
  assert.match(day?.ar.body ?? '', /غدًا من 11:00 إلى 12:00/);
  assert.match(day?.en.body ?? '', /tomorrow from 11:00 to 12:00/);
  assert.match(near?.ar.body ?? '', /اليوم من 11:00/);
  assert.match(near?.en.body ?? '', /today from 11:00/);
  assert.doesNotMatch(`${day?.ar.body}${near?.ar.body}`, /مجان/);
});

test('M365-4 the reminders leave at their time: 24 h and 2 h before, never at night', async () => {
  const { state, reminders } = rig();
  await reminders.run(at('2026-12-18', '12:00'));
  state.visits = [visit('v1', 7, '2026-12-21', '09:00', at('2026-12-19', '12:00'))];
  // A day before: not yet at 08:55, sent at 09:00.
  assert.equal((await reminders.run(at('2026-12-20', '08:55'))).sent.length, 0);
  assert.deepEqual((await reminders.run(at('2026-12-20', '09:00'))).sent.map((entry) => entry.lead), [24]);
  // Two hours before a 09:00 slot is 07:00; at 06:55 it is still night and early.
  assert.equal((await reminders.run(at('2026-12-21', '06:55'))).sent.length, 0);
  assert.deepEqual((await reminders.run(at('2026-12-21', '07:00'))).sent.map((entry) => entry.lead), [2]);
  assert.equal(quietHour(at('2026-12-21', '06:59')), true);
  assert.equal(quietHour(at('2026-12-21', '22:00')), true);
  assert.equal(quietHour(at('2026-12-21', '07:00')), false);
});

test('M365-4 idempotent: ticks, restarts and a second instance of the job never send a reminder twice', async () => {
  const { kv, state, reminders } = rig();
  await reminders.run(at('2026-12-18', '12:00'));
  state.visits = [visit('v1', 7, '2026-12-21', '11:00', at('2026-12-19', '12:00'))];
  await reminders.run(at('2026-12-20', '11:00'));
  await reminders.run(at('2026-12-20', '11:05'));
  await reminders.run(at('2026-12-20', '11:00'));
  // A restarted server reads the same marks.
  const restarted = new HqReminders({ kv, log, enabled: () => true, visits: async () => state.visits, push: { notify: async (_kind, contactId, messageOf) => (state.sent.push({ contactId, kind: 'booking', ar: messageOf('ar'), en: messageOf('en') }), { sent: 1, failed: 0, dropped: 0 }) } });
  await restarted.run(at('2026-12-20', '11:10'));
  assert.equal(state.sent.length, 1);
  const stored = await kv.get<{ visits: Record<string, { leads: Record<string, { sent: boolean }> }> }>(HQ_REMINDERS_KEY);
  assert.deepEqual(stored?.visits.v1?.leads, { 24: { at: new Date(at('2026-12-20', '11:00')).toISOString(), sent: true } });
});

test('M365-4 cancelled: nothing for a booking that is no longer confirmed, and its inbox card goes', async () => {
  const { state, reminders } = rig();
  await reminders.run(at('2026-12-18', '12:00'));
  const booked = visit('v1', 7, '2026-12-21', '11:00', at('2026-12-19', '12:00'));
  state.visits = [booked];
  await reminders.run(at('2026-12-20', '11:00'));
  assert.equal(state.sent.length, 1);
  assert.equal((await reminders.notices(7, 'ar', at('2026-12-20', '12:00'))).length, 1);
  // Cancelled (by the member or the team) — confirmedAhead no longer lists it.
  state.visits = [];
  await tickThrough(reminders, at('2026-12-20', '11:05'), at('2026-12-21', '12:00'));
  assert.equal(state.sent.length, 1);
  assert.deepEqual(await reminders.notices(7, 'ar', at('2026-12-20', '12:00')), []);
  // Cancelled before any reminder: nothing at all.
  const other = rig();
  await other.reminders.run(at('2026-12-18', '12:00'));
  other.state.visits = [visit('v2', 8, '2026-12-22', '10:00', at('2026-12-19', '12:00'))];
  await other.reminders.run(at('2026-12-19', '12:05'));
  other.state.visits = [];
  await tickThrough(other.reminders, at('2026-12-19', '12:10'), at('2026-12-22', '11:00'));
  assert.equal(other.state.sent.length, 0);
});

test('M365-4 moved: a booking moved to another time gets fresh reminders for the new time only', async () => {
  const { state, reminders } = rig();
  await reminders.run(at('2026-12-18', '12:00'));
  state.visits = [visit('v1', 7, '2026-12-21', '11:00', at('2026-12-19', '12:00'))];
  await reminders.run(at('2026-12-20', '11:00'));
  assert.equal(state.sent.length, 1);
  // Moved on Sunday 12:00 to Wednesday 15:00: the old time's 2 h reminder never leaves; the new time gets both.
  state.visits = [visit('v1', 7, '2026-12-23', '15:00', at('2026-12-19', '12:00'))];
  await tickThrough(reminders, at('2026-12-20', '12:00'), at('2026-12-23', '15:00'));
  assert.equal(state.sent.length, 3);
  assert.match(state.sent[1]?.en.body ?? '', /tomorrow from 15:00/);
  assert.match(state.sent[2]?.en.body ?? '', /today from 15:00/);
  assert.ok(!state.sent.some((entry) => /11:00/.test(entry.en.body) && entry !== state.sent[0]));
  // Moved to a time only 5 hours away: the day-before reminder is spent, the 2 h one goes.
  state.visits = [visit('v1', 7, '2026-12-24', '15:00', at('2026-12-19', '12:00'))];
  await tickThrough(reminders, at('2026-12-24', '10:00'), at('2026-12-24', '15:00'));
  assert.equal(state.sent.length, 4);
  assert.match(state.sent[3]?.en.body ?? '', /today from 15:00/);
});

test('M365-4 backlog: what already stood at the first run gets no late reminder, only the ones still ahead', async () => {
  const { state, reminders } = rig();
  // Bookings confirmed long before the job ever ran: one in 1 hour, one in 20 hours, one in 3 days.
  const old = at('2026-12-01', '12:00');
  state.visits = [visit('soon', 1, '2026-12-20', '11:00', old), visit('tomorrow', 2, '2026-12-21', '06:00', old), visit('later', 3, '2026-12-23', '10:00', old)];
  const first = await reminders.run(at('2026-12-20', '10:00'));
  assert.equal(first.sent.length, 0);
  assert.equal(state.sent.length, 0);
  await tickThrough(reminders, at('2026-12-20', '10:05'), at('2026-12-23', '10:00'));
  // «soon»: nothing ever. «tomorrow»: the 24 h moment had passed, the 2 h one is ahead (04:00 is night → 07:00 is after
  // its 06:00 start, so it never leaves either). «later»: both.
  assert.deepEqual(state.sent.map((entry) => entry.contactId), [3, 3]);
});

test('M365-4 late booking: a booking confirmed inside a lead window skips that reminder', async () => {
  const { state, reminders } = rig();
  await reminders.run(at('2026-12-18', '12:00'));
  // Confirmed 10 hours before its time: no day-before reminder, the 2 h one goes.
  state.visits = [visit('v1', 7, '2026-12-21', '16:00', at('2026-12-21', '06:00'))];
  await tickThrough(reminders, at('2026-12-21', '06:05'), at('2026-12-21', '16:00'));
  assert.equal(state.sent.length, 1);
  assert.match(state.sent[0]?.en.body ?? '', /today from 16:00/);
  // Confirmed 1 hour before: nothing at all (the confirmation push already said it).
  state.visits.push(visit('v2', 8, '2026-12-22', '12:00', at('2026-12-22', '11:00')));
  await tickThrough(reminders, at('2026-12-22', '11:05'), at('2026-12-22', '12:00'));
  assert.equal(state.sent.length, 1);
});

test('M365-4 a server that was down sends only the nearest due reminder, one per member per tick', async () => {
  const { state, reminders } = rig();
  await reminders.run(at('2026-12-18', '12:00'));
  state.visits = [visit('v1', 7, '2026-12-21', '11:00', at('2026-12-19', '12:00')), visit('v2', 7, '2026-12-22', '09:00', at('2026-12-19', '12:00'))];
  // Down from Sunday morning until Monday 09:30: v1's both moments passed; v2's day-before is due too.
  const back = await reminders.run(at('2026-12-21', '09:30'));
  assert.deepEqual(back.sent.map((entry) => [entry.visitId, entry.lead]), [['v1', 2]]);
  assert.deepEqual(back.spent, [{ visitId: 'v1', lead: 24 }]);
  // v2 waits for the next tick: one notification per member at a time.
  const next = await reminders.run(at('2026-12-21', '09:35'));
  assert.deepEqual(next.sent.map((entry) => [entry.visitId, entry.lead]), [['v2', 24]]);
});

test('M365-4 switched off: no send, no marks; the inbox card speaks the asked language', async () => {
  const { kv, state, reminders } = rig();
  state.enabled = false;
  state.visits = [visit('v1', 7, '2026-12-21', '11:00', at('2026-12-19', '12:00'))];
  assert.equal((await reminders.run(at('2026-12-20', '11:00'))).ran, false);
  assert.equal(await kv.get(HQ_REMINDERS_KEY), null);
  state.enabled = true;
  await reminders.run(at('2026-12-19', '13:00'));
  await reminders.run(at('2026-12-20', '11:00'));
  const [ar] = await reminders.notices(7, 'ar', at('2026-12-20', '12:00'));
  const [en] = await reminders.notices(7, 'en', at('2026-12-20', '12:00'));
  assert.equal(ar?.kind, 'hq_visit');
  assert.equal(ar?.screen, '/hq/pass/v1');
  assert.match(ar?.title ?? '', /تذكير بموعد زيارتك للمقر/);
  assert.match(en?.title ?? '', /Reminder of your venue visit/);
  // Another member never sees it.
  assert.deepEqual(await reminders.notices(8, 'ar', at('2026-12-20', '12:00')), []);
  // Over once the booking's time has ended.
  assert.deepEqual(await reminders.notices(7, 'ar', at('2026-12-21', '12:01')), []);
});

test('M365-4 lead hours: the env value is parsed, a broken one falls back to 24 and 2; space wording', () => {
  assert.deepEqual(parseLeadHours('24,2'), [24, 2]);
  assert.deepEqual(parseLeadHours(' 2, 48 ,2'), [48, 2]);
  assert.deepEqual(parseLeadHours('0,abc,500'), [24, 2]);
  assert.deepEqual(parseLeadHours(''), [24, 2]);
  const room = visit('v1', 7, '2026-12-25', '10:00', 0, { space: 'meeting' });
  assert.match(reminderMessage(room, 'ar', at('2026-12-20', '10:00')).body, /قاعة الاجتماعات يوم/);
  assert.match(reminderMessage(room, 'en', at('2026-12-20', '10:00')).body, /meeting room booking is on /);
});

test('M365-4 HqService.confirmedAhead lists only confirmed bookings whose time has not ended, with their window', async () => {
  const { HqService, HQ_VISITS_KEY } = await import('./hq/service.js');
  const kv = new MemoryKV();
  const base = { name: 'A', phone: '', email: '', purpose: 'x', note: '', createdAt: '2026-12-19T09:00:00.000Z', decidedAt: '2026-12-19T10:00:00.000Z', decidedBy: 1, adminNote: null, passCode: 'p', walletYear: null };
  await kv.set(HQ_VISITS_KEY, {
    visits: [
      { ...base, id: 'ok', contactId: 1, date: '2026-12-21', time: '11:00', status: 'confirmed', space: 'meeting', hours: 2 },
      { ...base, id: 'pending', contactId: 2, date: '2026-12-21', time: '11:00', status: 'pending', space: null, hours: 1 },
      { ...base, id: 'cancelled', contactId: 3, date: '2026-12-21', time: '11:00', status: 'cancelled', space: null, hours: 1 },
      { ...base, id: 'over', contactId: 4, date: '2026-12-20', time: '09:00', status: 'confirmed', space: null, hours: 1 },
    ],
  });
  const hq = new HqService({ kv, log, notifier: {} as never, push: {} as never });
  const list = await hq.confirmedAhead(at('2026-12-20', '12:00'));
  assert.deepEqual(list.map((entry) => entry.id), ['ok']);
  assert.equal(list[0]?.start, at('2026-12-21', '11:00'));
  assert.equal(list[0]?.endTime, '13:00');
  assert.equal(list[0]?.end, at('2026-12-21', '13:00'));
});

test('M365-4 the inbox trace rides the renewal notices («رسائل الإدارة»), first, and a failing store hides only itself', async () => {
  const { RenewalService } = await import('./renewal/service.js');
  const card = { id: 'hq_visit:v1:24', kind: 'hq_visit' as const, title: 't', body: 'b', screen: '/hq/pass/v1', at: '2026-12-20T08:00:00.000Z' };
  const me = { id: 7, membership: { status: 'none', endDate: null, kind: null } } as never;
  const deps = { kv: new MemoryKV(), log, hub: {} as never, push: {} as never, hq: {} as never, requests: {} as never, purchases: async () => [], unlocked: async () => 0, enabled: () => true };
  const asked: [number, string][] = [];
  const service = new RenewalService({ ...deps, hqNotices: async (contactId, lang) => (asked.push([contactId, lang]), [card]) });
  assert.deepEqual((await service.overview(me, 'en', at('2026-12-20', '12:00'))).notices, [card]);
  assert.deepEqual(asked, [[7, 'en']]);
  const broken = new RenewalService({ ...deps, hqNotices: async () => Promise.reject(new Error('kv down')) });
  assert.deepEqual((await broken.overview(me, 'ar', at('2026-12-20', '12:00'))).notices, []);
  assert.deepEqual((await new RenewalService(deps).overview(me, 'ar', at('2026-12-20', '12:00'))).notices, []);
});
