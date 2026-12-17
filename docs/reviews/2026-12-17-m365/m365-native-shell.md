# M365 — m365-native-shell (items a, 5, 15)

## What was built

**(a) Version 2.0.0**
- `APP_VERSION = '2.0.0'` in `app/app.config.ts` (comment line added above it).
- `app/ota-runtimes.json`: `2.0.0` leads, then **`1.5.0`** (added too: 1.5.0 is live in both stores but was never in the list, because no OTA ran since its version bump; without it the next `npm run ota` from the 2.0.0 tree would skip every 1.5.0 phone), then 1.4.0 … 1.2.0 unchanged.
- Nothing else hard-codes the version: the forced-update floor follows the stores (`server/src/storeVersions.ts`), `IOS_BUILDS` ends at 1.3.2 by design, `m239.updategate.test.ts` already knows `2.0.0`. `npx expo config` resolves to 2.0.0 (test and production).

**(5) App-icon quick actions** — package `expo-quick-actions` 6.0.2.
- Long-press the icon: «بنك المشاريع», «المستشار», «بطاقة العضوية» (existing keys `tabs.projects`, `tabs.advisor`, `nav.card`, so Arabic + English and dashboard overrides come for free).
- Published at run time (`setItems`) by `src/lib/nativeShell.ts`; a tap goes through the M312 deep-link path: `linkTarget('/go/<route>')` → `rememberLink()` → `DeepLinkResume` opens it once the gate lets the visitor in. Signed-out → sign-in → target (same as a WhatsApp link). Routes: `/projects`, `/advisor`, `/card`.
- Icons: iOS SF Symbols (`briefcase.fill`, `sparkles`, `person.text.rectangle.fill`); Android gold-on-black adaptive glyphs `assets/images/quick-actions/qa_*.png` (from `scripts/native-icons.mjs`).
- Guarded: `requireOptionalNativeModule('ExpoQuickActions')` before the package is required; older binaries do nothing.

**(15) Gold app icon** — package `expo-alternate-app-icons` 11.0.0.
- Asset: `assets/images/icon-gold.png` (1024×1024 opaque: champagne field goldLight → gold → goldDark with a soft neon glow and sheen, the official emblem engraved in ink `#141005` with a lit lower lip) + `adaptive-icon-gold.png` (Android full-bleed foreground, ready for when Android is switched on). Built by `app/scripts/native-icons.mjs` (borrows sharp from `server/node_modules`). I am happy with it; the owner should still see it once (proposal 3).
- «حسابي» → «التفضيلات»: row «أيقونة التطبيق» shown only when `status === 'signedIn'` and `membership.status === 'active'` and `membership.kind === 'annual'` (the directory's VIP rule, M315) **and** the binary supports alternate icons. The dialog offers «الأيقونة الذهبية» / «الأيقونة الأساسية» (current one marked).
- Fallback: `components/NativeShell.tsx` (mounted at the root next to `DeepLinkResume`) resets to the default icon when the account signs out or the membership is no longer active annual (skips the loading state, so a slow start never resets a choice).
- iOS: works on `.preview` too (name unchanged — the alternate icon only changes the picture).
- **Android is switched OFF in 2.0.0** (see Proposal 1). The code path is complete and tested; turning it on is two constants.

## Files touched
New (mine only):
- `app/src/lib/nativeShell.ts`, `app/src/lib/nativeShellRules.ts`, `app/src/components/NativeShell.tsx`
- `app/plugins/withAndroidIconAliasLauncherOnly.js`, `app/plugins/withQuickActionIcons.js`
- `app/scripts/native-icons.mjs`, `app/scripts/m365-native-shell.test.mjs`
- `app/assets/images/icon-gold.png`, `app/assets/images/adaptive-icon-gold.png`, `app/assets/images/quick-actions/qa_projects.png`, `qa_advisor.png`, `qa_card.png`

Shared files (own lines only):
- `app/app.config.ts`: `APP_VERSION` '2.0.0' + 2 comment lines; new const `ANDROID_GOLD_ICON = false` (+4 comment lines) after `GOOGLE_SERVICES`; 3 plugin entries after `./plugins/withAndroidRecentsCover`: `['./plugins/withAndroidIconAliasLauncherOnly', { aliases: ANDROID_GOLD_ICON }]`, `['expo-alternate-app-icons', [{ name: 'Gold', … }]]`, `['./plugins/withQuickActionIcons', { icons: { qa_projects, qa_advisor, qa_card } }]`. **Order matters**: the alias plugin must stay listed BEFORE `expo-alternate-app-icons` (a later-listed manifest mod runs first; verified with `expo config --type introspect`).
- `app/package.json` / `package-lock.json`: `expo-alternate-app-icons ^11.0.0`, `expo-quick-actions ^6.0.2` (via `npx expo install`, npm mutex held). `expo-task-manager` in the same diff is **not mine** (installed ~2 min later by a sibling).
- `app/ota-runtimes.json`: `"2.0.0"`, `"1.5.0"` prepended.
- `app/src/app/_layout.tsx`: 1 import + `<NativeShell />` with a comment, right after `<DeepLinkResume />`.
- `app/src/app/(tabs)/account.tsx`: 1 import + the VIP row (2 lines) after the theme row.
- `app/src/i18n/strings/ar.json` + `en.json`: 9 keys `appIcon.*`; `groups.json`: group `appIcon`. (`npm run strings` not run — integration.)

## New packages / native / config
- Native modules: `ExpoQuickActions` (+ its unused `ExpoAppIcon`, inert unless called), `ExpoAlternateAppIcons`. Both need the 2.0.0 binary; JS is guarded.
- **Do not use `expo-quick-actions`' own plugin entry**: its options check loads `schema-utils`, whose `ajv-keywords@5` npm hoists next to the project's `ajv@6` → `Cannot find module 'ajv/dist/compile/codegen'` → `expo config` (and an EAS build) fails. `plugins/withQuickActionIcons.js` calls the package's icon writer directly instead. `npx expo install` printed «add the plugins expo-quick-actions, expo-alternate-app-icons» — ignore that for quick-actions.
- No env vars, no migrations, no server change, no live-system change.

## Integration session must check natively (I ran no prebuild / gradle)
1. `npx expo prebuild --platform android --no-install`, then the release lint (`./gradlew.bat :app:lintVitalRelease --offline`): new mipmaps `qa_*` + their colors, and the unused color `iconBackgroundGold` the alt-icons plugin writes even with Android off (lint `UnusedResources` is not vital, but check). Check `ExtraTranslation` stays clean (no new `locales/*.json` keys from me).
2. Merged `AndroidManifest.xml`: with the switch off there must be **no** `<activity-alias>` and `.MainActivity` keeps MAIN/LAUNCHER first, the scheme filter and the App Links filter (`autoVerify`). Introspect already shows this.
3. iOS prebuild: `Images.xcassets/Gold.appiconset` exists and the build settings `ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES = Gold` / include-all-appicon-assets are set; `ExpoQuickActionsAppDelegate` is registered as an app-delegate subscriber (cold-start action = `initial`).
4. Emulator smoke: long-press the icon → 3 actions with gold glyphs, titles in the app language; each opens its screen signed-in, and after sign-in when signed out. `/advisor` and `/card` for a guest go through the usual membership gate.
5. `npm ci --dry-run --include=dev` in app/ (memory `eas-npm-ci-lockfile`) after all siblings' installs.

## Owner steps on live systems
- None now. After the 2.0.0 build: the next OTA is `npm run ota` as always (it now publishes to 2.0.0 and 1.5.0 too).

## Proposals awaiting a decision
1. **Android gold icon (OFF in 2.0.0).** Android alternate icons work by moving the launcher entry from `MainActivity` onto `<activity-alias>` components. Doing that in an update means every Android member who upgrades has a home-screen shortcut pointing at a component that is no longer a launcher entry; some launchers re-point it, some **remove the icon from the home screen** (the app stays in the app list). A switch later also drops the icon on some launchers. Conservative choice: iOS only now. To turn Android on (after an emulator/phone upgrade test from the live 1.5.0 store APK to a 2.0.x APK with the switch on): `ANDROID_GOLD_ICON = true` in `app.config.ts` **and** `ANDROID_GOLD_ICON_FROM = '<that build's version>'` in `src/lib/nativeShell.ts`, same commit, new store build. Android then swaps the icon only when the app goes to the background (the dialog says so), and re-publishes the quick actions after a swap.
2. **Title language**: titles follow the app's language (= the device language unless the member chose another in «حسابي»; a language change restarts the app and re-publishes them). The brief said «by device language»; this differs only for a member who picked the other language in the app, and keeps the long-press menu in the language he reads the app in.
3. **Gold icon look**: champagne field with the emblem engraved in ink (inverse of the default icon). Alternative if the owner prefers: the default black icon with a gold rim/frame. Re-run `node scripts/native-icons.mjs` after any tweak.

## Tests / checks run
- `node --test scripts/m365-native-shell.test.mjs` (inside app/): 7/7 pass — quick-action routing through `/go`, string keys ar+en and glyph files, VIP rule (active annual only; honorary/partner/expired/guest/no-kind refused), version gate, alias plugin both modes, version + runtimes list.
- `npx tsc --noEmit` pass; `npm run lint` pass (whole app, at the time of writing).
- `npx expo config --type introspect` (test env) and `--type public` (production env): resolve, 2.0.0, plugins load, Android manifest as described above. With the switch temporarily on (earlier run): aliases `MainActivityDefault` (enabled) + `MainActivityGold` (disabled, `@mipmap/ic_launcher_gold`), each with only MAIN/LAUNCHER and the app label.

## Not verified
- Nothing ran on a device or emulator (rules): the quick actions' delivery on iOS (SDK 58 app-delegate subscriber), the iOS icon switch and its system notice, the Android shortcut icons' rendering, the release lint.
- `expo-quick-actions` lists SDK 54 as its newest tested SDK in its README (6.0.2, May 2026); `npx expo install` accepted it and the config resolves on SDK 58, but the native compile is unproven until the integration prebuild/build.
