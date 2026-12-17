import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import type { FastifyBaseLogger } from 'fastify';

import type { Config } from '../config.js';
import { COUNTRIES, hubNumber, nationalDigits, normLogin } from '../hub/phone.js';
import { HubError, type HubClient, type HubContact, type HubResponse } from '../hub/types.js';
import { activeBanOf, type MeBan } from '../bans/store.js';
import { isHonorary } from '../membership/honorary.js';
import { isPartner } from '../membership/partner.js';
import { interestLabel, isInterestKey } from '../interests/types.js';
import type { AppLang, AppSource } from '../lang.js';
import type { SocialIdentity } from './social.js';
import { nameRuleIssue, type NameJudge } from './name.js';
import type { InvitesService } from '../invites/service.js';
import type { Mailer } from '../mail/mailer.js';
import { maskEmail, OTP_RESEND_GAP_SECONDS, type AdminOtpStore } from './adminOtp.js';
import type { LegacyAccounts } from './legacy.js';
import { maskNumber, PHONE_CODE_RESEND_SECONDS, PHONE_CODE_SECONDS, PHONE_PROOF_SECONDS, type PhoneCodeBegin, type PhoneCodePurpose, type PhoneCodeState, type PhoneCodeStore, type PhoneCodeVia, type PhoneCodeWaiver } from './phoneCode.js';
import { otpauthUri, TOTP_TOKEN_SECONDS, type TotpStatus, type TotpStore } from './totp.js';
import type { SessionDevice } from './device.js';
import type { SessionRecord, SessionStore } from './sessions.js';

export type Persona = 'neutral' | 'entrepreneur' | 'investor';

export const PERSONAS: { key: Persona; label: string; labelEn: string }[] = [
  // The owner's wording and order (2026-09-21), the same three lines as the home portals.
  // M122: `labelEn` for the English member mails and pushes (the app shows its own strings).
  { key: 'neutral', label: 'محايد — أستكشف توجهي', labelEn: 'Neutral — exploring my direction' },
  { key: 'entrepreneur', label: 'رائد أعمال — مشروعي جاهز (الآن)', labelEn: 'Entrepreneur — I have a project ready (Now)' },
  { key: 'investor', label: 'مستثمر — أبحث عن فرص', labelEn: 'Investor — looking for opportunities' },
];

export type MembershipStatus = 'unactivated' | 'active' | 'expired';

/**
 * M30: the membership number printed on the card — one letter for the category (N محايد,
 * E رائد الأعمال, I مستثمر, C when no category is set) and ten digits from the hub contact id,
 * so the number is unique, never stored, and the same wherever it is computed.
 */
const CARD_LETTERS: Record<string, string> = { neutral: 'N', entrepreneur: 'E', investor: 'I' };

export function membershipNumber(account: { id: number; persona: string }): string {
  return `${CARD_LETTERS[account.persona] ?? 'C'}-${String(account.id).padStart(10, '0').slice(-10)}`;
}

export type Membership = {
  status: MembershipStatus;
  /**
   * M205: 'honorary' = «عضوية شرفية» for the Vibes Ventures board, given by an admin in the dashboard and stored by the
   * hub (rule 2). Always active, no days left and no end date; nothing the app sends can set it.
   * M271: 'partner' = «عضوية شركاء النجاح», given the same way for 360 days; its days and end date are its own.
   * An app that does not know the word draws the annual card, with the right dates.
   */
  kind: 'annual' | 'honorary' | 'partner';
  daysLeft: number | null;
  endDate: string | null;
  aiDailyLimit: number;
  aiDailyLeft: number | null;
};

/** M109e: the member's data as the ENGLISH app displays it (name transliterated); never stored at the hub. */
export type MeEnglish = { name: string; jobTitle: string; company: string; city: string; bio: string };

/** The account as the app sees it. Built from the hub contact; never stored on the server. */
export type Me = {
  id: number;
  name: string;
  email: string;
  /**
   * M156: the address the member wants mail at when the account's own e-mail is an Apple «Hide My Email»
   * relay (hub 2.26.0 stores it; '' on older hubs or when never asked). Every member mail prefers it.
   */
  contactEmail: string;
  /** M156: true when `email` is an Apple private relay — the app asks for a real address then. */
  emailRelay: boolean;
  phone: string;
  persona: Persona | '';
  personaLabel: string;
  bio: string;
  jobTitle: string;
  company: string;
  /** M69: «فرد / شركة» chosen at registration; '' on accounts older than hub 2.18.0 (treated as فرد). */
  memberType: 'individual' | 'company' | '';
  city: string;
  website: string;
  social: string;
  avatarUrl: string;
  verified: boolean;
  isAdmin: boolean;
  isModerator: boolean;
  membership: Membership;
  /**
   * M353: the club banned this account for breaking the community standards. While it is set, `membership.status`
   * is answered «unactivated» whatever the hub holds — every members-only gate closes by its own rule — and the app
   * shows the ban with the days left instead of the subscribe door. null = no ban; absent on an older server.
   */
  ban?: MeBan | null;
  /** M30: the number on the membership card, derived from the category and the contact id. */
  cardNumber: string;
  /** M109e: filled per-request when the app asks in English; absent otherwise (display only). */
  en?: MeEnglish | null;
  /**
   * M147 «أكمل ملفك»: what the sign-in gate still needs before the app opens — a Google/Apple-born
   * account lands with name + e-mail only. Empty = complete. Interests count only when the hub
   * reports them (2.21.3+), so an older hub never blocks a member for a field it cannot show.
   */
  profileMissing: ProfileMissing[];
  /**
   * The hub holds interests this member picked at sign-up or in the completion gate (labels; hub 2.21.3+).
   * They are NOT the saved prefs of «اهتماماتي» (`InterestsService`), but the member did pick them — the
   * steps card must not ask him again (owner, 2026-12-10: «ظهرلي اكمل اهتماماتي وانا اصلا مكملها»).
   */
  hubInterests?: boolean;
  /** M203: the current number received a WhatsApp code; null on a hub older than 2.27.0. */
  phoneVerified: boolean | null;
  /** M206: no membership and no invite code yet, so the profile form may still take one. */
  inviteOpen: boolean;
  /** M203: the app shows the «أكّد رقمك» alert. Set per answer (`phoneConfirmDue`): it depends on the switch. */
  phoneConfirmDue?: boolean;
  /** M204: the number is unproven and a new dealing (booking, payment, request) asks for it first. Set per answer. */
  phoneRequired?: boolean;
  /** M204: an account from before the WhatsApp sign-up: the app opens no reminder popup for it. Set per answer. */
  legacyAccount?: boolean;
};

/** M203 (owner, 2026-11-06, replaces the M147 list): sign-up gets shorter; bio, interests, type and company move to the profile. The job stays («مهمة جدا»). */
export type ProfileMissing = 'name' | 'phone' | 'persona' | 'jobTitle' | 'contactEmail';

export const PROFILE_FIELDS: readonly ProfileMissing[] = ['name', 'phone', 'persona', 'jobTitle', 'contactEmail'];

/**
 * M168 (owner, 2026-10-31, «كمية العملاء اللي بتشتكي مش عارفة تسجل غير طبيعي»): the fields EVERY
 * app bundle that has the completion gate can draw (M147b, 2026-10-28). M156 added `name`, `jobTitle`
 * and `contactEmail` to the wall a day later — and a phone on an older bundle (the embedded JS of a fresh
 * store install until its first OTA lands, or runtime 1.1.0 for good) was told «jobTitle missing», drew an
 * EMPTY card (no field for it), voice-fill sent an empty field list (400 «البيانات غير مكتملة») and the
 * member was locked out with no way through. The wall must never name a field the bundle cannot show.
 */
export const LEGACY_GATE_FIELDS: readonly ProfileMissing[] = ['phone', 'persona'];

/** M203: the `x-app-gate` word of a bundle that can draw the WhatsApp code step. Older bundles sign in as before. */
export const PHONE_CODE_CAPABILITY = 'phoneCode';

/** M211: the bundle confirms the number on the sign-up form, before the account exists. */
export const PHONE_FIRST_CAPABILITY = 'phoneFirst';

/** M204: the bundle shows «أرسلنا الرمز على واتساب» for the persona-change and deletion codes. */
export const ACTION_CODE_CAPABILITY = 'waCodes';

/**
 * M343 (owner, 2026-12-10: «واتس اب فقط… شوف طريقة بديلة تبقي برده واتس اب»): the bundle draws «أرسل لنا رسالة واتساب» on
 * the code screen and asks for the step's state. Only such a bundle gets a step whose code Meta refused to send.
 */
export const WA_REPLY_CAPABILITY = 'waReply';

/** What the calling bundle can draw, for the code steps born deep inside a request (set by the auth routes' hook). */
export const bundleScope = new AsyncLocalStorage<{ waReply: boolean }>();

/** The ready message the app opens WhatsApp with. The word must stay in it; the rest is for the member's eye. */
export const readyMessage = (lang: string, word: string): string => (lang === 'en' ? `Confirming my number for Investors Club: ${word}` : `تأكيد رقمي في Investors Club: ${word}`);

export function bundleKnows(header: unknown, word: string): boolean {
  const raw = Array.isArray(header) ? header.join(',') : typeof header === 'string' ? header : '';
  return raw.split(',').some((item) => item.trim() === word);
}

export function canPhoneFirst(header: unknown): boolean {
  return bundleKnows(header, PHONE_FIRST_CAPABILITY);
}

export function canPhoneCode(header: unknown): boolean {
  const raw = Array.isArray(header) ? header.join(',') : typeof header === 'string' ? header : '';
  return raw.split(',').some((item) => item.trim() === PHONE_CODE_CAPABILITY);
}

/**
 * The gate fields the calling bundle renders: the `x-app-gate` header (a comma list, sent since M168)
 * when present, else the legacy set. Unknown names are ignored; an empty or garbled header means legacy.
 */
export function gateFieldsOf(header: unknown): Set<ProfileMissing> {
  const raw = Array.isArray(header) ? header.join(',') : typeof header === 'string' ? header : '';
  const named = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item): item is ProfileMissing => (PROFILE_FIELDS as readonly string[]).includes(item));
  return new Set(named.length ? named : LEGACY_GATE_FIELDS);
}

/** The account answer shaped for one bundle: the wall lists only what that bundle can ask for. */
export function forBundle<T extends { profileMissing: ProfileMissing[] }>(me: T, fields: Set<ProfileMissing>): T {
  const kept = me.profileMissing.filter((key) => fields.has(key));
  return kept.length === me.profileMissing.length ? me : { ...me, profileMissing: kept };
}

/** Apple «Hide My Email» addresses forward to the real inbox but hide it from us. */
export function isRelayEmail(email: string): boolean {
  return /@privaterelay\.appleid\.com$/i.test(String(email ?? '').trim());
}

/** The address a member's mail goes to: the real one he gave us over an Apple relay, else the account's. */
export function mailAddressOf(contact: { email: string; contact_email?: string }): string {
  const real = String(contact.contact_email ?? '').trim();
  return real || String(contact.email ?? '').trim();
}

function phoneCodeProblem(result: { reason: 'cooldown'; waitSeconds: number } | { reason: 'send_failed' }): AuthError {
  if (result.reason === 'cooldown') return new AuthError('otp_cooldown', `محاولات دخول كثيرة لهذا الحساب، حاول بعد ${Math.ceil(result.waitSeconds / 60)} دقيقة`, 429);
  return new AuthError('phone_code_send_failed', 'تعذر إرسال الرمز الآن، حاول بعد قليل أو تواصل مع الدعم', 503);
}

/**
 * M259: what the hub answers a password-less sign-in with, as the member reads it. An older hub does not know the
 * op; an account the hub will not open by code (staff, a number never proven, a number on two accounts) is told to
 * use its password — one sentence for the three, so the answer says nothing about the account.
 */
function codeLoginRefusal(error: unknown): unknown {
  if (!(error instanceof HubError)) return error;
  if (error.code === 'hub_not_supported') return new AuthError('code_login_off', 'الدخول برمز واتساب غير متاح حاليًا، سجّل الدخول بكلمة المرور', 503);
  if (error.code === 'no_account' || error.code === 'not_found') return new AuthError('no_account', 'لا يوجد حساب مسجل بهذا الرقم — أنشئ حسابك الجديد أولًا', 404);
  if (error.code === 'phone_shared' || error.code === 'password_only' || error.code === 'phone_unproven') {
    const refusal = new AuthError('code_login_password', 'الدخول بالرمز غير متاح لهذا الحساب بعد. سجّل الدخول بكلمة المرور مرة واحدة، وبعدها يتاح لك الدخول بالرمز', 403);
    // M272: which of the three it was stays on the server, for the dashboard's count; the member reads one sentence.
    refusalDetails.set(refusal, error.code);
    return refusal;
  }
  return error;
}

const refusalDetails = new WeakMap<object, string>();
export function refusalDetailOf(error: unknown): string {
  return typeof error === 'object' && error !== null ? (refusalDetails.get(error) ?? '') : '';
}

/** M197: the hub's «no account» answer on a reset becomes `no_account`, the code the app already translates (M128). */
function rethrowNoAccount(error: unknown): never {
  if (error instanceof HubError && error.code === 'not_found') throw new HubError('no_account', error.message, 404);
  throw error;
}

/** M242: what the hub knows of a typed e-mail or mobile (AuthService.accountState). */
export type AccountState = 'none' | 'passwordless' | 'account' | 'unknown';

// The state found while refusing a sign-in or a reset rides on the error itself, for the refusal log line.
const refusalStates = new WeakMap<object, AccountState>();
function withState<T extends object>(error: T, state: AccountState): T {
  refusalStates.set(error, state);
  return error;
}
export function accountStateOf(error: unknown): AccountState | undefined {
  return typeof error === 'object' && error !== null ? refusalStates.get(error) : undefined;
}

/**
 * M242: the club knows this person, but no app account was ever made for him. The code stays `no_account`:
 * every bundle already carries that answer to the sign-up screen, and sign-up adopts the known contact.
 */
function knownWithoutAccount(login: string): string {
  return login.includes('@')
    ? 'بريدك معروف لدى النادي، لكن لم يُنشأ له حساب في التطبيق بعد — أنشئ حسابك بالبريد نفسه ورقم جوالك'
    : 'رقم جوالك معروف لدى النادي، لكن لم يُنشأ له حساب في التطبيق بعد — أنشئ حسابك بالرقم نفسه وبريدك الإلكتروني';
}

export function profileMissingOf(contact: HubContact): ProfileMissing[] {
  const missing: ProfileMissing[] = [];
  if (!String(contact.phone ?? '').trim()) missing.push('phone');
  // M281 (owner, 2026-11-26: «اي شخص لم يحدد فئة يتحول اوتوماتيك محايد»): no account is asked for a category it lacks — it is «محايد».
  // M156 + M203 (owner, 2026-11-06: «رجع الوظيفة بس مهمة جدا بالنسبالي»).
  if (!String(contact.job_title ?? '').trim()) missing.push('jobTitle');
  // M156: an Apple-relay account must give a real address (only when the hub can store it, 2.26.0+).
  if (contact.contact_email !== undefined && isRelayEmail(contact.email) && !String(contact.contact_email).trim()) missing.push('contactEmail');
  // M207 (owner, 2026-11-06: «تسيبه يكمل عادي»): an odd name (kunya, username) never blocks by itself. It only
  // rides along when the gate opens anyway, so the field shows with its warning; an empty name is still asked for.
  const name = String(contact.name ?? '').trim();
  if (!name || (missing.length > 0 && nameRuleIssue(name))) missing.unshift('name');
  return missing;
}

export type RegisterInput = {
  name: string;
  /** M69: «فرد / شركة»; M203: asked later in the profile, older bundles still send it. */
  memberType: 'individual' | 'company';
  companyName?: string;
  country: string;
  phone: string;
  email: string;
  password: string;
  persona: Persona;
  /** M203: asked later in the profile, older bundles still send it. */
  bio?: string;
  jobTitle?: string;
  /** M32: another member's membership number — resolved and stored by the hub, never by the client. */
  inviteCode?: string;
  /** M120: interest keys from the registration screen (plus the «أخرى» text), for the hub's admin mail. */
  interests?: string[];
  interestsOther?: string;
};

export type ProfilePatch = Partial<Pick<Me, 'name' | 'jobTitle' | 'company' | 'city' | 'website' | 'bio' | 'social'>> & {
  password?: string;
  /** M74: the in-app category switch (the hub stores the persona; one identity source). */
  persona?: Persona;
  /** M147: the completion gate fills the phone (with its country) and the interests (keys → Arabic labels for the hub). */
  memberType?: 'individual' | 'company';
  phone?: string;
  country?: string;
  interests?: string[];
  interestsOther?: string;
  /** M156: the real address of an Apple-relay account (hub 2.26.0 `contact_email`). */
  contactEmail?: string;
  /** M206: the invite code of an account that signed up with Google or Apple. */
  inviteCode?: string;
};

export type PendingResult = { pending: true; pendingToken: string; email: string; mailSent: boolean; text: string };
export type SignedInResult = { pending: false; token: string; me: Me; /** M157: true when this social sign-in created the account (hub `created`). */ created?: boolean };
export type LoginResult = PendingResult | SignedInResult;
/** The dashboard's password was right; the session starts after the e-mailed code (M18). */
export type OtpResult = { pending: false; otp: true; challengeToken: string; email: string; seconds: number; resendAfter: number };
/** M140: the account has an authenticator app; the session starts after its 6-digit code (or a backup code). */
export type TotpStepResult = { pending: false; totp: true; stepToken: string; seconds: number };
/** M140: a dashboard account without an authenticator yet (ADMIN_TOTP=1) enrols one before its first session. */
export type TotpSetupResult = { pending: false; totpSetup: true; setupToken: string; secret: string; uri: string; seconds: number };
/** M203: the password (or the Google/Apple identity) was right; the session starts after the WhatsApp code. */
/**
 * M343: `reply` = the ready WhatsApp message (`to` = the club's number, `code` = the word the app submits once the
 * state says `proven`); `sent: false` = Meta refused the code itself, so that message is the only road.
 */
export type PhoneStepResult = { pending: false; phoneStep: true; stepToken: string; via: PhoneCodeVia; phone: string; email: string; seconds: number; resendAfter: number; sent?: boolean; reply?: { to: string; text: string; code: string } };
/** M211: a first Google/Apple sign-in: no account until the number is proven on WhatsApp. M212: the provider's name and
 * e-mail ride along so the sign-up form opens filled. */
export type PhoneFirstResult = { pending: false; phoneFirst: true; signupToken: string; seconds: number; name: string; email: string };
/** M212: what the sign-up form adds to a first Google/Apple sign-in (all optional: the M211 bundle sends only the number). */
export type SocialSignupProfile = { name?: string; persona?: Persona; jobTitle?: string; inviteCode?: string };
export type MemberLoginResult = LoginResult | TotpStepResult | PhoneStepResult;
/** What one bundle can do at sign-in (the `x-app-gate` words). */
export type SignInBundle = { canPhoneCode: boolean; canPhoneFirst?: boolean; /** M272: this sign-in must also prove the number (a code sign-in was refused it a moment ago). */ confirmNumber?: boolean };
/**
 * M272: what the gate's one number field got. `signin`: the account exists and its code is on the way
 * (`code-login/verify` ends it). `signup`: no account; the code proves the number (`phone-proof/confirm`), then a
 * short form creates the account. `needsEmail`: the hub still wants an address on that form (older than 2.34.0).
 */
export type QuickStartResult = PhoneStepResult & ({ kind: 'signin' } | { kind: 'signup'; needsEmail: boolean });
export type AdminLoginResult = LoginResult | OtpResult | TotpStepResult | TotpSetupResult;
/** The first dashboard sign-in after enrolment: the session plus the backup codes, shown once. */
export type EnrolledResult = SignedInResult & { backupCodes: string[] };

export class AuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

const ME_CACHE_MS = 60_000;
/** M165: how long a cached account is still answered (with a background refresh) before the hub must be waited for. */
const ME_STALE_MAX_MS = 24 * 60 * 60_000;
/** M165: the hub `account` call gets less than the app's own 15-second patience. */
const ME_HUB_TIMEOUT_MS = 10_000;

function membershipOf(contact: HubContact): Membership {
  // M205: the honorary membership never lapses — whatever the paid clock under it says.
  const honorary = isHonorary(contact);
  const partner = !honorary && isPartner(contact);
  const status: MembershipStatus = honorary || partner || contact.is_member ? 'active' : contact.member_expired ? 'expired' : 'unactivated';
  // M271: a Success Partners member reads the dates of that year, even when a paid period under it ends later.
  const left = partner ? (contact.partner_left ?? null) : contact.member_left;
  const end = partner ? (contact.partner_end ?? '') : contact.member_end;
  return {
    status,
    kind: honorary ? 'honorary' : partner ? 'partner' : 'annual',
    daysLeft: status === 'active' && !honorary ? left : null,
    endDate: end && !honorary ? end : null,
    aiDailyLimit: contact.daily_limit,
    aiDailyLeft: contact.daily_left,
  };
}

export function toMe(contact: HubContact): Me {
  // M281: an account the hub still holds without a category is «محايد» (hub 2.35.0 writes the same).
  const persona = PERSONAS.find((item) => item.key === contact.persona) ?? PERSONAS.find((item) => item.key === 'neutral');
  // M353: a banned account keeps its sign-in and its data; its membership reads as not active until the ban ends
  // (the hub's own dates are left as they are, so nothing has to be restored afterwards).
  const ban = activeBanOf(contact.id);
  const membership = membershipOf(contact);
  return {
    id: contact.id,
    inviteOpen: !contact.is_member && contact.referred_by === 0,
    name: contact.name,
    email: contact.email,
    contactEmail: String(contact.contact_email ?? '').trim(),
    emailRelay: isRelayEmail(contact.email),
    phone: contact.phone,
    persona: persona?.key ?? '',
    personaLabel: persona?.label ?? '',
    bio: contact.bio,
    jobTitle: contact.job_title,
    company: contact.company,
    memberType: contact.member_type ?? '',
    city: contact.city,
    website: contact.website,
    social: contact.social,
    avatarUrl: contact.avatar,
    verified: contact.verified === 1,
    isAdmin: contact.is_admin === 1,
    isModerator: contact.role === 'publisher',
    membership: ban ? { ...membership, status: 'unactivated', daysLeft: null } : membership,
    ban,
    cardNumber: membershipNumber({ id: contact.id, persona: persona?.key ?? '' }),
    profileMissing: profileMissingOf(contact),
    hubInterests: Boolean(contact.interests?.trim()),
    phoneVerified: contact.phone_verified === undefined ? null : contact.phone_verified === 1,
  };
}

type Deps = { hub: HubClient; sessions: SessionStore; config: Config; log: FastifyBaseLogger; otp?: AdminOtpStore; mailer?: Mailer; invites?: InvitesService; totp?: TotpStore; nameJudge?: NameJudge | null; /** M203: absent or disabled WhatsApp = no code step. */ phoneCodes?: PhoneCodeStore | null; whatsappEnabled?: () => boolean; /** M204: the accounts from before the WhatsApp sign-up. */ legacy?: LegacyAccounts; /** M260: a new account was just created with a proven number (the day-later membership reminder hangs on it). */ onRegistered?: (contact: HubContact, lang: string) => void; /** M288: an account that already existed has just proven its number on WhatsApp (the management's mail). */ onPhoneProven?: (contact: HubContact, how: 'signin' | 'app') => void; /** M343: the club's own WhatsApp number (digits), for the ready message; null = not known, no such road. */ clubWhatsapp?: () => Promise<string | null>; /** M343: a plain answer inside the chat the member has just opened. */ answerOnWhatsapp?: (to: string, text: string) => Promise<unknown> };

export class AuthService {
  private readonly meCache = new Map<string, { me: Me; at: number }>();
  /**
   * M242: `forget()` stamps the contact with a growing number. A hub read that began before the stamp carries an
   * answer older than the change that caused it (a store activation), and must not put that answer back in the cache.
   */
  private forgetStamp = 0;
  private readonly forgottenAt = new Map<number, number>();
  /** M165: accounts whose stale copy is being refreshed from the hub right now. */
  private readonly revalidating = new Set<string>();
  private readonly honoraryCache = new Map<number, { value: boolean; at: number }>();

  constructor(private readonly deps: Deps) {}

  /** Registrations on the live hub stay closed in the test environment unless the owner opens them. */
  get registrationOpen(): boolean {
    const { config } = this.deps;
    return config.HUB_MODE === 'mock' || config.APP_ENV === 'production' || config.HUB_ALLOW_TEST_REGISTRATION === '1';
  }

  /** M79-launch (owner, 2026-10-17): the preview is open for everyone to try the personas; AUTH_ADMIN_ONLY=1 restores the old rule-9 gate. */
  get adminOnly(): boolean {
    return this.deps.config.APP_ENV !== 'production' && this.deps.config.AUTH_ADMIN_ONLY === '1';
  }

  async register(input: RegisterInput & { phoneProof?: string }, ip: string, lang: AppLang = 'ar', source: AppSource = 'app', bundle: SignInBundle = { canPhoneCode: false }): Promise<MemberLoginResult> {
    if (!this.registrationOpen) {
      throw new AuthError('registration_closed', 'التسجيل غير متاح في النسخة التجريبية حاليًا. سجّل الدخول بحساب الإدارة.', 403);
    }
    // M211 (owner, 2026-11-07: «ما يمشي التسجيل بدون تأكيد رقم واتس اب»): a bundle that draws the confirm button must bring
    // the proof of THIS number. An older bundle cannot; the hub then opens the account with a WhatsApp code only (2.29.0).
    const proof = input.phoneProof ? ((await this.deps.phoneCodes?.proof(input.phoneProof)) ?? null) : null;
    const proven = Boolean(proof && proof.country === input.country && proof.phone === plainNumber(input.phone, input.country));
    if (this.phoneProofRequired && bundle.canPhoneFirst && !proven) {
      throw new AuthError('phone_proof_required', 'أكّد رقمك عبر واتساب لإكمال التسجيل', 400);
    }
    // M272: no e-mail only for a number proven a moment ago, at a hub that stores such an account (2.34.0).
    if (!input.email && !(proven && (await this.hubTakesNoEmail(input.phone, input.country)))) {
      throw new AuthError('email_required', 'اكتب بريدك الإلكتروني', 400);
    }
    // M207 (owner, 2026-11-06): an odd name no longer stops the sign-up; the app shows a warning and lets him through.
    // M32: the invite code is shaped-checked here, then the hub itself resolves and stores it (rule 5's spirit: never the client's word).
    const referral = input.inviteCode?.trim() && this.deps.invites ? await this.deps.invites.prepare(input.inviteCode) : '';
    // M206: hub 2.28.1 labels the member's source; older hubs ignore the field.
    const representative = referral ? await this.deps.invites?.isRepresentative(referral) : false;
    // M120 (owner): the picked interests travel as Arabic labels so the hub's «عضو جديد» mail reads at a glance.
    const interests = (input.interests ?? [])
      .filter(isInterestKey)
      .map((key) => (key === 'other' && input.interestsOther?.trim() ? `أخرى: ${input.interestsOther.trim()}` : interestLabel(key)))
      .join('، ');
    const uuid = newUuid();
    const result = await this.deps.hub
      .call('register', {
      uuid,
      ip,
      name: input.name,
      member_type: input.memberType,
      company_name: input.memberType === 'company' ? (input.companyName ?? '') : '',
      country: input.country,
      phone: hubNumber(input.phone, input.country),
      email: input.email,
      password: input.password,
      persona: input.persona,
      bio: input.bio ?? '',
      job_title: input.jobTitle ?? '',
      // M122: the hub stores the registration language (contacts.lang, hub 2.20.0) and every
      // member mail it sends — activation code, welcome, receipts — follows it.
      lang,
      page_url: 'app://register',
      // M146: the hub stores it and the admin «عضو جديد» mail shows iPhone / Android (hub 2.21.1+; older hubs ignore it).
      source,
      ...(referral ? { referral, ...(representative ? { referral_kind: 'representative' } : {}) } : {}),
      ...(interests ? { interests } : {}),
      ...(proven ? { phone_proven: 1 } : {}),
      })
      .catch(async (cause: unknown) => {
        // M242: the hub's `exists` sentence names «البريد أو الجوال»; a member with a new, correct e-mail and a
        // number already on another account read it as his e-mail being refused. The sentence now names the detail.
        // The code stays `exists`, so every bundle behaves as before.
        if (cause instanceof HubError && cause.code === 'exists') {
          const taken = await this.takenDetail(input.email, hubNumber(input.phone, input.country));
          if (taken === 'phone') throw new AuthError('exists', 'رقم الجوال هذا مسجّل لحساب آخر — سجّل الدخول برقم الجوال، أو استخدم «نسيت كلمة المرور»', 409);
          if (taken === 'email') throw new AuthError('exists', 'هذا البريد مسجّل لحساب آخر — سجّل الدخول، أو استخدم «نسيت كلمة المرور»', 409);
        }
        throw cause;
      });
    // M260: only a number proven on the form counts — an unproven one may belong to someone else.
    if (proven && result.contact && !result.pending) this.deps.onRegistered?.(result.contact, lang);
    if (referral && this.deps.invites && result.contact) {
      await this.deps.invites.recordFromRegister(result.contact, Number(result.referred_by ?? 0), String(result.referred_name ?? ''), referral);
    }
    // M211: the hub opened the account on the proof: same steps as a right code, no second WhatsApp message.
    if (proven && result.pending !== true && result.contact?.has_account) {
      const contact = requireContact(result);
      if (this.deps.invites) await this.deps.invites.onVerified(contact);
      await this.gate(uuid, contact);
      if (input.phoneProof) await this.deps.phoneCodes?.dropProof(input.phoneProof);
      return this.signIn(uuid, contact);
    }
    const email = result.contact?.email || input.email;
    const pendingToken = await this.deps.sessions.createPending(uuid, email);
    return { pending: true, pendingToken, email, mailSent: result.mail_sent === 1, text: result.text ?? '' };
  }

  async resend(pendingToken: string, ip: string): Promise<{ mailSent: boolean; text: string }> {
    const pending = await this.requirePending(pendingToken);
    const result = await this.deps.hub.call('resend_code', { uuid: pending.uuid, ip });
    return { mailSent: result.mail_sent === 1, text: result.text ?? '' };
  }

  async verify(pendingToken: string, code: string, ip: string): Promise<MemberLoginResult> {
    const pending = await this.requirePending(pendingToken);
    const result = await this.deps.hub.call('verify', { uuid: pending.uuid, code, ip, page_url: 'app://verify' });
    const contact = requireContact(result);
    // M32: a confirmed e-mail makes the invitation real — recorded before the sign-in gate, and it never throws.
    if (this.deps.invites) await this.deps.invites.onVerified(contact);
    await this.gate(pending.uuid, contact);
    await this.deps.sessions.deletePending(pendingToken);
    return this.signIn(pending.uuid, contact);
  }

  async login(login: string, password: string, ip: string, country?: string, bundle: SignInBundle = { canPhoneCode: false }): Promise<MemberLoginResult> {
    this.refuseOldBundle(bundle);
    const uuid = newUuid();
    // The login field takes a phone from ANY country (the app sends the picked country code);
    // normalised here because the hub's own vai_norm_phone only understands Saudi local forms.
    const normalized = normLogin(login, country);
    let result: HubResponse;
    try {
      result = await this.deps.hub.call('login', { uuid, ip, login: normalized, password, page_url: 'app://login' });
    } catch (cause) {
      // M128 (owner): a sign-in with NO account behind it gets its own answer («حسابك غير مسجل»),
      // so the app carries the person straight to registration instead of a wrong-password message.
      // M242: so does someone the club knows who never set an app password (paid on the website before the
      // app, an earlier contact) — he was told «wrong password» for a password that never existed.
      if (cause instanceof HubError && (cause.status === 401 || cause.status === 404)) {
        const state = await this.accountState(normalized);
        if (state === 'none') throw withState(new AuthError('no_account', 'لا يوجد حساب مسجل بهذه البيانات — أنشئ حسابك الجديد أولًا', 404), state);
        if (state === 'passwordless') throw withState(new AuthError('no_account', knownWithoutAccount(normalized), 404), state);
        withState(cause, state);
      }
      throw cause;
    }
    const contact = requireContact(result);
    if (result.pending) {
      const pendingToken = await this.deps.sessions.createPending(uuid, contact.email);
      return { pending: true, pendingToken, email: contact.email, mailSent: result.mail_sent === 1, text: result.text ?? '' };
    }
    await this.gate(uuid, contact);
    return this.signIn(uuid, contact, bundle);
  }

  /**
   * M272 (owner, 2026-11-25: «يدخل الرقم ولو مفيش عليه حساب يجيله كود واتس اب وبعدين يكمل تسجيل، ولو في حساب بالفعل
   * يجيله كود ويدخل»): one number, one tap. The hub says whether a code can sign this number in; a number with no
   * account gets the sign-up proof instead, so «لا يوجد حساب» is never an answer here.
   */
  async quickStart(phone: string, country: string, ip: string, lang: AppLang = 'ar', source: AppSource = 'app'): Promise<QuickStartResult> {
    try {
      return { kind: 'signin', ...(await this.startCodeLogin(phone, country, ip, source)) };
    } catch (error) {
      // With the sign-up closed there is nothing to prove a number for: the refusal stands.
      if (!(error instanceof AuthError && error.code === 'no_account') || !this.phoneProofRequired) throw error;
    }
    const { step, emailOptional } = await this.signupProof(phone, country, lang);
    return { kind: 'signup', needsEmail: !emailOptional, ...step };
  }

  /** M272: asked again at the sign-up itself, so a form cannot decide it. */
  private async hubTakesNoEmail(phone: string, country: string): Promise<boolean> {
    try {
      return (await this.deps.hub.call('phone_check', { phone: plainNumber(phone, country), country })).email_optional === 1;
    } catch {
      return false;
    }
  }

  /**
   * M128 + M242: what the hub knows of this e-mail or phone (member_status looks it up without a session).
   * `none`: nobody. `passwordless`: a person the club knows who has no app account yet — a contact row without
   * a password, or a name on the members list only. `account`: an app account. Any doubt — odd input, a hub
   * hiccup, an old hub — is `unknown`, so the regular wrong-password message stands and nobody is bounced to
   * registration by mistake.
   */
  private async accountState(login: string): Promise<AccountState> {
    const body = login.includes('@') ? { email: login } : /^\d{8,15}$/.test(login) ? { phone: login } : null;
    if (!body) return 'unknown';
    try {
      const result = await this.deps.hub.call('member_status', body);
      if (result.found === false) return 'none';
      if (result.found !== true) return 'unknown';
      if (result.contact) return result.contact.has_account === 1 ? 'account' : result.contact.has_account === 0 ? 'passwordless' : 'unknown';
      return result.source === 'members_list' ? 'passwordless' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /**
   * M242: the hub answers `exists` for the e-mail OR the mobile, in one sentence the member reads as «my e-mail
   * is refused». Which one is it? Each is asked alone; only an app account counts. Both, neither, or a lookup
   * that fails: null, and the hub's own sentence stands.
   */
  private async takenDetail(email: string, phone: string): Promise<'email' | 'phone' | null> {
    const digits = phone.replace(/\D+/g, '');
    const taken = async (body: { email: string } | { phone: string }): Promise<boolean> => {
      const result = await this.deps.hub.call('member_status', body);
      return result.found === true && result.contact?.has_account === 1;
    };
    try {
      const [byEmail, byPhone] = await Promise.all([email ? taken({ email }) : Promise.resolve(false), /^\d{8,15}$/.test(digits) ? taken({ phone: digits }) : Promise.resolve(false)]);
      return byEmail === byPhone ? null : byEmail ? 'email' : 'phone';
    } catch {
      return null;
    }
  }

  /**
   * M46: sign-in with a Google / Apple identity the server itself verified (social.ts). The hub
   * finds or creates the contact by the verified e-mail (rule 2 — one identity source), already
   * verified, so there is no code step; the same test-environment gates as password login apply.
   */
  async socialLogin(identity: SocialIdentity, ip: string, lang: AppLang = 'ar', source: AppSource = 'app', bundle: SignInBundle = { canPhoneCode: false }): Promise<MemberLoginResult | PhoneFirstResult> {
    this.refuseOldBundle(bundle);
    if (!identity.emailVerified) {
      throw new AuthError('social_email', 'بريد هذا الحساب غير موثّق لدى المزوّد — سجّل بالبريد وكلمة المرور', 403);
    }
    const uuid = newUuid();
    let result: HubResponse;
    try {
      result = await this.deps.hub.call('social_login', {
        uuid,
        ip,
        source,
        provider: identity.provider,
        sub: identity.sub,
        email: identity.email,
        email_verified: 1,
        name: identity.name,
        // M211: while the number comes first, this call only finds an existing account; a new one is created by completeSocialSignup.
        allow_create: this.registrationOpen && !this.phoneProofRequired ? 1 : 0,
        // M122: a first-time social registration stores the app's language at the hub (2.20.0).
        lang,
        page_url: 'app://social',
      });
    } catch (error) {
      if (this.phoneProofRequired && error instanceof HubError && error.code === 'registration_closed') {
        return this.holdSocialSignup(identity, lang, source, bundle);
      }
      if (error instanceof HubError && error.code === 'hub_not_supported') {
        // The hub plugin is older than 2.8.0: say so instead of a generic failure.
        throw new AuthError('social_unsupported', 'الدخول بحساب جوجل أو أبل غير متاح حاليًا — سجّل بالبريد وكلمة المرور', 503);
      }
      throw error;
    }
    const contact = requireContact(result);
    await this.gate(uuid, contact);
    // M157: tell the app when the hub created the account (first social sign-in), so it logs the registration event for ads attribution.
    const created = result.created === 1 || result.created === '1' || result.created === true;
    const signed = await this.signIn(uuid, contact, bundle);
    return created && 'token' in signed ? { ...signed, created: true } : signed;
  }

  /**
   * M211: a first Google/Apple sign-in waits here. A fresh install runs its embedded bundle on the first launch and the
   * update applies on the next one, so that bundle is told to reopen the app instead of getting an account with no number.
   */
  private async holdSocialSignup(identity: SocialIdentity, lang: AppLang, source: AppSource, bundle: SignInBundle): Promise<PhoneFirstResult> {
    if (!bundle.canPhoneFirst) throw new AuthError('phone_first_reopen', 'أغلق التطبيق وافتحه من جديد لإكمال التسجيل', 403);
    const signupToken = await this.requirePhoneCodes().holdSocialSignup({ identity: { provider: identity.provider, sub: identity.sub, email: identity.email, name: identity.name }, lang, source });
    return { pending: false, phoneFirst: true, signupToken, seconds: PHONE_PROOF_SECONDS, name: identity.name, email: identity.email };
  }

  /**
   * M211: the number is proven, so the account is born now, with that number already marked at the hub.
   * M212 (owner, 2026-11-07: «نفس صفحة التسجيل عادي جدا»): the ordinary sign-up form fills the rest (name, category, job,
   * invite code) in the same breath; an invalid invite code is refused BEFORE the account exists.
   */
  async completeSocialSignup(signupToken: string, phoneProof: string, ip: string, profile: SocialSignupProfile = {}): Promise<SignedInResult> {
    const store = this.requirePhoneCodes();
    const held = await store.socialSignup(signupToken);
    if (!held) throw new AuthError('otp_expired', 'انتهت مهلة التسجيل، ابدأ من جديد', 410);
    const proof = await store.proof(phoneProof);
    if (!proof) throw new AuthError('phone_proof_required', 'أكّد رقمك عبر واتساب لإكمال التسجيل', 400);
    const referral = profile.inviteCode?.trim() && this.deps.invites ? await this.deps.invites.prepare(profile.inviteCode) : '';
    const representative = referral ? await this.deps.invites?.isRepresentative(referral) : false;
    const uuid = newUuid();
    const result = await this.deps.hub.call('social_login', {
      uuid,
      ip,
      source: held.source,
      provider: held.identity.provider,
      sub: held.identity.sub,
      email: held.identity.email,
      email_verified: 1,
      name: held.identity.name,
      allow_create: this.registrationOpen ? 1 : 0,
      lang: held.lang,
      page_url: 'app://social',
    });
    let contact = requireContact(result);
    await this.gate(uuid, contact);
    const created = result.created === 1 || result.created === '1' || result.created === true;
    if (created) {
      const patch = await this.deps.hub.call('profile', {
        uuid,
        phone: proof.phone,
        country: proof.country,
        phone_verified: 1,
        ...(profile.name ? { name: profile.name } : {}),
        ...(profile.persona ? { persona: profile.persona } : {}),
        ...(profile.jobTitle ? { job_title: profile.jobTitle } : {}),
        ...(referral ? { referral, ...(representative ? { referral_kind: 'representative' } : {}) } : {}),
      });
      contact = requireContact(patch);
      // M260: a new Google/Apple account, its number proven a moment ago.
      this.deps.onRegistered?.(contact, held.lang);
      if (referral && this.deps.invites) {
        await this.deps.invites.recordFromRegister(contact, Number(patch.referred_by ?? 0), String(patch.referred_name ?? ''), referral);
        await this.deps.invites.onVerified(contact);
      }
    }
    await store.dropSocialSignup(signupToken);
    await store.dropProof(phoneProof);
    const signed = await this.signIn(uuid, contact);
    if (!('token' in signed)) throw new AuthError('otp_expired', 'انتهت مهلة التسجيل، ابدأ من جديد', 410);
    return created ? { ...signed, created: true } : signed;
  }

  /** Dashboard sessions need the e-mailed code (M18). Off by default: the owner turns it on once the mail delay is known. */
  get adminOtpEnabled(): boolean {
    return this.deps.config.ADMIN_OTP === '1' && Boolean(this.deps.otp);
  }

  /** How the dashboard's second step stands, for /health: a code that cannot be mailed locks the dashboard, by design. */
  get adminOtpStatus(): 'off' | 'on' | 'no_mail' {
    if (!this.adminOtpEnabled) return 'off';
    return this.deps.mailer?.configured || this.deps.hub.mode === 'mock' ? 'on' : 'no_mail';
  }

  /** True while the session's e-mailed code is recent enough for the dashboard. */
  adminVerified(session: SessionRecord): boolean {
    if (!session.adminVerifiedAt) return false;
    const { ADMIN_SESSION_HOURS, ADMIN_REMEMBER_DAYS } = this.deps.config;
    const windowMs = session.adminRemember ? ADMIN_REMEMBER_DAYS * 86_400_000 : ADMIN_SESSION_HOURS * 3_600_000;
    return Date.now() - Date.parse(session.adminVerifiedAt) < windowMs;
  }

  /** Dashboard sign-in: the hub checks the password and the admin role (rule 2); with ADMIN_OTP a code goes to the account's e-mail. */
  async adminLogin(login: string, password: string, ip: string, remember = false): Promise<AdminLoginResult> {
    const uuid = newUuid();
    const result = await this.deps.hub.call('login', { uuid, ip, login: normLogin(login), password, page_url: 'app://dashboard' });
    const contact = requireContact(result);
    if (result.pending) {
      const pendingToken = await this.deps.sessions.createPending(uuid, contact.email);
      return { pending: true, pendingToken, email: contact.email, mailSent: result.mail_sent === 1, text: result.text ?? '' };
    }
    // M28: the dashboard admits admins and moderators (hub role `publisher`); sections are gated per level.
    if (contact.is_admin !== 1 && contact.role !== 'publisher') {
      await this.dropVisitor(uuid);
      throw new AuthError('forbidden', 'هذه اللوحة لإدارة النادي فقط', 403);
    }
    const { otp } = this.deps;
    if (!this.adminOtpEnabled || !otp) return this.adminSecondFactor(uuid, contact, false, remember);
    if (this.adminOtpStatus === 'no_mail') {
      await this.dropVisitor(uuid);
      throw new AuthError('otp_mail_off', 'تعذر إرسال رمز الدخول: بريد الخادم غير مهيأ', 503);
    }
    const created = await otp.create(uuid, contact.id, contact.email, (email, code) => this.sendOtp(email, code)).catch(async (error: unknown) => {
      await this.dropVisitor(uuid);
      throw error;
    });
    if (!created.ok) {
      await this.dropVisitor(uuid);
      throw new AuthError('otp_cooldown', `محاولات دخول كثيرة لهذا الحساب، حاول بعد ${Math.ceil(created.waitSeconds / 60)} دقيقة`, 429);
    }
    return { pending: false, otp: true, challengeToken: created.token, email: maskEmail(contact.email), seconds: otp.seconds, resendAfter: OTP_RESEND_GAP_SECONDS };
  }

  async adminResend(challengeToken: string): Promise<{ seconds: number; resendAfter: number }> {
    const otp = this.requireOtp();
    const result = await otp.reissue(challengeToken, (email, code) => this.sendOtp(email, code));
    if (!result.ok) {
      if (result.reason === 'too_soon') throw new AuthError('otp_wait', `انتظر ${result.waitSeconds} ثانية ثم اطلب رمزًا جديدًا`, 429);
      if (result.reason === 'too_many') throw new AuthError('otp_resend_limit', 'تجاوزت عدد مرات إعادة الإرسال، ابدأ الدخول من جديد', 429);
      throw new AuthError('otp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    }
    return { seconds: otp.seconds, resendAfter: OTP_RESEND_GAP_SECONDS };
  }

  async adminVerify(challengeToken: string, code: string, remember = false): Promise<SignedInResult | TotpStepResult | TotpSetupResult> {
    const result = await this.requireOtp().check(challengeToken, code);
    if (!result.ok) {
      if (result.reason === 'bad_code') throw new AuthError('otp_bad_code', `الرمز غير صحيح، باقي ${result.attemptsLeft} محاولات`, 400);
      if (result.reason === 'code_expired') throw new AuthError('otp_code_expired', 'انتهت صلاحية الرمز، اضغط «إعادة الإرسال»', 400);
      if (result.reason === 'locked') throw new AuthError('otp_locked', 'محاولات خاطئة كثيرة، ابدأ الدخول من جديد', 429);
      throw new AuthError('otp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    }
    const { uuid } = result.challenge;
    // The role is read again: the hub may have changed it while the code was on its way.
    const account = await this.deps.hub.call('account', { uuid });
    const contact = account.contact;
    if (!contact || !contact.has_account || (contact.is_admin !== 1 && contact.role !== 'publisher')) {
      await this.dropVisitor(uuid);
      throw new AuthError('forbidden', 'هذه اللوحة لإدارة النادي فقط', 403);
    }
    return this.adminSecondFactor(uuid, contact, true, remember);
  }

  // ---- M140: authenticator app (TOTP) — mandatory for the dashboard with ADMIN_TOTP=1, optional for members.

  get adminTotpEnabled(): boolean {
    return this.deps.config.ADMIN_TOTP === '1' && Boolean(this.deps.totp);
  }

  /** After the password (and the e-mailed code): the authenticator code of an enrolled account, or the enrolment of a new one. */
  private async adminSecondFactor(uuid: string, contact: HubContact, viaOtp: boolean, remember: boolean): Promise<SignedInResult | TotpStepResult | TotpSetupResult> {
    const { totp } = this.deps;
    if (!this.adminTotpEnabled || !totp) return this.issueSession(uuid, contact, viaOtp, false, remember);
    if (await totp.enabled(contact.id)) {
      const stepToken = await totp.beginStep(contact.id, uuid, 'dashboard', viaOtp);
      return { pending: false, totp: true, stepToken, seconds: TOTP_TOKEN_SECONDS };
    }
    const setup = await totp.beginSetup(contact.id, uuid, 'dashboard', viaOtp);
    return { pending: false, totpSetup: true, setupToken: setup.token, secret: setup.secret, uri: otpauthUri(contact.email, setup.secret), seconds: TOTP_TOKEN_SECONDS };
  }

  /** Dashboard: the authenticator code (or a backup code) of an enrolled account ends the sign-in. */
  async adminTotpVerify(stepToken: string, code: string, remember = false): Promise<SignedInResult> {
    const result = await this.requireTotp().checkStep(stepToken, code);
    if (!result.ok) throw totpFailure(result.reason);
    if (result.audience !== 'dashboard') throw new AuthError('totp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    const contact = await this.dashboardContact(result.uuid);
    return this.issueSession(result.uuid, contact, result.adminVerified, true, remember);
  }

  /** Dashboard: the first code of a fresh enrolment proves the app holds the secret; the session starts and the backup codes show once. */
  async adminTotpEnroll(setupToken: string, code: string, remember = false): Promise<EnrolledResult> {
    const result = await this.requireTotp().completeSetup(setupToken, code);
    if (!result.ok) throw totpFailure(result.reason);
    if (result.audience !== 'dashboard' || !result.uuid) throw new AuthError('totp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    const contact = await this.dashboardContact(result.uuid);
    this.notifyTotp(contact.email, 'enabled');
    const signedIn = await this.issueSession(result.uuid, contact, result.adminVerified, true, remember);
    return { ...signedIn, backupCodes: result.backupCodes };
  }

  /** App: the authenticator code of a member who switched the extra protection on ends the sign-in. */
  async totpLogin(stepToken: string, code: string): Promise<SignedInResult> {
    const result = await this.requireTotp().checkStep(stepToken, code);
    if (!result.ok) throw totpFailure(result.reason);
    const account = await this.deps.hub.call('account', { uuid: result.uuid });
    const contact = account.contact;
    if (!contact || !contact.has_account) {
      await this.dropVisitor(result.uuid);
      throw new AuthError('totp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    }
    return this.issueSession(result.uuid, contact, false, true);
  }

  async totpStatus(contactId: number): Promise<TotpStatus> {
    return this.requireTotp().status(contactId);
  }

  /** Account: start (or re-link, which needs a current code) the authenticator; nothing changes until the first code confirms. */
  async totpSetup(session: SessionRecord, code: string | undefined): Promise<{ setupToken: string; secret: string; uri: string; seconds: number }> {
    const totp = this.requireTotp();
    const me = await this.me(session);
    if (await totp.enabled(me.id)) {
      if (!code) throw new AuthError('totp_code_needed', 'أدخل رمز تطبيق المصادقة الحالي أولًا', 400);
      const verified = await totp.verify(me.id, code);
      if (!verified.ok) throw new AuthError('totp_bad_code', 'الرمز غير صحيح', 400);
    }
    const setup = await totp.beginSetup(me.id, null, 'app', false);
    return { setupToken: setup.token, secret: setup.secret, uri: otpauthUri(me.email, setup.secret), seconds: TOTP_TOKEN_SECONDS };
  }

  /** Account: the first code goes live; the backup codes are shown once. */
  async totpConfirm(session: SessionRecord, setupToken: string, code: string): Promise<{ backupCodes: string[] }> {
    const result = await this.requireTotp().completeSetup(setupToken, code);
    if (!result.ok) throw totpFailure(result.reason);
    if (result.contactId !== session.contactId) throw new AuthError('totp_expired', 'انتهت مهلة التفعيل، ابدأ من جديد', 410);
    const me = await this.me(session);
    this.notifyTotp(me.email, 'enabled');
    return { backupCodes: result.backupCodes };
  }

  async totpBackup(session: SessionRecord, code: string): Promise<{ backupCodes: string[] }> {
    const totp = this.requireTotp();
    const verified = await totp.verify(session.contactId, code);
    if (!verified.ok) throw new AuthError(verified.reason === 'none' ? 'totp_off' : 'totp_bad_code', verified.reason === 'none' ? 'الحماية الإضافية غير مفعلة' : 'الرمز غير صحيح', 400);
    const backupCodes = await totp.regenerateBackup(session.contactId);
    if (!backupCodes) throw new AuthError('totp_off', 'الحماية الإضافية غير مفعلة', 400);
    return { backupCodes };
  }

  /** Account: off again with a current code — never for a dashboard account while ADMIN_TOTP is on. */
  async totpDisable(session: SessionRecord, code: string): Promise<void> {
    const totp = this.requireTotp();
    const me = await this.me(session);
    if (this.adminTotpEnabled && (me.isAdmin || me.isModerator)) {
      throw new AuthError('totp_mandatory', 'حسابات إدارة النادي لا يمكنها إيقاف تطبيق المصادقة', 403);
    }
    const verified = await totp.verify(me.id, code);
    if (!verified.ok) throw new AuthError(verified.reason === 'none' ? 'totp_off' : 'totp_bad_code', verified.reason === 'none' ? 'الحماية الإضافية غير مفعلة' : 'الرمز غير صحيح', 400);
    await totp.disable(me.id);
    this.notifyTotp(me.email, 'disabled');
  }

  private requireTotp(): TotpStore {
    if (!this.deps.totp) throw new AuthError('totp_off', 'تطبيق المصادقة غير متاح على هذا الخادم', 503);
    return this.deps.totp;
  }

  /** The role is read again: the hub may have changed it while the code was on its way. */
  private async dashboardContact(uuid: string): Promise<HubContact> {
    const account = await this.deps.hub.call('account', { uuid });
    const contact = account.contact;
    if (!contact || !contact.has_account || (contact.is_admin !== 1 && contact.role !== 'publisher')) {
      await this.dropVisitor(uuid);
      throw new AuthError('forbidden', 'هذه اللوحة لإدارة النادي فقط', 403);
    }
    return contact;
  }

  /** A word to the account's e-mail whenever its authenticator changes; never blocks the action. */
  private notifyTotp(email: string, kind: 'enabled' | 'disabled'): void {
    const text = kind === 'enabled'
      ? ['تم ربط تطبيق المصادقة بحسابك في نادي المستثمرين Investors Club.', 'من الآن يطلب الدخول رمز التطبيق بعد كلمة المرور.', '', 'إذا لم تكن أنت من فعل ذلك فغيّر كلمة مرورك فورًا وتواصل مع إدارة النادي.']
      : ['تم إيقاف الحماية الإضافية (تطبيق المصادقة) على حسابك في نادي المستثمرين Investors Club.', '', 'إذا لم تكن أنت من فعل ذلك فغيّر كلمة مرورك فورًا وتواصل مع إدارة النادي.'];
    void this.deps.mailer?.send({ to: [email], subject: kind === 'enabled' ? 'تم تفعيل الحماية الإضافية على حسابك' : 'تم إيقاف الحماية الإضافية على حسابك', text: text.join('\n') }).catch((error: unknown) => {
      this.deps.log.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'authenticator notice was not mailed');
    });
  }

  async authenticate(token: string, device?: SessionDevice): Promise<SessionRecord | null> {
    return this.deps.sessions.getSession(token, device);
  }

  /** M264 «الجلسات المسجلة»: the address and device a fresh sign-in came from (the routes call it for every one). */
  async noteSignIn(token: string, device: SessionDevice): Promise<void> {
    await this.deps.sessions.noteSignIn(token, device);
  }

  /** M264: the member's own signed-in devices, the latest active first. Records only — never a token. */
  async sessionsOf(session: SessionRecord): Promise<SessionRecord[]> {
    return (await this.deps.sessions.listSessions(session.contactId)).map((item) => item.record);
  }

  /** M264: signs one of the member's OTHER devices out by its public id; false when he has no such session. */
  async endSession(session: SessionRecord, sid: string): Promise<boolean> {
    if (sid === session.sid) return false;
    const ended = await this.deps.sessions.endSessions(session.contactId, (id) => id === sid);
    this.afterEnded(ended);
    return ended.length > 0;
  }

  /** M264: signs every other device out; the one asking stays. */
  async endOtherSessions(session: SessionRecord): Promise<number> {
    if (!session.sid) return 0;
    const ended = await this.deps.sessions.endOthers(session.contactId, session.sid);
    this.afterEnded(ended);
    return ended.length;
  }

  /** The hub forgets each ended visitor too; the app sessions are already gone, so a failed call only logs. */
  private afterEnded(records: SessionRecord[]): void {
    for (const record of records) {
      this.meCache.delete(record.uuid);
      void this.deps.hub.call('logout', { uuid: record.uuid }).catch((error: unknown) => {
        this.deps.log.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'hub logout of an ended device failed; its app session is already gone');
      });
    }
  }

  /** M216: the account was deleted by an admin: no device of his stays signed in, not even for a moment. */
  async endSessions(contactId: number): Promise<void> {
    await this.deps.sessions.endAll(contactId);
    this.forget(contactId);
  }

  /** Drops the cached account of a contact (membership changed outside a session, for example a store purchase). */
  forget(contactId: number): void {
    for (const [uuid, entry] of this.meCache) {
      if (entry.me.id === contactId) this.meCache.delete(uuid);
    }
    this.honoraryCache.delete(contactId);
    // M242: reads already on their way to the hub are older than this moment (see fetchMe).
    if (this.forgottenAt.size > 10_000) this.forgottenAt.clear();
    this.forgottenAt.set(contactId, (this.forgetStamp += 1));
  }

  /**
   * M242: the account this session last got from the hub, when one is still kept. Never a hub call, and never a
   * copy older than `me()` itself would answer (a day): past that age the hub must be asked, so nothing is returned.
   */
  peek(session: SessionRecord): Me | null {
    const cached = this.meCache.get(session.uuid);
    return cached && Date.now() - cached.at < ME_STALE_MAX_MS ? cached.me : null;
  }

  /**
   * M205: whether ANOTHER member holds the honorary membership, for the badge on his «شخصية ومسيرة» page. The hub is
   * asked by contact id (`member_status`, hub 2.28.0) and the yes/no is kept for a few minutes; an older hub, a hub
   * hiccup or an unknown id answer false — the badge is never guessed.
   */
  async honoraryOf(contactId: number | null | undefined): Promise<boolean> {
    if (!contactId) return false;
    const cached = this.honoraryCache.get(contactId);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.value;
    let value = false;
    try {
      const found = await this.deps.hub.call('member_status', { contact_id: contactId });
      value = found.contact?.id === contactId && isHonorary(found.contact);
    } catch {
      value = false;
    }
    this.honoraryCache.set(contactId, { value, at: Date.now() });
    if (this.honoraryCache.size > 2000) this.honoraryCache.clear();
    return value;
  }

  /**
   * M165 (owner, 2026-10-31, «الأبلكيشن بطيء جدًا»): the hub answers `account` in 1.3 s at best and far
   * slower under load, and every app open used to wait for it. A copy younger than a minute is final; an
   * older one (up to a day) is answered at once while the hub is asked in the background, so the app opens
   * on the last known account and the next request already sees the refreshed one. Only a session with no
   * copy at all, or a caller that insists (`fresh`: after a purchase, a persona change), waits for the hub.
   */
  async me(session: SessionRecord, fresh = false): Promise<Me> {
    const cached = this.meCache.get(session.uuid);
    const age = cached ? Date.now() - cached.at : Number.POSITIVE_INFINITY;
    if (!fresh && cached && age < ME_CACHE_MS) return cached.me;
    if (!fresh && cached && age < ME_STALE_MAX_MS) {
      this.revalidate(session.uuid);
      return cached.me;
    }
    return this.fetchMe(session.uuid);
  }

  private async fetchMe(uuid: string): Promise<Me> {
    const startedAt = this.forgetStamp;
    // The app gives up after 15 s: a hub that is slower than 10 s is treated as down, not waited for.
    const result = await this.deps.hub.call('account', { uuid }, { timeoutMs: ME_HUB_TIMEOUT_MS });
    if (!result.contact || !result.contact.has_account) {
      this.meCache.delete(uuid);
      throw new AuthError('session_expired', 'انتهت الجلسة، سجّل الدخول من جديد', 401);
    }
    // M242: the account was forgotten while this read was on its way (a membership activated meanwhile): the
    // caller gets the answer, the cache does not — a copy from before the change would stand for a minute as final.
    if ((this.forgottenAt.get(result.contact.id) ?? 0) > startedAt) return toMe(result.contact);
    return this.remember(uuid, result.contact);
  }

  /** One background refresh per account at a time; a hub failure keeps the stale copy and is retried on the next call. */
  private revalidate(uuid: string): void {
    if (this.revalidating.has(uuid)) return;
    this.revalidating.add(uuid);
    void this.fetchMe(uuid)
      .catch((error: unknown) => {
        // A gone account drops its copy inside fetchMe; everything else is logged and left for the next call.
        if (!(error instanceof AuthError)) this.deps.log.warn({ err: error }, 'account refresh failed');
      })
      .finally(() => this.revalidating.delete(uuid));
  }

  /** The hub's own view of the account, for server-side calls that need more than `Me` (Projects Bank wants the membership period). */
  async contact(session: SessionRecord): Promise<HubContact> {
    const result = await this.deps.hub.call('account', { uuid: session.uuid });
    if (!result.contact || !result.contact.has_account) {
      throw new AuthError('session_expired', 'انتهت الجلسة، سجّل الدخول من جديد', 401);
    }
    this.remember(session.uuid, result.contact);
    // M353: the callers that read the hub's own flag (Projects Bank) meet a banned account as a non-member too.
    return activeBanOf(result.contact.id) ? { ...result.contact, is_member: 0 } : result.contact;
  }

  async updateProfile(session: SessionRecord, patch: ProfilePatch, source?: AppSource, _lang: AppLang = 'ar'): Promise<Me> {
    const body: Record<string, unknown> = { uuid: session.uuid };
    // Hub 2.25.0: the platform rides along so the «اكتمل تسجيل عضو» mail of an older account (no stored source) says Apple / Google.
    if (source) body.source = source;
    // M207: the name is saved as written (the app warns about an odd one, nothing is refused).
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.contactEmail !== undefined) body.contact_email = patch.contactEmail;
    if (patch.jobTitle !== undefined) body.job_title = patch.jobTitle;
    if (patch.company !== undefined) body.company = patch.company;
    if (patch.city !== undefined) body.city = patch.city;
    if (patch.website !== undefined) body.website = patch.website;
    if (patch.bio !== undefined) body.bio = patch.bio;
    if (patch.social !== undefined) body.social = patch.social;
    if (patch.password) body.password = patch.password;
    if (patch.persona !== undefined) body.persona = patch.persona;
    // M147: phone + interests from the completion gate (the hub validates the phone against the country).
    if (patch.memberType !== undefined) body.member_type = patch.memberType;
    if (patch.phone !== undefined) {
      body.phone = hubNumber(patch.phone, patch.country ?? 'sa');
      body.country = patch.country ?? 'sa';
    }
    if (patch.interests !== undefined) {
      body.interests = patch.interests
        .filter(isInterestKey)
        .map((key) => (key === 'other' && patch.interestsOther?.trim() ? `أخرى: ${patch.interestsOther.trim()}` : interestLabel(key)))
        .join('، ');
    }
    const referral = patch.inviteCode?.trim() && this.deps.invites ? await this.deps.invites.prepare(patch.inviteCode) : '';
    if (referral) {
      body.referral = referral;
      if (await this.deps.invites?.isRepresentative(referral)) body.referral_kind = 'representative';
    }
    const result = await this.deps.hub.call('profile', body);
    const contact = requireContact(result);
    if (referral && this.deps.invites) {
      // Hub 2.28.2+ answers who the code belongs to; no answer means the code was not stored.
      const referredBy = Number(result.referred_by ?? 0);
      if (!referredBy) throw new AuthError('invite_unavailable', 'تعذّر حفظ كود الدعوة — امسحه وأكمل، أو تواصل مع الإدارة', 409);
      await this.deps.invites.recordFromRegister(contact, referredBy, String(result.referred_name ?? ''), referral);
      await this.deps.invites.onVerified(contact);
    }
    // A hub plugin older than the persona-aware op_profile silently drops the field: say so instead of pretending.
    if (patch.persona !== undefined && contact.persona !== patch.persona) {
      throw new AuthError('persona_unsupported', 'تغيير الفئة غير متاح حاليًا، حاول لاحقًا', 503);
    }
    return this.remember(session.uuid, contact);
  }

  /**
   * M109d: applies an approved «طلب تغيير الصفة» through the member's own hub visitor uuid
   * (captured at request time). Throws when that hub session is gone — the caller keeps the
   * request pending and asks the admin to retry after the member signs in.
   */
  async applyPersonaFor(uuid: string, persona: Persona): Promise<void> {
    const result = await this.deps.hub.call('profile', { uuid, persona });
    const contact = requireContact(result);
    if (contact.persona !== persona) {
      throw new AuthError('persona_unsupported', 'تغيير الفئة غير متاح حاليًا، حاول لاحقًا', 503);
    }
    this.remember(uuid, contact);
  }

  /**
   * M283: the dashboard sets a member's category directly (members who picked «محايد» by mistake). The hub
   * has no admin op for it, so the change goes through the member's own live app session, the latest first.
   * False when no session of the member still works at the hub (signed out / expired).
   */
  async applyPersonaForContact(contactId: number, persona: Persona): Promise<boolean> {
    for (const { record } of await this.deps.sessions.listSessions(contactId)) {
      try {
        await this.applyPersonaFor(record.uuid, persona);
        return true;
      } catch (error) {
        if (error instanceof AuthError && error.code === 'persona_unsupported') throw error;
      }
    }
    return false;
  }

  async logout(token: string, session: SessionRecord): Promise<void> {
    this.meCache.delete(session.uuid);
    await this.deps.sessions.deleteSession(token);
    try {
      await this.deps.hub.call('logout', { uuid: session.uuid });
    } catch (error) {
      this.deps.log.warn({ err: error }, 'hub logout failed; the app session is already gone');
    }
  }

  /** M197: hub 2.26.3 names the inbox (masked) and the Apple/Google sign-up; an older hub sends neither. */
  async requestReset(login: string, ip: string, country?: string, channel?: 'whatsapp' | 'mail'): Promise<{ sentTo: string; provider: string; via: string }> {
    // M203: `channel` comes from a bundle that can name WhatsApp on its screen; an older one keeps both (hub 2.27.0).
    // M242 (coordinator's decision): the «known to the club, no app account» answer stays on the sign-in route
    // only. The reset keeps the hub's own answers — no new state for a stranger to read here, no extra hub lookup.
    const result = await this.deps.hub.call('reset_request', { login: normLogin(login, country), ip, ...(channel ? { channel } : {}) }).catch(rethrowNoAccount);
    const sentTo = typeof result.sent_to === 'string' ? result.sent_to : '';
    const provider = result.provider === 'apple' || result.provider === 'google' ? result.provider : '';
    const via = result.sent_via === 'whatsapp' ? 'whatsapp' : 'mail';
    return { sentTo, provider, via };
  }

  async confirmReset(login: string, code: string, password: string, ip: string, country?: string): Promise<void> {
    await this.deps.hub.call('reset_confirm', { login: normLogin(login, country), code, password, ip }).catch(rethrowNoAccount);
  }

  /** M117: true when the password matches this account — a hub login check, no session is created. */
  async passwordMatches(session: SessionRecord, password: string): Promise<boolean> {
    const me = await this.me(session);
    try {
      const result = await this.deps.hub.call('login', { uuid: newUuid(), ip: 'delete-check', login: me.email || me.phone /* M272: a number-only account */, password, page_url: 'app://delete-account' });
      return Boolean(result.contact);
    } catch {
      return false;
    }
  }

  /**
   * M241: the Google / Apple twin of `passwordMatches`, for the account that never had a password its owner knows.
   * Sign-in maps a provider identity to its hub account by the provider-verified e-mail alone (`social_login` finds the
   * contact by that e-mail, see `socialLogin`), so a verified token stands for THIS account only when its e-mail is the
   * account's own. The account is re-read through its own session and the hub is never asked to sign the identity in:
   * this check cannot create, verify or touch any account — an identity of another account, or of none, does not match.
   */
  async socialProofMatches(session: SessionRecord, identity: SocialIdentity): Promise<boolean> {
    // Same rule as sign-in: an e-mail the provider does not vouch for maps to no account.
    if (!identity.emailVerified) return false;
    const own = (await this.me(session, true)).email.trim().toLowerCase();
    return own.length > 0 && own === identity.email.trim().toLowerCase();
  }

  async deleteAccount(token: string, session: SessionRecord, password: string): Promise<void> {
    await this.deps.hub.call('delete_account', { uuid: session.uuid, password });
    this.meCache.delete(session.uuid);
    await this.deps.sessions.deleteSession(token);
  }

  private async requirePending(pendingToken: string) {
    const pending = await this.deps.sessions.getPending(pendingToken);
    if (!pending) throw new AuthError('pending_expired', 'انتهت مهلة التحقق، ابدأ من جديد', 410);
    return pending;
  }

  private requireOtp(): AdminOtpStore {
    if (!this.adminOtpEnabled || !this.deps.otp) throw new AuthError('otp_off', 'رمز الدخول غير مفعّل', 404);
    return this.deps.otp;
  }

  /** The code travels in the mail body only: never in the subject, never in a log line. */
  private async sendOtp(email: string, code: string): Promise<void> {
    const { mailer, log } = this.deps;
    const seconds = this.deps.otp?.seconds ?? 60;
    try {
      await mailer?.send({
        to: [email],
        subject: 'رمز دخول لوحة إدارة نادي المستثمرين',
        text: [`رمز الدخول إلى لوحة الإدارة: ${code}`, `صالح لمدة ${seconds} ثانية ولمرة واحدة فقط.`, '', 'إذا لم تكن أنت من يحاول الدخول الآن فغيّر كلمة مرورك فورًا.'].join('\n'),
      });
    } catch (error) {
      log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'dashboard sign-in code was not mailed');
      throw new AuthError('otp_mail_failed', 'تعذر إرسال رمز الدخول الآن، حاول بعد قليل', 503);
    }
  }

  private async dropVisitor(uuid: string): Promise<void> {
    try {
      await this.deps.hub.call('logout', { uuid });
    } catch {
      // Best effort: the visitor row is harmless without a session.
    }
  }

  private async gate(uuid: string, contact: HubContact): Promise<void> {
    if (!this.adminOnly || contact.is_admin === 1) return;
    await this.dropVisitor(uuid);
    throw new AuthError('admin_only', 'النسخة التجريبية متاحة لحسابات إدارة النادي فقط', 403);
  }

  /**
   * A member sign-in: straight to a session, unless the account switched the authenticator on (M140) or the WhatsApp
   * code applies (M203). A fresh registration passes no bundle: it has just proven itself with its code.
   */
  private async signIn(uuid: string, contact: HubContact, bundle?: SignInBundle): Promise<MemberLoginResult> {
    const { totp } = this.deps;
    if (totp && (await totp.enabled(contact.id))) {
      const stepToken = await totp.beginStep(contact.id, uuid, 'app', false);
      return { pending: false, totp: true, stepToken, seconds: TOTP_TOKEN_SECONDS };
    }
    if (bundle && (await this.needsPhoneCode(contact, bundle))) return this.beginPhoneStep(uuid, contact);
    return this.issueSession(uuid, contact, false, false);
  }

  // ---- M203: WhatsApp as the proof of identity.

  private get phoneCodeOn(): boolean {
    return this.deps.config.PHONE_CODE_MODE !== 'off' && Boolean(this.deps.phoneCodes) && (this.deps.whatsappEnabled?.() ?? false);
  }

  // ---- M259 (owner, 2026-11-19: «الدخول برمز واتساب بدل كلمة المرور»): the WhatsApp code alone signs a member in.

  private codeLoginHub: { known: boolean; at: number } | null = null;

  /**
   * Whether the sign-in screen offers «الدخول برمز واتساب»: the switch, the WhatsApp code, and a hub that knows the
   * op (asked once every ten minutes, with an empty number that links nothing).
   */
  async codeLoginReady(): Promise<boolean> {
    if (this.deps.config.CODE_LOGIN === 'off' || !this.phoneCodeOn) return false;
    if (this.codeLoginHub && Date.now() - this.codeLoginHub.at < 10 * 60_000) return this.codeLoginHub.known;
    let known = true;
    try {
      await this.deps.hub.call('phone_login', { check: 1, phone: '', country: 'sa', ip: 'probe', source: 'app-ios' });
    } catch (error) {
      // Any refusal but «unknown op» comes from the op itself (the empty number is refused by it).
      known = !(error instanceof HubError && (error.code === 'hub_not_supported' || error.code === 'forbidden' || error.code === 'hub_unreachable' || error.code === 'hub_config'));
    }
    this.codeLoginHub = { known, at: Date.now() };
    return known;
  }

  /**
   * The member typed his number and asked for a code. Nothing is sent before the hub says this number signs in by
   * code: ONE active account, its number already proven on WhatsApp, not staff. The code goes on WhatsApp only.
   */
  async startCodeLogin(phone: string, country: string, ip: string, source: AppSource = 'app'): Promise<PhoneStepResult> {
    if (!(await this.codeLoginReady())) throw new AuthError('code_login_off', 'الدخول برمز واتساب غير متاح حاليًا، سجّل الدخول بكلمة المرور', 503);
    const store = this.requirePhoneCodes();
    const digits = plainNumber(phone, country);
    let known: HubResponse;
    try {
      known = await this.deps.hub.call('phone_login', { check: 1, ip, source, phone: digits, country, ...this.unprovenOk() });
    } catch (error) {
      throw codeLoginRefusal(error);
    }
    if (known.eligible !== 1 || typeof known.contact_id !== 'number') throw new AuthError('code_login_off', 'الدخول برمز واتساب غير متاح حاليًا، سجّل الدخول بكلمة المرور', 503);
    if (!(await store.spendCodeLogin(known.contact_id, this.deps.config.CODE_LOGIN_DAILY))) {
      throw new AuthError('code_login_spent', 'استخدمت رموز الدخول المتاحة لهذا اليوم. سجّل الدخول بكلمة المرور أو حاول غدًا', 429);
    }
    const dial = COUNTRIES.find((item) => item.code === country)?.dial.replace(/\D+/g, '') ?? '';
    const target = typeof known.phone_local === 'string' && known.phone_local ? known.phone_local : `${dial}${digits}`;
    const begun = await store.begin({ keepUnsent: (await this.readyMessageTo()) !== null, purpose: 'codelogin', uuid: newUuid(), contactId: known.contact_id, phone: target, newPhone: digits, country, email: '', lang: typeof known.lang === 'string' ? known.lang : '' });
    if (!begun.ok) throw phoneCodeProblem(begun);
    return this.phoneStepAnswer(begun, target, '');
  }

  /**
   * The code was right: the hub links this sign-in to the account of that number (it checks the account again), and
   * the session starts. An account with an authenticator app still passes its own step; there is no second WhatsApp code.
   */
  async confirmCodeLogin(stepToken: string, code: string, ip: string, source: AppSource = 'app'): Promise<MemberLoginResult> {
    const step = await this.checkPhoneCode(stepToken, code, 'codelogin');
    let result: HubResponse;
    try {
      result = await this.deps.hub.call('phone_login', { uuid: step.uuid, ip, source, phone: step.newPhone ?? '', country: step.country ?? 'sa', page_url: 'app://code-login', ...this.unprovenOk() });
    } catch (error) {
      throw codeLoginRefusal(error);
    }
    let contact = requireContact(result);
    await this.gate(step.uuid, contact);
    // M272: with CODE_LOGIN_UNPROVEN the right code on WhatsApp is the number's proof from here on.
    if (contact.phone_verified === 0 && step.via === 'whatsapp') {
      contact = requireContact(await this.deps.hub.call('profile', { uuid: step.uuid, phone_verified: 1 }));
      this.toldProven(contact, 'signin');
    }
    return this.signIn(step.uuid, contact);
  }

  /**
   * M365-2: a passkey proved the member and the hub linked `uuid` to his account (auth/passkeys.ts). The sign-in ends
   * where a WhatsApp-code sign-in ends (`confirmCodeLogin`): the same gate and the same session — but NOT the authenticator step of an
   * account that switched one on, the same session.
   */
  async finishPasskeyLogin(uuid: string, contact: HubContact): Promise<MemberLoginResult> {
    await this.gate(uuid, contact);
    // Owner, 2026-12-17 («نعم ولو مفيش بصمة يقدر يستخدم التطبيق»): the face or fingerprint is enough for an account with
    // «حماية إضافية» — a passkey is the phone plus its owner's biometrics, checked by the server (user verification is
    // required in `PasskeyService`), so no authenticator code is asked after it. Every other way in (WhatsApp code,
    // password, Apple / Google) goes through `signIn` and still stops at the authenticator step. Decided here, on
    // the server: the app cannot skip the step by itself.
    return this.issueSession(uuid, contact, false, false);
  }

  private unprovenOk(): { unproven_ok?: 1 } {
    return this.deps.config.CODE_LOGIN_UNPROVEN === 'on' ? { unproven_ok: 1 } : {};
  }

  /** M211: the sign-up confirms the number before the account exists. */
  get phoneProofRequired(): boolean {
    return this.registrationOpen && this.phoneCodeOn;
  }

  /** M211: «تأكيد الرقم» on the sign-up form. WhatsApp only: a mailed code proves nothing about a number. */
  async startPhoneProof(phone: string, country: string, lang: AppLang): Promise<PhoneStepResult> {
    return (await this.signupProof(phone, country, lang)).step;
  }

  private async signupProof(phone: string, country: string, lang: AppLang): Promise<{ step: PhoneStepResult; emailOptional: boolean }> {
    if (!this.phoneProofRequired) throw new AuthError('phone_code_off', 'رمز واتساب غير مفعّل', 404);
    const store = this.requirePhoneCodes();
    const digits = plainNumber(phone, country);
    const known =await this.deps.hub.call('phone_check', { phone: digits, country }).catch((error: unknown) => {
      if (error instanceof HubError && error.code === 'hub_not_supported') return null;
      throw error;
    });
    if (known?.taken === 1) throw new AuthError('exists', 'يوجد حساب بهذا الرقم، سجّل الدخول أو استخدم «نسيت كلمة المرور»', 409);
    const dial = COUNTRIES.find((item) => item.code === country)?.dial.replace(/\D+/g, '') ?? '';
    const target = typeof known?.phone_local === 'string' && known.phone_local ? known.phone_local : `${dial}${digits}`;
    if (!(await store.spendDaily(this.deps.config.PHONE_PROOF_DAILY_CAP))) {
      this.deps.log.warn('sign-up WhatsApp codes reached the daily ceiling');
      throw new AuthError('phone_proof_busy', 'تعذر إرسال الرمز الآن، حاول لاحقًا أو تواصل مع الدعم', 503);
    }
    // No account yet: the store's hourly budget hangs on the number itself, as a negative id no contact can have.
    const begun = await store.begin({ keepUnsent: (await this.readyMessageTo()) !== null, purpose: 'signup', uuid: newUuid(), contactId: -Number(`${dial}${digits}`.slice(-15)), phone: target, newPhone: digits, country, email: '', lang });
    if (!begun.ok) throw phoneCodeProblem(begun);
    const step = await this.phoneStepAnswer(begun, target, '');
    return { step, emailOptional: known?.email_optional === 1 };
  }

  async confirmPhoneProof(stepToken: string, code: string): Promise<{ proof: string; seconds: number }> {
    const step = await this.checkPhoneCode(stepToken, code, 'signup');
    const proof = await this.requirePhoneCodes().issueProof({ phone: step.newPhone ?? '', country: step.country ?? 'sa', local: step.phone });
    return { proof, seconds: PHONE_PROOF_SECONDS };
  }

  /** With `strict` a number changes only through its code; a direct profile save is refused. */
  get phonePatchClosed(): boolean {
    return this.phoneCodeOn && this.deps.config.PHONE_CODE_MODE === 'strict';
  }

  /** `strict`: an older bundle cannot draw the step, so it is told to update instead of passing without a code. */
  private refuseOldBundle(bundle: SignInBundle): void {
    if (this.phoneCodeOn && this.deps.config.PHONE_CODE_MODE === 'strict' && !bundle.canPhoneCode) {
      throw new AuthError('phone_code_update', 'حدّث التطبيق لتسجيل الدخول', 403);
    }
  }

  /**
   * Every new sign-in, Apple and Google included: a session that stays open asks for nothing. No number yet = the
   * completion gate asks for it with its code. Older hubs (no `phone_verified`) and the store reviewers pass straight,
   * and so does an account whose number an admin vouched for (M204).
   */
  private async needsPhoneCode(contact: HubContact, bundle: SignInBundle): Promise<boolean> {
    if (!this.phoneCodeOn || !bundle.canPhoneCode) return false;
    if (contact.phone_verified === undefined || !String(contact.phone ?? '').trim()) return false;
    if (this.phoneCodeExempt(contact)) return false;
    // M204: an older account keeps signing in as it always did until its number is proven.
    // M272: unless it just asked to sign in by code and was sent to its password — this step proves the number.
    if (!bundle.confirmNumber && this.legacyUnproven(contact.id, contact.phone_verified === 1)) return false;
    return (await this.deps.phoneCodes?.waiver(contact.id)) == null;
  }

  /** M204: from before the WhatsApp sign-up and its number still unproven: no code at sign-in, no reminder. */
  private legacyUnproven(contactId: number, proven: boolean): boolean {
    return !proven && Boolean(this.deps.legacy?.has(contactId));
  }

  /**
   * M204: what the app needs beside the account, per answer. `phoneRequired` holds for old and new accounts alike: the
   * reminder may be silent, but a new dealing waits for the number (owner: «اللي تعامل جديد اجباري ياكد رقم واتس اب»).
   */
  async accountFlags(me: Me): Promise<{ phoneConfirmDue: boolean; phoneRequired: boolean; phoneMandatory: boolean; legacyAccount: boolean }> {
    const legacyAccount = Boolean(this.deps.legacy?.has(me.id));
    const open = this.phoneCodeOn && me.phoneVerified === false && !this.phoneCodeExempt(me);
    const phoneRequired = open && (await this.deps.phoneCodes?.waiver(me.id)) == null;
    // M288: old and new accounts alike. With WhatsApp down `phoneCodeOn` is false, so nobody is locked out by an outage;
    // the store reviewers (PHONE_CODE_EXEMPT) and a number an admin vouched for never meet the cover.
    const phoneMandatory = phoneRequired && this.deps.config.PHONE_PROOF_MANDATORY !== 'off';
    return { phoneConfirmDue: phoneRequired && !legacyAccount && Boolean(String(me.phone ?? '').trim()), phoneRequired, phoneMandatory, legacyAccount };
  }

  /**
   * M288 `strict`: this session's account may do nothing but prove its number. Asked by the session guard for every
   * signed-in route outside the short list there. A doubt (the hub does not answer) never locks anybody.
   */
  async phoneLocked(session: SessionRecord, gateHeader: unknown): Promise<boolean> {
    if (this.deps.config.PHONE_PROOF_MANDATORY !== 'strict' || !this.phoneCodeOn || !canPhoneCode(gateHeader)) return false;
    try {
      return (await this.accountFlags(await this.me(session))).phoneRequired;
    } catch {
      return false;
    }
  }

  /** M296: public — the WhatsApp reminder for unproven numbers leaves the same accounts alone. */
  phoneCodeExempt(contact: { email: string }): boolean {
    const exempt = this.deps.config.PHONE_CODE_EXEMPT.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
    return exempt.includes(String(contact.email ?? '').trim().toLowerCase());
  }

  /** M203 (owner, 2026-11-06): any account with an unconfirmed number is told so, open session or not. */
  async phoneConfirmDue(me: Me): Promise<boolean> {
    return (await this.accountFlags(me)).phoneConfirmDue;
  }

  /**
   * M204: the dashboard's «تأكيد الرقم يدويًا». A member the WhatsApp code cannot reach writes to the support line;
   * the admin who checked him vouches for the number, and the account signs in without the code from then on.
   */
  async setPhoneWaiver(contactId: number, admin: string, on: boolean): Promise<PhoneCodeWaiver | null> {
    const store = this.requirePhoneCodes();
    if (!on) {
      await store.unwaive(contactId);
      this.deps.log.info({ contactId, admin }, 'phone code waiver removed');
      return null;
    }
    const waiver = await store.waive(contactId, admin);
    this.deps.log.info({ contactId, admin }, 'phone number vouched for by an admin');
    return waiver;
  }

  /** M336: the latest request of any live session (touched hourly) — when the member last used the app, not the last sign-in. */
  async lastActiveOf(contactId: number): Promise<string | null> {
    const [latest] = await this.deps.sessions.listSessions(contactId);
    return latest?.record.lastSeenAt ?? null;
  }

  /** M347: the same for every account at once (one read, cached five minutes) — the members list's «آخر نشاط». */
  lastActiveAll(): Promise<Map<number, string>> {
    return this.deps.sessions.lastActiveAll();
  }

  async phoneWaiverOf(contactId: number): Promise<PhoneCodeWaiver | null> {
    return (await this.deps.phoneCodes?.waiver(contactId)) ?? null;
  }

  /** M203: the registered number proves itself from an open session. */
  async startPhoneConfirm(session: SessionRecord): Promise<PhoneStepResult> {
    const contact = await this.contact(session);
    if (!this.phoneCodeOn || !String(contact.phone ?? '').trim()) throw new AuthError('phone_code_off', 'رمز واتساب غير مفعّل', 404);
    const email = mailAddressOf(contact);
    const begun = await this.requirePhoneCodes().begin({ keepUnsent: (await this.readyMessageTo()) !== null, purpose: 'number', uuid: session.uuid, contactId: contact.id, phone: contact.phone, email, lang: contact.lang ?? '' });
    if (!begun.ok) throw phoneCodeProblem(begun);
    return this.phoneStepAnswer(begun, contact.phone, email);
  }

  private requirePhoneCodes(): PhoneCodeStore {
    if (!this.deps.phoneCodes) throw new AuthError('phone_code_off', 'رمز واتساب غير مفعّل', 404);
    return this.deps.phoneCodes;
  }

  private async phoneStepAnswer(begun: Extract<PhoneCodeBegin, { ok: true }>, phone: string, email: string): Promise<PhoneStepResult> {
    const to = await this.readyMessageTo();
    return {
      pending: false,
      phoneStep: true,
      stepToken: begun.token,
      via: begun.via,
      phone: maskNumber(phone),
      email: maskEmail(email),
      seconds: PHONE_CODE_SECONDS,
      resendAfter: PHONE_CODE_RESEND_SECONDS,
      ...(to ? { sent: begun.sent, reply: { to, text: readyMessage(begun.lang, begun.reply), code: begun.reply } } : {}),
    };
  }

  /** M343: the club's WhatsApp number, for a bundle that draws the ready-message button. Null = the code is the only road. */
  private async readyMessageTo(): Promise<string | null> {
    if (bundleScope.getStore()?.waReply !== true) return null;
    return (await this.deps.clubWhatsapp?.().catch(() => null)) ?? null;
  }

  /** M343 «أكواد واتساب»: the code steps of the last days, counts only. */
  async phoneCodeTally(days: number) {
    return (await this.deps.phoneCodes?.tally(days)) ?? null;
  }

  /** M343: what the code screen asks every few seconds. A step that is gone answers `gone`, never an error. */
  async phoneStepState(stepToken: string): Promise<{ state: PhoneCodeState }> {
    return { state: await this.requirePhoneCodes().state(stepToken) };
  }

  /**
   * M343: Meta's webhook handed over a member's own WhatsApp message. One that carries the word of that number's
   * live step proves the number; the member is told so in the chat he has just opened (a plain answer inside the
   * service window, no template and no charge). A message that looks like the ready one but fits no live step is told
   * to ask again; every other message is left to the people who read the club's WhatsApp.
   */
  async phoneInbound(from: string, text: string): Promise<boolean> {
    const hit = await this.deps.phoneCodes?.inbound(from, text);
    // Only the app's own message, as it was written: a member who names the club in a question gets no machine answer.
    const ready = /Investors Club:\s*[\d٠-٩۰-۹]{4}\s*$/i.test(text);
    if (!hit?.matched && !ready) return false;
    const english = hit ? hit.lang === 'en' : !/[؀-ۿ]/.test(text);
    const answer = hit?.matched
      ? english
        ? 'Your number is confirmed ✅ Go back to the Investors Club app to continue. If you did not ask for this, ignore this message.'
        : 'تم تأكيد رقمك ✅ عُد إلى تطبيق Investors Club لإكمال الدخول. إذا لم تطلب ذلك، تجاهل هذه الرسالة.'
      : english
        ? 'This request has expired or the number in the message was changed. Open the Investors Club app and tap the WhatsApp message button again.'
        : 'انتهت مهلة هذا الطلب أو تغيّر الرقم الذي في الرسالة. افتح تطبيق Investors Club واضغط زر رسالة واتساب من جديد.';
    await this.deps.answerOnWhatsapp?.(from, answer)?.catch((error: unknown) => this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'the answer to a ready WhatsApp message did not leave'));
    return hit?.matched === true;
  }

  private async beginPhoneStep(uuid: string, contact: HubContact): Promise<PhoneStepResult> {
    const email = mailAddressOf(contact);
    const begun = await this.requirePhoneCodes().begin({ keepUnsent: (await this.readyMessageTo()) !== null, purpose: 'signin', uuid, contactId: contact.id, phone: contact.phone, email, lang: contact.lang ?? '' });
    if (!begun.ok) {
      await this.dropVisitor(uuid);
      throw phoneCodeProblem(begun);
    }
    return this.phoneStepAnswer(begun, contact.phone, email);
  }

  /**
   * The code ends the sign-in. A code that travelled on WhatsApp marks the number at the hub; one that went to the e-mail
   * lets the member in but proves nothing about the number, so `fixPhone` sends the app to the number field.
   */
  async phoneLogin(stepToken: string, code: string): Promise<SignedInResult & { fixPhone: boolean }> {
    const step = await this.checkPhoneCode(stepToken, code, 'signin');
    const account = await this.deps.hub.call('account', { uuid: step.uuid });
    let contact = account.contact;
    if (!contact || !contact.has_account) throw new AuthError('otp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    if (step.via === 'whatsapp' && contact.phone_verified !== 1) {
      contact = requireContact(await this.deps.hub.call('profile', { uuid: step.uuid, phone_verified: 1 }));
      this.toldProven(contact, 'signin');
    }
    const signed = await this.issueSession(step.uuid, contact, false, false);
    return { ...signed, fixPhone: step.via === 'email' };
  }

  /** The completion gate and the profile editor: a number is saved only after its code. */
  async startPhoneChange(session: SessionRecord, typed: string, country: string, source?: AppSource, lang: AppLang = 'ar'): Promise<PhoneStepResult | { saved: true; me: Me }> {
    const phone = hubNumber(typed, country);
    const contact = await this.contact(session);
    // Switch off, an older hub or a store reviewer: the number is saved as it always was.
    if (!this.phoneCodeOn || contact.phone_verified === undefined || this.phoneCodeExempt(contact)) {
      return { saved: true, me: await this.updateProfile(session, { phone, country }, source, lang) };
    }
    const dry = await this.deps.hub.call('profile', { uuid: session.uuid, phone, country, dry_run: 1 });
    const target = typeof dry.phone_local === 'string' && dry.phone_local ? dry.phone_local : phone;
    const email = mailAddressOf(contact);
    const begun = await this.requirePhoneCodes().begin({ keepUnsent: (await this.readyMessageTo()) !== null, purpose: 'number', uuid: session.uuid, contactId: contact.id, phone: target, newPhone: phone, country, email, lang: contact.lang ?? '' });
    if (!begun.ok) throw phoneCodeProblem(begun);
    return this.phoneStepAnswer(begun, target, email);
  }

  async confirmPhoneChange(session: SessionRecord, stepToken: string, code: string, source?: AppSource): Promise<Me> {
    const owner = await this.requirePhoneCodes().peek(stepToken);
    if (owner && owner.contactId !== session.contactId) throw new AuthError('otp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    const step = await this.checkPhoneCode(stepToken, code, 'number');
    // M203: no new number = the registered one confirming itself; a code that fell to the e-mail proves nothing about it.
    if (step.newPhone === undefined) {
      if (step.via !== 'whatsapp') return this.fetchMe(session.uuid);
      const proven = requireContact(await this.deps.hub.call('profile', { uuid: session.uuid, phone_verified: 1 }));
      this.toldProven(proven, 'app');
      return this.remember(session.uuid, proven);
    }
    // M288: a proven member who only changes his number is no news; an unproven account that proves a new one is.
    const wasProven = step.via === 'whatsapp' ? (await this.deps.hub.call('account', { uuid: session.uuid }).catch(() => null))?.contact?.phone_verified !== 0 : true;
    const result = await this.deps.hub.call('profile', {
      uuid: session.uuid,
      phone: step.newPhone,
      country: step.country ?? 'sa',
      ...(step.via === 'whatsapp' ? { phone_verified: 1 } : {}),
      ...(source ? { source } : {}),
    });
    if (!wasProven) this.toldProven(requireContact(result), 'app');
    return this.remember(session.uuid, requireContact(result));
  }

  /** M288: the management's mail about an older account that has just proven its number. It never breaks the proof. */
  private toldProven(contact: HubContact, how: 'signin' | 'app'): void {
    try {
      this.deps.onPhoneProven?.(contact, how);
    } catch (error) {
      this.deps.log.warn({ err: error }, 'phone-proven notice failed');
    }
  }

  async resendPhoneCode(stepToken: string): Promise<{ via: PhoneCodeVia; seconds: number; resendAfter: number }> {
    const result = await this.requirePhoneCodes().resend(stepToken);
    if (!result.ok) {
      if (result.reason === 'too_soon') throw new AuthError('otp_wait', `انتظر ${result.waitSeconds} ثانية ثم اطلب رمزًا جديدًا`, 429);
      if (result.reason === 'too_many') throw new AuthError('otp_resend_limit', 'تجاوزت عدد مرات إعادة الإرسال، ابدأ الدخول من جديد', 429);
      // M211: Meta reported the number has no WhatsApp; the sign-up has no other road, so the member is told so.
      if (result.reason === 'send_failed' && (await this.requirePhoneCodes().peek(stepToken))?.unreachable) {
        throw new AuthError('phone_no_whatsapp', 'هذا الرقم غير مفعّل على واتساب، اكتب رقمًا مفعّلًا لإكمال التسجيل', 400);
      }
      if (result.reason === 'send_failed') throw new AuthError('phone_code_send_failed', 'تعذر إرسال الرمز الآن، حاول بعد قليل أو تواصل مع الدعم', 503);
      throw new AuthError('otp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    }
    return { via: result.via, seconds: PHONE_CODE_SECONDS, resendAfter: PHONE_CODE_RESEND_SECONDS };
  }

  private async checkPhoneCode(stepToken: string, code: string, purpose: PhoneCodePurpose) {
    const result = await this.requirePhoneCodes().check(stepToken, code);
    if (!result.ok) {
      if (result.reason === 'bad_code') throw new AuthError('otp_bad_code', `الرمز غير صحيح، باقي ${result.attemptsLeft} محاولات`, 400);
      if (result.reason === 'code_expired') throw new AuthError('otp_code_expired', 'انتهت صلاحية الرمز، اضغط «إعادة الإرسال»', 400);
      if (result.reason === 'locked') throw new AuthError('otp_locked', 'محاولات خاطئة كثيرة، ابدأ الدخول من جديد', 429);
      throw new AuthError('otp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    }
    if (result.step.purpose !== purpose) throw new AuthError('otp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
    return result.step;
  }

  /**
   * M204: the copy of a sign-in or number code that goes out BY ITSELF when WhatsApp did not carry it (Meta refused the
   * send, or reported it undelivered). Never the member's choice. The code travels in the mail body only.
   */
  async mailPhoneCode(email: string, code: string, lang: string): Promise<boolean> {
    const en = lang === 'en';
    if (!email || !this.deps.mailer) return false;
    try {
      await this.deps.mailer.send({
        to: [email],
        subject: en ? 'Your Investors Club code' : 'رمز الدخول إلى Investors Club',
        text: (en
          ? ['We could not reach your number on WhatsApp, so your code is here.', `Your code: ${code}`, 'It is valid for 10 minutes. If this was not you, change your password.']
          : ['تعذّر وصول الرسالة إلى رقمك على واتساب، لذلك أرسلنا رمزك هنا.', `رمزك: ${code}`, 'صالح لمدة 10 دقائق. إذا لم تكن أنت فغيّر كلمة مرورك فورًا.']
        ).join('\n'),
      });
      return true;
    } catch (error) {
      this.deps.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'phone code fallback was not mailed');
      return false;
    }
  }

  private async issueSession(uuid: string, contact: HubContact, adminVerified: boolean, totpVerified: boolean, remember = false): Promise<SignedInResult> {
    const token = await this.deps.sessions.createSession(uuid, contact.id, adminVerified, totpVerified, remember);
    return { pending: false, token, me: this.remember(uuid, contact) };
  }

  private remember(uuid: string, contact: HubContact): Me {
    const me = toMe(contact);
    this.meCache.set(uuid, { me, at: Date.now() });
    if (this.meCache.size > 5_000) this.meCache.clear();
    return me;
  }
}

function totpFailure(reason: 'gone' | 'bad_code' | 'locked'): AuthError {
  if (reason === 'bad_code') return new AuthError('totp_bad_code', 'الرمز غير صحيح، تأكد من وقت جهازك وحاول مرة أخرى', 400);
  if (reason === 'locked') return new AuthError('totp_locked', 'محاولات خاطئة كثيرة، ابدأ الدخول من جديد', 429);
  return new AuthError('totp_expired', 'انتهت مهلة الدخول، ابدأ من جديد', 410);
}

function newUuid(): string {
  return `app-${randomUUID()}`;
}

/** M211: a number as the form holds it: national digits, no stray zero; left as typed when it holds no digit, so the hub answers. */
function plainNumber(phone: string, country: string | undefined): string {
  return nationalDigits(phone, country) || phone;
}

function requireContact(result: HubResponse): HubContact {
  if (!result.contact) throw new AuthError('hub_error', 'استجابة غير مكتملة من النادي', 502);
  return result.contact;
}
