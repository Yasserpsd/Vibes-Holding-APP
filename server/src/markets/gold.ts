import type { FastifyBaseLogger, FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { guard, parse, RequestError, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import type { AppLang } from '../lang.js';
import type { PushKind } from '../push/kinds.js';
import type { PushMessage } from '../push/service.js';
import { riyadhDay, riyadhHour } from '../riyadh.js';
import type { KV } from '../store.js';
import { DISCLAIMER, DISCLAIMER_EN } from './alerts.js';
import type { MarketQuote, MarketsService } from './service.js';

/**
 * M306 «تنبيه سعر الذهب للمهتمين»: an account turns on ONE rule of its own for gold — a move of a chosen percentage
 * against the previous close, or the price crossing a level it wrote (the ounce in dollars or the 24-karat gram in
 * riyals, the two figures the markets screen shows). Off for everyone until the member switches it on himself.
 *
 * The price is the one the server already reads (markets/service.ts, Yahoo Finance, no key, every 30 s); nothing is
 * added to the feed. The text is built from the feed's own numbers: the price, the move, the time of the reading —
 * information only, no advice, no forecast, and the same disclaimer the markets screen carries. No AI writes it.
 *
 * Sending rules:
 *  - at most ONE gold alert per account per Riyadh day (the club-wide M179 gold alert of that day counts as it);
 *  - only between 08:00 and 22:00 Riyadh. A level crossed at night is told at 08:00 if the price is still across;
 *    a percentage move reached at night is told at 08:00 only if it still stands;
 *  - a closed market (a reading older than 30 minutes) moves nothing and sends nothing;
 *  - the first reading only records: a rule starts from the price at the moment it was saved, and after the server
 *    has gone a whole hour without a live reading (first deploy, an outage, a weekend) the next reading sends nothing;
 *  - a crossed level alerts once, then waits until the price has come back to the side it started from.
 */
const RULES_KEY = 'markets:gold:rules';
const READING_KEY = 'markets:gold:reading';
/** A reading older than this is a closed market showing its last trade. */
const FRESH_MS = 30 * 60_000;
/** This long without a live reading = the next one only records. */
const GAP_MS = 60 * 60_000;
export const GOLD_HOURS = { from: 8, to: 22 } as const;
export const GOLD_PERCENT = { min: 0.5, max: 20, default: 2 } as const;
const MAX_LEVEL = 1_000_000;
/** The push kind: the M297 «رسائل المستشار» switch already covers «the market alerts». */
const KIND: PushKind = 'advisor';

export type GoldMode = 'percent' | 'level';
export type GoldUnit = 'ounce' | 'gram';
type Side = 'below' | 'above';

/** What the member chose. `level` is in dollars per ounce or in riyals per 24-karat gram, as `unit` says. */
export type GoldRule = { on: boolean; mode: GoldMode; percent: number; level: number | null; unit: GoldUnit };
export type GoldRuleView = GoldRule & { lastSentAt: string | null };

type Stored = GoldRule & {
  /** Level rule: the side the price stood on when the rule was saved (null until the first reading). */
  home: Side | null;
  /** Level rule: false after its alert, until the price is back on the `home` side. */
  armed: boolean;
  /** Percent rule: the move already stands at the threshold (told, or already there when the rule was saved). */
  over: boolean | null;
  sentDay?: string;
  sentAt?: number;
};
type Book = Record<string, Stored>;

export type GoldAlert =
  | { mode: 'percent'; quote: MarketQuote }
  | { mode: 'level'; quote: MarketQuote; level: number; unit: GoldUnit; direction: Side };

type PushLike = { notify(kind: PushKind, contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<unknown> };

type Deps = {
  kv: KV;
  log: FastifyBaseLogger;
  markets: Pick<MarketsService, 'quotes'>;
  push: PushLike;
  /** Whether the club-wide gold alert (M179) already went out this Riyadh day: it is then the day's one gold alert. */
  clubAlertSent?: (now: number) => Promise<boolean>;
  /** '0' stops the sending cold (GOLD_ALERTS); the saved rules stay. */
  enabled: boolean;
};

const DEFAULT_RULE: GoldRule = { on: false, mode: 'percent', percent: GOLD_PERCENT.default, level: null, unit: 'ounce' };

const amount = (value: number): string => value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const percent = (value: number): string => (Math.round(Math.abs(value) * 10) / 10).toString();
/** HH:MM on the Riyadh clock. */
const clock = (ms: number): string => new Date(ms + 3 * 3_600_000).toISOString().slice(11, 16);
const sideOf = (value: number, level: number): Side => (value >= level ? 'above' : 'below');
const valueOf = (quote: MarketQuote, unit: GoldUnit): number | undefined => (unit === 'gram' ? quote.gramSar : quote.price);

/** The notification of one alert: the feed's numbers and the time of its reading, nothing else. */
export function goldMessage(alert: GoldAlert, lang: AppLang): PushMessage {
  const { quote } = alert;
  const english = lang === 'en';
  const up = quote.changePct > 0;
  const pct = percent(quote.changePct);
  const price = amount(quote.price);
  const gram = quote.gramSar ? amount(quote.gramSar) : null;
  const time = clock(new Date(quote.at).getTime());
  let title: string;
  let move = '';
  if (alert.mode === 'percent') {
    title = english ? `Gold is ${up ? 'up' : 'down'} ${pct}% from the previous close` : `الذهب ${up ? 'ارتفع' : 'انخفض'} ${pct}% عن الإغلاق السابق`;
  } else {
    const level = amount(alert.level);
    const above = alert.direction === 'above';
    if (alert.unit === 'gram') title = english ? `24K gold gram ${above ? 'rose above' : 'fell below'} ${level} SAR` : `جرام الذهب عيار 24 ${above ? 'تجاوز' : 'انخفض دون'} ${level} ريال`;
    else title = english ? `Gold ${above ? 'rose above' : 'fell below'} ${level} USD per ounce` : `الذهب ${above ? 'تجاوز' : 'انخفض دون'} ${level} دولار للأونصة`;
    if (quote.changePct === 0) move = english ? ', unchanged from the previous close' : ' بلا تغيّر عن الإغلاق السابق';
    else move = english ? `, ${up ? 'up' : 'down'} ${pct}% from the previous close` : ` ${up ? 'بارتفاع' : 'بانخفاض'} ${pct}% عن الإغلاق السابق`;
  }
  const body = english
    ? `Ounce: ${price} USD${move}.${gram ? ` 24K gram: ${gram} SAR.` : ''} Reading of ${time} Riyadh time (Yahoo Finance). ${DISCLAIMER_EN}.`
    : `سعر الأونصة ${price} دولار${move}${gram ? `، وجرام عيار 24 بسعر ${gram} ريال` : ''}، حسب قراءة الساعة ${time} بتوقيت الرياض (المصدر: Yahoo Finance). ${DISCLAIMER}.`;
  return { title, body, data: { screen: '/markets', type: 'gold-alert', mode: alert.mode } };
}

export class GoldAlertService {
  private running = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  private async load(): Promise<Book> {
    return (await this.deps.kv.get<Book>(RULES_KEY)) ?? {};
  }

  /** One read-change-write at a time: a member saving his rule never loses to the tick, nor the tick to him. */
  private async mutate(change: (book: Book) => boolean): Promise<void> {
    const run = this.chain.then(async () => {
      const book = await this.load();
      if (change(book)) await this.deps.kv.set(RULES_KEY, book);
    });
    this.chain = run.catch(() => undefined);
    await run;
  }

  private static viewOf(row: Stored | undefined): GoldRuleView {
    if (!row) return { ...DEFAULT_RULE, lastSentAt: null };
    return { on: row.on, mode: row.mode, percent: row.percent, level: row.level, unit: row.unit, lastSentAt: row.sentAt ? new Date(row.sentAt).toISOString() : null };
  }

  async view(contactId: number): Promise<GoldRuleView> {
    return GoldAlertService.viewOf((await this.load())[String(contactId)]);
  }

  /** The member saved his rule. It starts from the price of this moment: what is already true is never announced. */
  async save(contactId: number, input: Partial<GoldRule> & { on: boolean }, now = Date.now()): Promise<GoldRuleView> {
    const quote = await this.gold(now).catch(() => null);
    let saved: Stored | undefined;
    await this.mutate((book) => {
      const before = book[String(contactId)];
      const rule: GoldRule = { ...DEFAULT_RULE, ...(before ? GoldAlertService.viewOf(before) : {}), ...input };
      if (rule.on && rule.mode === 'level' && !(rule.level && rule.level > 0)) throw new RequestError('invalid', 'اكتب السعر الذي تريد التنبيه عنده');
      const value = quote && rule.level ? valueOf(quote, rule.unit) : undefined;
      saved = {
        on: rule.on,
        mode: rule.mode,
        percent: rule.percent,
        level: rule.level,
        unit: rule.unit,
        home: value !== undefined && rule.level ? sideOf(value, rule.level) : null,
        armed: true,
        over: quote ? Math.abs(quote.changePct) >= rule.percent : null,
        // The day's one alert stays used: switching the rule off and on is not a way around it.
        ...(before?.sentDay ? { sentDay: before.sentDay } : {}),
        ...(before?.sentAt ? { sentAt: before.sentAt } : {}),
      };
      book[String(contactId)] = saved;
      return true;
    });
    return GoldAlertService.viewOf(saved);
  }

  /** A deleted account leaves no rule behind. */
  async forgetContact(contactId: number): Promise<void> {
    await this.mutate((book) => {
      if (!(String(contactId) in book)) return false;
      delete book[String(contactId)];
      return true;
    });
  }

  /** The accounts whose own rule already told them about gold on this Riyadh day (the club-wide alert skips them). */
  async toldOn(day: string): Promise<Set<number>> {
    const book = await this.load();
    return new Set(Object.entries(book).filter(([, row]) => row.sentDay === day).map(([id]) => Number(id)));
  }

  /** For a dashboard figure one day: how many rules are on, by kind. */
  async counts(): Promise<{ on: number; percent: number; level: number }> {
    const rows = Object.values(await this.load()).filter((row) => row.on);
    return { on: rows.length, percent: rows.filter((row) => row.mode === 'percent').length, level: rows.filter((row) => row.mode === 'level').length };
  }

  private async gold(now: number): Promise<MarketQuote | null> {
    const { quotes } = await this.deps.markets.quotes(now);
    return quotes.find((quote) => quote.key === 'gold') ?? null;
  }

  /** One pass over every rule that is on. Safe to call any time; returns how many alerts it sent. */
  async tick(now = Date.now()): Promise<number> {
    if (!this.deps.enabled || this.running) return 0;
    this.running = true;
    try {
      // Nobody turned a rule on: nothing is read at all.
      if (!Object.values(await this.load()).some((row) => row.on)) return 0;
      const quote = await this.gold(now);
      if (!quote) return 0;
      const age = now - new Date(quote.at).getTime();
      if (!Number.isFinite(age) || age > FRESH_MS) return 0;
      const last = await this.deps.kv.get<{ at: number }>(READING_KEY);
      const recordOnly = !last || now - last.at > GAP_MS;
      await this.deps.kv.set(READING_KEY, { at: now });
      const day = riyadhDay(now);
      const hour = riyadhHour(now);
      const open = hour >= GOLD_HOURS.from && hour < GOLD_HOURS.to;
      const clubSent = this.deps.clubAlertSent ? await this.deps.clubAlertSent(now).catch(() => false) : false;
      const due: { contactId: number; alert: GoldAlert }[] = [];
      // The marks land BEFORE the sends: a crash half-way never tells a member twice.
      await this.mutate((book) => {
        let changed = false;
        for (const [id, row] of Object.entries(book)) {
          if (!row.on) continue;
          const used = clubSent || row.sentDay === day;
          if (row.mode === 'level') {
            const value = row.level ? valueOf(quote, row.unit) : undefined;
            if (value === undefined || !row.level) continue;
            const side = sideOf(value, row.level);
            if (row.home === null) {
              row.home = side;
              row.armed = true;
              changed = true;
            } else if (!row.armed) {
              if (side === row.home) {
                row.armed = true;
                changed = true;
              }
            } else if (side !== row.home && !recordOnly && !used && open) {
              // Crossed while the day's alert is used or at night: it stays armed and is told at the next allowed moment.
              row.armed = false;
              row.sentDay = day;
              row.sentAt = now;
              changed = true;
              due.push({ contactId: Number(id), alert: { mode: 'level', quote, level: row.level, unit: row.unit, direction: side } });
            }
            continue;
          }
          const isOver = Math.abs(quote.changePct) >= row.percent;
          if (row.over === null || recordOnly) {
            if (row.over !== isOver) {
              row.over = isOver;
              changed = true;
            }
          } else if (!isOver) {
            if (row.over) {
              row.over = false;
              changed = true;
            }
          } else if (!row.over) {
            if (used) {
              // The day's alert is used: this move is not told tomorrow as if it were new.
              row.over = true;
              changed = true;
            } else if (open) {
              row.over = true;
              row.sentDay = day;
              row.sentAt = now;
              changed = true;
              due.push({ contactId: Number(id), alert: { mode: 'percent', quote } });
            }
            // At night it waits: told at 08:00 only if the move still stands.
          }
        }
        return changed;
      });
      for (const { contactId, alert } of due) {
        await this.deps.push
          .notify(KIND, contactId, (lang) => goldMessage(alert, lang))
          .catch((error: unknown) => this.deps.log.warn({ err: error, contactId }, 'gold alert push failed'));
      }
      if (due.length) this.deps.log.info({ count: due.length, price: quote.price, changePct: quote.changePct }, 'gold alert push');
      return due.length;
    } finally {
      this.running = false;
    }
  }
}

const ruleSchema = z.object({
  on: z.boolean(),
  mode: z.enum(['percent', 'level']).optional(),
  percent: z.number().min(GOLD_PERCENT.min, 'اختر نسبة بين 0.5% و20%').max(GOLD_PERCENT.max, 'اختر نسبة بين 0.5% و20%').optional(),
  level: z.number().positive('اكتب السعر الذي تريد التنبيه عنده').max(MAX_LEVEL, 'السعر المكتوب أكبر من المسموح').nullable().optional(),
  unit: z.enum(['ounce', 'gram']).optional(),
});

export type GoldAlertRoutesOptions = { service: GoldAlertService; auth: AuthService; silenced: (contactId: number) => Promise<boolean> };

/** The member's own rule: any signed-in account reads it and saves it. `silenced` = he turned «رسائل المستشار» off. */
export const goldAlertRoutes: FastifyPluginAsync<GoldAlertRoutesOptions> = async (app, { service, auth, silenced }) => {
  const requireSession = sessionGuard(auth);

  app.get(
    '/api/markets/gold-alert',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      void reply.header('cache-control', 'no-store');
      const contactId = current.session.contactId;
      return { rule: await service.view(contactId), silenced: await silenced(contactId), hours: GOLD_HOURS };
    }),
  );

  app.put(
    '/api/markets/gold-alert',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const body = parse(ruleSchema, request.body, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      const contactId = current.session.contactId;
      // Only what the app sent is changed: a plain «off» keeps the rule he wrote for the day he turns it on again.
      const input = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)) as Partial<GoldRule> & { on: boolean };
      return { ok: true, rule: await service.save(contactId, input), silenced: await silenced(contactId), hours: GOLD_HOURS };
    }),
  );
};
