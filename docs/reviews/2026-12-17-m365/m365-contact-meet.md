# M365 (3) (19) (8) — answer from the notification, «أوقات تواجدي», «اقترح موعد» (`m365-contact-meet`)

Server + app. Nothing committed. Nothing deployed. No build, no OTA, no device run.

## What was built

### (3) «قبول / اعتذار» from the notification
- **Server.** The push a listed member gets when the team passes a contact request now carries `categoryId: contact_request` and `data.requestId` (`PushMessage.categoryId` is new and goes to Expo as `categoryId`). The accept / decline routes are unchanged: they were already idempotent (a repeat of the same answer is the same 200, the first answer stays).
- **App.** `src/lib/contactActions.ts` registers the category with two buttons in the app's language («قبول» / «اعتذار», the existing strings). A press:
  1. is written to a queue on the device (one line per request) before anything is sent;
  2. is sent with the stored session to the same accept / decline route the requests screen uses;
  3. is removed only when the server answered. No session or no connection: the line waits (7 days at most) and leaves at the next open, signed in (`PushRegistrar`). A 404 / 409 (not his request, another account on the phone) drops it.
  - After an acceptance the phone shows its own line «تم قبول طلب التواصل»; an answer that could not leave yet shows «سيُرسَل ردّك عند فتح التطبيق». Both open the requests when tapped.
  - A plain tap on the notification still opens the request (`PushRegistrar` now routes only the default action).
- **Android, app closed:** the press wakes a background task (`expo-task-manager`). Only the entry file is evaluated there, so the app has a new entry `app/index.ts` (`expo-router/entry` + the task). **iOS:** the response listener; iOS gives a closed app a short background start for a button, and if it is suspended first the queue sends at the next open.
- **Needs the new binary: YES.** `expo-task-manager` is a new native module (2.0.0). On an older Android binary the buttons are never registered (a press there would go nowhere), so the notification stays a plain one that opens the request. On an older iPhone binary an urgent OTA of this bundle would show the buttons (no new native module is needed there). The server may send `categoryId` to every build: a build without the category draws the plain notification.

### (19) «أوقات تواجدي»
- Account → preferences → «أوقات تواجدي» (`app/src/app/availability.tsx`): up to 12 windows, each = days of the week + from / to in 30-minute steps, in the phone's time zone (sent as an IANA name and shown under the list).
- Server `GET / PUT /api/meet/availability`: the member's own windows only. Stored per member under `meet:availability:<contactId>`.
- **Privacy:** no route returns another member's windows. They reach the other side only as at most 4 «suggested» instants a day inside the offer picker (see 8), never as a list, a range or a time zone. A test reads every answer the requester gets and checks none carries the windows.

### (8) «اقترح موعد»
- Only for an **accepted** request, and only its two members (`DirectoryService.acceptedPair`). The requester offers; the listed member answers.
- States: `offered` → `confirmed`, or `reoffer` (the listed member asked for other times) → `offered` again; `cancelled` by either side; `past` / `expired` are derived from the clock.
- **Requester:** on an accepted card in «طلبات التواصل», «اقترح موعدًا للقاء» opens `directory/meet/[id]`: 14 day chips, half-hour times, exactly 3 to choose. Times that fit the other member's windows (and the requester's own, if set) get a gold outline; the one-line legend shows only after the first tap.
- **Listed member:** picks one of the three, or «طلب مواعيد أخرى». Right after picking, the phone's new-event screen opens (the HQ helper `lib/calendar.ts`, untouched). The requester gets «أضف إلى التقويم» on the confirmed card. The confirmed card also shows the Hijri date (sibling's `formatHijriDate`).
- **Each step notifies the other side:** push (kind `booking`, type `meeting`, opens the meeting screen) + a row in the inbox (`news.tsx`: confirmed, times to choose, other times asked) placed after the management messages.
- **Reminder:** one push to both members 1 hour before a confirmed meeting (5-minute tick in `app.ts`). Claimed in the store before sending, so it is sent once and survives a restart; never for a cancelled meeting; never late (a meeting confirmed inside the last hour, or found after its time, gets none) — so no backlog on the first deploy.
- **Limits:** meeting = 30 minutes; a slot is 15-minute aligned, at least 1 hour ahead, at most 30 days; 3 rounds per request; 3 offers per request per day.
- Contact details: nothing new is shared. The meeting carries the other member's name only, the numbers stay where the accepted flow already shows them.
- A deleted account takes its windows and its meetings with it (`DirectoryService.onForgotten` → `MeetService.forgetContact`).

### Admin
- `GET /api/admin/meet` (dashboard guard): a support list of meetings (ids, names, state, times). **No dashboard page was built** — see proposals.

## Files touched

New:
- `server/src/meet/time.ts`, `server/src/meet/service.ts`, `server/src/meet/routes.ts`, `server/src/m365.contact-meet.test.ts`
- `app/index.ts`, `app/src/lib/contactActions.ts`, `app/src/lib/contactActionRules.ts`, `app/src/api/meet.ts`, `app/src/app/availability.tsx`, `app/src/app/directory/meet/[id].tsx`, `app/scripts/m365-contact-meet.test.mjs`

Edited — **shared files, my lines only:**
- `server/src/app.ts`: 2 imports (lines 67–68) + the block at lines 1064–1071 (service, `onForgotten`, routes, 5-minute timer). `BuiltApp` and the return line are not touched.
- `app/package.json`: `"main": "index.ts"` (was `expo-router/entry`) and `"expo-task-manager": "~58.0.15"`; `app/package-lock.json` by npm (2 packages added).
- `app/src/i18n/strings/ar.json` + `en.json`: 60 keys each, lines 1248–1307, right after `directory.requests.acceptNotice` (`nav.directoryMeet`, `nav.availability`, `inbox.kind.meeting`, `directory.notify.*`, `directory.meet.*`, `account.availability.*`). `groups.json` not touched; `npm run strings` not run.

Edited — other files I did not create:
- `server/src/directory/service.ts`: `CONTACT_REQUEST_CATEGORY`; the approved-request push (`categoryId`, `data.requestId`, **new body text**, lines 1051–1053); `AcceptedPair` + `acceptedPair()`; `onForgotten()` and its call in `forgetContact`.
- `server/src/push/service.ts`: `PushMessage.categoryId` (line 53) and its pass-through (line 480).
- `server/src/errorEnglish.ts`: 17 English twins, block at line 314.
- `app/src/app/_layout.tsx`: 2 `Stack.Screen` lines (313–314).
- `app/src/app/(tabs)/account.tsx`: 1 `MenuRow` (line 243).
- `app/src/components/PushRegistrar.tsx` (CRLF kept): category + queue flush at sign-in, `plainTap`, refresh of `['directory']` / `['meet']`.
- `app/src/app/(tabs)/news.tsx`: kind `meeting`, the meeting rows.
- `app/src/app/directory/requests.tsx`: the meeting button on accepted cards.

## New packages / native / config
- **`expo-task-manager ~58.0.15`** (free, Expo SDK 58, autolinked). Guarded in JS: `requireOptionalNativeModule('ExpoTaskManager')` and `'ExpoBackgroundNotificationTasksModule'` before any `require`.
- Its **config plugin is deliberately NOT added** to `app.config.ts` (it would add iOS background modes the feature does not need). `app.config.ts` is not touched.
- **Entry file changed:** `app/package.json` `main` → `index.ts`. Any sibling that also needs code at the entry adds it to `app/index.ts` (note left in the shared notes folder).
- No new env vars. No migrations (KV keys `meet:state`, `meet:availability:<contactId>`).

## Integration session must check
- `npx expo config` / prebuild still resolve the entry with `main: index.ts`.
- `npm ci --dry-run --include=dev` in `app/` before the build (lock file changed by more than one session).
- `npm run strings` after merging the string tables.
- Android release build: the task `investorsclub.notification-actions` runs with the app swiped away (R8 shrink is on in this tree).

## Owner steps on live systems
- None of its own. It goes live with the normal push of the server and the 2.0.0 build.
- After the build: one real-device pass on iPhone and on Android (an emulator shows no push) — buttons with the app closed, in the background and open; a locked iPhone asks to unlock before «قبول».

## Proposals awaiting a decision (the conservative version is what is built)
1. **Notification text changed.** Since the answer can now be given without the in-app acceptance dialog, the body says what an acceptance does: «يرغب … في التواصل معك. القبول يتيح لكلٍّ منكما رقم واتساب الآخر، والتواصل لأغراض الأعمال فقط.» (was «افتح الطلب للقبول أو الاعتذار»). Alternative: keep the old text and make «قبول» open the app on its dialog.
2. **«قبول» on a locked iPhone asks to unlock** (`isAuthenticationRequired`). Android has no equivalent through expo-notifications: a press on the lock screen is accepted as is. Alternative: on Android make «قبول» open the app.
3. **Meeting length fixed at 30 minutes**, no place / link field (the two already have each other's WhatsApp).
4. **One reminder, 1 hour before**, sent at any hour (the member chose the time himself). Alternative: add a second one the evening before.
5. **Only the requester offers times**; the other side picks or asks for others. Limits: 3 rounds, 3 offers a day per request.
6. **Calendar:** one tap opens the phone's new-event screen (no permission asked). Writing the event silently to both calendars would need the calendar permission on each phone.
7. **Suggested times:** at most 4 a day, and only where the two members' windows meet (or the other member's alone if the requester set none). Fewer = more private, less helpful.
8. **Dashboard page for meetings:** not built; the support endpoint exists. Propose a read-only table (who, state, time) only if support asks for it.
9. **Meeting pushes use kind `booking`** (cannot be silenced), like HQ bookings. Alternative: kind `introductions`, which the member can switch off.
10. The meeting screen is under the screenshot shield, like the requests.

## Tests / checks run
- Server `tsc --noEmit`: clean.
- `server/src/m365.contact-meet.test.ts`: 6 pass (category + idempotent accept / decline; windows saved, validated, private; state machine through the routes; thread endings; reminder once / never late / never cancelled / restart-safe; deleted account).
- With `m295.directory`, `m327.requester-profile`, `m297.prefs`, `m122.lang`: 44 pass, 0 fail.
- Full server suite (`npm test`): 1190 tests, 1189 pass, **1 fail** — `appStrings.test.ts` «the catalog is the app's own wording»: `ar.json changed: run "npm run strings" in server/`. Expected: the new strings (mine and the siblings') are not in the server catalog until integration runs `npm run strings`; I did not run it (rule 5). No other failure.
- App `tsc --noEmit`: clean. `eslint` on every file I touched: clean.
- `app/scripts/m365-contact-meet.test.mjs`: 5 pass (press read from the listener and from the task, plain tap never an answer, queue rules, which failures are dropped, category name = the server's, entry file installs the task, native lookups before any require).
- `ar.json` / `en.json`: 2236 keys each, none missing.

## Not verified
- Nothing on a device or emulator: the buttons, the Android background task, the iOS closed-app start (best effort by iOS; the queue covers it), the calendar hand-off, RTL / light-mode look of the two new screens.
- Full `expo lint` over the whole app (only my files were linted).
- That an iPhone never replays an old button press through `getLastNotificationResponseAsync` on a later launch. A replay is harmless on the server (same 200) but could show the «تم قبول» line a second time.
