import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['test', 'production']).default('test'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  LOG_LEVEL: z.string().min(1).default('info'),
  DATABASE_URL: z.string().min(1).optional(),
  // Public base URL of this server (Paymob callbacks and the payment pages). Railway injects RAILWAY_PUBLIC_DOMAIN.
  PUBLIC_URL: z.string().url().optional(),
  RAILWAY_PUBLIC_DOMAIN: z.string().min(1).optional(),
  PB_FEED_URL: z.string().min(1).default('https://vibesholding.com/wp-json/pb/v1/projects'),
  PB_FEED_KEY: z.string().min(1).optional(),
  PB_REFRESH_MINUTES: z.coerce.number().positive().default(10),
  // Projects Bank bridge (plugin 39.0, docs/BRIDGE_V2.md 2): balance, unlock and grant. The key is shown once in the
  // plugin's settings and also signs the plugin's webhook to /api/webhooks/pb. Without it: the mock with the mock hub, else off.
  PB_BRIDGE_URL: z.string().url().default('https://vibesholding.com/wp-json/pb/v1/bridge'),
  PB_BRIDGE_KEY: z.string().min(20).optional(),
  // vcmem.com hub (Vibes AI Assistant plugin). The server is registered there as a tenant site.
  HUB_MODE: z.enum(['live', 'mock']).optional(),
  HUB_URL: z.string().url().default('https://vcmem.com'),
  HUB_SITE_KEY: z.string().min(20).optional(),
  // In the test environment registrations on the live hub stay closed unless the owner opens them.
  HUB_ALLOW_TEST_REGISTRATION: z.enum(['0', '1']).default('1'),
  // M79-launch (owner, 2026-10-17): the test app is OPEN for everyone to try the personas; '1' restores the old admins-only preview.
  AUTH_ADMIN_ONLY: z.enum(['0', '1']).default('0'),
  // M87: the advisor's daily persona push; '0' kills it cold.
  COMPANION_PUSH: z.enum(['0', '1']).default('1'),
  // M195, IGNORED since M239: the floor is the owner's baseline, then the version live in each store; his own floor is typed through the admin API under a new key. Kept so an old Railway variable does not fail the boot.
  MIN_APP_VERSION: z.string().trim().default(''),
  // M195, IGNORED since M239: a request with no version is never judged (that rule told people on the latest build to update, M200). Kept so an old Railway variable does not fail the boot.
  APP_REQUIRE_VERSION: z.enum(['0', '1']).default('1'),
  // M239 (owner, 2026-11-14: anyone below 1.3.0 must update, and every new store build retires the one before it): the gate judges only a binary PROVEN older than the floor. Unset = ON for the production app and OFF on the test server (its preview builds are older binaries by design); '0' switches it off anywhere (M200), '1' forces it on.
  APP_VERSION_GATE: z.enum(['0', '1']).optional(),
  // M239: hours a new version must have been live in a store before it becomes that platform's floor (review, staged rollout and store caches settle first).
  APP_FLOOR_GRACE_HOURS: z.coerce.number().min(12).max(24 * 30).catch(24),
  // M179: the advisor's market-move alerts (push when a quote moves sharply); '0' kills it cold. Thresholds live in the dashboard.
  // M325 (owner, 2026-12-02: «عايز ألغي الذهب خالص… اقفلها تماما من سيرفر»): OFF unless a server sets '1'. The only quote that
  // alerted was gold (M316), so this is the club-wide gold alert and its calm daily line.
  MARKET_ALERTS: z.enum(['0', '1']).default('0'),
  // M317: '0' stops the advisor's help in the search (the ranked search and the spelling repair stay).
  SEARCH_ASSIST: z.enum(['0', '1']).default('1'),
  // M306: '0' stops the members' own gold alerts cold (their saved rules stay).
  // M325: OFF by default with the club's own gold alert — no gold push of any kind leaves the server.
  GOLD_ALERTS: z.enum(['0', '1']).default('0'),
  /** M182b: the breaking-news push (money story with a hard-hitting headline); '0' kills it. */
  // Signs the hub's webhook to /api/webhooks/hub (hub settings «app_webhook_secret», shown once). Unset = the webhook answers 503.
  HUB_WEBHOOK_SECRET: z.string().min(20).optional(),
  SESSION_DAYS: z.coerce.number().int().positive().default(180),
  // M203 (owner, 2026-11-06): WhatsApp code at every new sign-in. off = nothing asked; on = bundles that can draw the step;
  // strict = older bundles are refused too (the owner decides when; a forced update cost members before, see M200).
  PHONE_CODE_MODE: z.enum(['off', 'on', 'strict']).default('off'),
  // M260: one WhatsApp reminder to a new account that has no membership a day later (whatsapp/reminder.ts). It
  // leaves only once Meta approved the template `club_membership_reminder`; `off` stops it at once.
  MEMBERSHIP_REMINDER: z.enum(['off', 'on']).default('on'),
  MEMBERSHIP_REMINDER_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  // M299: the renewal reminders and the unused-hours notice (renewal/service.ts), app notifications only; `off`
  // stops the daily sweep at once. The recap page does not depend on it.
  // 2026-11-30 (coordinator, before the first push): the DEFAULT is off. The reminders and the anniversary greeting
  // open screens that exist only in the next store build (`/recap`, the renewal button), and the server is pushed
  // before that build is in the stores. The owner sets RENEWAL_REMINDERS=on on Railway once the build is live.
  RENEWAL_REMINDERS: z.enum(['off', 'on']).default('off'),
  // M365-4: the reminder before a confirmed HQ booking (hq/reminders.ts), app notification + inbox trace. DEFAULT off
  // like the renewal reminders: the owner sets HQ_REMINDERS=on on Railway once build 2.0.0 is live. HQ_REMINDER_HOURS
  // = the lead times in hours, comma-separated (1–168 each); a broken value falls back to «24,2».
  HQ_REMINDERS: z.enum(['off', 'on']).default('off'),
  HQ_REMINDER_HOURS: z.string().default('24,2'),
  // M259: sign-in with a WhatsApp code and no password. On wherever the WhatsApp code is on and the hub knows the
  // op (plugin 2.31.0); `off` hides it at once. The codes one account may ask for in a day are capped.
  CODE_LOGIN: z.enum(['off', 'on']).default('on'),
  // M288 (owner, 2026-11-29: «رفع حد رموز الدخول من 3 في اليوم… نفذ فورا»): 10 a day. With the code as the main
  // sign-in, three were gone after a mistyped code and a second phone. The hourly guard of the code store still stands.
  CODE_LOGIN_DAILY: z.coerce.number().int().min(1).max(20).default(10),
  // M272: the hub opens a code sign-in only for a number its owner already proved on WhatsApp. `on` lets the code
  // itself be that proof (what «نسيت كلمة المرور» on WhatsApp already trusts). The owner's call; needs hub 2.34.0.
  // M288 (owner, 2026-11-29: «واتس اب اجباري… لازم نحل كل مشاكل تعثر التسجيل دي بشكل نهائي»): on by default — an
  // unproven number was the second cause of a sign-in that stopped, and its right code is the proof the owner asks for.
  CODE_LOGIN_UNPROVEN: z.enum(['off', 'on']).default('on'),
  // M365-2: sign-in with a passkey (Face ID / fingerprint) instead of a WhatsApp code on a new device. DEFAULT off:
  // nothing of it is drawn or answered until the owner sets PASSKEY_LOGIN=on on Railway, after hub 2.36.0 is live and
  // build 2.0.0 passed its real-device check. PASSKEY_RP_ID = the host that serves the association files (default: the
  // host of PUBLIC_URL); PASSKEY_ORIGINS = extra allowed origins, comma-separated (a local debug build's key hash).
  PASSKEY_LOGIN: z.enum(['off', 'on']).default('off'),
  PASSKEY_RP_ID: z.string().default(''),
  PASSKEY_ORIGINS: z.string().default(''),
  // M288: an account whose number is not proven on WhatsApp uses nothing until it is (the app's cover, drawn by the
  // bundles that know `phoneMandatory`). `off` goes back to the M209 popup with «لاحقًا» at once. `strict` closes
  // the account on the SERVER too, so the builds already on phones are held as well: every signed-in route but the
  // account itself, the number's code and the sign-out answers 403 `phone_required` (bundles that can draw the code
  // only; an older one is the forced update's business). The owner turns it on — it reaches every phone at once.
  PHONE_PROOF_MANDATORY: z.enum(['off', 'on', 'strict']).default('on'),
  // M211: sign-up codes leave before an account exists, so a hard daily ceiling guards the paid channel.
  PHONE_PROOF_DAILY_CAP: z.coerce.number().int().min(1).default(1500),
  // M203: the store reviewers sign in with no code (docs/STORES.md promises e-mail + password, no 2FA). Comma list.
  PHONE_CODE_EXEMPT: z.string().default('ceo@vibesholding.com,development+appledemo@vibesholding.com'),
  // Dashboard sign-in code by e-mail (M18): a second step after the hub password. Off until the mail delay is measured.
  // A code lives ADMIN_OTP_SECONDS; a dashboard session asks for a new code after ADMIN_SESSION_HOURS.
  ADMIN_OTP: z.enum(['0', '1']).default('0'),
  // M140: every dashboard account (admin + moderator) must sign in with an authenticator app code; members choose.
  ADMIN_TOTP: z.enum(['0', '1']).default('0'),
  ADMIN_OTP_SECONDS: z.coerce.number().int().min(30).max(600).default(60),
  ADMIN_SESSION_HOURS: z.coerce.number().positive().max(720).default(12),
  // «تذكرني» on the dashboard sign-in: that session keeps its verification this many days (capped by SESSION_DAYS).
  ADMIN_REMEMBER_DAYS: z.coerce.number().positive().max(180).default(30),
  // Golden offer pages: pulled from each company's WordPress /offer/ page on this schedule. 0 disables polling (tests).
  GOLDEN_REFRESH_MINUTES: z.coerce.number().nonnegative().default(360),
  // News engine: 0 disables polling (tests); items older than NEWS_MAX_AGE_DAYS are dropped.
  // M116d (owner): faster news — every 10 minutes by default.
  NEWS_REFRESH_MINUTES: z.coerce.number().nonnegative().default(10),
  NEWS_MAX_AGE_DAYS: z.coerce.number().positive().default(10),
  // Cap on freshly fetched items per run: bounds page fetches and AI calls.
  NEWS_MAX_NEW_PER_RUN: z.coerce.number().int().positive().default(200),
  // Optional. Without a key the keyword classifier labels the news (classification only, never writing).
  OPENAI_API_KEY: z.string().min(20).optional(),
  OPENAI_MODEL: z.string().min(1).default('gpt-4.1-mini'),
  // Video library: the club channel (handle or channel id). The Data API key (optional) lists the full catalogue;
  // without it the public feed lists the latest uploads. 0 disables polling (tests).
  YOUTUBE_CHANNEL: z.string().min(2).default('@investorscl'),
  YOUTUBE_API_KEY: z.string().min(20).optional(),
  VIDEOS_REFRESH_MINUTES: z.coerce.number().nonnegative().default(60),
  // Paymob KSA, real-world services only (CLAUDE.md rule 3). Secrets live in the environment only (rule 1).
  // Mock mode serves a local checkout page that fires the same HMAC-signed callback; never in production.
  PAYMOB_MODE: z.enum(['live', 'mock']).optional(),
  PAYMOB_BASE_URL: z.string().url().default('https://ksa.paymob.com'),
  PAYMOB_SECRET_KEY: z.string().min(20).optional(),
  PAYMOB_PUBLIC_KEY: z.string().min(10).optional(),
  PAYMOB_HMAC_SECRET: z.string().min(10).optional(),
  // Integration id(s) of the payment methods shown at checkout (comma separated).
  PAYMOB_INTEGRATION_ID: z.string().min(1).optional(),
  // Moyasar (Saudi gateway, 2026-10-20): the live gateway for in-app service payments. Setting the
  // secret key switches the gateway to Moyasar invoices; secrets live in the environment only (rule 1).
  MOYASAR_BASE_URL: z.string().url().default('https://api.moyasar.com'),
  MOYASAR_SECRET_KEY: z.string().min(20).optional(),
  // The publishable key ships in the app later (native SDK milestone); unused by the invoice flow.
  MOYASAR_PUBLISHABLE_KEY: z.string().min(10).optional(),
  // M46 social sign-in: comma-separated token audiences the server accepts (public ids, not secrets).
  // Google: the OAuth WEB client id (native sign-in issues the ID token for it). Apple: the app bundle ids
  // (with the .preview twin) and later the web Services ID. Empty = that provider's button stays hidden.
  GOOGLE_CLIENT_IDS: z.string().min(10).optional(),
  APPLE_APP_IDS: z.string().min(3).optional(),
  // Management notifications, the same idea as the website's notify_email list. Without SMTP_HOST mails are only logged.
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_SECURE: z.enum(['0', '1']).optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  // M112: the hosting's mail server shows a self-signed «cloud-panel» certificate; '1' accepts it on that hop.
  SMTP_TLS_RELAXED: z.enum(['0', '1']).optional(),
  // M174: member messages on WhatsApp (Meta Cloud API, Graph v24). Without WHATSAPP_TOKEN everything falls back to e-mail.
  WHATSAPP_TOKEN: z.string().min(20).optional(),
  WHATSAPP_PHONE_ID: z.string().min(5).default('1260740487121111'),
  WHATSAPP_WABA_ID: z.string().min(5).default('1371070605091256'),
  WHATSAPP_VERIFY_TOKEN: z.string().min(8).optional(),
  // Optional: the Meta app secret; with it the callback POST is only accepted when X-Hub-Signature-256 matches.
  WHATSAPP_APP_SECRET: z.string().min(8).optional(),
  // '0' switches WhatsApp off even with a token.
  WHATSAPP_ENABLED: z.enum(['0', '1']).optional(),
  // M204: the kinds whose member e-mail is switched off (comma list of membership, event_ticket, visit_update,
  // request_update). A kind goes here only after the owner SAW its WhatsApp message arrive; the e-mail then goes out
  // only when WhatsApp did not carry the message. Empty = both channels. The invoice is never listed (owner's exception).
  WHATSAPP_MAIL_OFF: z.string().max(200).optional(),
  // M365-1: the WhatsApp sign-in code that fills itself on Android. `off` (default) = always the copy-code template.
  // `one_tap` / `zero_tap` = a code asked for after the app's handshake goes out with club_login_code_autofill /
  // club_login_code_zero_tap once Meta approved it (whatsapp/autofill.ts). Set it only after the template is Active.
  WA_CODE_AUTOFILL: z.enum(['off', 'one_tap', 'zero_tap']).default('off'),
  MAIL_FROM: z.string().min(3).optional(),
  NOTIFY_EMAIL: z.string().min(3).optional(),
  // Web dashboard origins allowed to call the API from a browser, comma separated (e.g. https://dashboard.example.com).
  ADMIN_ORIGINS: z.string().max(600).optional(),
  // Uploaded media of the dashboard (M15): an S3-compatible bucket (a Railway Bucket, by variable references).
  // Without the bucket values files go to UPLOADS_DIR on the local disk: development and tests only, not durable.
  S3_BUCKET: z.string().min(1).optional(),
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().min(1).default('auto'),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  S3_FORCE_PATH_STYLE: z.enum(['0', '1']).optional(),
  UPLOADS_DIR: z.string().min(1).default('./data/uploads'),
  // 1 = this server deletes day-old files that none of ITS posts use. Only for the one server that owns the bucket.
  UPLOADS_SWEEP: z.enum(['0', '1']).optional(),
  UPLOAD_MAX_IMAGE_MB: z.coerce.number().int().min(1).max(50).default(10),
  UPLOAD_MAX_VIDEO_MB: z.coerce.number().int().min(1).max(2000).default(200),
  UPLOAD_MAX_PDF_MB: z.coerce.number().int().min(1).max(200).default(50),
  // M189 4K video: a Bunny Stream library takes every uploaded video when the three values are set (rule 1: env only).
  // BUNNY_STREAM_CDN_HOST is the library's pull zone (vz-....b-cdn.net); BUNNY_STREAM_TOKEN_KEY signs playback links
  // when the pull zone has token authentication on. Each server (test, production) gets its own library.
  BUNNY_STREAM_LIBRARY_ID: z.string().regex(/^\d+$/).optional(),
  BUNNY_STREAM_API_KEY: z.string().min(10).optional(),
  BUNNY_STREAM_CDN_HOST: z.string().regex(/^[a-z0-9.-]+$/i).optional(),
  BUNNY_STREAM_TOKEN_KEY: z.string().min(8).optional(),
  BUNNY_MAX_VIDEO_MB: z.coerce.number().int().min(1).max(1024000).default(512000),
  // M129 off-site backup: a nightly copy of the kv table and the media bucket to the owner's own
  // hosting over SFTP. The key is the PRIVATE OpenSSH key, base64-encoded into one line (rule 1:
  // environment only, never in git). Host, user and key unset = backups off (local runs, tests).
  BACKUP_SSH_HOST: z.string().min(1).optional(),
  BACKUP_SSH_PORT: z.coerce.number().int().positive().default(65002),
  BACKUP_SSH_USER: z.string().min(1).optional(),
  BACKUP_SSH_KEY_B64: z.string().min(100).optional(),
  BACKUP_DIR: z.string().min(1).default('backups-club'),
  // Hours between runs; 0 disables the timer (a dashboard trigger still works).
  BACKUP_HOURS: z.coerce.number().nonnegative().default(24),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().positive().default(14),
  // Store purchases: the RevenueCat webhook carries this Authorization header value verbatim.
  REVENUECAT_WEBHOOK_AUTH: z.string().min(10).optional(),
  // RevenueCat public SDK keys (they ship in the app) and, optionally, the REST secret key for /api/membership/sync.
  REVENUECAT_PUBLIC_KEY_ANDROID: z.string().min(10).optional(),
  REVENUECAT_PUBLIC_KEY_IOS: z.string().min(10).optional(),
  REVENUECAT_SECRET_KEY: z.string().min(20).optional(),
  REVENUECAT_ENTITLEMENT: z.string().min(1).default('membership'),
  STORE_MEMBERSHIP_PRODUCT: z.string().min(1).default('club_membership_annual'),
  // Store review needs the terms and privacy pages next to the subscription price.
  STORE_TERMS_URL: z.string().url().optional(),
  STORE_PRIVACY_URL: z.string().url().optional(),
  // M267 «أضف إلى المحفظة»: the membership card in Apple Wallet and Google Wallet (rule 1: environment only).
  // Apple: the Pass Type ID certificate, its private key and Apple's WWDR G4 intermediate, each the file itself
  // (PEM or DER) encoded to base64 into one line. Without all three the Apple route answers 404 and the app hides the button.
  WALLET_APPLE_CERT: z.string().min(100).optional(),
  WALLET_APPLE_KEY: z.string().min(100).optional(),
  WALLET_APPLE_WWDR: z.string().min(100).optional(),
  WALLET_APPLE_PASS_TYPE_ID: z.string().min(5).default('pass.com.vcmem.investorsclub.membership'),
  WALLET_APPLE_TEAM_ID: z.string().min(5).default('2A6QQ55CX3'),
  // Google: the Issuer ID from the Pay & Wallet Console, and the service account (its e-mail and PRIVATE KEY, base64
  // of the PEM or of the downloaded JSON key file) that is added to that issuer as a user. Without them: no button.
  WALLET_GOOGLE_ISSUER_ID: z.string().regex(/^\d{6,30}$/).optional(),
  WALLET_GOOGLE_SA_EMAIL: z.string().min(5).optional(),
  WALLET_GOOGLE_SA_KEY: z.string().min(100).optional(),
  // Until Google grants the issuer «publishing access» only the issuer's own users and test accounts can save a pass:
  // every other member would hit Google's error page. The button therefore stays hidden until this is '1' (requested
  // 2026-11-22, Google answers by e-mail in 2–3 days); the route itself keeps working for a direct test.
  WALLET_GOOGLE_PUBLISHED: z.enum(['0', '1']).default('0'),
  // Expo push service: optional access token when "enhanced push security" is on for the Expo project.
  EXPO_PUSH_ACCESS_TOKEN: z.string().min(10).optional(),
  // M158: real store installs for the dashboard downloads card. All optional; unset = the card shows signed-in devices.
  // App Store Connect API key (Users and Access → Integrations → App Store Connect API): issuer id, key id, the .p8 contents, the vendor number from Sales and Trends.
  ASC_ISSUER_ID: z.string().min(10).optional(),
  ASC_KEY_ID: z.string().min(5).optional(),
  ASC_PRIVATE_KEY: z.string().min(50).optional(),
  ASC_VENDOR_NUMBER: z.string().min(5).optional(),
  ASC_APP_ID: z.string().min(5).optional(),
  // Google Play: the service-account key JSON, the Play Console stats bucket (pubsite_prod_rev_…) and the package name.
  PLAY_REPORTING_SERVICE_ACCOUNT: z.string().min(50).optional(),
  PLAY_STATS_BUCKET: z.string().min(5).optional(),
  PLAY_PACKAGE_NAME: z.string().min(5).default('com.vcmem.investorsclub'),
  // M42: automatic notifications (a published post, a new agenda event, a new Saudi decision). '0' switches them off.
  AUTO_PUSH: z.enum(['0', '1']).default('1'),
});

type Env = z.infer<typeof envSchema>;
export type HubMode = 'live' | 'mock';
export type PaymobMode = 'live' | 'mock';
export type GatewayKind = 'moyasar' | 'paymob' | 'mock';
export type Config = Omit<Env, 'HUB_MODE' | 'PAYMOB_MODE'> & { HUB_MODE: HubMode; PAYMOB_MODE: PaymobMode; GATEWAY: GatewayKind; PUBLIC_URL: string };

/** Loads server/.env when present. Real environments (Railway) use variables only. */
export function loadDotEnv(): void {
  try {
    process.loadEnvFile('.env');
  } catch {
    // No .env file: nothing to load.
  }
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  // Empty strings (for example a copied .env.example) count as unset.
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ''),
  );
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid environment: ${issues.join('; ')}`);
  }
  const env = parsed.data;
  // Without a site key the hub cannot be called, so local runs fall back to the mock hub.
  const hubMode: HubMode = env.HUB_MODE ?? (env.HUB_SITE_KEY ? 'live' : 'mock');
  if (hubMode === 'live' && !env.HUB_SITE_KEY) {
    throw new Error('Invalid environment: HUB_MODE=live requires HUB_SITE_KEY');
  }
  if (hubMode === 'mock' && env.APP_ENV === 'production') {
    throw new Error('Invalid environment: the mock hub is not allowed in production');
  }
  const paymobConfigured = Boolean(env.PAYMOB_SECRET_KEY && env.PAYMOB_HMAC_SECRET && env.PAYMOB_PUBLIC_KEY && env.PAYMOB_INTEGRATION_ID);
  const paymobMode: PaymobMode = env.PAYMOB_MODE ?? (paymobConfigured ? 'live' : 'mock');
  if (paymobMode === 'live' && !paymobConfigured) {
    throw new Error('Invalid environment: PAYMOB_MODE=live requires PAYMOB_SECRET_KEY, PAYMOB_PUBLIC_KEY, PAYMOB_HMAC_SECRET and PAYMOB_INTEGRATION_ID');
  }
  // The Moyasar secret key, once set, is THE gateway (2026-10-20, the signed contract landed).
  const gateway: GatewayKind = env.MOYASAR_SECRET_KEY ? 'moyasar' : paymobMode === 'live' ? 'paymob' : 'mock';
  if (gateway === 'mock' && env.APP_ENV === 'production') {
    throw new Error('Invalid environment: mock payments are not allowed in production');
  }
  const publicUrl = env.PUBLIC_URL ?? (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${env.PORT}`);
  return { ...env, HUB_MODE: hubMode, PAYMOB_MODE: paymobMode, GATEWAY: gateway, PUBLIC_URL: publicUrl.replace(/\/+$/, '') };
}
