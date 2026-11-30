import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyBaseLogger } from 'fastify';
import QRCode from 'qrcode';

import { RequestError } from '../auth/guard.js';
import { membershipNumber, PERSONAS, type Me } from '../auth/service.js';
import { interestLabel, isInterestKey, MAX_INTERESTS, type InterestKey } from '../interests/types.js';
import type { AppLang } from '../lang.js';
import type { PushMessage } from '../push/service.js';
import { DAY_MS, riyadhDay } from '../riyadh.js';
import type { KV } from '../store.js';

/**
 * M295 «دليل الأعضاء وطلب التعارف» under the owner's privacy rule (2026-11-29: «سرية تامة… محدش يقدر يوصل للتاني غير
 * برغبته زي شخصية ومسيرة»):
 *  - NOBODY is listed unless he chose to be. A record exists here only for a member who joined, and it is DELETED
 *    the moment he leaves (rule 2: the server keeps no member registry; this is what a member chose to publish).
 *  - A card carries only what he published: name, category and job from his account, his own line, his interests.
 *    No phone, no e-mail, no WhatsApp link, and no id that fetches them — a card travels under a random `id` that
 *    is not the hub contact id and opens nothing but this same card.
 *  - Another member can only send an introduction request. A contact detail passes ONLY after acceptance.
 *    M295b (owner, 2026-11-30: «الرقم يتبعت تلقائي»): at the acceptance each side receives the other's WhatsApp
 *    number by itself — the app says so before he joins, before he asks and before he accepts. The e-mail passes
 *    only when its owner ticked it (off by default). The management is told of every acceptance all the same.
 *  - A decline is silent: the requester keeps reading «بانتظار الرد», and a second request is refused with the same
 *    sentence a waiting one gets.
 * Every answer that leaves this file is built by the functions below from named fields — a stored record is never
 * sent as it is.
 */
export const DIRECTORY_KEY = 'directory:state';
/** How many introduction requests one member may send in a Riyadh day. */
export const DIRECTORY_DAILY_REQUESTS = 5;
export const HEADLINE_MAX = 160;
export const NOTE_MAX = 200;
const MAX_REQUESTS = 5000;
const LIST_MAX = 300;

/** M295b: the one detail a member still chooses — his e-mail, off unless he ticked it. The WhatsApp number passes at an acceptance without a tick. */
export type ShareChoice = { email: boolean };
/** A detail that really passed (after acceptance only). */
export type SharedContact = { whatsapp?: string; email?: string };

type Profile = {
  contactId: number;
  /** The card's public id: random, never the contact id. */
  pid: string;
  /** The QR's opaque token. A new one is drawn when he asks; leaving the directory deletes it with the record. */
  token: string;
  headline: string;
  interests: InterestKey[];
  share: ShareChoice;
  /** From his account, copied when he joins and refreshed whenever he opens the directory himself. */
  name: string;
  persona: string;
  jobTitle: string;
  /** When the membership he joined with ends (ms); null = no end date (honorary). A lapsed member is not shown. */
  memberUntil: number | null;
  joinedAt: string;
  updatedAt: string;
};

type HiddenMark = { contactId: number; by: string; at: string };

export type IntroState = 'pending' | 'accepted' | 'declined';

type IntroRequest = {
  id: string;
  fromId: number;
  toId: number;
  fromName: string;
  fromPersona: string;
  fromJobTitle: string;
  fromCardNumber: string;
  toName: string;
  toPersona: string;
  toJobTitle: string;
  toCardNumber: string;
  note: string;
  /** What passes from the requester IF accepted: his number, and his e-mail when he ticked it. Kept here, shown to the other side only once accepted. */
  fromContact: SharedContact;
  /** What passes from the listed member (his number, his e-mail when ticked); written at the acceptance, never before. */
  toContact: SharedContact | null;
  state: IntroState;
  createdAt: string;
  decidedAt: string | null;
  /** The dashboard's mark: the team made the introduction itself. */
  introducedAt: string | null;
  introducedBy: string | null;
};

type State = { profiles: Profile[]; hidden: HiddenMark[]; requests: IntroRequest[] };

export type PublicCard = {
  id: string;
  name: string;
  persona: string;
  personaLabel: string;
  jobTitle: string;
  headline: string;
  interests: { key: InterestKey; label: string }[];
};

/** How the viewer stands with the member of a card. A declined request reads `sent`, like a waiting one. */
export type CardRelation = 'none' | 'sent' | 'incoming' | 'accepted';
export type CardView = { card: PublicCard; relation: CardRelation; requestId: string | null; contact: SharedContact | null; viaManagement: boolean };

export type RequestView = {
  id: string;
  direction: 'incoming' | 'outgoing';
  state: 'pending' | 'accepted';
  member: { id: string | null; name: string; persona: string; personaLabel: string; jobTitle: string };
  note: string;
  createdAt: string;
  decidedAt: string | null;
  /** After acceptance: what passed from the OTHER side; null before it. */
  contact: SharedContact | null;
  /** Accepted and the other side passed nothing: the management makes the introduction. */
  viaManagement: boolean;
};

export type MyDirectory = {
  /** An active membership is the door to the directory, to listing and to sending requests. */
  eligible: boolean;
  listed: boolean;
  /** The team stopped his card from showing. */
  hidden: boolean;
  account: { name: string; persona: string; personaLabel: string; jobTitle: string };
  /** M295b: his account holds a number proven on WhatsApp, so an acceptance passes it. False = the team introduces him instead. */
  numberPasses: boolean;
  profile: { headline: string; interests: InterestKey[]; share: ShareChoice } | null;
  card: { id: string; url: string; qr: string } | null;
  incoming: number;
  daily: { limit: number; left: number };
};

export type JoinInput = { headline: string; interests: string[]; share: ShareChoice };
export type AskInput = { to: string; note: string; share: ShareChoice };

export type AdminDirectory = {
  members: {
    contactId: number;
    name: string;
    personaLabel: string;
    jobTitle: string;
    headline: string;
    interests: string[];
    share: ShareChoice;
    joinedAt: string;
    visible: boolean;
    lapsed: boolean;
    hidden: boolean;
    hiddenBy: string | null;
    hiddenAt: string | null;
  }[];
  requests: {
    id: string;
    fromId: number;
    fromName: string;
    fromCardNumber: string;
    toId: number;
    toName: string;
    toCardNumber: string;
    note: string;
    state: IntroState;
    createdAt: string;
    decidedAt: string | null;
    fromShared: string[];
    toShared: string[];
    introducedAt: string | null;
    introducedBy: string | null;
  }[];
  dailyLimit: number;
};

/** What the management is mailed at an acceptance (mail/notify.ts). Names and membership numbers; the team opens the rest in the dashboard. */
export type IntroductionAcceptedMail = {
  id: string;
  from: { name: string; cardNumber: string; personaLabel: string; jobTitle: string; shared: string[] };
  to: { name: string; cardNumber: string; personaLabel: string; jobTitle: string; shared: string[] };
  note: string;
};

type Pusher = { sendTo(contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<unknown> };
/** M295b: what the management is mailed when a request is SENT — the two members and the note, no contact detail. */
export type IntroductionRequestedMail = {
  id: string;
  at: string;
  from: { name: string; cardNumber: string; personaLabel: string; jobTitle: string };
  to: { name: string; cardNumber: string; personaLabel: string; jobTitle: string };
  note: string;
};
type MailTeller = { introductionAccepted(mail: IntroductionAcceptedMail): void; introductionRequested(mail: IntroductionRequestedMail): void };

export type DirectoryDeps = {
  kv: KV;
  publicUrl: string;
  push?: Pusher;
  notifier?: MailTeller;
  log?: FastifyBaseLogger;
  /** Tests lower it; production keeps `DIRECTORY_DAILY_REQUESTS`. */
  dailyLimit?: number;
};

const TOKEN_SHAPE = /^[a-f0-9]{32}$/;
export const isCardToken = (value: string): boolean => TOKEN_SHAPE.test(value);
const newToken = (): string => randomBytes(16).toString('hex');

/** «مستثمر — أبحث عن فرص» → «مستثمر»: the category as a card names it. */
export function personaShort(persona: string, lang: AppLang): string {
  const entry = PERSONAS.find((item) => item.key === persona);
  if (!entry) return '';
  return ((lang === 'en' ? entry.labelEn : entry.label).split(' — ')[0] ?? '').trim();
}

/** Arabic and Latin text folded for search: no diacritics, one alef, one ya, lower case. */
export function fold(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

function memberUntilOf(me: Me, now: number): number | null {
  if (me.membership.status !== 'active') return now - 1;
  if (me.membership.kind === 'honorary') return null;
  if (typeof me.membership.daysLeft === 'number') return now + (me.membership.daysLeft + 1) * DAY_MS;
  return null;
}

/**
 * M295b: the number an acceptance passes — the account's own, and only one that is dialable and not known to be
 * unproven on WhatsApp (an unproven number may be somebody else's). '' = nothing passes; the team introduces him.
 */
export function passableNumber(me: Me): string {
  const number = me.phone.replace(/[^\d+]/g, '');
  return me.phoneVerified !== false && number.replace(/\D/g, '').length >= 8 ? number : '';
}

/** What passes from this account at an acceptance, read from it at that moment. An Apple relay address is never passed. */
function contactOf(me: Me, share: ShareChoice): SharedContact {
  const whatsapp = passableNumber(me);
  const email = share.email ? me.contactEmail || (me.emailRelay ? '' : me.email) : '';
  return { ...(whatsapp ? { whatsapp } : {}), ...(email ? { email } : {}) };
}

const sharedNames = (contact: SharedContact | null): string[] => [...(contact?.whatsapp ? ['whatsapp'] : []), ...(contact?.email ? ['email'] : [])];
const hasContact = (contact: SharedContact | null): boolean => Boolean(contact?.whatsapp || contact?.email);

export class DirectoryService {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly dailyLimit: number;

  constructor(private readonly deps: DirectoryDeps) {
    this.dailyLimit = deps.dailyLimit ?? DIRECTORY_DAILY_REQUESTS;
  }

  private async load(): Promise<State> {
    const stored = await this.deps.kv.get<Partial<State>>(DIRECTORY_KEY);
    return { profiles: stored?.profiles ?? [], hidden: stored?.hidden ?? [], requests: stored?.requests ?? [] };
  }

  private mutate<T>(change: (state: State) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const state = await this.load();
      const result = change(state);
      if (state.requests.length > MAX_REQUESTS) {
        // The oldest decided requests leave first; a waiting one is never dropped.
        const keep = new Set([...state.requests].sort((a, b) => (a.state === 'pending' ? 1 : 0) - (b.state === 'pending' ? 1 : 0) || a.createdAt.localeCompare(b.createdAt)).slice(-MAX_REQUESTS).map((entry) => entry.id));
        state.requests = state.requests.filter((entry) => keep.has(entry.id));
      }
      await this.deps.kv.set(DIRECTORY_KEY, state);
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** An active membership is the door: to browse, to be listed and to ask for an introduction. */
  canBrowse(me: Me | null | undefined): me is Me {
    return Boolean(me && me.membership.status === 'active');
  }

  private shown(state: State, profile: Profile, now: number): boolean {
    if (state.hidden.some((mark) => mark.contactId === profile.contactId)) return false;
    return profile.memberUntil === null || profile.memberUntil > now;
  }

  private card(profile: Profile, lang: AppLang): PublicCard {
    return {
      id: profile.pid,
      name: profile.name,
      persona: profile.persona,
      personaLabel: personaShort(profile.persona, lang),
      jobTitle: profile.jobTitle,
      headline: profile.headline,
      interests: profile.interests.map((key) => ({ key, label: interestLabel(key, lang) })),
    };
  }

  /**
   * The member's own card follows his account: called whenever he opens the directory, so a new name, job or
   * category shows without a second form, and a membership that ended takes his card down.
   */
  async sync(me: Me, now = Date.now()): Promise<void> {
    const state = await this.load();
    const mine = state.profiles.find((profile) => profile.contactId === me.id);
    if (!mine) return;
    const until = memberUntilOf(me, now);
    const same = mine.name === me.name && mine.persona === me.persona && mine.jobTitle === me.jobTitle && (mine.memberUntil === null) === (until === null) && Math.abs((mine.memberUntil ?? 0) - (until ?? 0)) < DAY_MS;
    if (same) return;
    await this.mutate((fresh) => {
      const profile = fresh.profiles.find((entry) => entry.contactId === me.id);
      if (!profile) return;
      profile.name = me.name;
      profile.persona = me.persona;
      profile.jobTitle = me.jobTitle;
      profile.memberUntil = until;
    });
  }

  /** The listed members as another member reads them. `viewer` is never in his own list. */
  async browse(viewer: Me, filters: { q?: string; interest?: string; persona?: string }, lang: AppLang, now = Date.now()): Promise<PublicCard[]> {
    const state = await this.load();
    const words = fold(filters.q ?? '').split(' ').filter(Boolean);
    return state.profiles
      .filter((profile) => profile.contactId !== viewer.id && this.shown(state, profile, now))
      .filter((profile) => !filters.persona || profile.persona === filters.persona)
      .filter((profile) => !filters.interest || profile.interests.includes(filters.interest as InterestKey))
      .filter((profile) => {
        if (!words.length) return true;
        const text = fold([profile.name, profile.jobTitle, profile.headline, personaShort(profile.persona, 'ar'), personaShort(profile.persona, 'en'), ...profile.interests.flatMap((key) => [interestLabel(key, 'ar'), interestLabel(key, 'en')])].join(' '));
        return words.every((word) => text.includes(word));
      })
      .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt))
      .slice(0, LIST_MAX)
      .map((profile) => this.card(profile, lang));
  }

  private sentToday(state: State, contactId: number, now: number): number {
    const today = riyadhDay(now);
    return state.requests.filter((entry) => entry.fromId === contactId && riyadhDay(Date.parse(entry.createdAt)) === today).length;
  }

  /** `withQr: false` for the list's header, which shows no code: the picture is drawn only where it is displayed. */
  async mine(me: Me, lang: AppLang, now = Date.now(), withQr = true): Promise<MyDirectory> {
    const state = await this.load();
    const profile = state.profiles.find((entry) => entry.contactId === me.id) ?? null;
    const url = profile ? `${this.deps.publicUrl}/c/${profile.token}` : '';
    return {
      eligible: this.canBrowse(me),
      listed: Boolean(profile),
      hidden: state.hidden.some((mark) => mark.contactId === me.id),
      account: { name: me.name, persona: me.persona, personaLabel: personaShort(me.persona, lang), jobTitle: me.jobTitle },
      numberPasses: Boolean(passableNumber(me)),
      profile: profile ? { headline: profile.headline, interests: profile.interests, share: { email: profile.share.email === true } } : null,
      card: profile ? { id: profile.pid, url, qr: withQr ? await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: 480 }) : '' } : null,
      incoming: state.requests.filter((entry) => entry.toId === me.id && entry.state === 'pending').length,
      daily: { limit: this.dailyLimit, left: Math.max(0, this.dailyLimit - this.sentToday(state, me.id, now)) },
    };
  }

  /** He chooses to appear, or edits what appears. The name, the category and the job are his account's. */
  async join(me: Me, input: JoinInput, now = Date.now()): Promise<void> {
    if (!this.canBrowse(me)) throw new RequestError('membership_required', 'دليل الأعضاء متاح لأصحاب العضوية الفعّالة', 403);
    const interests = [...new Set(input.interests.filter(isInterestKey))].slice(0, MAX_INTERESTS);
    const stamp = new Date(now).toISOString();
    await this.mutate((state) => {
      const existing = state.profiles.find((entry) => entry.contactId === me.id);
      const profile: Profile = existing ?? { contactId: me.id, pid: randomUUID(), token: newToken(), headline: '', interests: [], share: { email: false }, name: '', persona: '', jobTitle: '', memberUntil: null, joinedAt: stamp, updatedAt: stamp };
      profile.headline = input.headline.trim().slice(0, HEADLINE_MAX);
      profile.interests = interests;
      profile.share = { email: input.share.email === true };
      profile.name = me.name;
      profile.persona = me.persona;
      profile.jobTitle = me.jobTitle;
      profile.memberUntil = memberUntilOf(me, now);
      profile.updatedAt = stamp;
      if (!existing) state.profiles.push(profile);
    });
  }

  /** He leaves: the record is deleted, so the card, the search and the QR all end with this write. */
  async leave(contactId: number): Promise<void> {
    await this.mutate((state) => {
      state.profiles = state.profiles.filter((entry) => entry.contactId !== contactId);
    });
  }

  /** A new QR token; the printed or photographed old one opens nothing from now on. */
  async rotateToken(contactId: number): Promise<boolean> {
    return this.mutate((state) => {
      const profile = state.profiles.find((entry) => entry.contactId === contactId);
      if (!profile) return false;
      profile.token = newToken();
      return true;
    });
  }

  private view(state: State, viewer: Me, profile: Profile, lang: AppLang): CardView {
    const card = this.card(profile, lang);
    const sent = state.requests.find((entry) => entry.fromId === viewer.id && entry.toId === profile.contactId);
    // An introduction accepted the other way is what the card tells: a request of his own that was declined in
    // silence (it reads «بانتظار الرد» for good) must not hide the member he was introduced to since.
    const introduced = sent?.state !== 'accepted' && state.requests.some((entry) => entry.fromId === profile.contactId && entry.toId === viewer.id && entry.state === 'accepted');
    if (sent && !introduced) {
      const accepted = sent.state === 'accepted';
      return { card, relation: accepted ? 'accepted' : 'sent', requestId: accepted ? sent.id : null, contact: accepted ? (sent.toContact ?? {}) : null, viaManagement: accepted && !hasContact(sent.toContact) };
    }
    const received = state.requests.find((entry) => entry.fromId === profile.contactId && entry.toId === viewer.id && entry.state !== 'declined');
    if (received?.state === 'accepted') return { card, relation: 'accepted', requestId: received.id, contact: received.fromContact, viaManagement: !hasContact(received.fromContact) };
    if (received) return { card, relation: 'incoming', requestId: received.id, contact: null, viaManagement: false };
    return { card, relation: 'none', requestId: null, contact: null, viaManagement: false };
  }

  /** One card by its public id; null when that member is not shown (left, hidden, lapsed, or never existed). */
  async cardById(viewer: Me, pid: string, lang: AppLang, now = Date.now()): Promise<CardView | null> {
    const state = await this.load();
    const profile = state.profiles.find((entry) => entry.pid === pid);
    if (!profile || profile.contactId === viewer.id || !this.shown(state, profile, now)) return null;
    return this.view(state, viewer, profile, lang);
  }

  /** The card a scanned QR opens. `self` when the member scanned his own. */
  async cardByToken(viewer: Me, token: string, lang: AppLang, now = Date.now()): Promise<CardView | 'self' | null> {
    if (!isCardToken(token)) return null;
    const state = await this.load();
    const profile = state.profiles.find((entry) => entry.token === token);
    if (!profile || !this.shown(state, profile, now)) return null;
    if (profile.contactId === viewer.id) return 'self';
    return this.view(state, viewer, profile, lang);
  }

  /** «طلب تعارف»: one tap, an optional note, and the e-mail tick. His number is kept with the request and shown only if he is accepted. */
  async ask(me: Me, input: AskInput, now = Date.now()): Promise<void> {
    if (!this.canBrowse(me)) throw new RequestError('membership_required', 'طلب التعارف متاح لأصحاب العضوية الفعّالة', 403);
    const outcome = await this.mutate((state) => {
      const target = state.profiles.find((entry) => entry.pid === input.to);
      if (!target || target.contactId === me.id || !this.shown(state, target, now)) throw new RequestError('card_unavailable', 'هذه البطاقة غير متاحة في دليل الأعضاء', 404);
      // One sentence for a waiting request, a declined one and an accepted one: a decline stays silent.
      if (state.requests.some((entry) => entry.fromId === me.id && entry.toId === target.contactId)) throw new RequestError('already_requested', 'سبق أن أرسلت طلب تعارف إلى هذا العضو', 409);
      const reverse = state.requests.find((entry) => entry.fromId === target.contactId && entry.toId === me.id && entry.state !== 'declined');
      if (reverse) throw new RequestError('incoming_request', reverse.state === 'accepted' ? 'التعارف بينكما قائم بالفعل' : 'لديك طلب تعارف من هذا العضو، ويمكنك الرد عليه من «طلبات التعارف»', 409);
      if (this.sentToday(state, me.id, now) >= this.dailyLimit) throw new RequestError('daily_limit', `بلغت الحد اليومي لطلبات التعارف وهو ${this.dailyLimit}. يمكنك إرسال طلبات جديدة غدًا`, 429);
      const request: IntroRequest = {
        id: randomUUID(),
        fromId: me.id,
        toId: target.contactId,
        fromName: me.name,
        fromPersona: me.persona,
        fromJobTitle: me.jobTitle,
        fromCardNumber: me.cardNumber,
        toName: target.name,
        toPersona: target.persona,
        toJobTitle: target.jobTitle,
        toCardNumber: '',
        note: input.note.trim().slice(0, NOTE_MAX),
        fromContact: contactOf(me, input.share),
        toContact: null,
        state: 'pending',
        createdAt: new Date(now).toISOString(),
        decidedAt: null,
        introducedAt: null,
        introducedBy: null,
      };
      state.requests.push(request);
      // The listed member's membership number is the same derived number his card shows (category letter + contact id).
      const mail: IntroductionRequestedMail = {
        id: request.id,
        at: request.createdAt,
        from: { name: request.fromName, cardNumber: request.fromCardNumber, personaLabel: personaShort(request.fromPersona, 'ar'), jobTitle: request.fromJobTitle },
        to: { name: request.toName, cardNumber: membershipNumber({ id: target.contactId, persona: target.persona }), personaLabel: personaShort(request.toPersona, 'ar'), jobTitle: request.toJobTitle },
        note: request.note,
      };
      return { toId: target.contactId, name: me.name, mail };
    });
    // M295b (owner: «عايز إيميل مع كل طلب جديد كمان»): one mail to the team per request that was really sent — a
    // refused one (a repeat, the daily limit, a card that is gone) threw above and reaches neither line.
    this.deps.notifier?.introductionRequested(outcome.mail);
    this.tell(outcome.toId, (lang) =>
      lang === 'en'
        ? { title: 'A new introduction request', body: `${outcome.name} would like to be introduced to you. Open the request to accept or decline.`, data: { type: 'directory', screen: '/directory/requests' }, kind: 'introductions' }
        : { title: 'طلب تعارف جديد', body: `يرغب ${outcome.name} في التعارف معك. افتح الطلب للقبول أو الاعتذار.`, data: { type: 'directory', screen: '/directory/requests' }, kind: 'introductions' },
    );
  }

  private tell(contactId: number, messageOf: (lang: AppLang) => PushMessage): void {
    void this.deps.push?.sendTo(contactId, messageOf).catch((error: unknown) => this.deps.log?.error({ err: error }, 'directory push failed'));
  }

  /** The member's requests in both directions, each line built for HIS eyes. */
  async requestsOf(me: Me, lang: AppLang, now = Date.now()): Promise<{ incoming: RequestView[]; outgoing: RequestView[] }> {
    const state = await this.load();
    const profileOf = (contactId: number): Profile | null => {
      const profile = state.profiles.find((entry) => entry.contactId === contactId);
      return profile && this.shown(state, profile, now) ? profile : null;
    };
    const newest = (a: IntroRequest, b: IntroRequest) => b.createdAt.localeCompare(a.createdAt);
    const incoming = state.requests
      .filter((entry) => entry.toId === me.id && entry.state !== 'declined')
      .sort(newest)
      .map((entry): RequestView => {
        const accepted = entry.state === 'accepted';
        return {
          id: entry.id,
          direction: 'incoming',
          state: accepted ? 'accepted' : 'pending',
          member: { id: profileOf(entry.fromId)?.pid ?? null, name: entry.fromName, persona: entry.fromPersona, personaLabel: personaShort(entry.fromPersona, lang), jobTitle: entry.fromJobTitle },
          note: entry.note,
          createdAt: entry.createdAt,
          decidedAt: accepted ? entry.decidedAt : null,
          contact: accepted ? entry.fromContact : null,
          viaManagement: accepted && !hasContact(entry.fromContact),
        };
      });
    const outgoing = state.requests
      // A request that was not accepted is listed only while its member is still shown: one who left is in no answer.
      .filter((entry) => entry.fromId === me.id && (entry.state === 'accepted' || profileOf(entry.toId)))
      .sort(newest)
      .map((entry): RequestView => {
        const accepted = entry.state === 'accepted';
        return {
          id: entry.id,
          direction: 'outgoing',
          // A decline is silent: it reads exactly like a request still waiting, with no date of decision.
          state: accepted ? 'accepted' : 'pending',
          member: { id: profileOf(entry.toId)?.pid ?? null, name: entry.toName, persona: entry.toPersona, personaLabel: personaShort(entry.toPersona, lang), jobTitle: entry.toJobTitle },
          note: entry.note,
          createdAt: entry.createdAt,
          decidedAt: accepted ? entry.decidedAt : null,
          contact: accepted ? (entry.toContact ?? {}) : null,
          viaManagement: accepted && !hasContact(entry.toContact),
        };
      });
    return { incoming, outgoing };
  }

  /**
   * The listed member answers. Acceptance writes what passes from HIM (his number, his e-mail when ticked — read
   * from his account now), tells the requester and the management; a decline wipes what was kept of the requester
   * (his number, his e-mail) and tells nobody.
   */
  async decide(me: Me, id: string, accept: boolean, now = Date.now()): Promise<boolean> {
    const result = await this.mutate((state) => {
      const request = state.requests.find((entry) => entry.id === id && entry.toId === me.id);
      if (!request) return null;
      if (request.state !== 'pending') return { request, changed: false };
      const share = state.profiles.find((entry) => entry.contactId === me.id)?.share ?? { email: false };
      request.state = accept ? 'accepted' : 'declined';
      request.decidedAt = new Date(now).toISOString();
      request.toName = me.name;
      request.toPersona = me.persona;
      request.toJobTitle = me.jobTitle;
      request.toCardNumber = me.cardNumber;
      // The note stays: it is the requester's own words and his list must read as it did while he waited.
      if (accept) request.toContact = contactOf(me, share);
      else request.fromContact = {};
      return { request: structuredClone(request), changed: true };
    });
    if (!result) return false;
    const { request } = result;
    if (!result.changed || request.state !== 'accepted') return true;
    this.tell(request.fromId, (lang) =>
      lang === 'en'
        ? { title: 'Your introduction request was accepted', body: `${request.toName} accepted your introduction request. Open it to see how you will be connected.`, data: { type: 'directory', screen: '/directory/requests' }, kind: 'request' }
        : { title: 'قُبل طلب التعارف', body: `وافق ${request.toName} على طلب التعارف. افتح الطلب لمعرفة طريقة التواصل.`, data: { type: 'directory', screen: '/directory/requests' }, kind: 'request' },
    );
    this.deps.notifier?.introductionAccepted({
      id: request.id,
      from: { name: request.fromName, cardNumber: request.fromCardNumber, personaLabel: personaShort(request.fromPersona, 'ar'), jobTitle: request.fromJobTitle, shared: sharedNames(request.fromContact) },
      to: { name: request.toName, cardNumber: request.toCardNumber, personaLabel: personaShort(request.toPersona, 'ar'), jobTitle: request.toJobTitle, shared: sharedNames(request.toContact) },
      note: request.note,
    });
    return true;
  }

  /** The dashboard: who is listed, and every request with its state. Names of ticks only — the details stay in the member's own sheet. */
  async adminList(now = Date.now()): Promise<AdminDirectory> {
    const state = await this.load();
    return {
      members: [...state.profiles]
        .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt))
        .map((profile) => {
          const mark = state.hidden.find((entry) => entry.contactId === profile.contactId) ?? null;
          const lapsed = profile.memberUntil !== null && profile.memberUntil <= now;
          return {
            contactId: profile.contactId,
            name: profile.name,
            personaLabel: personaShort(profile.persona, 'ar'),
            jobTitle: profile.jobTitle,
            headline: profile.headline,
            interests: profile.interests.map((key) => interestLabel(key, 'ar')),
            share: { email: profile.share.email === true },
            joinedAt: profile.joinedAt,
            visible: !mark && !lapsed,
            lapsed,
            hidden: Boolean(mark),
            hiddenBy: mark?.by ?? null,
            hiddenAt: mark?.at ?? null,
          };
        }),
      requests: [...state.requests]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((entry) => ({
          id: entry.id,
          fromId: entry.fromId,
          fromName: entry.fromName,
          fromCardNumber: entry.fromCardNumber,
          toId: entry.toId,
          toName: entry.toName,
          toCardNumber: entry.toCardNumber,
          note: entry.note,
          state: entry.state,
          createdAt: entry.createdAt,
          decidedAt: entry.decidedAt,
          fromShared: entry.state === 'accepted' ? sharedNames(entry.fromContact) : [],
          toShared: sharedNames(entry.toContact),
          introducedAt: entry.introducedAt,
          introducedBy: entry.introducedBy,
        })),
      dailyLimit: this.dailyLimit,
    };
  }

  /** The team hides a member's card (or shows it again). The mark outlives his leaving and joining again. */
  async setHidden(contactId: number, hidden: boolean, admin: string, now = Date.now()): Promise<boolean> {
    return this.mutate((state) => {
      if (!state.profiles.some((entry) => entry.contactId === contactId) && !state.hidden.some((entry) => entry.contactId === contactId)) return false;
      state.hidden = state.hidden.filter((entry) => entry.contactId !== contactId);
      if (hidden) state.hidden.push({ contactId, by: admin, at: new Date(now).toISOString() });
      return true;
    });
  }

  /** The team made the introduction itself. */
  async markIntroduced(id: string, admin: string, now = Date.now()): Promise<boolean> {
    return this.mutate((state) => {
      const request = state.requests.find((entry) => entry.id === id && entry.state === 'accepted');
      if (!request) return false;
      request.introducedAt = request.introducedAt ?? new Date(now).toISOString();
      request.introducedBy = request.introducedBy ?? admin;
      return true;
    });
  }

  /** The account was deleted: his card, his mark and every request he took part in leave with it. */
  async forgetContact(contactId: number): Promise<void> {
    await this.mutate((state) => {
      state.profiles = state.profiles.filter((entry) => entry.contactId !== contactId);
      state.hidden = state.hidden.filter((entry) => entry.contactId !== contactId);
      state.requests = state.requests.filter((entry) => entry.fromId !== contactId && entry.toId !== contactId);
    });
  }
}
