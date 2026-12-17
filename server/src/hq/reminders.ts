import type { FastifyBaseLogger } from 'fastify';

import type { AppLang } from '../lang.js';
import { arabicDay, englishDay } from '../mail/notify.js';
import type { PushKind } from '../push/kinds.js';
import type { PushMessage, PushOutcome } from '../push/service.js';
import { riyadhDay, riyadhHour } from '../riyadh.js';
import type { KV } from '../store.js';
import type { HqSpace } from './service.js';

/**
 * M365-4 «تذكير قبل موعد المقر»: one app notification before a CONFIRMED HQ booking — by default a day before and
 * two hours before (`HQ_REMINDER_HOURS`, the owner's to change) — and its trace in the inbox («رسائل الإدارة», beside
 * the M299 notices) until the booking's time ends. Push + inbox only: no WhatsApp template fits a reminder
 * (`club_visit_update` carries a status word only), no mail.
 *
 * The sender's rules (the M252 lesson — a job once sent four notices at once):
 *  - only CONFIRMED bookings whose time has not come; a cancelled or rejected booking leaves the list, and its
 *    record with it, so nothing is ever said about it again;
 *  - each reminder once per booking and time (the sent-marker is the booking id + its date/time + the lead hours),
 *    written BEFORE the push leaves: a crash means no reminder, never two;
 *  - a booking moved to another date or time starts afresh, for the new time only;
 *  - a reminder whose moment had passed before the club knew the booking at that time (a booking confirmed or
 *    moved inside the lead window, or anything already standing when the job first runs) is spent, never sent;
 *  - when several are due at once (a server that was down) only the nearest goes, the rest are spent;
 *  - one notification per member per tick; never between 22:00 and 07:00 Riyadh.
 */
export const HQ_REMINDERS_KEY = 'hq:reminders';
/** The default lead times in hours: «24,2» → a day before and two hours before. */
export const DEFAULT_LEAD_HOURS = [24, 2] as const;
/** How often app.ts ticks the job. */
export const HQ_REMINDER_TICK_MS = 5 * 60_000;
/** The push's kind (push/kinds.ts): his own booking — never silenced. */
export const HQ_REMINDER_KIND: PushKind = 'booking';
const HOUR_MS = 3_600_000;

/** One confirmed booking as HqService.confirmedAhead gives it. */
export type RemindableVisit = { id: string; contactId: number; date: string; time: string; endTime: string; space: HqSpace | null; start: number; end: number; createdAt: string; decidedAt: string | null };

type LeadMark = { at: string; /** false = spent without a send (backlog, late booking, a nearer one went). */ sent: boolean };
type Track = { contactId: number; /** `YYYY-MM-DDTHH:MM` the marks belong to. */ slot: string; /** When the club knew the booking at this time. */ since: string; leads: Record<string, LeadMark> };
type State = { startedAt: string | null; visits: Record<string, Track> };

export type HqReminderNotice = { id: string; kind: 'hq_visit'; title: string; body: string; screen: string; at: string };
export type HqReminderRun = { ran: boolean; sent: { visitId: string; contactId: number; lead: number }[]; spent: { visitId: string; lead: number }[] };

type Deps = {
  kv: KV;
  log: FastifyBaseLogger;
  /** The confirmed bookings whose time has not ended (HqService.confirmedAhead). */
  visits: (now: number) => Promise<RemindableVisit[]>;
  push: { notify(kind: PushKind, contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<PushOutcome> };
  enabled: () => boolean;
  /** The lead times in hours; default DEFAULT_LEAD_HOURS. */
  leadHours?: readonly number[];
};

/** `HQ_REMINDER_HOURS` («24,2») → distinct whole hours from 1 to 168, nearest last; an empty or broken value = the default. */
export function parseLeadHours(value: string | undefined): number[] {
  const hours = (value ?? '')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((hour) => Number.isInteger(hour) && hour >= 1 && hour <= 168);
  const distinct = [...new Set(hours)].sort((a, b) => b - a);
  return distinct.length ? distinct : [...DEFAULT_LEAD_HOURS];
}

/** Never between 22:00 and 07:00 Riyadh (the earliest HQ slot, 09:00, is reminded at 07:00). */
export function quietHour(now: number): boolean {
  const hour = riyadhHour(now);
  return hour >= 22 || hour < 7;
}

const slotOf = (visit: Pick<RemindableVisit, 'date' | 'time'>): string => `${visit.date}T${visit.time}`;

/** The reminder's words in one language: the day said plainly (today / tomorrow / the date), never «in N hours». */
export function reminderMessage(visit: RemindableVisit, lang: AppLang, now: number): PushMessage {
  const today = riyadhDay(now);
  const tomorrow = riyadhDay(now + 24 * HOUR_MS);
  const data = { type: 'hq_visit', id: visit.id, status: 'confirmed', reminder: '1', screen: `/hq/pass/${visit.id}` };
  if (lang === 'en') {
    const day = visit.date === today ? 'today' : visit.date === tomorrow ? 'tomorrow' : `on ${englishDay(visit.date)}`;
    const what = visit.space === 'meeting' ? 'Your meeting room booking' : visit.space === 'office' ? 'Your private office booking' : 'Your venue visit';
    return {
      title: visit.space ? 'Reminder of your venue booking' : 'Reminder of your venue visit',
      body: `${what} is ${day} from ${visit.time} to ${visit.endTime}. Your entry barcode is ready in the app. If you can no longer attend, you may cancel the booking from the app.`,
      data,
    };
  }
  const day = visit.date === today ? 'اليوم' : visit.date === tomorrow ? 'غدًا' : `يوم ${arabicDay(visit.date)}`;
  const what = visit.space === 'meeting' ? 'حجزك لقاعة الاجتماعات' : visit.space === 'office' ? 'حجزك للمكتب الخاص' : 'موعد زيارتك للمقر';
  return {
    title: visit.space ? 'تذكير بموعد حجزك في المقر' : 'تذكير بموعد زيارتك للمقر',
    body: `${what} ${day} من ${visit.time} إلى ${visit.endTime}. باركود الدخول جاهز في التطبيق، وإن تعذّر حضورك فبإمكانك إلغاء الحجز من التطبيق.`,
    data,
  };
}

export class HqReminders {
  private running = false;
  private readonly leads: number[];

  constructor(private readonly deps: Deps) {
    this.leads = parseLeadHours((deps.leadHours ?? DEFAULT_LEAD_HOURS).join(','));
  }

  private async load(): Promise<State> {
    const stored = await this.deps.kv.get<State>(HQ_REMINDERS_KEY);
    return { startedAt: stored?.startedAt ?? null, visits: stored?.visits ?? {} };
  }

  /** One tick (every HQ_REMINDER_TICK_MS from app.ts; the tests drive it with their own `now`). */
  async run(now = Date.now()): Promise<HqReminderRun> {
    const idle: HqReminderRun = { ran: false, sent: [], spent: [] };
    if (!this.deps.enabled() || this.running) return idle;
    this.running = true;
    try {
      return await this.tick(now);
    } catch (error) {
      this.deps.log.error({ err: error }, 'hq reminders run failed');
      return idle;
    } finally {
      this.running = false;
    }
  }

  private async tick(now: number): Promise<HqReminderRun> {
    const state = await this.load();
    const visits = await this.deps.visits(now);
    const first = state.startedAt === null;
    if (first) state.startedAt = new Date(now).toISOString();
    const startedAt = Date.parse(state.startedAt as string);
    const at = new Date(now).toISOString();
    const quiet = quietHour(now);
    const result: HqReminderRun = { ran: true, sent: [], spent: [] };
    const out: { visit: RemindableVisit; lead: number }[] = [];
    const reached = new Set<number>();
    const kept: Record<string, Track> = {};

    // Nearest booking first, so the one-per-member rule keeps the most urgent reminder.
    for (const visit of [...visits].sort((a, b) => a.start - b.start)) {
      const slot = slotOf(visit);
      let track = state.visits[visit.id];
      if (!track || track.slot !== slot) {
        // A new booking is known from its confirmation (never before the job began); a moved one from this tick;
        // whatever already stood at the first run from that run (no backlog).
        const confirmed = Date.parse(visit.decidedAt ?? visit.createdAt);
        const since = track || first || !Number.isFinite(confirmed) ? now : Math.max(confirmed, startedAt);
        track = { contactId: visit.contactId, slot, since: new Date(since).toISOString(), leads: {} };
      }
      kept[visit.id] = track;
      if (visit.start <= now || quiet || reached.has(visit.contactId)) continue;
      const ripe = this.leads.filter((lead) => now >= visit.start - lead * HOUR_MS && !track.leads[String(lead)]).sort((a, b) => a - b);
      const [nearest, ...older] = ripe;
      if (nearest === undefined) continue;
      for (const lead of older) {
        track.leads[String(lead)] = { at, sent: false };
        result.spent.push({ visitId: visit.id, lead });
      }
      const timely = Date.parse(track.since) <= visit.start - nearest * HOUR_MS;
      track.leads[String(nearest)] = { at, sent: timely };
      if (!timely) {
        result.spent.push({ visitId: visit.id, lead: nearest });
        continue;
      }
      reached.add(visit.contactId);
      out.push({ visit, lead: nearest });
    }

    // A booking that left the list (cancelled, rejected, over) leaves the record with it. Written before any send.
    await this.deps.kv.set(HQ_REMINDERS_KEY, { startedAt: state.startedAt, visits: kept } satisfies State);
    for (const { visit, lead } of out) {
      result.sent.push({ visitId: visit.id, contactId: visit.contactId, lead });
      this.deps.log.info({ visit: visit.id, contactId: visit.contactId, lead }, 'hq reminder');
      await this.deps.push
        .notify(HQ_REMINDER_KIND, visit.contactId, (lang) => reminderMessage(visit, lang, now))
        .catch((error: unknown) => this.deps.log.error({ err: error, visit: visit.id }, 'hq reminder push failed'));
    }
    return result;
  }

  /**
   * The inbox trace: the reminder that was really sent for each of the member's confirmed bookings, in his language,
   * for as long as the booking stands at that time and has not ended. At most one card per booking.
   */
  async notices(contactId: number, lang: AppLang, now = Date.now()): Promise<HqReminderNotice[]> {
    const state = await this.load();
    const mine = (await this.deps.visits(now)).filter((visit) => visit.contactId === contactId && visit.end > now);
    const notices: HqReminderNotice[] = [];
    for (const visit of mine.sort((a, b) => a.start - b.start)) {
      const track = state.visits[visit.id];
      if (!track || track.slot !== slotOf(visit)) continue;
      const sent = Object.entries(track.leads)
        .filter(([, mark]) => mark.sent)
        .sort(([a], [b]) => Number(a) - Number(b))[0];
      if (!sent) continue;
      const message = reminderMessage(visit, lang, now);
      notices.push({ id: `hq_visit:${visit.id}:${sent[0]}`, kind: 'hq_visit', title: message.title, body: message.body, screen: message.data?.screen ?? '/hq', at: sent[1].at });
    }
    return notices;
  }
}
