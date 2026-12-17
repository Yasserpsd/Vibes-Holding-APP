import { useQuery } from '@tanstack/react-query';

import { getLang } from '@/i18n';

import { apiGet, apiRequest } from './client';
import type { GateField } from './gateFields';

// Mirrors server/src/auth/service.ts and server/src/auth/routes.ts.
export type Persona = 'neutral' | 'entrepreneur' | 'investor';
export type MembershipStatus = 'unactivated' | 'active' | 'expired';

export type Membership = {
  status: MembershipStatus;
  /**
   * M205: 'honorary' = «عضوية شرفية», given by the administration only (the hub stores it). Always active, with no days
   * left and no end date; absent from a server before M205.
   */
  kind?: 'annual' | 'honorary' | 'partner';
  daysLeft: number | null;
  endDate: string | null;
  aiDailyLimit: number;
  aiDailyLeft: number | null;
};

/** M353: the club's ban on this account. `until` = when a 30-day ban ends; null on a permanent one. */
export type AccountBan = { permanent: boolean; startedAt: string; until: string | null };

export type Me = {
  id: number;
  name: string;
  email: string;
  phone: string;
  persona: Persona | '';
  personaLabel: string;
  /** M203: the current number received a WhatsApp code; null on an older hub, none from an older server. */
  phoneVerified?: boolean | null;
  /** M206: no membership and no invite code yet; absent on an older server. */
  inviteOpen?: boolean;
  /** M203: the server asks the app to show the «أكّد رقمك» alert. */
  phoneConfirmDue?: boolean;
  /** M204: the number is unproven: a new dealing (booking, payment, request) asks for it first (lib/whatsappGate). */
  phoneRequired?: boolean;
  /** M288: the unproven number closes the whole app until its WhatsApp code (the cover in WhatsappVerify). */
  phoneMandatory?: boolean;
  /** M204: an account from before the WhatsApp sign-up: no reminder popup opens for it. */
  legacyAccount?: boolean;
  /** M147: what the sign-in gate still needs (empty = complete); an older server sends none. */
  profileMissing?: ProfileMissing[];
  /** M156: the real address given over an Apple «Hide My Email» relay ('' until given); an older server sends none. */
  contactEmail?: string;
  /** M156: true when the account's e-mail is an Apple private relay. */
  emailRelay?: boolean;
  bio: string;
  jobTitle: string;
  company: string;
  /** M69: «فرد / شركة» chosen at registration; an older server sends none. */
  memberType?: 'individual' | 'company' | '';
  city: string;
  website: string;
  social: string;
  avatarUrl: string;
  verified: boolean;
  isAdmin: boolean;
  membership: Membership;
  /** M353: set while the club's ban runs (the server then answers the membership as not active). Absent on an older server. */
  ban?: AccountBan | null;
  /** M30: the number on the membership card; an older server sends none and the card hides it. */
  cardNumber?: string;
  /** M109e: the same data in English (name transliterated) when the app asks in English; an older server sends none. */
  en?: { name: string; jobTitle: string; company: string; city: string; bio: string } | null;
};

/**
 * M109e: the member's data as THIS language displays it — the English app shows the translated
 * block (nothing stays Arabic on the card), the Arabic app the registered data. Display only:
 * the profile editor keeps editing the registered originals.
 */
export function displayProfile(me: Me): { name: string; jobTitle: string; company: string; city: string; bio: string } {
  const { name, jobTitle, company, city, bio } = me;
  return getLang() === 'en' && me.en ? me.en : { name, jobTitle, company, city, bio };
}

/** M109d: the member's own «طلب تغيير الصفة» as the server reports it. */
export type PersonaChangeRequest = {
  id: string;
  to: Persona;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  decidedAt: string | null;
  adminNote: string | null;
};

/** M64: `nameEn` arrives with the world country list; an older server sends none.
 * M128: `min`/`max`/`starts` describe the country's mobile numbers (length and leading digits)
 * so the app can flag a wrong number as it is typed; an older server sends none. */
export type Country = {
  code: string;
  name: string;
  nameEn?: string;
  dial: string;
  flag: string;
  example: string;
  pattern: string;
  min?: number;
  max?: number;
  starts?: string[];
};

export type AuthConfig = {
  countries: Country[];
  personas: { key: Persona; label: string }[];
  phonePolicy: string;
  emailPolicy: string;
  registrationOpen: boolean;
  /** M211: the sign-up confirms the number on WhatsApp before the account exists. */
  phoneProofRequired?: boolean;
  /** M259: the server and the hub can sign a member in with a WhatsApp code alone; an older server sends nothing. */
  codeLogin?: boolean;
  /** M272: the server answers the gate's one number field (`/api/auth/quick/start`); an older server sends nothing. */
  quickEntry?: boolean;
  /** M365-1: which WhatsApp code template an Android handshake gets; `zero_tap` = the code fills itself and the code screen says so. An older server sends nothing. */
  waAutofill?: 'off' | 'one_tap' | 'zero_tap';
  /** M262: the server takes a sign-up without a password (the number is proven here and the code sign-in works); an older server sends nothing. */
  passwordOptional?: boolean;
  /** M263: the server starts the account deletion with the code alone; an older server sends nothing and wants the password. */
  deleteByCode?: boolean;
  /** M264: the server lists the account's signed-in devices («الجلسات المسجلة»); an older server sends nothing and the row stays hidden. */
  deviceSessions?: boolean;
  /** M267: this server can hand the membership card to Apple Wallet / Google Wallet; an older server sends nothing and the button stays hidden. */
  walletApple?: boolean;
  walletGoogle?: boolean;
  /** M365-2: the server and the hub can sign a member in with a passkey (the face or the fingerprint); an older server sends nothing and nothing of it is drawn. */
  passkey?: boolean;
  adminOnly: boolean;
  /** M46: which social sign-in providers the server accepts; an older server sends none. */
  social?: { google: boolean; apple: boolean };
  hubMode: 'live' | 'mock';
  testCode: string | null;
};

export type RegisterInput = {
  name: string;
  country: string;
  phone: string;
  /** M272: left out by the quick sign-up where the hub stores a number-only account. */
  email?: string;
  /** M262: left out where `passwordOptional` — the server then gives the account a random one. */
  password?: string;
  persona: Persona;
  /** M272: the quick sign-up asked no category, so the first choice later is not a «change». */
  personaDefaulted?: boolean;
  jobTitle: string;
  /** M32: another member's membership number; the hub checks and stores it. */
  inviteCode?: string;
  /** M211: the token of the number proven on this form. */
  phoneProof?: string;
};

export type PendingResult = { pending: true; pendingToken: string; email: string; mailSent: boolean; text: string };
export type SignedInResult = { pending: false; token: string; me: Me; /** M157: the social sign-in just created the account. */ created?: boolean };
/**
 * M264: one signed-in device of the account, as the server names it. `id` is a public id (never the session itself);
 * `ip` is the device's latest address, `place` its country in the app's language (null when the address is unknown).
 */
export type DeviceSession = {
  id: string;
  current: boolean;
  platform: 'ios' | 'android' | 'web' | null;
  dashboard: boolean;
  appVersion: string | null;
  ip: string | null;
  country: string | null;
  place: string | null;
  signedInAt: string;
  lastSeenAt: string;
};

/** M140: the account switched «حماية إضافية» on — the sign-in ends with its authenticator code. */
export type TotpStepResult = { pending: false; totp: true; stepToken: string; seconds: number };
/** M203: the password (or the Apple/Google identity) was right; the session starts after the WhatsApp code. */
/**
 * M343: `reply` = the ready WhatsApp message the member may send instead of typing the code (`to` = the club's number,
 * `code` = the word submitted once the step's state is `proven`); `sent: false` = the code itself could not be sent.
 */
export type PhoneStepResult = { pending: false; phoneStep: true; stepToken: string; via: 'whatsapp' | 'email'; phone: string; email: string; seconds: number; resendAfter: number; sent?: boolean; reply?: { to: string; text: string; code: string } };
export type PhoneStepState = 'gone' | 'waiting' | 'failed' | 'proven';
export type LoginResult = PendingResult | SignedInResult | TotpStepResult | PhoneStepResult;
/** M211: a first Google/Apple sign-in: the account is created once the number is proven. M212: the provider's name and
 * e-mail fill the sign-up form. */
export type PhoneFirstResult = { pending: false; phoneFirst: true; signupToken: string; seconds: number; name: string; email: string };
/** M241: what proves the owner before a deletion starts; `social` is the object `POST /api/auth/social` takes. */
/** M263: `byCode` — no first proof; the code of the next step (WhatsApp, or the mailbox) is the proof. */
export type DeleteProof = { password: string } | { social: { provider: 'google' | 'apple'; token: string } } | { byCode: true };
/** M212: the sign-up form's own fields, sent with the proof of a first Google/Apple sign-in. */
export type SocialSignupProfile = { name: string; persona: Persona; jobTitle: string; inviteCode?: string };

/**
 * M272: the answer to the gate's number field. `signin`: the account's code is on the way. `signup`: no account yet —
 * the code proves the number, then a short form creates it (`needsEmail`: an older hub still wants an address there).
 */
export type QuickStartResult = PhoneStepResult & ({ kind: 'signin' } | { kind: 'signup'; needsEmail: boolean });

/** The code screen of a sign-in that stopped at the WhatsApp code (login and the Apple/Google buttons). */
export function phoneStepPath(step: PhoneStepResult): string {
  const params: Record<string, string> = { stepToken: step.stepToken, via: step.via, phone: step.phone, email: step.email, seconds: String(step.seconds), resendAfter: String(step.resendAfter) };
  // M343: the ready WhatsApp message travels with the step, or the code screen could not offer it.
  if (step.sent === false) params.sent = '0';
  if (step.reply) Object.assign(params, { replyTo: step.reply.to, replyText: step.reply.text, replyCode: step.reply.code });
  const query = Object.entries(params).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  return `/auth/phone?${query}`;
}
/**
 * M365-2: one passkey of the account as «إعدادات الأمان» lists it. `synced` = it lives in iCloud Keychain / Google
 * Password Manager, so the member's other phones have it too. The key itself never reaches the app.
 */
export type PasskeyItem = { id: number; credentialId: string; platform: 'ios' | 'android' | ''; label: string; synced: boolean; createdAt: string; lastUsedAt: string | null };
/** M365-2: `rpId` and `userId` are what the phone's keychain is told when a passkey is removed. */
export type PasskeyList = { passkeys: PasskeyItem[]; rpId?: string; userId?: string };
/** M365-2: a WebAuthn request as the server wrote it; handed to the phone untouched. */
export type PasskeyStep = { stepToken: string; seconds: number; options: Record<string, unknown> };
export type TotpStatus = { enabled: boolean; enabledAt: string | null; backupLeft: number };
export type TotpSetup = { setupToken: string; secret: string; uri: string; seconds: number };

/** M156 adds `name` (a kunya or a made-up name), `jobTitle` and `contactEmail` (an Apple-relay account's real address). */
export type ProfileMissing = GateField;

export type ProfilePatch = { inviteCode?: string } & Partial<Pick<Me, 'name' | 'jobTitle' | 'company' | 'city' | 'website' | 'bio' | 'social'>> & {
  password?: string;
  /** M74: the neutral's in-app category switch; the hub stores it (one identity source). */
  persona?: Persona;
  /** M147: the completion gate. */
  memberType?: 'individual' | 'company';
  phone?: string;
  country?: string;
  interests?: string[];
  interestsOther?: string;
  /** M156: the real address of an Apple-relay account. */
  contactEmail?: string;
};

export type MembershipBenefit = { icon: string; title: string; detail: string | null };

export type MembershipItemLink = { type: 'whatsapp'; phone: string; message: string } | { type: 'route'; path: string };
export type MembershipItem = { text: string; link: MembershipItemLink | null };
export type MembershipGroup = { key: string; title: string; icon: string; comingSoon: boolean; items: MembershipItem[] };

/** M99d: one of the neutral's ten reasons; `badges` render as gold pills beside the title. */
export type NeutralReason = { title: string; text: string; badges?: string[] };

export type MembershipContent = {
  title: string;
  subtitle: string;
  intro: string;
  groups: MembershipGroup[];
  benefits: MembershipBenefit[];
  /** M99d: the neutral persona's own benefits copy (the owner's 10-reason page). */
  neutralReasons?: { title: string; intro: string; items: NeutralReason[] };
  comingSoonTitle: string;
  comingSoon: string[];
  statusTexts: { guest: string; unactivated: string; active: string; expired: string };
  activationNote: string;
  updatedAt: string;
};

export const authApi = {
  // M257: one count for the dashboard's «أسباب تعثّر التسجيل» — a form was opened. Nothing about the member is sent.
  formOpened: (step: 'register') => apiRequest<{ ok: true }>('POST', '/api/auth/form-open', { body: { step }, token: null, timeoutMs: 8000 }),
  register: (input: RegisterInput) => apiRequest<PendingResult | SignedInResult>('POST', '/api/auth/register', { body: input, token: null }),
  // M211: the number is proven on the form itself; nothing exists at the hub until the sign-up is sent.
  phoneProofStart: (phone: string, country: string) => apiRequest<PhoneStepResult>('POST', '/api/auth/phone-proof/start', { body: { phone, country }, token: null }),
  phoneProofConfirm: (stepToken: string, code: string) => apiRequest<{ proof: string; seconds: number }>('POST', '/api/auth/phone-proof/confirm', { body: { stepToken, code }, token: null }),
  socialComplete: (signupToken: string, phoneProof: string, profile: SocialSignupProfile) =>
    apiRequest<SignedInResult>('POST', '/api/auth/social/complete', { body: { signupToken, phoneProof, ...profile }, token: null }),
  resend: (pendingToken: string) => apiRequest<{ mailSent: boolean; text: string }>('POST', '/api/auth/resend', { body: { pendingToken }, token: null }),
  verify: (pendingToken: string, code: string) => apiRequest<SignedInResult | TotpStepResult>('POST', '/api/auth/verify', { body: { pendingToken, code }, token: null }),
  // M140: the authenticator code (or a backup code) that ends a sign-in answered with `totp: true`.
  totp: (stepToken: string, code: string) => apiRequest<SignedInResult>('POST', '/api/auth/totp', { body: { stepToken, code }, token: null }),
  totpStatus: () => apiRequest<TotpStatus>('GET', '/api/me/totp'),
  totpSetup: (code?: string) => apiRequest<TotpSetup>('POST', '/api/me/totp/setup', { body: code ? { code } : {} }),
  totpConfirm: (setupToken: string, code: string) => apiRequest<{ backupCodes: string[] }>('POST', '/api/me/totp/confirm', { body: { setupToken, code } }),
  totpBackup: (code: string) => apiRequest<{ backupCodes: string[] }>('POST', '/api/me/totp/backup', { body: { code } }),
  totpDisable: (code: string) => apiRequest<{ ok: true }>('POST', '/api/me/totp/disable', { body: { code } }),
  // M126: `country` rides along when the member typed a phone number, so the server can build
  // the international digits for any country (the hub itself only understands Saudi local forms).
  // M272: `confirmNumber` = a code sign-in was refused this number a moment ago, so this sign-in proves it too.
  login: (login: string, password: string, country?: string, confirmNumber?: boolean) =>
    apiRequest<LoginResult>('POST', '/api/auth/login', { body: { login, password, ...(country ? { country } : {}), ...(confirmNumber ? { confirmNumber } : {}) }, token: null }),
  quickStart: (phone: string, country: string) => apiRequest<QuickStartResult>('POST', '/api/auth/quick/start', { body: { phone, country }, token: null }),
  // M46: the provider's ID token; the server verifies it itself and signs the member in (or creates the account).
  social: (provider: 'google' | 'apple', token: string, name?: string) =>
    apiRequest<SignedInResult | TotpStepResult | PhoneStepResult | PhoneFirstResult>('POST', '/api/auth/social', { body: { provider, token, ...(name ? { name } : {}) }, token: null }),
  // M259: sign-in with the number and a WhatsApp code, no password. The start sends the code; the verify signs in
  // (an account with an authenticator app still gets its own step).
  codeLoginStart: (phone: string, country: string) => apiRequest<PhoneStepResult>('POST', '/api/auth/code-login/start', { body: { phone, country }, token: null }),
  codeLoginVerify: (stepToken: string, code: string) => apiRequest<SignedInResult | TotpStepResult>('POST', '/api/auth/code-login/verify', { body: { stepToken, code }, token: null }),
  // M203: the code that ends a sign-in. `fixPhone`: it came by e-mail, so the number is still unproven.
  phoneVerify: (stepToken: string, code: string) => apiRequest<SignedInResult & { fixPhone?: boolean }>('POST', '/api/auth/phone/verify', { body: { stepToken, code }, token: null }),
  // M343: where the code step stands (asked every few seconds by the code screens).
  phoneState: (stepToken: string) => apiRequest<{ state: PhoneStepState }>('POST', '/api/auth/phone/state', { body: { stepToken }, token: null }),
  phoneResend: (stepToken: string, via: 'whatsapp' | 'email') =>
    apiRequest<{ via: 'whatsapp' | 'email'; seconds: number; resendAfter: number }>('POST', '/api/auth/phone/resend', { body: { stepToken, via }, token: null }),
  // M203: a number is saved only after its code; with the switch off the server saves it at once (`saved`).
  phoneStart: (phone: string, country: string) => apiRequest<PhoneStepResult | { saved: true; me: Me }>('POST', '/api/me/phone/start', { body: { phone, country } }),
  // M203: the alert: the code goes to the registered number.
  phoneCurrent: () => apiRequest<PhoneStepResult>('POST', '/api/me/phone/confirm', { body: {} }),
  phoneConfirm: (stepToken: string, code: string) => apiRequest<{ me: Me }>('POST', '/api/me/phone/verify', { body: { stepToken, code } }),
  // M203: `channel` = WhatsApp only (the e-mail when Meta refuses); `mail` = the member asked for the e-mail.
  resetRequest: (login: string, country?: string, channel: 'whatsapp' | 'mail' = 'whatsapp') =>
    apiRequest<{ ok: true; sentTo?: string; provider?: string; via?: string }>('POST', '/api/auth/reset/request', { body: { login, channel, ...(country ? { country } : {}) }, token: null }),
  resetConfirm: (login: string, code: string, password: string, country?: string) =>
    apiRequest<{ ok: true }>('POST', '/api/auth/reset/confirm', { body: { login, code, password, ...(country ? { country } : {}) }, token: null }),
  // M365-2: sign-in with a passkey. The options carry the challenge; the verify answers like a code sign-in
  // (an account with an authenticator app still gets its own step).
  passkeyOptions: () => apiRequest<PasskeyStep>('POST', '/api/auth/passkey/options', { body: {}, token: null, timeoutMs: 10000 }),
  passkeyVerify: (stepToken: string, response: unknown) => apiRequest<SignedInResult | TotpStepResult>('POST', '/api/auth/passkey/verify', { body: { stepToken, response }, token: null }),
  // M365-2: the signed-in member's own passkeys («إعدادات الأمان»).
  passkeys: () => apiRequest<PasskeyList>('GET', '/api/me/passkeys'),
  passkeyRegisterOptions: () => apiRequest<PasskeyStep>('POST', '/api/me/passkeys/options', { body: {} }),
  passkeyRegister: (stepToken: string, label: string, response: unknown) => apiRequest<PasskeyList>('POST', '/api/me/passkeys', { body: { stepToken, label, response } }),
  passkeyRemove: (id: number | 'all') => apiRequest<PasskeyList>('DELETE', `/api/me/passkeys/${id}`),
  me: (token: string, fresh = false) => apiRequest<{ me: Me }>('GET', '/api/me', { token, params: fresh ? { fresh: 1 } : undefined }),
  updateMe: (patch: ProfilePatch) => apiRequest<{ me: Me }>('PATCH', '/api/me', { body: patch }),
  // The token travels explicitly: sign-out clears the module token before this call goes out.
  logout: (token: string) => apiRequest<{ ok: true }>('POST', '/api/auth/logout', { body: {}, token }),
  // M264 «الجلسات المسجلة»: the account's signed-in devices; one of the others, or all the others, can be signed out.
  sessions: () => apiRequest<{ sessions: DeviceSession[] }>('GET', '/api/me/sessions'),
  endSession: (id: string) => apiRequest<{ ok: true }>('DELETE', `/api/me/sessions/${encodeURIComponent(id)}`),
  endOtherSessions: () => apiRequest<{ ok: true; ended: number }>('POST', '/api/me/sessions/sign-out-others', { body: {} }),
  // M101 «تغيير التوجه»: the e-mailed code applies the change at the hub, once every 30 days (admins patch directly).
  personaRequest: (persona: Persona) => apiRequest<{ ok: true; email: string; via?: 'whatsapp' | 'email'; phone?: string; seconds: number; days: number }>('POST', '/api/me/persona/request', { body: { persona } }),
  personaConfirm: (code: string) => apiRequest<{ me: Me }>('POST', '/api/me/persona/confirm', { body: { code } }),
  // M109d: the yearly window's state plus the member's latest «طلب تغيير الصفة».
  personaState: () => apiRequest<{ daysLeft: number; request: PersonaChangeRequest | null }>('GET', '/api/me/persona/state'),
  personaChangeRequest: (persona: Persona, note?: string) =>
    apiRequest<{ request: PersonaChangeRequest }>('POST', '/api/me/persona/change-request', { body: { persona, ...(note ? { note } : {}) } }),
  // M79: the reason (picked or written) travels with the deletion so the club learns why members leave.
  deleteMe: (password: string, reason?: string) => apiRequest<{ ok: true }>('DELETE', '/api/me', { body: { password, ...(reason ? { reason } : {}) } }),
  // M117: the three-step deletion — password starts it, the mailed code + the shown word confirm it,
  // and the request only SCHEDULES the deletion 30 days ahead (cancellable the whole time).
  // M241: the owner is proven by exactly one of the two — the password, or a fresh Apple / Google identity token
  // (an account born from those buttons never chose a password).
  deleteStart: (proof: DeleteProof, reason?: string) =>
    apiRequest<{ ok: true; email: string; via?: 'whatsapp' | 'email'; phone?: string; seconds: number; word: string; days: number }>('POST', '/api/me/delete/start', { body: { ...proof, ...(reason ? { reason } : {}) } }),
  deleteConfirm: (code: string, word: string) => apiRequest<{ ok: true; dueAt: string; daysLeft: number }>('POST', '/api/me/delete/confirm', { body: { code, word } }),
  deleteState: () => apiGet<{ scheduled: { dueAt: string; daysLeft: number } | null }>('/api/me/delete/state'),
  deleteCancel: () => apiRequest<{ ok: true; cancelled: boolean }>('POST', '/api/me/delete/cancel', { body: {} }),
};

export function useAuthConfig() {
  return useQuery({
    queryKey: ['auth', 'config'],
    queryFn: () => apiGet<AuthConfig>('/api/auth/config'),
    staleTime: 10 * 60_000,
    // M165: the registration fields depend on this answer; a slow network gets more than one more try.
    retry: 3,
  });
}

export function useMembershipContent() {
  return useQuery({
    queryKey: ['membership', 'content'],
    queryFn: () => apiGet<MembershipContent>('/api/membership'),
    staleTime: 10 * 60_000,
  });
}
