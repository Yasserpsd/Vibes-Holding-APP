# M365 «الإصدار 2.0.0» — integration · session `m365-integration` (2026-12-17)

The twelve sessions' work was combined on one checkout, checked, run on the Android emulator and committed.
Nothing was pushed, built on EAS, published over the air, deployed or changed on any live system.

## 1. In short

- Commit: `16c7685` «M365: version 2.0.0 — the approved list, built and combined» (148 files). Not pushed.
- Second round (owner decisions of 2026-12-17, section 10): commit `8140883`. Not pushed.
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
calendar button and the Hijri date. **Finished in the second round (section 10.4):** the server answers «no ad», the component and its strings are gone. Seen: the last smoke run's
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

**No longer open (decided by the owner on 2026-12-17, built — section 10):** every passkey proposal, the Android gold
icon, the workshop popup, the neutral home.

**(1) WhatsApp autofill** — one-tap built, zero-tap is a flag value (recommended later) · hub-sent codes and action
codes (persona change, account deletion) stay copy-code · the mode and hashes show in the admin API only, no dashboard
line.

**(2) Passkey** — DECIDED and built (sections 10.3, 10.6, 10.7): the face alone is enough for an account with «حماية
إضافية» · the gate button shows only on a phone where the face sign-in is on · the offer is made once to members
already signed in. Unchanged: staff accounts may use it for the app only (not the dashboard) · passwords untouched.

**(3) Notification buttons / (8) meeting / (19) availability** — the request notification now says what accepting
does · «قبول» asks to unlock on iPhone, not on Android · meeting length 30 minutes, no place field · one reminder an
hour before · only the requester offers times (3 rounds, 3 offers a day) · calendar by one tap, no silent write · at
most four suggested times a day · no dashboard page for meetings · meeting pushes use kind `booking` (cannot be
silenced).

**(4) HQ reminder** — app notification + inbox trace only, off by default; a WhatsApp reminder would need a new
Utility template `club_hq_reminder`.

**(5) Quick actions / (15) gold icon** — Android gold icon: DECIDED off in 2.0.0, iPhone only (section 10.5) · titles follow the app's language · gold icon look: champagne field, ink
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
- 21 dashboard strings without English in M364 files (section 3).
- A dashboard error reads «ملف الملف غير صالح» when a contract's file link is not an uploaded document
  (`media/service.ts` label for `document`).
- The form's file hint reads out of order in Arabic («بحد أقصى — PDF أو … 25 ميجابايت»), an older string.
- A file renamed in «ملفاتي» shows its original file name once attached to a form.
- The wide investor door's stand-in emblem sits off-centre (gone once its picture is uploaded).
- From a debug build on a local API the share link uses the production host (correct for store builds).
- TalkBack under the tour and the small window between the workshop popup and the passkey offer were not examined.
- Dev-only: after Android Back finished the activity, the relaunch logged expo-image «MissingActivity» errors in the
  dev client. Not seen on a cold start.

## 10. Second round — the owner's decisions of 2026-12-17, built after `2041908`

Seven decisions relayed by the coordinating session and one request the owner wrote to this session directly. All are
built, tested and seen where the emulator can show them. Nothing was pushed or changed on a live system.

### 10.1 Film first (the owner's first priority) — DECIDED, proven

«عايز ضروري ترجع الفيديو اهم شئ عندي اول شئ يكون الفيديو اللي بعتناه امبارح يكون اول شئ».

The home's order, from `app/src/app/(tabs)/index.tsx`, the same for every persona, member or not:

1. search button, club emblem, slogan, the persona's welcome line (the hero);
2. `AffiliateHomeCard` — only for an approved affiliate (it is from M194, not M365; every other account has nothing here);
3. **the persona film** (`HomeTopVideo`, plays in place);
4. the doors under the film (`HomeFilmDoors`);
5. the next visit card, the satisfaction card, the unlock follow-up, «أكمل تجربتك في النادي», the photo step;
6. the membership card, the door tiles, the news, then the server-ordered sections (sections grid, Projects Bank,
   services, partners, videos…) and the footer links.

Nothing M365 added sits above the film. Nothing opens over it at launch for a returning member: the workshop popup is
cancelled (10.4), the tour is for new installs only, and the passkey offer waits 12 seconds after a restored session
and never opens while the film is playing (10.7).

The production `/api/home` was read (read-only): it serves the three films in Arabic and English. TEST and the local
server had none, so the three production values were set on the LOCAL mock server only. Production and TEST were not
touched.

Seen on the emulator, top of the home with the film as the first block:

| Home | Screenshot |
| --- | --- |
| neutral, member | `70-home-neutral-member-film-first-ar.jpg`; playing in place: `71-home-neutral-film-playing-ar.jpg` |
| neutral, non-member | `73-home-neutral-visitor-film-first-ar.jpg` |
| entrepreneur, member | `74-home-entrepreneur-member-film-first-ar.jpg` |
| investor, member | `75-home-investor-member-film-first-ar.jpg`, English `78-home-investor-member-film-first-en.jpg` |
| entrepreneur, non-member | `81-home-entrepreneur-visitor-film-first-ar.jpg` |
| investor, non-member | `82-home-investor-visitor-film-first-ar.jpg` |

On a cold relaunch as a returning member the only thing that rose was Android's own notification-permission dialog
(the system's, asked until answered; older than M365). No app popup opened over the film.

### 10.2 Neutral home: «شركاء النجاح» once — DECIDED, seen

The programme shows once, as the picture tile under the film; the gold card is gone from the neutral's services block.
Seen for the neutral member and the neutral non-member: one mention of «شركاء النجاح» on the whole home, and the
services block opens on four tiles — «اصنع ملتقاك», «حقوق تشغيل نادي المستثمرين», «تصميم Pitch Deck», «انشر تطبيقك على
Android و iOS» — then «اضغط للمزيد — باقي الخدمات» (`72-home-neutral-member-services-ar.jpg`). The server's home-doors
test pins only the doors, so no test needed changing.

### 10.3 The face is enough for «حماية إضافية» — DECIDED, built on the server

«نعم ولو مفيش بصمة يقدر يستخدم التطبيق». `finishPasskeyLogin` (`server/src/auth/service.ts`) issues the session
directly after a verified passkey; the WhatsApp code, the password, Apple and Google still stop at the authenticator
code. The session is not marked as authenticator-verified, so a passkey alone still does not open the dashboard.
Server test: «with «حماية إضافية» on, the face is enough — the password and the WhatsApp code still stop at the
authenticator» (`m365.passkey.test.ts`, 12 of 12). The security card's explanation now says exactly that in Arabic
and English (`security.totpExplain`).

### 10.4 The workshop ad popup is cancelled — DECIDED, finished

- App: `WorkshopAd.tsx` deleted, its strings and string group removed, its smoke-check entry removed.
- Server: `GET /api/workshop-ad` stays (released binaries call it) and always answers `{ "ad": null }`; nothing is
  computed any more. Test in `m176.test.ts` (Arabic and English → no ad). The stored setting is left as it is.
- Dashboard: it had no controls for this popup (searched `admin/src`), so nothing to hide.
- The event itself stays in the agenda with booking, the calendar button and the Hijri date.

What members see:

| When | Released app (1.5.0 and older) | 2.0.0 |
| --- | --- | --- |
| today, before the push | the popup can still rise (the live server still sends it) | — |
| after the push (server deployed) | no popup: the server answers «no ad» | no popup |
| after build 2.0.0 | — | the popup does not exist in the app |

The other popups still open: the smoke check on the final tree met and closed «تعرّف علينا أكثر» (the intro film popup) and no workshop ad; the tour (smoke step 1), the language chooser and the sign-out dialog opened as before.

### 10.5 Android gold icon stays off in 2.0.0 — DECIDED, no code change

iPhone only. `ANDROID_GOLD_ICON=false`; `MainActivity` is still the launcher entry in the merged manifest of the
local build. Turning it on later needs an upgrade test first: install the live 1.5.0 store APK, put its icon on the
home screen, update to the new build, and check the icon is still there.

### 10.6 The gate's face button only where it is on — DECIDED, built

«خلي الزر يختفي عند اللي ما فعّلهاش». The button shows only when this phone carries a local mark that the face sign-in
is on here. The mark is set when a passkey is registered on this phone and after any successful passkey sign-in (the
quiet look included); it is cleared when the member removes it or turns it off, and when a tap finds no usable
passkey. The quiet look once per launch is kept, so a member who reinstalled is still recognised and gets the mark
back.

Where the mark lives: a small file in the app's own sandbox (`passkey-gate.v1`), like the tour's «seen» file — not
the device key store, because on iPhone the key store survives a reinstall and would show the button on a phone whose
app was removed. The «ادخل برمز واتساب مرة واحدة…» message is kept: it is still reachable when a marked phone's tap
finds no passkey.

Rules in `app/src/lib/passkeyRules.ts`, tested by `app/scripts/m365-passkey-rules.test.mjs` (6 of 6). Seen on the
emulator: the gate shows no face button (the flag is off and no mark exists). The marked case needs a real device
with the flag on (section 6).

### 10.7 The face offer once to members already signed in — DECIDED, built

«اعرض البصمة مرة واحدة على الأعضاء المسجّلين دخول حاليًا». Same `PasskeyOfferHost`, same once-per-account-per-phone
mark, now also for a session restored at launch. It opens only when: the server says `passkey: true` and the native
module exists, the account is signed in (never a guest), the number is proven, the member is on the tabs, no other
popup is up or held, and the film is not playing. Delay: 2.5 seconds after a sign-in, 12 seconds after a restored
session — the home and the film show first. Same rule test (10.6). With this, no passkey proposal is left open.

### 10.8 «Venue», never «Headquarters» — owner rule, swept

Every English text a member or a dashboard user reads now says Venue / Club Venue. Identifiers, routes, file names,
environment variables and test labels were not renamed; Arabic was not touched.

- App `en.json`: **35 keys** (table below — the list to override on the live app without a build).
- Dashboard `admin/src/i18n/en.json`: **14 strings** (table below).
- Server English texts: **66 lines** in `advisor/intents.ts`, `agenda/nudges.ts`, `companion/tips.ts`,
  `content/en/{about,forms,guide,home,hq,membership,services,videos}.ts`, `hq/service.ts`, `push/service.ts`,
  `renewal/service.ts`, `renewal/year.ts`, `requests/model.ts`, `requests/routes.ts`, `legal/pages.ts`. They go
  live with the push.
- From the first round: `tour.club.body` and the three reminder texts in `server/src/hq/reminders.ts`.
- `npm run strings` rerun: 2268 strings, 97 groups. Test expectations updated in `content.test.ts`, `m138.test.ts`,
  `m291.founder.test.ts`.
- Seen in English on the emulator: «Club venue and my visits» fits on one line in the account menu
  (`79-account-venue-label-en.jpg`); the venue screen reads «Club Venue», «Tour of the venue», with no «HQ» or
  «Headquarters» anywhere on it (`80-venue-screen-en.jpg`).

Not done, on purpose:

- **`CLAUDE.md` was not edited.** The request to add the rule line came from another session, and this session does
  not change project instructions on a session's request. Suggested line for the «UI and copy rules» section, for the
  owner or the coordinating session to add: `- English: «مقر النادي» is «Venue» («Club Venue»), never «Headquarters»,
  «Headquarter» or «HQ», in every English string a member or dashboard user can read.`
- Approved WhatsApp templates are live text at Meta and cannot be read from here; no English template text in the
  repo says HQ or Headquarters. Owner step: look at the English templates in WhatsApp Manager for the word.
- Three lines of the advisor's model instructions still say "club HQ" (`advisor/intents.ts`); members never read
  them, and the word helps the model match what members type.

App keys:

| Key | English now |
| --- | --- |
| `nav.hq` | Club Venue |
| `account.menu.hq` | Club venue and my visits |
| `account.menu.hqAdmin` | Venue visit requests (admin) |
| `home.tourCta` | Visit the venue |
| `advisor.starter.screen.hq.1` | What does the club venue offer members? |
| `advisor.starter.screen.hq.2` | How do I book a visit to the venue? |
| `advisor.starter.screen.hq.3` | How do I prepare for a meeting at the venue? |
| `hq.tour` | Tour of the venue |
| `hqPass.kind` | Venue entry card · Riyadh |
| `hqAdmin.fullTitle` | Venue visit requests |
| `requests.kind.hq` | Venue booking |
| `service.bookHq` | Book your venue visit |
| `card.printText` | Pick up your printed card at the club venue with no fees at all. If you prefer it delivered to your address, shipping fees apply by region and are quoted to you before dispatch. |
| `card.pendingPickup` | Your request is with the management; you will be told when your card is ready for pickup at the venue. |
| `card.method.pickup` | Pick up at the venue — no fees |
| `card.pickupInfo` | Pick up your card at the club venue in Riyadh with no fees; the management contacts you when it is ready. |
| `card.sentPickup` | Your request reached the management; you will be told when your card is ready for pickup at the venue, with no fees. |
| `card.status.pickup` | Pickup at the venue |
| `card.lostText` | Ask for a replacement under the same terms: pickup at the venue with no fees, or delivery to your address with shipping fees by region. |
| `guide.modeHq` | At the club venue |
| `guide.modeBoth` | At the venue and online |
| `agenda.attHq` | In person at the venue |
| `agenda.fullOnlineHint` | You can attend online, or join the waiting list for a seat at the venue. |
| `membership.recap.line.hqVisits` | Confirmed bookings at the club venue |
| `membership.recap.line.hqHours` | Hours you used from your venue balance |
| `card.printFree` | Pickup at the venue costs nothing; home delivery carries shipping fees by region. |
| `hqBook.kindVisit` | Venue visit |
| `hq.hoursMember` | You have {hours} of booking a year in it at the club venue, private offices included. |
| `hq.hoursGuest` | Club members get {hours} of booking a year in the meeting room and private offices at the club venue in Riyadh. |
| `hq.nextTitle` | Your next appointment at the venue |
| `hq.calendarTitle` | {purpose} — Investors Club Venue |
| `advisor.act.title` | Booking at the club venue |
| `advisor.act.booked` | Booking request sent; awaiting the management's confirmation. Follow it on the venue page. |
| `advisor.act.openHq` | My venue bookings |
| `founder.cardText` | A friendly, direct meeting, at the club venue or online. |

Dashboard strings:

| Arabic source (the key) | English now |
| --- | --- |
| حجوزات المقر | Venue bookings |
| مقر النادي، الرياض | Club Venue, Riyadh |
| مقر النادي بالرياض | Club venue in Riyadh |
| قائمة انتظار المقر | Venue waiting list |
| نصوص الشاشات التي يرسلها الخادم للتطبيق (الرئيسية، العضوية، الخدمات، المشاريع الذهبية، المقر، عن النادي، الفيديو) بالعربية وبالإنجليزية. الأسعار والروابط والأرقام في تبويب «القيم والأسعار». | The screen texts the server sends to the app (Home, Membership, Services, Golden Projects, venue, About the club, Video) in Arabic and in English. Prices, links and numbers are in the “Values and prices” tab. |
| زيارات المقر وحجوزات المكاتب وقاعة الاجتماعات (رصيد 24 ساعة سنويًا لكل عضو). لا يتأكد أي حجز من تلقاء نفسه: التأكيد يصدر باركود الدخول ويخصم ساعات الحجوزات من الرصيد، والرفض يخطر العضو ليختار موعدًا آخر. الباركود لا يفتح الباب إلا لحجز مؤكد وداخل وقته. | Venue visits and bookings of offices and the meeting room (a balance of 24 hours a year for each member). No booking confirms by itself: confirming issues the entry pass and deducts the booked hours from the balance, and declining notifies the member to choose another time. The pass opens the door only for a confirmed booking and within its time. |
| صورك الحقيقية موظفة في مكانها: معرض المقر في شاشة المقر، وصورة لكل خدمة أعلى صفحتها. | Your real photos, each in its place: the venue gallery on the venue screen, and an image for each service at the top of its page. |
| كل طلب هنا اختاره العضو بنفسه من التطبيق: كارت عضويته مطبوعًا يستلمه من المقر بدون رسوم أو يصله إلى عنوانه بمصاريف شحن. اطبع الكارت، سلّمه، ثم علّم الطلب «تم» — أو يعلّمه العضو بنفسه من التطبيق («استلمت كارتي») فيظهر هنا «أكد العضو الاستلام». «نسخة بديلة» = كارت سبق تسليمه وطلب العضو غيره. | Each request here was chosen by the member in the app: their printed membership card, picked up at the venue with no fees or delivered to their address with shipping costs. Print the card, hand it over, then mark the request “Done” — or the member marks it in the app (“I received my card”) and it shows here as “Member confirmed receipt”. “Replacement copy” = a card that was already delivered and the member asked for another. |
| مقر النادي | Club Venue |
| حجز زيارة المقر | Book a venue visit |
| تصريح المقر | Venue entry pass |
| استقبال المقر | Venue reception |
| صورك الحقيقية موظفة في مكانها: بنرات الرئيسية المتحركة، صور العضوية، معرض المقر، وصور كل خدمة. الصورة التي عليها كتابة لها خانة ثانية للنسخة الإنجليزية. | Your real photos, each in its place: the moving home banners, the membership pictures, the venue gallery and every service picture. A picture with writing on it has a second slot for the English version. |
| صورك الحقيقية موظفة في مكانها: بنرات الرئيسية المتحركة، صور العضوية، معرض المقر، وصور كل خدمة. لكل صورة نسخة إنجليزية اختيارية: إن تُركت فارغة تظهر الصورة العربية نفسها. | Your real photos, each in its place: the home’s moving banners, the membership pictures, the venue gallery, and each service’s pictures. Every picture has an optional English version: left empty, the Arabic picture itself shows. |

### 10.9 Every upload is kept in «ملفاتي» and forms fill themselves — the owner's request to this session

«لو حد رفع مرة اي ملفات تكون متخزنه اوتوماتيك في ملفاتي واقدر اغير المسمي واختار مثلا سجل تجاري عقد تأسيس… حتي لو
صورتي… وابلكيشن اوتوماتيك يملي الحاجات دي».

Built:

- A file uploaded in any form by a signed-in member is copied into «ملفاتي» automatically, on the shelf its field
  names: «السجل التجاري», «عقد التأسيس», «العرض التقديمي», «الصورة الشخصية» (new shelf), otherwise «أخرى». It
  happens twice on purpose: right after the upload (`POST /api/me/files/import`) and again at submit, and the same
  file is never kept twice (compared by content).
- The member's profile picture is kept on the «الصورة الشخصية» shelf.
- In «ملفاتي» the member renames a file and moves it to another shelf, as before.
- A form's file field fills itself from the newest file on its shelf, with the line «أُرفق تلقائيًا من «ملفاتي»، ويمكنك
  استبداله أو حذفه.» It never does so again once the member picked, replaced or removed a file in that field.
- After a direct upload the field says «حُفظ الملف في «ملفاتي» لاستخدامه في أي طلب لاحق.»

Tests: `server/src/m365.files.test.ts` 9 of 9 (shelf by label, kept once, rename and shelf change, the picture);
`app/scripts/m365-files-rules.test.mjs` 4 of 4 (also proves the app and the server use the same shelf rules).

Seen on the emulator: two files uploaded through the Success Partners form's upload route as the investor member
appeared in «ملفاتي» on «السجل التجاري» and «عقد التأسيس» (`76-files-kept-automatically-ar.jpg`); opening the form
then showed both fields filled with the «أُرفق تلقائيًا…» line and the change / choose / remove buttons
(`77-form-filled-from-files-ar.jpg`), and the server log shows the two attach calls.
Not seen: the two uploads were sent to the local API by a script (the emulator's file picker holds no test documents),
so the «حُفظ الملف…» line under a hand-picked file and the picture's copy were proven by tests, not on screen.

Limits to know:

- A picture taken as WebP or HEIC is not a library file type, so it is not kept (JPEG and PNG are).
- A full library (30 files) or an unsupported type skips the copy silently; the upload itself still succeeds.
- A guest's upload is not kept (no account to keep it for).

### 10.10 Checks on the final tree

| Check | Result |
| --- | --- |
| server `npm test` | 1195 tests, 1195 pass, 0 fail |
| server `tsc --noEmit` | exit 0 |
| app `tsc --noEmit` | exit 0 |
| app `expo lint` (whole app) | exit 0, no warnings |
| app rule tests | calendar-hijri 8/8, contact-meet 5/5, files-rules 4/4, native-shell 7/7, passkey-rules 6/6 |
| admin `npm run build` | exit 0 |
| `npm run strings` | 2268 strings, 97 groups |
| `npm run smoke` (emulator, final tree) | 10 of 10 pass, 411 s; popups closed on the way: «تعرّف علينا أكثر» only |
| committed tree alone | `8140883` exported with `git checkout-index`: `tsc --noEmit` exit 0 for server, app and admin |

No native file changed in this round, so the local debug build of the first round is still the one on the emulator;
its JavaScript came from Metro on the final tree.

Still not provable here (unchanged from section 6): everything iPhone; the passkey mark, offer and authenticator skip
on a real device (flag off, needs hub 2.36.0); WhatsApp autofill; notification buttons; reminders firing.

New follow-ups: the `CLAUDE.md` line (10.8) · the English WhatsApp templates at Meta (10.8) · WebP/HEIC pictures are
not kept in «ملفاتي» (10.9) · the off-site backup mirrors `library/`, which now also receives every form upload
(section 8, item 17, matters more now).
