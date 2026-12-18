import type { ConfigContext, ExpoConfig } from 'expo/config';

// APP_ENV is injected by EAS (see eas.json) or set in the shell for local runs.
// Anything else than "production" is treated as the TEST environment.
type AppEnv = 'test' | 'production';
const APP_ENV: AppEnv = process.env.APP_ENV === 'production' ? 'production' : 'test';
const IS_PRODUCTION = APP_ENV === 'production';

const EAS_PROJECT_ID = '41f3ea2d-5f89-4e33-87c1-ccb795d9166a';
// The version of the binary this tree builds. Bump it with every store build (ASC never attaches a lower one).
// 1.3.9 (owner, 2026-12-01: «اعمل 1.3.9»): iOS 1.3.8 (22) was already live on the App Store, so the M312 + M313 iPhone build needs 1.3.9.
// 1.5.0 (owner, 2026-12-10: «بيلد 1.5.0 فقط، بدون ميزات جديدة»): carries M339–M350 to the stores, no new feature work.
// 2.0.0 (owner, 2026-12-17: «نفّذ M365 بالكامل»): M365 in one store build — new native modules (quick actions, the gold
// app icon and the batch's other packages); new runtime, so production OTAs go to 2.0.0 and 1.5.0 first.
const APP_VERSION = '2.0.1';
// OTA_RUNTIME_VERSION=1.2.0 publishes an update for the phones still on an older binary (M162, owner 2026-10-30).
// M239: the server's forced-update floor relies on two facts, so they are enforced here — a store build never
// takes the override (its runtime is always its own version), and a bundle is never published to a runtime NEWER
// than the tree it is built from (roll back by republishing the older update, not by publishing from an older tree).
const OTA_RUNTIME = process.env.EAS_BUILD ? '' : (process.env.OTA_RUNTIME_VERSION ?? '').trim();
const versionParts = (value: string): number[] => value.split('.').map((part) => Number(part) || 0);
if (OTA_RUNTIME) {
  const [runtime, own] = [versionParts(OTA_RUNTIME), versionParts(APP_VERSION)];
  const ahead = [0, 1, 2, 3].map((i) => (runtime[i] ?? 0) - (own[i] ?? 0)).find((diff) => diff !== 0) ?? 0;
  if (ahead > 0) throw new Error(`OTA_RUNTIME_VERSION=${OTA_RUNTIME} is newer than this tree (${APP_VERSION}): publish from the current tree instead.`);
}
const BASE_APP_ID = 'com.vcmem.investorsclub';
const APP_ID = IS_PRODUCTION ? BASE_APP_ID : `${BASE_APP_ID}.preview`;
// M312: the https host whose /go/… links open this app (the server serves the AASA + assetlinks files for it).
const LINK_HOST = IS_PRODUCTION ? 'api.vibesholdingsa.com' : 'api-test.vibesholdingsa.com';
const BRAND_BLACK = '#0B0B0B';
const BRAND_GOLD = '#C9A227';
// Firebase config for Android push (FCM): path from an EAS file variable on builds; locally, the same
// variable in app/.env pointing at the git-ignored google-services.json.
const GOOGLE_SERVICES = process.env.GOOGLE_SERVICES_JSON;
// M365-15: the gold app icon on Android (owner decision, off in 2.0.0). Turning it on moves the launcher entry onto
// <activity-alias> components, which some launchers answer by dropping the home-screen icon of members who upgrade.
// Switch on only after an upgrade test from the live store build, together with ANDROID_GOLD_ICON_FROM in
// src/lib/nativeShell.ts (set to the version of that build). iOS's gold icon does not depend on this.
const ANDROID_GOLD_ICON = false;
// Public value: the test API. Production gets its URL from EXPO_PUBLIC_API_URL only.
const TEST_API_URL = 'https://api-test.vibesholdingsa.com';
// M241: a bundle whose environment and API disagree is never built or published (a test bundle reached the
// production channel twice through a wrong EAS environment). Only the two blatant mismatches stop the export.
const CONFIGURED_API = (process.env.EXPO_PUBLIC_API_URL ?? '').trim();
if (IS_PRODUCTION && CONFIGURED_API === TEST_API_URL) {
  throw new Error('APP_ENV=production with the TEST API URL: check the EAS environment (--environment production).');
}
if (!IS_PRODUCTION && /^https:\/\/api\.vibesholdingsa\.com\/?$/.test(CONFIGURED_API)) {
  throw new Error('The production API URL without APP_ENV=production: check the EAS environment (--environment production).');
}
// M239 (owner, 2026-11-14): iOS permission prompts follow the phone's language. The plugin values below are the
// default-locale (English) Info.plist text; locales/ar.json + en.json carry the per-language InfoPlist.strings.
const MIC_EN = 'The app uses the microphone to record your voice question for the advisor.';
const FACE_ID_EN = 'The app uses Face ID to unlock the app when the security lock is on.';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  // Owner (2026-10-21): the public app name is Latin «Investors Club» in both languages.
  name: IS_PRODUCTION ? 'Investors Club' : 'Investors Club (تجريبي)',
  slug: 'vibes-holding',
  owner: 'vibes-holding',
  // 1.1.0 (M27 stage 4): the first binary with the native modules added since M1 (secure store, notifications,
  // RevenueCat) and without a forced layout direction; its runtime gets its own updates.
  // 1.2.0 (M151): adds expo-document-picker (the advisor's PDF button); new runtime, new OTA branch.
  // M217: 1.3.1 stays (its review was withdrawn for a new iOS build with SKAN ids); same runtime, OTAs unchanged.
  // 1.3.2 (owner, 2026-11-10): new store build for the relationship screenshots + ad-platform readiness; new runtime.
  // 1.3.3 (owner, 2026-11-14: «بيلد جديد بكل التعديلات»): M239 — English/Arabic iOS permission texts (native), the binary's own
  // version sent to the forced-update floor, three-line texts, language fixes; new runtime (OTAs now go to five).
  // 1.3.4 (owner, 2026-11-15: «لازم نعمل بيلد جديد فورا»): M241 — the full review pass; native: R8 (M240), no Android
  // auto-backup of the session file, three unused Android permissions removed; new runtime (OTAs now go to six).
  // 1.3.5 (owner, 2026-11-19: «بيلد جديد بكل الحاجات الأخيرة… كل شئ يكون في ابديت»): M242–M253 inside the binary, so a store
  // update needs no OTA on first launch; no native change; new runtime (OTAs now go to seven).
  version: APP_VERSION,
  scheme: IS_PRODUCTION ? 'investorsclub' : 'investorsclub-preview',
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  userInterfaceStyle: 'dark',
  backgroundColor: BRAND_BLACK,
  assetBundlePatterns: ['**/*'],
  updates: {
    url: `https://u.expo.dev/${EAS_PROJECT_ID}`,
    fallbackToCacheTimeout: 0,
  },
  runtimeVersion: OTA_RUNTIME || { policy: 'appVersion' },
  ios: {
    bundleIdentifier: APP_ID,
    supportsTablet: false,
    // M312: Universal Links — https://api.vibesholdingsa.com/go/… opens the app on that screen (native: 1.3.8+).
    // M365-2 (native: 2.0.0): `webcredentials` lets the phone's keychain hold a passkey for that same host (the
    // server's apple-app-site-association lists both bundle ids under `webcredentials`).
    associatedDomains: [`applinks:${LINK_HOST}`, `webcredentials:${LINK_HOST}`],
    // M46: «Sign in with Apple» — required by Apple once any social sign-in exists.
    usesAppleSignIn: true,
    infoPlist: {
      CFBundleAllowMixedLocalizations: true,
      // App Store export compliance: standard HTTPS only, no custom encryption.
      ITSAppUsesNonExemptEncryption: false,
      // M217: Apple's privacy-safe install signals (SKAN / AdAttributionKit) for the ad networks we buy on, so a
      // campaign learns from iPhones whose owner declined tracking. Sources (2026-11-08): Google's 3p SKAN list
      // (Google, Meta = Facebook + Instagram, Pangle = TikTok's network), Snap 424m5254lk (ironSource Snap guide +
      // Snap postbacks), TikTok's second ByteDance id 238da6jt44. X has no published id (its SKAN data reaches the
      // MMP by API); LinkedIn runs no app-install ads.
      SKAdNetworkItems: [
        'cstr6suwn9', // Google Ads
        'v9wttpbfk9', // Meta 1/2
        'n38lu8286q', // Meta 2/2
        '424m5254lk', // Snap
        '22mmun2rn5', // TikTok / Pangle
        '238da6jt44', // TikTok / Pangle (2)
      ].map((id) => ({ SKAdNetworkIdentifier: `${id}.skadnetwork` })),
      // Copies of every winning SKAN / AdAttributionKit postback go to AppsFlyer (iOS 15+).
      NSAdvertisingAttributionReportEndpoint: 'https://appsflyer-skadnetwork.com/',
      AdAttributionKit: { AttributionCopyEndpoint: 'https://appsflyer-skadnetwork.com/' },
    },
  },
  android: {
    package: APP_ID,
    // M312: verified App Links for the same /go/… addresses (native: 1.3.8+).
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: true,
        data: [{ scheme: 'https', host: LINK_HOST, pathPrefix: '/go' }],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
    adaptiveIcon: {
      backgroundColor: BRAND_BLACK,
      foregroundImage: './assets/images/adaptive-icon.png',
    },
    predictiveBackGestureEnabled: false,
    // M241 (review): the session token has a plain mirror file in the app's documents folder (M125), and Android's
    // auto-backup copied it to Google and to a new phone, which then opened signed in. Native: 1.3.4 and later.
    allowBackup: false,
    // M241 (review): in the release manifest from the template, used by no module of this app.
    // M262: the calendar permissions too — expo-calendar's plugin declares them, and the app only ever opens the
    // system's own «new event» screen (an intent), which needs neither.
    blockedPermissions: [
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.READ_CALENDAR',
      'android.permission.WRITE_CALENDAR',
      // expo-screen-capture asks for this for its screenshot LISTENER on Android 13; the app only blocks capture and
      // never listens. DETECT_SCREEN_CAPTURE must STAY: on Android 14+ the module registers its observer at launch
      // and the app dies without it (seen on the emulator, 2026-12-10). It is a normal permission, no prompt.
      'android.permission.READ_MEDIA_IMAGES',
    ],
    ...(GOOGLE_SERVICES ? { googleServicesFile: GOOGLE_SERVICES } : {}),
  },
  // Mobile only: keeps expo export and eas update from bundling a web build.
  platforms: ['ios', 'android'],
  // M157: per-language iOS permission texts (InfoPlist.strings): the tracking, microphone and Face ID prompts in Arabic and English.
  locales: { ar: './locales/ar.json', en: './locales/en.json' },
  plugins: [
    'expo-router',
    'expo-font',
    // M262 «أضف إلى التقويم» (native: the first build after 1.3.5): the booking opens the SYSTEM's new-event screen,
    // filled in — the member saves it himself, the app never reads a calendar. iOS 17+ shows that screen with no
    // permission at all; an older iOS asks for write-only access with this sentence. Older binaries have no module
    // and hide the button (lib/calendar.ts).
    [
      'expo-calendar',
      {
        writeOnlyAccess: true,
        calendarPermission: 'Investors Club adds your club bookings to your calendar when you ask it to.',
        writeOnlyCalendarPermission: 'Investors Club adds your club bookings to your calendar when you ask it to.',
        remindersPermission: 'Investors Club adds your club bookings to your calendar when you ask it to.',
      },
    ],
    // M315 «صورتي» (native: the first build after 1.3.9): the member picks ONE photo for his directory card from the
    // system's own photo picker (no library permission is asked on iOS 14+ / Android 13+; the sentence below is for
    // an older iOS). The microphone is never used. Older binaries have no module and fall back to the document picker
    // (lib/memberPhoto.ts). M366 (2.0.1): «التقط صورة» opens the camera for the profile photo — the app offers it only
    // on a 2.0.1+ binary, since an older one lacks this sentence and iOS would close the app. Arabic: locales/ar.json.
    ['expo-image-picker', { photosPermission: 'Investors Club lets you choose a photo for your member profile.', cameraPermission: 'Investors Club uses the camera to take your member profile photo.', microphonePermission: false }],
    [
      'expo-splash-screen',
      {
        // M106b (owner: «اللوجو مقصوص»): Android 12+ clips the splash into a centered inset, so the
        // SQUARE emblem goes there (never cropped); the full logo greets on the welcome screen instead.
        image: './assets/images/club-emblem.png',
        imageWidth: 160,
        resizeMode: 'contain',
        backgroundColor: BRAND_BLACK,
      },
    ],
    // Right-to-left layout is supported, not forced: the direction follows the app's language
    // (src/i18n/direction.ts sets it before the first screen mounts).
    ['expo-localization', { supportsRTL: true }],
    // Member notifications: white club mark on the brand gold (Android small icon), one default channel.
    ['expo-notifications', { icon: './assets/images/notification-icon.png', color: BRAND_GOLD, defaultChannel: 'default' }],
    // M46: social sign-in in seconds — Google on Android, Apple on iOS (native modules: needs a new build).
    'expo-apple-authentication',
    '@react-native-google-signin/google-signin',
    // M19: videos play inside the app — expo-video for uploaded files, react-native-webview for the
    // YouTube embedded player (native modules: need a new build; old binaries keep the in-app browser).
    'expo-video',
    // M104: the advisor listens — microphone recording (native module: needs a new build; old
    // binaries hide the mic button via requireOptionalNativeModule).
    ['expo-audio', { microphonePermission: MIC_EN }],
    // M118d: the biometric app lock (native module: works from the NEXT build; older binaries
    // hide the toggle via requireOptionalNativeModule).
    ['expo-local-authentication', { faceIDPermission: FACE_ID_EN }],
    // M157: ads attribution (TikTok, Meta, X, LinkedIn, Google Ads) through AppsFlyer — native module, binary
    // 1.3.0; older binaries skip it via lib/adsAttribution.ts. The iOS tracking prompt text lives in `locales`
    // (Arabic + English); this default covers any other device language.
    'react-native-appsflyer',
    // M157: pins kotlin-stdlib for react-native-appsflyer (its 2.4.10 default breaks the EAS Android build).
    './plugins/withKotlinStdlibPin',
    // M157: the locales' NSUserTrackingUsageDescription needs a default-locale twin or Android release lint fails (ExtraTranslation).
    './plugins/withAndroidTrackingString',
    // M240: R8 code obfuscation in Android release builds (Play «DEX code optimization» notice, due Feb 2027).
    './plugins/withAndroidR8',
    // M241: lets `android.allowBackup: false` win over the AppsFlyer SDK's own manifest (the merger refuses the build otherwise).
    './plugins/withAndroidNoBackup',
    // Portrait stays, but as an optional hardware feature (Play's availability notice of 2026-11-19). Native: next build.
    './plugins/withAndroidPortraitOptional',
    './plugins/withAndroidCameraOptional',
    // Privacy: no picture of the last screen in Android's recent-apps list (Android 13+). Native: the 1.5.0 build.
    './plugins/withAndroidRecentsCover',
    // M365-15: Android's side of the gold icon (ANDROID_GOLD_ICON): off = no alias, MainActivity stays the launcher as in
    // 1.5.0; on = the aliases keep only their launcher entry (links stay on MainActivity). Listed BEFORE
    // expo-alternate-app-icons on purpose: a later-listed plugin's manifest mod runs first, and this one must see its aliases.
    ['./plugins/withAndroidIconAliasLauncherOnly', { aliases: ANDROID_GOLD_ICON }],
    // M365-15 (native: 2.0.0): the gold app icon an annual member may choose in «حسابي» (lib/nativeShell.ts). iOS: an
    // alternate icon in the asset catalog; Android (when switched on): a disabled <activity-alias> «MainActivityGold».
    [
      'expo-alternate-app-icons',
      [
        {
          name: 'Gold',
          ios: './assets/images/icon-gold.png',
          ...(ANDROID_GOLD_ICON ? { android: { foregroundImage: './assets/images/adaptive-icon-gold.png', backgroundColor: '#D9A83C' } } : {}),
        },
      ],
    ],
    // M365-5 (native: 2.0.0): long-press quick actions on the app icon (published at run time by lib/nativeShell.ts;
    // iOS draws SF Symbols, Android these gold-on-black glyphs from scripts/native-icons.mjs). Not the package's own
    // plugin entry: see plugins/withQuickActionIcons.js (its option check breaks on this project's ajv).
    [
      './plugins/withQuickActionIcons',
      {
        icons: {
          qa_projects: { foregroundImage: './assets/images/quick-actions/qa_projects.png', backgroundColor: BRAND_BLACK },
          qa_advisor: { foregroundImage: './assets/images/quick-actions/qa_advisor.png', backgroundColor: BRAND_BLACK },
          qa_card: { foregroundImage: './assets/images/quick-actions/qa_card.png', backgroundColor: BRAND_BLACK },
        },
      },
    ],
    [
      'expo-tracking-transparency',
      { userTrackingPermission: 'This permission lets us learn which ad introduced you to Investors Club and improve our ads. We never sell your data or share it beyond this purpose.' },
    ],
  ],
  experiments: { typedRoutes: true },
  extra: {
    appEnv: APP_ENV,
    // Public value only. EXPO_PUBLIC_API_URL (EAS environment or app/.env) wins; test builds and
    // updates fall back to the test server so a publish without the variable still works.
    apiBaseUrl: process.env.EXPO_PUBLIC_API_URL ?? (IS_PRODUCTION ? '' : TEST_API_URL),
    // M46, public value (rule 1 allows it): the Google OAuth WEB client id — native Google sign-in asks
    // for the ID token with this audience. Empty until the owner creates it in Google Cloud; the app
    // hides the Google button while it is empty.
    googleWebClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '',
    // M157, public app key (rule 1 allows it): the AppsFlyer dev key from the EAS environment
    // (EXPO_PUBLIC_APPSFLYER_DEV_KEY). Empty = the attribution SDK never starts.
    appsflyerDevKey: process.env.EXPO_PUBLIC_APPSFLYER_DEV_KEY ?? '',
    supportsRTL: true,
    eas: { projectId: EAS_PROJECT_ID },
  },
});
