import type { FastifyBaseLogger } from 'fastify';

import { toMe, type Me, type Membership } from '../auth/service.js';
import type { SessionRecord } from '../auth/sessions.js';
import type { HqWallet, PublicVisit } from '../hq/service.js';
import type { HubClient, HubContact } from '../hub/types.js';
import type { AppLang } from '../lang.js';
import { arabicDay, englishDay } from '../mail/notify.js';
import type { PurchaseEvent } from '../membership/service.js';
import type { PushMessage, PushOutcome } from '../push/service.js';
import type { MemberRequest } from '../requests/model.js';
import { DAY_MS, riyadhDay, riyadhDayStart, riyadhHour } from '../riyadh.js';
import type { KV } from '../store.js';
import {
  ANNIVERSARY_LATE_DAYS,
  ANNIVERSARY_TRACE_DAYS,
  anniversaryNear,
  anniversaryWords,
  dayGap,
  membershipStart,
  YEAR_MIN_DAYS,
  YEAR_ORDER,
  YEAR_SCREEN,
  yearLineText,
  yearShareText,
  yearWindow,
  type Anniversary,
  type YearLineKey,
} from './year.js';

/**
 * M299 «قبل التجديد» (approved queue of 2026-11-29), three things on the membership's end date:
 *  (a) the renewal reminder — 14 days before the end, 3 days before, and once when it has ended;
 *  (b) «حصاد عضويتك» — what the member truly did with the membership (the recap page before renewal);
 *  (c) «ساعاتك لم تُستخدم» — one notice a month before the end to a member whose HQ hours are still there.
 *
 * The dates are the hub's (CLAUDE.md rule 2): the server asks `member_status` by contact id and keeps only a small
 * cache of the end date so it does not ask about every device every day. Nothing here sells (rule 3): no price, no
 * link, and every renewal action is the in-app `/membership` route.
 *
 * The sender's rules (the M252 lesson — a job once sent four notices at once):
 *  - one sweep per Riyadh day, at/after SEND_HOUR and never between 22:00 and 08:00;
 *  - one notice per member per sweep; when several are due (a first run, a server that was down) the most urgent
 *    one goes and the rest of that backlog is marked as spent, never sent later;
 *  - each reminder once per membership period (the period is named by its end date);
 *  - the day and the reminder are written BEFORE the push leaves: a crash means no notice, never two;
 *  - an expired membership gets only «انتهت عضويتك», within a week of the end; never (b) or (c).
 *
 * M305 adds, on the same sweep, trace and counting (the words and the dates are in `year.ts`):
 *  (d) the anniversary greeting — once a year on the day the membership began, to a membership that is running
 *      (honorary and Success Partners too); it loses the day to any reminder above and is then not sent later;
 *  (e) «عامك مع النادي» — the member's year, the recap's own numbers, with a text he can share.
 */
export const RENEWAL_KEY = 'renewal:state';
/** The daily sweep's hour in Riyadh — clear of the workshop reminder (09:00) and the projects push (12:00). */
export const SEND_HOUR = 10;
/** (c): the hours notice becomes due this many days before the end. */
export const HOURS_DAYS = 30;
/** (a): the two renewal steps before the end. */
export const RENEW_FIRST_DAYS = 14;
export const RENEW_LAST_DAYS = 3;
/** (a): «انتهت عضويتك» is said within this many days after the end, then never. */
export const ENDED_GRACE_DAYS = 7;
/** (b): the membership page offers the recap in the last days of the membership. */
export const RECAP_WINDOW_DAYS = 30;
/** How long the cached end date of a far-away membership is trusted before the hub is asked again. */
const RECHECK_DAYS = 7;
/** What every send here says it is: `data.type` for the app, and M297's kind (push/kinds.ts) — a member who switched «membership» reminders off is not pushed; the inbox trace stays. */
export const RENEWAL_PUSH_TYPE = 'renewal';
export const RENEWAL_PUSH_KIND = 'membership' as const;

export type ReminderKind = 'hours' | 'renew14' | 'renew3' | 'ended' | 'anniversary';
/** Most urgent first: what goes out when several are due on the same day. */
const PRIORITY: ReminderKind[] = ['ended', 'renew3', 'renew14', 'hours'];

/** `end` names the period the notice belongs to: the membership's end date, and for the greeting the anniversary's own day. */
type StoredNotice = { kind: ReminderKind; end: string; at: string; hours?: number; years?: number };
type MemberRow = {
  /** The hub's end date at the last check (null = no dated membership). */
  end: string | null;
  checkedDay: string;
  /** M305: the day the membership began, as derived from the hub's answer at the last check (null = not known). */
  since?: string | null;
  /** Reminder → the period (end date) it was spent on: sent, or dropped as backlog. */
  sent: Partial<Record<ReminderKind, string>>;
  /** What was really sent: the inbox trace. */
  notices: StoredNotice[];
};
type State = { lastDay: string | null; members: Record<string, MemberRow> };

export type RenewalNotice = { id: string; kind: ReminderKind | /** M365-4: the HQ booking reminder's trace (hq/reminders.ts). */ 'hq_visit'; title: string; body: string; screen: string; at: string };
export type RenewalOverview = { recap: boolean; /** M305: «عامك مع النادي» is offered (a running membership that is a few months old). */ year: boolean; daysLeft: number | null; endDate: string | null; notices: RenewalNotice[] };
export type RecapLineKey = 'meetups' | 'hqVisits' | 'hqHours' | 'partnerships' | 'projects' | 'services' | 'days';
export type Recap = {
  available: boolean;
  endDate: string | null;
  daysLeft: number | null;
  /** Only what is above zero, the relationships and meetups first; an empty list = nothing recorded yet. */
  lines: { key: RecapLineKey; count: number }[];
  /** The one renewal action: always the in-app membership page. */
  action: { screen: '/membership' };
};
/** M305 «عامك مع النادي»: the member's own numbers since `from`, each with its words; `share` is the text he may send out. */
export type YearPage = {
  available: boolean;
  /** The greeting's words while the anniversary is near, else null. */
  greeting: { title: string; body: string } | null;
  /** The day the membership began, and the day the numbers start. */
  since: string | null;
  from: string | null;
  years: number;
  /** Only what is above zero; an empty list = nothing recorded yet. */
  lines: { key: YearLineKey; count: number; text: string }[];
  /** null when there is nothing to tell yet. */
  share: { text: string } | null;
  /** A paid membership in its last weeks: the page may point to the in-app membership page. Never for honorary or Success Partners. */
  renew: boolean;
};
export type SweepResult = { ran: boolean; checked: number; sent: { contactId: number; kind: ReminderKind }[] };

type Device = { contactId: number; member: boolean | null };
type PushLike = {
  broadcastEach(choose: (device: Device) => PushMessage | null): Promise<PushOutcome>;
  sendTo(contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<PushOutcome>;
};
type Deps = {
  kv: KV;
  log: FastifyBaseLogger;
  hub: Pick<HubClient, 'call'>;
  push: PushLike;
  hq: { wallet(me: Me): Promise<HqWallet>; myVisits(contactId: number, now?: number): Promise<PublicVisit[]> };
  requests: { timeline(contactId: number): Promise<MemberRequest[]> };
  /** Store events, newest first (membership/service.ts `list`). */
  purchases: () => Promise<PurchaseEvent[]>;
  /** How many Projects Bank projects this member opened; 0 when the bridge cannot say. */
  unlocked: (session: SessionRecord) => Promise<number>;
  enabled: () => boolean;
  /** M305: the day each of this member's directory introductions was accepted (M295); absent = that line is not told. */
  introductions?: (me: Me) => Promise<string[]>;
  /** M365-4: the HQ booking reminders that still stand for this member (hq/reminders.ts), shown first; absent = none. */
  hqNotices?: (contactId: number, lang: AppLang, now: number) => Promise<RenewalNotice[]>;
};

/** Store events that leave an automatic renewal running; a later cancellation or expiry ends it. */
const AUTO_RENEWING = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'PRODUCT_CHANGE']);

/** Nothing is sent between 22:00 and 08:00 Riyadh. */
export function nightHour(now: number): boolean {
  const hour = riyadhHour(now);
  return hour >= 22 || hour < 8;
}

/** Whole Riyadh days from today until the end date (0 = it ends today, negative = it has ended). */
export function daysUntilEnd(endDate: string, now: number): number {
  return Math.round((riyadhDayStart(endDate) - riyadhDayStart(riyadhDay(now))) / DAY_MS);
}

/** The member's store subscription renews by itself: the store tells him, the club does not ask him to renew. */
export function autoRenews(contactId: number, newestFirst: PurchaseEvent[]): boolean {
  const last = newestFirst.find((event) => event.contactId === contactId && event.activation !== 'skipped');
  return Boolean(last && AUTO_RENEWING.has(last.type));
}

function hoursAr(hours: number): string {
  if (hours === 1) return 'ساعة واحدة';
  if (hours === 2) return 'ساعتان';
  return hours <= 10 ? `${hours} ساعات` : `${hours} ساعة`;
}

function leftTitleAr(left: number): string {
  if (left <= 1) return 'تنتهي عضويتك غدًا';
  if (left === 2) return 'باقٍ يومان على نهاية عضويتك';
  return `باقٍ ${left} أيام على نهاية عضويتك`;
}

type Facts = { end: string; left: number; hours: number; years?: number };

/** The words of one reminder: formal Arabic or English, no price, no link, and a screen inside the app. */
export function renewalMessage(kind: ReminderKind, lang: AppLang, facts: Facts): PushMessage {
  return { ...wordsOf(kind, lang, facts), kind: RENEWAL_PUSH_KIND };
}

function wordsOf(kind: ReminderKind, lang: AppLang, facts: Facts): PushMessage {
  const en = lang === 'en';
  const day = en ? englishDay(facts.end) : arabicDay(facts.end);
  const data = (screen: string): Record<string, string> => ({ type: RENEWAL_PUSH_TYPE, kind, screen });
  // M305: the anniversary greeting opens the year page.
  if (kind === 'anniversary') return { ...anniversaryWords(lang, facts.years ?? 1), data: data(YEAR_SCREEN) };
  if (kind === 'hours') {
    return en
      ? {
          title: 'Your venue hours are still unused',
          body: `You still have ${facts.hours} ${facts.hours === 1 ? 'hour' : 'hours'} in your annual balance at the club venue. The balance ends with your membership year on ${day}. Book a private office or the meeting room in the app.`,
          data: data('/hq/book?kind=meeting'),
        }
      : {
          title: 'ساعاتك في مقر النادي لم تُستخدم',
          body: `المتبقي من رصيد ساعاتك السنوي في مقر النادي: ${hoursAr(facts.hours)}. ينتهي هذا الرصيد مع نهاية سنة عضويتك في ${day}. احجز مكتبًا خاصًا أو قاعة الاجتماعات من التطبيق.`,
          data: data('/hq/book?kind=meeting'),
        };
  }
  if (kind === 'renew14') {
    return en
      ? {
          title: 'Your membership ends soon',
          body: `Your Investors Club membership ends on ${day}. See what your membership brought you — meetups, relationships and services. Renewal is on the Membership page in the app.`,
          data: data('/recap'),
        }
      : {
          title: 'عضويتك تنتهي قريبًا',
          body: `تنتهي عضويتك في نادي المستثمرين في ${day}. اطّلع على حصاد عضويتك: اللقاءات والعلاقات والخدمات التي استفدت منها. التجديد من صفحة العضوية داخل التطبيق.`,
          data: data('/recap'),
        };
  }
  if (kind === 'renew3') {
    return en
      ? {
          title: facts.left <= 1 ? 'Your membership ends tomorrow' : `${facts.left} days until your membership ends`,
          body: 'To stay close to the club meetups, workshops and relationships, renew your membership on the Membership page in the app.',
          data: data('/membership'),
        }
      : {
          title: leftTitleAr(facts.left),
          body: 'لتبقى قريبًا من لقاءات النادي وورشه وعلاقاته، جدّد عضويتك من صفحة العضوية داخل التطبيق.',
          data: data('/membership'),
        };
  }
  return en
    ? {
        title: 'Your membership has ended',
        body: `Your Investors Club membership ended on ${day}. We would be glad to have you with us again: renew it on the Membership page in the app to return to the club meetups, workshops and services.`,
        data: data('/membership'),
      }
    : {
        title: 'انتهت عضويتك',
        body: `انتهت عضويتك في نادي المستثمرين في ${day}. يسعدنا استمرارك معنا: جدّدها من صفحة العضوية داخل التطبيق لتعود إلى لقاءات النادي وورشه وخدماته.`,
        data: data('/membership'),
      };
}

const emptyRow = (): MemberRow => ({ end: null, checkedDay: '', sent: {}, notices: [] });

export class RenewalService {
  private inflight: Promise<SweepResult> | null = null;

  constructor(private readonly deps: Deps) {}

  private async load(): Promise<State> {
    const stored = await this.deps.kv.get<Partial<State>>(RENEWAL_KEY);
    return { lastDay: stored?.lastDay ?? null, members: stored?.members ?? {} };
  }

  private save(state: State): Promise<void> {
    return this.deps.kv.set(RENEWAL_KEY, state);
  }

  /** The scheduled tick (every 10 minutes): the day's one sweep, by day only. */
  run(now = Date.now()): Promise<SweepResult> {
    if (this.inflight) return this.inflight;
    const sweep = this.sweep(now)
      .catch((error: unknown): SweepResult => {
        this.deps.log.error({ err: error }, 'renewal reminders failed');
        return { ran: false, checked: 0, sent: [] };
      })
      .finally(() => {
        this.inflight = null;
      });
    this.inflight = sweep;
    return sweep;
  }

  private async sweep(now: number): Promise<SweepResult> {
    const idle: SweepResult = { ran: false, checked: 0, sent: [] };
    if (!this.deps.enabled() || nightHour(now) || riyadhHour(now) < SEND_HOUR) return idle;
    const state = await this.load();
    const today = riyadhDay(now);
    if (state.lastDay === today) return idle;
    // The day is spent before anything is asked or sent: a crash or a restart never repeats it.
    state.lastDay = today;
    await this.save(state);

    // Who has a device here, and what his app last said about the membership. Nothing is sent by this call.
    const devices = new Map<number, boolean | null>();
    await this.deps.push.broadcastEach((device) => {
      const known = devices.get(device.contactId);
      devices.set(device.contactId, known === true || device.member === true ? true : known === null || device.member === null ? null : false);
      return null;
    });

    let purchases: PurchaseEvent[] | null = null;
    const result: SweepResult = { ran: true, checked: 0, sent: [] };
    for (const [contactId, member] of devices) {
      const row = state.members[String(contactId)];
      // An account that was not a member at its last launch and was never followed here is not asked about.
      if (!row && member === false) continue;
      if (row && !this.dueForCheck(row, today, now)) continue;
      let contact: HubContact | null;
      try {
        const found = await this.deps.hub.call('member_status', { contact_id: contactId });
        contact = found.contact?.id === contactId ? found.contact : null;
      } catch (error) {
        // The hub did not answer: nobody is reminded on a guess; the next day asks again.
        this.deps.log.warn({ err: error, contactId }, 'renewal: the hub did not answer about this member');
        continue;
      }
      result.checked += 1;
      if (!contact) {
        delete state.members[String(contactId)];
        continue;
      }
      const me = toMe(contact);
      const current: MemberRow = row ?? emptyRow();
      current.end = me.membership.endDate;
      current.since = membershipStart(contact);
      current.checkedDay = today;
      state.members[String(contactId)] = current;
      const due = await this.dueKinds(me, current, now, async () => {
        purchases = purchases ?? (await this.deps.purchases().catch(() => []));
        return autoRenews(contactId, purchases);
      });
      const end = me.membership.endDate;
      // M305: the anniversary is spent on its day whoever takes the day — the greeting itself, or a more urgent reminder.
      const greeting = this.greetingDue(me, current, today);
      if (greeting) current.sent.anniversary = greeting.date;
      const reminder = end ? PRIORITY.find((entry) => due.kinds.includes(entry)) : undefined;
      const kind: ReminderKind | undefined = reminder ?? (greeting ? 'anniversary' : undefined);
      if (!kind) continue;
      // The whole backlog is spent with this one notice.
      if (end) for (const entry of due.kinds) current.sent[entry] = end;
      const period = reminder && end ? end : (greeting?.date ?? '');
      const facts: Facts = { end: period, left: end ? daysUntilEnd(end, now) : 0, hours: due.hours, years: greeting?.years };
      current.notices = [
        { kind, end: period, at: new Date(now).toISOString(), ...(kind === 'hours' ? { hours: due.hours } : {}), ...(kind === 'anniversary' ? { years: greeting?.years ?? 1 } : {}) },
        ...current.notices,
      ].slice(0, 6);
      await this.save(state);
      try {
        await this.deps.push.sendTo(contactId, (lang) => renewalMessage(kind, lang, facts));
      } catch (error) {
        this.deps.log.error({ err: error, contactId, kind }, 'renewal reminder push failed');
      }
      result.sent.push({ contactId, kind });
    }
    await this.save(state);
    this.deps.log.info({ checked: result.checked, sent: result.sent.length }, 'renewal reminders');
    return result;
  }

  /** The hub is asked again when the end is near (or just passed), or the cached answer is a week old. */
  private dueForCheck(row: MemberRow, today: string, now: number): boolean {
    if (!row.checkedDay) return true;
    const age = Math.round((riyadhDayStart(today) - riyadhDayStart(row.checkedDay)) / DAY_MS);
    if (age >= RECHECK_DAYS) return true;
    // M305: on the anniversary the hub is asked that day, so nobody is greeted on a week-old answer.
    if (row.since) {
      const near = anniversaryNear(row.since, today, ANNIVERSARY_LATE_DAYS);
      if (near && row.sent.anniversary !== near.date) return true;
    }
    if (!row.end) return false;
    const left = daysUntilEnd(row.end, now);
    return left <= HOURS_DAYS + 1 && left > -ENDED_GRACE_DAYS - 1;
  }

  /**
   * M305: the anniversary greeting is due — the membership is running (an expired, revoked or never-activated one
   * gets none), the day it began is known, and its anniversary is today or passed no more than
   * ANNIVERSARY_LATE_DAYS ago (a server that was down longer skips it for this year).
   */
  private greetingDue(me: Me, row: MemberRow, today: string): Anniversary | null {
    if (me.membership.status !== 'active' || !row.since) return null;
    const near = anniversaryNear(row.since, today, ANNIVERSARY_LATE_DAYS);
    return near && row.sent.anniversary !== near.date ? near : null;
  }

  /** The reminders this member has not had for this period and whose day has come. */
  private async dueKinds(me: Me, row: MemberRow, now: number, renewsAlone: () => Promise<boolean>): Promise<{ kinds: ReminderKind[]; hours: number }> {
    const membership = me.membership;
    const none = { kinds: [] as ReminderKind[], hours: 0 };
    const end = membership.endDate;
    // An honorary membership has no end date; an account with no dated membership has nothing to renew.
    if (!end || membership.kind === 'honorary') return none;
    const left = daysUntilEnd(end, now);
    const fresh = (kind: ReminderKind): boolean => row.sent[kind] !== end;
    if (membership.status === 'expired') {
      return left <= 0 && left > -ENDED_GRACE_DAYS && fresh('ended') ? { kinds: ['ended'], hours: 0 } : none;
    }
    if (membership.status !== 'active' || left <= 0) return none;
    const kinds: ReminderKind[] = [];
    let hours = 0;
    if (left <= HOURS_DAYS && fresh('hours')) {
      try {
        hours = (await this.deps.hq.wallet(me)).remaining;
      } catch {
        hours = 0;
      }
      if (hours > 0) kinds.push('hours');
    }
    const renew: ReminderKind[] = [];
    if (left <= RENEW_FIRST_DAYS && fresh('renew14')) renew.push('renew14');
    if (left <= RENEW_LAST_DAYS && fresh('renew3')) renew.push('renew3');
    // A store subscription that renews by itself is not asked to renew.
    if (renew.length && !(await renewsAlone())) kinds.push(...renew);
    return { kinds, hours };
  }

  /** M365-4: a failing reminder store never takes the membership page down with it. */
  private async hqNotices(contactId: number, lang: AppLang, now: number): Promise<RenewalNotice[]> {
    return this.deps.hqNotices ? this.deps.hqNotices(contactId, lang, now).catch(() => []) : [];
  }

  /** The membership page and the inbox: is the recap offered now, and the notices that still stand. */
  async overview(me: Me, lang: AppLang, now = Date.now(), startOf?: () => Promise<string | null>): Promise<RenewalOverview> {
    const membership = me.membership;
    const end = membership.endDate;
    const dated = Boolean(end) && membership.kind !== 'honorary';
    const left = dated && end ? daysUntilEnd(end, now) : null;
    const active = membership.status === 'active';
    const row = (await this.load()).members[String(me.id)];
    const today = riyadhDay(now);
    const notices: RenewalNotice[] = [];
    for (const notice of row?.notices ?? []) {
      // M305: the greeting stands for a week after the anniversary, while the membership is running.
      if (notice.kind === 'anniversary') {
        const age = dayGap(notice.end, today);
        if (!active || age < 0 || age > ANNIVERSARY_TRACE_DAYS) continue;
        const words = renewalMessage('anniversary', lang, { end: notice.end, left: 0, hours: 0, years: notice.years ?? 1 });
        notices.push({ id: `anniversary:${notice.end}`, kind: 'anniversary', title: words.title, body: words.body, screen: YEAR_SCREEN, at: notice.at });
        continue;
      }
      if (!end || notice.end !== end || left === null) continue;
      const stands = notice.kind === 'ended' ? membership.status === 'expired' && left > -2 * ENDED_GRACE_DAYS : active && left > 0;
      if (!stands) continue;
      const message = renewalMessage(notice.kind, lang, { end, left, hours: notice.hours ?? 0 });
      notices.push({ id: `${notice.kind}:${notice.end}`, kind: notice.kind, title: message.title, body: message.body, screen: message.data?.screen ?? '/membership', at: notice.at });
    }
    // M305: the year page is offered to a running membership that is a few months old. The first day is the one the
    // sweep derived from the hub; an account the sweep has not met yet (no device) is asked about once, here.
    let since = active ? (row?.since ?? null) : null;
    if (active && row?.since === undefined && startOf) since = await startOf().catch(() => null);
    const year = Boolean(since) && dayGap(since as string, today) >= YEAR_MIN_DAYS;
    return { recap: active && left !== null && left > 0 && left <= RECAP_WINDOW_DAYS, year, daysLeft: active ? left : null, endDate: dated ? end : null, notices: [...(await this.hqNotices(me.id, lang, now)), ...notices.slice(0, 2)] };
  }

  /** What the timeline and the Projects Bank hold for this member since `since` (null = everything): the recap's and the year's one counting. */
  private async activity(session: SessionRecord, me: Me, since: number | null): Promise<Record<'meetups' | 'hqVisits' | 'partnerships' | 'services' | 'projects', number>> {
    const [timeline, projects] = await Promise.all([this.deps.requests.timeline(me.id).catch(() => [] as MemberRequest[]), this.deps.unlocked(session).catch(() => 0)]);
    const mine = timeline.filter((entry) => entry.contactId === me.id && (since === null || Date.parse(entry.createdAt) >= since));
    const live = (entry: MemberRequest): boolean => entry.status !== 'rejected' && entry.status !== 'cancelled';
    return {
      // A confirmed seat at an event, a workshop registration that was not turned down.
      meetups: mine.filter((entry) => (entry.kind === 'agenda' && entry.status === 'done') || (entry.kind === 'workshop' && live(entry))).length,
      hqVisits: mine.filter((entry) => entry.kind === 'hq' && entry.status === 'done').length,
      partnerships: mine.filter((entry) => entry.kind === 'golden' && live(entry)).length,
      services: mine.filter((entry) => entry.kind === 'service' && live(entry)).length,
      projects,
    };
  }

  /**
   * M305 (e) «عامك مع النادي»: the recap's numbers for the membership year (`yearWindow`), plus the introductions
   * the directory holds, each only when above zero. A running membership of any kind whose first day is known and
   * that is YEAR_MIN_DAYS old; an expired or unactivated one has no year page. Two numbers follow the window by
   * their own dates: the HQ hours are summed from his confirmed bookings (the wallet resets with every period), and
   * the opened projects — a count the bridge gives without dates — are told only while the window still starts at
   * the membership's first day.
   */
  async year(session: SessionRecord, contact: HubContact, lang: AppLang, now = Date.now()): Promise<YearPage> {
    const me = toMe(contact);
    const membership = me.membership;
    const closed: YearPage = { available: false, greeting: null, since: null, from: null, years: 0, lines: [], share: null, renew: false };
    const start = membershipStart(contact);
    const today = riyadhDay(now);
    if (membership.status !== 'active' || !start || dayGap(start, today) < YEAR_MIN_DAYS) return closed;
    const window = yearWindow(start, today);
    const from = riyadhDayStart(window.from);
    const inside = (at: string | null | undefined): boolean => {
      const time = Date.parse(String(at ?? ''));
      return Number.isFinite(time) && time >= from && time <= now;
    };
    const [base, visits, introduced] = await Promise.all([
      this.activity(session, me, from),
      this.deps.hq.myVisits(me.id, now).catch(() => [] as PublicVisit[]),
      this.deps.introductions ? this.deps.introductions(me).catch(() => [] as string[]) : Promise.resolve([] as string[]),
    ]);
    const counts: Record<YearLineKey, number> = {
      introductions: introduced.filter((at) => inside(at)).length,
      meetups: base.meetups,
      hqVisits: base.hqVisits,
      hqHours: visits.filter((visit) => visit.status === 'confirmed' && visit.space && inside(visit.createdAt)).reduce((sum, visit) => sum + Math.max(1, visit.hours ?? 1), 0),
      partnerships: base.partnerships,
      projects: window.whole ? base.projects : 0,
      services: base.services,
    };
    const lines = YEAR_ORDER.filter((key) => Number.isFinite(counts[key]) && counts[key] > 0).map((key) => ({ key, count: Math.floor(counts[key]), text: yearLineText(key, lang) }));
    const near = anniversaryNear(start, today, ANNIVERSARY_TRACE_DAYS);
    const end = membership.endDate;
    const left = end ? daysUntilEnd(end, now) : null;
    return {
      available: true,
      greeting: near ? anniversaryWords(lang, near.years, true) : null,
      since: start,
      from: window.from,
      years: window.years,
      lines,
      share: lines.length ? { text: yearShareText(lang, { name: me.name, since: start, lines }) } : null,
      renew: membership.kind === 'annual' && left !== null && left >= 0 && left <= RECAP_WINDOW_DAYS,
    };
  }

  /**
   * (b) «حصاد عضويتك»: only what the server truly holds for THIS member since the membership began. A zero is left
   * out, never shown and never invented. An expired, unactivated or honorary membership has no recap.
   */
  async recap(session: SessionRecord, contact: HubContact, now = Date.now()): Promise<Recap> {
    const me = toMe(contact);
    const membership: Membership = me.membership;
    const end = membership.endDate;
    const closed: Recap = { available: false, endDate: null, daysLeft: null, lines: [], action: { screen: '/membership' } };
    if (membership.status !== 'active' || membership.kind === 'honorary' || !end) return closed;
    const left = daysUntilEnd(end, now);
    // When the membership began: the Success Partners year from its own day, a paid one from its end minus its days
    // (`membershipStart`, the one derivation the greeting and the year page use too).
    const start = membershipStart(contact);
    const since = start ? riyadhDayStart(start) : null;
    const [base, wallet] = await Promise.all([this.activity(session, me, since), this.deps.hq.wallet(me).catch(() => null)]);
    const counts: Record<RecapLineKey, number> = {
      ...base,
      hqHours: wallet?.used ?? 0,
      days: since === null ? 0 : Math.max(0, Math.floor((now - since) / DAY_MS)),
    };
    const order: RecapLineKey[] = ['meetups', 'hqVisits', 'hqHours', 'partnerships', 'projects', 'services', 'days'];
    const lines = order.filter((key) => Number.isFinite(counts[key]) && counts[key] > 0).map((key) => ({ key, count: Math.floor(counts[key]) }));
    return { available: true, endDate: end, daysLeft: left > 0 ? left : null, lines, action: { screen: '/membership' } };
  }
}
