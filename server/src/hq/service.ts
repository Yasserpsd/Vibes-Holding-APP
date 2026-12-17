import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyBaseLogger } from 'fastify';
import QRCode from 'qrcode';

import { RequestError } from '../auth/guard.js';
import type { Me } from '../auth/service.js';
import { getHqContent, type HqContent } from '../content/hq.js';
import { hqPhotos } from '../content/images.js';
import type { AppLang } from '../lang.js';
import { arabicDay, englishDay, type Notifier, type VisitLike } from '../mail/notify.js';
import type { PushService } from '../push/service.js';
import { fromVisit } from '../requests/model.js';
import type { MemberNotices } from '../requests/notices.js';
import type { KV } from '../store.js';
import { holdLive, holdOver, offersOpen, riyadhClock, viewOf, WAITLIST_HOLD_MS, type WaitlistSweep, type WaitlistView, type WaitOffer } from '../waitlist.js';

/**
 * HQ visits: a paid member books a date, time and purpose; the club confirms; the app shows a QR
 * pass valid for that slot only. Visits live in one kv document (single-instance server, writes
 * serialized in-process); the M7 dashboard moves them to a table if volume needs it.
 */
export const HQ_VISITS_KEY = 'hq:visits';
/** M294: the waiting lines of the full times, one document beside the visits. */
export const HQ_WAITLIST_KEY = 'hq:waitlist';

const RIYADH_OFFSET_MS = 3 * 3_600_000;
const PASS_GRACE_MINUTES = 15;
const KEEP_DAYS = 90;
const QR_PREFIX = 'VCHQ';

export type VisitStatus = 'pending' | 'confirmed' | 'rejected' | 'cancelled';

/** M109a: the two hours-wallet space types (one of each; a booking locks its span). */
export type HqSpace = 'office' | 'meeting';

export const HQ_SPACE_LABELS: Record<HqSpace, string> = { office: 'مكتب خاص', meeting: 'حجز قاعة الاجتماعات' };

export type Visit = {
  id: string;
  contactId: number;
  name: string;
  phone: string;
  email: string;
  date: string;
  time: string;
  purpose: string;
  note: string;
  status: VisitStatus;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: number | null;
  adminNote: string | null;
  passCode: string | null;
  /** M109a: set on hours-wallet bookings; a plain visit carries null/1. */
  space: HqSpace | null;
  hours: number;
  /** The member's membership-year key at booking time, so the approval charges the right year. */
  walletYear: string | null;
  /** M138: the app language at booking — the member's mails follow it. */
  lang?: AppLang;
  /** M294: who cancelled it — the member himself, or the team from the dashboard (absent on older rows = the member). */
  cancelledBy?: 'member' | 'team';
};

/**
 * M294: one place in the waiting line of a full time: a plain visit waits for a head under `slotCapacity`, an
 * hours-wallet space for its whole span. The stored order is the order of arrival.
 */
export type HqWaitEntry = WaitOffer & { id: string; contactId: number; name: string; phone: string; date: string; time: string; space: HqSpace | null; hours: number; lang?: AppLang; createdAt: string };

/** M294: his own place as the app shows it, with the time it is for. */
export type PublicHqWaiting = WaitlistView & { date: string; time: string; endTime: string; space: HqSpace | null; hours: number; createdAt: string };

/** M294: the lines as the dashboard lists them. */
export type AdminHqWaiting = PublicHqWaiting & { contactId: number; name: string; phone: string };

type WaitDoc = { entries: HqWaitEntry[] };
type SlotAsk = { date: string; time: string; space: HqSpace | null; hours: number };

export type PublicVisit = {
  id: string;
  date: string;
  time: string;
  endTime: string;
  purpose: string;
  note: string;
  status: VisitStatus;
  createdAt: string;
  decidedAt: string | null;
  adminNote: string | null;
  hasPass: boolean;
  slotStart: string;
  slotEnd: string;
  cancellable: boolean;
  /** M109a: the hours-wallet booking parts; a plain visit sends null/1. */
  space: HqSpace | null;
  hours: number;
};

export type AdminVisit = PublicVisit & { contactId: number; name: string; phone: string; email: string; /** M294: a cancelled booking — who cancelled it. */ cancelledBy?: 'member' | 'team' };

export type PassState = 'upcoming' | 'active' | 'expired';

export type Pass = { visit: PublicVisit; name: string; code: string; qr: string; validFrom: string; validTo: string; state: PassState };

export type HqAccess = 'guest' | 'locked' | 'expired' | 'member';

export type HqOverview = {
  content: Omit<HqContent, 'version' | 'slotCapacity'>;
  access: HqAccess;
  lockedText: string | null;
  days: { date: string; weekday: number }[];
  times: string[];
  /** M81: the owner's HQ photos (uploaded from the dashboard image slots), in slot order. */
  photos: string[];
};

export type BookInput = { date: string; time: string; purpose: string; note: string; space?: HqSpace | null; hours?: number };

/** M109a: the member's annual hours wallet as the app shows it (live counter). */
export type HqWallet = { total: number; used: number; pending: number; remaining: number };

type Deps = { kv: KV; log: FastifyBaseLogger; notifier: Notifier; push: PushService; notices?: MemberNotices };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

function timeOf(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Today's date and clock in Riyadh (UTC+3), whatever the server's zone. */
export function riyadhNow(now = Date.now()): { date: string; minutes: number } {
  const shifted = new Date(now + RIYADH_OFFSET_MS);
  return { date: shifted.toISOString().slice(0, 10), minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

/** The slot as absolute instants (Riyadh local time). */
export function slotWindow(date: string, time: string, slotMinutes: number): { start: Date; end: Date } {
  const start = new Date(`${date}T${time}:00+03:00`);
  return { start, end: new Date(start.getTime() + slotMinutes * 60_000) };
}

export function bookableDays(content: HqContent, now = Date.now()): { date: string; weekday: number }[] {
  const today = riyadhNow(now).date;
  const days: { date: string; weekday: number }[] = [];
  for (let offset = Math.max(0, content.leadDays); offset <= content.maxDaysAhead; offset += 1) {
    const date = addDays(today, offset);
    const weekday = weekdayOf(date);
    if (content.hours.days.includes(weekday)) days.push({ date, weekday });
  }
  return days;
}

export function slotTimes(content: HqContent): string[] {
  const { open, close, slotMinutes } = content.hours;
  const times: string[] = [];
  for (let minutes = minutesOf(open); minutes + slotMinutes <= minutesOf(close); minutes += slotMinutes) times.push(timeOf(minutes));
  return times;
}

export function passState(visit: Pick<Visit, 'date' | 'time'>, slotMinutes: number, now = Date.now()): { state: PassState; validFrom: Date; validTo: Date } {
  const { start, end } = slotWindow(visit.date, visit.time, slotMinutes);
  const validFrom = new Date(start.getTime() - PASS_GRACE_MINUTES * 60_000);
  const state: PassState = now < validFrom.getTime() ? 'upcoming' : now <= end.getTime() ? 'active' : 'expired';
  return { state, validFrom, validTo: end };
}

function isOpen(visit: Visit): boolean {
  return visit.status === 'pending' || visit.status === 'confirmed';
}

/** Minutes of one booking: hours-wallet bookings span several slots. */
function durationMinutes(visit: Pick<Visit, 'hours'>, slotMinutes: number): number {
  return slotMinutes * Math.max(1, visit.hours ?? 1);
}

function spansOverlap(aStart: number, aMinutes: number, bStart: number, bMinutes: number): boolean {
  return aStart < bStart + bMinutes && bStart < aStart + aMinutes;
}

const walletKey = (contactId: number): string => `hq:hours:${contactId}`;

type WalletDoc = { year: string; used: number };

/**
 * M242: the purpose a booking stores — always one of the Arabic list. A label of the English list stands for the
 * Arabic purpose at the same place, but only while the two lists are the same length (the owner edits each from
 * the dashboard); anything else is no purpose at all.
 */
export function storedPurpose(typed: string, arabic: string[], english: string[]): string | null {
  if (arabic.includes(typed)) return typed;
  const at = english.indexOf(typed);
  return at >= 0 && english.length === arabic.length ? (arabic[at] ?? null) : null;
}

export class HqService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  /** The HQ block; the booking rules are the same in both languages, so the logic reads the Arabic one. */
  content(lang: AppLang = 'ar'): Promise<HqContent> {
    return getHqContent(this.deps.kv, lang);
  }

  private async load(): Promise<Visit[]> {
    const stored = await this.deps.kv.get<{ visits: Visit[] }>(HQ_VISITS_KEY);
    // Visits stored before M109a carry no space/hours: they are plain one-slot visits.
    return (stored?.visits ?? []).map((visit) => ({ ...visit, space: visit.space ?? null, hours: visit.hours ?? 1, walletYear: visit.walletYear ?? null }));
  }

  /** Read-modify-write under an in-process lock; old visits are pruned on every write. */
  private mutate<T>(fn: (visits: Visit[]) => T | Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const visits = await this.load();
      const result = await fn(visits);
      const cutoff = addDays(riyadhNow().date, -KEEP_DAYS);
      const kept = visits.filter((visit) => visit.date >= cutoff);
      await this.deps.kv.set(HQ_VISITS_KEY, { visits: kept });
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  // ── M294: the waiting lines ────────────────────────────────────────────────

  private async loadWaiting(): Promise<HqWaitEntry[]> {
    return (await this.deps.kv.get<WaitDoc>(HQ_WAITLIST_KEY))?.entries ?? [];
  }

  /** The visits and the lines change together under the visits' own lock: a place is counted and taken in one step. The lines are written only when they changed. */
  private mutateBoth<T>(fn: (visits: Visit[], line: WaitDoc) => T): Promise<T> {
    return this.mutate(async (visits) => {
      const line: WaitDoc = { entries: await this.loadWaiting() };
      const before = JSON.stringify(line.entries);
      const result = fn(visits, line);
      if (JSON.stringify(line.entries) !== before) await this.deps.kv.set(HQ_WAITLIST_KEY, line);
      return result;
    });
  }

  private toPublic(visit: Visit, content: HqContent, now = Date.now()): PublicVisit {
    const minutes = durationMinutes(visit, content.hours.slotMinutes);
    const { start, end } = slotWindow(visit.date, visit.time, minutes);
    return {
      id: visit.id,
      date: visit.date,
      time: visit.time,
      endTime: timeOf(minutesOf(visit.time) + minutes),
      purpose: visit.purpose,
      note: visit.note,
      status: visit.status,
      createdAt: visit.createdAt,
      decidedAt: visit.decidedAt,
      adminNote: visit.adminNote,
      hasPass: visit.status === 'confirmed' && Boolean(visit.passCode),
      slotStart: start.toISOString(),
      slotEnd: end.toISOString(),
      cancellable: isOpen(visit) && start.getTime() > now,
      space: visit.space,
      hours: Math.max(1, visit.hours ?? 1),
    };
  }

  private toAdmin(visit: Visit, content: HqContent, now = Date.now()): AdminVisit {
    return { ...this.toPublic(visit, content, now), contactId: visit.contactId, name: visit.name, phone: visit.phone, email: visit.email, ...(visit.status === 'cancelled' ? { cancelledBy: visit.cancelledBy ?? 'member' } : {}) };
  }

  /** What the management's e-mail needs: who, when, and the booking time. */
  private toMail(visit: Visit, content: HqContent): VisitLike {
    return {
      id: visit.id,
      name: visit.name,
      phone: visit.phone,
      email: visit.email,
      date: visit.date,
      time: visit.time,
      endTime: timeOf(minutesOf(visit.time) + durationMinutes(visit, content.hours.slotMinutes)),
      purpose: visit.purpose,
      note: visit.note,
      createdAt: visit.createdAt,
      adminNote: visit.adminNote,
    };
  }

  static accessOf(me: Me | null): HqAccess {
    if (!me) return 'guest';
    if (me.membership.status === 'active') return 'member';
    return me.membership.status === 'expired' ? 'expired' : 'locked';
  }

  async overview(me: Me | null, now = Date.now(), lang: AppLang = 'ar'): Promise<HqOverview> {
    const content = await this.content(lang);
    const { version: _version, slotCapacity: _capacity, ...visible } = content;
    const access = HqService.accessOf(me);
    return {
      content: visible,
      access,
      lockedText: access === 'member' ? null : access === 'guest' ? content.guestText : content.memberOnlyText,
      days: bookableDays(content, now),
      times: slotTimes(content),
      photos: await hqPhotos(this.deps.kv, lang),
    };
  }

  /** True when [start, start+minutes) of one space is already held by an open booking that day. */
  private static spanTaken(visits: Visit[], date: string, space: HqSpace, startMinutes: number, minutes: number, slotMinutes: number): boolean {
    return visits.some(
      (visit) => isOpen(visit) && visit.date === date && visit.space === space && spansOverlap(startMinutes, minutes, minutesOf(visit.time), durationMinutes(visit, slotMinutes)),
    );
  }

  /** M294: the same time of the same kind (a plain visit, or one of the spaces); the duration is not part of it. */
  private static sameSlot(a: Pick<SlotAsk, 'date' | 'time' | 'space'>, b: Pick<SlotAsk, 'date' | 'time' | 'space'>): boolean {
    return a.date === b.date && a.time === b.time && (a.space ?? null) === (b.space ?? null);
  }

  /** M294: the wanted time fits the working day (a space's whole span must end before closing). */
  private static insideDay(want: SlotAsk, content: HqContent): boolean {
    return minutesOf(want.time) + content.hours.slotMinutes * (want.space ? Math.max(1, want.hours) : 1) <= minutesOf(content.hours.close);
  }

  /**
   * M294: is there room for this booking beside the open bookings and the places of `ahead` (the held places and
   * the earlier ones of the line)? A plain visit counts heads against `slotCapacity`; a space needs its whole span.
   */
  private static roomFor(want: SlotAsk, visits: Visit[], ahead: HqWaitEntry[], content: HqContent): boolean {
    const { slotMinutes } = content.hours;
    if (!HqService.insideDay(want, content)) return false;
    if (want.space) {
      const start = minutesOf(want.time);
      const minutes = slotMinutes * Math.max(1, want.hours);
      if (HqService.spanTaken(visits, want.date, want.space, start, minutes, slotMinutes)) return false;
      return !ahead.some((entry) => entry.date === want.date && entry.space === want.space && spansOverlap(start, minutes, minutesOf(entry.time), slotMinutes * Math.max(1, entry.hours)));
    }
    const taken = visits.filter((visit) => isOpen(visit) && !visit.space && visit.date === want.date && visit.time === want.time).length;
    const held = ahead.filter((entry) => !entry.space && entry.date === want.date && entry.time === want.time).length;
    return taken + held < content.slotCapacity;
  }

  /**
   * M294: whose places stand ahead of this viewer for the wanted time. Someone with a held place is behind the other
   * held places only; someone waiting is behind the held places and those who joined before him; someone outside
   * the line is behind the whole line. A hold that ran out counts for nothing.
   */
  private static aheadOf(contactId: number | null, want: SlotAsk, entries: HqWaitEntry[], now: number): HqWaitEntry[] {
    const line = entries.filter((entry) => !holdOver(entry, now));
    const mineAt = contactId === null ? -1 : line.findIndex((entry) => entry.contactId === contactId && HqService.sameSlot(entry, want));
    const mine = mineAt >= 0 ? line[mineAt] : undefined;
    const held = mine ? holdLive(mine, now) : false;
    return line.filter((entry, index) => entry.contactId !== contactId && (holdLive(entry, now) || (!held && (mineAt < 0 || index < mineAt))));
  }

  /** M294: one entry as the app (and the dashboard) shows it: its place among those waiting for the same time. */
  private static waitingView(entry: HqWaitEntry, entries: HqWaitEntry[], content: HqContent, now: number): PublicHqWaiting {
    const line = entries.filter((other) => !holdOver(other, now) && HqService.sameSlot(other, entry));
    const minutes = content.hours.slotMinutes * (entry.space ? Math.max(1, entry.hours) : 1);
    return { ...viewOf(entry, line, now), date: entry.date, time: entry.time, endTime: timeOf(minutesOf(entry.time) + minutes), space: entry.space, hours: Math.max(1, entry.hours), createdAt: entry.createdAt };
  }

  /**
   * The day's grid. Plain visits count heads against slotCapacity; an hours-wallet space
   * (`space` + wanted `hours`) marks a start time available only when its whole span is free
   * and still inside the working day — taken spans show as unselectable in the calendar.
   * M294: `available` is for THIS viewer (a place held for him is his; the places of the line ahead of him are
   * taken); a full time he may wait for is `waitable`, and `waitlist` is his own place in its line.
   */
  async slots(
    date: string,
    now = Date.now(),
    options: { space?: HqSpace | null; hours?: number; contactId?: number | null } = {},
  ): Promise<{ date: string; slots: { time: string; endTime: string; available: boolean; waitable: boolean; waitlist: WaitlistView | null }[] }> {
    const content = await this.content();
    if (!DATE.test(date) || !bookableDays(content, now).some((day) => day.date === date)) {
      throw new RequestError('bad_date', 'الموعد خارج فترة الحجز المتاحة');
    }
    const [visits, entries] = await Promise.all([this.load(), this.loadWaiting()]);
    const { slotMinutes } = content.hours;
    const space = options.space ?? null;
    const hours = space ? Math.max(1, options.hours ?? 1) : 1;
    const contactId = options.contactId ?? null;
    const slots = slotTimes(content).map((time) => {
      const want: SlotAsk = { date, time, space, hours };
      const available = HqService.roomFor(want, visits, HqService.aheadOf(contactId, want, entries, now), content);
      const mine = contactId === null ? undefined : entries.find((entry) => entry.contactId === contactId && !holdOver(entry, now) && HqService.sameSlot(entry, want));
      const view = mine ? HqService.waitingView(mine, entries, content, now) : null;
      return {
        time,
        endTime: timeOf(minutesOf(time) + slotMinutes * hours),
        available,
        waitable: !available && HqService.insideDay(want, content) && slotWindow(date, time, slotMinutes).start.getTime() > now,
        waitlist: view ? { id: view.id, place: view.place, state: view.state, holdUntil: view.holdUntil } : null,
      };
    });
    return { date, slots };
  }

  /** The member's membership-year key: the wallet resets with every new membership year. */
  private static yearKeyOf(me: Me): string {
    return me.membership.endDate ?? `cal:${new Date().getUTCFullYear()}`;
  }

  private async usedHours(contactId: number, year: string): Promise<number> {
    const doc = await this.deps.kv.get<WalletDoc>(walletKey(contactId));
    return doc && doc.year === year ? doc.used : 0;
  }

  /** Confirmed hours move the ledger; pending requests only reserve against the shown balance. */
  private async charge(visit: Visit, deltaHours: number): Promise<void> {
    if (!visit.space || !visit.walletYear) return;
    const used = await this.usedHours(visit.contactId, visit.walletYear);
    await this.deps.kv.set(walletKey(visit.contactId), { year: visit.walletYear, used: Math.max(0, used + deltaHours) } satisfies WalletDoc);
  }

  /** M109a: the live counter — total, deducted (confirmed), reserved (pending) and what remains. */
  async wallet(me: Me): Promise<HqWallet> {
    const content = await this.content();
    const total = content.walletHours ?? 24;
    const year = HqService.yearKeyOf(me);
    const used = await this.usedHours(me.id, year);
    const pending = (await this.load())
      .filter((visit) => visit.contactId === me.id && visit.status === 'pending' && visit.space)
      .reduce((sum, visit) => sum + Math.max(1, visit.hours ?? 1), 0);
    return { total, used, pending, remaining: Math.max(0, total - used - pending) };
  }

  async myVisits(contactId: number, now = Date.now()): Promise<PublicVisit[]> {
    const content = await this.content();
    const visits = (await this.load()).filter((visit) => visit.contactId === contactId);
    return visits.sort((a, b) => `${b.date}T${b.time}`.localeCompare(`${a.date}T${a.time}`)).map((visit) => this.toPublic(visit, content, now));
  }

  async book(me: Me, input: BookInput, now = Date.now(), lang: AppLang = 'ar'): Promise<PublicVisit> {
    const content = await this.content();
    if (HqService.accessOf(me) !== 'member') throw new RequestError('members_only', content.memberOnlyText, 403);
    if (!DATE.test(input.date) || !bookableDays(content, now).some((day) => day.date === input.date)) {
      throw new RequestError('bad_date', 'الموعد خارج فترة الحجز المتاحة');
    }
    if (!TIME.test(input.time) || !slotTimes(content).includes(input.time)) throw new RequestError('bad_time', 'الوقت خارج ساعات العمل');
    // M109a: an hours-wallet booking (office / meeting room) carries its space and duration;
    // the purpose is the space's own label. A plain visit keeps the picked purpose.
    const space = input.space ?? null;
    const hours = space ? Math.max(1, Math.min(Math.trunc(input.hours ?? 1), 12)) : 1;
    const { slotMinutes, close } = content.hours;
    if (space && minutesOf(input.time) + hours * slotMinutes > minutesOf(close)) {
      throw new RequestError('bad_span', 'المدة المطلوبة تتجاوز ساعات العمل، اختر وقتًا أبكر أو مدة أقصر');
    }
    // M242: the English app sends the purpose as it shows it; the booking keeps the Arabic one (the reception
    // reads Arabic). Before this an English booking of a plain visit was always refused with `bad_purpose`.
    const typed = input.purpose.trim();
    const purpose = space ? HQ_SPACE_LABELS[space] : content.purposes.includes(typed) ? typed : storedPurpose(typed, content.purposes, (await this.content('en')).purposes);
    if (!purpose) throw new RequestError('bad_purpose', 'اختر الغرض من الزيارة');
    const note = input.note.trim().slice(0, 300);
    const walletYear = space ? HqService.yearKeyOf(me) : null;
    const total = content.walletHours ?? 24;
    const used = space && walletYear ? await this.usedHours(me.id, walletYear) : 0;

    // M294: the places of the line ahead of this member count as taken; a place held for him is his to book.
    const want: SlotAsk = { date: input.date, time: input.time, space, hours };
    const visit = await this.mutateBoth((visits, line) => {
      if (visits.some((visit) => visit.contactId === me.id && isOpen(visit) && visit.date === input.date)) {
        throw new RequestError('duplicate', 'لديك حجز في هذا اليوم بالفعل');
      }
      const ahead = HqService.aheadOf(me.id, want, line.entries, now);
      if (space) {
        // The wallet check counts the ledger plus every pending reservation, inside the write lock.
        const reserved = visits
          .filter((visit) => visit.contactId === me.id && visit.status === 'pending' && visit.space)
          .reduce((sum, visit) => sum + Math.max(1, visit.hours ?? 1), 0);
        if (used + reserved + hours > total) {
          throw new RequestError('wallet_exhausted', `رصيد ساعاتك السنوي لا يكفي: المتبقي ${Math.max(0, total - used - reserved)} من ${total} ساعة`);
        }
        if (!HqService.roomFor(want, visits, ahead, content)) {
          throw new RequestError('full', 'هذا الوقت محجوز، اختر وقتًا آخر');
        }
      } else if (!HqService.roomFor(want, visits, ahead, content)) {
        throw new RequestError('full', 'هذا الوقت مكتمل، اختر وقتًا آخر');
      }
      // M294: a member with a booking that day cannot book another, so every place he waited for that day ends here.
      line.entries = line.entries.filter((entry) => !(entry.contactId === me.id && entry.date === input.date));
      const visit: Visit = {
        id: randomUUID(),
        contactId: me.id,
        name: me.name,
        phone: me.phone,
        email: me.email,
        date: input.date,
        time: input.time,
        purpose,
        note,
        status: 'pending',
        createdAt: new Date(now).toISOString(),
        decidedAt: null,
        decidedBy: null,
        adminNote: null,
        passCode: null,
        space,
        hours,
        walletYear,
        lang,
      };
      visits.push(visit);
      this.deps.log.info({ visit: visit.id, date: visit.date, time: visit.time, space, hours }, 'hq visit requested');
      return visit;
    });
    const mail = this.toMail(visit, content);
    this.deps.notifier.hqVisitRequested(mail);
    // M138: the member's own receipt.
    this.deps.notices?.received(fromVisit(visit, mail.endTime), { email: me.email, contactEmail: me.contactEmail, name: me.name, lang });
    return this.toPublic(visit, content, now);
  }

  async cancel(contactId: number, id: string, now = Date.now()): Promise<PublicVisit> {
    const content = await this.content();
    const visit = await this.mutate((visits) => {
      const visit = visits.find((entry) => entry.id === id && entry.contactId === contactId);
      if (!visit) throw new RequestError('not_found', 'الحجز غير موجود', 404);
      if (!this.toPublic(visit, content, now).cancellable) throw new RequestError('not_cancellable', 'لا يمكن إلغاء هذا الحجز');
      const wasConfirmed = visit.status === 'confirmed';
      visit.status = 'cancelled';
      visit.cancelledBy = 'member';
      return { visit, wasConfirmed };
    }).then(async ({ visit, wasConfirmed }) => {
      // M109a: cancelling a CONFIRMED hours booking before it starts gives the hours back.
      if (wasConfirmed) await this.charge(visit, -Math.max(1, visit.hours ?? 1));
      return visit;
    });
    this.deps.notifier.hqVisitCancelled(this.toMail(visit, content));
    return this.toPublic(visit, content, now);
  }

  // ── M294: the waiting line of a full time ──────────────────────────────────

  /** «انضم لقائمة الانتظار»: only for a time that is full for this member; one place per day (he can book one visit a day). */
  async joinWaitlist(me: Me, input: { date: string; time: string; space?: HqSpace | null; hours?: number }, now = Date.now(), lang: AppLang = 'ar'): Promise<PublicHqWaiting> {
    const content = await this.content();
    if (HqService.accessOf(me) !== 'member') throw new RequestError('members_only', content.memberOnlyText, 403);
    if (!DATE.test(input.date) || !bookableDays(content, now).some((day) => day.date === input.date)) {
      throw new RequestError('bad_date', 'الموعد خارج فترة الحجز المتاحة');
    }
    if (!TIME.test(input.time) || !slotTimes(content).includes(input.time)) throw new RequestError('bad_time', 'الوقت خارج ساعات العمل');
    const space = input.space ?? null;
    const want: SlotAsk = { date: input.date, time: input.time, space, hours: space ? Math.max(1, Math.min(Math.trunc(input.hours ?? 1), 12)) : 1 };
    if (!HqService.insideDay(want, content)) throw new RequestError('bad_span', 'المدة المطلوبة تتجاوز ساعات العمل، اختر وقتًا أبكر أو مدة أقصر');
    if (slotWindow(want.date, want.time, content.hours.slotMinutes).start.getTime() <= now) throw new RequestError('bad_time', 'الوقت خارج ساعات العمل');
    return this.mutateBoth((visits, line) => {
      if (visits.some((visit) => visit.contactId === me.id && isOpen(visit) && visit.date === want.date)) {
        throw new RequestError('duplicate', 'لديك حجز في هذا اليوم بالفعل');
      }
      // A hold that ran out is gone: joining again starts at the end of the line.
      line.entries = line.entries.filter((entry) => !(entry.contactId === me.id && holdOver(entry, now)));
      let mine = line.entries.find((entry) => entry.contactId === me.id && entry.date === want.date);
      if (mine && !HqService.sameSlot(mine, want)) throw new RequestError('already_waiting', 'أنت في قائمة الانتظار لوقت آخر في هذا اليوم، غادرها أولًا لتنتظر وقتًا غيره');
      if (!mine) {
        if (HqService.roomFor(want, visits, HqService.aheadOf(me.id, want, line.entries, now), content)) throw new RequestError('not_full', 'هذا الوقت متاح الآن، يمكنك حجزه مباشرة', 409);
        mine = { id: randomUUID(), contactId: me.id, name: me.name, phone: me.phone, date: want.date, time: want.time, space, hours: want.hours, lang, createdAt: new Date(now).toISOString(), offeredAt: null, holdUntil: null };
        line.entries.push(mine);
        this.deps.log.info({ entry: mine.id, date: mine.date, time: mine.time, space }, 'hq waiting list joined');
      }
      return HqService.waitingView(mine, line.entries, content, now);
    });
  }

  /** «غادر القائمة»: a held place left this way goes to the next in line at the next sweep. */
  async leaveWaitlist(contactId: number, id: string): Promise<boolean> {
    return this.mutateBoth((_visits, line) => {
      const before = line.entries.length;
      line.entries = line.entries.filter((entry) => !(entry.id === id && entry.contactId === contactId));
      return line.entries.length < before;
    });
  }

  /** The member's own places (a held one first), for the HQ pages and «طلباتي». */
  async myWaiting(contactId: number, now = Date.now()): Promise<PublicHqWaiting[]> {
    const entries = await this.loadWaiting();
    if (!entries.some((entry) => entry.contactId === contactId)) return [];
    const content = await this.content();
    return entries
      .filter((entry) => entry.contactId === contactId && !holdOver(entry, now) && slotWindow(entry.date, entry.time, content.hours.slotMinutes).start.getTime() > now)
      .map((entry) => HqService.waitingView(entry, entries, content, now))
      .sort((a, b) => Number(b.state === 'offered') - Number(a.state === 'offered') || `${a.date}T${a.time}`.localeCompare(`${b.date}T${b.time}`));
  }

  /** The dashboard's list: every line, by time, each in its order. */
  async adminWaitlist(now = Date.now()): Promise<AdminHqWaiting[]> {
    const entries = await this.loadWaiting();
    if (entries.length === 0) return [];
    const content = await this.content();
    return entries
      .filter((entry) => !holdOver(entry, now))
      .map((entry) => ({ ...HqService.waitingView(entry, entries, content, now), contactId: entry.contactId, name: entry.name, phone: entry.phone }))
      .sort((a, b) => `${a.date}T${a.time}${a.space ?? ''}`.localeCompare(`${b.date}T${b.time}${b.space ?? ''}`) || a.createdAt.localeCompare(b.createdAt));
  }

  /** The team takes one person out of a line. */
  async adminRemoveWaiting(id: string): Promise<boolean> {
    return this.mutateBoth((_visits, line) => {
      const before = line.entries.length;
      line.entries = line.entries.filter((entry) => entry.id !== id);
      return line.entries.length < before;
    });
  }

  /**
   * The team removes a booking that is still ahead (pending or confirmed): the member hears one app notification,
   * a confirmed hours booking gives its hours back, and the place goes to the line at the next sweep.
   */
  async adminCancel(id: string, admin: { id: number; name: string }, note: string, now = Date.now()): Promise<AdminVisit> {
    const content = await this.content();
    const { visit, wasConfirmed } = await this.mutate((visits) => {
      const visit = visits.find((entry) => entry.id === id);
      if (!visit) throw new RequestError('not_found', 'الحجز غير موجود', 404);
      if (!this.toPublic(visit, content, now).cancellable) throw new RequestError('not_cancellable', 'لا يمكن إلغاء هذا الحجز');
      const wasConfirmed = visit.status === 'confirmed';
      visit.status = 'cancelled';
      visit.cancelledBy = 'team';
      visit.decidedAt = new Date(now).toISOString();
      visit.decidedBy = admin.id;
      visit.adminNote = note.trim().slice(0, 300) || null;
      visit.passCode = null;
      this.deps.log.info({ visit: visit.id, adminId: admin.id }, 'hq visit cancelled by the team');
      return { visit, wasConfirmed };
    });
    if (wasConfirmed) await this.charge(visit, -Math.max(1, visit.hours ?? 1));
    const mail = this.toMail(visit, content);
    this.deps.push.requestChanged(fromVisit(visit, mail.endTime));
    return this.toAdmin(visit, content, now);
  }

  /**
   * The sweep the server runs every minute (and the tests drive with their own `now`): holds that ran out leave
   * their line; then, between 08:00 and 22:00 Riyadh, every time that has room again is offered to the first still
   * waiting for it — ONE notification each, the entry turning «offered» inside the write lock, so a second tick
   * never repeats it. A line is dropped without a word once its time has come or its day left the booking window.
   * Nothing here reads old bookings for people to notify: only someone who joined a line can ever hear from it.
   */
  async sweepWaitlist(now = Date.now()): Promise<WaitlistSweep> {
    if ((await this.loadWaiting()).length === 0) return { offered: [], expired: [] };
    const content = await this.content();
    const { slotMinutes } = content.hours;
    const bookable = new Set(bookableDays(content, now).map((day) => day.date));
    const mayOffer = offersOpen(now);
    const outcome = await this.mutateBoth((visits, line) => {
      const expired: string[] = [];
      const offers: HqWaitEntry[] = [];
      line.entries = line.entries.filter((entry) => {
        if (!bookable.has(entry.date) || slotWindow(entry.date, entry.time, slotMinutes).start.getTime() <= now) return false;
        if (holdOver(entry, now)) {
          expired.push(entry.id);
          return false;
        }
        return !visits.some((visit) => visit.contactId === entry.contactId && isOpen(visit) && visit.date === entry.date);
      });
      if (!mayOffer) return { expired, offers };
      const held = line.entries.filter((entry) => holdLive(entry, now));
      for (const entry of line.entries) {
        if (entry.holdUntil !== null) continue;
        if (!HqService.roomFor(entry, visits, held.filter((other) => other.contactId !== entry.contactId), content)) continue;
        entry.offeredAt = new Date(now).toISOString();
        entry.holdUntil = new Date(Math.min(now + WAITLIST_HOLD_MS, slotWindow(entry.date, entry.time, slotMinutes).start.getTime())).toISOString();
        held.push(entry);
        offers.push({ ...entry });
      }
      return { expired, offers };
    });
    for (const entry of outcome.offers) this.offerNotice(entry, content);
    return { offered: outcome.offers.map((entry) => entry.id), expired: outcome.expired };
  }

  /** The offer itself: one app notification (no WhatsApp, no mail), each device in its own language, opening the booking page on that time. */
  private offerNotice(entry: HqWaitEntry, content: HqContent): void {
    const until = riyadhClock(Date.parse(entry.holdUntil ?? ''));
    const endTime = timeOf(minutesOf(entry.time) + content.hours.slotMinutes * (entry.space ? Math.max(1, entry.hours) : 1));
    const what = { ar: entry.space === 'meeting' ? 'قاعة الاجتماعات' : entry.space === 'office' ? 'المكتب الخاص' : 'زيارة المقر', en: entry.space === 'meeting' ? 'The meeting room' : entry.space === 'office' ? 'The private office' : 'Your venue visit time' };
    const screen = `/hq/book?kind=${entry.space ?? 'visit'}&date=${entry.date}&time=${entry.time}&hours=${Math.max(1, entry.hours)}`;
    const data = { type: 'hq_waitlist', id: entry.id, screen };
    void this.deps.push
      .sendTo(entry.contactId, (lang) =>
        lang === 'en'
          ? { title: 'The time you are waiting for is available', body: `${what.en} on ${englishDay(entry.date)} from ${entry.time} to ${endTime} is available and held for you until ${englishDay(until.day)} at ${until.time}. Complete your booking in the app before then.`, data }
          : { title: 'الوقت الذي تنتظره أصبح متاحًا', body: `${what.ar} يوم ${arabicDay(entry.date)} من ${entry.time} إلى ${endTime} متاح الآن ومحجوز لك حتى ${arabicDay(until.day)} الساعة ${until.time}. أكمل الحجز من التطبيق قبل انتهاء المهلة.`, data },
      )
      .catch((error: unknown) => this.deps.log.error({ err: error, contactId: entry.contactId }, 'hq waiting list offer push failed'));
  }

  /** The QR pass of a confirmed visit: a PNG data URL the app shows as an image. */
  async pass(contactId: number, id: string, now = Date.now()): Promise<Pass> {
    const content = await this.content();
    const visit = (await this.load()).find((entry) => entry.id === id && entry.contactId === contactId);
    if (!visit) throw new RequestError('not_found', 'الحجز غير موجود', 404);
    if (visit.status !== 'confirmed' || !visit.passCode) throw new RequestError('not_confirmed', 'لم تؤكد الإدارة هذا الحجز بعد');
    const { state, validFrom, validTo } = passState(visit, durationMinutes(visit, content.hours.slotMinutes), now);
    const code = `${QR_PREFIX}:${visit.id}:${visit.passCode}`;
    const qr = await QRCode.toDataURL(code, { errorCorrectionLevel: 'M', margin: 1, width: 480 });
    return { visit: this.toPublic(visit, content, now), name: visit.name, code, qr, validFrom: validFrom.toISOString(), validTo: validTo.toISOString(), state };
  }

  /**
   * M365-4: the CONFIRMED bookings whose time has not ended yet, with their absolute window — all the reminder job
   * (hq/reminders.ts) reads. A cancelled, rejected or pending booking is never here.
   */
  async confirmedAhead(now = Date.now()): Promise<{ id: string; contactId: number; date: string; time: string; endTime: string; space: HqSpace | null; start: number; end: number; createdAt: string; decidedAt: string | null }[]> {
    const content = await this.content();
    return (await this.load())
      .filter((visit) => visit.status === 'confirmed')
      .map((visit) => {
        const minutes = durationMinutes(visit, content.hours.slotMinutes);
        const { start, end } = slotWindow(visit.date, visit.time, minutes);
        return { id: visit.id, contactId: visit.contactId, date: visit.date, time: visit.time, endTime: timeOf(minutesOf(visit.time) + minutes), space: visit.space, start: start.getTime(), end: end.getTime(), createdAt: visit.createdAt, decidedAt: visit.decidedAt };
      })
      .filter((visit) => visit.end > now);
  }

  /** M138: every booking of one member, any status, for «متابعة طلباتي». */
  async history(contactId: number, now = Date.now()): Promise<PublicVisit[]> {
    const content = await this.content();
    return (await this.load()).filter((visit) => visit.contactId === contactId).map((visit) => this.toPublic(visit, content, now));
  }

  async adminList(status: VisitStatus | null, now = Date.now()): Promise<AdminVisit[]> {
    const content = await this.content();
    const visits = (await this.load()).filter((visit) => !status || visit.status === status);
    return visits.sort((a, b) => `${a.date}T${a.time}`.localeCompare(`${b.date}T${b.time}`)).map((visit) => this.toAdmin(visit, content, now));
  }

  async decide(id: string, status: 'confirmed' | 'rejected', admin: { id: number; name: string }, note: string, now = Date.now()): Promise<AdminVisit> {
    const content = await this.content();
    const visit = await this.mutate((visits) => {
      const visit = visits.find((entry) => entry.id === id);
      if (!visit) throw new RequestError('not_found', 'الحجز غير موجود', 404);
      if (visit.status !== 'pending') throw new RequestError('decided', 'تم البت في هذا الحجز من قبل');
      visit.status = status;
      visit.decidedAt = new Date(now).toISOString();
      visit.decidedBy = admin.id;
      visit.adminNote = note.trim().slice(0, 300) || null;
      visit.passCode = status === 'confirmed' ? randomBytes(9).toString('base64url') : null;
      this.deps.log.info({ visit: visit.id, status, adminId: admin.id }, 'hq visit decided');
      return visit;
    });
    // M109a: only the admin's confirmation moves the hours ledger; a rejection deducts nothing.
    if (status === 'confirmed') await this.charge(visit, Math.max(1, visit.hours ?? 1));
    const mail = this.toMail(visit, content);
    this.deps.notifier.hqVisitDecided(mail, status, admin.name);
    this.deps.push.hqVisitDecided(
      { id: visit.id, contactId: visit.contactId, date: visit.date, time: visit.time, endTime: mail.endTime, adminNote: visit.adminNote, space: visit.space },
      status,
    );
    // M138: the decision mail (the push above already speaks of the barcode / the hours).
    this.deps.notices?.changed(fromVisit(visit, mail.endTime), { email: visit.email, name: visit.name, lang: visit.lang, phone: visit.phone }, { push: false });
    return this.toAdmin(visit, content, now);
  }

  /** Checks a scanned pass: known code, confirmed visit, and inside the slot window. */
  async verify(scanned: string, now = Date.now()): Promise<{ valid: boolean; state: PassState | 'unknown'; visit: AdminVisit | null; text: string }> {
    const content = await this.content();
    const parts = scanned.trim().split(':');
    const secret = parts.length === 3 && parts[0] === QR_PREFIX ? parts[2] : parts[0];
    const visit = (await this.load()).find((entry) => entry.passCode && entry.passCode === secret && entry.status === 'confirmed');
    if (!visit) return { valid: false, state: 'unknown', visit: null, text: 'باركود غير معروف أو حجز غير مؤكد' };
    const { state } = passState(visit, durationMinutes(visit, content.hours.slotMinutes), now);
    const text = state === 'active' ? 'الدخول مسموح' : state === 'upcoming' ? 'الموعد لم يبدأ بعد' : 'انتهى وقت هذا الموعد';
    return { valid: state === 'active', state, visit: this.toAdmin(visit, content), text };
  }
}
