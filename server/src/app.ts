import { createHash, randomUUID } from 'node:crypto';
import { runtimeStatus } from './runtime.js';

import compress from '@fastify/compress';
import Fastify, { type FastifyInstance } from 'fastify';

import { advisorRoutes } from './advisor/routes.js';
import { FormFiller } from './advisor/fill.js';
import { AdvisorActions } from './advisor/actions.js';
import { IntentDetector } from './advisor/intents.js';
import { SpeechSynthesizer } from './advisor/speech.js';
import { VoiceTranscriber } from './advisor/voice.js';
import { AdvisorService } from './advisor/service.js';
import { agendaRoutes } from './agenda/routes.js';
import { AgendaService } from './agenda/service.js';
import { analyticsRoutes } from './analytics/routes.js';
import { AnalyticsService, type EventKey } from './analytics/service.js';
import { dashboardGuard, guard } from './auth/guard.js';
import { RefusalCounter } from './auth/refusals.js';
import { authRoutes } from './auth/routes.js';
import { MembershipReminder } from './whatsapp/reminder.js';
import { backupRoutes } from './backup/routes.js';
import { BackupService } from './backup/service.js';
import { badgesRoutes } from './badges/routes.js';
import { AdminOtpStore } from './auth/adminOtp.js';
import { TotpStore } from './auth/totp.js';
import { MeLocalizer, ME_TRANSLATE_SYSTEM } from './auth/meEnglish.js';
import { NameTransliterator, NAMES_TRANSLATE_SYSTEM } from './auth/namesEnglish.js';
import { PersonaChangeStore } from './auth/personaChange.js';
import { PersonaRequestsService } from './auth/personaRequests.js';
import { NameJudge } from './auth/name.js';
import { LegacyAccounts } from './auth/legacy.js';
import { PhoneCodeStore } from './auth/phoneCode.js';
import { AuthService } from './auth/service.js';
import { parseAudiences, SocialVerifier } from './auth/social.js';
import { SessionStore } from './auth/sessions.js';
import type { Config } from './config.js';
import { appStringsRoutes } from './appStrings/routes.js';
import { DASHBOARD_TRANSLATE_SYSTEM, dashboardEnglishRoutes } from './dashboardEnglish.js';
import { cardRoutes } from './card/routes.js';
import { walletFlags, walletRoutes } from './wallet/routes.js';
import { CardService } from './card/service.js';
import { contactRoutes } from './contact/routes.js';
import { ContactService } from './contact/service.js';
import { affiliateRoutes } from './affiliate/routes.js';
import { AffiliateService } from './affiliate/service.js';
import { invitesRoutes } from './invites/routes.js';
import { appLinkRoutes } from './legal/applink.js';
import { androidFingerprints, deepLinkRoutes } from './legal/deeplink.js';
import { PasskeyService } from './auth/passkeys.js';
import { appVersionEnabled, appVersionRoutes, BASELINE_FLOOR, installAppVersionGate, STORE_APP_VERSION, STORE_MIN_OS } from './appVersion.js';
import { VersionStats } from './appVersionStats.js';
import { legalRoutes } from './legal/routes.js';
import { InvitesService } from './invites/service.js';
import { EnglishSweep } from './content/englishSweep.js';
import { EnglishCache } from './englishCache.js';
import { localizeError } from './errorEnglish.js';
import { langOf } from './lang.js';
import { PostsEnglish } from './posts/english.js';
import { contentRoutes } from './content/routes.js';
import { discountsRoutes } from './discounts/routes.js';
import { avatarRoutes } from './avatars/routes.js';
import { SocialPictures } from './avatars/suggest.js'; // M366
import { AvatarService } from './avatars/service.js';
import { directoryRoutes } from './directory/routes.js';
import { memberRegistry } from './directory/registry.js';
import { DirectoryService } from './directory/service.js';
import { meetRoutes } from './meet/routes.js';
import { MeetService } from './meet/service.js';
import { DiscountsService } from './discounts/service.js';
import { attentionRoutes } from './attention/routes.js';
import { AttentionService } from './attention/service.js';
import { funnelRoutes } from './funnel/routes.js';
import { countSignupSteps, FunnelService } from './funnel/service.js';
import { GoldenOffersService } from './golden/service.js';
import { interestsRoutes } from './interests/routes.js';
import { ChecklistService } from './journey/checklist.js';
import { JourneyConfigStore } from './journey/config.js';
import { journeyRoutes, noteAdvisorSends } from './journey/routes.js';
import { SatisfactionService } from './journey/satisfaction.js';
import { InterestsService } from './interests/service.js';
import { dashboardRoutes } from './dashboard/routes.js';
import { exportRoutes } from './export/routes.js';
import { ExportService } from './export/service.js';
import { AppStoreClient } from './downloads/appStore.js';
import { PlayStoreClient } from './downloads/playStore.js';
import { downloadsRoutes } from './downloads/routes.js';
import { DownloadsService } from './downloads/service.js';
import { DashboardService } from './dashboard/service.js';
import { FormFiles } from './forms/files.js';
import { formsRoutes } from './forms/routes.js';
import { kindForLabel, MemberFiles } from './files/library.js'; // M365-17
import { memberFilesRoutes } from './files/routes.js'; // M365-17
import { FormsService } from './forms/service.js';
import { hqRoutes } from './hq/routes.js';
import { WAITLIST_SWEEP_MS, type WaitlistSweep } from './waitlist.js';
import { HqService } from './hq/service.js';
import { HQ_REMINDER_TICK_MS, HqReminders, parseLeadHours } from './hq/reminders.js';
import { LiveHubClient } from './hub/client.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubClient } from './hub/types.js';
import { FallbackMailer, HubMailer, LogMailer, parseRecipients, SmtpMailer, type Mailer } from './mail/mailer.js';
import { Notifier } from './mail/notify.js';
import { NotifyRecipients } from './mail/recipients.js';
import { isHonorary } from './membership/honorary.js';
import { membershipRoutes } from './membership/routes.js';
import { renewalRoutes } from './renewal/routes.js';
import { RenewalService } from './renewal/service.js';
import { MembershipService } from './membership/service.js';
import { KeywordClassifier, type Classifier } from './news/classify.js';
import { OpenAIClassifier } from './news/openai.js';
import { workshopAdRoutes } from './agenda/ad.js';
import { MarketAlertsService, marketAlertRoutes } from './markets/alerts.js';
import { GoldAlertService, goldAlertRoutes } from './markets/gold.js';
import { marketsRoutes, MarketsService } from './markets/service.js';
import { newsRoutes } from './news/routes.js';
import { NewsService } from './news/service.js';
import { LiveMoyasar, moyasarKeyMode, type MoyasarConfirmer } from './payments/moyasar.js';
import { LivePaymob, MOCK_HMAC_SECRET, MockPaymob, parseIntegrationIds, paymobKeyMode, paymobKeyShape, type PaymobGateway } from './payments/paymob.js';
import { paymentsRoutes } from './payments/routes.js';
import { PaymentsService } from './payments/service.js';
import { contractsRoutes } from './contracts/routes.js'; // M365-18
import { ContractsService } from './contracts/service.js'; // M365-18
import { partnersRoutes } from './partners/routes.js';
import { PartnersService } from './partners/service.js';
import { payLinksRoutes } from './paylinks/routes.js';
import { PayLinksService } from './paylinks/service.js';
import { ProjectAccessService } from './projectsBank/access.js';
import { BriefService } from './projectsBank/brief.js';
import { LivePbBridge, MockPbBridge, OffPbBridge, type PbBridge } from './projectsBank/bridge.js';
import { DailyProjectService } from './projectsBank/daily.js';
import { ProjectFollowService } from './projectsBank/follow.js';
// M365-11 + M365-16: the shared project link's landing and the member's private project notes.
import { ProjectNotesService } from './projectsBank/notes.js';
import { projectNotesRoutes } from './projectsBank/notesRoutes.js';
import { projectShareRoutes } from './projectsBank/shareLanding.js';
import { UnlockFollowUpService } from './projectsBank/unlockFollowUp.js';
import { unlockFollowUpRoutes } from './projectsBank/unlockFollowUpRoutes.js';
import { WorkshopNudgeService } from './agenda/nudges.js';
import { ProjectsAdminService } from './projectsBank/admin.js';
import { projectsAdminRoutes } from './projectsBank/adminRoutes.js';
import { projectsRoutes } from './projectsBank/routes.js';
import { ProjectsService, rotationTurned } from './projectsBank/service.js';
import { ImageVariants } from './media/images.js';
import { BunnyStream } from './media/bunny.js';
import { mediaRoutes } from './media/routes.js';
import { S3MediaStore } from './media/s3.js';
import { StreamCoverStore } from './media/covers.js';
import { MediaService } from './media/service.js';
import { DiskMediaStore, type MediaStore } from './media/store.js';
import { PollsService } from './polls/service.js';
import { PEOPLE_TRANSLATE_SYSTEM, PersonLocalizer } from './profiles/english.js';
import { PROJECTS_TRANSLATE_SYSTEM, ProjectsEnglish } from './projectsBank/english.js';
import { useProjectsEnglish } from './projectsBank/lang.js';
import { registerProfileGate } from './profiles/gate.js';
import { profilesRoutes } from './profiles/routes.js';
import { ProfilesService } from './profiles/service.js';
import { PostsHubSync } from './posts/hubSync.js';
import { PostOpens } from './posts/opens.js';
import { postsRoutes, postViewerFor } from './posts/routes.js';
import { PostsSchedule } from './posts/schedule.js';
import { PostsService, postMediaUrls } from './posts/service.js';
import { postShareRoutes } from './posts/shareLanding.js';
import { companionRoutes } from './companion/routes.js';
import { CompanionService } from './companion/service.js';
import { pushRoutes } from './push/routes.js';
import { PushService } from './push/service.js';
import { VisitorPush } from './push/visitors.js';
import { MemberNotices } from './requests/notices.js';
import { requestsRoutes } from './requests/routes.js';
import { RequestsService } from './requests/service.js';
import { SearchAssist } from './search/assist.js';
import { searchRoutes } from './search/routes.js';
import { SearchService } from './search/service.js';
import { AccountDeletionStore } from './auth/deletion.js';
import { ratingsRoutes } from './ratings/routes.js';
import { RatingsService } from './ratings/service.js';
import type { KV } from './store.js';
import { StoreVersions } from './storeVersions.js';
import { OffTranslator, OpenAITranslator, type Translator } from './translate.js';
import { FeedService } from './sync/feed.js';
import { syncRoutes } from './sync/routes.js';
import { SyncService, type SyncKey } from './sync/service.js';
import { OpenAIBlurbWriter, TemplateBlurbWriter, type BlurbWriter } from './videos/blurbs.js';
import { videosRoutes } from './videos/routes.js';
import { VIDEOS_ARABIC_SYSTEM, VideosService } from './videos/service.js';
import { webhookRoutes } from './webhooks/routes.js';
import { WhatsappClient } from './whatsapp/client.js';
import { quietHour, remindAudience, tellAudience, tellMember } from './whatsapp/tell.js';
import { UnverifiedReminder } from './whatsapp/unverified.js';
import { whatsappAdminRoutes, whatsappWebhookRoutes } from './whatsapp/routes.js';
import { balanceAlertChannels } from './whatsapp/balanceAlert.js';
import { autofillSignal, registerAutofillSignal } from './whatsapp/autofill.js';
import { WhatsappService } from './whatsapp/service.js';
import { workshopsRoutes } from './workshops/routes.js';
import { WorkshopsService } from './workshops/service.js';

export type AppDeps = {
  config: Config;
  kv: KV;
  hub?: HubClient;
  pb?: PbBridge;
  classifier?: Classifier;
  blurbs?: BlurbWriter;
  fetchImpl?: typeof fetch;
  mailer?: Mailer;
  gateway?: PaymobGateway;
};

/** Length plus a short hash: lets the owner compare the deployed key with the local one without exposing it. */
function keyFingerprint(key: string | undefined): string | null {
  if (!key) return null;
  return `${key.length}:${createHash('sha256').update(key).digest('hex').slice(0, 8)}`;
}

function errorStatus(error: unknown): number {
  const statusCode =
    typeof error === 'object' && error !== null && 'statusCode' in error ? (error as { statusCode?: unknown }).statusCode : undefined;
  return typeof statusCode === 'number' && statusCode >= 400 ? statusCode : 500;
}

/** `https://host/` and `https://host` are the same origin for the allow-list. */
function trimOrigin(value: string): string {
  let origin = value.trim();
  while (origin.endsWith('/')) origin = origin.slice(0, -1);
  return origin;
}

/** Paths whose answers no browser, proxy or CDN may keep: the API and the payment pages. */
function neverStored(path: string): boolean {
  return path.startsWith('/api/') || path.startsWith('/pay/');
}

/** A request URL's path as the router reads it: without the query, percent-escapes decoded. */
function routedPath(url: string): string {
  const path = url.split('?', 1)[0] ?? url;
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

export type BuiltApp = { app: FastifyInstance; projects: ProjectsService; golden: GoldenOffersService; news: NewsService; videos: VideosService; payments: PaymentsService; notifier: Notifier; membership: MembershipService; push: PushService; media: MediaService; sync: SyncService; dashboard: DashboardService; feed: FeedService; analytics: AnalyticsService; funnel: FunnelService; attention: AttentionService; companion: CompanionService; marketAlerts: MarketAlertsService; goldAlerts: GoldAlertService; englishSweep: EnglishSweep; postsEnglish: PostsEnglish; postsSchedule: PostsSchedule; dailyProject: DailyProjectService; projectFollow: ProjectFollowService; /** M344: the after-unlock question (the tests drive its tick with their own `now`). */ unlockFollowUp: UnlockFollowUpService; projectsEnglish: ProjectsEnglish; renewal: RenewalService; /** M294: the waiting-list sweep (the tests drive it with their own `now`). */ waitlist: { sweep: (now?: number) => Promise<{ agenda: WaitlistSweep; hq: WaitlistSweep }> }; /** M301: the question after attending an event (the tests drive it with their own `now`). */ meetup: { sweepFeedback: (now?: number) => Promise<{ asked: number; events: string[] }> }; /** M326: the visitors' devices and their reminders. */ visitors: VisitorPush };

const MEGABYTE = 1024 * 1024;

export async function buildApp({ config, kv, hub, pb, classifier, blurbs, fetchImpl, mailer, gateway }: AppDeps): Promise<BuiltApp> {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    trustProxy: true,
  });

  // M165: JSON answers travel compressed (the registration config alone is 35 KB plain); phones ask for gzip by themselves.
  await app.register(compress, { global: true, threshold: 1024, encodings: ['gzip', 'deflate'] });

  // API responses are never cached by CDNs or proxies (CLAUDE.md rule 8), and neither are the payment pages under
  // /pay/* (an invoice carries a member's name and amounts, the return page a payment id). A handler that sets its
  // own cache-control afterwards wins: only the invoice stamp picture does.
  // The deployed service (production and test, both behind https; same marker as the bucket rules below) also tells
  // browsers to stay on https. A local server and the test runner answer over plain http and never send it.
  const deployed = Boolean(config.RAILWAY_PUBLIC_DOMAIN);
  app.addHook('onRequest', async (request, reply) => {
    if (deployed) reply.header('strict-transport-security', 'max-age=31536000');
    // Judged on the route that matched (the router percent-decodes a path first, so /%70ay/return is /pay/return and
    // the raw text alone could be dodged), and on the decoded path for the answers no route matched (unknown 404s).
    if (neverStored(request.routeOptions.url ?? '') || neverStored(routedPath(request.url))) reply.header('cache-control', 'no-store');
  });

  // M242: the English app reads a refusal in English. One place for every route — the guards, the validation
  // answers, the handlers' own replies and the two handlers at the bottom of this file all pass through here.
  // Fixed sentences written in errorEnglish.ts: no AI call, and an Arabic request is never touched.
  app.addHook('preSerialization', async (request, _reply, payload) => localizeError(payload, langOf(request)));

  // M195: the forced-update floor (dashboard value or MIN_APP_VERSION) — an app binary below it gets 426 on every
  // /api call. Installed here, before any route plugin, so every context inherits the hook.
  // M239: it judges proof only, and each platform's floor follows the version really live in its store (asked hourly;
  // never in mock mode — tests and the local server stay off the network).
  const versionStats = new VersionStats(kv);
  const storeVersions = new StoreVersions({
    kv,
    log: app.log,
    appId: 'com.vcmem.investorsclub',
    graceHours: config.APP_FLOOR_GRACE_HOURS,
    baseline: BASELINE_FLOOR,
    known: STORE_APP_VERSION,
    knownMinOs: STORE_MIN_OS,
    reach: async (platform, version) => (await versionStats.reached(platform, version)).reached,
  });
  const appVersionGate = { kv, enabled: appVersionEnabled(config), stores: storeVersions, stats: versionStats, log: app.log };
  installAppVersionGate(app, appVersionGate);
  if (appVersionGate.enabled && config.HUB_MODE !== 'mock') {
    const watchStores = () => void storeVersions.refresh().catch((error: unknown) => app.log.error({ err: error }, 'store version watch failed'));
    setTimeout(watchStores, 15_000).unref();
    setInterval(watchStores, 3_600_000).unref();
  }

  // The web dashboard lives on its own origin and signs in with Bearer tokens (no cookies): answer only listed origins.
  const adminOrigins = new Set((config.ADMIN_ORIGINS ?? '').split(',').map(trimOrigin).filter(Boolean));
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    if (!origin || !request.url.startsWith('/api/')) return;
    reply.header('vary', 'origin');
    if (!adminOrigins.has(origin)) return;
    reply.header('access-control-allow-origin', origin);
    if (request.method !== 'OPTIONS') return;
    await reply
      .header('access-control-allow-methods', 'GET, POST, PUT, DELETE')
      .header('access-control-allow-headers', 'authorization, content-type')
      .header('access-control-max-age', '600')
      .code(204)
      .send();
  });

  // «عقل واحد»: whatever changes anywhere moves a version the app polls (/api/sync).
  const sync = new SyncService(kv);
  // M33: usage aggregates (screens, visitors, counted acts) — one small document per Riyadh day.
  const analytics = new AnalyticsService({ kv, log: app.log });
  // The acts worth a chart count themselves here: one hook, and the routes stay untouched.
  const counted: Record<string, EventKey> = {
    'POST /api/advisor/message': 'advisorMessages',
    'POST /api/projects/:id/unlock': 'pbUnlocks',
    'GET /api/news/:id': 'newsReads',
  };
  app.addHook('onResponse', async (request, reply) => {
    if (reply.statusCode >= 400) return;
    const event = counted[`${request.method} ${request.routeOptions.url ?? ''}`];
    if (event) analytics.hit(event);
  });
  // M304: the sign-up steps of the dashboard's funnel count themselves the same way (new number, proven code, accepted form).
  countSignupSteps(app, analytics);
  // Fire and forget: a version that kv could not save is logged, never an unhandled rejection.
  const moved = (...keys: SyncKey[]): void => void sync.bump(...keys).catch((error: unknown) => app.log.error({ err: error, keys }, 'sync version not saved'));
  // M116 «تقييمات المشاريع»: stars + comments; one kv read at boot fills the sync summary cache.
  // M242: a saved rating moves the `projects` version, so the stars and the «الأعلى تقييمًا» order reach open apps.
  const ratings = new RatingsService({ kv, onChange: () => moved('projects') });
  await ratings.start();
  const projects = new ProjectsService({
    kv,
    config,
    log: app.log,
    onChange: () => {
      moved('projects');
      void projectsEnglish.run();
    },
    ratingOf: (id) => ratings.summary(id),
  });
  // M180: the English app reads every project in English; AI fills what the founder left without English.
  const projectsEnglish = new ProjectsEnglish({
    kv,
    log: app.log,
    all: () => projects.all(),
    onTranslated: () => moved('projects'),
    translator: config.OPENAI_API_KEY
      ? new OpenAITranslator({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl, system: PROJECTS_TRANSLATE_SYSTEM })
      : new OffTranslator(),
  });
  useProjectsEnglish(projectsEnglish);
  // M242: the bank's daily order («اكتشف», the tail of «الأعلى تقييمًا») turns at midnight Riyadh. The `projects`
  // version moves with it, so every open app — on every bundle already installed — re-reads its lists by itself
  // within about a minute; the same check heals a turn that passed while the server was restarting.
  const turnRotation = (): void =>
    void sync
      .versions()
      .then((versions) => {
        if (rotationTurned(versions.projects)) moved('projects');
      })
      .catch((error: unknown) => app.log.error({ err: error }, 'projects rotation check failed'));
  const rotationTimer = setInterval(turnRotation, 60_000);
  rotationTimer.unref();
  app.addHook('onClose', async () => clearInterval(rotationTimer));
  // Native golden offer pages, pulled from each company's web /offer/ page (PROJECT_BRIEF §5.1).
  // M242: the offer pages are put into English behind each refresh (the cache is built further down, with the translator).
  const golden = new GoldenOffersService({ kv, config, log: app.log, fetchImpl, onChange: () => moved('content'), english: { texts: (list, lang) => goldenEnglish.texts(list, lang) } });
  // The server's own mock hub comes with a demo club, so the dashboard can be checked locally.
  const hubClient: HubClient =
    hub ??
    (config.HUB_MODE === 'live' && config.HUB_SITE_KEY
      ? new LiveHubClient({ url: config.HUB_URL, siteKey: config.HUB_SITE_KEY, log: app.log })
      : new MockHubClient({ seed: true }));
  // Projects Bank bridge (balance, unlock, grant): live with its key, the mock beside the mock hub, else off.
  const pbBridge: PbBridge =
    pb ??
    (config.PB_BRIDGE_KEY
      ? new LivePbBridge({ url: config.PB_BRIDGE_URL, key: config.PB_BRIDGE_KEY, log: app.log, fetchImpl })
      : config.HUB_MODE === 'mock'
        ? new MockPbBridge({ projects, demo: !hub })
        : new OffPbBridge());
  const sessions = new SessionStore(kv, config.SESSION_DAYS);
  // Member push notifications (Expo push service); tokens come from the app after login.
  const push = new PushService({ kv, log: app.log, fetchImpl, accessToken: config.EXPO_PUSH_ACCESS_TOKEN });
  const autoPush = config.AUTO_PUSH === '1';
  // News: OpenAI labels the items when a key is set; otherwise keywords. Neither writes a word of news.
  const newsClassifier: Classifier =
    classifier ??
    (config.OPENAI_API_KEY
      ? new OpenAIClassifier({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log })
      : new KeywordClassifier());
  // M42: a new Saudi decision notifies every device by itself (capped per day) unless AUTO_PUSH=0.
  const news = new NewsService({ kv, config, log: app.log, classifier: newsClassifier, fetchImpl, onChange: () => moved('news') });
  // M43: the owner's own words (posts, agenda events, content edits) get their English once from AI; he edits it from the dashboard.
  const translator: Translator = config.OPENAI_API_KEY
    ? new OpenAITranslator({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl })
    : new OffTranslator();
  // Videos: the channel feed (or the Data API with a key); blurbs are marketing lines written once.
  const blurbWriter: BlurbWriter =
    blurbs ?? (config.OPENAI_API_KEY ? new OpenAIBlurbWriter({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log }) : new TemplateBlurbWriter());
  // M122: the same translator turns each video's Arabic lines English once (owner: zero Arabic in the English app).
  // M239: and the other way — a video the channel wrote in English only gets its Arabic once, for the Arabic app.
  const translatorAr: Translator = config.OPENAI_API_KEY
    ? new OpenAITranslator({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl, system: VIDEOS_ARABIC_SYSTEM })
    : new OffTranslator();
  const videos = new VideosService({ kv, config, log: app.log, blurbs: blurbWriter, translator, translatorAr, fetchImpl });
  // Owner (2026-11-04): short texts with no English copy (request answers, workshop file titles, invite texts) — translated once, cached.
  const englishCache = new EnglishCache(kv, translator);
  // M242: the golden companies' offer pages — their own cache prefix, so a page's texts are translated once.
  const goldenEnglish = new EnglishCache(kv, translator, 'golden');
  // M122: the English sweep — finds Arabic showing in the English content and translates it by itself.
  const englishSweep = new EnglishSweep({ kv, translator, log: app.log, bump: () => sync.bump('content') });
  // «رسائل الإدارة»: admin posts and events from the dashboard, shown first on the app's home (M9).
  const posts = new PostsService(kv);
  // M180: every admin message in English (title, body, links, poll options), whichever way it was written.
  const postsEnglish = new PostsEnglish({ service: posts, translator, log: app.log });
  const polls = new PollsService(kv);
  // M293: a scheduled management message goes out at its time — asked once a minute; once, no backlog, no WhatsApp at night.
  const postsSchedule = new PostsSchedule({ service: posts, hub: hubClient, kv, log: app.log });
  const scheduleTimer = setInterval(() => void postsSchedule.run().catch((error: unknown) => app.log.error({ err: error }, 'scheduled messages run failed')), 60_000);
  scheduleTimer.unref();
  app.addHook('onClose', async () => clearInterval(scheduleTimer));
  // M347: the WhatsApp notice of a message first published at night leaves at 08:00 Riyadh — asked once a minute, once, never at night.
  const heldTimer = setInterval(() => void postsSchedule.releaseHeld().catch((error: unknown) => app.log.error({ err: error }, 'held whatsapp notices run failed')), 60_000);
  heldTimer.unref();
  app.addHook('onClose', async () => clearInterval(heldTimer));
  const postOpens = new PostOpens(kv, async () => (await posts.listAll()).map((post) => post.id));
  const markets = new MarketsService({ log: app.log, fetchImpl });
  const advisor = new AdvisorService({ hub: hubClient, projects, news, kv, log: app.log, posts, videos, markets, ratingOf: (id) => ratings.summary(id) });
  // Management notifications: the hosting mailbox (SMTP) with the hub's HTTPS wp_mail channel as
  // the automatic fallback (M112) — a blocked port or a TLS hiccup never loses a mail.
  const smtpMail: Mailer | null = config.SMTP_HOST
    ? new SmtpMailer({
        host: config.SMTP_HOST,
        port: config.SMTP_PORT,
        secure: config.SMTP_SECURE ? config.SMTP_SECURE === '1' : config.SMTP_PORT === 465,
        user: config.SMTP_USER,
        pass: config.SMTP_PASS,
        from: config.MAIL_FROM ?? config.SMTP_USER ?? 'no-reply@vcmem.com',
        tlsRelaxed: config.SMTP_TLS_RELAXED === '1',
      })
    : null;
  const hubMail: Mailer | null = hubClient.mode === 'live' ? new HubMailer(hubClient) : null;
  const mail: Mailer = mailer ?? (smtpMail && hubMail ? new FallbackMailer(smtpMail, hubMail, app.log) : (smtpMail ?? hubMail ?? new LogMailer(app.log)));
  // Dashboard sign-in code (M18). On the mock hub without SMTP the code is the mock's public test code.
  const otp = new AdminOtpStore(kv, config.ADMIN_OTP_SECONDS, hubClient.mode === 'mock' && !mail.configured ? MOCK_CODE : null);
  const notifier = new Notifier({ mailer: mail, recipients: parseRecipients(config.NOTIFY_EMAIL), log: app.log, appEnv: config.APP_ENV, publicUrl: config.PUBLIC_URL });
  // M174: welcome and receipt on WhatsApp (templates), e-mail as the fallback; no token = off.
  const whatsapp = new WhatsappService({
    kv,
    log: app.log,
    mailer: mail,
    enabled: config.WHATSAPP_ENABLED !== '0' && Boolean(config.WHATSAPP_TOKEN),
    client: config.WHATSAPP_TOKEN
      ? new WhatsappClient({ token: config.WHATSAPP_TOKEN, phoneId: config.WHATSAPP_PHONE_ID, wabaId: config.WHATSAPP_WABA_ID, log: app.log, fetchImpl })
      : null,
    mailOff: new Set((config.WHATSAPP_MAIL_OFF ?? '').split(',').map((kind) => kind.trim()).filter((kind) => kind && kind !== 'invoice')),
    // M204: Meta could not deliver a sign-in/number code; a new one goes to the account's e-mail by itself.
    onCodeFailed: (messageId) => phoneCodes.deliveryFailed(messageId),
    // M343: a member's own message with the word of his live code step proves the number (WhatsApp only, no e-mail).
    onInbound: (from, text) => auth.phoneInbound(from, text),
    // M251: the address for a management-message notice WhatsApp refused on every try (the hub's, rule 2).
    emailOf: async (contactId) => {
      const { contact } = await hubClient.call('member_status', { contact_id: contactId });
      return contact && contact.id === contactId ? String(contact.contact_email ?? '').trim() || contact.email || null : null;
    },
    // M347: Meta refuses the messages for an unpaid balance — the management e-mail at once, the admins' app notification by day.
    balanceAlert: balanceAlertChannels({ kv, hub: hubClient, push, notifier, log: app.log }),
    // M365-1: off by default; `one_tap` / `zero_tap` once the autofill template is approved at Meta.
    codeAutofill: config.WA_CODE_AUTOFILL,
  });
  // M365-1: a request that follows the Android app's WhatsApp handshake says so in `x-wa-autofill`; the code send below reads it.
  registerAutofillSignal(app);
  // M347: an unpaid-balance alert of the night owes the admins its app notification; it leaves once the day starts.
  if (whatsapp.enabled) {
    const balanceTimer = setInterval(() => void whatsapp.balanceTick(), 10 * 60_000);
    balanceTimer.unref();
    app.addHook('onClose', async () => clearInterval(balanceTimer));
  }
  // M251: Meta's frequency cap (131049) drops some management-message notices; they are tried again by themselves.
  if (whatsapp.enabled) {
    const retryTimer = setInterval(() => void whatsapp.retryRefused(), 10 * 60_000);
    retryTimer.unref();
    app.addHook('onClose', async () => clearInterval(retryTimer));
  }
  // «الدعوات» (M32): the hub stores who invited whom at registration; this list carries the manual gift work.
  const invites = new InvitesService({ kv, hub: hubClient, notifier, log: app.log });
  // «برنامج ممثلي نادي المستثمرين» (M184): applications, agreement mail, dashboard approval, referrals and payouts.
  // M194: the daily «لسه ما سجّلت يا صديقي» push rides the automatic-push switch; advisor-muted accounts stay quiet.
  const affiliate = new AffiliateService({
    kv,
    invites,
    notifier,
    log: app.log,
    publicUrl: config.PUBLIC_URL,
    push: autoPush ? push : undefined,
    // M242: the decision push is transactional — it goes out whatever the automatic-push switch says.
    notify: push,
    muted: () => companion.mutedIds(),
    whatsapp,
  });
  // M186: counters that run out file their renewal request on time, even when the affiliate never opens the app.
  const affiliateTimer = setInterval(() => void affiliate.sweep().then(() => affiliate.remind()).catch((error: unknown) => app.log.error({ err: error }, 'affiliate sweep failed')), 10 * 60_000);
  affiliateTimer.unref();
  app.addHook('onClose', async () => clearInterval(affiliateTimer));
  // M140: authenticator-app second factor — optional for members, mandatory for dashboard accounts with ADMIN_TOTP=1.
  const totp = new TotpStore(kv);
  // M156: the AI pass on display names (rules run without it); fails open on any model trouble.
  const nameJudge = config.OPENAI_API_KEY ? new NameJudge({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl }) : null;
  // M203: the WhatsApp code at sign-in and on a new number. M343 (owner, 2026-12-10: «واتس اب فقط»): the store asks for
  // WhatsApp only, the M204 e-mail fallback is closed (the `email` branch stays for the type, nothing calls it); a code
  // that does not arrive is replaced by the member's own WhatsApp message (`onInbound` above).
  const phoneCodes = new PhoneCodeStore(kv, async (via, step, code) => {
    if (via === 'email') return { sent: await auth.mailPhoneCode(step.email, code, step.lang) };
    const out = await whatsapp.sendCode({ phone: step.phone, lang: step.lang, code, autofill: autofillSignal() });
    return { sent: out.channel === 'whatsapp', ...(out.messageId ? { messageId: out.messageId } : {}) };
  });
  // M204: the accounts from before the WhatsApp sign-up (a snapshot taken once from the hub's registry).
  const legacy = new LegacyAccounts(kv);
  await legacy.load();
  // M260: one WhatsApp reminder to a new account that has no membership a day later. Born from sign-ups from now on
  // only; it leaves by day, once, and only while the hub still says «no membership».
  const membershipReminder = new MembershipReminder({
    kv,
    hub: hubClient,
    log: app.log,
    send: (input) => whatsapp.sendMembershipReminder(input),
    enabled: () => config.MEMBERSHIP_REMINDER === 'on' && whatsapp.enabled,
    delayMs: config.MEMBERSHIP_REMINDER_HOURS * 3_600_000,
  });
  if (whatsapp.enabled && config.MEMBERSHIP_REMINDER === 'on') {
    const reminderTimer = setInterval(() => void membershipReminder.run(), 10 * 60_000);
    reminderTimer.unref();
    app.addHook('onClose', async () => clearInterval(reminderTimer));
  }
  const auth: AuthService = new AuthService({
    hub: hubClient,
    sessions,
    config,
    log: app.log,
    otp,
    mailer: mail,
    invites,
    totp,
    nameJudge,
    phoneCodes,
    whatsappEnabled: () => whatsapp.enabled,
    clubWhatsapp: () => whatsapp.ownNumber(),
    answerOnWhatsapp: (to, text) => whatsapp.answer(to, text),
    legacy,
    onRegistered: (contact, lang) => void membershipReminder.note({ phone: contact.phone, name: contact.name, lang }),
    onPhoneProven: (contact, how) => notifier.phoneProven({ name: contact.name ?? '', phone: contact.phone ?? '', email: contact.email ?? '', contactId: contact.id, how }),
  });
  // M365-2: sign-in with a passkey (Face ID / fingerprint). The hub keeps the public keys (plugin 2.36.0); this server
  // only checks the phone's signature and then ends the sign-in like a WhatsApp code does. PASSKEY_LOGIN=on starts it.
  const passkeys = new PasskeyService({ hub: hubClient, config, log: app.log, finish: (uuid, contact) => auth.finishPasskeyLogin(uuid, contact), androidFingerprints: () => androidFingerprints() });
  // M46: Google/Apple ID-token verification (audiences from env; empty = that button stays hidden in the app).
  const social = new SocialVerifier({ googleAudiences: parseAudiences(config.GOOGLE_CLIENT_IDS), appleAudiences: parseAudiences(config.APPLE_APP_IDS), log: app.log, fetchImpl });
  // M138: the member's receipt mail on every action and mail + push on every status change.
  const notices = new MemberNotices({ notifier, push, log: app.log, publicUrl: config.PUBLIC_URL, whatsapp });
  const hq = new HqService({ kv, log: app.log, notifier, push, notices });
  // M365-4: the reminder before a confirmed HQ booking (a day and two hours before by default): one app notification
  // each, and its trace in the inbox. HQ_REMINDERS=on starts it; AUTO_PUSH=0 stops it with every automatic push.
  const hqReminders = new HqReminders({ kv, log: app.log, visits: (now) => hq.confirmedAhead(now), push, enabled: () => config.HQ_REMINDERS === 'on' && autoPush, leadHours: parseLeadHours(config.HQ_REMINDER_HOURS) });
  const hqRemindersTimer = setInterval(() => void hqReminders.run(), HQ_REMINDER_TICK_MS);
  hqRemindersTimer.unref();
  app.addHook('onClose', async () => clearInterval(hqRemindersTimer));
  const card = new CardService({ kv, notifier, notices });
  const contact = new ContactService({ kv, notifier, push });
  // «شخصية ومسيرة» (M11): member profiles, applied from the app and reviewed in the dashboard.
  const profiles = new ProfilesService({ kv, notifier, push, onChange: () => moved('content'), notices });
  // «دليل المحايد» workshops (M10): interest registrations to the management.
  const workshops = new WorkshopsService({ kv, notifier, notices });
  // M16: the websites' registration forms, native; and the dashboard's notification-recipients list.
  const forms = new FormsService({ kv, notifier, notices });
  const notifyRecipients = new NotifyRecipients({ kv, envRecipients: parseRecipients(config.NOTIFY_EMAIL), notifier });
  await notifyRecipients.init();
  // Uploaded images and video of the posts (M15): a bucket when its values are set, else a local folder.
  let mediaStore: MediaStore;
  if (config.S3_BUCKET && config.S3_ENDPOINT && config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY) {
    const bucket = new S3MediaStore({
      bucket: config.S3_BUCKET,
      endpoint: config.S3_ENDPOINT,
      region: config.S3_REGION,
      accessKeyId: config.S3_ACCESS_KEY_ID,
      secretAccessKey: config.S3_SECRET_ACCESS_KEY,
      forcePathStyle: config.S3_FORCE_PATH_STYLE === '1',
      log: app.log,
    });
    // The dashboard's browsers send files straight to the bucket; not awaited, a failure shows in /api/admin/health.
    // Only the deployed service writes the rules: a local server pointed at the same bucket must not replace them.
    void bucket.allowOrigins(config.RAILWAY_PUBLIC_DOMAIN ? [...adminOrigins] : []);
    mediaStore = bucket;
  } else {
    mediaStore = new DiskMediaStore(config.UPLOADS_DIR, config.PUBLIC_URL);
  }
  const mediaOrigins = [config.PUBLIC_URL, ...(config.RAILWAY_PUBLIC_DOMAIN ? [`https://${config.RAILWAY_PUBLIC_DOMAIN}`] : [])].map((url) => new URL(url).origin);
  const media: MediaService = new MediaService({
    store: mediaStore,
    origins: [...new Set(mediaOrigins)],
    maxImageBytes: config.UPLOAD_MAX_IMAGE_MB * MEGABYTE,
    maxVideoBytes: config.UPLOAD_MAX_VIDEO_MB * MEGABYTE,
    maxDocumentBytes: config.UPLOAD_MAX_PDF_MB * MEGABYTE,
    stream:
      config.BUNNY_STREAM_LIBRARY_ID && config.BUNNY_STREAM_API_KEY && config.BUNNY_STREAM_CDN_HOST
        ? new BunnyStream({ libraryId: config.BUNNY_STREAM_LIBRARY_ID, apiKey: config.BUNNY_STREAM_API_KEY, cdnHost: config.BUNNY_STREAM_CDN_HOST, tokenKey: config.BUNNY_STREAM_TOKEN_KEY })
        : null,
    maxStreamBytes: config.BUNNY_MAX_VIDEO_MB * MEGABYTE,
    enabled: mediaStore.durable || config.APP_ENV !== 'production',
    // M118b (the night the sweep ATE the photos): «referenced» used to mean the POSTS' media only,
    // so every people photo, agenda hero, service banner and image slot counted as an orphan and
    // was deleted from the bucket. Now EVERY kv document that mentions a /media/ path keeps its
    // files alive, with the posts kept as before.
    referenced: async () => MediaService.referencedEverywhere(kv, (await posts.listAll()).flatMap(postMediaUrls)),
    sweepEnabled: config.UPLOADS_SWEEP === '1' && Boolean(config.DATABASE_URL),
    log: app.log,
  });
  // M364: the owner's cover pictures for Bunny films (the poster link leads to them; /api/home tags the film links).
  const streamCovers = new StreamCoverStore(kv);
  media.useCovers(async (id) => (await streamCovers.get(id))?.url ?? null);
  // M194: the forms' attachments (the Success Partners pitch deck) share the media store, under forms/.
  const formFiles = new FormFiles({ store: mediaStore, origin: [...new Set(mediaOrigins)][0]!, enabled: mediaStore.durable || config.APP_ENV !== 'production' });
  forms.attachFiles(formFiles);
  // M365-17 «ملفاتي»: the member's own documents, in the same private store under library/<contactId>/.
  const memberFiles = new MemberFiles({ kv, store: mediaStore, origin: [...new Set(mediaOrigins)][0]!, enabled: mediaStore.durable || config.APP_ENV !== 'production', formLink: (key) => formFiles.linkFor(key) });
  const socialPictures = new SocialPictures({ kv, log: app.log }); // M366: a Google sign-in's picture, for «استخدم هذه الصورة»
  // Owner (2026-12-17): whatever a member uploads is kept in «ملفاتي» by itself. Background work that never fails
  // the upload it follows; the same bytes are never kept twice.
  const keepInLibrary = (work: Promise<unknown>): void => {
    void work.catch((error: unknown) => app.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'a member upload was not kept in the library'));
  };
  forms.attachLibrary((contactId, key, label) => keepInLibrary(memberFiles.importFormFile(contactId, key, { kind: kindForLabel(label) })));
  // Payments: Moyasar invoices (live since the 2026-10-20 contract) or Paymob intentions for
  // real-world services; the mock gateway stands in until any live keys exist.
  const paymentGateway: PaymobGateway & Partial<MoyasarConfirmer> =
    gateway ??
    (config.GATEWAY === 'moyasar' && config.MOYASAR_SECRET_KEY
      ? new LiveMoyasar({
          baseUrl: config.MOYASAR_BASE_URL,
          secretKey: config.MOYASAR_SECRET_KEY,
          log: app.log,
          exposeGatewayErrors: config.APP_ENV !== 'production',
          fetchImpl,
        })
      : config.GATEWAY === 'paymob' && config.PAYMOB_SECRET_KEY && config.PAYMOB_PUBLIC_KEY
        ? new LivePaymob({
            baseUrl: config.PAYMOB_BASE_URL,
            secretKey: config.PAYMOB_SECRET_KEY,
            publicKey: config.PAYMOB_PUBLIC_KEY,
            integrationIds: parseIntegrationIds(config.PAYMOB_INTEGRATION_ID),
            log: app.log,
            exposeGatewayErrors: config.APP_ENV !== 'production',
            fetchImpl,
          })
        : new MockPaymob(config.PUBLIC_URL));
  // M107 «أكواد الخصم»: dashboard-made codes; a 100% code is how anyone attends بدون دفع.
  const discounts = new DiscountsService({ kv });
  const payments = new PaymentsService({
    kv,
    log: app.log,
    gateway: paymentGateway,
    notifier,
    push,
    whatsapp,
    english: englishCache,
    // With Moyasar live the Paymob webhook route stays mounted but unforgeable (random secret).
    hmacSecret:
      paymentGateway.mode === 'live'
        ? paymentGateway.provider === 'paymob' && config.PAYMOB_HMAC_SECRET
          ? config.PAYMOB_HMAC_SECRET
          : randomUUID()
        : MOCK_HMAC_SECRET,
    publicUrl: config.PUBLIC_URL,
    discounts,
  });
  const membership = new MembershipService({
    kv,
    whatsapp,
    log: app.log,
    invites,
    hub: hubClient,
    auth,
    notifier,
    push,
    appEnv: config.APP_ENV,
    fetchImpl,
    store: {
      productId: config.STORE_MEMBERSHIP_PRODUCT,
      entitlement: config.REVENUECAT_ENTITLEMENT,
      androidKey: config.REVENUECAT_PUBLIC_KEY_ANDROID,
      iosKey: config.REVENUECAT_PUBLIC_KEY_IOS,
      secretKey: config.REVENUECAT_SECRET_KEY,
      // M8: the server serves its own legal pages; the variables stay as overrides.
      termsUrl: config.STORE_TERMS_URL || `${config.PUBLIC_URL}/legal/terms`,
      privacyUrl: config.STORE_PRIVACY_URL || `${config.PUBLIC_URL}/legal/privacy`,
    },
  });
  // M107: the unified interests — one list for the news ranking, the Projects Bank filter, the agenda and the push.
  const interests = new InterestsService({ kv, news });
  // «أجندة النادي» (M41): the year's events; a paid registration is confirmed only by the payments webhook.
  const agenda = new AgendaService({ kv, notifier, push, payments, discounts, interests, onChange: () => moved('content'), notices, whatsapp, tellManagement: (me, text) => contact.send(me, text) });
  // M191: workshop recordings play for members only, never through the public `/media/stream/` link.
  media.keepPrivate(
    async (id) => (await agenda.privateMedia()).videoIds.has(id),
    // M192: the workshop slides too.
    async (key) => (await agenda.privateMedia()).fileUrls.some((url) => MediaService.keyInPath(url) === key),
  );
  // M365-18 «نماذج العقود»: the library's files leave only through its signed-in download, like the slides above.
  const contracts = new ContractsService(kv);
  media.alsoPrivate((key) => contracts.holdsFile(key));
  // M107: the day-before reminder to confirmed attendees (same switch as every automatic push).
  if (autoPush) agenda.startReminders();
  // M294: the waiting lines of full events and full HQ times — asked once a minute: holds that ran out leave, a freed
  // seat is offered to the first in line (one app notification, 08:00–22:00 Riyadh only). Two cheap reads while no one waits.
  const waitlist = { sweep: async (now = Date.now()) => ({ agenda: await agenda.sweepWaitlist(now), hq: await hq.sweepWaitlist(now) }) };
  const waitlistTimer = setInterval(() => void waitlist.sweep().catch((error: unknown) => app.log.error({ err: error }, 'waiting list sweep failed')), WAITLIST_SWEEP_MS);
  waitlistTimer.unref();
  app.addHook('onClose', async () => clearInterval(waitlistTimer));
  // M301: the question after attending rides the agenda's own 30-minute reminder timer; this handle is for the tests.
  const meetup = { sweepFeedback: (now = Date.now()) => agenda.sweepFeedback(now) };
  // M173: the 12-hour workshop nudges (09:00 + 21:00 Riyadh) to every device without a confirmed seat; same switch.
  const nudges = new WorkshopNudgeService({ kv, log: app.log, agenda, push });
  if (autoPush) {
    const nudgeTimer = setInterval(() => void nudges.run(), 5 * 60_000);
    nudgeTimer.unref();
    app.addHook('onClose', async () => clearInterval(nudgeTimer));
  }
  // M68 «شركاؤنا»: the partners program and the members' personal promo codes.
  const partners = new PartnersService({ kv, onChange: () => moved('content') });
  // M87: the advisor's daily persona push — templates over live data, zero AI cost at send time.
  const companion = new CompanionService({ kv, log: app.log, config, push, projects, agenda, discounts });
  // M297: the «advisor» switch of «إعدادات الإشعارات» IS the M87b mute — one stored choice, two doors to it.
  push.prefs.setAdvisorMute({ ids: () => companion.mutedIds(), set: (contactId, muted) => companion.setMuted(contactId, muted) });
  // M179: the advisor's market-move alerts — owner thresholds, once per quote a day, skips members who muted him.
  const marketAlerts = new MarketAlertsService({ kv, log: app.log, markets, push, muted: () => companion.mutedIds(), enabled: config.MARKET_ALERTS === '1', only: ['gold'] });
  // M306 «تنبيه سعر الذهب»: a member's own gold rule (off until he turns it on himself), read every minute against the feed the
  // server already has — one alert a day at most, 08:00–22:00 Riyadh, the first reading only records.
  const goldAlerts = new GoldAlertService({ kv, log: app.log, markets, push, clubAlertSent: (now) => marketAlerts.sentToday('gold', now), enabled: config.GOLD_ALERTS === '1' });
  marketAlerts.setGoldTold((day) => goldAlerts.toldOn(day));
  const goldAlertsTimer = setInterval(() => void goldAlerts.tick().catch((error: unknown) => app.log.warn({ err: error }, 'gold alerts tick failed')), 60_000);
  goldAlertsTimer.unref();
  app.addHook('onClose', async () => clearInterval(goldAlertsTimer));
  payments.onSettled((payment) => agenda.paymentSettled(payment));
  // «روابط الدفع» (M44): dashboard-made Paymob links — the paid mail names the sale, a membership sale activates itself.
  const paylinks = new PayLinksService({ kv, hub: hubClient, payments, notifier, push, auth, invites, log: app.log, publicUrl: config.PUBLIC_URL, whatsapp });
  payments.onSettled((payment) => paylinks.settled(payment));
  const appScheme = config.APP_ENV === 'production' ? 'investorsclub' : 'investorsclub-preview';
  // Bridge v2 (docs/BRIDGE_V2.md 4): the dashboard over the hub's admin ops, the members' Projects Bank «رصيد»,
  // the project brief, the websites' feed and the hub hand-over of published posts.
  // M117: the three-step, 30-day account deletion; the due-day sweep (below) mails the management to execute.
  const deletion = new AccountDeletionStore(kv, hubClient.mode === 'mock' && !mail.configured ? MOCK_CODE : null);
  const dashboard = new DashboardService({ hub: hubClient, pb: pbBridge, kv, auth, payments, membership, push, log: app.log, whatsapp, notifier, deletion, postOpens, projects });
  // M353: the running bans are in memory before the first request (a kv that does not answer leaves them to the
  // store's own one-minute refresh; the server still starts).
  await dashboard.bans.load().catch((error: unknown) => app.log.warn({ err: error }, 'bans: not loaded at start'));
  const access = new ProjectAccessService({ pb: pbBridge, projects, auth, log: app.log, onUnlock: () => dashboard.bust('pb') });
  const brief = new BriefService({ kv, log: app.log, apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, fetchImpl });
  // M170 «مشروع اليوم»: one AI-chosen project a day to every device, at/after 12:00 Riyadh; the tick retries until it goes out.
  const dailyProject = new DailyProjectService({ kv, log: app.log, projects, push, apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, fetchImpl });
  const dailyProjectTimer = setInterval(() => void dailyProject.run(), 10 * 60_000);
  dailyProjectTimer.unref();
  app.addHook('onClose', async () => clearInterval(dailyProjectTimer));
  // M298 «متابعة مشروع»: the feed is read against its last reading every few minutes; followers hear a real change once
  // (one alert per project per member per day, none at night), and the 12:00 push (every 3 days, M333) gives a member the new project of his interests.
  const projectFollow = new ProjectFollowService({ kv, log: app.log, projects, push });
  // M365-16 «ملاحظاتي»: one private note per member per project (projectsBank/notes.ts).
  const projectNotes = new ProjectNotesService(kv);
  dailyProject.setPersonal(projectFollow);
  const projectFollowTimer = setInterval(() => void projectFollow.run(), 5 * 60_000);
  projectFollowTimer.unref();
  app.addHook('onClose', async () => clearInterval(projectFollowTimer));
  // M344 «هل تواصلت مع صاحب المشروع؟»: a week after a NEW unlock made from the app the member is asked once (a card + one
  // notification, one per member per day, none at night); only unlocks from this deploy on are noted.
  const unlockFollowUp = new UnlockFollowUpService({ kv, log: app.log, projects, push });
  access.onUnlocked(({ contactId, projectId }) => void unlockFollowUp.noteUnlock(contactId, projectId));
  const unlockFollowUpTimer = setInterval(() => void unlockFollowUp.run(), 10 * 60_000);
  unlockFollowUpTimer.unref();
  app.addHook('onClose', async () => clearInterval(unlockFollowUpTimer));
  const feed = new FeedService({ hub: hubClient, log: app.log });
  const postsHub = new PostsHubSync({
    hub: hubClient,
    posts,
    kv,
    log: app.log,
    onChange: () => {
      feed.bust();
      moved('feed');
    },
  });

  // M129 off-site backup: db snapshot + media mirror to the owner's hosting over SFTP.
  // M130: + the hub member registry per run (admin_accounts through the remembered admin uuid).
  const backup = new BackupService({
    kv,
    media: mediaStore,
    hub: hubClient,
    log: app.log,
    envName: config.APP_ENV,
    target:
      config.BACKUP_SSH_HOST && config.BACKUP_SSH_USER && config.BACKUP_SSH_KEY_B64
        ? {
            host: config.BACKUP_SSH_HOST,
            port: config.BACKUP_SSH_PORT,
            username: config.BACKUP_SSH_USER,
            privateKey: Buffer.from(config.BACKUP_SSH_KEY_B64, 'base64').toString('utf8'),
          }
        : null,
    dir: config.BACKUP_DIR,
    intervalHours: config.BACKUP_HOURS,
    retentionDays: config.BACKUP_RETENTION_DAYS,
    fetchImpl,
  });
  backup.start();
  app.addHook('onClose', async () => backup.stop());

  // Public liveness answer (Railway's healthcheck, uptime probes): nothing about how the server is set up.
  app.get('/health', async () => ({ ok: true, env: config.APP_ENV, time: new Date().toISOString() }));

  // The operational detail (hub, mail, payments, push, uploads, backup, bridges) is for the dashboard's admins only.
  const requireDashboard = dashboardGuard(auth);
  const healthDetail = () => ({
    ok: true,
    env: config.APP_ENV,
    // Since when this process runs, the background failures it survived and its longest stalls (runtime.ts).
    runtime: runtimeStatus(),
    storage: config.DATABASE_URL ? 'postgres' : 'memory',
    time: new Date().toISOString(),
    // M325: both gold senders, as this process runs them (false = no gold push leaves this server).
    goldPushes: { club: config.MARKET_ALERTS === '1', members: config.GOLD_ALERTS === '1' },
    projectsBank: {
      ...projects.status(),
      ...(config.APP_ENV === 'test' ? { keyFingerprint: keyFingerprint(config.PB_FEED_KEY) } : {}),
    },
    hub: {
      mode: hubClient.mode,
      host: new URL(config.HUB_URL).host,
      registrationOpen: auth.registrationOpen,
      adminOnly: auth.adminOnly,
      adminOtp: auth.adminOtpStatus,
      adminTotp: auth.adminTotpEnabled ? 'on' : 'off',
      social: social.status,
      ...(config.APP_ENV === 'test' ? { keyFingerprint: keyFingerprint(config.HUB_SITE_KEY) } : {}),
    },
    news: news.status(),
    golden: golden.status(),
    videos: videos.status(),
    mail: notifier.status(),
    payments: {
      ...payments.status(),
      gateway: config.GATEWAY,
      ...(config.APP_ENV === 'test'
        ? config.GATEWAY === 'moyasar'
          ? { keys: moyasarKeyMode(config.MOYASAR_SECRET_KEY), secretLength: config.MOYASAR_SECRET_KEY?.length ?? 0, baseUrl: config.MOYASAR_BASE_URL }
          : { keys: paymobKeyMode(config.PAYMOB_SECRET_KEY), secret: paymobKeyShape(config.PAYMOB_SECRET_KEY), public: paymobKeyShape(config.PAYMOB_PUBLIC_KEY), hmacLength: config.PAYMOB_HMAC_SECRET?.length ?? 0, baseUrl: config.PAYMOB_BASE_URL, integrations: parseIntegrationIds(config.PAYMOB_INTEGRATION_ID) }
        : {}),
    },
    membership: membership.status(),
    push: push.status(),
    uploads: media.status(),
    backup: backup.getStatus(),
    // Versions of the hub and Projects Bank bridges as last checked (the check runs in the background).
    bridge: { ...dashboard.bridgeKnown(), pbMode: pbBridge.mode, brief: brief.mode, hubWebhook: Boolean(config.HUB_WEBHOOK_SECRET) },
  });
  app.get(
    '/api/admin/health',
    guard(async (request, reply) => {
      const admin = await requireDashboard(request, reply);
      if (!admin) return;
      return healthDetail();
    }),
  );

  // M109i: the complete-profile gate over every booking/registration starter (admins exempt).
  registerProfileGate(app, auth);

  // M109d: the dashboard-reviewed persona requests once the yearly change is used up.
  const personaRequests = new PersonaRequestsService(kv);
  // M138 «متابعة طلباتي»: one timeline over every store, and the ledger of service requests + golden interests.
  const requests = new RequestsService({ kv, log: app.log, notices, sources: { card, hq, forms, workshops, agenda, persona: personaRequests, profiles, payments, deletion } });
  // M183: the advisor's live member awareness — his timeline, his bank balance and the unlocked deck.
  advisor.wire({ auth, requests, access, affiliate, fetchImpl });
  await app.register(requestsRoutes, { service: requests, auth, english: englishCache });
  await app.register(projectsRoutes, { service: projects, auth, access, brief, interests, ratings, publicUrl: config.PUBLIC_URL, fetchImpl, daily: dailyProject, follow: projectFollow });
  // M365-16: the member's own notes (no-store, session-only); M365-11: /go/project/<id> for the shared link.
  await app.register(projectNotesRoutes, { notes: projectNotes, auth, projectExists: (id) => projects.get(id) !== null });
  await app.register(projectShareRoutes, { getProject: (id) => projects.get(id) });
  // M340: the dashboard's «بنك المشاريع» — every project of the site, edited and deleted ON the site through the bridge.
  await app.register(projectsAdminRoutes, { service: new ProjectsAdminService({ pb: pbBridge, projects, brief, publicUrl: config.PUBLIC_URL }), auth });
  // M344: the member's open follow-up questions and his tap; the dashboard's totals.
  await app.register(unlockFollowUpRoutes, { service: unlockFollowUp, auth });
  // English-only sweep (2026-12-08): reviewers' names in Latin letters and their comments in English for the English app.
  await app.register(ratingsRoutes, { service: ratings, auth, projects, english: { names: (list, lang) => names.names(list, lang), texts: (list, lang) => englishCache.textsSoon(list, lang) } });
  await app.register(interestsRoutes, { service: interests, auth });
  await app.register(discountsRoutes, { service: discounts, auth });
  await app.register(contentRoutes, { kv, auth, notifier, sync, offers: golden, englishSweep, requests, covers: streamCovers });
  await app.register(appStringsRoutes, { kv, auth, sync });
  // M282: the dashboard's English mode leaves no Arabic word (names in Latin letters, texts translated, cached).
  await app.register(dashboardEnglishRoutes, {
    kv,
    auth,
    translator: config.OPENAI_API_KEY
      ? new OpenAITranslator({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl, system: DASHBOARD_TRANSLATE_SYSTEM })
      : new OffTranslator(),
  });
  await app.register(appVersionRoutes, { ...appVersionGate, auth });
  // M101: the e-mailed-code persona change (mock hub without SMTP uses the public test code).
  const personaChange = new PersonaChangeStore(kv, hubClient.mode === 'mock' && !mail.configured ? MOCK_CODE : null);
  const deletionSweep = async (): Promise<void> => {
    for (const row of await deletion.due()) {
      notifier.accountDeletionDue(row);
      await deletion.markReminded(row.contactId);
    }
  };
  const deletionTimer = setInterval(() => void deletionSweep().catch((error: unknown) => app.log.error({ err: error }, 'deletion sweep failed')), 6 * 3_600_000);
  deletionTimer.unref();
  app.addHook('onClose', async () => clearInterval(deletionTimer));
  // One pass shortly after boot, so a due request never waits for the first interval.
  setTimeout(() => void deletionSweep().catch(() => undefined), 90_000).unref();
  // M109e: the English app's view of the member's own data — its own transliteration prompt, cached per profile.
  const meLocalizer = new MeLocalizer(
    kv,
    config.OPENAI_API_KEY ? new OpenAITranslator({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl, system: ME_TRANSLATE_SYSTEM }) : new OffTranslator(),
  );
  await app.register(authRoutes, { service: auth, hubMode: config.HUB_MODE, social, notifier, personaChange, mailer: mail, meLocalizer, personaRequests, push, deletion, notices, whatsapp, refusals: new RefusalCounter(kv), wallet: walletFlags(config), passkeys, onSocialPicture: (contactId, picture) => void socialPictures.remember(contactId, picture) });
  // M104: voice input for the advisor — available whenever the OpenAI key is set.
  const voice = config.OPENAI_API_KEY ? new VoiceTranscriber({ apiKey: config.OPENAI_API_KEY, log: app.log, fetchImpl }) : undefined;
  // M142: voice-filled forms — the same key; the member still submits himself.
  const filler = config.OPENAI_API_KEY ? new FormFiller({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl }) : undefined;
  // M303: the advisor's one-tap buttons (an event seat, the waiting line, a cancel, the membership status) go through the agenda service itself.
  const advisorActions = new AdvisorActions({ agenda });
  // M145: chat lines that are app actions (HQ booking, open a screen, prefilled service request).
  const intents = config.OPENAI_API_KEY ? new IntentDetector({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl, hq, kv, actions: advisorActions }) : undefined;
  // M148: voice replies — the same key; the app plays the clip.
  const speech = config.OPENAI_API_KEY ? new SpeechSynthesizer({ apiKey: config.OPENAI_API_KEY, log: app.log, fetchImpl }) : undefined;
  await app.register(advisorRoutes, { service: advisor, auth, voice, filler, intents, speech, english: englishCache, actions: advisorActions });
  // M341 «تجربة العضو»: the paid member's steps card on the home and the one-tap satisfaction question (new routes only).
  const journeyConfig = new JourneyConfigStore(kv);
  const checklist = new ChecklistService({ kv, config: journeyConfig, interests, agenda, workshops, advisorHistory: async (session) => (await advisor.history(session)).messages.some((message) => message.role === 'user') });
  const satisfaction = new SatisfactionService({ kv, config: journeyConfig, agenda, requests });
  noteAdvisorSends(app, auth, checklist);
  await app.register(journeyRoutes, { auth, config: journeyConfig, checklist, satisfaction });
  await app.register(newsRoutes, { service: news, auth, kv, interests });
  // M176: the home's live price strip (gold, silver, oil, Bitcoin) — real quotes, shared 10-minute cache.
  await app.register(marketsRoutes, { service: markets });
  await app.register(marketAlertRoutes, { service: marketAlerts, markets, push, auth });
  // M306: the member's own gold rule; `silenced` tells the app he turned «رسائل المستشار» off (the kind these alerts travel under).
  await app.register(goldAlertRoutes, { service: goldAlerts, auth, silenced: async (contactId) => (await push.prefs.view(contactId)).kinds.some((kind) => kind.key === 'advisor' && !kind.on) });
  // M177: the daily AI-written ad for the next open workshop — the app's once-a-day opening popup.
  await app.register(workshopAdRoutes); // the popup is cancelled: the route answers «no ad» for released binaries
  await app.register(videosRoutes, { service: videos });
  await app.register(hqRoutes, { service: hq, auth, english: englishCache });
  await app.register(cardRoutes, { service: card, auth });
  // M267: the membership card in Apple Wallet / Google Wallet (each route answers 404 until its credentials are in the environment).
  await app.register(walletRoutes, { auth, kv, config });
  await app.register(contactRoutes, { service: contact, auth, english: englishCache });
  // M118c: the English app's spotlight people — translated once per profile change, cached in kv.
  const personLocalizer = new PersonLocalizer(
    kv,
    config.OPENAI_API_KEY ? new OpenAITranslator({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl, system: PEOPLE_TRANSLATE_SYSTEM }) : new OffTranslator(),
  );
  await app.register(profilesRoutes, { service: profiles, auth, english: personLocalizer, notes: englishCache });
  await app.register(workshopsRoutes, { service: workshops, auth });
  await app.register(formsRoutes, { service: forms, auth, notify: notifyRecipients, kv, files: formFiles });
  await app.register(memberFilesRoutes, { files: memberFiles, auth, kv }); // M365-17
  dashboard.addForgetter(memberFiles); // M365-17: a deleted account's documents go with it
  dashboard.addForgetter(socialPictures); // M366: and the remembered Google picture link
  await app.register(agendaRoutes, { service: agenda, auth, autoPush, translator, nudges, media, english: englishCache });
  await app.register(badgesRoutes, { auth, agenda, profiles, payments });
  await app.register(companionRoutes, { service: companion, auth });
  await app.register(payLinksRoutes, { service: paylinks, auth });
  await app.register(partnersRoutes, { service: partners, auth, sync });
  await app.register(contractsRoutes, { service: contracts, auth, media, sync }); // M365-18
  await app.register(invitesRoutes, {
    service: invites,
    auth,
    english: englishCache,
    // M202 (owner, 2026-11-06): a representative who opens «دعوة عضو» shares his short code, never the long number.
    shortCodeOf: async (id) => {
      const record = await affiliate.find(id);
      return record?.status === 'approved' ? AffiliateService.codeOf(record) : null;
    },
  });
  // Owner (2026-11-04): referred people's names in Latin letters for the English app (cached per name).
  const names = new NameTransliterator(
    kv,
    config.OPENAI_API_KEY ? new OpenAITranslator({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, log: app.log, fetchImpl, system: NAMES_TRANSLATE_SYSTEM }) : new OffTranslator(),
  );
  await app.register(affiliateRoutes, { service: affiliate, auth, names, covers: streamCovers });
  await app.register(legalRoutes, { notifier });
  await app.register(appLinkRoutes);
  await app.register(deepLinkRoutes);
  await app.register(paymentsRoutes, { service: payments, auth, kv, appScheme, smtpHost: config.SMTP_HOST ?? null, smtpPort: config.SMTP_PORT, english: englishCache });
  await app.register(membershipRoutes, { service: membership, auth, webhookAuth: config.REVENUECAT_WEBHOOK_AUTH });
  // M299 «قبل التجديد»: the renewal reminder, the unused HQ hours a month before the end, and the member's recap.
  // One sweep a day (10:00 Riyadh, never at night), one notice per member; the dates are the hub's (rule 2).
  const renewal = new RenewalService({
    kv,
    log: app.log,
    hub: hubClient,
    push,
    hq,
    requests,
    purchases: () => membership.list(),
    unlocked: async (session) => (await access.wallet(session)).unlockedCount,
    // M305 «عامك مع النادي»: the days this member's directory introductions were accepted (a count only, never the other member).
    introductions: async (me) => {
      const mine = await directory.requestsOf(me, 'ar');
      return [...mine.incoming, ...mine.outgoing].filter((entry) => entry.state === 'accepted' && entry.decidedAt).map((entry) => entry.decidedAt as string);
    },
    enabled: () => config.RENEWAL_REMINDERS === 'on',
    // M365-4: the HQ booking reminders' inbox trace rides the renewal notices the app already shows in «رسائل الإدارة».
    hqNotices: (contactId, lang, now) => hqReminders.notices(contactId, lang, now),
  });
  const renewalTimer = setInterval(() => void renewal.run(), 10 * 60_000);
  renewalTimer.unref();
  app.addHook('onClose', async () => clearInterval(renewalTimer));
  await app.register(renewalRoutes, { service: renewal, auth });
  // M326: the devices of visitors who never made an account — their own registry, a dashboard message, and three
  // automatic reminders (a day, three days, seven days), by day only. AUTO_PUSH=0 stops the automatic ones.
  const visitors = new VisitorPush({ kv, log: app.log, push, enabled: () => autoPush });
  const visitorsTimer = setInterval(() => void visitors.run(), 10 * 60_000);
  visitorsTimer.unref();
  app.addHook('onClose', async () => clearInterval(visitorsTimer));
  await app.register(pushRoutes, { service: push, auth, visitors });
  // M169: pictures leave resized and cacheable; without sharp the originals answer as before.
  const imageVariants = await ImageVariants.create(mediaStore, app.log);
  // A deploy empties the pictures' memory; fill it again from the bucket right after start, in the background
  // (the bucket only: the disk store of development and tests has nothing worth the wait).
  if (imageVariants && mediaStore.mode === 's3') {
    const warmPictures = setTimeout(() => void imageVariants.warm().catch((error: unknown) => app.log.warn({ err: error }, 'image variants: warm-up failed')), 3_000);
    warmPictures.unref();
    app.addHook('onClose', async () => clearTimeout(warmPictures));
  }
  await app.register(mediaRoutes, { service: media, auth, variants: imageVariants, covers: streamCovers });
  await app.register(backupRoutes, { service: backup, auth });
  // M232: tokens stored before the honorary flag existed learn it from the hub, once, on the next broadcast.
  push.setHonoraryLookup(async (contactId) => {
    const found = await hubClient.call('member_status', { contact_id: contactId });
    return found.contact?.id === contactId && isHonorary(found.contact);
  });
  // M296: the accounts whose number is unproven on WhatsApp (the M288 cover's people) and their one-press reminder.
  const unverified = new UnverifiedReminder({ kv, hub: hubClient, push, whatsapp, exempt: (account) => auth.phoneCodeExempt(account), vouched: async (contactId) => (await auth.phoneWaiverOf(contactId)) !== null, log: app.log });
  // M312: a management message's WhatsApp button opens the screen the dashboard chose for it (else the message).
  whatsapp.postLink = async (postId) => (await posts.get(postId))?.linkTo ?? null;
  // M366: /go/posts/<id> — the shared message link's page and og tags (everyone / category messages only).
  await app.register(postShareRoutes, { getPost: (id) => posts.get(id), publicUrl: config.PUBLIC_URL });
  await app.register(postsRoutes, { unverified, schedule: postsSchedule, opens: postOpens, service: posts, auth, hub: hubClient, polls, push, media, hubSync: postsHub, sync, autoPush, english: postsEnglish, tellMember: (contactId, ref, template) => void tellMember({ hub: hubClient, push, whatsapp }, contactId, 'admin_message', [], ref, template), tellAudience: (uuid, partners, persona, ref, paid, template) => void tellAudience({ hub: hubClient, push, whatsapp, log: app.log }, { uuid, partners, persona, paid: paid ?? null, ref, template }), delivery: (postId) => whatsapp.deliveryOf('admin_message', `post:${postId}`), whatsappInfo: whatsapp, remind: (input) => {
    // M269: the reminder's WhatsApp half — never at night, never twice a day to one number (remindAudience).
    if (!whatsapp.enabled) return 'off';
    if (quietHour(Date.now())) return 'night';
    void remindAudience({ hub: hubClient, push, whatsapp, log: app.log }, input);
    return 'started';
  } });
  await app.register(dashboardRoutes, { service: dashboard, auth, interests, legacy });
  // M295: the members directory, the introduction request and the QR card. A deleted account leaves it too.
  // M314: every active member is listed by default — the hub's registry, read through the remembered dashboard admin.
  // M315: every account wears a picture — its own photo, a face it picked, or a face of its country.
  const avatars = new AvatarService({ kv, store: mediaStore, publicUrl: config.PUBLIC_URL });
  await app.register(avatarRoutes, {
    service: avatars,
    auth,
    onPhoto: (contactId, body, contentType) =>
      keepInLibrary(memberFiles.importBytes(contactId, { body, contentType, filename: `photo-${new Date().toISOString().slice(0, 10)}.${contentType === 'image/png' ? 'png' : 'jpg'}`, kind: 'photo' })),
    suggest: { files: memberFiles, social: socialPictures }, // M366
  });
  // M350: the dashboard's members list and sheet show who uploaded a photo of his own.
  dashboard.setPictures(avatars);
  const directory = new DirectoryService({ kv, publicUrl: config.PUBLIC_URL, push, notifier, log: app.log, registry: memberRegistry({ hub: hubClient, kv, log: app.log }), pictures: avatars });
  // The dashboard's account deletion: the directory card goes, and so do the project follows (M298).
  dashboard.setDirectory({ forgetContact: async (contactId) => { await directory.forgetContact(contactId); await avatars.removePhoto(contactId, true); await projectFollow.forgetContact(contactId); await goldAlerts.forgetContact(contactId); await unlockFollowUp.forgetContact(contactId); /* M365-16 */ await projectNotes.forgetContact(contactId); } });
  await app.register(directoryRoutes, { service: directory, auth, appScheme });
  // M365-19 «أوقات تواجدي» + M365-8 «اقترح موعد»: the availability windows (private to their member) and the meeting of an
  // accepted contact request; one reminder before a confirmed meeting. A deleted account takes both with it.
  const meet = new MeetService({ kv, directory, push, log: app.log });
  directory.onForgotten((contactId) => meet.forgetContact(contactId));
  await app.register(meetRoutes, { service: meet, auth });
  const meetTimer = setInterval(() => void meet.tick().catch((error: unknown) => app.log.error({ err: error }, 'meeting reminder tick failed')), 5 * 60_000);
  meetTimer.unref();
  app.addHook('onClose', async () => clearInterval(meetTimer));
  // M361 «تصدير إلى Excel»: one workbook of everything the dashboard lists about people, each sheet read from its own page's source.
  await app.register(exportRoutes, { service: new ExportService({ dashboard, auth, log: app.log, interests, invites, affiliate, payments, forms, requests, workshops, agenda, hq, card, directory, contact, discounts, paylinks, personaRequests }), auth });
  // M302: one search over the projects, the meetups and events, the services and the management messages — each through its own viewer function.
  await app.register(searchRoutes, { service: new SearchService({ kv, projects, agenda, posts, postViewer: (me) => postViewerFor(me, unverified), publicUrl: config.PUBLIC_URL, assist: config.OPENAI_API_KEY && config.SEARCH_ASSIST === '1' ? new SearchAssist({ apiKey: config.OPENAI_API_KEY, model: config.OPENAI_MODEL, kv, log: app.log, fetchImpl }) : null }), auth });
  // M158: the downloads card — devices per platform today, the stores' own installs once the keys are set; one snapshot per Riyadh day.
  const apple = config.ASC_ISSUER_ID && config.ASC_KEY_ID && config.ASC_PRIVATE_KEY && config.ASC_VENDOR_NUMBER
    ? new AppStoreClient({ issuerId: config.ASC_ISSUER_ID, keyId: config.ASC_KEY_ID, privateKey: config.ASC_PRIVATE_KEY, vendorNumber: config.ASC_VENDOR_NUMBER, appleId: config.ASC_APP_ID }, fetchImpl)
    : undefined;
  let google: PlayStoreClient | undefined;
  if (config.PLAY_REPORTING_SERVICE_ACCOUNT && config.PLAY_STATS_BUCKET) {
    try {
      google = new PlayStoreClient({ serviceAccountJson: config.PLAY_REPORTING_SERVICE_ACCOUNT, bucket: config.PLAY_STATS_BUCKET, packageName: config.PLAY_PACKAGE_NAME }, fetchImpl);
    } catch (error) {
      app.log.error({ err: error }, 'PLAY_REPORTING_SERVICE_ACCOUNT is not a valid service-account key');
    }
  }
  const downloads = new DownloadsService({ kv, push, log: app.log, apple, google });
  const downloadsTimer = setInterval(() => void downloads.snapshot().catch((error: unknown) => app.log.error({ err: error }, 'downloads snapshot failed')), 6 * 3_600_000);
  downloadsTimer.unref();
  app.addHook('onClose', async () => clearInterval(downloadsTimer));
  setTimeout(() => void downloads.snapshot().catch(() => undefined), 60_000).unref();
  await app.register(downloadsRoutes, { service: downloads, auth });
  await app.register(analyticsRoutes, { service: analytics, auth, dashboard });
  // M304: the funnel card, the taps per home banner, and the morning mail when sign-in stumbles jump (once a day at most).
  const funnel = new FunnelService({ kv, log: app.log, analytics, notifier, purchases: async (days, now) => (await membership.dailyStats(days, now)).series });
  const funnelTimer = setInterval(() => void funnel.run(), 10 * 60_000);
  funnelTimer.unref();
  app.addHook('onClose', async () => clearInterval(funnelTimer));
  await app.register(funnelRoutes, { service: funnel, auth });
  // M322: what still waits for the team, per dashboard section — the counters beside the sections and one morning mail a day.
  const untouched = (row: { status?: string }): boolean => (row.status ?? 'pending') === 'pending';
  const attention = new AttentionService({
    kv,
    log: app.log,
    digest: (rows, total) => notifier.attentionDigest(rows, total),
    sources: [
      { key: 'contacts', label: 'طلبات التواصل', count: () => directory.waitingReviews() },
      { key: 'success', label: 'شركاء النجاح', count: async () => (await forms.list()).filter((row) => row.formKey === 'success-partners' && !row.handled && untouched(row)).length },
      { key: 'forms', label: 'نماذج التسجيل', count: async () => (await forms.list()).filter((row) => row.formKey !== 'success-partners' && !row.handled && untouched(row)).length },
      { key: 'requests', label: 'طلبات الخدمات', count: async () => (await requests.list()).filter(untouched).length },
      { key: 'inbox', label: 'رسائل الأعضاء', count: async () => (await contact.adminList()).filter((thread) => thread.lastFrom === 'member').length },
      { key: 'cards', label: 'طلبات الكروت', count: async () => (await card.list()).filter(untouched).length },
      { key: 'hq', label: 'حجوزات المقر', count: async () => (await hq.adminList('pending')).length },
      { key: 'agenda', label: 'أجندة النادي (طلبات الضيوف)', count: async () => (await agenda.adminEvents()).reduce((sum, event) => sum + event.counts.guestRequests, 0) },
      { key: 'people', label: 'شخصية ومسيرة', count: async () => (await profiles.listAll()).filter((profile) => profile.status === 'pending').length },
      { key: 'personas', label: 'طلبات تغيير الفئة', count: async () => (await personaRequests.list('pending')).length },
      { key: 'workshops', label: 'تسجيلات الورش', count: async () => (await workshops.list()).filter(untouched).length },
      {
        key: 'affiliates',
        label: 'ممثلو نادي المستثمرين',
        count: async () => (await affiliate.list()).filter((record) => record.status === 'pending').length + (await affiliate.listPayouts()).filter((payout) => payout.status === 'requested').length,
      },
      { key: 'invites', label: 'الدعوات (هدايا لم تُسلَّم)', count: async () => (await invites.list()).filter((invite) => invite.verifiedAt !== null && invite.gift === null).length },
    ],
  });
  const attentionTimer = setInterval(() => void attention.run().catch((error: unknown) => app.log.error({ err: error }, 'attention digest failed')), 10 * 60_000);
  attentionTimer.unref();
  app.addHook('onClose', async () => clearInterval(attentionTimer));
  await app.register(attentionRoutes, { service: attention, auth });
  await app.register(syncRoutes, { service: sync, feed });
  await app.register(webhookRoutes, { hubSecret: config.HUB_WEBHOOK_SECRET, pbSecret: config.PB_BRIDGE_KEY, auth, advisor, dashboard, projects, push, feed, sync, hub: hubClient, payments, whatsapp });
  await app.register(whatsappWebhookRoutes, { service: whatsapp, verifyToken: config.WHATSAPP_VERIFY_TOKEN, appSecret: config.WHATSAPP_APP_SECRET });
  await app.register(whatsappAdminRoutes, { service: whatsapp, auth });

  app.setNotFoundHandler((_request, reply) => {
    void reply.code(404).send({ error: { code: 'not_found', message: 'المسار غير موجود' } });
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    const status = errorStatus(error);
    if (status >= 500) request.log.error({ err: error }, 'Unhandled error');
    void reply.code(status).send({
      error: {
        code: status >= 500 ? 'internal' : 'bad_request',
        message: status >= 500 ? 'حدث خطأ غير متوقع' : error instanceof Error ? error.message : 'طلب غير صالح',
      },
    });
  });

  return { app, projects, golden, news, videos, payments, notifier, membership, push, media, sync, dashboard, feed, analytics, funnel, attention, companion, marketAlerts, goldAlerts, englishSweep, postsEnglish, postsSchedule, dailyProject, projectFollow, unlockFollowUp, projectsEnglish, renewal, waitlist, meetup, visitors };
}
