import { randomUUID } from 'node:crypto';

import { eventStartMs, type AgendaAttendance, type AgendaService, type PublicAgendaEvent } from '../agenda/service.js';
import { RequestError } from '../auth/guard.js';
import type { Me } from '../auth/service.js';
import { errorInEnglish } from '../errorEnglish.js';
import type { AppLang } from '../lang.js';

/**
 * M303 «المستشار ينفّذ بضغطة»: inside the chat the member books an event seat, joins the waiting line of a full
 * event, cancels his own booking, or reads his membership status.
 *
 * The rules this file keeps:
 *  - The model executes nothing and writes no id and no price. It names a turn-local ref (E1, E2 …) from the list
 *    the server showed it in that turn; the server maps the ref back, decides what may be offered to THIS viewer and
 *    writes every word of the reply and of the buttons itself.
 *  - A button that executes carries a random id the server made for this member in this turn. It runs once, through
 *    the SAME service call the event page uses (`register`, `joinWaitlist`, `cancel`), with the same refusals. The
 *    next chat line of that member, or 15 minutes, ends it.
 *  - Nothing that costs money runs from the chat: an event with a fee for this viewer only opens its page, and the
 *    fee is checked again at the tap. The membership card carries no price and no pay link (CLAUDE.md rule 3).
 */

export const ACT_OFFER_TTL_MS = 15 * 60_000;
/** How many events the model is shown in one turn. */
const MAX_LISTED = 12;
/** How many events a «which one?» answer lists. */
const MAX_CHOICES = 4;

export type ActKind = 'event_book' | 'event_waitlist' | 'event_cancel';

/** A button under an advisor reply. Only `run` executes (once, by its id); the others open a screen of the app. */
export type ActButton =
  | { kind: 'run'; id: string; label: string; tone: 'go' | 'stop' }
  | { kind: 'event'; eventId: string; label: string }
  | { kind: 'agenda' | 'contact' | 'membership' | 'requests'; label: string };
export type ActCard = { title: string; lines: string[] };
export type ActAction = { type: 'act'; card: ActCard | null; buttons: ActButton[] };
export type QuickAction = { type: 'quick_replies'; options: string[] };
export type ActOffer = { action: ActAction | QuickAction; reply: string };
/** What a tap answers: the true outcome in the member's language, and what replaces the tapped button. */
export type ActOutcome = { ok: boolean; code: string; reply: string; action: ActAction | null };
/** One event as the model reads it in this turn: a ref, never the event's id, never a fee. */
export type EventRef = { ref: string; event: PublicAgendaEvent };

type Offer = { id: string; contactId: number; kind: ActKind; eventId: string; attendance: AgendaAttendance; title: string; expiresAt: number };

const say = (lang: AppLang, ar: string, en: string): string => (lang === 'en' ? en : ar);
const act = (buttons: ActButton[], card: ActCard | null = null): ActAction => ({ type: 'act', card, buttons });

function dayLabel(date: string, lang: AppLang, year = false): string {
  const [y, m, d] = date.split('-').map(Number);
  const when = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12));
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'ar-SA-u-nu-latn-ca-gregory', { weekday: 'long', day: 'numeric', month: 'long', ...(year ? { year: 'numeric' as const } : {}), timeZone: 'UTC' }).format(when);
}

/** «فعالية «…»، الخميس 3 ديسمبر، الساعة 19:00.» */
function eventLine(event: PublicAgendaEvent, lang: AppLang): string {
  const day = dayLabel(event.dates[0] ?? event.date, lang);
  return lang === 'en' ? `«${event.title}», ${day}${event.time ? `, ${event.time}` : ''}.` : `فعالية «${event.title}»، ${day}${event.time ? `، الساعة ${event.time}` : ''}.`;
}

const bookLine = (title: string, lang: AppLang): string => say(lang, `احجز مقعدي في «${title}»`, `Book my seat in «${title}»`);
const cancelLine = (title: string, lang: AppLang): string => say(lang, `ألغِ حجزي في «${title}»`, `Cancel my booking in «${title}»`);

export class AdvisorActions {
  private readonly offers = new Map<string, Offer>();

  constructor(private readonly deps: { agenda: AgendaService }) {}

  /** A new chat line of this member ends every button he was offered before it (and the ones that ran out of time leave). */
  beginTurn(contactId: number, now = Date.now()): void {
    for (const [id, offer] of this.offers) if (offer.contactId === contactId || offer.expiresAt <= now) this.offers.delete(id);
  }

  private offer(me: Me, kind: ActKind, event: PublicAgendaEvent, attendance: AgendaAttendance, now: number): string {
    const id = randomUUID();
    this.offers.set(id, { id, contactId: me.id, kind, eventId: event.id, attendance, title: event.title, expiresAt: now + ACT_OFFER_TTL_MS });
    return id;
  }

  /** Single use: the offer leaves the moment it is taken. Someone else's id takes nothing and burns nothing. */
  private take(id: string, contactId: number, now: number): Offer | null {
    const offer = this.offers.get(id);
    if (!offer || offer.contactId !== contactId) return null;
    this.offers.delete(id);
    return offer.expiresAt > now ? offer : null;
  }

  /** The events of this turn, soonest first: the ones open for booking and the ones this viewer has booked. */
  async events(me: Me, lang: AppLang, now = Date.now()): Promise<EventRef[]> {
    const listed = (await this.deps.agenda.forViewer(me, lang, now))
      .filter((event) => !event.past && (event.open || event.mine?.paid))
      .sort((a, b) => `${a.dates[0] ?? a.date} ${a.time ?? ''}`.localeCompare(`${b.dates[0] ?? b.date} ${b.time ?? ''}`));
    return listed.slice(0, MAX_LISTED).map((event, index) => ({ ref: `E${index + 1}`, event }));
  }

  private eventButton(event: Pick<PublicAgendaEvent, 'id'>, lang: AppLang): ActButton {
    return { kind: 'event', eventId: event.id, label: say(lang, 'افتح صفحة الفعالية', 'Open the event page') };
  }

  /** «احجز مقعدي»: the event the model named by its ref, or the only one there is; several → the member picks by name. */
  offerBook(me: Me, lang: AppLang, refs: EventRef[], ref: string, attendance: AgendaAttendance | '', now = Date.now()): ActOffer {
    const open = refs.filter(({ event }) => event.open);
    const fresh = open.filter(({ event }) => !event.mine?.paid);
    const event = open.find((entry) => entry.ref === ref)?.event ?? (fresh.length === 1 ? fresh[0]?.event : undefined);
    if (event) return this.bookOffer(me, event, attendance, lang, now);
    if (fresh.length === 0) {
      return {
        reply: open.length ? say(lang, 'حجزك مؤكد في الفعاليات المفتوحة حاليًا.', 'Your booking is confirmed in the events open now.') : say(lang, 'لا توجد فعاليات مفتوحة للحجز الآن.', 'No event is open for booking now.'),
        action: act([{ kind: 'agenda', label: say(lang, 'أجندة النادي', 'Club agenda') }]),
      };
    }
    return { reply: say(lang, 'أي فعالية تقصد؟', 'Which event do you mean?'), action: { type: 'quick_replies', options: fresh.slice(0, MAX_CHOICES).map(({ event: choice }) => bookLine(choice.title, lang)) } };
  }

  /** What may be offered for ONE event to this viewer, as the event page itself would decide it. */
  private bookOffer(me: Me, event: PublicAgendaEvent, asked: AgendaAttendance | '', lang: AppLang, now: number): ActOffer {
    const open = this.eventButton(event, lang);
    const head = eventLine(event, lang);
    if (event.mine?.paid) return { reply: `${head} ${say(lang, 'حجزك فيها مؤكد.', 'Your booking is confirmed.')}`, action: act([open]) };
    // A fee for this viewer (or a checkout he already began): the chat never starts a payment.
    if (event.mustPay || event.mine) {
      return { reply: `${head} ${say(lang, 'لهذه الفعالية رسوم حضور، ويُستكمل حجزها من صفحتها.', 'This event has an attendance fee; the booking is completed on its page.')}`, action: act([open]) };
    }
    const notes: string[] = [];
    let modes: AgendaAttendance[];
    if (event.mode === 'both') modes = asked ? [asked] : ['hq', 'online'];
    else {
      modes = [event.mode];
      if (asked && asked !== event.mode) notes.push(event.mode === 'hq' ? say(lang, 'هذه الفعالية حضورية فقط.', 'This event is in person only.') : say(lang, 'هذه الفعالية أونلاين فقط.', 'This event is online only.'));
    }
    const buttons: ActButton[] = [];
    for (const mode of modes) {
      if (mode === 'hq' && event.full) {
        if (event.waitlist) {
          notes.push(say(lang, `أنت في قائمة الانتظار للحضور في المقر، وترتيبك ${event.waitlist.place}.`, `You are on the waiting list for in-person attendance; your place is ${event.waitlist.place}.`));
          continue;
        }
        notes.push(say(lang, 'اكتملت المقاعد الحضورية، ويمكنك الانضمام إلى قائمة الانتظار.', 'The in-person seats are taken; you can join the waiting list.'));
        buttons.push({ kind: 'run', id: this.offer(me, 'event_waitlist', event, 'hq', now), tone: 'go', label: say(lang, `انضم إلى قائمة الانتظار في «${event.title}»`, `Join the waiting list of «${event.title}»`) });
        continue;
      }
      buttons.push({
        kind: 'run',
        id: this.offer(me, 'event_book', event, mode, now),
        tone: 'go',
        label: mode === 'hq' ? say(lang, `احجز مقعدي حضوريًا في «${event.title}»`, `Book my in-person seat in «${event.title}»`) : say(lang, `احجز حضوري أونلاين في «${event.title}»`, `Book my online attendance of «${event.title}»`),
      });
    }
    if (buttons.length) notes.push(say(lang, 'اضغط الزر للتأكيد.', 'Tap the button to confirm.'));
    return { reply: [head, ...notes].join(' '), action: act([...buttons, open]) };
  }

  /** «ألغِ حجزي»: only what the M294 rule lets him cancel himself; a paid or started booking goes to the team. */
  offerCancel(me: Me, lang: AppLang, refs: EventRef[], ref: string, now = Date.now()): ActOffer {
    const booked = refs.filter(({ event }) => event.mine?.paid);
    if (booked.length === 0) {
      return { reply: say(lang, 'لا يوجد لك حجز مؤكد في فعالية قادمة.', 'You have no confirmed booking in an upcoming event.'), action: act([{ kind: 'requests', label: say(lang, 'متابعة طلباتي', 'My requests') }]) };
    }
    const event = booked.find((entry) => entry.ref === ref)?.event ?? (booked.length === 1 ? booked[0]?.event : undefined);
    if (!event) {
      return { reply: say(lang, 'أي حجز تريد إلغاءه؟', 'Which booking do you want to cancel?'), action: { type: 'quick_replies', options: booked.slice(0, MAX_CHOICES).map(({ event: choice }) => cancelLine(choice.title, lang)) } };
    }
    const head = eventLine(event, lang);
    if (event.cancellable) {
      return {
        reply: `${head} ${say(lang, 'اضغط الزر لتأكيد إلغاء حجزك.', 'Tap the button to confirm cancelling your booking.')}`,
        action: act([{ kind: 'run', id: this.offer(me, 'event_cancel', event, event.mine?.attendance ?? 'hq', now), tone: 'stop', label: cancelLine(event.title, lang) }, this.eventButton(event, lang)]),
      };
    }
    // The agenda's own two refusals, word for word (their English lives in errorEnglish.ts).
    const started = eventStartMs(event) <= now;
    const refusal = started ? 'بدأت الفعالية، ولا يمكن إلغاء الحجز الآن' : 'هذا الحجز مدفوع، ويُلغى عن طريق إدارة النادي';
    const sentence = lang === 'en' ? (errorInEnglish(started ? 'started' : 'paid_booking', refusal) ?? refusal) : `${refusal}.`;
    return { reply: `${head} ${sentence}`, action: act([{ kind: 'contact', label: say(lang, 'راسل الإدارة', 'Message the management') }]) };
  }

  /** «حالة عضويتي»: his own state and end date, and the way to the membership screen. No price, no pay link. */
  membership(me: Me, lang: AppLang): ActOffer {
    const { status, kind, endDate, daysLeft } = me.membership;
    const state = status === 'active' ? say(lang, 'فعّالة', 'Active') : status === 'expired' ? say(lang, 'منتهية', 'Ended') : say(lang, 'غير مفعّلة', 'Not activated');
    const lines = [say(lang, `الحالة: ${state}`, `Status: ${state}`)];
    if (status !== 'unactivated') {
      const name = kind === 'honorary' ? say(lang, 'عضوية شرفية', 'Honorary membership') : kind === 'partner' ? say(lang, 'عضوية شركاء النجاح', 'Success Partners Membership') : say(lang, 'العضوية السنوية', 'Annual membership');
      lines.push(say(lang, `النوع: ${name}`, `Type: ${name}`));
      const day = /^\d{4}-\d{2}-\d{2}/.exec(endDate ?? '')?.[0];
      if (day) lines.push(status === 'active' ? say(lang, `تنتهي في ${dayLabel(day, lang, true)}`, `Ends on ${dayLabel(day, lang, true)}`) : say(lang, `انتهت في ${dayLabel(day, lang, true)}`, `Ended on ${dayLabel(day, lang, true)}`));
      else if (status === 'active' && kind === 'honorary') lines.push(say(lang, 'عضوية مفتوحة بلا تاريخ انتهاء', 'Open membership with no end date'));
      if (status === 'active' && typeof daysLeft === 'number' && daysLeft >= 0) lines.push(say(lang, `الأيام المتبقية: ${daysLeft}`, `Days left: ${daysLeft}`));
    }
    return {
      reply: say(lang, 'هذه حالة عضويتك الآن:', 'Here is your membership status now:'),
      action: act([{ kind: 'membership', label: say(lang, 'صفحة العضوية', 'Membership page') }], { title: say(lang, 'حالة عضويتي', 'My membership status'), lines }),
    };
  }

  /** The tap. Everything is decided again here, by the services themselves; the offer only says which call to make. */
  async run(id: string, me: Me, lang: AppLang, now = Date.now()): Promise<ActOutcome> {
    const offer = this.take(id, me.id, now);
    if (!offer) {
      return { ok: false, code: 'stale_action', reply: say(lang, 'انتهت صلاحية هذا الزر. اطلب من المستشار مرة أخرى.', 'This button is no longer valid. Ask the advisor again.'), action: null };
    }
    const { agenda } = this.deps;
    const title = offer.title;
    const open = this.eventButton({ id: offer.eventId }, lang);
    try {
      if (offer.kind === 'event_cancel') {
        await agenda.cancel(me.id, offer.eventId, now);
        return { ok: true, code: 'cancelled', reply: say(lang, `تم إلغاء حجزك في «${title}».`, `Your booking in «${title}» is cancelled.`), action: act([{ kind: 'requests', label: say(lang, 'متابعة طلباتي', 'My requests') }]) };
      }
      if (offer.kind === 'event_waitlist') {
        const place = (await agenda.joinWaitlist(me, offer.eventId, lang, now)).place;
        return {
          ok: true,
          code: 'waiting',
          reply: say(lang, `انضممت إلى قائمة الانتظار في «${title}»، وترتيبك ${place}. يصلك إشعار عند توفر مقعد.`, `You joined the waiting list of «${title}»; your place is ${place}. A notification reaches you when a seat frees.`),
          action: act([open]),
        };
      }
      // The fee is read again at the tap: the event may have gained one, or his membership may have ended, since the offer.
      const seen = await agenda.viewerEvent(offer.eventId, me, lang);
      if (!seen) throw new RequestError('not_found', 'الفعالية غير موجودة', 404);
      const paid: ActOutcome = { ok: false, code: 'paid_event', reply: say(lang, 'لهذه الفعالية رسوم حضور، ويُستكمل حجزها من صفحتها.', 'This event has an attendance fee; the booking is completed on its page.'), action: act([open]) };
      if (seen.mustPay || (seen.mine && !seen.mine.paid)) return paid;
      const result = await agenda.register(me, offer.eventId, offer.attendance, undefined, lang);
      if (!result.registration.paid) return paid;
      return {
        ok: true,
        code: 'booked',
        reply:
          offer.attendance === 'online'
            ? say(lang, `تم تأكيد حضورك أونلاين في «${title}». تجد رابط الحضور في صفحة الفعالية.`, `Your online attendance of «${title}» is confirmed. The link is on the event page.`)
            : say(lang, `تم تأكيد حجز مقعدك في «${title}». تجد تذكرتك في صفحة الفعالية.`, `Your seat in «${title}» is confirmed. Your ticket is on the event page.`),
        action: act([open]),
      };
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      // The last seat went between the offer and the tap, or a seat freed while he was about to join the line:
      // the reply offers what is true now.
      if (error.code === 'full' || error.code === 'not_full') {
        const seen = await agenda.viewerEvent(offer.eventId, me, lang);
        if (seen && seen.open && !seen.past) {
          const again = this.bookOffer(me, seen, 'hq', lang, now);
          if (again.action.type === 'act') return { ok: false, code: error.code, reply: again.reply, action: again.action };
        }
      }
      const reply = lang === 'en' ? (errorInEnglish(error.code, error.message) ?? error.message) : error.message;
      return { ok: false, code: error.code, reply, action: null };
    }
  }
}
