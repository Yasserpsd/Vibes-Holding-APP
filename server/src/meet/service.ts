import { randomUUID } from 'node:crypto';

import type { FastifyBaseLogger } from 'fastify';

import { RequestError } from '../auth/guard.js';
import type { AcceptedPair } from '../directory/service.js';
import type { AppLang } from '../lang.js';
import type { PushMessage } from '../push/service.js';
import { DAY_MS, riyadhDay } from '../riyadh.js';
import type { KV } from '../store.js';
import { isTimeZone, localMoment, minutesOf } from './time.js';

/**
 * M365-19 «أوقات تواجدي» and M365-8 «اقترح موعد» (owner's approved 2.0.0 list, 2026-12-17).
 *
 * AVAILABILITY (19). A member writes when he is usually free: days of the week and time ranges, in his own
 * timezone. It is PRIVATE (owner, 2026-12-08: «الخصوصية عندنا مهمة جدا»): the windows are read back only by their
 * own member. No other member, and no answer given to another member, ever carries a window, a day list or the
 * timezone. Their one use for somebody else is `suggested()` below.
 *
 * MEETING (8). After a contact request was ACCEPTED (directory/service.ts — the two already hold each other's
 * number), the REQUESTER offers three times; the other member picks one, or asks for other times and the requester
 * offers three new ones; either may cancel. The chosen time is handed to each member's own calendar by the app
 * («أضف إلى التقويم», the phone's new-event screen), and both are reminded once before it.
 *
 *   (nothing) ──offer──▶ offered ──pick──▶ confirmed ──(its time passes)──▶ past
 *                          │  ▲                │
 *                 other-times  offer           cancel
 *                          ▼  │                ▼
 *                        reoffer ──cancel──▶ cancelled        (offered ──cancel──▶ cancelled too)
 *
 *  - Only the requester offers; only the other member picks or asks for other times; a new thread starts only when
 *    the last one is over (cancelled, past, or every offered time has gone by).
 *  - What the requester's picker gets of the other member's windows: at most `SUGGESTED_PER_DAY` instants a day that
 *    fit them (and fit his own windows when he wrote any) — gold chips among the ordinary ones, never the windows.
 *  - Every step tells the other side with one app notification that opens the meeting; nothing here sends e-mail or
 *    WhatsApp, and no contact detail is read, kept or sent by this file.
 *  - THE REMINDER (memory «background-sender-backlog»): one per confirmed meeting, to both, when the meeting is
 *    `REMIND_BEFORE_MS` away or nearer. It is claimed in the stored document BEFORE it is sent (a restart never
 *    sends it twice), it is never sent for a meeting whose time has passed (a server that was down sends no
 *    backlog), never for a cancelled one, and not for a meeting confirmed inside the reminder's own hour (the
 *    confirmation was his reminder). It is the member's own appointment, so it is not held for the night hours.
 */
export const MEET_KEY = 'meet:state';
export const availabilityKey = (contactId: number): string => `meet:availability:${contactId}`;

/** How long a meeting is: the calendar entry's length and what must fit inside a window. */
export const MEETING_MINUTES = 30;
export const OFFER_SLOTS = 3;
/** A time is offered at least this far ahead… */
export const MIN_LEAD_MS = 60 * 60_000;
/** …and at most this far. */
export const MAX_AHEAD_MS = 30 * DAY_MS;
/** Offers in one thread (the first, then one after each «مواعيد أخرى»). */
export const MAX_ROUNDS = 3;
/** Offers one member may send for one accepted request in a Riyadh day. */
export const MAX_OFFERS_PER_DAY = 3;
export const REMIND_BEFORE_MS = 60 * 60_000;
/** How far ahead the picker is offered suggestions, and how many a day at most. */
export const SUGGEST_DAYS = 14;
export const SUGGESTED_PER_DAY = 4;
export const MAX_WINDOWS = 12;
const SLOT_STEP_MS = 15 * 60_000;
const SUGGEST_STEP_MS = 30 * 60_000;
const MAX_MEETINGS = 10_000;

export type AvailabilityWindow = { days: number[]; from: string; to: string };
export type Availability = { timezone: string; windows: AvailabilityWindow[]; updatedAt: string | null };
export type AvailabilityInput = { timezone: string; windows: AvailabilityWindow[] };

type StoredState = 'offered' | 'reoffer' | 'confirmed' | 'cancelled';
type Role = 'requester' | 'listed';

type Meeting = {
  id: string;
  requestId: string;
  requesterId: number;
  listedId: number;
  requesterName: string;
  listedName: string;
  state: StoredState;
  /** The current offer, as ISO instants, soonest first. */
  slots: string[];
  /** The chosen time. */
  at: string | null;
  /** When each offer of this thread was sent. */
  offers: string[];
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  cancelledBy: Role | null;
  cancelledAt: string | null;
  /** The reminder was claimed (sent, or judged not needed) at this moment. */
  remindedAt: string | null;
};

type Doc = { meetings: Meeting[] };

export type MeetingState = StoredState | 'past' | 'expired';
export type MeetingView = {
  id: string;
  requestId: string;
  /** What THIS reader is in it. */
  role: Role;
  /** The other member's name — the two were introduced by the accepted request. */
  name: string;
  state: MeetingState;
  slots: string[];
  at: string | null;
  minutes: number;
  round: number;
  cancelledByMe: boolean | null;
  updatedAt: string;
  /** What this reader may do now. */
  canOffer: boolean;
  canPick: boolean;
  canAskOther: boolean;
  canCancel: boolean;
};

export type MeetingAnswer = {
  requestId: string;
  role: Role;
  name: string;
  meeting: MeetingView | null;
  canOffer: boolean;
  minutes: number;
  /** For the requester's picker only: instants that suit the other member (and himself). Never the windows. */
  suggested: string[];
};

export type AdminMeeting = { id: string; requestId: string; requesterName: string; listedName: string; state: MeetingState; at: string | null; round: number; createdAt: string; updatedAt: string; cancelledBy: Role | null; reminded: boolean };

type Pusher = { sendTo(contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<unknown> };
type Directory = { acceptedPair(contactId: number, requestId: string): Promise<AcceptedPair | null> };
export type MeetDeps = { kv: KV; directory: Directory; push?: Pusher; log?: FastifyBaseLogger };

const NOT_FOUND = (): RequestError => new RequestError('not_found', 'الطلب غير موجود', 404);
const iso = (ms: number): string => new Date(ms).toISOString();

/** The windows as they are kept: sorted days without repeats, `from` before `to`, each on a half hour. */
export function cleanAvailability(input: AvailabilityInput): { timezone: string; windows: AvailabilityWindow[] } {
  if (!isTimeZone(input.timezone)) throw new RequestError('bad_timezone', 'تعذّر تحديد المنطقة الزمنية لجهازك', 400);
  if (input.windows.length > MAX_WINDOWS) throw new RequestError('too_many_windows', 'بلغت الحد الأقصى لعدد الفترات', 400);
  const windows = input.windows.map((window) => {
    const days = [...new Set(window.days)].filter((day) => Number.isInteger(day) && day >= 0 && day <= 6).sort((a, b) => a - b);
    const from = minutesOf(window.from);
    const to = minutesOf(window.to);
    if (!days.length) throw new RequestError('bad_window', 'اختر يومًا واحدًا على الأقل لكل فترة', 400);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from % 30 !== 0 || to % 30 !== 0 || to - from < MEETING_MINUTES) throw new RequestError('bad_window', 'وقت نهاية الفترة يجب أن يكون بعد وقت بدايتها', 400);
    return { days, from: window.from, to: window.to };
  });
  return { timezone: input.timezone, windows };
}

/** Does a meeting that starts at `startMs` sit wholly inside one of the windows, on the member's own clock? */
export function fitsAvailability(availability: Pick<Availability, 'timezone' | 'windows'> | null, startMs: number): boolean {
  if (!availability?.windows.length) return false;
  const local = localMoment(startMs, availability.timezone);
  if (!local) return false;
  return availability.windows.some((window) => window.days.includes(local.day) && minutesOf(window.from) <= local.minutes && local.minutes + MEETING_MINUTES <= minutesOf(window.to));
}

const text = (lang: AppLang, ar: string, en: string): string => (lang === 'en' ? en : ar);

export class MeetService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: MeetDeps) {}

  // ── M365-19: the availability windows ────────────────────────────────────────────────────────────────────────

  /** HIS OWN windows. The only reader of a member's windows is that member. */
  async availabilityOf(contactId: number): Promise<Availability> {
    const stored = await this.deps.kv.get<Partial<Availability>>(availabilityKey(contactId));
    return { timezone: typeof stored?.timezone === 'string' ? stored.timezone : '', windows: Array.isArray(stored?.windows) ? stored.windows : [], updatedAt: stored?.updatedAt ?? null };
  }

  async saveAvailability(contactId: number, input: AvailabilityInput, now = Date.now()): Promise<Availability> {
    const clean = cleanAvailability(input);
    const saved: Availability = { ...clean, updatedAt: iso(now) };
    await this.deps.kv.set(availabilityKey(contactId), saved);
    return saved;
  }

  // ── M365-8: the meetings ────────────────────────────────────────────────────────────────────────────────────

  private async load(): Promise<Doc> {
    const stored = await this.deps.kv.get<Partial<Doc>>(MEET_KEY);
    return { meetings: Array.isArray(stored?.meetings) ? stored.meetings : [] };
  }

  /** One writer at a time over the document. */
  private mutate<T>(change: (doc: Doc) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const doc = await this.load();
      const result = change(doc);
      await this.deps.kv.set(MEET_KEY, { meetings: doc.meetings.slice(-MAX_MEETINGS) });
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private tell(contactId: number, messageOf: (lang: AppLang) => PushMessage): void {
    void this.deps.push?.sendTo(contactId, messageOf).catch((error: unknown) => this.deps.log?.error({ err: error }, 'meeting push failed'));
  }

  /** `booking`: his own appointment — never silenced (push/kinds.ts). The notification opens the meeting. */
  private static message(requestId: string, title: string, body: string, reason: string): PushMessage {
    return { title, body, data: { type: 'meeting', reason, requestId, screen: `/directory/meet/${requestId}` }, kind: 'booking' };
  }

  private static stateOf(meeting: Meeting, now: number): MeetingState {
    if (meeting.state === 'confirmed' && meeting.at && Date.parse(meeting.at) + MEETING_MINUTES * 60_000 <= now) return 'past';
    if (meeting.state === 'offered' && meeting.slots.every((slot) => Date.parse(slot) <= now)) return 'expired';
    return meeting.state;
  }

  /** The thread of a request that is still running, if any. */
  private static current(doc: Doc, requestId: string, now: number): Meeting | null {
    const last = doc.meetings.filter((meeting) => meeting.requestId === requestId).at(-1);
    if (!last) return null;
    const state = MeetService.stateOf(last, now);
    return state === 'offered' || state === 'reoffer' || state === 'confirmed' ? last : null;
  }

  /** The newest thread of a request, running or over. */
  private static latest(doc: Doc, requestId: string): Meeting | null {
    return doc.meetings.filter((meeting) => meeting.requestId === requestId).at(-1) ?? null;
  }

  private static view(meeting: Meeting, role: Role, now: number): MeetingView {
    const state = MeetService.stateOf(meeting, now);
    const over = state === 'cancelled' || state === 'past' || state === 'expired';
    return {
      id: meeting.id,
      requestId: meeting.requestId,
      role,
      name: role === 'requester' ? meeting.listedName : meeting.requesterName,
      state,
      slots: state === 'offered' ? meeting.slots.filter((slot) => Date.parse(slot) > now) : [],
      at: meeting.state === 'confirmed' ? meeting.at : null,
      minutes: MEETING_MINUTES,
      round: meeting.offers.length,
      cancelledByMe: meeting.cancelledBy ? meeting.cancelledBy === role : null,
      updatedAt: meeting.updatedAt,
      canOffer: role === 'requester' && (over || (state === 'reoffer' && meeting.offers.length < MAX_ROUNDS)),
      canPick: role === 'listed' && state === 'offered',
      canAskOther: role === 'listed' && state === 'offered' && meeting.offers.length < MAX_ROUNDS,
      canCancel: !over,
    };
  }

  private async pairOf(contactId: number, requestId: string): Promise<AcceptedPair> {
    const pair = await this.deps.directory.acceptedPair(contactId, requestId);
    if (!pair) throw NOT_FOUND();
    return pair;
  }

  private static nameFor(pair: AcceptedPair, role: Role): string {
    return role === 'requester' ? pair.listedName : pair.requesterName;
  }

  /**
   * Instants that suit the other member, for the requester's picker: inside the other member's windows, and inside
   * his own when he wrote any — a few a day, spread over the day. The windows themselves never leave: with nothing
   * written, or nothing that fits, the answer is the same empty list.
   */
  private async suggested(pair: AcceptedPair, timeZone: string, now: number): Promise<string[]> {
    const theirs = await this.availabilityOf(pair.listedId);
    if (!theirs.windows.length) return [];
    const mine = await this.availabilityOf(pair.requesterId);
    const zone = isTimeZone(timeZone) ? timeZone : 'Asia/Riyadh';
    const byDay = new Map<string, number[]>();
    const first = Math.ceil((now + MIN_LEAD_MS) / SUGGEST_STEP_MS) * SUGGEST_STEP_MS;
    for (let start = first; start < now + SUGGEST_DAYS * DAY_MS; start += SUGGEST_STEP_MS) {
      if (!fitsAvailability(theirs, start)) continue;
      if (mine.windows.length && !fitsAvailability(mine, start)) continue;
      const day = localMoment(start, zone)?.date ?? riyadhDay(start);
      byDay.set(day, [...(byDay.get(day) ?? []), start]);
    }
    const out: number[] = [];
    for (const starts of byDay.values()) {
      if (starts.length <= SUGGESTED_PER_DAY) out.push(...starts);
      // Spread over the day, so the first and the last of them do not draw the window's two ends.
      else for (let index = 0; index < SUGGESTED_PER_DAY; index += 1) out.push(starts[Math.floor(((index + 0.5) * starts.length) / SUGGESTED_PER_DAY)] as number);
    }
    return out.sort((a, b) => a - b).map(iso);
  }

  /** The meeting of one accepted request, as this member reads it. `timeZone` = his phone's, for the suggestions' days. */
  async read(contactId: number, requestId: string, timeZone = '', now = Date.now()): Promise<MeetingAnswer> {
    const pair = await this.pairOf(contactId, requestId);
    const doc = await this.load();
    const meeting = MeetService.latest(doc, requestId);
    const view = meeting ? MeetService.view(meeting, pair.role, now) : null;
    const canOffer = pair.role === 'requester' && (view ? view.canOffer : true);
    return { requestId, role: pair.role, name: MeetService.nameFor(pair, pair.role), meeting: view, canOffer, minutes: MEETING_MINUTES, suggested: canOffer ? await this.suggested(pair, timeZone, now) : [] };
  }

  /** Every meeting of this member that is running, and the ones that ended in the last week — for his lists and his inbox. */
  async mine(contactId: number, now = Date.now()): Promise<MeetingView[]> {
    const doc = await this.load();
    const newest = new Map<string, Meeting>();
    for (const meeting of doc.meetings) if (meeting.requesterId === contactId || meeting.listedId === contactId) newest.set(meeting.requestId, meeting);
    return [...newest.values()]
      .map((meeting) => MeetService.view(meeting, meeting.requesterId === contactId ? 'requester' : 'listed', now))
      .filter((view) => view.canCancel || now - Date.parse(view.updatedAt) < 7 * DAY_MS)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** The requester offers three times. The same three sent again change nothing (a repeated tap, a retry). */
  async offer(contactId: number, requestId: string, slots: string[], now = Date.now()): Promise<void> {
    const pair = await this.pairOf(contactId, requestId);
    if (pair.role !== 'requester') throw new RequestError('not_yours', 'اقتراح المواعيد متاح لمن أرسل طلب التواصل', 403);
    const times = [...new Set(slots.map((slot) => Date.parse(slot)))].sort((a, b) => a - b);
    if (times.length !== OFFER_SLOTS || times.some((time) => !Number.isFinite(time) || time % SLOT_STEP_MS !== 0)) throw new RequestError('bad_slots', 'اختر ثلاثة مواعيد مختلفة', 400);
    const offered = times.map(iso);
    const outcome = await this.mutate((doc) => {
      const current = MeetService.current(doc, requestId, now);
      if (current?.state === 'offered' && current.slots.join() === offered.join()) return { sent: false };
      if (times.some((time) => time < now + MIN_LEAD_MS || time > now + MAX_AHEAD_MS)) throw new RequestError('bad_slots', 'اختر مواعيد تبدأ بعد ساعة من الآن على الأقل، وخلال ثلاثين يومًا', 400);
      if (current?.state === 'offered') throw new RequestError('already_offered', 'سبق أن اقترحت مواعيد، وهي بانتظار رد العضو', 409);
      if (current?.state === 'confirmed') throw new RequestError('already_confirmed', 'يوجد موعد مؤكد بينكما. يمكنك إلغاؤه ثم اقتراح مواعيد جديدة', 409);
      if (current?.state === 'reoffer' && current.offers.length >= MAX_ROUNDS) throw new RequestError('rounds_limit', 'تعذّر الاتفاق على موعد عبر التطبيق. يمكنكما تحديد الموعد مباشرة عبر واتساب', 409);
      const today = riyadhDay(now);
      const sentToday = doc.meetings.filter((meeting) => meeting.requestId === requestId).flatMap((meeting) => meeting.offers).filter((sentAt) => riyadhDay(Date.parse(sentAt)) === today).length;
      if (sentToday >= MAX_OFFERS_PER_DAY) throw new RequestError('daily_limit', 'بلغت الحد اليومي لاقتراح المواعيد لهذا العضو. يمكنك المحاولة غدًا', 429);
      const stamp = iso(now);
      if (current?.state === 'reoffer') {
        Object.assign(current, { state: 'offered', slots: offered, offers: [...current.offers, stamp], updatedAt: stamp });
      } else {
        doc.meetings.push({ id: randomUUID(), requestId, requesterId: pair.requesterId, listedId: pair.listedId, requesterName: pair.requesterName, listedName: pair.listedName, state: 'offered', slots: offered, at: null, offers: [stamp], createdAt: stamp, updatedAt: stamp, confirmedAt: null, cancelledBy: null, cancelledAt: null, remindedAt: null });
      }
      return { sent: true };
    });
    if (!outcome.sent) return;
    this.tell(pair.listedId, (lang) =>
      MeetService.message(requestId, text(lang, 'مواعيد مقترحة للقاء', 'Suggested meeting times'), text(lang, `اقترح ${pair.requesterName} ثلاثة مواعيد للقاء. اختر ما يناسبك منها.`, `${pair.requesterName} suggested three times to meet. Choose the one that suits you.`), 'offer'),
    );
  }

  /** The other member picks one of the offered times. The same pick sent again changes nothing. */
  async pick(contactId: number, requestId: string, slot: string, now = Date.now()): Promise<void> {
    const pair = await this.pairOf(contactId, requestId);
    if (pair.role !== 'listed') throw new RequestError('not_yours', 'اختيار الموعد متاح لمن استلم المواعيد المقترحة', 403);
    const time = Date.parse(slot);
    const outcome = await this.mutate((doc) => {
      const current = MeetService.current(doc, requestId, now);
      if (current?.state === 'confirmed' && current.at && Date.parse(current.at) === time) return { sent: false };
      if (!current || current.state !== 'offered') throw new RequestError('no_offer', 'لا توجد مواعيد مقترحة بانتظار اختيارك', 409);
      const chosen = current.slots.find((entry) => Date.parse(entry) === time);
      if (!chosen) throw new RequestError('bad_slot', 'هذا الموعد ليس من المواعيد المقترحة', 400);
      if (time <= now) throw new RequestError('slot_passed', 'انقضى هذا الموعد. اختر موعدًا آخر أو اطلب مواعيد أخرى', 409);
      const stamp = iso(now);
      // Confirmed inside the reminder's own hour: the confirmation is his reminder, so none is owed.
      Object.assign(current, { state: 'confirmed', at: chosen, slots: [], confirmedAt: stamp, updatedAt: stamp, remindedAt: time - now <= REMIND_BEFORE_MS ? stamp : null });
      return { sent: true };
    });
    if (!outcome.sent) return;
    this.tell(pair.requesterId, (lang) =>
      MeetService.message(requestId, text(lang, 'تأكّد موعد اللقاء', 'Your meeting time is confirmed'), text(lang, `اختار ${pair.listedName} أحد المواعيد التي اقترحتها. افتح الموعد لإضافته إلى تقويمك.`, `${pair.listedName} chose one of the times you suggested. Open it to add it to your calendar.`), 'confirmed'),
    );
  }

  /** The other member asks for other times; the requester may then offer three new ones. Asked again, it changes nothing. */
  async otherTimes(contactId: number, requestId: string, now = Date.now()): Promise<void> {
    const pair = await this.pairOf(contactId, requestId);
    if (pair.role !== 'listed') throw new RequestError('not_yours', 'طلب مواعيد أخرى متاح لمن استلم المواعيد المقترحة', 403);
    const outcome = await this.mutate((doc) => {
      const current = MeetService.current(doc, requestId, now);
      if (current?.state === 'reoffer') return { sent: false };
      // Every offered time has gone by: the thread is over, and the requester may offer again by himself.
      if (!current || current.state !== 'offered') throw new RequestError('no_offer', 'لا توجد مواعيد مقترحة بانتظار ردك', 409);
      if (current.offers.length >= MAX_ROUNDS) throw new RequestError('rounds_limit', 'تعذّر الاتفاق على موعد عبر التطبيق. يمكنكما تحديد الموعد مباشرة عبر واتساب', 409);
      Object.assign(current, { state: 'reoffer', slots: [], updatedAt: iso(now) });
      return { sent: true };
    });
    if (!outcome.sent) return;
    this.tell(pair.requesterId, (lang) =>
      MeetService.message(requestId, text(lang, 'طلب مواعيد أخرى', 'Other times requested'), text(lang, `يفضّل ${pair.listedName} مواعيد أخرى للقاء. اقترح ثلاثة مواعيد جديدة.`, `${pair.listedName} would prefer other times to meet. Suggest three new times.`), 'other-times'),
    );
  }

  /** Either member cancels: the offer, or the confirmed meeting. No reminder follows it. Cancelled again, it changes nothing. */
  async cancel(contactId: number, requestId: string, now = Date.now()): Promise<void> {
    const pair = await this.pairOf(contactId, requestId);
    const outcome = await this.mutate((doc) => {
      const current = MeetService.current(doc, requestId, now);
      if (!current) return { sent: false as const };
      const confirmed = current.state === 'confirmed';
      const stamp = iso(now);
      Object.assign(current, { state: 'cancelled', slots: [], cancelledBy: pair.role, cancelledAt: stamp, updatedAt: stamp });
      return { sent: true as const, confirmed };
    });
    if (!outcome.sent) return;
    const mine = pair.role === 'requester' ? pair.requesterName : pair.listedName;
    this.tell(pair.role === 'requester' ? pair.listedId : pair.requesterId, (lang) =>
      outcome.confirmed
        ? MeetService.message(requestId, text(lang, 'أُلغي موعد اللقاء', 'The meeting was cancelled'), text(lang, `ألغى ${mine} موعد اللقاء المؤكد بينكما. يُرجى حذفه من تقويمك.`, `${mine} cancelled your confirmed meeting. Please remove it from your calendar.`), 'cancelled')
        : MeetService.message(requestId, text(lang, 'أُلغي اقتراح الموعد', 'The meeting suggestion was cancelled'), text(lang, `ألغى ${mine} اقتراح موعد اللقاء.`, `${mine} cancelled the meeting suggestion.`), 'cancelled'),
    );
  }

  /**
   * The reminder's tick. A meeting is claimed inside the stored document first, then its two notifications leave —
   * so two ticks, or a restart between them, never remind twice. Nothing is sent for a time that has passed.
   */
  async tick(now = Date.now()): Promise<{ reminded: number }> {
    const doc = await this.load();
    const due = (meeting: Meeting): boolean => meeting.state === 'confirmed' && !meeting.remindedAt && Boolean(meeting.at) && Date.parse(meeting.at as string) > now && Date.parse(meeting.at as string) - now <= REMIND_BEFORE_MS;
    if (!doc.meetings.some(due)) return { reminded: 0 };
    const claimed = await this.mutate((fresh) => {
      const out: Meeting[] = [];
      for (const meeting of fresh.meetings) {
        if (!due(meeting)) continue;
        meeting.remindedAt = iso(now);
        out.push(structuredClone(meeting));
      }
      return out;
    });
    for (const meeting of claimed) {
      for (const [to, other] of [[meeting.requesterId, meeting.listedName], [meeting.listedId, meeting.requesterName]] as const) {
        this.tell(to, (lang) => MeetService.message(meeting.requestId, text(lang, 'تذكير بموعد اللقاء', 'Meeting reminder'), text(lang, `يحين موعد لقائك مع ${other} خلال ساعة.`, `Your meeting with ${other} starts within an hour.`), 'reminder'));
      }
    }
    return { reminded: claimed.length };
  }

  /** The dashboard's support list: names, the state and the time. No contact detail, no windows. */
  async adminList(now = Date.now()): Promise<AdminMeeting[]> {
    const doc = await this.load();
    return [...doc.meetings]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 500)
      .map((meeting) => ({ id: meeting.id, requestId: meeting.requestId, requesterName: meeting.requesterName, listedName: meeting.listedName, state: MeetService.stateOf(meeting, now), at: meeting.at, round: meeting.offers.length, createdAt: meeting.createdAt, updatedAt: meeting.updatedAt, cancelledBy: meeting.cancelledBy, reminded: Boolean(meeting.remindedAt) }));
  }

  /** The account was deleted: his windows and every meeting he took part in leave with it. */
  async forgetContact(contactId: number): Promise<void> {
    await this.deps.kv.delete(availabilityKey(contactId));
    await this.mutate((doc) => {
      doc.meetings = doc.meetings.filter((meeting) => meeting.requesterId !== contactId && meeting.listedId !== contactId);
    });
  }
}
