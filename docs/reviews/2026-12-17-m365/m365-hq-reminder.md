# M365 (4) — reminder before an HQ booking (`m365-hq-reminder`)

Server only. Nothing committed. Nothing deployed.

## What was built
- **`server/src/hq/reminders.ts`** (new), `HqReminders`, ticks every 5 minutes. For each **confirmed** HQ booking (plain visit, office or meeting room) it sends one app notification **24 h** and one **2 h** before the start. The lead times come from env `HQ_REMINDER_HOURS`.
  - Push kind `booking` (fixed, so it cannot be silenced) and type `hq_visit`. The app already invalidates its `hq` queries for that type.
  - Deep link `data.screen = /hq/pass/<id>`: the entry barcode, the same screen the confirmation push opens. This works on every binary.
  - ar/en per device language (`push.notify`). Formal Arabic. The day is said plainly (اليوم / غدًا / يوم …) with «من … إلى …», and the text says the booking can be cancelled in the app.
- **Inbox trace.** `HqReminders.notices(contactId, lang)` returns at most one card per booking: the last reminder actually sent. It shows while the booking stands at that time and disappears when the booking ends. The cards are merged **first** into `GET /api/renewal` `notices`, which the app already renders in «رسائل الإدارة» (`RenewalNotices`), so no app change is needed. If the reminder store fails, the cards are left out and the membership page still loads.
- **Sender rules** (memory `background-sender-backlog`). Each has a test:
  - Only confirmed bookings whose time has not come. Cancelled, rejected or pending bookings leave the list and their record is deleted.
  - The sent-marker is booking id + `date T time` + lead hours. It is saved in kv `hq:reminders` **before** the push leaves, so a crash means no reminder, never two.
  - A **moved** booking (its date/time changed) starts afresh, for the new time only.
  - **Backlog:** on the first enabled run, every booking that already exists counts as "known from now". Reminders whose moment already passed are marked spent and never sent. A **late booking** (confirmed inside a lead window) skips that reminder.
  - After downtime, only the nearest due reminder is sent and the rest are marked spent. At most **one notification per member per tick**. Nothing is sent 22:00–07:00 Riyadh (the 09:00 slot's 2 h reminder goes at 07:00).
- **WhatsApp: none.** The only HQ template, `club_visit_update`, carries a status word only, so it does not fit a reminder. No Meta template was created or edited. See proposal 1.

## Files touched
- `server/src/hq/reminders.ts`: new.
- `server/src/m365.hqReminder.test.ts`: new, 12 tests.
- `server/src/hq/service.ts`: added `confirmedAhead(now)`, one method placed before `history()`.
- `server/src/renewal/service.ts`: `RenewalNotice.kind` widened with `'hq_visit'`, optional dep `hqNotices`, private helper `hqNotices()`, and `overview()` returns `[...hq, ...notices.slice(0, 2)]`.
- **Shared** `server/src/app.ts` (my lines only):
  - the import `HQ_REMINDER_TICK_MS, HqReminders, parseLeadHours`, below the `HqService` import;
  - 6 lines right after `const hq = new HqService(...)`: the constructor, `setInterval` + `unref`, and the `onClose` clear;
  - 2 lines inside `new RenewalService({...})` after `enabled:` (`hqNotices: …`).
- **Shared** `server/src/config.ts`: `HQ_REMINDERS` and `HQ_REMINDER_HOURS`, after `RENEWAL_REMINDERS`.

## New packages / native / config / migrations
- No packages. No native changes. No app change.
- No SQL migration: the state lives in one kv document, `hq:reminders`, the way the HQ visits themselves are stored.
- New env vars (both optional):
  - `HQ_REMINDERS=off|on`, default **off**, like `RENEWAL_REMINDERS`. `AUTO_PUSH=0` also stops it.
  - `HQ_REMINDER_HOURS`, default `24,2`: comma-separated hours from 1 to 168. A broken value falls back to `24,2`.

## Owner steps on live systems
1. After build 2.0.0 is live (the job also works on older binaries, so earlier is safe): Railway → test and `club-api-prod` → Variables → `HQ_REMINDERS=on`.
2. Optional: change `HQ_REMINDER_HOURS` (example: `24,3`).

## Proposals awaiting a decision
1. **WhatsApp reminder.** This needs a new Utility template, for example `club_hq_reminder` (ar + en):
   - Arabic body: «تذكير بموعدك في مقر النادي: {{1}} من {{2}} إلى {{3}}. باركود الدخول في التطبيق.»
   - English body: "Reminder of your club HQ booking: {{1}} from {{2}} to {{3}}. Your entry barcode is in the app."
   - A `_go` twin with a URL button to `/go/hq/pass/{{id}}`.
   - Only the 24 h reminder would go on WhatsApp, inside 09:00–22:00.
2. **App (integration, one line).** `app/src/components/RenewalNotices.tsx` `ICONS` and `app/src/api/renewal.ts` `RenewalNotice['kind']`: add `hq_visit: 'calendar-outline'`. Until then the card shows with no icon; it does not crash, because Ionicons renders an empty glyph for an unknown name.
3. Turn it **on by default** instead of off. The push target `/hq/pass/<id>` already exists on every binary, so this is safe.

## Not verified
- No real device or push delivery was tested, and nothing was run against a live server.
- The card was not seen on screen in «رسائل الإدارة». The app was not run, by the M365 rules.
- The inbox cards appear in «رسائل الإدارة» (`/posts`, where `RenewalNotices` lives), not as a separate block on the news tab.
- Server lint: `server/` has no ESLint config; `tsc` is its check.
- Typecheck is clean for every file I touched. The 2 errors are in `src/m365.home-doors.test.ts` (sibling `m365-home`, mid-edit).
- Tests: `m365.hqReminder.test.ts` 12/12; `hq.test.ts`, `m299`, `m305`, `m294` and `app.test` all pass.
