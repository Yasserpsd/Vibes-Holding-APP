import type { FastifyBaseLogger } from 'fastify';

import { riyadhDay } from '../riyadh.js';
import type { KV } from '../store.js';

/**
 * M33 (M22 inside it): usage analytics, aggregates only. The app reports which screens were opened
 * (batched, JS only, no third-party service); the advisor, Projects Bank unlock and news routes count
 * themselves through one hook in app.ts. Everything lands in one small document per Riyadh day:
 * views per screen, event counters, and the day's visitors as opaque keys (`c:<contactId>` or
 * `d:<device>`) used only to count unique visitors — never who watched what (the store data-safety
 * forms of M8 say so). Counts sit in memory first and reach the store every few seconds.
 */
export type EventKey = 'advisorMessages' | 'pbUnlocks' | 'newsReads' | 'appOpens';
export const EVENT_KEYS: readonly EventKey[] = ['advisorMessages', 'pbUnlocks', 'newsReads', 'appOpens'];

/**
 * M285: unique people (members and guests) over rolling windows ending today, and the window before
 * each one — counted from the per-day visitor keys, so a person opening on five days counts once.
 */
export type ActiveUsers = { today: number; week: number; prevWeek: number; month: number; prevMonth: number; period: number; /** M323: the 30-day figure split — people signed in to an account, and devices that never signed in. */ monthAccounts: number; monthGuests: number };
/** M285: sums over the same rolling windows (screen views, app opens). */
export type WindowSums = { week: number; prevWeek: number; month: number; prevMonth: number };

/**
 * M304: the sign-up steps the server counts itself (nothing typed is kept): a WhatsApp code sent to a NEW number,
 * a number proven by its code, a sign-up form accepted.
 */
export type FunnelAct = 'number' | 'proved' | 'form';
export const FUNNEL_ACTS: readonly FunnelAct[] = ['number', 'proved', 'form'];

export type AnalyticsDayDoc = {
  screens: Record<string, number>;
  events: Partial<Record<EventKey, number>>;
  visitors: string[];
  /** M304: the day's sign-up steps (absent on days before M304). */
  funnel?: Partial<Record<FunnelAct, number>>;
  /** M304: the day's visitors without a membership who opened the membership page (opaque keys, as `visitors`). */
  memberPage?: string[];
  /** M304: taps per home banner, keyed by the banner's id (its slot and a mark of its picture). */
  banners?: Record<string, number>;
};

/** One day as the dashboard reads it: the visitors list stays inside the store. */
export type AnalyticsDay = {
  day: string;
  visitors: number;
  views: number;
  screens: Record<string, number>;
  events: Record<EventKey, number>;
};

export const ANALYTICS_INDEX_KEY = 'analytics:index';
export const analyticsDayKey = (day: string): string => `analytics:days:${day}`;
/** M304: the first Riyadh day the sign-up steps were counted on; the funnel never reads a day before it. */
export const FUNNEL_SINCE_KEY = 'analytics:funnelSince';

/**
 * M323 (owner, 2026-12-02: 1,030 active people against 908 installs): a person was counted twice — as `d:<device>`
 * on the screens before he signs in and as `c:<contactId>` after. Every signed-in batch now teaches the server which
 * account its device belongs to; the unique counts read a device through that link, so days already stored are
 * corrected too as soon as the account opens the app again. The link is used for counting only.
 */
export const ANALYTICS_ALIASES_KEY = 'analytics:aliases';
const MAX_ALIASES = 100_000;

const FLUSH_MS = 15_000;
const KEEP_DAYS = 400;
const MAX_SCREENS_PER_DAY = 200;
const MAX_VISITORS_PER_DAY = 20_000;
const SCREEN_NAME = /^[a-z0-9/\[\]()._-]{1,64}$/i;

/** M304: a home banner's id as the server hands it to the app — `home.slide.<door>.<n>~<picture mark>`. */
const BANNER_ID = /^home\.slide\.[a-z-]{1,24}\.\d{1,2}~[a-f0-9]{8}$/;
const MAX_BANNERS_PER_DAY = 80;

type Pending = { screens: Map<string, number>; events: Map<EventKey, number>; visitors: Set<string>; funnel: Map<FunnelAct, number>; memberPage: Set<string>; banners: Map<string, number> };

const emptyPending = (): Pending => ({ screens: new Map(), events: new Map(), visitors: new Set(), funnel: new Map(), memberPage: new Set(), banners: new Map() });

export const isBannerId = (value: string): boolean => BANNER_ID.test(value);

export const isScreenName = (value: string): boolean => SCREEN_NAME.test(value);

type Deps = { kv: KV; log: FastifyBaseLogger };

export class AnalyticsService {
  /** Counts since the last flush, by Riyadh day (a batch near midnight lands on the new day). */
  private pending = new Map<string, Pending>();
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  /** M323: device → account links as stored (null until first read), and those learned since the last flush. */
  private aliases: Map<string, string> | null = null;
  private learned = new Map<string, string>();

  constructor(private readonly deps: Deps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  private day(now: number): Pending {
    const day = riyadhDay(now);
    let pending = this.pending.get(day);
    if (!pending) {
      pending = emptyPending();
      this.pending.set(day, pending);
    }
    return pending;
  }

  /**
   * One screens batch from the app. Bad names are dropped quietly; the visitor counts once per day.
   * M285: `opens` = app launches and returns from the background carried by the batch (apps before M285 send none).
   */
  screens(batch: string[], visitor: string, now = Date.now(), opens = 0): void {
    const pending = this.day(now);
    for (const screen of batch) {
      if (!isScreenName(screen)) continue;
      pending.screens.set(screen, (pending.screens.get(screen) ?? 0) + 1);
    }
    if (opens > 0) pending.events.set('appOpens', (pending.events.get('appOpens') ?? 0) + opens);
    pending.visitors.add(visitor);
  }

  /** M323: a signed-in batch came from this device — its guest key counts as that account from now on. */
  link(device: string, contactId: number): void {
    const key = 'd:' + device;
    const account = 'c:' + contactId;
    if (this.aliases?.get(key) === account || this.learned.get(key) === account) return;
    this.learned.set(key, account);
  }

  private async aliasMap(): Promise<Map<string, string>> {
    if (!this.aliases) {
      const stored = await this.deps.kv.get<{ map?: Record<string, string> }>(ANALYTICS_ALIASES_KEY);
      this.aliases = new Map(Object.entries(stored?.map ?? {}));
    }
    return this.aliases;
  }

  private async saveLinks(learned: Map<string, string>): Promise<void> {
    const aliases = await this.aliasMap();
    let changed = false;
    for (const [key, account] of learned) {
      if (aliases.get(key) === account) continue;
      // The oldest links leave first when the map is full (a Map keeps insertion order).
      if (!aliases.has(key) && aliases.size >= MAX_ALIASES) aliases.delete(aliases.keys().next().value as string);
      aliases.set(key, account);
      changed = true;
    }
    if (changed) await this.deps.kv.set(ANALYTICS_ALIASES_KEY, { map: Object.fromEntries(aliases) });
  }

  /** One counted act (an advisor message, a Projects Bank unlock, a news item opened). */
  hit(event: EventKey, visitor: string | null = null, now = Date.now()): void {
    const pending = this.day(now);
    pending.events.set(event, (pending.events.get(event) ?? 0) + 1);
    if (visitor) pending.visitors.add(visitor);
  }

  /** M304: one sign-up step that the server saw succeed. */
  funnel(act: FunnelAct, now = Date.now()): void {
    const pending = this.day(now);
    pending.funnel.set(act, (pending.funnel.get(act) ?? 0) + 1);
  }

  /** M304: a visitor without a membership opened the membership page (once a day per visitor). */
  memberPage(visitor: string, now = Date.now()): void {
    this.day(now).memberPage.add(visitor);
  }

  /** M304: taps on home banners carried by a batch. Ids that are not a banner's are dropped quietly. */
  banners(ids: string[], now = Date.now()): void {
    const pending = this.day(now);
    for (const id of ids) {
      if (!isBannerId(id)) continue;
      pending.banners.set(id, (pending.banners.get(id) ?? 0) + 1);
    }
  }

  /** Merges the pending counts into their day documents; serialized, and never throws (analytics must not break a request). */
  flush(): Promise<void> {
    if (this.pending.size === 0 && this.learned.size === 0) return Promise.resolve();
    const taken = this.pending;
    this.pending = new Map();
    const learned = this.learned;
    this.learned = new Map();
    const run = this.chain.then(async () => {
      if (learned.size) {
        try {
          await this.saveLinks(learned);
        } catch (error) {
          this.deps.log.warn({ reason: error instanceof Error ? error.message : 'unknown' }, 'analytics device links not saved');
        }
      }
      for (const [day, pending] of taken) {
        try {
          await this.merge(day, pending);
        } catch (error) {
          this.deps.log.warn({ day, reason: error instanceof Error ? error.message : 'unknown' }, 'analytics day not saved');
        }
      }
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async merge(day: string, pending: Pending): Promise<void> {
    const stored: AnalyticsDayDoc = (await this.deps.kv.get<AnalyticsDayDoc>(analyticsDayKey(day))) ?? { screens: {}, events: {}, visitors: [] };
    const screens: Record<string, number> = { ...stored.screens };
    for (const [screen, count] of pending.screens) {
      // A flood of unknown names never grows the document without bound: extra screens fold into one row.
      const name = screens[screen] !== undefined || Object.keys(screens).length < MAX_SCREENS_PER_DAY ? screen : 'other';
      screens[name] = (screens[name] ?? 0) + count;
    }
    const events: AnalyticsDayDoc['events'] = { ...stored.events };
    for (const [event, count] of pending.events) events[event] = (events[event] ?? 0) + count;
    const visitors = new Set(Array.isArray(stored.visitors) ? stored.visitors : []);
    for (const visitor of pending.visitors) {
      if (visitors.size >= MAX_VISITORS_PER_DAY) break;
      visitors.add(visitor);
    }
    // M304: the three additions are written only once they hold something, so older days keep their shape.
    const funnel: NonNullable<AnalyticsDayDoc['funnel']> = { ...stored.funnel };
    for (const [act, count] of pending.funnel) funnel[act] = (funnel[act] ?? 0) + count;
    const memberPage = new Set(Array.isArray(stored.memberPage) ? stored.memberPage : []);
    for (const visitor of pending.memberPage) {
      if (memberPage.size >= MAX_VISITORS_PER_DAY) break;
      memberPage.add(visitor);
    }
    const banners: Record<string, number> = { ...stored.banners };
    for (const [id, count] of pending.banners) {
      // Invented ids never grow the document without bound.
      if (banners[id] === undefined && Object.keys(banners).length >= MAX_BANNERS_PER_DAY) continue;
      banners[id] = (banners[id] ?? 0) + count;
    }
    const doc: AnalyticsDayDoc = { screens, events, visitors: [...visitors] };
    if (Object.keys(funnel).length) doc.funnel = funnel;
    if (memberPage.size) doc.memberPage = [...memberPage];
    if (Object.keys(banners).length) doc.banners = banners;
    await this.deps.kv.set(analyticsDayKey(day), doc);
    if (doc.funnel || doc.memberPage) await this.markFunnelStart(day);
    await this.index(day);
  }

  private funnelStart: string | null = null;

  /** M304: remembers the first day a sign-up step was counted on (written once, moved back only by an earlier day). */
  private async markFunnelStart(day: string): Promise<void> {
    if (this.funnelStart && this.funnelStart <= day) return;
    const stored = (await this.deps.kv.get<{ day: string }>(FUNNEL_SINCE_KEY))?.day ?? null;
    if (stored && stored <= day) {
      this.funnelStart = stored;
      return;
    }
    await this.deps.kv.set(FUNNEL_SINCE_KEY, { day });
    this.funnelStart = day;
  }

  /** M304: the first day the sign-up steps were counted on, or null while nothing was counted yet. */
  async funnelSince(): Promise<string | null> {
    await this.flush();
    await this.chain;
    return (await this.deps.kv.get<{ day: string }>(FUNNEL_SINCE_KEY))?.day ?? null;
  }

  /** M304: the stored documents of the last `days` Riyadh days, oldest first (a day nothing happened on is null). */
  async stored(days: number, now = Date.now()): Promise<{ day: string; doc: AnalyticsDayDoc | null }[]> {
    await this.flush();
    await this.chain;
    const out: { day: string; doc: AnalyticsDayDoc | null }[] = [];
    for (let back = days - 1; back >= 0; back -= 1) {
      const day = riyadhDay(now - back * 86_400_000);
      out.push({ day, doc: await this.deps.kv.get<AnalyticsDayDoc>(analyticsDayKey(day)) });
    }
    return out;
  }

  /** The list of recorded days (kv cannot list keys); days beyond the keep window are deleted with their documents. */
  private async index(day: string): Promise<void> {
    const stored = (await this.deps.kv.get<{ days: string[] }>(ANALYTICS_INDEX_KEY))?.days ?? [];
    if (stored.includes(day)) return;
    const days = [...stored, day].sort();
    const cutoff = riyadhDay(Date.now() - KEEP_DAYS * 86_400_000);
    const kept: string[] = [];
    for (const entry of days) {
      if (entry < cutoff) await this.deps.kv.delete(analyticsDayKey(entry));
      else kept.push(entry);
    }
    await this.deps.kv.set(ANALYTICS_INDEX_KEY, { days: kept });
  }

  /** The last `days` Riyadh days for the dashboard, oldest first, empty days included so charts keep their axis. */
  async overview(days: number, now = Date.now()): Promise<{ days: AnalyticsDay[]; active: ActiveUsers; views: WindowSums; opens: WindowSums }> {
    await this.flush();
    // M285: at least 60 days are read so «this month vs the month before» always has both windows.
    const span = Math.max(days, 60);
    const aliases = await this.aliasMap();
    const out: AnalyticsDay[] = [];
    const keys: string[][] = [];
    const viewsByDay: number[] = [];
    const opensByDay: number[] = [];
    for (let back = span - 1; back >= 0; back -= 1) {
      const day = riyadhDay(now - back * 86_400_000);
      const doc = await this.deps.kv.get<AnalyticsDayDoc>(analyticsDayKey(day));
      const screens = doc?.screens ?? {};
      const events = { advisorMessages: 0, pbUnlocks: 0, newsReads: 0, appOpens: 0, ...doc?.events };
      const views = Object.values(screens).reduce((sum, count) => sum + count, 0);
      // M323: a device that later signed in counts as its account, on this day and in every window.
      const visitors = [...new Set((Array.isArray(doc?.visitors) ? doc.visitors : []).map((key) => aliases.get(key) ?? key))];
      keys.push(visitors);
      viewsByDay.push(views);
      opensByDay.push(events.appOpens);
      if (back < days) out.push({ day, visitors: visitors.length, views, screens, events });
    }
    // keys[last] is today; a window of n days ending `offset` days ago.
    const people = (n: number, offset = 0): Set<string> => {
      const set = new Set<string>();
      const end = keys.length - offset;
      for (let index = Math.max(0, end - n); index < end; index += 1) for (const key of keys[index] ?? []) set.add(key);
      return set;
    };
    const unique = (n: number, offset = 0): number => people(n, offset).size;
    const monthAccounts = [...people(30)].filter((key) => key.startsWith('c:')).length;
    const active: ActiveUsers = {
      today: unique(1),
      week: unique(7),
      prevWeek: unique(7, 7),
      month: unique(30),
      prevMonth: unique(30, 30),
      period: unique(days),
      monthAccounts,
      monthGuests: unique(30) - monthAccounts,
    };
    const sums = (series: number[]): WindowSums => {
      const window = (n: number, offset = 0) => series.slice(Math.max(0, series.length - offset - n), series.length - offset).reduce((sum, value) => sum + value, 0);
      return { week: window(7), prevWeek: window(7, 7), month: window(30), prevMonth: window(30, 30) };
    };
    return { days: out, active, views: sums(viewsByDay), opens: sums(opensByDay) };
  }
}
