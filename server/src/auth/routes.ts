import { randomBytes } from 'node:crypto';

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { HubMode } from '../config.js';
import { langOf, sourceOf, type AppLang } from '../lang.js';
import type { Notifier } from '../mail/notify.js';
import type { MeLocalizer } from './meEnglish.js';
import { passkeyRoutes } from './passkeyRoutes.js';
import type { PasskeyService } from './passkeys.js';
import { MOCK_CODE } from '../hub/mock.js';
import { mobileRule } from '../hub/countries.js';
import { cleanEmail, COUNTRIES, EMAIL_INVALID_TEXT, EMAIL_POLICY_TEXT, GENERIC_PATTERN, inputFlags, isEmailShape, PHONE_POLICY_TEXT } from '../hub/phone.js';
import { HubError } from '../hub/types.js';
import { deviceOf, placeOf } from './device.js';
import { dashboardGuard, guard, parse, refusedField, RequestError, sessionGuard } from './guard.js';
import type { RefusalCounter } from './refusals.js';
import type { Mailer } from '../mail/mailer.js';
import type { PushService } from '../push/service.js';
import { DELETION_GRACE_DAYS, type AccountDeletionStore } from './deletion.js';
import { PERSONA_CHANGE_DAYS, type PersonaChangeStore } from './personaChange.js';
import { toAdminPersonaRequest, toMyPersonaRequest, type PersonaRequestsService } from './personaRequests.js';
import { fromDeletion, fromPersona } from '../requests/model.js';
import type { MemberNotices } from '../requests/notices.js';
import { RateLimiter } from './rateLimit.js';
import type { WhatsappService } from '../whatsapp/service.js';
import { maskNumber } from './phoneCode.js';
import { ACTION_CODE_CAPABILITY, accountStateOf, refusalDetailOf, AuthError, bundleKnows, bundleScope, canPhoneCode, canPhoneFirst, forBundle, gateFieldsOf, PERSONAS, WA_REPLY_CAPABILITY, type AuthService } from './service.js';
import type { SessionRecord } from './sessions.js';
import type { SocialIdentity, SocialVerifier } from './social.js';

export type AuthRoutesOptions = {
  service: AuthService;
  hubMode: HubMode;
  social: SocialVerifier;
  notifier?: Notifier;
  /** M101: the e-mailed-code persona change (absent only in old tests; the routes then 404). */
  personaChange?: PersonaChangeStore;
  mailer?: Mailer;
  /** M109e: the member's data in English for the English app (absent in old tests: no `en` block). */
  meLocalizer?: MeLocalizer;
  /** M109d «طلب تغيير الصفة»: the dashboard-reviewed request once the yearly change is used up. */
  personaRequests?: PersonaRequestsService;
  push?: PushService;
  /** M117: the three-step, 30-day account deletion (absent only in old tests; the routes then 404). */
  deletion?: AccountDeletionStore;
  /** M138: the member's receipt and status mails. */
  notices?: MemberNotices;
  /** M204: the persona-change and deletion codes go on WhatsApp first. */
  whatsapp?: WhatsappService;
  /** M255: counts where sign-ups, sign-ins and resets stop, for the dashboard (absent in old tests: nothing is counted). */
  refusals?: RefusalCounter;
  /** M267: which «أضف إلى المحفظة» buttons this server can serve (its credentials are set); absent in old tests: both false. */
  wallet?: { walletApple: boolean; walletGoogle: boolean };
  /** M365-2: sign-in with a passkey (Face ID / fingerprint); absent in old tests: no route, `passkey: false`. */
  passkeys?: PasskeyService;
  /** M366: a Google sign-in's picture link, for «استخدم هذه الصورة» (never awaited, never fails the sign-in). */
  onSocialPicture?: (contactId: number, picture: string) => void;
};

/** M366: a first Google sign-in's picture waits here (by its sign-up token) until the number is proven. */
const HELD_PICTURE_MS = 30 * 60_000;

const personaSchema = z.enum(['neutral', 'entrepreneur', 'investor']);
const passwordSchema = z.string().min(6, 'كلمة المرور 6 أحرف على الأقل').max(200);
// hub 2.15.5 sends 4-digit codes; 6 stays accepted while pre-upgrade codes are still in flight
const codeSchema = z.string().trim().regex(/^\d{4,6}$/, 'الرمز 4 أرقام');
const loginFieldSchema = z.string().trim().min(3).max(190);
const pendingTokenSchema = z.string().min(32).max(128);
/**
 * M242: an address as the hub will accept it. What the member cannot see or does not count as wrong is removed
 * (hub/phone.ts `cleanEmail`); what is left must have the hub's own shape, or it is refused here with one clear
 * sentence (code `invalid`) instead of the hub's «البريد الإلكتروني مطلوب» for an address that WAS typed.
 */
const emailField = (missing: string) =>
  z
    .string()
    .max(400)
    .transform(cleanEmail)
    .pipe(z.string().min(1, missing).max(190, EMAIL_INVALID_TEXT).refine(isEmailShape, EMAIL_INVALID_TEXT));

const registerSchema = z
  .object({
    name: z.string().trim().min(2, 'الاسم مطلوب').max(120),
    // M69: «فرد» is the default; «شركة» requires the company name (hub plugin 2.18.0 stores both).
    memberType: z.enum(['individual', 'company']).default('individual'),
    companyName: z.string().trim().max(190).optional(),
    country: z.string().trim().toLowerCase().max(5).default('sa'),
    phone: z.string().trim().min(7, 'رقم الجوال مطلوب').max(40),
    // M272: absent = a quick sign-up on a proven number; the service takes it only where the hub can store it.
    email: emailField('البريد الإلكتروني مطلوب').optional(),
    // M262: optional — see the register route (a sign-up without one needs the proven number and the code sign-in).
    password: passwordSchema.optional(),
    persona: personaSchema,
    // M272: the quick sign-up asks no category; it sends «neutral» and says nobody chose it.
    personaDefaulted: z.boolean().optional(),
    // M203: job, bio, interests, type and company are asked later in the profile; older bundles still send them.
    bio: z.union([z.literal(''), z.string().trim().min(10, 'اكتب نبذة مختصرة عنك (سطر على الأقل)').max(600)]).optional(),
    // M156: the app's form requires the job and the interests; the server stays lenient here because the
    // sign-in gate (`profileMissing`) is the real wall — nothing opens until they exist.
    jobTitle: z.string().trim().max(150).optional(),
    inviteCode: z.string().trim().max(30).optional(),
    // M211: the token of a number already proven on WhatsApp.
    phoneProof: z.string().trim().min(32).max(128).optional(),
    // M120 (owner): the registration interests reach the hub's «عضو جديد» admin mail.
    interests: z.array(z.string().trim().max(60)).max(6).optional(),
    interestsOther: z.string().trim().max(120).optional(),
  })
  .refine((body) => body.memberType !== 'company' || (body.companyName ?? '').length >= 2, {
    message: 'اكتب اسم الشركة لإكمال التسجيل',
    path: ['companyName'],
  });
const pendingSchema = z.object({ pendingToken: pendingTokenSchema });
const verifySchema = pendingSchema.extend({ code: codeSchema });
// `country` rides along when the member typed a phone number (world-wide dial codes, M126).
const countrySchema = z.string().trim().toLowerCase().max(5).optional();
const loginSchema = z.object({ login: loginFieldSchema, password: z.string().min(1, 'كلمة المرور مطلوبة').max(200), country: countrySchema, confirmNumber: z.boolean().optional() });
// M46: the provider's ID token (a JWT the server verifies itself); Apple sends the name separately on first sign-in.
const socialSchema = z.object({
  provider: z.enum(['google', 'apple']),
  token: z.string().min(20).max(6000),
  name: z.string().trim().max(120).optional(),
});
const otpChallengeSchema = z.object({ challengeToken: pendingTokenSchema });
// «تذكرني» on the dashboard sign-in: the admin client repeats the flag on every step, the last one issues the session.
const rememberSchema = z.boolean().optional();
const adminLoginSchema = loginSchema.extend({ remember: rememberSchema });
const otpVerifySchema = otpChallengeSchema.extend({ code: codeSchema, remember: rememberSchema });
// M140: a 6-digit authenticator code, or a backup code («XXXX-XXXX»).
const totpCodeSchema = z.string().trim().min(6, 'أدخل الرمز').max(12);
const totpStepSchema = z.object({ stepToken: pendingTokenSchema, code: totpCodeSchema });
const totpSetupSchema = z.object({ setupToken: pendingTokenSchema, code: totpCodeSchema });
const adminTotpStepSchema = totpStepSchema.extend({ remember: rememberSchema });
const adminTotpSetupSchema = totpSetupSchema.extend({ remember: rememberSchema });
const totpCodeBodySchema = z.object({ code: totpCodeSchema });
const totpSetupStartSchema = z.object({ code: totpCodeSchema.optional() });
// M203: the bundle that can name WhatsApp sends `channel`; `mail` is the member asking for the e-mail instead.
const resetRequestSchema = z.object({ login: loginFieldSchema, country: countrySchema, channel: z.enum(['whatsapp', 'mail']).optional() });
const phoneStepSchema = z.object({ stepToken: pendingTokenSchema, code: codeSchema });
const phoneStateSchema = z.object({ stepToken: pendingTokenSchema });
const phoneResendSchema = z.object({ stepToken: pendingTokenSchema, via: z.enum(['whatsapp', 'email']).default('whatsapp') });
const phoneStartSchema = z.object({ phone: z.string().trim().min(5).max(40), country: z.string().trim().toLowerCase().max(5).default('sa') });
const phoneProofConfirmSchema = z.object({ stepToken: pendingTokenSchema, code: codeSchema });
// M212: the sign-up form's own fields come with the proof; the M211 bundle sends none of them.
const socialCompleteSchema = z.object({
  signupToken: pendingTokenSchema,
  phoneProof: pendingTokenSchema,
  name: z.string().trim().min(2).max(120).optional(),
  persona: personaSchema.optional(),
  jobTitle: z.string().trim().max(150).optional(),
  inviteCode: z.string().trim().max(30).optional(),
});
const resetConfirmSchema = z.object({ login: loginFieldSchema, country: countrySchema, code: codeSchema, password: passwordSchema });
const profileSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    // M74: the neutral's «هل حددت وجهتك؟» card switches the category from inside the app.
    persona: personaSchema,
    jobTitle: z.string().trim().max(150),
    company: z.string().trim().max(190),
    city: z.string().trim().max(120),
    website: z.string().trim().max(300),
    bio: z.string().trim().max(600),
    social: z.string().trim().max(800),
    password: passwordSchema,
    // M147: the completion gate.
    memberType: z.enum(['individual', 'company']),
    phone: z.string().trim().min(5).max(40),
    country: z.string().trim().toLowerCase().max(5),
    interests: z.array(z.string().trim().min(1).max(40)).max(10),
    interestsOther: z.string().trim().max(120),
    // M206: a Google/Apple sign-up has no invite field, so the code comes with the profile form.
    inviteCode: z.string().trim().max(30),
    // M156: the real address of an Apple-relay account.
    contactEmail: emailField('اكتب بريدك الإلكتروني'),
  })
  .partial();
// M79: the deliberate delete flow sends WHY (a picked reason or the member's own words) so the owner learns from it.
// M241: an account born from Google / Apple has no password its owner knows, so the proof may be a fresh provider
// token instead — the very body of `POST /api/auth/social`, under `social`. One of the two is required.
// The proof that does not decide is inert, whatever a screen serialises in its key: beside a typed password `social`
// is dropped unread (as every extra key was before M241), and an empty or null password beside a proof counts as absent.
const oneProof = (raw: unknown): unknown => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const { password, social, byCode, ...rest } = raw as Record<string, unknown>;
  if (typeof password === 'string' && password !== '') return { ...rest, password };
  if (social !== undefined && social !== null && (password === undefined || password === null || password === '')) return { ...rest, social };
  // M263: the code alone — only when neither of the other two proofs came.
  if (byCode === true) return { ...rest, byCode: true };
  return raw;
};
const deleteSchema = z.preprocess(
  oneProof,
  z
    .object({
      password: z.string().min(1, 'كلمة المرور مطلوبة').max(200).optional(),
      social: socialSchema.optional(),
      // M263 (owner, 2026-11-22: «حذف الحساب… بكود واتس اب برده»): no first proof at all — the code of the next step,
      // sent to the member's own proven number (or mailbox), is the proof. Taken by the three-step route only.
      byCode: z.literal(true).optional(),
      reason: z.string().trim().max(500).optional(),
    })
    .refine((body) => body.password !== undefined || body.social !== undefined || body.byCode === true, {
      message: 'أدخل كلمة المرور أو أكّد هويتك بحساب جوجل أو أبل',
      path: ['password'],
    }),
);
const meQuerySchema = z.object({ fresh: z.enum(['0', '1']).default('0') });

export const authRoutes: FastifyPluginAsync<AuthRoutesOptions> = async (app, { service, hubMode, social, notifier, personaChange, mailer, meLocalizer, personaRequests, push, deletion, notices, whatsapp, refusals, wallet, passkeys, onSocialPicture }) => {
  const heldPictures = new Map<string, { picture: string; until: number }>();
  const limiter = new RateLimiter();
  const WINDOW = 15 * 60_000;

  // M109e: the English app gets the member's own data in English too; a failed translation
  // never breaks the account answer — the registered data stands in.
  // M168: every account answer is shaped for the bundle that asked — the completion wall never names a
  // field that bundle cannot draw (an older bundle used to see an empty card and stay locked out).
  const withEnglish = async (request: FastifyRequest, account: Awaited<ReturnType<AuthService['me']>>) => {
    // M204: the reminder flag, the «new dealing needs the number» flag and the «older account, no popups» flag.
    const me = { ...forBundle(account, gateFieldsOf(request.headers['x-app-gate'])), ...(await service.accountFlags(account)) };
    if (!meLocalizer) return me;
    const en = await meLocalizer.english(me, langOf(request)).catch(() => null);
    return en ? { ...me, en } : me;
  };

  const bundleOf = (request: FastifyRequest) => ({ canPhoneCode: canPhoneCode(request.headers['x-app-gate']), canPhoneFirst: canPhoneFirst(request.headers['x-app-gate']) });

  /**
   * M204 (owner: «كله حاجه علي واتس اب»): the persona-change and deletion codes go to the account's PROVEN WhatsApp
   * number when the bundle can say so; the e-mail carries the same code by itself when WhatsApp refuses it at once or
   * Meta reports it undelivered later. An unproven number or an older bundle keeps the e-mail.
   */
  const sendActionCode = async (request: FastifyRequest, me: { phone: string; phoneVerified?: boolean | null }, code: string, mail: () => Promise<void>): Promise<'whatsapp' | 'email'> => {
    if (whatsapp?.enabled && me.phoneVerified === true && bundleKnows(request.headers['x-app-gate'], ACTION_CODE_CAPABILITY)) {
      const out = await whatsapp.sendCode({ phone: me.phone, lang: langOf(request), code });
      if (out.channel === 'whatsapp' && out.messageId) {
        whatsapp.holdMail(out.messageId, () => void mail().catch(() => undefined));
        return 'whatsapp';
      }
    }
    await mail();
    return 'email';
  };

  const limited = (name: string, limit: number, request: FastifyRequest, reply: FastifyReply): boolean => {
    if (limiter.hit(`${name}:${request.ip}`, limit, WINDOW)) return false;
    void reply.code(429).send({ error: { code: 'rate', message: 'محاولات كثيرة، حاول بعد قليل' } });
    return true;
  };
  const requireSession = sessionGuard(service);

  /**
   * M264 «الجلسات المسجلة»: EVERY sign-in is recorded with the address and device it came from, in one place — any
   * answer of these routes that hands out a fresh session (`pending: false` with its `token`: password, WhatsApp
   * code, Google / Apple, sign-up, the phone-code and authenticator steps, the dashboard) passes here on its way
   * out. A route added later is covered without knowing about it. A failed note never breaks the sign-in.
   */
  app.addHook('preSerialization', async (request, _reply, payload) => {
    const answer = payload as { pending?: unknown; token?: unknown } | null;
    if (answer && typeof answer === 'object' && answer.pending === false && typeof answer.token === 'string') {
      await service.noteSignIn(answer.token, deviceOf(request)).catch((error: unknown) => {
        app.log.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'sign-in device was not recorded');
      });
    }
    return payload;
  });

  /** M264: one device as its owner sees it. The record's token hash, hub uuid and contact id never leave. */
  const toDevice = (record: SessionRecord, current: SessionRecord, lang: AppLang) => {
    const ip = record.lastIp ?? record.ip ?? '';
    const isCurrent = record.sid === current.sid;
    return {
      id: record.sid ?? '',
      current: isCurrent,
      platform: record.platform ?? null,
      // A dashboard sign-in (the e-mailed code or the authenticator step of the dashboard) is named as such.
      dashboard: Boolean(record.adminVerifiedAt),
      appVersion: record.appVersion ?? null,
      ip: ip || null,
      ...placeOf(ip, lang),
      signedInAt: record.createdAt,
      lastSeenAt: isCurrent ? new Date().toISOString() : record.lastSeenAt,
    };
  };

  /**
   * M242 (complaint «إيميل صحيح ويترفض»): one line per refused sign-up, sign-in or password reset, so a week of
   * logs says which cause is the common one. It holds the route, the refusal code, the platform and what KIND of
   * text was typed (booleans from `inputFlags`) — never the address, the number or any part of them.
   */
  const noteRefusal = (route: 'register' | 'login' | 'reset', request: FastifyRequest, code: string, typed: unknown, error?: unknown, field = ''): void => {
    const accountState = accountStateOf(error);
    // M255: the same refusal, counted for the dashboard (step, code, refused field, platform — nothing typed).
    refusals?.refused(route, code, sourceOf(request), field);
    app.log.info(
      { route, code: /^[a-z_0-9]{1,40}$/.test(code) ? code : 'other', platform: sourceOf(request), ...inputFlags(typeof typed === 'string' ? typed : ''), ...(accountState ? { accountState } : {}) },
      'auth refusal',
    );
  };
  const watched = async <T>(route: 'register' | 'login' | 'reset', request: FastifyRequest, typed: unknown, run: () => Promise<T>): Promise<T> => {
    try {
      const result = await run();
      refusals?.passed(route, sourceOf(request));
      return result;
    } catch (error) {
      if (error instanceof AuthError || error instanceof HubError || error instanceof RequestError) noteRefusal(route, request, error.code, typed, error, refusalDetailOf(error));
      throw error;
    }
  };
  /** The address or number as it arrived, before any cleaning: only its kind is logged. */
  const typedIn = (request: FastifyRequest, field: 'email' | 'login' | 'phone'): unknown => (request.body as Record<string, unknown> | null | undefined)?.[field];

  /**
   * M241: what opens the deletion steps. A typed password is checked the way it always was. Without one, the fresh
   * Google / Apple token is verified exactly as at sign-in (signature, issuer, audience, expiry) and must belong to the
   * signed-in account itself; an identity of another account, or of no account, is refused and nothing is ever created.
   */
  const proveOwner = async (session: SessionRecord, body: z.infer<typeof deleteSchema>, codeFollows = false): Promise<void> => {
    // M263: where a code step follows (the three-step deletion), the signed-in member may skip the first proof —
    // the code that reaches his own number or mailbox is what a password reset already trusts.
    if (body.byCode === true && body.password === undefined && body.social === undefined) {
      if (codeFollows) return;
      throw new RequestError('invalid', 'أدخل كلمة المرور أو أكّد هويتك بحساب جوجل أو أبل', 400);
    }
    if (body.password !== undefined) {
      if (!(await service.passwordMatches(session, body.password))) throw new RequestError('bad_password', 'كلمة المرور غير صحيحة', 403);
      return;
    }
    if (!body.social) throw new RequestError('invalid', 'أدخل كلمة المرور أو أكّد هويتك بحساب جوجل أو أبل', 400);
    let identity: SocialIdentity;
    try {
      identity = await social.verify(body.social.provider, body.social.token);
    } catch (error) {
      // The app treats every 401 that carries its session token as a dead session and signs the member out;
      // a refused proof is not that, so the verifier's code and message travel with a 403 here.
      if (error instanceof RequestError && error.status === 401) throw new RequestError(error.code, error.message, 403);
      throw error;
    }
    if (!(await service.socialProofMatches(session, identity))) {
      throw new RequestError('social_mismatch', 'هذا الحساب لا يطابق حسابك في النادي — أكّد بحساب جوجل أو أبل الذي تسجّل به الدخول', 403);
    }
  };

  app.get('/api/auth/config', async (request) => ({
    countries: COUNTRIES.map((country) => ({
      code: country.code,
      name: country.name,
      nameEn: country.nameEn,
      dial: country.dial,
      flag: country.flag,
      example: country.example,
      pattern: country.local ? country.local.source : GENERIC_PATTERN,
      // Owner (2026-10-26): length + leading digits ride along so the app can say
      // «تأكد من رقم الجوال» the moment the number is too long or starts wrong.
      min: mobileRule(country.code)?.min ?? 5,
      max: mobileRule(country.code)?.max ?? 12,
      starts: mobileRule(country.code)?.starts ?? [],
    })),
    // The English app (and older bundles that print the server label) gets the English persona wording.
    personas: PERSONAS.map(({ key, label, labelEn }) => ({ key, label: langOf(request) === 'en' ? labelEn : label })),
    phonePolicy: PHONE_POLICY_TEXT,
    emailPolicy: EMAIL_POLICY_TEXT,
    registrationOpen: service.registrationOpen,
    // M211: the sign-up form confirms the number itself, before the account exists.
    phoneProofRequired: service.phoneProofRequired,
    // M259: the sign-in screen offers «الدخول برمز واتساب» only where the code and the hub can carry it.
    codeLogin: await service.codeLoginReady(),
    // M272: the gate draws its one number field only where this server has the route behind it.
    quickEntry: await service.codeLoginReady(),
    // M365-1: `zero_tap` = on Android the WhatsApp code fills itself, and the code screen says so beforehand.
    waAutofill: whatsapp?.codeAutofill ?? 'off',
    // M262 (owner, 2026-11-22: «تسهيل التسجيل»): the form may leave the password out only where the member can come
    // back without one — the number is proven on the form and the hub signs in with a WhatsApp code.
    passwordOptional: service.phoneProofRequired && (await service.codeLoginReady()),
    // M263: the account deletion starts with its code alone (no password first) on this server.
    deleteByCode: Boolean(deletion),
    // M264: «الجلسات المسجلة» — this server lists the account's signed-in devices and signs them out.
    deviceSessions: true,
    // M267: the card screen offers «أضف إلى المحفظة» only for the wallet this server holds credentials for.
    walletApple: wallet?.walletApple ?? false,
    walletGoogle: wallet?.walletGoogle ?? false,
    // M365-2: the app offers «الدخول ببصمة الوجه» only where the owner's switch is on and the hub keeps passkeys.
    passkey: passkeys ? await passkeys.ready() : false,
    adminOnly: service.adminOnly,
    // M46: which social buttons the app may show (audiences configured on the server).
    social: social.status,
    hubMode,
    testCode: hubMode === 'mock' ? MOCK_CODE : null,
  }));

  app.post(
    '/api/auth/register',
    guard(async (request, reply) => {
      const typed = typedIn(request, 'email');
      if (limited('register', 6, request, reply)) return noteRefusal('register', request, 'rate', typed);
      const body = parse(registerSchema, request.body, reply);
      if (!body) return noteRefusal('register', request, 'invalid', typed, undefined, refusedField(registerSchema, request.body));
      // M262: a sign-up without a password is taken only with a number proven on the form and a hub that signs in by
      // WhatsApp code (the hub's code sign-in wants a stored password hash, so the account gets a random one nobody
      // knows; «نسيت كلمة المرور» sets a real one later). Anything else is refused under the password field.
      let password = body.password;
      if (password === undefined) {
        if (!body.phoneProof || !service.phoneProofRequired || !(await service.codeLoginReady())) {
          noteRefusal('register', request, 'password_required', typed);
          throw new RequestError('password_required', 'كلمة المرور 6 أحرف على الأقل', 400);
        }
        password = randomBytes(24).toString('base64url');
      }
      const input = { ...body, email: body.email ?? '', password };
      const result = await watched('register', request, typed, () => service.register(input, request.ip, langOf(request), sourceOf(request), bundleOf(request)));
      if (body.personaDefaulted && body.persona === 'neutral' && !result.pending && 'me' in result) await personaChange?.markDefaulted(result.me.id);
      return result.pending || 'totp' in result || 'phoneStep' in result ? result : { ...result, me: await withEnglish(request, result.me) };
    }),
  );

  // M257: the sign-up form was opened — one count for the dashboard, nothing about the member (no body beyond the step).
  app.post(
    '/api/auth/form-open',
    guard(async (request, reply) => {
      if (limited('form-open', 30, request, reply)) return;
      const body = parse(z.object({ step: z.enum(['register']) }), request.body, reply);
      if (!body) return;
      refusals?.opened(body.step, sourceOf(request));
      return { ok: true };
    }),
  );

  // M211: «تأكيد الرقم» on the sign-up form: a WhatsApp code before any account exists. Paid messages, so the limits are tight.
  app.post(
    '/api/auth/phone-proof/start',
    guard(async (request, reply) => {
      if (limited('phone-proof', 12, request, reply)) return;
      const body = parse(phoneStartSchema, request.body, reply);
      if (!body) return;
      return service.startPhoneProof(body.phone, body.country, langOf(request));
    }),
  );

  app.post(
    '/api/auth/phone-proof/confirm',
    guard(async (request, reply) => {
      if (limited('phone-proof-code', 20, request, reply)) return;
      const body = parse(phoneProofConfirmSchema, request.body, reply);
      if (!body) return;
      return service.confirmPhoneProof(body.stepToken, body.code);
    }),
  );

  app.post(
    '/api/auth/resend',
    guard(async (request, reply) => {
      if (limited('resend', 6, request, reply)) return;
      const body = parse(pendingSchema, request.body, reply);
      if (!body) return;
      return service.resend(body.pendingToken, request.ip);
    }),
  );

  app.post(
    '/api/auth/verify',
    guard(async (request, reply) => {
      if (limited('verify', 12, request, reply)) return;
      const body = parse(verifySchema, request.body, reply);
      if (!body) return;
      const result = await service.verify(body.pendingToken, body.code, request.ip);
      return 'totp' in result || 'phoneStep' in result || result.pending ? result : { ...result, me: await withEnglish(request, result.me) };
    }),
  );

  app.post(
    '/api/auth/login',
    guard(async (request, reply) => {
      const typed = typedIn(request, 'login');
      if (limited('login', 12, request, reply)) return noteRefusal('login', request, 'rate', typed);
      const body = parse(loginSchema, request.body, reply);
      if (!body) return noteRefusal('login', request, 'invalid', typed, undefined, refusedField(loginSchema, request.body));
      const bundle = { ...bundleOf(request), confirmNumber: body.confirmNumber === true };
      const result = await watched('login', request, typed, () => service.login(body.login, body.password, request.ip, body.country, bundle));
      return result.pending || 'totp' in result || 'phoneStep' in result ? result : { ...result, me: await withEnglish(request, result.me) };
    }),
  );

  // M46: sign in (or first-time register) with a Google / Apple account in seconds.
  app.post(
    '/api/auth/social',
    guard(async (request, reply) => {
      if (limited('social', 12, request, reply)) return;
      const body = parse(socialSchema, request.body, reply);
      if (!body) return;
      const identity = await social.verify(body.provider, body.token);
      const result = await service.socialLogin({ ...identity, name: identity.name || body.name?.trim() || '' }, request.ip, langOf(request), sourceOf(request), bundleOf(request));
      if (identity.picture && onSocialPicture) {
        if ('me' in result && result.me) onSocialPicture(result.me.id, identity.picture);
        else if ('phoneFirst' in result) {
          const now = Date.now();
          for (const [token, held] of heldPictures) if (held.until < now) heldPictures.delete(token);
          if (heldPictures.size < 5_000) heldPictures.set(result.signupToken, { picture: identity.picture, until: now + HELD_PICTURE_MS });
        }
      }
      return 'totp' in result || 'phoneStep' in result || 'phoneFirst' in result || result.pending ? result : { ...result, me: await withEnglish(request, result.me) };
    }),
  );

  // M211: a first Google/Apple sign-in ends here, once its number is proven; before that no account exists.
  app.post(
    '/api/auth/social/complete',
    guard(async (request, reply) => {
      if (limited('social', 12, request, reply)) return;
      const body = parse(socialCompleteSchema, request.body, reply);
      if (!body) return;
      const { signupToken, phoneProof, ...profile } = body;
      const result = await service.completeSocialSignup(signupToken, phoneProof, request.ip, profile);
      const held = heldPictures.get(signupToken);
      heldPictures.delete(signupToken);
      if (held && held.until >= Date.now()) onSocialPicture?.(result.me.id, held.picture);
      return { ...result, me: await withEnglish(request, result.me) };
    }),
  );

  // M259: sign-in with a WhatsApp code and no password. Paid messages and a door into an account: the limits are tight
  // here (per address), in the store (one live step, an hourly budget, five tries a code) and per account per day.
  app.post(
    '/api/auth/code-login/start',
    guard(async (request, reply) => {
      const typed = typedIn(request, 'phone');
      if (limited('code-login', 6, request, reply)) return noteRefusal('login', request, 'rate', typed);
      const body = parse(phoneStartSchema, request.body, reply);
      if (!body) return noteRefusal('login', request, 'invalid', typed, undefined, refusedField(phoneStartSchema, request.body));
      return watched('login', request, typed, () => service.startCodeLogin(body.phone, body.country, request.ip, sourceOf(request)));
    }),
  );

  // M272: the gate's one number field. An account gets its sign-in code; a new number gets the sign-up proof. Only a
  // refusal is counted as a sign-in that stopped, and a new number is not one.
  app.post(
    '/api/auth/quick/start',
    guard(async (request, reply) => {
      const typed = typedIn(request, 'phone');
      if (limited('quick', 12, request, reply)) return noteRefusal('login', request, 'rate', typed);
      const body = parse(phoneStartSchema, request.body, reply);
      if (!body) return noteRefusal('login', request, 'invalid', typed, undefined, refusedField(phoneStartSchema, request.body));
      try {
        const result = await service.quickStart(body.phone, body.country, request.ip, langOf(request), sourceOf(request));
        if (result.kind === 'signin') refusals?.passed('login', sourceOf(request));
        return result;
      } catch (error) {
        if (error instanceof AuthError || error instanceof HubError || error instanceof RequestError) noteRefusal('login', request, error.code, typed, error, refusalDetailOf(error));
        throw error;
      }
    }),
  );

  app.post(
    '/api/auth/code-login/verify',
    guard(async (request, reply) => {
      if (limited('code-login-code', 20, request, reply)) return;
      const body = parse(phoneStepSchema, request.body, reply);
      if (!body) return;
      const result = await service.confirmCodeLogin(body.stepToken, body.code, request.ip, sourceOf(request));
      return result.pending || 'totp' in result || 'phoneStep' in result ? result : { ...result, me: await withEnglish(request, result.me) };
    }),
  );

  // M343: the code steps are born deep inside the service; this is how they learn what the calling bundle can draw.
  // preHandler, not onRequest: the body is parsed by then, so the scope reaches the handler unbroken.
  app.addHook('preHandler', (request, _reply, done) => {
    bundleScope.run({ waReply: bundleKnows(request.headers['x-app-gate'], WA_REPLY_CAPABILITY) }, done);
  });

  // M343: the code screen asks this every few seconds: did the code fail to arrive, did the member's own WhatsApp
  // message come in. Members behind one carrier address share the budget, so it is wide; the token is the real key.
  app.post(
    '/api/auth/phone/state',
    guard(async (request, reply) => {
      if (limited('phone-state', 1500, request, reply)) return;
      const body = parse(phoneStateSchema, request.body, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      return service.phoneStepState(body.stepToken);
    }),
  );

  // M203: the WhatsApp code ends a sign-in. Everything else about the step is the store's (one live step, hourly budget).
  app.post(
    '/api/auth/phone/verify',
    guard(async (request, reply) => {
      if (limited('phone-code', 20, request, reply)) return;
      const body = parse(phoneStepSchema, request.body, reply);
      if (!body) return;
      const result = await service.phoneLogin(body.stepToken, body.code);
      return { ...result, me: await withEnglish(request, result.me) };
    }),
  );

  app.post(
    '/api/auth/phone/resend',
    guard(async (request, reply) => {
      if (limited('phone-resend', 10, request, reply)) return;
      const body = parse(phoneResendSchema, request.body, reply);
      if (!body) return;
      // M204: WhatsApp only. A bundle from before M204 still has the «send it to my e-mail» button.
      if (body.via === 'email') {
        return reply.code(400).send({ error: { code: 'phone_code_whatsapp_only', message: 'الرمز يُرسل على واتساب فقط. إذا لم يصلك، تواصل مع دعم النادي على واتساب.' } });
      }
      return service.resendPhoneCode(body.stepToken);
    }),
  );

  // M203: a number is saved only after its code (completion gate, profile editor).
  app.post(
    '/api/me/phone/start',
    guard(async (request, reply) => {
      if (limited('phone-start', 10, request, reply)) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const body = parse(phoneStartSchema, request.body, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      const started = await service.startPhoneChange(auth.session, body.phone, body.country, sourceOf(request), langOf(request));
      return 'me' in started ? { ...started, me: await withEnglish(request, started.me) } : started;
    }),
  );

  // M203: the «أكّد رقمك» alert: the code goes to the registered number.
  app.post(
    '/api/me/phone/confirm',
    guard(async (request, reply) => {
      if (limited('phone-start', 10, request, reply)) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      void reply.header('cache-control', 'no-store');
      return service.startPhoneConfirm(auth.session);
    }),
  );

  app.post(
    '/api/me/phone/verify',
    guard(async (request, reply) => {
      if (limited('phone-code', 20, request, reply)) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const body = parse(phoneStepSchema, request.body, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      const me = await service.confirmPhoneChange(auth.session, body.stepToken, body.code, sourceOf(request));
      return { me: await withEnglish(request, me) };
    }),
  );

  // Dashboard sign-in (M18): the same hub account, plus a short-lived e-mailed code when ADMIN_OTP is on.
  app.post(
    '/api/admin/auth/login',
    guard(async (request, reply) => {
      if (limited('admin-login', 10, request, reply)) return;
      const body = parse(adminLoginSchema, request.body, reply);
      if (!body) return;
      return service.adminLogin(body.login, body.password, request.ip, body.remember);
    }),
  );

  app.post(
    '/api/admin/auth/verify',
    guard(async (request, reply) => {
      if (limited('admin-otp', 20, request, reply)) return;
      const body = parse(otpVerifySchema, request.body, reply);
      if (!body) return;
      return service.adminVerify(body.challengeToken, body.code, body.remember);
    }),
  );

  app.post(
    '/api/admin/auth/resend',
    guard(async (request, reply) => {
      if (limited('admin-resend', 8, request, reply)) return;
      const body = parse(otpChallengeSchema, request.body, reply);
      if (!body) return;
      return service.adminResend(body.challengeToken);
    }),
  );

  // M140: the authenticator code completes a member sign-in whose account has one.
  app.post(
    '/api/auth/totp',
    guard(async (request, reply) => {
      if (limited('totp', 20, request, reply)) return;
      const body = parse(totpStepSchema, request.body, reply);
      if (!body) return;
      const result = await service.totpLogin(body.stepToken, body.code);
      return { ...result, me: await withEnglish(request, result.me) };
    }),
  );

  // M140: dashboard — the authenticator code of an enrolled account, or the first code of a fresh enrolment.
  app.post(
    '/api/admin/auth/totp/verify',
    guard(async (request, reply) => {
      if (limited('admin-totp', 20, request, reply)) return;
      const body = parse(adminTotpStepSchema, request.body, reply);
      if (!body) return;
      return service.adminTotpVerify(body.stepToken, body.code, body.remember);
    }),
  );

  app.post(
    '/api/admin/auth/totp/enroll',
    guard(async (request, reply) => {
      if (limited('admin-totp', 20, request, reply)) return;
      const body = parse(adminTotpSetupSchema, request.body, reply);
      if (!body) return;
      return service.adminTotpEnroll(body.setupToken, body.code, body.remember);
    }),
  );

  // M140: «حماية إضافية» in the account — status, enrol / re-link, backup codes, off (never off for dashboard accounts while ADMIN_TOTP=1).
  app.get(
    '/api/me/totp',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      void reply.header('cache-control', 'no-store');
      return service.totpStatus(current.session.contactId);
    }),
  );

  app.post(
    '/api/me/totp/setup',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      if (limited('totp-account', 20, request, reply)) return;
      const body = parse(totpSetupStartSchema, request.body ?? {}, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      return service.totpSetup(current.session, body.code);
    }),
  );

  app.post(
    '/api/me/totp/confirm',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      if (limited('totp-account', 20, request, reply)) return;
      const body = parse(totpSetupSchema, request.body, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      return service.totpConfirm(current.session, body.setupToken, body.code);
    }),
  );

  app.post(
    '/api/me/totp/backup',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      if (limited('totp-account', 20, request, reply)) return;
      const body = parse(totpCodeBodySchema, request.body, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      return service.totpBackup(current.session, body.code);
    }),
  );

  app.post(
    '/api/me/totp/disable',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      if (limited('totp-account', 20, request, reply)) return;
      const body = parse(totpCodeBodySchema, request.body, reply);
      if (!body) return;
      await service.totpDisable(current.session, body.code);
      return { ok: true };
    }),
  );

  app.post(
    '/api/auth/reset/request',
    guard(async (request, reply) => {
      const typed = typedIn(request, 'login');
      // M288: asking and confirming shared one budget of 6 per address, so a member who asked twice and mistyped a
      // code was told «محاولات كثيرة» (three of the six resets that stopped in a week). Each has its own now.
      if (limited('reset', 8, request, reply)) return noteRefusal('reset', request, 'rate', typed);
      const body = parse(resetRequestSchema, request.body, reply);
      if (!body) return noteRefusal('reset', request, 'invalid', typed, undefined, refusedField(resetRequestSchema, request.body));
      const sent = await watched('reset', request, typed, () => service.requestReset(body.login, request.ip, body.country, body.channel));
      return { ok: true, ...sent };
    }),
  );

  app.post(
    '/api/auth/reset/confirm',
    guard(async (request, reply) => {
      const typed = typedIn(request, 'login');
      if (limited('reset-confirm', 15, request, reply)) return noteRefusal('reset', request, 'rate', typed);
      const body = parse(resetConfirmSchema, request.body, reply);
      if (!body) return noteRefusal('reset', request, 'invalid', typed, undefined, refusedField(resetConfirmSchema, request.body));
      await watched('reset', request, typed, () => service.confirmReset(body.login, body.code, body.password, request.ip, body.country));
      return { ok: true };
    }),
  );

  app.post(
    '/api/auth/logout',
    guard(async (request, reply) => {
      const auth = await requireSession(request, reply);
      if (!auth) return;
      await service.logout(auth.token, auth.session);
      return { ok: true };
    }),
  );

  // M264 «الجلسات المسجلة»: the member's own signed-in devices — address, country, device, last activity.
  app.get(
    '/api/me/sessions',
    guard(async (request, reply) => {
      const auth = await requireSession(request, reply);
      if (!auth) return;
      void reply.header('cache-control', 'no-store');
      const lang = langOf(request);
      const sessions = (await service.sessionsOf(auth.session)).map((record) => toDevice(record, auth.session, lang));
      // This device leads the list; the rest stay in their order (the latest active first).
      return { sessions: [...sessions.filter((item) => item.current), ...sessions.filter((item) => !item.current)] };
    }),
  );

  app.post(
    '/api/me/sessions/sign-out-others',
    guard(async (request, reply) => {
      const auth = await requireSession(request, reply);
      if (!auth) return;
      if (limited('sessions-end', 30, request, reply)) return;
      void reply.header('cache-control', 'no-store');
      return { ok: true, ended: await service.endOtherSessions(auth.session) };
    }),
  );

  app.delete(
    '/api/me/sessions/:id',
    guard(async (request, reply) => {
      const auth = await requireSession(request, reply);
      if (!auth) return;
      if (limited('sessions-end', 30, request, reply)) return;
      void reply.header('cache-control', 'no-store');
      const id = String((request.params as { id?: unknown }).id ?? '');
      // This device leaves through «تسجيل الخروج» itself, which also clears what the app keeps on the phone.
      if (id === auth.session.sid) throw new RequestError('current_session', 'هذا هو الجهاز الحالي؛ استخدم «تسجيل الخروج» للخروج منه', 400);
      if (!/^[A-Za-z0-9_-]{16}$/.test(id) || !(await service.endSession(auth.session, id))) {
        throw new RequestError('session_gone', 'هذه الجلسة انتهت بالفعل', 404);
      }
      return { ok: true };
    }),
  );

  app.get(
    '/api/me',
    guard(async (request, reply) => {
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const query = meQuerySchema.safeParse(request.query);
      const me = await service.me(auth.session, query.success && query.data.fresh === '1');
      return { me: await withEnglish(request, me) };
    }),
  );

  app.patch(
    '/api/me',
    guard(async (request, reply) => {
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const body = parse(profileSchema, request.body, reply);
      if (!body) return;
      if (body.phone !== undefined && service.phonePatchClosed) {
        return reply.code(403).send({ error: { code: 'phone_code_update', message: 'حدّث التطبيق لتغيير رقمك' } });
      }
      // M101: members change the persona through the e-mailed-code flow below; the direct patch
      // stays for the club's admins only (they demo the three apps without the 30-day window).
      if (body.persona !== undefined) {
        const current = await service.me(auth.session);
        if (!current.isAdmin && current.persona && current.persona !== body.persona) {
          return reply.code(403).send({ error: { code: 'persona_code_required', message: 'تغيير التوجه يتم بالرمز المُرسل إلى بريدك الإلكتروني' } });
        }
      }
      const me = await service.updateProfile(auth.session, body, sourceOf(request), langOf(request));
      return { me: await withEnglish(request, me) };
    }),
  );

  // M101 «تغيير التوجه»: the member asks, a code lands in his mailbox, and the confirmed code
  // applies the change at the hub — once every 30 days (admins switch directly, see PATCH above).
  app.post(
    '/api/me/persona/request',
    guard(async (request, reply) => {
      if (!personaChange) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      if (limited('persona', 10, request, reply)) return;
      const body = parse(z.object({ persona: personaSchema }), request.body, reply);
      if (!body) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const me = await service.me(auth.session);
      if (me.persona === body.persona) {
        return reply.code(400).send({ error: { code: 'persona_same', message: 'هذا هو توجهك الحالي بالفعل' } });
      }
      const personaEntry = PERSONAS.find((item) => item.key === body.persona);
      // M122: the member's code mail follows the app language the request came in.
      const en = langOf(request) === 'en';
      const label = (en ? personaEntry?.labelEn : personaEntry?.label) ?? body.persona;
      let via: 'whatsapp' | 'email' = 'email';
      const result = await personaChange.request(me.id, body.persona, async (code) => {
        try {
          via = await sendActionCode(request, me, code, async () => void (await mailer?.send({
            to: [me.email],
            subject: en ? 'Your category change code — Investors Club' : 'رمز تغيير التوجه — نادي المستثمرين',
            text: en
              ? [`Your confirmation code for changing your category to "${label}": ${code}`, 'The code is valid for 10 minutes and for one use only.', '', 'You can change your category once per membership year.', 'If you did not ask for this change, ignore this message.'].join('\n')
              : [`رمز تأكيد تغيير توجهك إلى «${label}»: ${code}`, 'الرمز صالح لمدة 10 دقائق ولمرة واحدة فقط.', '', 'يمكنك تغيير توجهك مرة واحدة خلال سنة العضوية.', 'إذا لم تطلب هذا التغيير فتجاهل هذه الرسالة.'].join('\n'),
          })));
        } catch (error) {
          request.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'persona change code was not mailed');
          throw new Error('mail_failed');
        }
      }).catch((cause: unknown) => {
        if (cause instanceof Error && cause.message === 'mail_failed') return null;
        throw cause;
      });
      if (!result) return reply.code(503).send({ error: { code: 'mail_failed', message: 'تعذر إرسال الرمز الآن، حاول بعد قليل' } });
      if (!result.ok) {
        if (result.reason === 'cooldown') {
          // M109d: the owner's wording — the yearly change is used up; the dashboard request is the way.
          return reply.code(429).send({ error: { code: 'persona_cooldown', message: `يمكنك تغيير فئتك مرة واحدة فقط خلال السنة — متبقٍ ${result.daysLeft} يومًا. يمكنك إرسال «طلب تغيير الفئة» إلى الإدارة.`, daysLeft: result.daysLeft } });
        }
        if (result.reason === 'too_soon') {
          return reply.code(429).send({ error: { code: 'persona_too_soon', message: `انتظر ${result.waitSeconds} ثانية قبل طلب رمز جديد` } });
        }
        return reply.code(429).send({ error: { code: 'persona_too_many', message: 'طلبات كثيرة، حاول لاحقًا' } });
      }
      return { ok: true, email: me.email, via, phone: maskNumber(me.phone), seconds: result.seconds, days: PERSONA_CHANGE_DAYS };
    }),
  );

  app.post(
    '/api/me/persona/confirm',
    guard(async (request, reply) => {
      if (!personaChange) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      if (limited('persona-confirm', 20, request, reply)) return;
      const body = parse(z.object({ code: codeSchema }), request.body, reply);
      if (!body) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const me = await service.me(auth.session);
      const result = await personaChange.confirm(me.id, body.code);
      if (!result.ok) {
        const message =
          result.reason === 'bad_code'
            ? `الرمز غير صحيح — متبقٍ ${result.attemptsLeft} محاولات`
            : result.reason === 'code_expired'
              ? 'انتهت صلاحية الرمز، اطلب رمزًا جديدًا'
              : result.reason === 'locked'
                ? 'محاولات خاطئة كثيرة، اطلب رمزًا جديدًا لاحقًا'
                : 'لا يوجد طلب تغيير قائم، ابدأ من جديد';
        return reply.code(400).send({ error: { code: `persona_${result.reason}`, message } });
      }
      const updated = await service.updateProfile(auth.session, { persona: result.persona }, sourceOf(request));
      if (!updated.isAdmin && !(await personaChange.takeDefaulted(me.id))) await personaChange.stamp(me.id);
      return { me: await withEnglish(request, updated) };
    }),
  );

  // M109d: where the member's persona stands — days left in the yearly window and his latest request.
  app.get(
    '/api/me/persona/state',
    guard(async (request, reply) => {
      if (!personaChange || !personaRequests) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const me = await service.me(auth.session);
      const [daysLeft, mine] = await Promise.all([me.isAdmin ? 0 : personaChange.daysLeft(me.id), personaRequests.mine(me.id)]);
      return { daysLeft, request: mine ? toMyPersonaRequest(mine) : null };
    }),
  );

  // M109d «طلب تغيير الصفة»: once the yearly change is used up, the member asks and the dashboard decides.
  app.post(
    '/api/me/persona/change-request',
    guard(async (request, reply) => {
      if (!personaChange || !personaRequests) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      if (limited('persona-request', 10, request, reply)) return;
      const body = parse(z.object({ persona: personaSchema, note: z.string().trim().max(300).default('') }), request.body, reply);
      if (!body) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const me = await service.me(auth.session);
      if (me.persona === body.persona) {
        return reply.code(400).send({ error: { code: 'persona_same', message: 'هذا هو توجهك الحالي بالفعل' } });
      }
      const daysLeft = me.isAdmin ? 0 : await personaChange.daysLeft(me.id);
      if (daysLeft === 0) {
        return reply.code(400).send({ error: { code: 'window_open', message: 'تغييرك السنوي ما زال متاحًا — غيّر توجهك مباشرة بالرمز المرسل إلى بريدك' } });
      }
      const created = await personaRequests.create(me, auth.session.uuid, body.persona, body.note, langOf(request));
      notices?.received(fromPersona(created), { email: me.email, contactEmail: me.contactEmail, name: me.name, lang: langOf(request) });
      // M322: the team is mailed the request it must decide (this event had no mail).
      notifier?.personaChangeRequested({ id: created.id, name: me.name, phone: me.phone, email: me.email, fromLabel: me.personaLabel, title: fromPersona(created).title, note: created.note });
      return reply.code(201).send({ request: toMyPersonaRequest(created) });
    }),
  );

  // The dashboard's review: approve applies the persona at the hub first, so a failed hub call
  // leaves the request pending for a retry after the member signs in again.
  const requireDashboard = dashboardGuard(service);

  // M255 «أسباب تعثّر التسجيل»: where sign-ups, sign-ins and resets stopped over the last days — counts only.
  app.get(
    '/api/admin/auth/refusals',
    guard(async (request, reply) => {
      if (!refusals) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      const admin = await requireDashboard(request, reply);
      if (!admin) return;
      const query = parse(z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }), request.query, reply);
      if (!query) return;
      void reply.header('cache-control', 'no-store');
      return refusals.report(query.days);
    }),
  );

  // M343 «أكواد واتساب» (owner, 2026-12-10: «عايز ضروري جدا نشوف ليه في ناس كتير تشتكي ان الكود مش بيوصل»): how many code
  // steps started and finished, what Meta did with the codes and why it refused some, by country. Counts only.
  app.get(
    '/api/admin/auth/codes',
    guard(async (request, reply) => {
      const admin = await requireDashboard(request, reply);
      if (!admin) return;
      const query = parse(z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }), request.query, reply);
      if (!query) return;
      void reply.header('cache-control', 'no-store');
      const meta = whatsapp ? await whatsapp.codeReport(query.days) : null;
      const names = new Map(COUNTRIES.map((country) => [country.dial.replace(/\D+/g, ''), { name: country.name, nameEn: country.nameEn }]));
      return {
        days: query.days,
        on: Boolean(whatsapp?.enabled),
        readyMessage: Boolean(await whatsapp?.ownNumber()),
        steps: await service.phoneCodeTally(query.days),
        logFrom: meta?.logFrom ?? null,
        codes: meta?.codes ?? null,
        reasons: meta?.reasons ?? [],
        countries: (meta?.countries ?? []).map((row) => ({ ...row, name: names.get(row.dial)?.name ?? 'دول أخرى', nameEn: names.get(row.dial)?.nameEn ?? 'Other countries' })),
        inbound: meta?.inbound ?? 0,
      };
    }),
  );

  app.get(
    '/api/admin/persona-requests',
    guard(async (request, reply) => {
      if (!personaRequests) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      const admin = await requireDashboard(request, reply);
      if (!admin) return;
      const query = parse(z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }), request.query, reply);
      if (!query) return;
      return { requests: (await personaRequests.list(query.status ?? null)).map(toAdminPersonaRequest) };
    }),
  );

  app.post(
    '/api/admin/persona-requests/:id/decision',
    guard(async (request, reply) => {
      if (!personaRequests) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      const admin = await requireDashboard(request, reply);
      if (!admin) return;
      const params = parse(z.object({ id: z.string().uuid() }), request.params, reply);
      if (!params) return;
      const body = parse(z.object({ action: z.enum(['approve', 'reject']), note: z.string().trim().max(300).default('') }), request.body, reply);
      if (!body) return;
      if (body.action === 'approve') {
        const pending = await personaRequests.pending(params.id);
        if (!pending) return reply.code(404).send({ error: { code: 'not_found', message: 'لا يوجد طلب قائم بهذا الرقم' } });
        try {
          await service.applyPersonaFor(pending.uuid, pending.to);
        } catch {
          return reply.code(409).send({
            error: { code: 'member_session_gone', message: 'تعذر تطبيق التغيير: جلسة العضو انتهت — اطلب منه فتح التطبيق وتسجيل الدخول ثم أعد المحاولة' },
          });
        }
        service.forget(pending.contactId);
      }
      const decided = await personaRequests.decide(params.id, body.action === 'approve' ? 'approved' : 'rejected', admin.me.name || admin.me.email, body.note);
      // M122: the push service maps the persona key to each language's label itself.
      push?.personaChangeDecided(decided.contactId, decided.status === 'approved', decided.to, decided.adminNote);
      notices?.changed(fromPersona(decided), { email: decided.email, name: decided.name, lang: decided.lang }, { push: false });
      return { request: toAdminPersonaRequest(decided) };
    }),
  );

  // M117: deleting is never instant any more — the old route now SCHEDULES the 30-day deletion
  // (pre-M117 app bundles still call it; they get the same grace window, just without the code step).
  app.delete(
    '/api/me',
    guard(async (request, reply) => {
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const body = parse(deleteSchema, request.body, reply);
      if (!body) return;
      // M241: the hub's instant deletion takes the password itself, so a provider proof needs the scheduled flow.
      if (!deletion && body.password === undefined) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      // M241: verifying a token can reach the provider's key server, so the proof shares the three-step route's limit.
      if (body.password === undefined && limited('delete-start', 10, request, reply)) return;
      const me = await service.me(auth.session);
      await proveOwner(auth.session, body);
      if (!deletion) {
        // Old tests without the store keep the original instant behaviour.
        await service.deleteAccount(auth.token, auth.session, body.password ?? '');
        notifier?.accountDeletionRequested({ email: me.email, name: me.name, phone: me.phone, note: body.reason ?? '', ip: request.ip });
        return { ok: true };
      }
      const row = await deletion.schedule({ contactId: me.id, uuid: auth.session.uuid, email: me.email, name: me.name, phone: me.phone }, body.reason ?? '');
      notices?.received(fromDeletion(row), { email: me.email, contactEmail: me.contactEmail, name: me.name, lang: langOf(request) });
      notifier?.accountDeletionRequested({ email: me.email, name: me.name, phone: me.phone, note: `${body.reason ?? ''} — حذف مجدول بعد ${DELETION_GRACE_DAYS} يومًا (${row.dueAt.slice(0, 10)})`, ip: request.ip });
      return { ok: true, dueAt: row.dueAt, daysLeft: DELETION_GRACE_DAYS };
    }),
  );

  // M117 «حذف الحساب على ثلاث خطوات»: password → an e-mailed code → the confirm word the app
  // shows. Nothing is deleted on the spot: the request is scheduled 30 days ahead, the member
  // keeps using the app with a countdown and may cancel any time; on the due day the management
  // is mailed to execute the hub deletion.
  app.post(
    '/api/me/delete/start',
    guard(async (request, reply) => {
      if (!deletion) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      if (limited('delete-start', 10, request, reply)) return;
      const body = parse(deleteSchema, request.body, reply);
      if (!body) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const me = await service.me(auth.session);
      if (await deletion.statusOf(me.id)) {
        return reply.code(409).send({ error: { code: 'already_scheduled', message: 'حذف حسابك مجدول بالفعل' } });
      }
      await proveOwner(auth.session, body, true);
      // M122: the deletion code mail follows the app language the request came in.
      const en = langOf(request) === 'en';
      let via: 'whatsapp' | 'email' = 'email';
      const result = await deletion.request(me.id, body.reason ?? '', async (code) => {
        try {
          via = await sendActionCode(request, me, code, async () => void (await mailer?.send({
            to: [me.email],
            subject: en ? 'Your account deletion code — Investors Club' : 'رمز تأكيد حذف الحساب — نادي المستثمرين',
            text: en
              ? [`Your account deletion confirmation code: ${code}`, 'The code is valid for 10 minutes and for one use only.', '', `After you confirm, your account stays active for ${DELETION_GRACE_DAYS} days and you can cancel at any time during them.`, 'If you did not ask to delete your account, ignore this message and change your password.'].join('\n')
              : [`رمز تأكيد حذف حسابك: ${code}`, 'الرمز صالح لمدة 10 دقائق ولمرة واحدة فقط.', '', `بعد التأكيد يبقى حسابك فعالًا ${DELETION_GRACE_DAYS} يومًا ويمكنك التراجع خلالها في أي وقت.`, 'إذا لم تطلب حذف حسابك فتجاهل هذه الرسالة وغيّر كلمة مرورك.'].join('\n'),
          })));
        } catch (error) {
          request.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'deletion code was not mailed');
          throw new Error('mail_failed');
        }
      }, en ? 'en' : 'ar').catch((cause: unknown) => {
        if (cause instanceof Error && cause.message === 'mail_failed') return null;
        throw cause;
      });
      if (!result) return reply.code(503).send({ error: { code: 'mail_failed', message: 'تعذر إرسال الرمز الآن، حاول بعد قليل' } });
      if (!result.ok) {
        if (result.reason === 'too_soon') return reply.code(429).send({ error: { code: 'delete_too_soon', message: `انتظر ${result.waitSeconds} ثانية قبل طلب رمز جديد` } });
        return reply.code(429).send({ error: { code: 'delete_too_many', message: 'طلبات كثيرة، حاول لاحقًا' } });
      }
      return { ok: true, email: me.email, via, phone: maskNumber(me.phone), seconds: result.seconds, word: result.word, days: DELETION_GRACE_DAYS };
    }),
  );

  app.post(
    '/api/me/delete/confirm',
    guard(async (request, reply) => {
      if (!deletion) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      if (limited('delete-confirm', 20, request, reply)) return;
      const body = parse(z.object({ code: codeSchema, word: z.string().trim().min(1, 'اكتب كلمة التأكيد').max(40) }), request.body, reply);
      if (!body) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const me = await service.me(auth.session);
      const result = await deletion.confirm(me.id, body.code, body.word);
      if (!result.ok) {
        const message =
          result.reason === 'bad_code'
            ? `الرمز غير صحيح — متبقٍ ${result.attemptsLeft} محاولات`
            : result.reason === 'bad_word'
              ? 'كلمة التأكيد غير مطابقة — اكتبها كما تظهر لك'
              : result.reason === 'code_expired'
                ? 'انتهت صلاحية الرمز، اطلب رمزًا جديدًا'
                : result.reason === 'locked'
                  ? 'محاولات خاطئة كثيرة، ابدأ من جديد'
                  : 'لا يوجد طلب حذف قائم، ابدأ من جديد';
        return reply.code(400).send({ error: { code: `delete_${result.reason}`, message } });
      }
      const row = await deletion.schedule({ contactId: me.id, uuid: auth.session.uuid, email: me.email, name: me.name, phone: me.phone }, result.reason);
      notices?.received(fromDeletion(row), { email: me.email, contactEmail: me.contactEmail, name: me.name, lang: langOf(request) });
      notifier?.accountDeletionRequested({ email: me.email, name: me.name, phone: me.phone, note: `${result.reason} — حذف مجدول بعد ${DELETION_GRACE_DAYS} يومًا (${row.dueAt.slice(0, 10)})`, ip: request.ip });
      return { ok: true, dueAt: row.dueAt, daysLeft: DELETION_GRACE_DAYS };
    }),
  );

  // The countdown the app shows in حسابي, and the member's way back.
  app.get(
    '/api/me/delete/state',
    guard(async (request, reply) => {
      if (!deletion) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const me = await service.me(auth.session);
      return { scheduled: await deletion.statusOf(me.id) };
    }),
  );

  app.post(
    '/api/me/delete/cancel',
    guard(async (request, reply) => {
      if (!deletion) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const me = await service.me(auth.session);
      const removed = await deletion.cancel(me.id);
      if (removed) notifier?.accountDeletionRequested({ email: me.email, name: me.name, phone: me.phone, note: 'تراجع العضو عن حذف حسابه — أُلغي الطلب المجدول.', ip: request.ip });
      return { ok: true, cancelled: removed };
    }),
  );

  // M365-2: the passkey routes live inside this plugin, so the hooks above (the sign-in device note of M264, the
  // bundle scope of M343) cover them and the account answer is shaped by the same `withEnglish`.
  if (passkeys) await app.register(passkeyRoutes, { service, passkeys, shapeMe: withEnglish });
};
