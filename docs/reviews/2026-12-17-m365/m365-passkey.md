# M365-2 — passkey sign-in (the face / the fingerprint as a full way in)

Session `m365-passkey`, 2026-12-17. Nothing committed, nothing deployed, nothing uploaded.

Updated the same day for the owner's decision relayed by the coordinating session: «خلي الدخول ببصمة الوش متاحة بدل
باسوورد يعني يقدر يسجل وشه ويدخل بيه ما يحتاج لا كود ولا اي شئ». What changed for it is in the next section.

## The owner's decision (2026-12-17) and how the build answers it

| Asked | Built |
|---|---|
| The face is a full sign-in method: registered once, then it alone signs in | Yes. A passkey sign-in ends in a full session: no number typed, no WhatsApp code, no password. |
| A clear primary button on the sign-in screen, «الدخول ببصمة الوجه» (Android: «الدخول بالبصمة») | The gate's FIRST button, gold, above the number field, in both shapes of the gate. An iPhone with a finger sensor and no face camera reads «الدخول بالبصمة» too. |
| With a discoverable passkey the number is not typed | Yes: the passkey is discoverable (resident key required); the server learns the account from the passkey itself. |
| Registration offered right after the first sign-in / sign-up, once, skippable | The offer «سجّل بصمة الوجه وادخل بها» now opens in the SAME launch as the sign-in or sign-up (about 2.5 s after the screen is free), with «لاحقًا». Once per account per phone. |
| Stays available from the account settings; the same place removes it | «إعدادات الأمان» → card «الدخول ببصمة الوجه»: «سجّل بصمة الوجه», the list, «إزالة», «إيقاف الدخول بالبصمة». |
| A synced passkey, so a new phone signs in with the face and no code | The passkey is created in the phone's own keychain (platform authenticator, resident key): iCloud Keychain / Google Password Manager sync it by themselves. The list shows «متزامن مع أجهزتك الأخرى» when the phone reports it. The server cannot force syncing; a phone whose owner switched keychain sync off keeps a one-phone passkey. |
| The WhatsApp code only when no passkey exists on the phone | Yes: the number field and its code stay below the button as that way in. |
| Never a code AFTER a passkey sign-in, M203 included | Yes, and pinned by a test — see below. |

### Passkey and the WhatsApp code of a new sign-in (`PHONE_CODE_MODE`)

- The M203 step is decided in `AuthService.signIn()` only when the caller hands it the app's bundle
  (`needsPhoneCode`). A passkey sign-in (`finishPasskeyLogin`) hands none, exactly like a WhatsApp-code sign-in:
  the assertion IS the proof, so the step is never opened and no message is sent.
- `off` / `on` / `strict` behave the same for a passkey: a session at once. `strict` only adds «older bundles
  are refused» for password and Apple/Google sign-ins (`refuseOldBundle`); the passkey path does not call it, and a
  binary that has the passkey module (2.0.0+) can draw the step anyway.
- New test: under `PHONE_CODE_MODE=strict` the password sign-in answers `phoneStep` and one WhatsApp code leaves;
  the passkey sign-in of the same account answers a token, no step, and not one more message.
- What a passkey does NOT waive: an account whose NUMBER was never proven. That is not a sign-in code but the M204 /
  M288 rule about the number itself (`phoneRequired`, the cover under `PHONE_PROOF_MANDATORY`), and it applies to
  every session however it began. In practice it does not meet passkey holders: a passkey is registered from inside
  a session, under `PHONE_PROOF_MANDATORY=strict` an unproven account cannot reach the passkey routes at all, and the
  app holds the offer back until the number is proven.
- Not waived either (my choice, see proposal 7): the authenticator-app step (M140 «حماية إضافية») of an account that
  switched it on itself.

## Verdict

**Ship it inside build 2.0.0 with the server switch OFF** (the default), then switch it on from Railway after a
real-device check. No second build is needed to turn it on.

- Switch off (today's state): every sign-in is exactly what it was. No passkey route answers, the app draws nothing.
- Switch on: the whole flow is in the code and passes its tests against a software authenticator and a real local hub.
- Not provable here: the native module on real phones (list at the end). That is why the switch stays off.

If the package breaks the 2.0.0 build: remove `react-native-passkey` from `app/package.json` and the
`webcredentials:` entry in `app/app.config.ts`. The JavaScript then finds no native module and stays silent; the
feature rides the next build with no other change.

## What was built

### Where the keys live (hard rule 2)

The member's passkey PUBLIC key lives at the hub, beside the account. The app server stores nothing about the
member: it issues the challenge, verifies the signature, then vouches to the hub — the same shape as the Google /
Apple sign-in.

### Hub plugin 2.36.0 (delivered to New Era, not uploaded)

- New table `vai_passkeys` (created by dbDelta on upload).
- Four trusted ops: `passkey_add`, `passkey_list`, `passkey_remove`, `passkey_login`.
- `passkey_login` is app-only, rate-limited, wants a verified account, and `check:1` answers the public key without
  linking anything. The real call links the new session exactly like `phone_login`.
- At most 10 passkeys per account. Account deletion (`wipe_contact`, the M216 dashboard delete) removes them.

### Server

- `PASSKEY_LOGIN` (default `off`). Ready = switch on AND the hub knows the op (probe cached 10 min).
  `/api/auth/config` then says `passkey: true`. Otherwise every passkey route answers 404 `passkey_off`.
- Routes (all `Cache-Control: no-store`, rate-limited by address):
  - `POST /api/auth/passkey/options`, `POST /api/auth/passkey/verify` — sign-in, no account named.
  - `GET /api/me/passkeys`, `POST /api/me/passkeys/options`, `POST /api/me/passkeys`, `DELETE /api/me/passkeys/:id|all`.
- A passkey sign-in ends in `AuthService.finishPasskeyLogin` = the same `gate()` + `signIn()` as a WhatsApp-code
  sign-in: same session machinery, same M264 device record, an account with an authenticator app still gets its step.
- Challenges: in memory, 5 minutes, single use, bound to the session that asked (registration).
- User verification is required on both ceremonies; attestation `none`; ES256 / RS256 only.
- Origins accepted: `https://<rpId>` (iOS) and `android:apk-key-hash:…` built from the SAME fingerprints the
  asset-links file serves (current Play key + previous key + `APP_LINK_ANDROID_EXTRA`).
- Association files (served by this server, `server/src/legal/deeplink.ts`), live regardless of the switch:
  - `apple-app-site-association` gains `webcredentials.apps` (both bundle ids, team `2A6QQ55CX3`).
  - `assetlinks.json` relation gains `delegate_permission/common.get_login_creds`.

### App

- `react-native-passkey` 3.7.1 (free, MIT, iOS 15+ / Android 9+). Never imported statically: `lib/passkey.ts` asks
  `NativeModules.Passkey` first and requires the package only when it is there, and only when the server says
  `passkey: true`.
- The gate (`welcome.tsx`): the first button, gold, above the number field — «الدخول ببصمة الوجه» on iPhone,
  «الدخول بالبصمة» on Android and on a Touch ID iPhone. Once per launch the gate also looks by itself, quietly: a
  phone that holds a passkey shows the system sheet; a phone that holds none shows nothing. A tap on a phone with no
  passkey says «ادخل برمز واتساب مرة واحدة، ثم سجّل بصمة الوجه». The WhatsApp field below it is untouched.
- One-time offer (`PasskeyOfferHost` at the root): right after a sign-in or a sign-up that did not use a passkey,
  «سجّل بصمة الوجه وادخل بها» with «سجّل بصمة الوجه» / «لاحقًا». Once per account per phone. It is a sequenced popup
  like the WhatsApp confirmation (M209): it never opens over another popup (a new account's intro film goes first, an
  unproven number goes first), follows once the screen is free, and marks the launch as used (M128).
- «إعدادات الأمان»: a card with the state on this phone, «سجّل بصمة الوجه», the account's passkeys (remove one, or
  «إيقاف الدخول بالبصمة» for all). The explanation opens on a tap of the ⓘ icon.
- After a removal the app tells the phone's keychain which passkeys are still accepted (WebAuthn Signal API), so a
  removed one stops being offered on systems that support it.

## Files touched

New (mine only):

- `server/src/auth/passkeys.ts`, `server/src/auth/passkeyRoutes.ts`
- `server/src/auth/softAuthenticator.ts` (test fixture), `server/src/m365.passkey.test.ts` (10 tests)
- `app/src/lib/passkey.ts`
- `app/src/components/PasskeyEntry.tsx`, `PasskeyOffer.tsx`, `PasskeyCard.tsx`

Existing files — my lines only, all marked `M365-2`:

| File | Lines added |
|---|---|
| `server/src/app.ts` (shared) | import of `PasskeyService` + `androidFingerprints`; one `const passkeys = new PasskeyService({…})`; `passkeys` in the `authRoutes` options |
| `server/src/config.ts` | `PASSKEY_LOGIN`, `PASSKEY_RP_ID`, `PASSKEY_ORIGINS` + comment |
| `server/src/auth/routes.ts` | option `passkeys?`; `passkey:` in `/api/auth/config`; registers `passkeyRoutes` at the end |
| `server/src/auth/service.ts` | `finishPasskeyLogin()` |
| `server/src/hub/types.ts` | four ops in `HubOp`, type `HubPasskey`, four optional answer fields |
| `server/src/hub/mock.ts` | the four ops, `passkeyOps` switch (old-hub simulation), passkeys dropped on delete |
| `server/src/legal/deeplink.ts` | `get_login_creds` relation, `webcredentials`, export `androidFingerprints()` |
| `server/src/errorEnglish.ts` | five English twins under the M264 block |
| `server/package.json` + lock | `@simplewebauthn/server ^14.2.1` |
| `app/app.config.ts` (shared) | ONE line changed: `associatedDomains` gains `webcredentials:${LINK_HOST}` (+ 2 comment lines) |
| `app/package.json` + lock (shared) | `react-native-passkey ^3.7.1` |
| `app/src/api/auth.ts` | `AuthConfig.passkey?`, types `PasskeyItem/PasskeyList/PasskeyStep`, six `authApi` methods |
| `app/src/app/welcome.tsx` | 1 import, 1 state line, `<PasskeyEntry …/>` + its notice line at the top of the actions |
| `app/src/app/security.tsx` | 1 import + one card block above the password form |
| `app/src/app/_layout.tsx` | 1 import + `<PasskeyOfferHost />` after `<WhatsappGateHost />` |
| `app/src/i18n/strings/ar.json`, `en.json` (shared) | 34 keys each: 5 × `quick.passkey*` after `quick.withPassword`, 29 × `security.passkey*` after `security.extraOpen` |

Not touched: `auth/phone.tsx` (wa-autofill's zone), `docs/PROJECT_BRIEF.md`, admin, design tokens. No new string
group (both prefixes already exist in `groups.json`). `npm run strings` not run.

Outside the repo:

- `C:\Projects\vibes-test-rig\work\hub\vibes-ai-assistant\` is now 2.36.0; `work\orig-2352\` keeps the untouched 2.35.2;
  `work\v2360-edits.mjs` replays the edit. New rig checks: `wp-test\m365-passkey-check.mjs`, `m365-upgrade.mjs`,
  `m365-api.mjs`, `m365-run.sh`, `run-local-api-live-3029.mjs`. Version expectation `2.35.2` → `2.36.0` in six older
  rig checks and in `tools\verify-and-package.ps1`.
- New Era: folder renamed to «1- بلجن المساعد 2.36.0 (vcmem ثم باقي المواقع)»; holds `vibes-ai-assistant-2.36.0.zip`
  + «اقرأني-2.36.0.md»; the 2.35.2 zip and its readme moved into «نسخة سابقة 2.35.2 (للرجوع فقط)».

## New packages / native / config

- Server: `@simplewebauthn/server` (free, MIT). Pure JS.
- App: `react-native-passkey` — **native**, autolinked, no config plugin, no manifest or plist change of its own.
  Android pulls `androidx.credentials:credentials:1.6.0` + `credentials-play-services-auth:1.6.0` (Google Maven).
  It is a classic bridge module (not a TurboModule): on RN 0.88 it runs through the interop layer.
- iOS entitlement: `webcredentials:<api host>` added to Associated Domains — the capability the app already has for
  `applinks:` (M312), so no new capability on the App ID.
- Integration: run `npm ci --dry-run --include=dev` in `app/` before the build (lock file changed by several sessions).

## Env vars (Railway)

| Name | Default | Meaning |
|---|---|---|
| `PASSKEY_LOGIN` | `off` | `on` opens the feature (also needs hub 2.36.0) |
| `PASSKEY_RP_ID` | host of `PUBLIC_URL` | **set it explicitly**: `api.vibesholdingsa.com` on production, `api-test.vibesholdingsa.com` on test. `PUBLIC_URL` falls back to the `up.railway.app` domain where it is not set, and that would not match the app's entitlement. |
| `PASSKEY_ORIGINS` | empty | extra allowed origins, comma-separated (only for a local debug build's key hash) |

Existing `APP_LINK_ANDROID_EXTRA` (test server): the `.preview` package's signing fingerprint must be in it for a
preview Android build to use passkeys.

## Migrations

Hub only: table `vai_passkeys`, created by the plugin on upload (`DB_VERSION` 2.36.0). Nothing in PostgreSQL.

## Owner steps on live systems, in order

1. Push the server (with the rest of M365). The association files then carry `webcredentials` / `get_login_creds`.
   This must be live BEFORE build 2.0.0 is installed on a phone (Apple and Google read the files at install time).
2. Upload `vibes-ai-assistant-2.36.0.zip` to vcmem.com (steps in «اقرأني-2.36.0.md»). Changes nothing for members.
3. Build 2.0.0 as planned.
4. On the TEST server set `PASSKEY_RP_ID=api-test.vibesholdingsa.com` and `PASSKEY_LOGIN=on`; try a preview build
   (needs step 2 on the hub the test server talks to).
5. With the store build on TestFlight / internal track: on PRODUCTION set `PASSKEY_RP_ID=api.vibesholdingsa.com` and
   `PASSKEY_LOGIN=on`, run the device checklist below, and set it back to `off` if anything fails. Switching off is
   instant and loses nothing (keys stay at the hub).

## Checks run

- Server typecheck: clean.
- `src/m365.passkey.test.ts`: 11/11 (the M203 step under `strict`, see above; off by default; old hub stays off; association files; enable → sign out →
  sign in with no WhatsApp code; replay / cross-step / counter; wrong origin / no user verification / unknown key /
  foreign session; Android key-hash origins for both Play keys; list / remove / all; M216 delete; rate limit).
- Full server suite: 1190 of 1191 pass. The one failure is «the catalog is the app's own wording» = «run npm run
  strings» — expected until integration runs it (my 34 keys and the siblings' keys).
- App: `tsc --noEmit` clean; `expo lint` clean (exit 0); `expo config --type introspect` shows the entitlement.
- Rig, real WordPress + MariaDB: hub regression unchanged from the 2.35.2 baseline (phase B 134/138 and m205 46/47 are
  the same known baseline failures); `m365-passkey-check` 63/63; upgrade through WordPress' own upgrader from the
  owner's 2.35.2 zip 11/11; our API in live-hub mode against the rig plugin 18/18; PHP lint + static check clean.
- The delivered zip was re-extracted and compared with the tested tree: identical.

## Proposals awaiting a decision (the conservative version is what is built)

1. **Who is offered it.** Built, as the decision words it: right after a sign-in or a sign-up. Members already
   signed in when they update to 2.0.0 never pass a sign-in, so they never see the offer (they find the card in
   «إعدادات الأمان»). Proposal: also offer it once to them — they are most of the club on day one.
2. **The gate's own look.** Built: once per launch, quiet, never after a sign-out in the same launch. Proposal if the
   owner finds a sheet at launch too eager: keep only the button.
3. **Two gold buttons on the gate.** Built: the face button is primary as decided, and «المتابعة برمز واتساب» under
   the number field stays gold as it was (it is the only way in for a phone without a passkey, which is everybody on
   day one). Proposal if the owner wants one gold button only: choose which of the two becomes an outline.
4. **Admin accounts.** Built: staff accounts may use a passkey for the APP, as with the WhatsApp code since hub
   2.35.2. The dashboard login is untouched (e-mail code + authenticator).
5. **First-open tour (M365-10).** On a brand-new install whose keychain already synced a passkey, the system sheet
   can rise over the tour. One line in the tour (`usePopupHold(show)` from `lib/popupGate`) makes the gate wait for
   it; I did not edit the sibling's file.
6. **Sign-in notice.** A passkey sign-in writes the same hub system note as a code sign-in and is listed in
   «الجلسات المسجلة». No WhatsApp message is sent about it (none is sent for a code sign-in either).

7. **Authenticator app (M140).** Built: an account that switched «حماية إضافية» on still types its authenticator
   code after the face (the member's own opt-in; the decision named the WhatsApp code and the password). Proposal:
   let a passkey satisfy it too — a passkey behind the face is already two factors, and «ما يحتاج لا كود ولا اي شئ»
   reads that way. One line in `finishPasskeyLogin`.
8. **The password itself.** Built: nothing about passwords changed — «الدخول بالبريد أو كلمة المرور» stays on the
   gate and the password form stays in «إعدادات الأمان». Number-only and Apple / Google accounts (which never knew a
   password) can register the face like anyone. Proposal for later: none needed now.

## Limits worth knowing

- The passkey is tied to the API host (`api.vibesholdingsa.com`). If that host ever changes, existing passkeys stop
  working; the WhatsApp code still does.
- Challenges are in the server's memory: a restart inside the 5 minutes means «حاول مرة أخرى». One server process
  is assumed (as for the other code steps).
- Removing a passkey at the club cannot erase it from every keychain: the app asks the system to drop it (newer iOS
  and Android versions only); elsewhere it stays listed on the phone and simply no longer signs in.
- An account with an authenticator app still types its code after the passkey (shared path, not separately tested;
  proposal 7).
- Passkeys need a screen lock. A phone without one gets the system's own refusal; the WhatsApp code remains.

## What only a real device can prove

1. The native module compiles and links on RN 0.88.1 / Expo SDK 58 (iOS pod, Android gradle, release + R8), and
   `NativeModules.Passkey` is visible through the interop layer. If it is not, the app silently shows nothing.
2. iOS: Apple's CDN has picked up `webcredentials` for the host, and Face ID creates and uses the passkey.
3. Android: Credential Manager accepts the app for the host (`get_login_creds` + the Play-signed fingerprint), and
   the origin it reports is the `android:apk-key-hash:` the server expects.
4. The quiet look: nothing on a phone without a passkey, the sheet on a phone with one (iOS 16+ and Android).
5. A second phone on the same iCloud / Google account signs in with the synced passkey and no WhatsApp code.
6. Removal: the passkey leaves the keychain list where the system supports the signal.
7. The answers' exact JSON from both systems pass the server's schema (the software authenticator follows the
   standard; the server also accepts classic base64 and a missing `rawId`).

Device checklist for step 5: sign in by code → the offer opens → «سجّل بصمة الوجه» → sign out → the sheet rises (or
tap the gold button) → in, with no code. Then «إعدادات الأمان» → «إزالة» → sign out → the button says the face is
not registered → code sign-in still works. On a second phone of the same iCloud / Google account: fresh install →
the sheet rises at the gate → in, with no code.
