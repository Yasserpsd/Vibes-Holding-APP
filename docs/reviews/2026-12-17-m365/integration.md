# M365 «الإصدار 2.0.0» — integration · session `m365-integration` (2026-12-17)

The twelve sessions' work was combined on one checkout, checked, run on the Android emulator and committed.
Nothing was pushed, built on EAS, published over the air, deployed or changed on any live system.

## 1. In short

- Commit: `16c7685` «M365: version 2.0.0 — the approved list, built and combined» (148 files). Not pushed.
- The committed tree alone typechecks: exported with `git checkout-index` to a temporary folder, `tsc --noEmit` exit 0
  for server, app and admin.

- Everything compiles, lints and passes its tests together (numbers in section 3).
- A local Android debug build of 2.0.0 was installed on the emulator and walked by hand against a local mock API; the
  ten-step pre-build smoke check passes (section 4).
- Every flag that changes behaviour stays OFF by default: `WA_CODE_AUTOFILL`, `PASSKEY_LOGIN`, `HQ_REMINDERS`,
  the Android gold icon (`ANDROID_GOLD_ICON=false`). The contracts notice line is empty. Meetings are 30 minutes with
  one reminder.
- iOS could not be built on this Windows machine. What only the EAS build or a real iPhone can prove is in section 6.

## 2. Two owner decisions applied during integration

### 2.1 «شركاء النجاح» never twice

The owner wrote to this session (2026-12-17): «اتاكد ان مفيش تكرار لشركاء النجاح ميظهرش مرتين ابدا طلاما ظهر فوق خلاص
نشيله من تحت». This closes proposal 2 of `m365-home.md`, which had been kept in its conservative form (the neutral
home repeated the programme: a tile under the film and the gold card in the services block).

Built: `app/src/app/(tabs)/index.tsx` — any programme that has a door under the persona film (`filmDoors`) is left out
of the services block lower down, both as the gold card and as a tile, for every persona.

Seen on the emulator after the change (text of the whole home, top to bottom):

| Home | «شركاء النجاح» appears |
| --- | --- |
| neutral, member | once (the tile under the film); the services block opens on its four tiles (`18-home-neutral-services-no-repeat-ar.jpg`) |
| entrepreneur, member | once (the gold door under the film) |
| investor, member | not on the first screenful at all; its door is «بنك المشاريع» |

The «خدمات النادي» page (a different screen) still lists the programme once, as before.

### 2.2 The workshop ad popup no longer rises over the home

The owner cancelled it on 2026-12-17 (on a screenshot of the popup: «لأ ألغي دي»; asked which part: «نافذة الإعلان
نفسها»). No session had removed it, and the smoke check still met it («ورشة العمل» in its closed-popups note). Built,
the smallest form: the home no longer mounts `WorkshopAdPopup`. The event stays in the agenda with its booking, the
calendar button and the Hijri date. **Left for a follow-up, no build needed:** the server still computes the ad
payload (`server/src/agenda/ad.ts`) and the dashboard still shows its controls; `WorkshopAd.tsx` stays in the tree
unused by the home. If this reading of the decision is wrong, it is one import and one line to put back. Seen: the last smoke run's
closed-popups note lists only «تعرّف علينا أكثر».

## 3. Static and native checks — real results

| Check | Result |
| --- | --- |
| `npm run strings` (server) | PASS after one fix — `catalog.ts: 2270 strings, 98 groups`; `ar.json` and `en.json` hold the same 2270 keys |
| Server tests `npm test` | **1191 tests, 1191 pass, 0 fail** (run again after the last edit: same) |
| Server `tsc --noEmit` | exit 0 (after the last edit) |
| App `tsc --noEmit` | exit 0 (after the last edit) |
| App `expo lint` (full) | exit 0 (after the last edit) |
| `app/scripts/m365-calendar-hijri.test.mjs` | 8/8 |
| `app/scripts/m365-contact-meet.test.mjs` | 5/5 |
| `app/scripts/m365-native-shell.test.mjs` | 7/7 |
| Admin `npm run build` (tsc + vite) | exit 0 |
| Admin `npm run i18n:check` | 21 strings without English — all in `FilmField.tsx` (13), `sections/Affiliates.tsx` (4), `sections/HomeVideos.tsx` (4): M364 files already in HEAD, none from M365. Not fixed (follow-up) |
| `npm ci --dry-run --include=dev` (app) | exit 0 |
| `npx expo config --type public`, test | «Investors Club (تجريبي)», 2.0.0, `com.vcmem.investorsclub.preview`, `webcredentials:api-test.vibesholdingsa.com` |
| same, `APP_ENV=production` | «Investors Club», 2.0.0, `com.vcmem.investorsclub`, `webcredentials:api.vibesholdingsa.com` |
| `expo prebuild --platform android --no-install --clean` | exit 0 |
| `:app:assembleDebug` | BUILD SUCCESSFUL (2m12s). Compiled: `:club-wa-otp` (with Meta's OTP SDK), `:react-native-passkey`, `:expo-alternate-app-icons`, `:expo-quick-actions`; expo-task-manager linked |
| `:app:lintVitalRelease :app:assembleRelease --offline` | **FAILED once**: `:react-native-passkey:generateReleaseLintModel` could not find `kotlin-stdlib-jdk7-1.9.0.jar` in the offline cache (a cache gap on this machine, not code) |
| same, online | BUILD SUCCESSFUL (2m51s), R8 ran, `app-release.apk` 38.8 MB. The `--offline` run was not repeated after the cache filled. The release APK was **not** installed or run |
| Merged release manifest | `.MainActivity` holds MAIN/LAUNCHER and the `/go` App Links with `autoVerify`; **no `<activity-alias>`** (gold icon off); `WaOtpActivity`, `WaOtpReceiver`, `WaOtpErrorReceiver` and the `<queries>` for `com.whatsapp` / `com.whatsapp.w4b` are present |
| New entry `app/index.ts` | Metro: `Android Bundled … index.ts (1951 modules)`; the app starts from it |
| Plugin order | `withAndroidIconAliasLauncherOnly` → `expo-alternate-app-icons` → `withQuickActionIcons`; `expo-quick-actions`' own config plugin is not in the list |

Review of the whole diff against CLAUDE.md (about 11,000 added lines, 68 new files): no «مجاني» in any member-facing
string, no «كريديت» / «الصفقات», brand name as ruled, no hyphen between two numbers in copy, formal Arabic, no Paymob
or web-price link, no secret (only mock passwords inside tests). New native calls are guarded (`nativeShell.ts`,
`contactActions.ts`, `waAutofill.ts`, `passkey.ts`, `api/files.ts`). `/api/*` answers `no-store` through the global
hook and `/go/project/:id` sets its own. New API fields are additive.

## 4. Emulator — what was SEEN on screen

Rig: emulator `Medium_Phone_API_36.1`, the local debug APK `com.vcmem.investorsclub.preview` 2.0.0, Metro, the local
mock API (`npm run smoke -- --server`, mock hub, WhatsApp stand-in) and a fixture Projects Bank feed with six projects.
Six accounts were seeded: entrepreneur / neutral / investor × member / non-member. Screenshots: `screens/`.

Pre-build smoke check `npm run smoke`: **PASSED, 10 of 10** on the final tree (three runs in all). The first run failed at
step 9 «guest ticket»: the new «أضف إلى التقويم» button pushes the guest form's send button below the fold and the
script waited for that button without scrolling. The app was right; the script's wait was fixed (one attempt) and the
second run passed. The third run, after the popup of section 2.2 was unmounted, passed again and its closed-popups
note no longer lists «ورشة العمل».

By hand:

- **Fresh install → tour → gate.** English (device language) and Arabic: four screens, the swipe follows the reading
  direction, «تخطي» / "Get started" lands on the gate, Android Back steps one page back. The gate is unchanged with
  the passkey flag off. (`01`–`06`)
- **Sign-in by number + WhatsApp code** works; the server sent the old template `club_login_code` (autofill off).
- **Home, item (20) and (21), six cases** with a persona film set. Entrepreneur: film → gold «شركاء النجاح» → gold
  «انشر تطبيقك بدون رسوم», neither repeated lower. Neutral: film → two tiles side by side («شركاء النجاح», «بنك
  المشاريع»), each with its gold button. Investor: film → one wide picture with «بنك المشاريع». Member: no benefits row
  and no benefits block. Non-member: the subscribe card, then the slim row «مزايا العضوية ←», and the full block at
  the bottom above the HQ / about links. (`10`–`18`, `60`, `61`)
- **Account tab:** «ملفاتي» and «أوقات تواجدي» rows; no «أيقونة التطبيق» row on Android (correct, off); footer
  «الإصدار 2.0.0». (`12`)
- **Project page:** «مشاركة المشروع» opens the system share sheet with the project name and the `/go/project/<id>`
  link; «ملاحظاتي» typed with the keyboard up — the box stays above the keys, «حُفظت», the privacy line shows on
  focus; the server gives the note back to its writer only. (`20`–`22`, `62`)
- **Share landing `/go/project/9401`** on the local server: a chat-app preview gets 200, `no-store`, and only the
  project name in title and og tags — none of the founder's e-mail, phone, website or company; Android → Play Store,
  iPhone → App Store.
- **Agenda:** the Hijri line under the date on the list and on the event («14 رجب 1448 هـ» for 23 December 2026);
  «أضف إلى التقويم» opened the phone calendar's new-event screen with the right title, day and hours. Cancelled, not
  saved. (`23`, `24`, `66`)
- **HQ:** Hijri under the chosen day on the booking screen, on the pass and in «زياراتي»; «أضف إلى التقويم» there.
  (`26`–`28`, `67`)
- **«ملفاتي»:** empty state, kind sheet, upload of a PDF, rename with the keyboard up, open (hands the file to the
  in-app browser), delete with its confirmation — the list is empty again. (`30`–`33`, `37`)
- **Form attachment:** on «شركاء النجاح» step 4, «اختر من ملفاتي» lists the library file and attaches it
  (`POST /api/me/files/<id>/attach` answered). The form was not submitted. (`34`–`36`)
- **«نماذج العقود»:** no row on «خدمات النادي» while the list is empty; after one template was added on the mock the
  row and the page appear; the notice line is empty. (`40`, `65`)
- **«أوقات تواجدي»:** empty state, the «choose a day» notice, a window Sunday–Thursday 10:00–13:00 saved, the device
  time zone line. (`41`–`43`, `64`)
- **«اقترح موعد»:** the requester offered three times; the other member saw them, picked one; both sides show «مؤكد»,
  the Hijri line and «مدة اللقاء 30 دقيقة»; the pick handed a 30-minute event to the phone calendar (cancelled, not
  saved). This screen is under the screenshot shield (`useScreenShield`), so it has no picture — it was read from the
  screen's text. (`44` shows the button on the requests page)
- **Quick actions:** a long press on the icon shows «بنك المشاريع», «المستشار», «بطاقة العضوية» with their gold
  icons; each opens its screen. (`50`, `51`)
- **English and light mode:** home, project, files, availability, contracts, agenda and HQ booking read correctly in
  English light; the home in Arabic light. Arabic dark is the default of every other picture. (`60`–`67`)

## 5. What integration changed (beyond combining)

1. `app/src/i18n/strings/groups.json` — the missing group label `files` (the strings sync refused without it).
2. `RenewalNotices.tsx` `ICONS` + `api/renewal.ts` — `hq_visit` (the HQ reminder's inbox trace had no icon).
3. `FirstOpenTour.tsx` — the tour holds the popup slot (`usePopupHold`), so the gate's quiet passkey look and any
   other self-opening popup wait for it. Order of the first open: tour → gate → (after sign-in) passkey offer → the
   launch popups, one at a time through `lib/popupGate`.
4. `(tabs)/index.tsx` — the owner's «never twice» rule (section 2.1).
5. English wording, owner rule «مقر النادي = Venue»: `tour.club.body` ("…at the club's venue") and the three HQ
   reminder titles in `server/src/hq/reminders.ts` ("venue visit / venue booking"); its test follows.
6. `api/files.ts` + `files.tsx` — the size keeps its unit inside an Arabic line («1 KB», was drawn «KB 1»), and the
   date leads the line (was drawn «17 2026 ديسمبر»). Seen on screen after the fix: «17 ديسمبر 2026 · 1 KB» (`32`).
7. `(tabs)/index.tsx` — the workshop ad popup is no longer mounted (section 2.2).
8. `scripts/smoke-check.mjs` step 9 — accepts the guest form by its two fields (section 4).
9. `app/.gitignore` — `/modules/*/android/build/` and `.gradle/`: a local Android build writes Gradle output inside
   the new native module's folder; it must reach neither git nor the EAS upload.

## 6. Not proven here

Only type-checked / unit-tested, **not seen on a device**:

- **WhatsApp code autofill (1).** Needs a real Android phone with WhatsApp and the approved template. On the emulator
  the flag is off; no handshake line appeared in the server log and none was looked for further.
- **Passkey sign-in (2).** Flag off; the emulator has no passkey provider signed in. Needs the hub plugin 2.36.0, the
  association files live, and a real phone.
- **Notification buttons «قبول / اعتذار» (3).** No real push reached the emulator with those buttons.
- **HQ reminder (4)** and **meeting reminder**: server tests only; nothing was left running long enough to fire.
- **Typo-tolerant search (7):** server tests only; the app's search box was not exercised with misspellings.
- «ملاحظاتي» marker on the «أتابعها» list, the agenda ticket
  page, «رسائل الإدارة» with an `hq_visit` card.
- **Release APK**: built with R8, never installed.

Only the EAS build / a real iPhone can prove:

- the iOS build itself (pods for `react-native-passkey`, `expo-alternate-app-icons`, `expo-quick-actions`,
  `expo-task-manager`; the `Gold.appiconset`; `webcredentials:` entitlement);
- the gold app icon for annual members (iPhone only in 2.0.0) and the system's «icon changed» alert;
- Face ID passkey creation and sign-in, and Apple's CDN picking up `apple-app-site-association` with `webcredentials`;
- notification action buttons on the lock screen (the «unlock first» behaviour of «قبول»);
- Home-screen quick actions on iPhone;
- «أضف إلى التقويم» through the iOS event sheet, the share sheet, the document picker for «ملفاتي»;
- the App Links / Universal Links of `/go/project/<id>` on store-signed builds.

On a real Android phone from the Play build: autofill with the two Play signing hashes, quick actions on a non-Pixel
launcher, the launcher entry unchanged after updating from 1.5.0.

## 7. Owner steps on live systems — one list, in order

1. **Hub (vcmem.com):** upload `vibes-ai-assistant-2.36.0.zip` from the New Era folder (passkeys are kept at the hub).
2. **Push the server** («ارفع») **before** build 2.0.0 reaches a phone: the association files it serves carry
   `webcredentials` (iOS) and `get_login_creds` (Android); one push deploys test and production together.
3. **Railway variables** (all optional until the matching step is done; everything is off without them):
   - `PASSKEY_LOGIN=on`, `PASSKEY_RP_ID=api.vibesholdingsa.com` (test service: `api-test.vibesholdingsa.com`),
     optional `PASSKEY_ORIGINS`; `APP_LINK_ANDROID_EXTRA` for the preview signing key.
   - `HQ_REMINDERS=on` (optional `HQ_REMINDER_HOURS`, default `24,2`).
   - `WA_CODE_AUTOFILL=one_tap` — only after the Meta template below is Active.
4. **Meta (WABA 2096312831089874):** create the Authentication template `club_login_code_autofill` (Arabic + English,
   one-tap autofill, 10-minute expiry, security recommendation on) with the supported apps:
   `com.vcmem.investorsclub` + the **two Play App Signing hashes** (current and previous key) — not derived yet: take
   them from Play Console → App integrity → «Download certificate», then `node app/scripts/wa-signature-hash.mjs`, or
   read `autofill.hashes` from `GET /api/admin/whatsapp` after a Play install asks for a code;
   `com.vcmem.investorsclub.preview` + `zoldXd24eL/`.
5. **Dashboard content (no build):** tour pictures `tour.1`–`tour.4` (Arabic + English); home door pictures
   `home.door.partners`, `home.door.bank`, `home.door.investor-bank` (Arabic + English) — until then the tiles show
   the emblem stand-in; contract PDFs in «نماذج العقود» and, if wanted, its notice line.
6. **Before the store build:** `npm ci --dry-run --include=dev` and `npm run smoke` again; re-check Meta's OTP SDK
   version (the PendingIntent handshake is deprecated on 2027-01-31). `npm run ota` now covers runtimes 2.0.0 and 1.5.0.

## 8. Open proposals — the conservative version is what is built

**(1) WhatsApp autofill** — one-tap built, zero-tap is a flag value (recommended later) · hub-sent codes and action
codes (persona change, account deletion) stay copy-code · the mode and hashes show in the admin API only, no dashboard
line.

**(2) Passkey** — offered only right after a sign-in or sign-up (members already signed in find it in «إعدادات
الأمان»; proposal: offer it once to them too) · the gate looks for a passkey once per launch (alternative: button
only) · two gold buttons on the gate (face + WhatsApp code) · staff accounts may use it for the app only · an account
with the authenticator app on still types its code after the face (proposal: let the passkey satisfy it) · passwords
untouched.

**(3) Notification buttons / (8) meeting / (19) availability** — the request notification now says what accepting
does · «قبول» asks to unlock on iPhone, not on Android · meeting length 30 minutes, no place field · one reminder an
hour before · only the requester offers times (3 rounds, 3 offers a day) · calendar by one tap, no silent write · at
most four suggested times a day · no dashboard page for meetings · meeting pushes use kind `booking` (cannot be
silenced).

**(4) HQ reminder** — app notification + inbox trace only, off by default; a WhatsApp reminder would need a new
Utility template `club_hq_reminder`.

**(5) Quick actions / (15) gold icon** — Android gold icon off in 2.0.0 (moving the launcher entry can drop the icon
from members' home screens on update) · titles follow the app's language · gold icon look: champagne field, ink
emblem.

**(7) Search** — «هل تقصد: …» is sent by the server but not drawn in the app · growing the Gulf alias list from real
searches.

**(10) Tour** — no hidden replay · no language link on screen 1 · a member signed out at update time sees it once.

**(11) Share / (16) notes** — a phone without the app goes to the store and lands on the home after install (no
deferred deep link) · the preview image is the club logo, not the project cover · share is a button under «متابعة
المشروع» · the note marker shows on «أتابعها» only · backups keep a deleted note until snapshots rotate.

**(12) Calendar / (13) Hijri** — the calendar button shows before booking too · hand-picked days make one entry with
the days in its notes · no Hijri on the home events strip, the inbox, search or server messages.

**(17) Files** — the off-site backup mirrors `library/` and never deletes (privacy: exclude it or add a delete pass)
· copies attached to a request outlive a deleted account · no Excel · the advisor's attachment button does not offer
«اختر من ملفاتي» · limits 30 files, 25 MB each.

**(18) Contracts** — entry at the bottom of «خدمات النادي» · notice line empty (suggested text in
`m365-contracts.md`) · every signed-in account may download · PDF only · the viewer blocks screenshots.

**(20) Home** — closed: «شركاء النجاح» never twice (section 2.1) · still open: the investor's seed hides the Projects
Bank carousel lower down · doors show even when a persona has no film.

## 9. Follow-ups noticed, not fixed

- Left out of the commit on purpose: `docs/M150_TEST_RESULTS.md`, `server/scripts/m150-results.json` (not M365) and the
  untracked `data/` folder at the repo root (uploads written by local mock servers, 11 MB; it existed before this
  session, so it was not deleted).
- The cancelled workshop popup: stop the server payload and hide the dashboard controls (section 2.2).
- 21 dashboard strings without English in M364 files (section 3).
- 35 older English strings still say "HQ" / "headquarters" (owner rule: Venue), e.g. the booking chip "HQ visit" and
  `account.menu.hq`. Only M365's new strings were corrected.
- A dashboard error reads «ملف الملف غير صالح» when a contract's file link is not an uploaded document
  (`media/service.ts` label for `document`).
- The form's file hint reads out of order in Arabic («بحد أقصى — PDF أو … 25 ميجابايت»), an older string.
- A file renamed in «ملفاتي» shows its original file name once attached to a form.
- The wide investor door's stand-in emblem sits off-centre (gone once its picture is uploaded).
- From a debug build on a local API the share link uses the production host (correct for store builds).
- TalkBack under the tour and the small window between the workshop popup and the passkey offer were not examined.
- Dev-only: after Android Back finished the activity, the relaunch logged expo-image «MissingActivity» errors in the
  dev client. Not seen on a cold start.
