import { createHash } from 'node:crypto';

import type { FastifyBaseLogger, FastifyInstance } from 'fastify';

import type { AnalyticsService } from '../analytics/service.js';
import { refusalDay } from '../auth/refusals.js';
import { homeBannerIds } from '../content/images.js';
import type { Notifier } from '../mail/notify.js';
import { DAY_MS, riyadhDay, riyadhDayStart, riyadhHour } from '../riyadh.js';
import type { KV } from '../store.js';

/**
 * M304 (owner's approved queue, 2026-11-29): three readings of the statistics the server already keeps.
 *
 * (a) The funnel card: opened the app without an account → wrote a new number → proved the code → finished the
 *     sign-up form → opened the membership page → bought. Two steps count people (opaque visitor keys, as the
 *     «النشطون» numbers do), three count acts the server saw succeed, and the purchase is the store's own event —
 *     never anything the app claims. The sign-up steps are counted from the day M304 was deployed, so the card reads
 *     every step from that day on and says so: a step is never shown as a drop because it was not counted yet.
 * (b) The morning mail: when yesterday's share of refused sign-in / sign-up / reset tries stands well above the
 *     days before it. Once a day at most, never without a baseline, never for a quiet day.
 * (c) Taps per home banner, for the banners that stand in the slots now.
 *
 * Counts only. Nothing here names a member, a number or a device.
 */
export type FunnelStepKey = 'opened' | 'number' | 'proved' | 'form' | 'membership' | 'bought';
export type FunnelStep = {
  key: FunnelStepKey;
  count: number;
  /** People are counted once in the period; acts are counted each time the server saw one succeed. */
  counted: 'people' | 'acts';
  source: 'app' | 'server' | 'store';
  /** The share (percent, one decimal) that reached the next step; null on the last step, on an empty step, or when the next step is larger. */
  onward: number | null;
};
export type FunnelReport = {
  days: number;
  /** The first day the card reads: the period's first day, or the day counting began when that is later. Null before any count. */
  from: string | null;
  to: string;
  /** The day the sign-up steps were first counted on. */
  since: string | null;
  /** True when the period asked for starts before `since`, so the card covers fewer days than asked. */
  clipped: boolean;
  steps: FunnelStep[];
  /** Bought out of opened, percent with two decimals; null when nobody opened. */
  overall: number | null;
};

export type BannerTaps = { days: number; from: string; to: string; taps: Record<string, number>; total: number };

/** (b) The one threshold: yesterday's refused share must stand this many points above the average of the days before. */
export const STUMBLE_JUMP_POINTS = 15;
/** (b) A day with fewer tries than this sends nothing (three failures on a quiet day are not a jump). */
export const STUMBLE_MIN_TRIES = 20;
/** (b) The days before yesterday that make the average, and how many of them must hold tries before a mail is possible. */
export const STUMBLE_BASELINE_DAYS = 7;
export const STUMBLE_BASELINE_MIN_DAYS = 3;
/** (b) The morning window, Riyadh hours: a server that was down all morning skips the day instead of mailing at night. */
const ALERT_FROM_HOUR = 8;
const ALERT_UNTIL_HOUR = 12;
export const STUMBLE_ALERT_KEY = 'funnel:stumbleAlert';

export type StumbleOutcome = 'outside_morning' | 'already_checked' | 'quiet_day' | 'no_baseline' | 'steady' | 'mailed';
export type StumbleCheck = { outcome: StumbleOutcome; day: string; share: number | null; baseline: number | null; tries: number };

const percent = (part: number, whole: number, decimals = 1): number => {
  const scale = 10 ** decimals;
  return Math.round((part / whole) * 100 * scale) / scale;
};

type Deps = {
  kv: KV;
  log: FastifyBaseLogger;
  analytics: AnalyticsService;
  notifier: Pick<Notifier, 'signinStumbles'>;
  /** New store purchases per Riyadh day — the same series the dashboard home shows as «شراء جديد». */
  purchases: (days: number, now: number) => Promise<{ day: string; purchases: number }[]>;
};

export class FunnelService {
  /** One check at a time, so two timers never both pass the «already checked» mark. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  /** (a) The funnel over the last `days` Riyadh days, never reading a day before counting began. */
  async report(days: number, now = Date.now()): Promise<FunnelReport> {
    const [docs, since, purchases] = await Promise.all([this.deps.analytics.stored(days, now), this.deps.analytics.funnelSince(), this.deps.purchases(days, now)]);
    const first = docs[0]?.day ?? riyadhDay(now);
    const to = docs[docs.length - 1]?.day ?? riyadhDay(now);
    const from = since === null ? null : since > first ? since : first;
    const guests = new Set<string>();
    const memberPage = new Set<string>();
    const acts = { number: 0, proved: 0, form: 0 };
    let bought = 0;
    if (from !== null) {
      for (const { day, doc } of docs) {
        if (day < from || !doc) continue;
        // A visitor key is `c:<account>` or `d:<device>`: a device seen without a session is a guest.
        for (const key of Array.isArray(doc.visitors) ? doc.visitors : []) if (key.startsWith('d:')) guests.add(key);
        for (const key of Array.isArray(doc.memberPage) ? doc.memberPage : []) memberPage.add(key);
        acts.number += doc.funnel?.number ?? 0;
        acts.proved += doc.funnel?.proved ?? 0;
        acts.form += doc.funnel?.form ?? 0;
      }
      for (const row of purchases) if (row.day >= from && row.day <= to) bought += row.purchases;
    }
    const rows: Omit<FunnelStep, 'onward'>[] = [
      { key: 'opened', count: guests.size, counted: 'people', source: 'app' },
      { key: 'number', count: acts.number, counted: 'acts', source: 'server' },
      { key: 'proved', count: acts.proved, counted: 'acts', source: 'server' },
      { key: 'form', count: acts.form, counted: 'acts', source: 'server' },
      { key: 'membership', count: memberPage.size, counted: 'people', source: 'app' },
      { key: 'bought', count: bought, counted: 'acts', source: 'store' },
    ];
    const steps = rows.map((row, index): FunnelStep => {
      const next = rows[index + 1];
      return { ...row, onward: next && row.count > 0 && next.count <= row.count ? percent(next.count, row.count) : null };
    });
    return { days, from, to, since, clipped: since !== null && since > first, steps, overall: guests.size > 0 && bought <= guests.size ? percent(bought, guests.size, 2) : null };
  }

  /** (c) Taps per home banner over the last `days` Riyadh days — only the banners standing in the slots now. */
  async bannerTaps(days: number, now = Date.now()): Promise<BannerTaps> {
    const [docs, ids] = await Promise.all([this.deps.analytics.stored(days, now), homeBannerIds(this.deps.kv)]);
    const taps: Record<string, number> = {};
    for (const [slot, id] of Object.entries(ids)) {
      taps[slot] = docs.reduce((sum, { doc }) => sum + (doc?.banners?.[id] ?? 0), 0);
    }
    return { days, from: docs[0]?.day ?? riyadhDay(now), to: docs[docs.length - 1]?.day ?? riyadhDay(now), taps, total: Object.values(taps).reduce((sum, count) => sum + count, 0) };
  }

  /** (b) The timer's entry: one check a morning; a failure is logged and never thrown. */
  run(now = Date.now()): Promise<StumbleCheck | null> {
    const next = this.chain.then(() => this.check(now)).catch((error: unknown) => {
      this.deps.log.error({ err: error }, 'sign-in stumbles check failed');
      return null;
    });
    this.chain = next;
    return next;
  }

  private async check(now: number): Promise<StumbleCheck> {
    const today = riyadhDay(now);
    const day = riyadhDay(riyadhDayStart(today) - 1);
    const none = { day, share: null, baseline: null, tries: 0 };
    const hour = riyadhHour(now);
    if (hour < ALERT_FROM_HOUR || hour >= ALERT_UNTIL_HOUR) return { outcome: 'outside_morning', ...none };
    const marked = (await this.deps.kv.get<{ day: string }>(STUMBLE_ALERT_KEY))?.day ?? '';
    if (marked >= day) return { outcome: 'already_checked', ...none };
    // Marked before anything is read or sent: a crash mid-way costs one day's mail, never a second one.
    await this.deps.kv.set(STUMBLE_ALERT_KEY, { day });

    const yesterday = await refusalDay(this.deps.kv, day);
    const tries = yesterday.passed + yesterday.refused;
    if (tries < STUMBLE_MIN_TRIES) return { outcome: 'quiet_day', ...none, tries };
    const share = percent(yesterday.refused, tries);

    let baseTries = 0;
    let baseRefused = 0;
    let baseDays = 0;
    for (let back = 1; back <= STUMBLE_BASELINE_DAYS; back += 1) {
      const before = await refusalDay(this.deps.kv, riyadhDay(riyadhDayStart(day) - back * DAY_MS + 1));
      const count = before.passed + before.refused;
      if (count === 0) continue;
      baseDays += 1;
      baseTries += count;
      baseRefused += before.refused;
    }
    // The first days after the counter starts (or a week nobody tried) give no average to compare against.
    if (baseDays < STUMBLE_BASELINE_MIN_DAYS || baseTries < STUMBLE_MIN_TRIES) return { outcome: 'no_baseline', day, share, baseline: null, tries };
    const baseline = percent(baseRefused, baseTries);
    if (share - baseline < STUMBLE_JUMP_POINTS) return { outcome: 'steady', day, share, baseline, tries };

    this.deps.notifier.signinStumbles({
      day,
      share,
      baseline,
      baselineDays: baseDays,
      tries,
      refused: yesterday.refused,
      steps: yesterday.steps.filter((step) => step.passed + step.refused > 0).map((step) => ({ label: step.label, tries: step.passed + step.refused, refused: step.refused })),
      reasons: yesterday.reasons.slice(0, 5).map((reason) => ({ label: reason.label, step: yesterday.steps.find((step) => step.step === reason.step)?.label ?? '', count: reason.count })),
    });
    this.deps.log.info({ day, share, baseline, tries }, 'sign-in stumbles jumped: team mailed');
    return { outcome: 'mailed', day, share, baseline, tries };
  }
}

/** The routes whose success is a sign-up step; `quick/start` is one only when it answered a NEW number. */
const STEP_ROUTES: Record<string, 'number' | 'proved' | 'form' | 'quick'> = {
  '/api/auth/quick/start': 'quick',
  '/api/auth/phone-proof/start': 'number',
  '/api/auth/phone-proof/confirm': 'proved',
  '/api/auth/register': 'form',
  '/api/auth/social/complete': 'form',
};
const MAX_NUMBERS_A_DAY = 50_000;

/**
 * (a) Counts the sign-up steps where they succeed — one hook, the auth routes stay untouched (as the M33 hook does).
 * A number that asks for its code again the same day is one number: its mark lives in memory only (a hash, gone
 * with the day or a restart) and is never stored.
 */
export function countSignupSteps(app: FastifyInstance, analytics: AnalyticsService): void {
  let numbersDay = '';
  let numbers = new Set<string>();
  const firstToday = (body: unknown): boolean => {
    const phone = body && typeof body === 'object' && typeof (body as { phone?: unknown }).phone === 'string' ? (body as { phone: string }).phone.replace(/\D/g, '').slice(-9) : '';
    if (!phone) return true;
    const day = riyadhDay(Date.now());
    if (day !== numbersDay) {
      numbersDay = day;
      numbers = new Set();
    }
    const mark = createHash('sha256').update(`${day}|${phone}`).digest('hex').slice(0, 16);
    if (numbers.has(mark)) return false;
    if (numbers.size < MAX_NUMBERS_A_DAY) numbers.add(mark);
    return true;
  };
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.method !== 'POST' || reply.statusCode >= 400) return payload;
    const step = STEP_ROUTES[request.routeOptions.url ?? ''];
    if (!step) return payload;
    try {
      if (step === 'quick') {
        // An existing account's sign-in code is not a sign-up step.
        if (typeof payload === 'string' && payload.includes('"kind":"signup"') && firstToday(request.body)) analytics.funnel('number');
      } else if (step === 'number') {
        if (firstToday(request.body)) analytics.funnel('number');
      } else {
        analytics.funnel(step);
      }
    } catch {
      // A count never fails the request it rode on.
    }
    return payload;
  });
}
