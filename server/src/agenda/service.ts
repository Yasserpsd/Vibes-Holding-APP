import { randomBytes, randomUUID } from 'node:crypto';

import QRCode from 'qrcode';

import { RequestError } from '../auth/guard.js';
import type { Me } from '../auth/service.js';
import type { AppLang } from '../lang.js';
import type { AppliedDiscount, DiscountsService } from '../discounts/service.js';
import type { InterestsService } from '../interests/service.js';
import { isInterestKey, type InterestKey } from '../interests/types.js';
import { arabicDay, englishDay, type Notifier } from '../mail/notify.js';
import type { Payment, PaymentsService, PublicPayment } from '../payments/service.js';
import type { PushService } from '../push/service.js';
import { fromAgenda, requestNumber, type Recipient } from '../requests/model.js';
import type { MemberNotices } from '../requests/notices.js';
import { DAY_MS, riyadhDay, riyadhDayStart, riyadhHour } from '../riyadh.js';
import type { KV } from '../store.js';
import { holdLive, holdOver, offersOpen, riyadhClock, viewOf, WAITLIST_HOLD_MS, type WaitlistSweep, type WaitlistView, type WaitOffer } from '../waitlist.js';
import type { WhatsappService } from '../whatsapp/service.js';

/**
 * M41 «أجندة النادي» (owner, 2026-09-23): the club's events across the whole year, added from the
 * dashboard at any time. Attendance is ONE tap in the app: a member (or a no-fee event) just picks
 * حضوري or أونلاين; a signed-in visitor without an active membership pays the event's fee inside the
 * app through the existing Paymob path, and only the HMAC-verified webhook confirms him (rule 5).
 */
export const AGENDA_EVENTS_KEY = 'agenda:events';
export const AGENDA_REGISTRATIONS_KEY = 'agenda:registrations';
const MAX_EVENTS = 500;
const MAX_REGISTRATIONS = 10_000;
/** M294: the waiting lines and the cancelled bookings of every event, one document beside the registrations. */
export const AGENDA_SEATS_KEY = 'agenda:seats';
const MAX_CANCELLED = 2_000;
/**
 * M294: an in-person row that is not confirmed yet keeps its seat this long after its checkout started, so two
 * people never pay for the last seat. A checkout abandoned for longer gives the seat back by itself.
 */
export const AGENDA_PAYMENT_HOLD_MS = 30 * 60_000;
/** M294: the one sentence every bundle shows when the in-person seats are taken (an older bundle has no waiting-list button). */
export const AGENDA_FULL_TEXT = 'اكتملت المقاعد الحضورية لهذه الفعالية، وقائمة الانتظار متاحة في أحدث إصدار من التطبيق';
/** M301 «دعوة ضيف»: how many guests one account may bring to one event (a request the member withdrew does not count). */
export const AGENDA_GUESTS_PER_MEMBER = 1;
const MAX_GUESTS = 5_000;
/** M301 «سؤال واحد بعد الحضور»: the events already asked about (or passed over) and every answer. */
export const AGENDA_FEEDBACK_KEY = 'agenda:feedback';
const MAX_ANSWERS = 20_000;
/** M301: the question leaves on the day after the event's last day, between these Riyadh hours — never at night. */
export const FEEDBACK_FROM_HOUR = 10;
export const FEEDBACK_UNTIL_HOUR = 20;
const FEEDBACK_TEXT_MAX = 500;

export type AgendaMode = 'hq' | 'online' | 'both';
export type AgendaAttendance = 'hq' | 'online';

export type AgendaEvent = {
  id: string;
  title: string;
  blurb: string;
  /** Riyadh day `2026-10-05`; `time`/`endTime` are `19:00` texts (may stay empty). */
  date: string;
  /**
   * M70: every day a multi-day workshop runs (sorted, deduped, hand-picked allowed; one time for
   * all days). Absent or empty = the single `date`; `date` always mirrors the first entry so the
   * ordering and every pre-M70 reader keep working.
   */
  dates?: string[];
  time: string;
  endTime: string;
  place: string;
  /** Shown in the app only to a CONFIRMED online attendee. */
  onlineUrl: string;
  /** M77: the owner-uploaded hero image — the event page shows it BIG on top, all details below. */
  imageUrl?: string | null;
  /** M167: the square card image — the cards OUTSIDE the event page (home, agenda list, inbox) show it; absent = the hero. */
  coverUrl?: string | null;
  /**
   * M351 (owner, 2026-12-10: «ارفع صورة عربي وصورة انجليزي»): the English reader's own hero and card pictures; absent or
   * null = the Arabic one is shown. An English hero without an English card picture stands on the cards too.
   */
  imageUrlEn?: string | null;
  coverUrlEn?: string | null;
  mode: AgendaMode;
  /** The attendance fee for accounts WITHOUT an active membership; 0 = بدون رسوم للجميع. */
  feeSar: number;
  /** M182e (owner: «ضيف السعر الاصلي 990 مشطوب … دعم من النادي»): the pre-support list price, shown struck through; 0/absent = none. */
  originalFeeSar?: number;
  /**
   * M107: the attendance fee for ACTIVE members. 0 or absent = included in the membership.
   * Whoever should attend without paying gets a 100% discount code — never a free price tag.
   */
  memberFeeSar?: number;
  /** M107: the unified interest keys this event suits — targets the push and badges the agenda. */
  interests?: string[];
  open: boolean;
  /**
   * M294: the in-person seats. 0 or absent = no limit (the behaviour before M294). Online attendance takes no seat.
   * A full event offers the waiting list in place of the booking.
   */
  seats?: number;
  createdAt: string;
  updatedAt: string;
  /**
   * M191 (owner: «يتفرج علي الورشة لانه مقدرش يحضر … خاصة بالأعضاء فقط»): the workshop's recordings,
   * one Bunny Stream video per part. Only ACTIVE members get playable links (GET …/recordings);
   * everyone else sees the titles and the members-only lock.
   */
  recordings?: AgendaRecording[];
  /** M192 (owner: «اضيف ملف pdf اللي تم عرضه في الملتقى»): the slides, uploaded `/media/` PDFs, members-only like the recordings. */
  files?: AgendaFile[];
  /** M43: the English of the owner's words, written once by AI and editable from the dashboard. */
  en?: AgendaEnglish | null;
  /** False once the owner edited the English himself: automatic retranslation then stops. */
  enAuto?: boolean;
};

export type AgendaRecording = { title: string; videoId: string; /** M192: the dashboard's banner for this part. */ image?: string | null };
export type AgendaFile = { title: string; url: string };

export type AgendaEnglish = { title: string; blurb: string; place: string | null };

export type AgendaEventInput = Omit<AgendaEvent, 'id' | 'createdAt' | 'updatedAt' | 'en' | 'enAuto'>;

export type AgendaRegistration = {
  id: string;
  eventId: string;
  contactId: number;
  name: string;
  phone: string;
  email: string;
  personaLabel: string;
  attendance: AgendaAttendance;
  /** Held an active membership when registering (his attendance carries no fee). */
  member: boolean;
  /** True once confirmed: at once for members and no-fee events, after the webhook for paid ones. */
  paid: boolean;
  paymentId: string | null;
  createdAt: string;
  confirmedAt: string | null;
  /** M107: the ticket secret of a confirmed registration (the QR encodes it); older rows get one lazily. */
  passCode?: string | null;
  /** M107: the day-before reminder went out. */
  remindedAt?: string | null;
  /** M107: the discount code applied at registration, for the dashboard list. */
  discountCode?: string | null;
  /** M107: what this attendee actually paid (after any code), SAR. */
  amountSar?: number;
  /** M138: the app language at registration — the member's mails follow it. */
  lang?: AppLang;
  /** M294: when this row's checkout (or its confirmation) began; while not confirmed it keeps an in-person seat for AGENDA_PAYMENT_HOLD_MS. */
  payStartedAt?: string | null;
  /** M301: his ticket was verified at the door (the first scan); only such an attendee is asked the question afterwards. */
  attendedAt?: string | null;
  /** M301: the one question about this event went out to him. */
  askedAt?: string | null;
};

/**
 * M301 «دعوة ضيف مع العضو»: a member with a confirmed in-person booking asks to bring one guest. It is a REQUEST:
 * the team approves or declines it from the dashboard. `pending` = under review, `waiting` = approved while the
 * event is full (the guest takes a seat when one frees, after everyone who was already in the line), `approved` =
 * seated, the member holds a guest ticket. The guest has no account and hears nothing from the server.
 */
export type AgendaGuestState = 'pending' | 'waiting' | 'approved' | 'declined' | 'cancelled';
export type AgendaGuest = {
  id: string;
  eventId: string;
  hostId: number;
  hostName: string;
  hostPhone: string;
  name: string;
  phone: string;
  state: AgendaGuestState;
  createdAt: string;
  /** When the team answered (for a `waiting` guest: his place among those waiting for a seat). */
  decidedAt: string | null;
  seatedAt: string | null;
  /** The guest ticket's secret, set when he is seated. */
  passCode: string | null;
  attendedAt: string | null;
  /** Who ended it: the member withdrew his request, or his own booking was cancelled (the guest goes with it). */
  cancelledBy?: 'member' | 'booking';
};

/** M301: what the app shows the host about his guest. */
export type GuestView = { canInvite: boolean; mine: { id: string; name: string; state: AgendaGuestState } | null };

/** M301: one answer to the question after attending; the text is the optional words of an unhappy attendee. */
export type AgendaAnswer = { eventId: string; contactId: number; name: string; happy: boolean; text: string | null; at: string };
type FeedbackDoc = { closed: string[]; answers: AgendaAnswer[] };

/** M294: one place in the waiting line of a full event. The stored order is the order of arrival. */
export type AgendaWaitEntry = WaitOffer & { id: string; eventId: string; contactId: number; name: string; phone: string; email: string; lang?: AppLang; createdAt: string };

/** M294: a confirmed booking that was cancelled — by the member himself (he paid nothing) or by the team from the dashboard. */
export type AgendaCancelled = AgendaRegistration & { cancelledAt: string; cancelledBy: 'member' | 'team' };

type SeatsDoc = { entries: AgendaWaitEntry[]; cancelled: AgendaCancelled[]; /** M301: the guest requests of every event. */ guests: AgendaGuest[] };

/** M301: a guest request that still stands (the one-guest limit counts these and a declined one). */
const guestLive = (guest: AgendaGuest): boolean => guest.state === 'pending' || guest.state === 'waiting' || guest.state === 'approved';

/** M294: the line of one event as the dashboard lists it. */
export type AdminAgendaWaiting = AgendaWaitEntry & { place: number; state: 'waiting' | 'offered' };

/** M294: a seat limit applies only to an event that has one and is attended in person. */
export const seatLimited = (event: Pick<AgendaEvent, 'seats' | 'mode'>): boolean => (event.seats ?? 0) > 0 && event.mode !== 'online';

/** M294: the instant the event starts (Riyadh): its first day at its time, or the start of that day when it has no time. */
export const eventStartMs = (event: Pick<AgendaEvent, 'date' | 'dates' | 'time'>): number => Date.parse(`${eventDays(event)[0] ?? event.date}T${event.time || '00:00'}:00+03:00`);

/** M294: nothing was paid for this confirmed seat (inside the membership, a no-fee event, a 100% code). */
export const paidNothing = (registration: Pick<AgendaRegistration, 'amountSar' | 'paymentId'>): boolean =>
  (registration.amountSar ?? 0) <= 0 && !(registration.paymentId && registration.amountSar === undefined);

/** The days an event runs: the `dates` list of a multi-day workshop, or the single `date`. */
export const eventDays = (event: Pick<AgendaEvent, 'date' | 'dates'>): string[] => (event.dates?.length ? event.dates : [event.date]);
const lastDay = (event: Pick<AgendaEvent, 'date' | 'dates'>): string => eventDays(event).at(-1) ?? event.date;

/** What the viewer sees about one event, with his own registration state folded in. */
export type PublicAgendaEvent = Pick<AgendaEvent, 'id' | 'title' | 'blurb' | 'date' | 'time' | 'endTime' | 'place' | 'mode' | 'feeSar' | 'open'> & {
  /** M70: every day the event runs (always at least the single `date`); an older app ignores it. */
  dates: string[];
  mine: { attendance: AgendaAttendance; paid: boolean } | null;
  /** M294: he may cancel his confirmed booking himself (he paid nothing for it and the event has not started). */
  cancellable: boolean;
  /** M294: the in-person seats are taken for THIS viewer (online attendance, where the event has it, stays open). */
  full: boolean;
  /** M294: his place in the waiting line, or the seat held for him; null = not in line. */
  waitlist: WaitlistView | null;
  /** True when THIS viewer would pay the fee (signed-in, no active membership, fee > 0). */
  mustPay: boolean;
  /** Only for a confirmed online attendee. */
  onlineUrl: string | null;
  /** M77: the big hero image on top of the event page (null = none uploaded). */
  imageUrl: string | null;
  /** M167: the square card image (null = the app falls back to the hero). */
  coverUrl: string | null;
  /** M77: the event's last day has passed — the app keeps it listed, faded. */
  past: boolean;
  /** M182e: the struck-through list price (club support covers the difference); 0 = none to show. */
  originalFeeSar: number;
  /** M107: the member price (0 = ضمن العضوية), what THIS viewer pays, and what the membership saves. */
  memberFeeSar: number;
  myFeeSar: number;
  savingsSar: number;
  /** M107: the unified interest keys this event suits (the app badges the matching ones). */
  interests: string[];
  /** M191: the recordings' titles for everyone; the videos themselves only through the members-only endpoint. */
  recordings: { title: string; image?: string }[];
  /** M192: the slides' titles; the files themselves only through the members-only endpoint. */
  files: { title: string }[];
  /** M301: may he invite a guest, and the request he already made. */
  guest: GuestView;
  /** M301: `ask` while the question after attending waits for his answer. */
  feedback: 'ask' | null;
};

export type AdminAgendaEvent = AgendaEvent & { counts: { hq: number; online: number; confirmed: number; awaitingPayment: number; /** M294: in the waiting line (a held seat included). */ waiting: number; /** M301: guest requests waiting for the team's answer. */ guestRequests: number } };

type Deps = {
  kv: KV;
  notifier: Notifier;
  push: PushService;
  payments: PaymentsService;
  discounts?: DiscountsService;
  interests?: InterestsService;
  onChange?: () => void;
  notices?: MemberNotices;
  whatsapp?: WhatsappService;
  /** M301: an unhappy attendee's words go to the management the way «راسل الإدارة» does (his thread, the dashboard row, the mail). */
  tellManagement?: (me: Me, text: string) => Promise<unknown>;
};

const ATTENDANCE_LABEL: Record<AgendaAttendance, string> = { hq: 'حضوري في المقر', online: 'أونلاين' };
const TICKET_PREFIX = 'VCEV';
const REMINDER_SWEEP_MS = 30 * 60_000;

export type TicketState = 'upcoming' | 'active' | 'expired';

/** The confirmed attendee's ticket, laid out like the HQ pass: the event, the holder and the QR. */
export type AgendaTicket = {
  event: Pick<AgendaEvent, 'id' | 'title' | 'date' | 'time' | 'endTime' | 'place'> & { dates: string[] };
  name: string;
  attendance: AgendaAttendance;
  attendanceLabel: string;
  code: string;
  qr: string;
  state: TicketState;
  /** M301: on a guest ticket, the member who invited him. */
  guestOf?: string;
};

/** What this viewer pays for an event: the member price with an active membership, else the list fee. */
export function feeFor(event: Pick<AgendaEvent, 'feeSar' | 'memberFeeSar'>, member: boolean): number {
  return member ? (event.memberFeeSar ?? 0) : event.feeSar;
}

/**
 * M351: an event's hero and card pictures as one language reads them. English = the English one where the owner gave
 * it, else the Arabic; an English hero with no English card picture leaves the card to the hero (`coverUrl: null`), so
 * an Arabic-lettered square never sits on an English card.
 */
export function localPictures(event: Pick<AgendaEventInput, 'imageUrl' | 'coverUrl' | 'imageUrlEn' | 'coverUrlEn'>, lang: 'ar' | 'en'): { imageUrl: string | null; coverUrl: string | null } {
  if (lang !== 'en' || (!event.imageUrlEn && !event.coverUrlEn)) return { imageUrl: event.imageUrl || null, coverUrl: event.coverUrl || null };
  return { imageUrl: event.imageUrlEn || event.imageUrl || null, coverUrl: event.coverUrlEn || (event.imageUrlEn ? null : event.coverUrl || null) };
}

export class AgendaService {
  private eventsChain: Promise<unknown> = Promise.resolve();
  private privateCache: Promise<{ videoIds: Set<string>; fileUrls: string[] }> | null = null;
  private regsChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  /**
   * M204: a confirmed booking goes on WhatsApp as a ticket (club_event_ticket); its number is the request number the
   * member sees under «طلباتي», never the entry secret. The receipt e-mail follows `orMail`.
   */
  private ticketNotice(confirmed: AgendaRegistration, event: AgendaEvent, to: Recipient): void {
    const mail = () => this.deps.notices?.received(fromAgenda(confirmed, event), to);
    const whatsapp = this.deps.whatsapp;
    if (!whatsapp?.enabled || !confirmed.phone.trim()) return mail();
    const en = to.lang === 'en';
    const day = en ? englishDay(event.date) : arabicDay(event.date);
    const when = event.time ? (en ? `${day} at ${event.time}` : `${day} الساعة ${event.time}`) : day;
    void whatsapp
      .sendEventTicket({ phone: confirmed.phone, lang: to.lang, event: (en && event.en?.title) || event.title, date: when, ticket: requestNumber(confirmed.id), ref: `ticket:${confirmed.id}`, screen: `agenda/${event.id}` })
      .then((result) => whatsapp.orMail('event_ticket', result, mail));
  }

  private async loadEvents(): Promise<AgendaEvent[]> {
    return (await this.deps.kv.get<{ events: AgendaEvent[] }>(AGENDA_EVENTS_KEY))?.events ?? [];
  }

  private mutateEvents<T>(change: (events: AgendaEvent[]) => T): Promise<T> {
    const run = this.eventsChain.then(async () => {
      const events = await this.loadEvents();
      const result = change(events);
      events.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      await this.deps.kv.set(AGENDA_EVENTS_KEY, { events: events.slice(0, MAX_EVENTS) });
      this.privateCache = null;
      this.deps.onChange?.();
      return result;
    });
    this.eventsChain = run.catch(() => undefined);
    return run;
  }

  private async loadRegs(): Promise<AgendaRegistration[]> {
    return (await this.deps.kv.get<{ registrations: AgendaRegistration[] }>(AGENDA_REGISTRATIONS_KEY))?.registrations ?? [];
  }

  private mutateRegs<T>(change: (registrations: AgendaRegistration[]) => T): Promise<T> {
    const run = this.regsChain.then(async () => {
      const registrations = await this.loadRegs();
      const result = change(registrations);
      await this.deps.kv.set(AGENDA_REGISTRATIONS_KEY, { registrations: registrations.slice(-MAX_REGISTRATIONS) });
      return result;
    });
    this.regsChain = run.catch(() => undefined);
    return run;
  }

  // ── M294: seats and the waiting line ────────────────────────────────────────

  private async loadSeats(): Promise<SeatsDoc> {
    const stored = await this.deps.kv.get<Partial<SeatsDoc>>(AGENDA_SEATS_KEY);
    return { entries: stored?.entries ?? [], cancelled: stored?.cancelled ?? [], guests: stored?.guests ?? [] };
  }

  /**
   * The registrations and the lines change together, on the registrations' own write chain: a seat is counted and
   * taken in one step, so two people never get the last one. The seats document is written only when it changed.
   */
  private mutateSeats<T>(change: (registrations: AgendaRegistration[], seats: SeatsDoc) => T): Promise<T> {
    const run = this.regsChain.then(async () => {
      const [registrations, seats] = await Promise.all([this.loadRegs(), this.loadSeats()]);
      const before = JSON.stringify(seats);
      const result = change(registrations, seats);
      await this.deps.kv.set(AGENDA_REGISTRATIONS_KEY, { registrations: registrations.slice(-MAX_REGISTRATIONS) });
      const kept: SeatsDoc = { entries: seats.entries, cancelled: seats.cancelled.slice(-MAX_CANCELLED), guests: seats.guests.slice(-MAX_GUESTS) };
      if (JSON.stringify(kept) !== before) await this.deps.kv.set(AGENDA_SEATS_KEY, kept);
      return result;
    });
    this.regsChain = run.catch(() => undefined);
    return run;
  }

  /**
   * Who holds an in-person seat of this event right now: the confirmed attendees, the rows whose checkout is in
   * progress, and the line (a hold that ran out counts for nothing and leaves at the next sweep).
   */
  private static seatsOf(
    event: AgendaEvent,
    registrations: AgendaRegistration[],
    entries: AgendaWaitEntry[],
    now: number,
    guests: AgendaGuest[] = [],
  ): { confirmed: Set<number>; paying: Set<number>; line: AgendaWaitEntry[]; /** M301: guests holding a seat. */ guestSeats: number; /** M301: approved guests waiting for a seat, the earliest approval first. */ guestLine: AgendaGuest[] } {
    const rows = registrations.filter((entry) => entry.eventId === event.id && entry.attendance === 'hq');
    const confirmed = new Set(rows.filter((entry) => entry.paid).map((entry) => entry.contactId));
    const paying = new Set(rows.filter((entry) => !entry.paid && entry.payStartedAt && now - Date.parse(entry.payStartedAt) < AGENDA_PAYMENT_HOLD_MS).map((entry) => entry.contactId));
    const line = entries.filter((entry) => entry.eventId === event.id && !holdOver(entry, now) && !confirmed.has(entry.contactId));
    const mine = guests.filter((guest) => guest.eventId === event.id);
    const guestLine = mine.filter((guest) => guest.state === 'waiting').sort((a, b) => (a.decidedAt ?? a.createdAt).localeCompare(b.decidedAt ?? b.createdAt));
    return { confirmed, paying, line, guestSeats: mine.filter((guest) => guest.state === 'approved').length, guestLine };
  }

  /**
   * M301: may this APPROVED guest take a seat now? Under the same rules as everyone: a seat must stay free after the
   * confirmed, the checkouts in progress, the held seats, the seated guests, and everyone who was waiting before
   * the team approved him (the line and the earlier guests). He never jumps the line.
   */
  private static guestCanSeat(event: AgendaEvent, guest: AgendaGuest, registrations: AgendaRegistration[], seats: SeatsDoc, now: number): boolean {
    if (!seatLimited(event)) return true;
    const { confirmed, paying, line, guestSeats, guestLine } = AgendaService.seatsOf(event, registrations, seats.entries, now, seats.guests);
    const since = guest.decidedAt ?? new Date(now).toISOString();
    const ahead = new Set<number>(paying);
    for (const entry of line) if (holdLive(entry, now) || entry.createdAt <= since) ahead.add(entry.contactId);
    for (const id of confirmed) ahead.delete(id);
    const guestsAhead = guestLine.filter((other) => other.id !== guest.id && (other.decidedAt ?? other.createdAt) <= since).length;
    return confirmed.size + guestSeats + ahead.size + guestsAhead < (event.seats ?? 0);
  }

  /** M301: the guest takes his seat: the ticket secret is made here, once. */
  private static seatGuest(guest: AgendaGuest, now: number): void {
    guest.state = 'approved';
    guest.seatedAt = new Date(now).toISOString();
    guest.passCode = guest.passCode ?? AgendaService.ticketCode();
  }

  /**
   * May this viewer take an in-person seat now? Yes when the event has no limit, when a seat is held for him, or
   * when a seat stays free after everyone AHEAD of him: the confirmed, the checkouts in progress, the held seats,
   * and those who joined the line before him (for someone outside the line: the whole line).
   */
  private static canSeat(event: AgendaEvent, contactId: number | null, registrations: AgendaRegistration[], entries: AgendaWaitEntry[], now: number, guests: AgendaGuest[] = []): boolean {
    if (!seatLimited(event)) return true;
    const { confirmed, paying, line, guestSeats, guestLine } = AgendaService.seatsOf(event, registrations, entries, now, guests);
    const mineAt = contactId === null ? -1 : line.findIndex((entry) => entry.contactId === contactId);
    const mine = mineAt >= 0 ? line[mineAt] : undefined;
    if (mine && holdLive(mine, now)) return true;
    const ahead = new Set<number>(paying);
    line.forEach((entry, index) => {
      if (holdLive(entry, now) || mineAt < 0 || index < mineAt) ahead.add(entry.contactId);
    });
    if (contactId !== null) ahead.delete(contactId);
    for (const id of confirmed) ahead.delete(id);
    // M301: a seated guest holds a seat; an approved guest still waiting stands ahead of whoever came after his approval.
    const guestsAhead = guestLine.filter((guest) => !mine || (guest.decidedAt ?? guest.createdAt) <= mine.createdAt).length;
    return confirmed.size + guestSeats + ahead.size + guestsAhead < (event.seats ?? 0);
  }

  /** What the app shows this viewer about the seats of one event. */
  private static seatView(
    event: AgendaEvent,
    mine: AgendaRegistration | null,
    contactId: number | null,
    registrations: AgendaRegistration[],
    entries: AgendaWaitEntry[],
    now: number,
    guests: AgendaGuest[] = [],
  ): { full: boolean; waitlist: WaitlistView | null; cancellable: boolean; guest: GuestView } {
    const cancellable = Boolean(mine?.paid && paidNothing(mine) && eventStartMs(event) > now);
    const guest = AgendaService.guestView(event, mine, contactId, guests, now);
    if (!seatLimited(event) || mine?.paid) return { full: false, waitlist: null, cancellable, guest };
    const { line } = AgendaService.seatsOf(event, registrations, entries, now);
    const entry = contactId === null ? undefined : line.find((candidate) => candidate.contactId === contactId);
    return { full: !AgendaService.canSeat(event, contactId, registrations, entries, now, guests), waitlist: entry ? viewOf(entry, line, now) : null, cancellable, guest };
  }

  /** M301: the host's own guest (the newest request he did not withdraw) and whether «دعوة ضيف» is open to him. */
  private static guestView(event: AgendaEvent, mine: AgendaRegistration | null, contactId: number | null, guests: AgendaGuest[], now: number): GuestView {
    if (contactId === null) return { canInvite: false, mine: null };
    const own = guests.filter((guest) => guest.eventId === event.id && guest.hostId === contactId && guest.state !== 'cancelled');
    const latest = own.at(-1);
    const canInvite = Boolean(mine?.paid && mine.attendance === 'hq' && event.mode !== 'online' && eventStartMs(event) > now && own.length < AGENDA_GUESTS_PER_MEMBER);
    return { canInvite, mine: latest ? { id: latest.id, name: latest.name, state: latest.state } : null };
  }

  async event(id: string): Promise<AgendaEvent | null> {
    return (await this.loadEvents()).find((event) => event.id === id) ?? null;
  }

  private toPublic(
    event: AgendaEvent,
    mine: AgendaRegistration | null,
    me: Me | null,
    lang: 'ar' | 'en' = 'ar',
    past = false,
    seat: { full: boolean; waitlist: WaitlistView | null; cancellable: boolean; guest?: GuestView } = { full: false, waitlist: null, cancellable: false },
    feedback: 'ask' | null = null,
  ): PublicAgendaEvent {
    const { id, date, time, endTime, mode, feeSar, open } = event;
    // M43: the English app reads the stored English (AI once, owner-editable); anything untranslated stays Arabic.
    const en = lang === 'en' ? (event.en ?? null) : null;
    const confirmedOnline = Boolean(mine && mine.paid && mine.attendance === 'online');
    const member = me?.membership.status === 'active';
    const memberFeeSar = event.memberFeeSar ?? 0;
    const myFeeSar = feeFor(event, member === true);
    return {
      id,
      title: en?.title || event.title,
      blurb: en?.blurb || event.blurb,
      date,
      dates: eventDays(event),
      time,
      endTime,
      place: en?.place || event.place,
      mode,
      feeSar,
      // Only an original price ABOVE the fee reads as a real strike-through discount.
      originalFeeSar: event.originalFeeSar && event.originalFeeSar > feeSar ? event.originalFeeSar : 0,
      memberFeeSar,
      myFeeSar,
      // M107 «وفّر بالعضوية»: what the membership shaves off this event for a non-member viewer.
      savingsSar: !member && feeSar > memberFeeSar ? feeSar - memberFeeSar : 0,
      interests: (event.interests ?? []).filter(isInterestKey),
      // A finished event never registers, whatever the stored flag says.
      open: open && !past,
      mine: mine ? { attendance: mine.attendance, paid: mine.paid } : null,
      cancellable: seat.cancellable && !past,
      // M294: a finished event is neither full nor waited for.
      full: seat.full && !past,
      waitlist: past ? null : seat.waitlist,
      mustPay: Boolean(me && myFeeSar > 0),
      onlineUrl: confirmedOnline && event.onlineUrl ? event.onlineUrl : null,
      // M351: the English app reads the English pictures where the owner gave them, else the Arabic ones — in the same keys.
      ...localPictures(event, lang),
      past,
      recordings: (event.recordings ?? []).map((recording) => ({ title: recording.title, ...(recording.image ? { image: recording.image } : {}) })),
      files: (event.files ?? []).map((file) => ({ title: file.title })),
      // M301: a finished event takes no new guest; the request he made stays readable.
      guest: { canInvite: Boolean(seat.guest?.canInvite) && !past, mine: seat.guest?.mine ?? null },
      feedback,
    };
  }

  /** M301: the events whose question still waits for this viewer's answer (asked, not answered). The answers are read only when he was asked. */
  private async openQuestions(me: Me | null, mine: Iterable<AgendaRegistration>): Promise<Set<string>> {
    const asked = [...mine].filter((row) => row.askedAt).map((row) => row.eventId);
    if (!me || asked.length === 0) return new Set();
    const answered = new Set((await this.loadFeedback()).answers.filter((answer) => answer.contactId === me.id).map((answer) => answer.eventId));
    return new Set(asked.filter((eventId) => !answered.has(eventId)));
  }

  /** The upcoming events first (today included, Riyadh time), then every finished one flagged `past`, with the viewer's own state. */
  async forViewer(me: Me | null, lang: 'ar' | 'en' = 'ar', now = Date.now()): Promise<PublicAgendaEvent[]> {
    const today = riyadhDay(now);
    const [events, registrations, seats] = await Promise.all([this.loadEvents(), this.loadRegs(), this.loadSeats()]);
    const mineByEvent = new Map<string, AgendaRegistration>();
    if (me) for (const registration of registrations) if (registration.contactId === me.id) mineByEvent.set(registration.eventId, registration);
    const open = await this.openQuestions(me, mineByEvent.values());
    const publish = (event: AgendaEvent, past: boolean) => {
      const mine = mineByEvent.get(event.id) ?? null;
      return this.toPublic(event, mine, me, lang, past, AgendaService.seatView(event, mine, me?.id ?? null, registrations, seats.entries, now, seats.guests), open.has(event.id) ? 'ask' : null);
    };
    // M70: a workshop stays on the agenda (and open) until its LAST day has passed.
    const upcoming = events.filter((event) => lastDay(event) >= today).map((event) => publish(event, false));
    // M77 (owner, 2026-10-16): «الورش السابقة تفضل موجودة ولكن باهتة» — the most recent first, after the
    // upcoming ones. Owner (2026-10-23): they NEVER leave — everyone should see how many we held.
    const past = events
      .filter((event) => lastDay(event) < today)
      .sort((a, b) => lastDay(b).localeCompare(lastDay(a)))
      .map((event) => publish(event, true));
    return [...upcoming, ...past];
  }

  /** M173: the open events whose last day has not passed (Riyadh), soonest first — the 12-hour nudges rotate through them. */
  async upcomingOpen(now = Date.now()): Promise<AgendaEvent[]> {
    const today = riyadhDay(now);
    return (await this.loadEvents()).filter((event) => event.open && lastDay(event) >= today);
  }

  /** M75: when each currently-listed upcoming event was created — the home badge counts the fresh ones. */
  async createdTimes(now = Date.now()): Promise<string[]> {
    const today = riyadhDay(now);
    return (await this.loadEvents()).filter((event) => lastDay(event) >= today).map((event) => event.createdAt);
  }

  async viewerEvent(id: string, me: Me | null, lang: 'ar' | 'en' = 'ar'): Promise<PublicAgendaEvent | null> {
    const event = await this.event(id);
    if (!event) return null;
    const now = Date.now();
    // M301: the seats document also holds the viewer's guest, so it is read for every signed-in viewer.
    const [registrations, seats] = await Promise.all([this.loadRegs(), seatLimited(event) || me ? this.loadSeats() : null]);
    const mine = me ? (registrations.find((entry) => entry.eventId === id && entry.contactId === me.id) ?? null) : null;
    const open = await this.openQuestions(me, mine ? [mine] : []);
    return this.toPublic(
      event,
      mine,
      me,
      lang,
      lastDay(event) < riyadhDay(now),
      AgendaService.seatView(event, mine, me?.id ?? null, registrations, seats?.entries ?? [], now, seats?.guests ?? []),
      open.has(id) ? 'ask' : null,
    );
  }

  /** M239: events that never got an English version and whose English the owner did not write (enAuto !== false). */
  async missingEnglish(): Promise<AgendaEvent[]> {
    return (await this.loadEvents()).filter((event) => !event.en && event.enAuto !== false);
  }

  /** M43: the English of the event — `auto: false` records the owner's own wording and stops retranslation. */
  async setEnglish(id: string, en: AgendaEnglish | null, auto: boolean): Promise<AgendaEvent | null> {
    return this.mutateEvents((events) => {
      const event = events.find((entry) => entry.id === id);
      if (!event) return null;
      event.en = en;
      event.enAuto = auto;
      return event;
    });
  }

  /** M239: backfill write — inside the events chain, only while the event still has no English, the owner did not write it and the Arabic is the text that was translated. */
  async fillEnglish(id: string, source: { title: string; blurb: string; place: string }, en: AgendaEnglish): Promise<boolean> {
    return this.mutateEvents((events) => {
      const event = events.find((entry) => entry.id === id);
      if (!event || event.en || event.enAuto === false) return false;
      if (event.title !== source.title || event.blurb !== source.blurb || event.place !== source.place) return false;
      event.en = en;
      event.enAuto = true;
      return true;
    });
  }

  private static ticketCode(): string {
    return randomBytes(9).toString('base64url');
  }

  /** M107: what a code does to this viewer's fee, checked before registering («تحقق من الكود»). */
  async previewDiscount(me: Me, eventId: string, code: string, now = Date.now()): Promise<AppliedDiscount> {
    if (!this.deps.discounts) throw new RequestError('not_found', 'كود الخصم غير صحيح', 404);
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    const member = me.membership.status === 'active';
    const fee = feeFor(event, member);
    if (fee <= 0) throw new RequestError('no_fee', 'لا توجد رسوم على حضورك لهذه الفعالية');
    // M182e: the supported price is final — the monthly deal does not stack on it (an admin's own code still may).
    if ((event.originalFeeSar ?? 0) > event.feeSar) {
      const monthly = await this.deps.discounts.activeMonthly(now);
      if (monthly && monthly.code === code.trim().toUpperCase()) {
        throw new RequestError('supported_price', 'هذه الفعالية بسعر مدعوم من النادي — لا يُجمع عليه عرض الشهر');
      }
    }
    // M359: every code is for non-members only — a member's fee is his member price, nothing stacks on it.
    return this.deps.discounts.apply(code, fee, now, member);
  }

  /**
   * ONE tap: a viewer with no fee (member of an event ضمن العضوية, or a no-fee event) is confirmed at
   * once; a 100% code confirms with no checkout; otherwise the registration waits on the payment this
   * call starts. A registration whose payment never finished starts a fresh payment.
   */
  async register(me: Me, eventId: string, attendance: AgendaAttendance, discountCode?: string, lang: AppLang = 'ar', now = Date.now()): Promise<{ registration: AgendaRegistration; payment: PublicPayment | null }> {
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    if (!event.open) throw new RequestError('closed', 'التسجيل في هذه الفعالية مغلق حاليًا', 409);
    if (lastDay(event) < riyadhDay(now)) throw new RequestError('closed', 'هذه الفعالية انتهت', 409);
    if (event.mode !== 'both' && event.mode !== attendance) {
      throw new RequestError('invalid', event.mode === 'hq' ? 'هذه الفعالية حضورية فقط' : 'هذه الفعالية أونلاين فقط', 400);
    }
    const member = me.membership.status === 'active';
    const fee = feeFor(event, member);
    // M182e (owner: «بعد الخصم بالفعل 290 ليه مكتوب 261»): a supported price (originalFeeSar) is final —
    // the automatic monthly deal never stacks on it (older app bundles still send it); an admin's own code still applies.
    // M359 (owner, 2026-12-12): codes belong to non-members. A member's booking leaves the month's code out (app
    // bundles send it on their own) and he pays his member price as it is; any other code is refused below.
    let code = this.deps.discounts ? await this.deps.discounts.codeFor(discountCode, member, now) : discountCode;
    if (code && (event.originalFeeSar ?? 0) > event.feeSar && this.deps.discounts) {
      const monthly = await this.deps.discounts.activeMonthly(now);
      if (monthly && monthly.code === code.trim().toUpperCase()) code = undefined;
    }
    // M107: the code is validated BEFORE the registration is touched, so a bad code changes nothing.
    const discount = code && fee > 0 && this.deps.discounts ? await this.deps.discounts.apply(code, fee, now, member) : undefined;
    const due = discount ? discount.amountAfter : fee;
    const stamp = new Date(now).toISOString();

    // M294: an in-person seat of a limited event is counted and taken in this one step (the row holds it while it confirms or pays).
    const seated = seatLimited(event) && attendance === 'hq';
    const existing = await this.mutateSeats((registrations, seats) => {
      const mine = registrations.find((entry) => entry.eventId === eventId && entry.contactId === me.id);
      if (mine?.paid) throw new RequestError('already_registered', 'سجّلنا حضورك في هذه الفعالية من قبل', 409);
      if (seated && !AgendaService.canSeat(event, me.id, registrations, seats.entries, now, seats.guests)) throw new RequestError('full', AGENDA_FULL_TEXT, 409);
      if (mine) {
        // An unfinished payment: the member may switch the attendance and gets a fresh checkout below.
        mine.attendance = attendance;
        mine.member = member;
        mine.payStartedAt = seated ? stamp : null;
        return mine;
      }
      const created: AgendaRegistration = {
        id: randomUUID(),
        eventId,
        contactId: me.id,
        name: me.name,
        phone: me.phone,
        email: me.email,
        personaLabel: me.personaLabel,
        attendance,
        member,
        paid: false,
        paymentId: null,
        createdAt: stamp,
        confirmedAt: null,
        lang,
        payStartedAt: seated ? stamp : null,
      };
      registrations.push(created);
      return created;
    });

    const confirm = (paymentId: string | null) =>
      this.mutateSeats((registrations, seats) => {
        const mine = registrations.find((entry) => entry.id === existing.id);
        if (!mine) throw new RequestError('not_found', 'التسجيل غير موجود', 404);
        mine.paid = true;
        mine.paymentId = paymentId;
        mine.confirmedAt = stamp;
        mine.passCode = mine.passCode ?? AgendaService.ticketCode();
        mine.discountCode = discount?.code ?? null;
        mine.amountSar = due;
        // M294: a confirmed attendee leaves the line (his held seat became his booking).
        seats.entries = seats.entries.filter((entry) => !(entry.eventId === eventId && entry.contactId === me.id));
        return mine;
      });

    if (fee <= 0) {
      const confirmed = await confirm(null);
      this.deps.notifier.agendaRegistered(confirmed, event);
      this.ticketNotice(confirmed, event, { email: me.email, contactEmail: me.contactEmail, name: me.name, lang });
      return { registration: confirmed, payment: null };
    }

    const payment = await this.deps.payments
      .startAgenda(me, {
        eventId,
        eventTitle: event.title,
        attendanceLabel: ATTENDANCE_LABEL[attendance],
        amountSar: due,
        memberPrice: member,
        discount,
        lang,
      })
      .catch(async (error: unknown) => {
        // M294: a checkout that never opened holds no seat.
        if (seated) {
          await this.mutateRegs((registrations) => {
            const mine = registrations.find((entry) => entry.id === existing.id);
            if (mine && !mine.paid) mine.payStartedAt = null;
          });
        }
        throw error;
      });
    if (payment.status === 'paid') {
      // A 100% code settled at zero on the spot (the payments push already told the member).
      const confirmed = await confirm(payment.id);
      this.deps.notifier.agendaRegistered(confirmed, event);
      this.ticketNotice(confirmed, event, { email: me.email, contactEmail: me.contactEmail, name: me.name, lang });
      return { registration: confirmed, payment };
    }
    const pending = await this.mutateRegs((registrations) => {
      const mine = registrations.find((entry) => entry.id === existing.id);
      if (!mine) throw new RequestError('not_found', 'التسجيل غير موجود', 404);
      mine.paymentId = payment.id;
      mine.discountCode = discount?.code ?? null;
      mine.amountSar = due;
      return mine;
    });
    return { registration: pending, payment };
  }

  /** Hears every settled payment; an agenda fee that was paid confirms its registration (rule 5). */
  paymentSettled(payment: Payment): void {
    if (!payment.serviceKey.startsWith('agenda:') || payment.status !== 'paid') return;
    void (async () => {
      const confirmed = await this.mutateSeats((registrations, seats) => {
        const mine = registrations.find((entry) => entry.paymentId === payment.id);
        if (!mine || mine.paid) return null;
        mine.paid = true;
        mine.confirmedAt = new Date().toISOString();
        mine.passCode = mine.passCode ?? AgendaService.ticketCode();
        // M294: a paid attendee leaves the line. A payment that settles after its hold ran out is still confirmed (rule 5).
        seats.entries = seats.entries.filter((entry) => !(entry.eventId === mine.eventId && entry.contactId === mine.contactId));
        return mine;
      });
      if (!confirmed) return;
      const event = await this.event(confirmed.eventId);
      if (event) {
        this.deps.notifier.agendaRegistered(confirmed, event);
        this.ticketNotice(confirmed, event, { email: confirmed.email, name: confirmed.name, lang: confirmed.lang });
        this.deps.push.agendaConfirmed(confirmed.contactId, event.title, event.id, event.en?.title ?? null);
      }
    })();
  }

  // ── M294: the waiting line, the member's own cancel, the team's removal ─────

  /** «انضم لقائمة الانتظار»: only while the in-person seats are taken for this viewer; a second tap answers the same place. */
  async joinWaitlist(me: Me, eventId: string, lang: AppLang = 'ar', now = Date.now()): Promise<WaitlistView> {
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    if (!event.open) throw new RequestError('closed', 'التسجيل في هذه الفعالية مغلق حاليًا', 409);
    if (lastDay(event) < riyadhDay(now)) throw new RequestError('closed', 'هذه الفعالية انتهت', 409);
    if (!seatLimited(event)) throw new RequestError('not_full', 'يوجد مقعد متاح الآن، سجّل حضورك مباشرة', 409);
    if (eventStartMs(event) <= now) throw new RequestError('closed', 'بدأت هذه الفعالية، ولم تعد قائمة الانتظار متاحة', 409);
    return this.mutateSeats((registrations, seats) => {
      if (registrations.some((entry) => entry.eventId === eventId && entry.contactId === me.id && entry.paid)) {
        throw new RequestError('already_registered', 'سجّلنا حضورك في هذه الفعالية من قبل', 409);
      }
      // A hold that ran out is gone: joining again starts at the end of the line.
      seats.entries = seats.entries.filter((entry) => !(entry.eventId === eventId && entry.contactId === me.id && holdOver(entry, now)));
      let mine = seats.entries.find((entry) => entry.eventId === eventId && entry.contactId === me.id);
      if (!mine) {
        if (AgendaService.canSeat(event, me.id, registrations, seats.entries, now, seats.guests)) throw new RequestError('not_full', 'يوجد مقعد متاح الآن، سجّل حضورك مباشرة', 409);
        mine = { id: randomUUID(), eventId, contactId: me.id, name: me.name, phone: me.phone, email: me.email, lang, createdAt: new Date(now).toISOString(), offeredAt: null, holdUntil: null };
        seats.entries.push(mine);
      }
      return viewOf(mine, AgendaService.seatsOf(event, registrations, seats.entries, now).line, now);
    });
  }

  /** «غادر القائمة»: a held seat left this way goes to the next in line at the next sweep. */
  async leaveWaitlist(contactId: number, eventId: string): Promise<boolean> {
    return this.mutateSeats((_registrations, seats) => {
      const before = seats.entries.length;
      seats.entries = seats.entries.filter((entry) => !(entry.eventId === eventId && entry.contactId === contactId));
      return seats.entries.length < before;
    });
  }

  /** A confirmed booking leaves the registrations and is kept in the cancelled list (the dashboard and «طلباتي» read it). */
  private static cancelRow(registrations: AgendaRegistration[], seats: SeatsDoc, row: AgendaRegistration, by: 'member' | 'team', now: number): AgendaCancelled {
    registrations.splice(registrations.indexOf(row), 1);
    const cancelled: AgendaCancelled = { ...row, cancelledAt: new Date(now).toISOString(), cancelledBy: by };
    seats.cancelled.push(cancelled);
    // M301: his guest goes with his booking (a request still under review included); the guest's seat frees with it.
    for (const guest of seats.guests) {
      if (guest.eventId !== row.eventId || guest.hostId !== row.contactId || !guestLive(guest)) continue;
      guest.state = 'cancelled';
      guest.cancelledBy = 'booking';
      guest.decidedAt = cancelled.cancelledAt;
    }
    return cancelled;
  }

  /**
   * The member cancels his own booking: only a confirmed seat he paid nothing for (inside the membership, a no-fee
   * event, a 100% code) and only before the event starts. A paid seat is cancelled by the team; no money moves here.
   */
  async cancel(contactId: number, eventId: string, now = Date.now()): Promise<void> {
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    await this.mutateSeats((registrations, seats) => {
      const mine = registrations.find((entry) => entry.eventId === eventId && entry.contactId === contactId);
      if (!mine || !mine.paid) throw new RequestError('not_confirmed', 'لا يوجد حجز مؤكد لك في هذه الفعالية', 404);
      if (!paidNothing(mine)) throw new RequestError('paid_booking', 'هذا الحجز مدفوع، ويُلغى عن طريق إدارة النادي', 409);
      if (eventStartMs(event) <= now) throw new RequestError('started', 'بدأت الفعالية، ولا يمكن إلغاء الحجز الآن', 409);
      AgendaService.cancelRow(registrations, seats, mine, 'member', now);
    });
  }

  /** The team removes a confirmed booking from the dashboard (a paid one included; any refund is handled outside the app). The member hears one app notification. */
  async adminRemoveRegistration(eventId: string, registrationId: string, now = Date.now()): Promise<AgendaCancelled> {
    const event = await this.event(eventId);
    const cancelled = await this.mutateSeats((registrations, seats) => {
      const row = registrations.find((entry) => entry.id === registrationId && entry.eventId === eventId);
      if (!row) throw new RequestError('not_found', 'التسجيل غير موجود', 404);
      if (!row.paid) throw new RequestError('not_confirmed', 'هذا التسجيل لم يكتمل دفعه ولا يحجز مقعدًا', 409);
      return AgendaService.cancelRow(registrations, seats, row, 'team', now);
    });
    this.deps.push.requestChanged(fromAgenda(cancelled, event));
    return cancelled;
  }

  /** The team takes one person out of the line. */
  async adminRemoveWaiting(eventId: string, entryId: string): Promise<boolean> {
    return this.mutateSeats((_registrations, seats) => {
      const before = seats.entries.length;
      seats.entries = seats.entries.filter((entry) => !(entry.id === entryId && entry.eventId === eventId));
      return seats.entries.length < before;
    });
  }

  /** The dashboard's view of one event's seats: the line in order, the cancelled bookings, and the seats taken. */
  async adminSeats(
    eventId: string,
    now = Date.now(),
  ): Promise<{
    waitlist: AdminAgendaWaiting[];
    cancelled: AgendaCancelled[];
    seats: { limit: number; taken: number };
    /** M301: every guest request of this event, the newest first (the secret of a guest ticket never leaves the server). */
    guests: Omit<AgendaGuest, 'passCode'>[];
    /** M301: the answers to the question after attending, as two figures. */
    feedback: { asked: number; happy: number; unhappy: number };
  }> {
    const [event, registrations, seats, answers] = await Promise.all([this.event(eventId), this.loadRegs(), this.loadSeats(), this.loadFeedback()]);
    const cancelled = seats.cancelled.filter((entry) => entry.eventId === eventId).sort((a, b) => b.cancelledAt.localeCompare(a.cancelledAt));
    const guests = seats.guests
      .filter((guest) => guest.eventId === eventId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ passCode: _secret, ...guest }) => guest);
    const mine = answers.answers.filter((answer) => answer.eventId === eventId);
    const feedback = {
      asked: registrations.filter((row) => row.eventId === eventId && row.askedAt).length,
      happy: mine.filter((answer) => answer.happy).length,
      unhappy: mine.filter((answer) => !answer.happy).length,
    };
    if (!event) return { waitlist: [], cancelled, seats: { limit: 0, taken: 0 }, guests, feedback };
    const { confirmed, paying, line, guestSeats } = AgendaService.seatsOf(event, registrations, seats.entries, now, seats.guests);
    const held = new Set<number>(paying);
    for (const entry of line) if (holdLive(entry, now)) held.add(entry.contactId);
    return {
      waitlist: line.map((entry) => ({ ...entry, place: viewOf(entry, line, now).place, state: viewOf(entry, line, now).state })),
      cancelled,
      seats: { limit: seatLimited(event) ? (event.seats ?? 0) : 0, taken: confirmed.size + held.size + guestSeats },
      guests,
      feedback,
    };
  }

  /**
   * The sweep the server runs every minute (and the tests drive with their own `now`): holds that ran out leave the
   * line; then, between 08:00 and 22:00 Riyadh, every free in-person seat is offered to the first still waiting —
   * ONE notification each, the entry turning «offered» inside the write lock, so a second tick never repeats it.
   * A line is dropped without a word once its event has started or is gone. Nothing here reads old registrations
   * for people to notify: only someone who joined a line can ever hear from it.
   */
  async sweepWaitlist(now = Date.now()): Promise<WaitlistSweep> {
    const stored = await this.loadSeats();
    if (stored.entries.length === 0 && !stored.guests.some((guest) => guest.state === 'waiting')) return { offered: [], expired: [] };
    const events = new Map((await this.loadEvents()).map((event) => [event.id, event]));
    const mayOffer = offersOpen(now);
    const outcome = await this.mutateSeats((registrations, seats) => {
      const expired: string[] = [];
      const offers: { entry: AgendaWaitEntry; event: AgendaEvent }[] = [];
      const seatedGuests: { guest: AgendaGuest; event: AgendaEvent }[] = [];
      seats.entries = seats.entries.filter((entry) => {
        const event = events.get(entry.eventId);
        if (!event || eventStartMs(event) <= now) return false;
        if (holdOver(entry, now)) {
          expired.push(entry.id);
          return false;
        }
        return !registrations.some((row) => row.eventId === entry.eventId && row.contactId === entry.contactId && row.paid);
      });
      if (!mayOffer) return { expired, offers, seatedGuests };
      for (const event of events.values()) {
        const guestsWaiting = eventStartMs(event) > now && seats.guests.some((guest) => guest.eventId === event.id && guest.state === 'waiting');
        if (!event.open || (!guestsWaiting && !seats.entries.some((entry) => entry.eventId === event.id))) continue;
        const { confirmed, paying, line, guestSeats, guestLine } = AgendaService.seatsOf(event, registrations, seats.entries, now, seats.guests);
        const held = new Set<number>(paying);
        for (const entry of line) if (holdLive(entry, now)) held.add(entry.contactId);
        // An event whose limit was removed has room for the whole line.
        let free = seatLimited(event) ? (event.seats ?? 0) - confirmed.size - held.size - guestSeats : line.length + guestLine.length;
        // M301: one queue — the line and the approved guests still waiting, each at the moment he started waiting
        // (a guest: when the team approved him). A tie goes to the line.
        const queue: { at: string; entry?: AgendaWaitEntry; guest?: AgendaGuest }[] = [
          ...line.map((entry) => ({ at: entry.createdAt, entry })),
          ...(guestsWaiting ? guestLine.map((guest) => ({ at: guest.decidedAt ?? guest.createdAt, guest })) : []),
        ].sort((a, b) => a.at.localeCompare(b.at));
        for (const { entry, guest } of queue) {
          if (free <= 0) break;
          if (guest) {
            // The guest has no account and no checkout: the freed seat is his at once, and his host is told.
            AgendaService.seatGuest(guest, now);
            seatedGuests.push({ guest: { ...guest }, event });
            free -= 1;
            continue;
          }
          // Someone already in a checkout holds his seat through it; he needs no second offer.
          if (!entry || entry.holdUntil !== null || held.has(entry.contactId)) continue;
          entry.offeredAt = new Date(now).toISOString();
          entry.holdUntil = new Date(Math.min(now + WAITLIST_HOLD_MS, eventStartMs(event))).toISOString();
          offers.push({ entry: { ...entry }, event });
          free -= 1;
        }
      }
      return { expired, offers, seatedGuests };
    });
    for (const { entry, event } of outcome.offers) this.offerNotice(entry, event);
    for (const { guest, event } of outcome.seatedGuests) this.guestNotice(guest, event);
    return { offered: outcome.offers.map((offer) => offer.entry.id), expired: outcome.expired };
  }

  /** The offer itself: one app notification (no WhatsApp, no mail), each device in its own language, opening the event page. */
  private offerNotice(entry: AgendaWaitEntry, event: AgendaEvent): void {
    const until = riyadhClock(Date.parse(entry.holdUntil ?? ''));
    const titleEn = event.en?.title && !/[؀-ۿ]/.test(event.en.title) ? event.en.title : 'the event you are waiting for';
    const data = { type: 'agenda', screen: `/agenda/${event.id}` };
    // M297: kind `seat_offer` is fixed — a member who silenced «الفعاليات واللقاءات» still hears that his seat is held.
    void this.deps.push
      .notify('seat_offer', entry.contactId, (lang) =>
        lang === 'en'
          ? { title: 'A seat is now available', body: `A seat opened at "${titleEn}" and is held for you until ${englishDay(until.day)} at ${until.time}. Confirm your attendance in the app before then.`, data }
          : { title: 'أصبح مقعدك متاحًا', body: `توفّر مقعد في «${event.title}» وهو محجوز لك حتى ${arabicDay(until.day)} الساعة ${until.time}. أكّد حضورك من التطبيق قبل انتهاء المهلة.`, data },
      )
      .catch(() => undefined);
  }

  // ── M301: a guest with the member ───────────────────────────────────────────

  /**
   * «دعوة ضيف»: only on his own CONFIRMED in-person booking, before the event starts, one guest per event. It is a
   * request: nothing is seated here, and the guest himself hears nothing from the server.
   */
  async requestGuest(me: Me, eventId: string, input: { name: string; phone: string }, now = Date.now()): Promise<GuestView> {
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    if (event.mode === 'online') throw new RequestError('invalid', 'هذه الفعالية أونلاين فقط، ولا تُتاح فيها دعوة الضيوف', 400);
    if (eventStartMs(event) <= now) throw new RequestError('started', 'بدأت الفعالية، ولم تعد دعوة الضيوف متاحة', 409);
    const name = input.name.trim().replace(/\s+/gu, ' ');
    const phone = input.phone.trim();
    const created = await this.mutateSeats((registrations, seats) => {
      const mine = registrations.find((entry) => entry.eventId === eventId && entry.contactId === me.id);
      if (!mine?.paid || mine.attendance !== 'hq') throw new RequestError('not_confirmed', 'دعوة الضيف متاحة بعد تأكيد حضورك الحضوري في هذه الفعالية', 409);
      const own = seats.guests.filter((guest) => guest.eventId === eventId && guest.hostId === me.id && guest.state !== 'cancelled');
      if (own.length >= AGENDA_GUESTS_PER_MEMBER) throw new RequestError('guest_limit', 'يمكنك دعوة ضيف واحد فقط لكل فعالية', 409);
      const guest: AgendaGuest = {
        id: randomUUID(),
        eventId,
        hostId: me.id,
        hostName: me.name,
        hostPhone: me.phone,
        name,
        phone,
        state: 'pending',
        createdAt: new Date(now).toISOString(),
        decidedAt: null,
        seatedAt: null,
        passCode: null,
        attendedAt: null,
      };
      seats.guests.push(guest);
      return guest;
    });
    this.deps.notifier.agendaGuestRequested({ hostName: created.hostName, hostPhone: created.hostPhone, guestName: created.name, guestPhone: created.phone }, event);
    return { canInvite: false, mine: { id: created.id, name: created.name, state: created.state } };
  }

  /** The member takes his request back (a seated guest's seat frees for the line); he may then invite someone else. */
  async withdrawGuest(contactId: number, eventId: string, now = Date.now()): Promise<boolean> {
    const event = await this.event(eventId);
    if (event && eventStartMs(event) <= now) throw new RequestError('started', 'بدأت الفعالية، ولا يمكن إلغاء دعوة الضيف الآن', 409);
    return this.mutateSeats((_registrations, seats) => {
      const guest = seats.guests.find((entry) => entry.eventId === eventId && entry.hostId === contactId && guestLive(entry));
      if (!guest) return false;
      guest.state = 'cancelled';
      guest.cancelledBy = 'member';
      guest.decidedAt = new Date(now).toISOString();
      return true;
    });
  }

  /**
   * The team answers from the dashboard. Approval seats the guest when a seat is free for him under the waiting-list
   * rules; on a full event he waits (`waiting`) and the sweep seats him when his turn comes. A decline also takes
   * back an approval already given. The HOST hears one app notification; the guest hears nothing.
   */
  async decideGuest(eventId: string, guestId: string, approve: boolean, now = Date.now()): Promise<Omit<AgendaGuest, 'passCode'>> {
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    const decided = await this.mutateSeats((registrations, seats) => {
      const guest = seats.guests.find((entry) => entry.id === guestId && entry.eventId === eventId);
      if (!guest) throw new RequestError('not_found', 'طلب الضيف غير موجود', 404);
      if (guest.state === 'cancelled') throw new RequestError('guest_cancelled', 'أُلغي هذا الطلب ولم يعد قائمًا', 409);
      if (!approve) {
        if (guest.state === 'declined') return { guest: { ...guest }, changed: false };
        guest.state = 'declined';
        guest.decidedAt = new Date(now).toISOString();
        guest.seatedAt = null;
        return { guest: { ...guest }, changed: true };
      }
      // A second tap on the same answer changes nothing and tells the host nothing.
      if (guest.state === 'approved' || guest.state === 'waiting') return { guest: { ...guest }, changed: false };
      const host = registrations.find((entry) => entry.eventId === eventId && entry.contactId === guest.hostId);
      if (!host?.paid || host.attendance !== 'hq') throw new RequestError('host_not_confirmed', 'العضو صاحب الدعوة ليس له حجز حضوري مؤكد في هذه الفعالية', 409);
      guest.decidedAt = new Date(now).toISOString();
      guest.state = 'waiting';
      if (AgendaService.guestCanSeat(event, guest, registrations, seats, now)) AgendaService.seatGuest(guest, now);
      return { guest: { ...guest }, changed: true };
    });
    if (decided.changed) this.guestNotice(decided.guest, event);
    const { passCode: _secret, ...shown } = decided.guest;
    return shown;
  }

  /** What the host hears about his guest: the ticket is ready, the approval waits for a seat, or the apology. Kind `request`: never silenced. */
  private guestNotice(guest: AgendaGuest, event: AgendaEvent): void {
    const titleEn = event.en?.title && !/[؀-ۿ]/.test(event.en.title) ? event.en.title : 'the event';
    const data = { type: 'agenda', screen: `/agenda/${event.id}` };
    const words: Record<'approved' | 'waiting' | 'declined', { ar: [string, string]; en: [string, string] }> = {
      approved: {
        ar: ['تذكرة ضيفك جاهزة', `تمت الموافقة على حضور ضيفك «${guest.name}» في «${event.title}». تجد تذكرة الضيف بجانب تذكرتك في التطبيق.`],
        en: ['Your guest ticket is ready', `Your guest has been approved for "${titleEn}". The guest ticket is next to your own ticket in the app.`],
      },
      waiting: {
        ar: ['تمت الموافقة على ضيفك', `المقاعد الحضورية في «${event.title}» مكتملة حاليًا، وسيحصل ضيفك «${guest.name}» على مقعده فور توفره.`],
        en: ['Your guest is approved', `The in-person seats at "${titleEn}" are full for now. Your guest will get a seat as soon as one is available.`],
      },
      declined: {
        ar: ['بخصوص دعوة ضيفك', `نعتذر عن عدم إمكانية استقبال ضيفك «${guest.name}» في «${event.title}». حجزك أنت قائم كما هو.`],
        en: ['About your guest invitation', `We are sorry, we cannot host your guest at "${titleEn}". Your own booking stands.`],
      },
    };
    if (guest.state !== 'approved' && guest.state !== 'waiting' && guest.state !== 'declined') return;
    const text = words[guest.state];
    void this.deps.push
      .notify('request', guest.hostId, (lang) => ({ title: text[lang === 'en' ? 'en' : 'ar'][0], body: text[lang === 'en' ? 'en' : 'ar'][1], data }))
      .catch(() => undefined);
  }

  /** «تذكرة ضيف»: the host holds it beside his own ticket; its QR is the guest's own. */
  async guestTicket(contactId: number, eventId: string, now = Date.now()): Promise<AgendaTicket> {
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    const guest = (await this.loadSeats()).guests.find((entry) => entry.eventId === eventId && entry.hostId === contactId && entry.state === 'approved' && entry.passCode);
    if (!guest) throw new RequestError('not_confirmed', 'لا توجد تذكرة ضيف مؤكدة لك في هذه الفعالية', 404);
    const code = `${TICKET_PREFIX}:${guest.id}:${guest.passCode}`;
    const qr = await QRCode.toDataURL(code, { errorCorrectionLevel: 'M', margin: 1, width: 480 });
    return {
      event: { id: event.id, title: event.title, date: event.date, dates: eventDays(event), time: event.time, endTime: event.endTime, place: event.place },
      name: guest.name,
      attendance: 'hq',
      attendanceLabel: ATTENDANCE_LABEL.hq,
      code,
      qr,
      state: this.ticketStateOf(event, now),
      guestOf: guest.hostName,
    };
  }

  // ── M301: one question after attending ──────────────────────────────────────

  private feedbackChain: Promise<unknown> = Promise.resolve();

  private async loadFeedback(): Promise<FeedbackDoc> {
    const stored = await this.deps.kv.get<Partial<FeedbackDoc>>(AGENDA_FEEDBACK_KEY);
    return { closed: stored?.closed ?? [], answers: stored?.answers ?? [] };
  }

  private mutateFeedback<T>(change: (doc: FeedbackDoc) => T): Promise<T> {
    const run = this.feedbackChain.then(async () => {
      const doc = await this.loadFeedback();
      const result = change(doc);
      await this.deps.kv.set(AGENDA_FEEDBACK_KEY, { closed: doc.closed, answers: doc.answers.slice(-MAX_ANSWERS) });
      return result;
    });
    this.feedbackChain = run.catch(() => undefined);
    return run;
  }

  /**
   * The sweep behind the question (the 30-minute reminder timer runs it; the tests drive it with their own `now`).
   * An event is asked about ONCE, on the day after its last day, between 10:00 and 20:00 Riyadh: every attendee whose
   * ticket was verified at the door hears one app notification, marked on his row inside the store's write lock
   * before it leaves. The very first run only marks every event already over as done, so nothing old is ever asked;
   * an event whose day was missed (the server was down through the hours) is passed over, never asked late.
   */
  async sweepFeedback(now = Date.now()): Promise<{ asked: number; events: string[] }> {
    const today = riyadhDay(now);
    const over = (await this.loadEvents()).filter((event) => lastDay(event) < today);
    if ((await this.deps.kv.get(AGENDA_FEEDBACK_KEY)) === null) {
      await this.mutateFeedback((doc) => {
        doc.closed = over.map((event) => event.id);
      });
      return { asked: 0, events: [] };
    }
    const closed = new Set((await this.loadFeedback()).closed);
    const hour = riyadhHour(now);
    const due: AgendaEvent[] = [];
    const passed: string[] = [];
    for (const event of over) {
      if (closed.has(event.id)) continue;
      const askDay = riyadhDay(riyadhDayStart(lastDay(event)) + DAY_MS + DAY_MS / 2);
      if (today === askDay && hour < FEEDBACK_FROM_HOUR) continue;
      if (today === askDay && hour < FEEDBACK_UNTIL_HOUR) due.push(event);
      else passed.push(event.id);
    }
    if (due.length === 0 && passed.length === 0) return { asked: 0, events: [] };
    const dueIds = new Set(due.map((event) => event.id));
    const rows =
      due.length === 0
        ? []
        : await this.mutateRegs((registrations) => {
            const marked: AgendaRegistration[] = [];
            for (const row of registrations) {
              if (!dueIds.has(row.eventId) || !row.paid || !row.attendedAt || row.askedAt) continue;
              row.askedAt = new Date(now).toISOString();
              marked.push({ ...row });
            }
            return marked;
          });
    const known = new Set(over.map((event) => event.id));
    await this.mutateFeedback((doc) => {
      // An event that was deleted leaves the list with its answers' event gone; the list never grows past the events.
      doc.closed = [...new Set([...doc.closed, ...dueIds, ...passed])].filter((id) => known.has(id));
    });
    const byId = new Map(due.map((event) => [event.id, event]));
    for (const row of rows) {
      const event = byId.get(row.eventId);
      if (!event) continue;
      const titleEn = event.en?.title && !/[؀-ۿ]/.test(event.en.title) ? event.en.title : 'the event you attended';
      const data = { type: 'agenda', screen: `/agenda/${event.id}` };
      void this.deps.push
        .notify('events', row.contactId, (lang) =>
          lang === 'en'
            ? { title: 'How was the event?', body: `One quick question about "${titleEn}". Your answer helps us make the next one better.`, data }
            : { title: 'كيف كانت الفعالية؟', body: `سؤال واحد عن «${event.title}»، وإجابتك تساعدنا على تطوير اللقاءات القادمة.`, data },
        )
        .catch(() => undefined);
    }
    return { asked: rows.length, events: [...dueIds] };
  }

  /**
   * The answer: one per attendee per event, and only from someone who was asked. A happy answer is counted (the app
   * then opens the store rating sheet). An unhappy one is counted at the tap; his optional words, sent with it or
   * right after, are added ONCE and reach the management through «راسل الإدارة».
   */
  async answerFeedback(me: Me, eventId: string, happy: boolean, text: string | undefined, now = Date.now()): Promise<{ happy: boolean; text: string | null }> {
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    const row = (await this.loadRegs()).find((entry) => entry.eventId === eventId && entry.contactId === me.id);
    if (!row?.askedAt) throw new RequestError('not_asked', 'لا يوجد سؤال مفتوح لك عن هذه الفعالية', 404);
    const words = (text ?? '').trim().slice(0, FEEDBACK_TEXT_MAX);
    const outcome = await this.mutateFeedback((doc) => {
      const mine = doc.answers.find((answer) => answer.eventId === eventId && answer.contactId === me.id);
      if (!mine) {
        const created: AgendaAnswer = { eventId, contactId: me.id, name: me.name, happy, text: !happy && words ? words : null, at: new Date(now).toISOString() };
        doc.answers.push(created);
        return { answer: created, tell: created.text };
      }
      if (!mine.happy && !happy && !mine.text && words) {
        mine.text = words;
        return { answer: mine, tell: words };
      }
      return { answer: mine, tell: null };
    });
    if (outcome.tell && this.deps.tellManagement) {
      await this.deps.tellManagement(me, `ملاحظة بعد حضور «${event.title}»: ${outcome.tell}`).catch(() => undefined);
    }
    return { happy: outcome.answer.happy, text: outcome.answer.text };
  }

  // ── M107: tickets ───────────────────────────────────────────────────────────

  private ticketStateOf(event: AgendaEvent, now = Date.now()): TicketState {
    const today = riyadhDay(now);
    const days = eventDays(event);
    if (today < (days[0] ?? event.date)) return 'upcoming';
    return today > (days.at(-1) ?? event.date) ? 'expired' : 'active';
  }

  /** The confirmed attendee's ticket: event details plus the QR (a pre-M107 confirmation gets its code here). */
  /** M138: the member's registrations with their events, for «متابعة طلباتي». */
  async mineRegistrations(contactId: number, now = Date.now()): Promise<{ registration: AgendaRegistration | AgendaCancelled; event: AgendaEvent | null; waiting?: WaitlistView }[]> {
    const [registrations, seats, events] = await Promise.all([this.loadRegs(), this.loadSeats(), this.loadEvents()]);
    const eventOf = (id: string) => events.find((event) => event.id === id) ?? null;
    const mine: { registration: AgendaRegistration | AgendaCancelled; event: AgendaEvent | null; waiting?: WaitlistView }[] = registrations
      .filter((entry) => entry.contactId === contactId)
      .map((registration) => ({ registration, event: eventOf(registration.eventId) }));
    // M294: the bookings that were cancelled stay in his timeline, and so does his place in a waiting line.
    for (const registration of seats.cancelled) if (registration.contactId === contactId) mine.push({ registration, event: eventOf(registration.eventId) });
    for (const entry of seats.entries) {
      const event = eventOf(entry.eventId);
      if (entry.contactId !== contactId || !event || holdOver(entry, now) || eventStartMs(event) <= now) continue;
      const { line } = AgendaService.seatsOf(event, registrations, seats.entries, now);
      if (!line.includes(entry)) continue;
      const waiting = viewOf(entry, line, now);
      mine.push({
        registration: { id: entry.id, eventId: entry.eventId, contactId, name: entry.name, phone: entry.phone, email: entry.email, personaLabel: '', attendance: 'hq', member: false, paid: false, paymentId: null, createdAt: entry.createdAt, confirmedAt: entry.offeredAt },
        event,
        waiting,
      });
    }
    return mine;
  }

  async ticket(contactId: number, eventId: string, now = Date.now()): Promise<AgendaTicket> {
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    let mine = (await this.loadRegs()).find((entry) => entry.eventId === eventId && entry.contactId === contactId);
    if (!mine || !mine.paid) throw new RequestError('not_confirmed', 'لم يتأكد حضورك في هذه الفعالية بعد', 404);
    if (!mine.passCode) {
      mine = await this.mutateRegs((registrations) => {
        const row = registrations.find((entry) => entry.id === (mine as AgendaRegistration).id);
        if (!row) throw new RequestError('not_found', 'التسجيل غير موجود', 404);
        row.passCode = row.passCode ?? AgendaService.ticketCode();
        return row;
      });
    }
    const code = `${TICKET_PREFIX}:${mine.id}:${mine.passCode}`;
    const qr = await QRCode.toDataURL(code, { errorCorrectionLevel: 'M', margin: 1, width: 480 });
    return {
      event: { id: event.id, title: event.title, date: event.date, dates: eventDays(event), time: event.time, endTime: event.endTime, place: event.place },
      name: mine.name,
      attendance: mine.attendance,
      attendanceLabel: ATTENDANCE_LABEL[mine.attendance],
      code,
      qr,
      state: this.ticketStateOf(event, now),
    };
  }

  /** Checks a scanned ticket at the door: known code, confirmed registration, and an event day. */
  async verifyTicket(scanned: string, now = Date.now()): Promise<{ valid: boolean; text: string; attendee: { name: string; phone: string; attendance: AgendaAttendance; eventTitle: string; /** M301: on a guest ticket, the member who invited him. */ guestOf?: string } | null }> {
    const parts = scanned.trim().split(':');
    const secret = parts.length === 3 && parts[0] === TICKET_PREFIX ? parts[2] : parts[0];
    const mine = (await this.loadRegs()).find((entry) => entry.passCode && entry.passCode === secret && entry.paid);
    // M301: a guest ticket is its own code; the door reads whose guest he is.
    const guest = mine ? undefined : (await this.loadSeats()).guests.find((entry) => entry.passCode && entry.passCode === secret && entry.state === 'approved');
    if (!mine && !guest) return { valid: false, text: 'تذكرة غير معروفة أو حضور غير مؤكد', attendee: null };
    const event = await this.event((mine ?? guest)?.eventId ?? '');
    if (!event) return { valid: false, text: 'الفعالية غير موجودة', attendee: null };
    const attendee = mine
      ? { name: mine.name, phone: mine.phone, attendance: mine.attendance, eventTitle: event.title }
      : { name: guest?.name ?? '', phone: guest?.phone ?? '', attendance: 'hq' as const, eventTitle: event.title, guestOf: guest?.hostName ?? '' };
    const today = riyadhDay(now);
    const days = eventDays(event);
    if (today < (days[0] ?? event.date)) return { valid: false, text: 'الفعالية لم تبدأ بعد', attendee };
    if (today > (days.at(-1) ?? event.date)) return { valid: false, text: 'انتهت هذه الفعالية', attendee };
    // M301: the first valid scan records the attendance (the question after the event goes only to those who came).
    const stamp = new Date(now).toISOString();
    if (mine && !mine.attendedAt) {
      await this.mutateRegs((registrations) => {
        const row = registrations.find((entry) => entry.id === mine.id);
        if (row && !row.attendedAt) row.attendedAt = stamp;
      });
    } else if (guest && !guest.attendedAt) {
      await this.mutateSeats((_registrations, seats) => {
        const row = seats.guests.find((entry) => entry.id === guest.id);
        if (row && !row.attendedAt) row.attendedAt = stamp;
      });
    }
    return { valid: true, text: guest ? `الدخول مسموح — ضيف العضو ${guest.hostName}` : 'الدخول مسموح', attendee };
  }

  // ── M107: the day-before reminder ───────────────────────────────────────────

  private reminderTimer: NodeJS.Timeout | null = null;

  startReminders(): void {
    if (this.reminderTimer) return;
    this.reminderTimer = setInterval(() => {
      void this.sweepReminders().catch(() => undefined);
      // M301: the question after attending rides the same 30-minute tick (its own hours and its once-only marks are inside).
      void this.sweepFeedback().catch(() => undefined);
    }, REMINDER_SWEEP_MS);
    this.reminderTimer.unref();
  }

  stopReminders(): void {
    if (this.reminderTimer) clearInterval(this.reminderTimer);
    this.reminderTimer = null;
  }

  /** Every confirmed attendee whose event starts tomorrow (Riyadh) hears once. */
  async sweepReminders(now = Date.now()): Promise<number> {
    const tomorrow = riyadhDay(now + 24 * 60 * 60 * 1000);
    const events = (await this.loadEvents()).filter((event) => (eventDays(event)[0] ?? event.date) === tomorrow);
    if (events.length === 0) return 0;
    const byId = new Map(events.map((event) => [event.id, event]));
    const due = await this.mutateRegs((registrations) => {
      const rows: AgendaRegistration[] = [];
      for (const entry of registrations) {
        if (!entry.paid || entry.remindedAt || !byId.has(entry.eventId)) continue;
        entry.remindedAt = new Date(now).toISOString();
        rows.push({ ...entry });
      }
      return rows;
    });
    for (const entry of due) {
      const event = byId.get(entry.eventId);
      if (event) this.deps.push.agendaReminder(entry.contactId, { id: event.id, title: event.title, titleEn: event.en?.title ?? null, date: event.date, time: event.time });
    }
    return due.length;
  }

  // ── dashboard ──────────────────────────────────────────────────────────────

  async adminEvents(): Promise<AdminAgendaEvent[]> {
    const [events, registrations, seats] = await Promise.all([this.loadEvents(), this.loadRegs(), this.loadSeats()]);
    const now = Date.now();
    return events
      .map((event) => {
        const rows = registrations.filter((entry) => entry.eventId === event.id);
        return {
          ...event,
          counts: {
            hq: rows.filter((entry) => entry.paid && entry.attendance === 'hq').length,
            online: rows.filter((entry) => entry.paid && entry.attendance === 'online').length,
            confirmed: rows.filter((entry) => entry.paid).length,
            awaitingPayment: rows.filter((entry) => !entry.paid).length,
            waiting: AgendaService.seatsOf(event, registrations, seats.entries, now).line.length,
            guestRequests: seats.guests.filter((guest) => guest.eventId === event.id && guest.state === 'pending').length,
          },
        };
      })
      .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  }

  /** M70: the day list arrives hand-picked from the dashboard — sorted and deduped here, a single day collapses to `date`, and `date` mirrors the first day. */
  private static normalizeDays<T extends { date?: string; dates?: string[] }>(fields: T): T {
    if (fields.dates === undefined) return fields;
    const days = [...new Set(fields.dates)].sort();
    if (days.length <= 1) return { ...fields, dates: undefined, date: days[0] ?? fields.date };
    return { ...fields, dates: days, date: days[0] };
  }

  /**
   * M191/M192: the recordings' Bunny ids and the slides' URLs — members-only, never through the public
   * `/media/` links. Asked on every media request, so it is kept in memory until an event changes.
   */
  privateMedia(): Promise<{ videoIds: Set<string>; fileUrls: string[] }> {
    this.privateCache ??= this.loadEvents().then((events) => ({
      videoIds: new Set(events.flatMap((event) => (event.recordings ?? []).map((recording) => recording.videoId))),
      fileUrls: events.flatMap((event) => (event.files ?? []).map((file) => file.url)),
    }));
    return this.privateCache;
  }

  async create(input: AgendaEventInput, now = Date.now()): Promise<AgendaEvent> {
    const stamp = new Date(now).toISOString();
    const event: AgendaEvent = { ...AgendaService.normalizeDays(input), id: randomUUID(), createdAt: stamp, updatedAt: stamp };
    await this.mutateEvents((events) => {
      events.push(event);
    });
    return event;
  }

  async update(id: string, patch: Partial<AgendaEventInput>, now = Date.now()): Promise<AgendaEvent | null> {
    return this.mutateEvents((events) => {
      const event = events.find((entry) => entry.id === id);
      if (!event) return null;
      // A single-day edit of a multi-day event keeps the first day in step with the list.
      const fields = AgendaService.normalizeDays({ ...patch, ...(patch.dates === undefined && patch.date !== undefined && event.dates?.length ? { dates: [patch.date, ...event.dates.slice(1)] } : {}) });
      Object.assign(event, fields, { updatedAt: new Date(now).toISOString() });
      return event;
    });
  }

  async remove(id: string): Promise<boolean> {
    const removed = await this.mutateEvents((events) => {
      const index = events.findIndex((entry) => entry.id === id);
      if (index < 0) return false;
      events.splice(index, 1);
      return true;
    });
    if (removed) {
      await this.mutateSeats((registrations, seats) => {
        for (let index = registrations.length - 1; index >= 0; index -= 1) {
          if (registrations[index]?.eventId === id) registrations.splice(index, 1);
        }
        // M294: its waiting line and its cancelled bookings go with it.
        seats.entries = seats.entries.filter((entry) => entry.eventId !== id);
        seats.cancelled = seats.cancelled.filter((entry) => entry.eventId !== id);
        // M301: and its guest requests.
        seats.guests = seats.guests.filter((entry) => entry.eventId !== id);
      });
    }
    return removed;
  }

  async registrations(eventId: string): Promise<AgendaRegistration[]> {
    return (await this.loadRegs()).filter((entry) => entry.eventId === eventId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** «نبّه الأعضاء»: one push to every registered device about this event. */
  async notify(eventId: string): Promise<{ sent: number; failed: number; dropped: number }> {
    const event = await this.event(eventId);
    if (!event) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
    // M70: a multi-day workshop announces its span in words (never a hyphen between two numbers).
    const days = eventDays(event);
    const when = days.length > 1 ? `من ${days[0]} إلى ${days.at(-1)}` : event.date;
    // M239 (owner, 2026-11-14): each device hears its own app language; an untranslated event never leaks Arabic into the English push.
    const data = { type: 'agenda', screen: `/agenda/${event.id}` };
    const whenEn = days.length > 1 ? `from ${englishDay(days[0] ?? event.date)} to ${englishDay(days.at(-1) ?? event.date)}` : englishDay(event.date);
    const titleEn = event.en?.title && !/[؀-ۿ]/.test(event.en.title) ? event.en.title : 'A new workshop at the club';
    const messages = {
      ar: {
        title: 'أجندة النادي 📅',
        body: `${event.title}${when ? ` — ${when}` : ''}${event.time ? ` ${event.time}` : ''}. سجّل حضورك من التطبيق.`,
        data,
      },
      en: {
        title: 'Club Agenda 📅',
        body: `${titleEn}${whenEn ? ` — ${whenEn}` : ''}${event.time ? ` ${event.time}` : ''}. Register from the app.`,
        data,
      },
    };
    // M107: a tagged event reaches the members who picked a matching interest — and everyone who never picked any.
    const tags = (event.interests ?? []).filter(isInterestKey);
    let keep: (contactId: number) => boolean = () => true;
    if (tags.length > 0 && this.deps.interests) {
      const wanted = new Set<number>();
      let savedAny = new Set<number>();
      for (const tag of tags) {
        const sets = await this.deps.interests.contactsFor(tag as InterestKey);
        for (const id of sets.picked) wanted.add(id);
        savedAny = sets.savedAny;
      }
      keep = (contactId) => wanted.has(contactId) || !savedAny.has(contactId);
    }
    const outcome = await this.deps.push.broadcastEach((device) => (keep(device.contactId) ? messages[device.lang === 'en' ? 'en' : 'ar'] : null));
    if (outcome.sent === 0) throw new RequestError('no_devices', 'لا توجد أجهزة مسجلة للإشعارات بعد', 409);
    return outcome;
  }
}
