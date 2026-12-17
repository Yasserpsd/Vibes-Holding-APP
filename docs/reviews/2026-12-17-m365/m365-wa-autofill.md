# m365-wa-autofill — M365 (1): the WhatsApp sign-in code fills itself on Android

Session `m365-wa-autofill`, 2026-12-17. No git writes, no build, no deploy, nothing touched on a live system.

## Verdict

- **Switch off (the default): behaviour identical to today.** The server sends `club_login_code` (copy code) exactly as before. Proven by test.
- **Switch on: the Android autofill road is complete in code**, server and app. It has **never run on a phone**: the native part was not compiled here (no gradle allowed in this session) and the template does not exist at Meta yet.
- iPhone and older Android binaries are untouched (no native module → no handshake → no header → copy code).

## How it works (checked against Meta's docs on 2026-12-17, pages updated 2026-12-14)

1. **Handshake first.** Right before a request that can send a code, the Android app broadcasts `com.whatsapp.otp.OTP_REQUESTED` to WhatsApp and WhatsApp Business (with a random request id). Done through Meta's own OTP Android SDK.
2. **Then the code request**, with the header `x-wa-autofill` (the install's signature hashes, or `1`).
3. **The server** sends the autofill template instead of the copy-code one. The send payload is the same for copy-code, one-tap and zero-tap (code in the body and in button 0) — only the template name changes.
4. **WhatsApp checks**: handshake no older than 10 minutes, package name, signature hash against the template's `supported_apps`, an activity (and for zero-tap a receiver) for `com.whatsapp.otp.OTP_RETRIEVED`. All good → «Autofill» button (one-tap) or the code is broadcast at once (zero-tap). Anything off → the same message with «copy code».
5. **The app** takes the code only if it carries the request id of its live handshake, fills the field and submits it like a typed code.

Meta notice on both pages: the PendingIntent-based handshake is deprecated on **2027-01-31**, «the OTP Android SDK is the preferred way to migrate». That is why the module uses the SDK (`com.whatsapp.otp:whatsapp-otp-android-sdk:1.0.0`, MIT, Maven Central, latest on 2026-12-17) instead of hand-written intents. SDK 1.0.0 itself still sends the PendingIntent plus the request id — **re-check the SDK version before the 2.0.0 build and again in January**; a newer one is a one-line bump in `app/modules/club-wa-otp/android/build.gradle`.

## What was built

### App (Android only)

- **Local Expo module `app/modules/club-wa-otp/`** (native name `ClubWaOtp`, `platforms: ["android"]`). Autolinked by itself — verified with `npx expo-modules-autolinking resolve` (Android sees it, iOS does not). No config plugin, no line in `app.config.ts` or `package.json`.
  - `ClubWaOtpModule.kt` — `handshake()`, `takeCode()`, `clear()`, `signatureHashes()`, event `onCode`.
  - `WaOtpStore.kt` — the live handshake id and the waiting code, in memory only, 10-minute window, one code per handshake. Nothing of a code is logged or written.
  - `WaOtpReceivers.kt` — `WaOtpReceiver` (zero-tap broadcast), `WaOtpActivity` (one-tap; draws nothing, keeps the code, brings the app forward, ends), `WaOtpErrorReceiver` (Meta's debug signals → logcat tag `ClubWaOtp`).
  - `AndroidManifest.xml` — the activity and two receivers (exported, as Meta requires) and `<queries>` for `com.whatsapp` / `com.whatsapp.w4b`.
- **`app/src/lib/waAutofill.ts`** — guarded by `Platform.OS === 'android'` + `requireOptionalNativeModule('ClubWaOtp')`. `waAutofillHeader()` does the handshake for the eight code-starting requests; `useWaAutofill()` hands the code to the code screen (on the event, on coming back from WhatsApp, and on opening if the code beat the screen). A screen whose code was asked for without a handshake clears any older code, so a stale code is never submitted.
- **`PhoneCodeStep.tsx`** (the one code screen of every WhatsApp code) — fills and submits the received 4 digits. In `zero_tap` mode only, one line tells the member beforehand that the code fills itself (Meta's zero-tap terms).
- **`app/scripts/wa-signature-hash.mjs`** — computes the 11-character hash from any certificate file.

### Server

- **`server/src/whatsapp/autofill.ts`** — header parser, the request-scoped signal (AsyncLocalStorage, entered in a `preHandler` hook), template names.
- **`WhatsappService.sendCode`** — takes `autofill`; picks `club_login_code_autofill` (or `club_login_code_zero_tap`, then one-tap) only when the switch is on, the request carried the handshake, and Meta lists the template APPROVED in the member's language. Otherwise `club_login_code` as before.
- **Hashes of real installs are kept even while the switch is off** (public values): logged once («an app signature hash seen for the first time») and stored in KV; read them in `GET /api/admin/whatsapp` → `autofill: { mode, templates, hashes: [{ hash, firstSeenAt }] }`.
- **`GET /api/auth/config`** gains `waAutofill: 'off' | 'one_tap' | 'zero_tap'`.
- Not covered on purpose: codes the **hub** sends itself (password reset on WhatsApp, the legacy `/auth/verify` sign-up) and the **action codes** (persona change, account deletion) keep copy-code — see proposals.

## Files touched

New (mine only):

- `app/modules/club-wa-otp/` — `expo-module.config.json`, `android/build.gradle`, `android/src/main/AndroidManifest.xml`, `android/src/main/java/expo/modules/clubwaotp/{ClubWaOtpModule,WaOtpStore,WaOtpReceivers}.kt`
- `app/src/lib/waAutofill.ts`, `app/scripts/wa-signature-hash.mjs`
- `server/src/whatsapp/autofill.ts`, `server/src/m365.wa-autofill.test.ts`

Edited — only lines marked `M365-1`:

| File | My lines |
| --- | --- |
| `server/src/app.ts` (**shared**) | 1 import (`./whatsapp/autofill.js`); `codeAutofill: config.WA_CODE_AUTOFILL` in the WhatsappService deps; `registerAutofillSignal(app)` right after the service; `autofill: autofillSignal()` added to the existing `whatsapp.sendCode(...)` call inside the `PhoneCodeStore` callback (one existing line changed) |
| `app/src/i18n/strings/ar.json`, `en.json` (**shared**) | one key each, after `phoneCode.phoneHint`: `phoneCode.autofill` |
| `server/src/config.ts` | `WA_CODE_AUTOFILL` + 3 comment lines, after `WHATSAPP_MAIL_OFF` |
| `server/src/auth/routes.ts` | `waAutofill` in the `/api/auth/config` answer, after `quickEntry` |
| `server/src/whatsapp/service.ts` | import, `CodeInput.autofill`, dep `codeAutofill`, `AUTOFILL_HASHES_KEY`, `seenHashes`, the template pick in `sendCode` (one existing line changed), `codeAutofill` getter, `autofillTemplate`, `noteHashes`, `autofillState` |
| `server/src/whatsapp/routes.ts` | `autofill` added to the `GET /api/admin/whatsapp` answer (one existing line changed) |
| `app/src/api/client.ts` | 1 import + 3 lines after the `x-app-binary` header |
| `app/src/api/auth.ts` | `waAutofill?` in `AuthConfig` |
| `app/src/components/PhoneCodeStep.tsx` | 2 imports, the hook block before `resend`, one `Notice` line |

Not touched: `app/app.config.ts`, `app/package.json`, `admin/*`, design tokens, `docs/PROJECT_BRIEF.md`. `npm run strings` not run.

## New packages / native / config

- **npm: none.**
- **Gradle (native, Android):** `com.whatsapp.otp:whatsapp-otp-android-sdk:1.0.0` — 11 KB AAR, MIT, Maven Central, depends only on `androidx.appcompat` (already in the app).
- **Native code:** one new local module → it exists only in binaries built from now on (2.0.0). An OTA of this JS on 1.5.0 or older is safe: the module is looked up with `requireOptionalNativeModule`.
- **Manifest (merged from the module):** 1 exported activity, 2 exported receivers, 2 `<queries>` packages. No new permission.

## New env vars

| Name | Where | Values | Default |
| --- | --- | --- | --- |
| `WA_CODE_AUTOFILL` | Railway (test + production API) | `off` / `one_tap` / `zero_tap` | `off` |

## Migrations

None. One new KV key, written lazily: `whatsapp:autofill-hashes`.

## Signature hashes

Hash = first 11 characters of Base64(SHA-256("`<package>` `<signing certificate, lowercase hex>`")) — Google's SMS-Retriever hash, which Meta asks for. Algorithm cross-checked against Google's shell pipeline (same result). It needs the **whole certificate**, not a fingerprint.

| Key | Package | Certificate SHA-256 | Hash | How it was derived |
| --- | --- | --- | --- | --- |
| Play App Signing — current | `com.vcmem.investorsclub` | `15:F0:47:24:…:18:48:90` | **not derived** | see below |
| Play App Signing — previous (before the 2026-10-15 key upgrade) | `com.vcmem.investorsclub` | `84:8C:A5:B9:…:1A:6C:9A` | **not derived** | see below |
| Upload key (EAS production keystore) | `com.vcmem.investorsclub` | `32:BE:61:AA:…:AF:1B:49` | `CHZrhKZnQTt` | signature block `META-INF/*.RSA` of the latest production AAB (EAS build `41014b94`, 1.5.0 (30)), read with HTTP range requests (70 KB, not the 68 MB file) → `openssl pkcs7 -print_certs` → the script. Fingerprint equals the upload key in `server/src/legal/deeplink.ts` |
| EAS preview keystore | `com.vcmem.investorsclub.preview` | `B8:6D:60:7B:…:1E:75:20` | `zoldXd24eL/` | the public certificate parsed out of the JKS Expo's API returns (a JKS keeps its certificate unencrypted). No password was requested or read, the keystore was never written to disk; only the certificate was saved. Fingerprint equals the one Expo reports. (The last preview APK artifact has expired, 404.) |
| Local debug keystore | `com.vcmem.investorsclub.preview` | `FA:C6:17:45:…:03:3B:9C` | `Ib+kKg6Q+E1` | `keytool -exportcert` on `app/android/app/debug.keystore` (the template's public debug key) — for emulator tests |

**Play App Signing hashes are missing.** They need the certificate from Play Console → App integrity → App signing, and the browser pane is not signed in to Google (it landed on the Google sign-in page; I did not ask). Two ways to get them, both prepared:

1. **By itself, after 2.0.0 is on Play (internal testing is enough):** one sign-in code asked from an Android phone that installed from Play → `GET /api/admin/whatsapp` → `autofill.hashes` lists that install's hashes (current signer first, then the older key of a rotated lineage). Works with the switch off.
2. **Now, from Play Console:** «Download certificate» (`deployment_cert.der`) → `node scripts/wa-signature-hash.mjs com.vcmem.investorsclub deployment_cert.der` in `app/`. The previous key's certificate may not be downloadable there; way 1 covers it.

Note: installs from Play are signed with the Play key only. The upload-key hash matters only for a production-profile APK installed by hand.

## Owner steps on live systems (in this order)

1. **Nothing before the build** — 2.0.0 carries the module. (Integration: compile check first, see «Not verified».)
2. **Get the Play hashes** (way 1 or 2 above).
3. **Create the template in WhatsApp Manager** — account «Investors Club by Vibes Ventures», WABA `2096312831089874`:
   - Name: `club_login_code_autofill`
   - Category: **Authentication**
   - Languages: **Arabic and English** — the same two language codes the existing `club_login_code` uses (the sender accepts `en` or `en_US`)
   - Code delivery: **One-tap autofill**
   - Security recommendation («do not share this code»): **on**
   - Expiry: **10 minutes** (the server's code lives 10 minutes; it is also the handshake window)
   - Button texts: leave Meta's defaults (Autofill / Copy code, localized)
   - Message validity (TTL): leave the default
   - Supported apps (up to 5 pairs):
     1. `com.vcmem.investorsclub` + Play hash, current key
     2. `com.vcmem.investorsclub` + Play hash, previous key
     3. `com.vcmem.investorsclub.preview` + `zoldXd24eL/`
     4. `com.vcmem.investorsclub.preview` + `Ib+kKg6Q+E1` (emulator; optional)
     5. `com.vcmem.investorsclub` + `CHZrhKZnQTt` (upload key; optional)
   - The same through the Graph API (`POST /<WABA>/message_templates`, once per language):
     ```json
     {
       "name": "club_login_code_autofill",
       "language": "ar",
       "category": "authentication",
       "components": [
         { "type": "body", "add_security_recommendation": true },
         { "type": "footer", "code_expiration_minutes": 10 },
         { "type": "buttons", "buttons": [ { "type": "otp", "otp_type": "one_tap", "supported_apps": [
           { "package_name": "com.vcmem.investorsclub", "signature_hash": "PLAY_CURRENT" },
           { "package_name": "com.vcmem.investorsclub", "signature_hash": "PLAY_PREVIOUS" },
           { "package_name": "com.vcmem.investorsclub.preview", "signature_hash": "zoldXd24eL/" }
         ] } ] }
       ]
     }
     ```
   - Zero-tap, only if chosen later: a second template `club_login_code_zero_tap`, identical except `"otp_type": "zero_tap"` and `"zero_tap_terms_accepted": true` — that tick is the owner's acceptance of Meta's zero-tap terms.
4. **Wait for Active** in both languages.
5. **Railway:** `WA_CODE_AUTOFILL=one_tap` on the test API, try on a phone, then on production.
6. **Real-device test** (Android phone, 2.0.0 from Play, WhatsApp signed in with the account's number): ask for a code → the WhatsApp message shows «Autofill» → tap → the app comes forward and signs in. If it shows «copy code» instead: `adb logcat -s ClubWaOtp` names Meta's reason on some devices, and `autofill.hashes` shows whether the phone's hash is in the template.

## Proposals awaiting a decision

1. **One-tap or zero-tap.** Built: one-tap default, zero-tap as a flag value. **I recommend `one_tap` for launch**, then `zero_tap` after it has been seen working: zero-tap is the better experience (the member never leaves the app) but it needs the owner's acceptance of Meta's zero-tap terms, and Meta's own advice for zero-tap is not to make WhatsApp the default code channel — here it is the only one.
2. **Hub-sent codes** (password reset on WhatsApp, legacy sign-up) stay copy-code: the hub asks the server for them in its own request, which carries no handshake. Passing the signal needs a hub plugin change.
3. **Action codes** (persona change, account deletion) stay copy-code. Two lines would add them; held back because their screens were not in this item's scope.
4. **Dashboard:** the mode and the hashes are in the admin API only; a small line on the WhatsApp page would save reading JSON.
5. **A phone with both the store app and the preview app:** if both did a handshake within 10 minutes, Meta falls back to copy code (their rule). Affects testers only; listed so nobody chases it as a bug.

## Checks run

- Server: `tsc` clean. `m365.wa-autofill.test.ts` 8/8 — switch off = today (Meta is not even asked about the new template); one-tap only after a handshake, same payload; unapproved / missing / other-language template → copy code; zero-tap chain; hash noted once, code never; the signal survives body parsing and awaits and does not leak between parallel requests; the whole road through the real `/api/auth/quick/start` and `/api/auth/phone/resend`.
- Server full suite: 1190 tests, 1189 pass. The one failure is `the catalog is the app's own wording, key for key in both languages` — the string tables changed (mine and siblings') and `npm run strings` is the integration session's.
- App: `eslint` clean on my five files. `tsc` clean on my files; 2 errors in `src/lib/contactActions.ts` (a sibling's file, mid-edit, missing `directory.notify.*` strings) — not mine, not touched.
- Autolinking resolves `club-wa-otp` for Android and not for iOS.

## Not verified

- **The Kotlin was never compiled** (no prebuild / gradle in this session). Before the store build: `expo prebuild` + a debug and a **release** build (R8 on) must pass, and the app must launch.
- **No real device, no approved template**: the handshake, the «Autofill» tap, `WaOtpActivity` bringing the app forward (`Theme.NoDisplay` trampoline), and the zero-tap broadcast have never run. A real-device test with an approved template is still needed.
- **Play App Signing hashes** — not derived (see above).
- Whether Meta accepts the **same package twice** in `supported_apps` (two keys of one app). The docs say «pairs… for up to 5 apps» and do not forbid it. If refused: keep the current Play key, then check on an older install which key it reports.
- Which certificate WhatsApp reads on a **rotated-key install** (current or original). Listing both Play hashes covers either.
- The Meta SDK's behaviour after **2027-01-31**.
