import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { FastifyBaseLogger } from 'fastify';
import QRCode from 'qrcode';

import { RequestError } from '../auth/guard.js';
import { nameRuleIssue } from '../auth/name.js';
import { countryOfPhone, flagUrl, previewFaces } from '../avatars/library.js';
import { normalizePhone } from '../whatsapp/phone.js';
import { membershipNumber, PERSONAS, type Me } from '../auth/service.js';
import { activeBanOf } from '../bans/store.js';
import { interestLabel, isInterestKey, MAX_INTERESTS, type InterestKey } from '../interests/types.js';
import type { AppLang } from '../lang.js';
import type { PushMessage } from '../push/service.js';
import { DAY_MS, riyadhDay } from '../riyadh.js';
import type { KV } from '../store.js';

/**
 * M295 «دليل الأعضاء وطلب التواصل» under the owner's privacy rule (2026-11-29: «سرية تامة… محدش يقدر يوصل للتاني غير
 * برغبته زي شخصية ومسيرة»):
 *  - NOBODY is listed unless he chose to be. A record exists here only for a member who joined, and it is DELETED
 *    the moment he leaves (rule 2: the server keeps no member registry; this is what a member chose to publish).
 *  - A card carries only what he published: name, category and job from his account, his own line, his interests.
 *    No phone, no e-mail, no WhatsApp link, and no id that fetches them — a card travels under a random `id` that
 *    is not the hub contact id and opens nothing but this same card.
 *  - Another member can only send a contact request. A contact detail passes ONLY after acceptance.
 *    M295b (owner, 2026-11-30: «الرقم يتبعت تلقائي»): at the acceptance each side receives the other's WhatsApp
 *    number by itself — the app says so before he joins, before he asks and before he accepts. The e-mail passes
 *    only when its owner ticked it (off by default). The management is told of every acceptance all the same.
 *  - A decline is silent: the requester keeps reading «بانتظار الرد», and a second request is refused with the same
 *    sentence a waiting one gets.
 *  - M308 (owner, 2026-11-30: «خليها تظهر عندي في داشبورد برده بحيث اقدر ارفض او اقبل طلب التواصل ده»): the team is a
 *    gate BEFORE the listed member, never instead of him. A new request waits in the dashboard; approved → it
 *    reaches the member (his notification is sent at that moment) and he accepts or declines himself; rejected →
 *    closed in silence like a decline, and it never reaches him. The requester reads «بانتظار الرد» throughout.
 *    The daily limit counts a request when it is SENT, whatever the team decides. A request stored before this
 *    gate carries no `review` and had already reached its member: it reads as approved.
 *  - M308, the same evening (owner: «عايز يظهر في دليل الأعضاء الأسم و الفئة فقط الباقي عشان يظهر لازم… احنا وبعدين
 *    الشخص التاني يقبل عشان تظهر البيانات ويكون واتس اب كليكابال»): a card in the directory is the NAME and the
 *    CATEGORY, nothing else. The job, the member's own line and his interests are sent only to the member he is
 *    introduced to — after the team approved and the listed member accepted — together with the number. So the
 *    search reads names and categories only, and the list is no longer filtered by interest: a hit on a hidden
 *    word would tell what the card does not show.
 *  - M308 (owner: «ظهور في قائمة الأعضاء وإخفاء… يقدر يخفي بروفايله ميظهرش ابدا»): the member's own switch. A card he
 *    hid (`paused`) is in no list, no search and no QR answer, and nobody can send him a request; its text is
 *    KEPT so that showing it again is one tap. Deleting the card is a separate act (`leave`).
 *  - M314 (owner, 2026-12-01: «دليل الأعضاء فاضي تماما انا كنت عايز كل الأعضاء اوتوماتيك تظهر وبس اللي يختار انه يختفي
 *    هو اللي ما يظهر») REVERSES the first rule: every member with an active membership appears by default, with the
 *    name and the category his account holds, read from the hub's registry (`deps.registry`, never stored here); a
 *    member with no record travels under a card id drawn from his contact id and the directory's own salt. Opening
 *    the directory gives him his record (switch on, QR). Only his switch, or the team, takes him out; deleting the
 *    card wipes its text and QR and leaves him HIDDEN (a deleted record would bring him back by himself). The
 *    honorary members (the board) stay apart (M232): none is listed unless he fills «بطاقتي» himself.
 *  - M314b (owner, the same day: «انا عايز كل اللي مسجل حساب في ابلكيشن يظهر هنا»): every REGISTERED account is listed,
 *    with or without a membership — `listedFromRegistry()` says who. Opening the directory stays the members' door.
 * Every answer that leaves this file is built by the functions below from named fields — a stored record is never
 * sent as it is.
 */
export const DIRECTORY_KEY = 'directory:state';
/** How many contact requests one member may send in a Riyadh day. */
export const DIRECTORY_DAILY_REQUESTS = 5;
/**
 * M365-3: the notification category of a contact request that reached its member — the app (2.0.0 and later) hangs
 * «قبول» / «اعتذار» on a notification that names it, and answers through the same accept / decline routes. An older
 * build knows no such category and draws the plain notification.
 */
export const CONTACT_REQUEST_CATEGORY = 'contact_request';
/** M344: how many members «أعضاء يستحقون التعارف» offers one member in a week. */
export const DIRECTORY_SUGGESTIONS = 4;
/** M344: the Riyadh week (it turns on Sunday) an instant falls in, named by its first day `YYYY-MM-DD`. */
export function suggestionWeek(now: number): string {
  const day = Math.floor((now + 3 * 3_600_000) / DAY_MS);
  // 1970-01-01 was a Thursday: day 3 was the first Sunday.
  return new Date((day - ((day + 4) % 7)) * DAY_MS).toISOString().slice(0, 10);
}
export const HEADLINE_MAX = 160;
export const NOTE_MAX = 200;
const MAX_REQUESTS = 5000;
/**
 * M314b: every registered account is listed (about 475 on production on 2026-12-01), so the cap rose from 300; the
 * app draws the list without virtualization, so a list far above this wants paging in a store build first.
 */
const LIST_MAX = 1000;

/** M330: the number on each filter tile of the directory. */
export type DirectoryCounts = { all: number; investor: number; entrepreneur: number; neutral: number };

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
  /** M308: he hid his own card. The record stays (his text returns with one tap); nobody sees it or can ask him. */
  paused?: boolean;
  /**
   * M309: a paid (annual) membership; a given one (honorary, partner) is not. Paid members lead every list. Copied at
   * join and at every sync, so a card stored before M309 counts as unpaid until its member opens the directory.
   */
  paid?: boolean;
  joinedAt: string;
  updatedAt: string;
  /** M314: built from the hub's registry for this answer only (he has no record); never stored. */
  auto?: boolean;
  /** M314c: an honorary member — he may be asked like a paid one. Written with `paid`. */
  honorary?: boolean;
  /** M315: the country his number names (iso2, '' unknown) — the flag on his card and the face he wears by default. */
  country?: string;
};

/** M314: an active member as the hub's registry has him (directory/registry.ts). */
export type RegistryMember = {
  contactId: number;
  name: string;
  persona: string;
  jobTitle: string;
  honorary: boolean;
  /** A membership is running now (hub state `member`). M314b: the others are registered accounts without one. */
  member: boolean;
  /** A dashboard role (admin, publisher) with no membership of its own: the team's working account. */
  staff: boolean;
  /** M156's rule pass on the name. */
  realName: boolean;
  paid: boolean;
  since: string;
  /** M315: read from his number (avatars/library.ts); '' when it names no country. */
  country: string;
};

type HiddenMark = { contactId: number; by: string; at: string };

/**
 * M327 (owner, 2026-12-02: «لو حد بعتلي طلب تواصل اقدر ادخل اشوف كل بياناته معادا واتس اب فقط يكون واقف علي قبول مني»):
 * the rest of the requester's account as he wrote it — copied onto his request when he sends it, shown ONLY to the
 * member he asked, wiped with a decline or a rejection like the contact kept beside it.
 */
export type RequesterAbout = { company: string; city: string; bio: string; memberType: 'individual' | 'company' | ''; website: string; social: string };
/** M327: what the member who received a request reads about the requester, beside the card: his account's data, his country by name, his note. */
export type CardAbout = RequesterAbout & { countryName: string; note: string; askedAt: string };

export type IntroState = 'pending' | 'accepted' | 'declined';
/** M308: the team's decision on a request, taken before it reaches the listed member. */
export type IntroReview = 'waiting' | 'approved' | 'rejected';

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
  /** M327: the requester's other account data, for the eyes of the member he asked. Absent on a request stored before M327. */
  fromAbout?: RequesterAbout;
  /** What passes from the listed member (his number, his e-mail when ticked); written at the acceptance, never before. */
  toContact: SharedContact | null;
  state: IntroState;
  createdAt: string;
  decidedAt: string | null;
  /** The dashboard's mark: the team made the introduction itself. */
  introducedAt: string | null;
  introducedBy: string | null;
  /**
   * M352: when the requester tapped «أتعهد بأن تواصلي لأغراض الأعمال فقط» on the notice shown before sending — the
   * team's record that he was told the rule and its penalties. Absent / null = sent by a build older than the notice.
   */
  pledgedAt?: string | null;
  /** M308: absent on a request stored before the team's gate — that one had already reached its member (approved). */
  review?: IntroReview;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
};

/** M308: where a request stands with the team. */
const reviewOf = (request: IntroRequest): IntroReview => request.review ?? 'approved';
/** M308: the team let the request through, so the listed member sees it and answers it himself. */
const reached = (request: IntroRequest): boolean => reviewOf(request) === 'approved';

/** `salt` (M314): what the card id of a member without a record is drawn from; written once, never sent. */
type State = { profiles: Profile[]; hidden: HiddenMark[]; requests: IntroRequest[]; salt?: string };

export type PublicCard = {
  id: string;
  name: string;
  persona: string;
  personaLabel: string;
  jobTitle: string;
  headline: string;
  interests: { key: InterestKey; label: string }[];
  /** M315: his picture — his own photo, the face he picked, or a face of his country. '' only when no picture source is wired. */
  photo: string;
  /** M315: iso2 of the country his number names ('' unknown), and the round picture of its flag the app pins on the photo. */
  country: string;
  flag: string;
  /** M315: the annual membership running now — the gold «VIP» mark. */
  vip: boolean;
};

/** How the viewer stands with the member of a card. A declined request reads `sent`, like a waiting one. */
export type CardRelation = 'none' | 'sent' | 'incoming' | 'accepted';
/**
 * `canAsk` (M314c): whether «طلب تواصل» may be offered on this card — no request between the two yet and the member
 * of the card holds the annual membership (or the honorary one). A build before M314c ignores it, and the server
 * refuses the request with a sentence.
 */
export type CardView = {
  card: PublicCard;
  relation: CardRelation;
  requestId: string | null;
  contact: SharedContact | null;
  viaManagement: boolean;
  canAsk: boolean;
  /** M327: the requester's profile, only on the card of a member who asked THIS viewer (waiting or accepted); null on every other card. */
  about: CardAbout | null;
};

export type RequestView = {
  id: string;
  direction: 'incoming' | 'outgoing';
  state: 'pending' | 'accepted';
  member: { id: string | null; name: string; persona: string; personaLabel: string; jobTitle: string; photo: string; country: string; flag: string; vip: boolean };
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
  /** He has a saved card (shown, or hidden by himself). */
  listed: boolean;
  /** M308: his own switch — the saved card is shown to the members. False while he has no card or hid it. */
  visible: boolean;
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
export type AskInput = { to: string; note: string; share: ShareChoice; pledge?: boolean };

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
    /** M308: the member hid his own card. */
    paused: boolean;
    /** M314: listed by default from the hub's registry; he never opened the directory. */
    auto: boolean;
    hidden: boolean;
    hiddenBy: string | null;
    hiddenAt: string | null;
    /** M315: the picture his card shows, and whether it is a photo he uploaded (the team can take that one down). */
    photo: string;
    ownPhoto: boolean;
    /** M315: offered the women's faces (the team can correct it). */
    woman: boolean;
    country: string;
    vip: boolean;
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
    /** M352: when the requester pledged business-only contact; null = an older build sent it without the notice. */
    pledgedAt: string | null;
    /** M308: the team's own decision, before the member's. */
    review: IntroReview;
    reviewedAt: string | null;
    reviewedBy: string | null;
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

/** M365-8: the two members of an accepted request, as the meeting flow needs them. */
export type AcceptedPair = { requestId: string; role: 'requester' | 'listed'; requesterId: number; listedId: number; requesterName: string; listedName: string };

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
  /** M314: the active members of the hub (cached by the caller); null = unknown now, the saved cards only. */
  registry?: () => Promise<RegistryMember[] | null>;
  /** M315: the pictures (avatars/service.ts). Absent = cards carry no picture. */
  pictures?: { many(members: { contactId: number; country: string; name: string }[]): Promise<Map<number, string>>; uploaded(): Promise<Set<number>>; women(members: { contactId: number; name: string }[]): Promise<Set<number>> };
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
  return me.phoneVerified !== false && number.replace(/\D/g, '').length >= 8 ? (normalizePhone(number) ?? number) : '';
}

/**
 * M331 (owner, 2026-12-03: the accepted request's WhatsApp button opened «+53 7 827771 isn't on WhatsApp»): the hub
 * keeps a Saudi number as 05XXXXXXXX, and a wa.me link reads those digits as another country's. What reaches the app
 * is the international number (9665…), also for an acceptance stored before this — so every installed build opens
 * the right chat. A number the rule cannot read passes as it was stored.
 */
export const dialable = <T extends SharedContact | null>(contact: T): T =>
  contact?.whatsapp ? { ...contact, whatsapp: normalizePhone(contact.whatsapp) ?? contact.whatsapp } : contact;

/** What passes from this account at an acceptance, read from it at that moment. An Apple relay address is never passed. */
function contactOf(me: Me, share: ShareChoice): SharedContact {
  const whatsapp = passableNumber(me);
  const email = share.email ? me.contactEmail || (me.emailRelay ? '' : me.email) : '';
  return { ...(whatsapp ? { whatsapp } : {}), ...(email ? { email } : {}) };
}

const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** M327: the account's other fields as the requester wrote them, read at the moment he asks. */
function aboutOf(me: Me): RequesterAbout {
  return {
    company: clip(me.company, 120),
    city: clip(me.city, 80),
    bio: clip(me.bio, 600),
    memberType: me.memberType === 'individual' || me.memberType === 'company' ? me.memberType : '',
    website: clip(me.website, 200),
    social: clip(me.social, 400),
  };
}

// M327: a way to reach him written inside a free field (a number in the bio, a wa.me link as «the website») would
// pass before the acceptance. Until then such a piece is cut out on the server: a chat link, an e-mail address, a
// run of eight digits or more (Latin or Arabic-Indic, with single separators).
const CHAT_LINK = /(?:https?:\/\/)?(?:wa\.me|(?:api|chat|web)\.whatsapp\.com|t\.me|telegram\.me)\/\S*|\b(?:whatsapp|tel|mailto|sms|tg):\S*/gi;
const MAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const PHONE_LIKE = /[+＋]?[\d٠-٩۰-۹](?:[\s().\-]?[\d٠-٩۰-۹]){7,}/g;
const REACH = [CHAT_LINK, MAIL_LIKE, PHONE_LIKE];
const reaches = (text: string): boolean => REACH.some((shape) => text.search(shape) !== -1);
const withoutReach = (text: string): string => REACH.reduce((kept, shape) => kept.replace(shape, '…'), text);

/** M327: `open` = the request was accepted. Before it a line is read with its contact pieces cut, and a link that is one is not sent at all. */
function aboutFor(about: RequesterAbout | undefined, open: boolean): RequesterAbout {
  const source = about ?? { company: '', city: '', bio: '', memberType: '' as const, website: '', social: '' };
  if (open) return { ...source };
  return {
    company: withoutReach(source.company),
    city: withoutReach(source.city),
    bio: withoutReach(source.bio),
    memberType: source.memberType,
    website: reaches(source.website) ? '' : source.website,
    social: reaches(source.social) ? '' : source.social,
  };
}

const regionNames = new Map<AppLang, Intl.DisplayNames | null>();
/** M327: the country of a card by name, in the reader's language; '' when the code names none. */
export function countryName(iso2: string | undefined, lang: AppLang): string {
  // «ZZ» is the standard's own «unknown region»: it has a name, and it is not a country.
  if (!iso2 || !/^[a-z]{2}$/i.test(iso2) || iso2.toLowerCase() === 'zz') return '';
  if (!regionNames.has(lang)) {
    try {
      regionNames.set(lang, new Intl.DisplayNames([lang === 'en' ? 'en' : 'ar'], { type: 'region', fallback: 'none' }));
    } catch {
      regionNames.set(lang, null);
    }
  }
  try {
    return regionNames.get(lang)?.of(iso2.toUpperCase()) ?? '';
  } catch {
    return '';
  }
}

const sharedNames = (contact: SharedContact | null): string[] => [...(contact?.whatsapp ? ['whatsapp'] : []), ...(contact?.email ? ['email'] : [])];
/** M309: «اللي دافع يظهر ديمًا في البداية» — the annual membership is the paid one; honorary and partner are given. */
const paidOf = (me: Me): boolean => me.membership.kind === 'annual';
/** M314c: the honorary membership running now. */
const honoraryOf = (me: Me): boolean => me.membership.status === 'active' && me.membership.kind === 'honorary';
/*
 * M332 (owner, 2026-12-03: «حتي لو مش معاه عضوية يكون ليا الحق كصاحب عضوية اتواصل معاه… كل شئ زي ما هو موافقة
 * الإدارة والشكل»): every card that is shown may be asked — M314c's «only a paid or honorary member is asked» is
 * gone. SENDING stays the annual (or honorary) member's right, the team's gate and the member's own acceptance stay
 * as they were. The account that was asked answers without a membership: it reads the requests it RECEIVED (never
 * the directory, never what it sent while it had one) and the card of whoever asked it.
 */

/**
 * M314: the card id of a member: a UUID drawn from his contact id and the directory's salt. Stable (the same card
 * whether or not he has a record yet), never the contact id, and not guessable without the salt.
 */
function derivedPid(salt: string, contactId: number): string {
  const hex = createHash('sha256').update(`directory:${salt}:${contactId}`).digest('hex');
  const variant = ((parseInt(hex[16] ?? '0', 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * M314 / M314b: who of the registry is listed without a record — every registered account, membership or not, except
 * the honorary members (they opt in, M232), the team's working accounts, and a name that is missing or, for an
 * account without a membership, not a real one (M156: a placeholder, one word, a kunya alone). An active member keeps
 * the M314 rule (any name), so nobody shown before M314b leaves.
 */
function listedFromRegistry(member: RegistryMember): boolean {
  if (member.honorary || member.staff || !member.name) return false;
  return member.member || member.realName;
}

/** M314: a member listed by default — name and category from the registry, no line, no interests, no QR. */
function autoProfile(member: RegistryMember, salt: string): Profile {
  return {
    contactId: member.contactId,
    pid: derivedPid(salt, member.contactId),
    token: '',
    headline: '',
    interests: [],
    share: { email: false },
    name: member.name,
    persona: member.persona,
    jobTitle: member.jobTitle,
    memberUntil: null,
    paid: member.paid,
    country: member.country,
    joinedAt: member.since,
    updatedAt: member.since,
    auto: true,
  };
}

const hasContact =(contact: SharedContact | null): boolean => Boolean(contact?.whatsapp || contact?.email);

export class DirectoryService {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly dailyLimit: number;
  /** M314: accounts deleted since this process started — the registry's cached minutes must not list them again. */
  private readonly gone = new Set<number>();
  /** M365-8: who is told when an account is deleted (`onForgotten`). */
  private readonly forgotten: ((contactId: number) => Promise<void> | void)[] = [];

  constructor(private readonly deps: DirectoryDeps) {
    this.dailyLimit = deps.dailyLimit ?? DIRECTORY_DAILY_REQUESTS;
  }

  private async load(): Promise<State> {
    const stored = await this.deps.kv.get<Partial<State>>(DIRECTORY_KEY);
    return { profiles: stored?.profiles ?? [], hidden: stored?.hidden ?? [], requests: stored?.requests ?? [], ...(stored?.salt ? { salt: stored.salt } : {}) };
  }

  /** Inside `mutate` only: the salt, drawn on the first need. */
  private saltOf(state: State): string {
    state.salt ??= randomBytes(16).toString('hex');
    return state.salt;
  }

  /** M314: the hub's active members, or null when they cannot be read now (the saved cards alone are listed then). */
  private async registry(): Promise<RegistryMember[] | null> {
    try {
      return (await this.deps.registry?.()) ?? null;
    } catch (error) {
      this.deps.log?.warn({ err: error }, 'directory: registry failed');
      return null;
    }
  }

  /** M314: the registry and a state that has its salt (written once, the first time a member is listed by default). */
  private async read(): Promise<{ state: State; registry: RegistryMember[] | null }> {
    const registry = await this.registry();
    const state = await this.load();
    if (!registry?.length || state.salt) return { state, registry };
    const salted = await this.mutate((fresh) => {
      this.saltOf(fresh);
      return fresh;
    });
    return { state: salted, registry };
  }

  /**
   * M314: every member the directory knows. The saved records first — a record the registry also holds reads its
   * membership and «دافع» from the hub, which is fresher than the copy taken at his last visit — then each active,
   * named, non-honorary member of the registry who has no record (name and category, no QR).
   */
  private everyone(state: State, registry: RegistryMember[] | null): Profile[] {
    if (!registry) return state.profiles;
    const live = new Map(registry.map((member) => [member.contactId, member]));
    const merged = state.profiles.map((profile) => {
      const member = live.get(profile.contactId);
      return member ? { ...profile, memberUntil: null, paid: member.paid, honorary: member.honorary && member.member, country: member.country } : profile;
    });
    if (!state.salt) return merged;
    const stored = new Set(state.profiles.map((profile) => profile.contactId));
    for (const member of registry) {
      if (stored.has(member.contactId) || this.gone.has(member.contactId) || !listedFromRegistry(member)) continue;
      merged.push(autoProfile(member, state.salt));
    }
    return merged;
  }

  /** A new record from his account (inside `mutate`). Its card id is the one he was listed under by default. */
  private fresh(state: State, me: Me, now: number): Profile {
    const stamp = new Date(now).toISOString();
    return {
      contactId: me.id,
      pid: derivedPid(this.saltOf(state), me.id),
      token: newToken(),
      headline: '',
      interests: [],
      share: { email: false },
      name: me.name,
      persona: me.persona,
      jobTitle: me.jobTitle,
      memberUntil: memberUntilOf(me, now),
      paid: paidOf(me),
      honorary: honoraryOf(me),
      country: countryOfPhone(me.phone),
      joinedAt: stamp,
      updatedAt: stamp,
    };
  }

  /** M314: listed by default — an active member with a name, the honorary members (M232) apart. */
  private listedByDefault(me: Me): boolean {
    if (me.membership.kind === 'honorary' && me.membership.status === 'active') return false;
    // M314b: a registered account without a membership is listed too — when its name reads as a real one (M156) and
    // it is not the team's working account.
    if (me.membership.status !== 'active') return !me.isAdmin && nameRuleIssue(me.name) === null;
    return Boolean(me.name.trim());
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
    // M314c (owner, 2026-12-01: «ميقدرش يتواصل غير اللي دافع فقط… اللي معاه عضوية سنوية فقط… ولا يشوف ولا اي شئ»):
    // the annual membership running now opens the directory, its requests and every contact; the honorary members
    // keep the access they had. A Success Partners membership or none at all reads the lock (the membership upsell).
    return Boolean(me && me.membership.status === 'active' && (me.membership.kind === 'annual' || me.membership.kind === 'honorary'));
  }

  /**
   * M329: what the locked page may draw — library faces only (avatars/library.ts `previewFaces`), the small copies.
   * Nothing here is read from the directory: no member, no name, no count.
   */
  lockedPreview(): { faces: string[] } {
    return { faces: previewFaces().map((id) => `${this.deps.publicUrl}/avatars/thumb/${id}.webp`) };
  }

  private shown(state: State, profile: Profile, now: number): boolean {
    if (profile.paused || state.hidden.some((mark) => mark.contactId === profile.contactId)) return false;
    // M353: a banned account is out of the directory for as long as the ban runs — nobody sees it or can ask it.
    if (activeBanOf(profile.contactId, now)) return false;
    return profile.memberUntil === null || profile.memberUntil > now;
  }

  /**
   * M308: `full` only for the member he is introduced to — and, since M321, for the member he sent a request to.
   * Everyone else reads the name and the category; the other
   * fields are sent empty (the app draws what it is given, on every build).
   */
  private card(profile: Profile, lang: AppLang, photos: Map<number, string>, full = false): PublicCard {
    return {
      id: profile.pid,
      name: profile.name,
      persona: profile.persona,
      personaLabel: personaShort(profile.persona, lang),
      jobTitle: full ? profile.jobTitle : '',
      headline: full ? profile.headline : '',
      interests: full ? profile.interests.map((key) => ({ key, label: interestLabel(key, lang) })) : [],
      photo: photos.get(profile.contactId) ?? '',
      country: profile.country ?? '',
      flag: flagUrl(this.deps.publicUrl, profile.country),
      vip: profile.paid === true,
    };
  }

  /** M315: the pictures of these members, with one read. */
  private async photos(profiles: Profile[]): Promise<Map<number, string>> {
    if (!this.deps.pictures || !profiles.length) return new Map();
    try {
      return await this.deps.pictures.many(profiles.map((profile) => ({ contactId: profile.contactId, country: profile.country ?? '', name: profile.name })));
    } catch (error) {
      this.deps.log?.warn({ err: error }, 'directory: pictures failed');
      return new Map();
    }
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
    const same = mine.name === me.name && mine.persona === me.persona && mine.jobTitle === me.jobTitle && (mine.paid === true) === paidOf(me) && (mine.honorary === true) === honoraryOf(me) && (mine.country ?? '') === countryOfPhone(me.phone) && (mine.memberUntil === null) === (until === null) && Math.abs((mine.memberUntil ?? 0) - (until ?? 0)) < DAY_MS;
    if (same) return;
    await this.mutate((fresh) => {
      const profile = fresh.profiles.find((entry) => entry.contactId === me.id);
      if (!profile) return;
      profile.name = me.name;
      profile.persona = me.persona;
      profile.jobTitle = me.jobTitle;
      profile.memberUntil = until;
      profile.paid = paidOf(me);
      profile.honorary = honoraryOf(me);
      profile.country = countryOfPhone(me.phone);
    });
  }

  /**
   * The listed members as another member reads them: name and category (M308). `viewer` is never in his own list.
   * `interest` is accepted and ignored — an older build may still send it, and it must not sift the list by a field
   * the card no longer shows.
   */
  async browse(viewer: Me, filters: { q?: string; interest?: string; persona?: string }, lang: AppLang, now = Date.now()): Promise<PublicCard[]> {
    const { state, registry } = await this.read();
    const words = fold(filters.q ?? '').split(' ').filter(Boolean);
    const listed = this.everyone(state, registry)
      .filter((profile) => profile.contactId !== viewer.id && this.shown(state, profile, now))
      .filter((profile) => !filters.persona || profile.persona === filters.persona)
      .filter((profile) => {
        if (!words.length) return true;
        const text = fold([profile.name, personaShort(profile.persona, 'ar'), personaShort(profile.persona, 'en')].join(' '));
        return words.every((word) => text.includes(word));
      })
      // M309: paid members first, then the newest within each part.
      .sort((a, b) => Number(b.paid === true) - Number(a.paid === true) || b.joinedAt.localeCompare(a.joinedAt))
      .slice(0, LIST_MAX);
    const photos = await this.photos(listed);
    return listed.map((profile) => this.card(profile, lang, photos));
  }

  /**
   * M330 (owner, 2026-12-03: «يبان العدد الفعلي اللي في ابليكشن بحيث يزود المصداقية»): how many members each
   * filter opens — the same rule as `browse` (shown, and never the viewer himself), counted before any search, so a
   * number is what the member finds behind its tile. `all` also holds a member whose category is none of the three.
   */
  async counts(viewer: Me, now = Date.now()): Promise<DirectoryCounts> {
    const { state, registry } = await this.read();
    const counts: DirectoryCounts = { all: 0, investor: 0, entrepreneur: 0, neutral: 0 };
    for (const profile of this.everyone(state, registry)) {
      if (profile.contactId === viewer.id || !this.shown(state, profile, now)) continue;
      counts.all += 1;
      if (profile.persona === 'investor' || profile.persona === 'entrepreneur' || profile.persona === 'neutral') counts[profile.persona] += 1;
    }
    return counts;
  }

  /**
   * M344 «أعضاء يستحقون التعارف» (owner's approved 1.5.0 queue, 2026-12-08): a few members of the directory offered
   * to this member for the Riyadh week — the same few all week, others the week after.
   *  - ONLY from the directory as he may read it: the cards `browse` lists (shown, never himself). A hidden card, a
   *    card its member switched off and a lapsed one are never offered, and the answer is a list of the same public
   *    cards — name, category, picture, flag, VIP. No reason is given with a card.
   *  - Never a member he already asked (whatever came of it), nor one whose request reached him (waiting, accepted
   *    or declined): the two already know where they stand.
   *  - The draw weighs what the directory shows: the category that complements his own (an investor is offered
   *    entrepreneurs first, and the other way round) and the annual membership the VIP mark already tells.
   *    NOTHING else: no activity, attendance, last visit or registration date is read (owner,
   *    2026-12-08: «الخصوصية عندنا مهمة جدا»), and no hidden field — a card's interests and its line's words stay
   *    out of the draw (even whether he wrote one), because being offered would then tell what the card does not show (M308).
   *  - No storage: the draw is a hash of (week, reader, card), so it costs one read and repeats itself all week.
   */
  async suggestions(viewer: Me, lang: AppLang, now = Date.now()): Promise<{ week: string; members: PublicCard[] }> {
    const { state, registry } = await this.read();
    const week = suggestionWeek(now);
    const known = new Set<number>();
    for (const entry of state.requests) {
      if (entry.fromId === viewer.id) known.add(entry.toId);
      else if (entry.toId === viewer.id && reached(entry)) known.add(entry.fromId);
    }
    const complement = viewer.persona === 'investor' ? 'entrepreneur' : viewer.persona === 'entrepreneur' ? 'investor' : '';
    const drawn = this.everyone(state, registry)
      .filter((profile) => profile.contactId !== viewer.id && !known.has(profile.contactId) && this.shown(state, profile, now))
      .map((profile) => {
        const weight = (complement && profile.persona === complement ? 3 : 1) * (profile.paid === true ? 2 : 1);
        // Weighted draw without replacement: the largest u^(1/weight) win, u drawn from the week, the reader and the card.
        const digest = createHash('sha1').update(`m344:${week}:${viewer.id}:${profile.contactId}`).digest();
        const u = (digest.readUInt32BE(0) + 1) / 0x1_0000_0001;
        return { profile, key: u ** (1 / weight) };
      })
      .sort((a, b) => b.key - a.key || a.profile.contactId - b.profile.contactId)
      .slice(0, DIRECTORY_SUGGESTIONS)
      .map((entry) => entry.profile);
    const photos = await this.photos(drawn);
    return { week, members: drawn.map((profile) => this.card(profile, lang, photos)) };
  }

  private sentToday(state: State, contactId: number, now: number): number {
    const today = riyadhDay(now);
    return state.requests.filter((entry) => entry.fromId === contactId && riyadhDay(Date.parse(entry.createdAt)) === today).length;
  }

  /** `withQr: false` for the list's header, which shows no code: the picture is drawn only where it is displayed. */
  async mine(me: Me, lang: AppLang, now = Date.now(), withQr = true): Promise<MyDirectory> {
    let state = await this.load();
    // M314: he is listed by default, so opening the directory gives him his record: the switch reads on, the QR works.
    if (!state.profiles.some((entry) => entry.contactId === me.id) && this.listedByDefault(me)) {
      state = await this.mutate((fresh) => {
        if (!fresh.profiles.some((entry) => entry.contactId === me.id)) fresh.profiles.push(this.fresh(fresh, me, now));
        return fresh;
      });
    }
    const profile = state.profiles.find((entry) => entry.contactId === me.id) ?? null;
    const url = profile ? `${this.deps.publicUrl}/c/${profile.token}` : '';
    return {
      eligible: this.canBrowse(me),
      listed: Boolean(profile),
      visible: Boolean(profile) && !profile?.paused,
      hidden: state.hidden.some((mark) => mark.contactId === me.id),
      account: { name: me.name, persona: me.persona, personaLabel: personaShort(me.persona, lang), jobTitle: me.jobTitle },
      numberPasses: Boolean(passableNumber(me)),
      profile: profile ? { headline: profile.headline, interests: profile.interests, share: { email: profile.share.email === true } } : null,
      card: profile ? { id: profile.pid, url, qr: withQr ? await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: 480 }) : '' } : null,
      // M332: the requests that wait for HIS answer are counted with or without a membership.
      incoming: state.requests.filter((entry) => entry.toId === me.id && entry.state === 'pending' && reached(entry)).length,
      daily: { limit: this.dailyLimit, left: Math.max(0, this.dailyLimit - this.sentToday(state, me.id, now)) },
    };
  }

  /** He chooses to appear, or edits what appears. The name, the category and the job are his account's. */
  async join(me: Me, input: JoinInput, now = Date.now()): Promise<void> {
    if (!this.canBrowse(me)) throw new RequestError('membership_required', 'دليل الأعضاء متاح لأصحاب العضوية السنوية', 403);
    const interests = [...new Set(input.interests.filter(isInterestKey))].slice(0, MAX_INTERESTS);
    const stamp = new Date(now).toISOString();
    await this.mutate((state) => {
      const existing = state.profiles.find((entry) => entry.contactId === me.id);
      const profile: Profile = existing ?? this.fresh(state, me, now);
      profile.headline = input.headline.trim().slice(0, HEADLINE_MAX);
      profile.interests = interests;
      profile.share = { email: input.share.email === true };
      profile.name = me.name;
      profile.persona = me.persona;
      profile.jobTitle = me.jobTitle;
      profile.memberUntil = memberUntilOf(me, now);
      profile.paid = paidOf(me);
      profile.honorary = honoraryOf(me);
      profile.country = countryOfPhone(me.phone);
      profile.updatedAt = stamp;
      if (!existing) state.profiles.push(profile);
    });
  }

  /**
   * M308: his own show / hide switch. Hiding keeps the card's text and its QR token, and takes him out of every
   * list, search and QR answer with this write; showing brings the same card back. False = he has no card to switch.
   */
  async setVisible(me: Me, visible: boolean, now = Date.now()): Promise<boolean> {
    return this.mutate((state) => {
      // M314: a member listed by default may switch before he has a record; the switch writes one.
      let profile = state.profiles.find((entry) => entry.contactId === me.id);
      // M314b: whoever is listed by default may switch himself off, membership or not.
      if (!profile && !this.listedByDefault(me)) return false;
      if (!profile) state.profiles.push((profile = this.fresh(state, me, now)));
      if (visible) delete profile.paused;
      else profile.paused = true;
      profile.updatedAt = new Date(now).toISOString();
      return true;
    });
  }

  /**
   * He deletes his card: its line, interests, e-mail tick and QR are wiped. M314: the record itself stays, HIDDEN —
   * every member is listed by default, so a deleted record would bring him back by himself. The switch shows him again.
   */
  async leave(me: Me, now = Date.now()): Promise<void> {
    await this.mutate((state) => {
      let profile = state.profiles.find((entry) => entry.contactId === me.id);
      // Not listed by default (an honorary member, a nameless or staff account): nothing to keep hidden.
      if (!profile && !this.listedByDefault(me)) return;
      if (!profile) state.profiles.push((profile = this.fresh(state, me, now)));
      profile.headline = '';
      profile.interests = [];
      profile.share = { email: false };
      profile.token = newToken();
      profile.paused = true;
      profile.updatedAt = new Date(now).toISOString();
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

  private view(state: State, viewer: Me, profile: Profile, lang: AppLang, photos: Map<number, string>): CardView {
    // M308: the whole card (job, line, interests) goes with an accepted introduction, in either direction.
    // M321 (owner, 2026-12-02: «من حقي اعرف مين هيتواصل معايا واقبل… او ارفض»): the member who RECEIVED a request the
    // team let through reads the requester's whole card before he decides. The asker still reads the name and the
    // category until he is accepted, and the contact (WhatsApp, e-mail) passes at the acceptance only.
    const card = this.card(profile, lang, photos);
    const whole = (): PublicCard => this.card(profile, lang, photos, true);
    // M327: the requester's other data, for the member he asked only; the pieces that reach him stay cut until the acceptance.
    const about = (request: IntroRequest): CardAbout => ({ ...aboutFor(request.fromAbout, request.state === 'accepted'), countryName: countryName(profile.country, lang), note: request.note, askedAt: request.createdAt });
    const sent = state.requests.find((entry) => entry.fromId === viewer.id && entry.toId === profile.contactId);
    // An introduction accepted the other way is what the card tells: a request of his own that was declined in
    // silence (it reads «بانتظار الرد» for good) must not hide the member he was introduced to since.
    const introduced = sent?.state !== 'accepted' && state.requests.some((entry) => entry.fromId === profile.contactId && entry.toId === viewer.id && entry.state === 'accepted');
    if (sent && !introduced) {
      const accepted = sent.state === 'accepted';
      return { card: accepted ? whole() : card, relation: accepted ? 'accepted' : 'sent', requestId: accepted ? sent.id : null, contact: accepted ? dialable(sent.toContact ?? {}) : null, viaManagement: accepted && !hasContact(sent.toContact), canAsk: false, about: null };
    }
    // M308: a request the team has not let through is not his to see — the card reads as if nobody asked.
    const received = state.requests.find((entry) => entry.fromId === profile.contactId && entry.toId === viewer.id && entry.state !== 'declined' && reached(entry));
    if (received?.state === 'accepted') return { card: whole(), relation: 'accepted', requestId: received.id, contact: dialable(received.fromContact), viaManagement: !hasContact(received.fromContact), canAsk: false, about: about(received) };
    if (received) return { card: whole(), relation: 'incoming', requestId: received.id, contact: null, viaManagement: false, canAsk: false, about: about(received) };
    // M332: whoever is shown may be asked, with or without a membership.
    return { card, relation: 'none', requestId: null, contact: null, viaManagement: false, canAsk: true, about: null };
  }

  /**
   * M332: the card of a member who ASKED this account, for an account the directory is locked for — so that it reads
   * who wants to reach it before it answers (M321). Any other card stays behind the lock: null.
   */
  async cardOfRequester(viewer: Me, pid: string, lang: AppLang, now = Date.now()): Promise<CardView | null> {
    const view = await this.cardById(viewer, pid, lang, now);
    // `about` is filled only for a request he received that the team let through.
    return view?.about ? view : null;
  }

  /** One card by its public id; null when that member is not shown (left, hidden, lapsed, or never existed). */
  async cardById(viewer: Me, pid: string, lang: AppLang, now = Date.now()): Promise<CardView | null> {
    const { state, registry } = await this.read();
    const profile = this.everyone(state, registry).find((entry) => entry.pid === pid);
    if (!profile || profile.contactId === viewer.id || !this.shown(state, profile, now)) return null;
    return this.view(state, viewer, profile, lang, await this.photos([profile]));
  }

  /** The card a scanned QR opens. `self` when the member scanned his own. */
  async cardByToken(viewer: Me, token: string, lang: AppLang, now = Date.now()): Promise<CardView | 'self' | null> {
    if (!isCardToken(token)) return null;
    const state = await this.load();
    const profile = state.profiles.find((entry) => entry.token === token);
    if (!profile || !this.shown(state, profile, now)) return null;
    if (profile.contactId === viewer.id) return 'self';
    return this.view(state, viewer, profile, lang, await this.photos([profile]));
  }

  /** «طلب تواصل»: one tap, an optional note, and the e-mail tick. His number is kept with the request and shown only if he is accepted. */
  async ask(me: Me, input: AskInput, now = Date.now()): Promise<void> {
    if (!this.canBrowse(me)) throw new RequestError('membership_required', 'طلب التواصل متاح لأصحاب العضوية السنوية', 403);
    const registry = await this.registry();
    const outcome = await this.mutate((state) => {
      // M314: a member listed by default has no record; the request carries his contact id like any other.
      const target = this.everyone(state, registry).find((entry) => entry.pid === input.to);
      if (!target || target.contactId === me.id || !this.shown(state, target, now)) throw new RequestError('card_unavailable', 'هذه البطاقة غير متاحة في دليل الأعضاء', 404);
      // One sentence for a waiting request, a declined one and an accepted one: a decline stays silent.
      if (state.requests.some((entry) => entry.fromId === me.id && entry.toId === target.contactId)) throw new RequestError('already_requested', 'سبق أن أرسلت طلب تواصل إلى هذا العضو', 409);
      // M308: a request of the other member that still waits for the team is unknown to this one, so it must not
      // answer for him here; the two requests then cross and the team sees both.
      const reverse = state.requests.find((entry) => entry.fromId === target.contactId && entry.toId === me.id && entry.state !== 'declined' && reached(entry));
      if (reverse) throw new RequestError('incoming_request', reverse.state === 'accepted' ? 'التواصل بينكما قائم بالفعل' : 'لديك طلب تواصل من هذا العضو، ويمكنك الرد عليه من «طلبات التواصل»', 409);
      if (this.sentToday(state, me.id, now) >= this.dailyLimit) throw new RequestError('daily_limit', `بلغت الحد اليومي لطلبات التواصل وهو ${this.dailyLimit}. يمكنك إرسال طلبات جديدة غدًا`, 429);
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
        fromAbout: aboutOf(me),
        toContact: null,
        state: 'pending',
        createdAt: new Date(now).toISOString(),
        decidedAt: null,
        introducedAt: null,
        introducedBy: null,
        pledgedAt: input.pledge === true ? new Date(now).toISOString() : null,
        review: 'waiting',
        reviewedAt: null,
        reviewedBy: null,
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
      return { mail };
    });
    // M295b (owner: «عايز إيميل مع كل طلب جديد كمان»): one mail to the team per request that was really sent — a
    // refused one (a repeat, the daily limit, a card that is gone) threw above and reaches neither line.
    // M308: that mail now asks for the team's decision, and the listed member is told nothing until it approves.
    this.deps.notifier?.introductionRequested(outcome.mail);
  }

  /**
   * M308: the team's decision on a waiting request. Approved → it reaches the listed member now, with the
   * notification he used to get when it was sent. Rejected → closed like a silent decline: what was kept of the
   * requester is wiped, nobody is told, and the requester goes on reading «بانتظار الرد».
   * `null` = no such request; `false` = it was already decided (by the team, or it is older than the gate).
   * An approval is refused while the listed member is not shown any more (he hid or deleted his card, his
   * membership ended, the team hid him): a request must not reach somebody who is out of the directory.
   */
  async review(id: string, approve: boolean, admin: string, now = Date.now()): Promise<boolean | null> {
    const registry = approve ? await this.registry() : null;
    const outcome = await this.mutate((state) => {
      const request = state.requests.find((entry) => entry.id === id);
      if (!request) return null;
      if (reviewOf(request) !== 'waiting' || request.state !== 'pending') return { changed: false as const };
      if (approve) {
        const target = this.everyone(state, registry).find((entry) => entry.contactId === request.toId);
        if (!target || !this.shown(state, target, now)) throw new RequestError('card_unavailable', 'هذا العضو لم يعد ظاهرًا في دليل الأعضاء، فلا يمكن إيصال الطلب إليه. يمكنكم رفض الطلب', 409);
      }
      const stamp = new Date(now).toISOString();
      request.review = approve ? 'approved' : 'rejected';
      request.reviewedAt = stamp;
      request.reviewedBy = admin;
      if (!approve) {
        request.state = 'declined';
        request.decidedAt = stamp;
        request.fromContact = {};
        delete request.fromAbout;
      }
      return { changed: true as const, approved: approve, toId: request.toId, name: request.fromName };
    });
    if (!outcome) return null;
    if (!outcome.changed) return false;
    if (outcome.approved) {
      this.tell(outcome.toId, (lang) =>
        lang === 'en'
          ? // M365-3: the answer may now be given from the notification itself, so its text says what an acceptance passes (M295b) and what the contact is for (M352) — the two things the in-app dialog says before «قبول».
            { title: 'A new contact request', body: `${outcome.name} would like to connect with you. Accepting gives each of you the other's WhatsApp number, for business purposes only.`, data: { type: 'directory', screen: '/directory/requests', requestId: id }, kind: 'introductions', categoryId: CONTACT_REQUEST_CATEGORY }
          : { title: 'طلب تواصل جديد', body: `يرغب ${outcome.name} في التواصل معك. القبول يتيح لكلٍّ منكما رقم واتساب الآخر، والتواصل لأغراض الأعمال فقط.`, data: { type: 'directory', screen: '/directory/requests', requestId: id }, kind: 'introductions', categoryId: CONTACT_REQUEST_CATEGORY },
      );
    }
    return true;
  }

  private tell(contactId: number, messageOf: (lang: AppLang) => PushMessage): void {
    void this.deps.push?.sendTo(contactId, messageOf).catch((error: unknown) => this.deps.log?.error({ err: error }, 'directory push failed'));
  }

  /** The member's requests in both directions, each line built for HIS eyes. */
  async requestsOf(me: Me, lang: AppLang, now = Date.now()): Promise<{ incoming: RequestView[]; outgoing: RequestView[] }> {
    const { state, registry } = await this.read();
    const everyone = this.everyone(state, registry);
    const profileOf = (contactId: number): Profile | null => {
      const profile = everyone.find((entry) => entry.contactId === contactId);
      return profile && this.shown(state, profile, now) ? profile : null;
    };
    // M315: the other member's picture, flag and VIP mark — of a member still shown; one who left reads empty.
    const others = state.requests
      .filter((entry) => entry.toId === me.id || entry.fromId === me.id)
      .map((entry) => profileOf(entry.toId === me.id ? entry.fromId : entry.toId))
      .filter((profile): profile is Profile => profile !== null);
    const photos = await this.photos(others);
    const face = (contactId: number): { photo: string; country: string; flag: string; vip: boolean } => {
      const profile = profileOf(contactId);
      return { photo: profile ? (photos.get(contactId) ?? '') : '', country: profile?.country ?? '', flag: flagUrl(this.deps.publicUrl, profile?.country), vip: profile?.paid === true };
    };
    const newest = (a: IntroRequest, b: IntroRequest) => b.createdAt.localeCompare(a.createdAt);
    const incoming = state.requests
      // M308: only what the team let through.
      .filter((entry) => entry.toId === me.id && entry.state !== 'declined' && reached(entry))
      .sort(newest)
      .map((entry): RequestView => {
        const accepted = entry.state === 'accepted';
        return {
          id: entry.id,
          direction: 'incoming',
          state: accepted ? 'accepted' : 'pending',
          // M321: the requester's job is read by the member he asked, before the decision (the contact still waits for the acceptance).
          member: { id: profileOf(entry.fromId)?.pid ?? null, name: entry.fromName, persona: entry.fromPersona, personaLabel: personaShort(entry.fromPersona, lang), jobTitle: entry.fromJobTitle, ...face(entry.fromId) },
          note: entry.note,
          createdAt: entry.createdAt,
          decidedAt: accepted ? entry.decidedAt : null,
          contact: accepted ? dialable(entry.fromContact) : null,
          viaManagement: accepted && !hasContact(entry.fromContact),
        };
      });
    // M332: an account without the annual (or honorary) membership reads what it RECEIVED only — what it sent while
    // it had one stays behind the lock (M314c).
    const sender = this.canBrowse(me);
    const outgoing = state.requests
      // A request that was not accepted is listed only while its member is still shown: one who left is in no answer.
      .filter((entry) => sender && entry.fromId === me.id && (entry.state === 'accepted' || profileOf(entry.toId)))
      .sort(newest)
      .map((entry): RequestView => {
        const accepted = entry.state === 'accepted';
        return {
          id: entry.id,
          direction: 'outgoing',
          // A decline is silent: it reads exactly like a request still waiting, with no date of decision.
          state: accepted ? 'accepted' : 'pending',
          member: { id: profileOf(entry.toId)?.pid ?? null, name: entry.toName, persona: entry.toPersona, personaLabel: personaShort(entry.toPersona, lang), jobTitle: accepted ? entry.toJobTitle : '', ...face(entry.toId) },
          note: entry.note,
          createdAt: entry.createdAt,
          decidedAt: accepted ? entry.decidedAt : null,
          contact: accepted ? dialable(entry.toContact ?? {}) : null,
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
      // M308: a request still with the team (or rejected by it) does not exist for him.
      const request = state.requests.find((entry) => entry.id === id && entry.toId === me.id && reached(entry));
      // M332: he answers with or without a membership — an annual member chose to ask him.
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
      else {
        request.fromContact = {};
        delete request.fromAbout;
      }
      return { request: structuredClone(request), changed: true };
    });
    if (!result) return false;
    const { request } = result;
    if (!result.changed || request.state !== 'accepted') return true;
    this.tell(request.fromId, (lang) =>
      lang === 'en'
        ? { title: 'Your contact request was accepted', body: `${request.toName} accepted your contact request. Open it to see how you will be connected.`, data: { type: 'directory', screen: '/directory/requests' }, kind: 'request' }
        : { title: 'قُبل طلب التواصل', body: `وافق ${request.toName} على طلب التواصل. افتح الطلب لمعرفة طريقة التواصل.`, data: { type: 'directory', screen: '/directory/requests' }, kind: 'request' },
    );
    this.deps.notifier?.introductionAccepted({
      id: request.id,
      from: { name: request.fromName, cardNumber: request.fromCardNumber, personaLabel: personaShort(request.fromPersona, 'ar'), jobTitle: request.fromJobTitle, shared: sharedNames(request.fromContact) },
      to: { name: request.toName, cardNumber: request.toCardNumber, personaLabel: personaShort(request.toPersona, 'ar'), jobTitle: request.toJobTitle, shared: sharedNames(request.toContact) },
      note: request.note,
    });
    return true;
  }

  /**
   * M365-8 «اقترح موعد»: who the two members of an ACCEPTED request are, for the meeting flow (meet/service.ts) — null
   * for a request that is not accepted, does not exist, or is not this account's. Names only; no contact detail
   * leaves through here.
   */
  async acceptedPair(contactId: number, requestId: string): Promise<AcceptedPair | null> {
    const state = await this.load();
    const request = state.requests.find((entry) => entry.id === requestId && entry.state === 'accepted' && (entry.fromId === contactId || entry.toId === contactId));
    if (!request) return null;
    const requester = request.fromId === contactId;
    return { requestId: request.id, role: requester ? 'requester' : 'listed', requesterId: request.fromId, listedId: request.toId, requesterName: request.fromName, listedName: request.toName };
  }

  /** M365-8: told when an account is deleted, after its card and requests left (the meetings and the availability windows leave with them). */
  onForgotten(listener: (contactId: number) => Promise<void> | void): void {
    this.forgotten.push(listener);
  }

  /** M322: how many contact requests still wait for the team's own decision (the dashboard's counter; no registry call). */
  async waitingReviews(): Promise<number> {
    const state = await this.load();
    return state.requests.filter((request) => reviewOf(request) === 'waiting' && request.state === 'pending').length;
  }

  /** The dashboard: who is listed, and every request with its state. Names of ticks only — the details stay in the member's own sheet. */
  async adminList(now = Date.now()): Promise<AdminDirectory> {
    const { state, registry } = await this.read();
    const everyone = this.everyone(state, registry);
    const photos = await this.photos(everyone);
    const own = (await this.deps.pictures?.uploaded().catch(() => undefined)) ?? new Set<number>();
    const women = (await this.deps.pictures?.women(everyone.map((profile) => ({ contactId: profile.contactId, name: profile.name }))).catch(() => undefined)) ?? new Set<number>();
    return {
      // M314: the members listed by default too, so the team can hide any card the members read.
      members: everyone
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
            visible: !mark && !lapsed && !profile.paused,
            lapsed,
            paused: profile.paused === true,
            auto: profile.auto === true,
            hidden: Boolean(mark),
            hiddenBy: mark?.by ?? null,
            hiddenAt: mark?.at ?? null,
            photo: photos.get(profile.contactId) ?? '',
            ownPhoto: own.has(profile.contactId),
            woman: women.has(profile.contactId),
            country: profile.country ?? '',
            vip: profile.paid === true,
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
          pledgedAt: entry.pledgedAt ?? null,
          review: reviewOf(entry),
          reviewedAt: entry.reviewedAt ?? null,
          reviewedBy: entry.reviewedBy ?? null,
        })),
      dailyLimit: this.dailyLimit,
    };
  }

  /** The team hides a member's card (or shows it again). The mark outlives his leaving and joining again. */
  async setHidden(contactId: number, hidden: boolean, admin: string, now = Date.now()): Promise<boolean> {
    // M314: a member listed by default (no record) can be hidden by the team as well.
    const registry = await this.registry();
    return this.mutate((state) => {
      const known = state.profiles.some((entry) => entry.contactId === contactId) || state.hidden.some((entry) => entry.contactId === contactId) || Boolean(registry?.some((member) => member.contactId === contactId));
      if (!known) return false;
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
    this.gone.add(contactId);
    await this.mutate((state) => {
      state.profiles = state.profiles.filter((entry) => entry.contactId !== contactId);
      state.hidden = state.hidden.filter((entry) => entry.contactId !== contactId);
      state.requests = state.requests.filter((entry) => entry.fromId !== contactId && entry.toId !== contactId);
    });
    // M365-8: what hangs on his requests elsewhere goes too; a listener that fails must not stop the deletion.
    for (const listener of this.forgotten) await Promise.resolve(listener(contactId)).catch((error: unknown) => this.deps.log?.error({ err: error }, 'directory: a forget listener failed'));
  }
}
