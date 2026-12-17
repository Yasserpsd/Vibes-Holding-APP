# M365 (10) — first-open tour · session `m365-tour`

## What was built
Four short screens shown **once per install** on a brand-new phone, over the one-field gate (M272). Each screen has one idea. «تخطي» stays at the top on every screen, «التالي» sits at the foot, and the last screen shows «ابدأ». Either way out leaves the visitor on the gate, which was underneath the whole time.

- **Where it sits, and why.** It is a root overlay (`<FirstOpenTour />` in `_layout.tsx`) drawn only while the route is `/welcome`. So it is not a separate route, and `GuestGate` and the gate screen are untouched. It shows only when ALL of these hold:
  - the install has no "seen" mark;
  - the gate is holding the visitor (`locked`: no session and never chose «ضيف»);
  - `hasSession === false`;
  - the session was not refused at launch (`sessionExpired` is false).
- **Who never sees it.** A member updating to 2.0.0 never gets it: a stored session (or one refused at launch) marks the install as seen without drawing anything. Signing out later does not bring it back either. A visitor who already chose «ضيف» is never at the gate.
- **Why before the gate.** The gate is the first screen a new install reaches. Putting the tour there means no change to the launch watchdog, the M241 reload-under-cover rule or the forced-update gate.
- **The "seen" mark.** It is a file in the app sandbox (`documentDirectory/first-open-tour.v1`), not the keychain, because iOS keeps keychain items across a reinstall. Any read error counts as seen, so the tour is never a wall.
- **Stacking.** It is placed before `UpdateGate` in the root (no zIndex, M240). The forced-update Modal, the app lock, the splash flash and the retired-build cover therefore all draw above it. AdminPopup is already quiet on `/welcome`.
- **Swipe under RTL.** It uses its own `PanResponder` and does not use a horizontal ScrollView: Android's RTL paging is unreliable there. The "next" gesture is a swipe to the right in Arabic and a swipe to the left in English, read from `isRTL()` at render (never `I18nManager`). The page follows the finger. A pull past the first or the last page gives way to a quarter of the drag and springs back.
- **Other behaviour.**
  - Android back steps back one page; on the first page it does what it always does.
  - Dots follow the layout direction.
  - A tap that arrives during a turn is ignored.
- **Reduced motion.** Under the OS «reduce motion» switch (`useReducedMotion`), pages change instantly, with no slide and no fade.
- **Design and theme.**
  - The design layer is the existing one: theme tokens through `themedStyles`, `GoldGradient` medallion with bevel, `AppButton`, `PressScale` and `tick()` haptics, and the club emblem on screen 1.
  - The photo fades into `colors.black`, which is the page colour in both themes. «تخطي» uses `onPhoto` on a dark pill.
  - It works in light and dark, Arabic and English.
  - No new package.
- **Texts are server-driven.** They come from app strings `tour.*` (bundled, overridable in «نصوص التطبيق», group `tour`). The tour runs `syncStrings()` once when it opens and redraws when it answers, so a dashboard edit shows on a fresh install as soon as it lands. Offline, the bundled text shows at once.
- **Pictures are server-driven.** There are four new dashboard slots, `tour.1`…`tour.4`, **bilingual** (each has an English twin). They are served by key in `images` of the public `GET /api/images`, which a visitor can read before sign-in. Until a slot is filled, or with no network, the bundled photographs stand in, so it draws instantly on a fresh install:
  - `photo-gate.jpg` on screens 1 and 4;
  - `photo-page.jpg` on screens 2 and 3.

## The four screens — for the owner to approve or reword
| # | Arabic | English |
|---|---|---|
| 1 | **نادي أعمال للمستثمرين وروّاد الأعمال**<br>مجتمع واحد يجمعك بأصحاب القرار والخبرة، في التطبيق وفي مقر النادي. | **A business club for investors and entrepreneurs**<br>One community that connects you with decision-makers and experienced people, in the app and at the club's headquarters. |
| 2 | **فرص الشراكات**<br>اطّلع على مشاريع تبحث عن شركاء ومستثمرين، وتابع ما يناسب اهتماماتك. | **Partnership opportunities**<br>Browse projects looking for partners and investors, and follow the ones that match your interests. |
| 3 | **خدمات لأعمالك**<br>ملتقيات وورش عمل وخدمات متخصصة تساند أعمالك، في مكان واحد. | **Services for your business**<br>Meetups, workshops and specialised services that support your business, all in one place. |
| 4 | **العلاقات لا تُقدَّر بثمن**<br>العلاقات هي رأس مالك الحقيقي، ومن هنا تبدأ. | **Relationships are priceless**<br>Relationships are your real capital, and this is where they begin. |

Buttons and labels: «تخطي» / Skip · «التالي» / Next · «ابدأ» / Get started · accessibility «الشاشة {n} من {total}» / "Screen {n} of {total}".

The copy has no promised returns, no prices and no payment call to action (hard rule 3). Screen 2 deliberately does not promise contact with founders (hard rule 4). Screen 4 uses the original slogan plus the approved second phrase.

## Files touched
- **New** `app/src/components/FirstOpenTour.tsx`: the whole feature.
- **New** `server/src/m365.tour.test.ts`: the slots are bilingual, served by key per language, absent while empty, and unknown keys are refused.
- `app/src/app/_layout.tsx` (shared), 3 lines of mine:
  - the import `FirstOpenTour` under the `GentlePopups` import;
  - a comment;
  - `<FirstOpenTour />` just before the `M195` comment and `<UpdateGate />`.
- `app/src/i18n/strings/ar.json` and `en.json` (shared): 12 keys `tour.*` appended at the end of each.
- `app/src/i18n/strings/groups.json` (shared): one line `"tour": "جولة أول فتح للتطبيق (أربع شاشات قبل بوابة الدخول)"` at the end.
- `server/src/content/images.ts`:
  - the `TOUR_SLOTS` and `TOUR_GROUP` block after `TILE_GROUP`;
  - one line in `imageSlots()` after the tile loop;
  - one loop in `appImages()` after the tile loop.

  The `DOOR_SLOTS` lines in the same file belong to sibling M365-20.
- `app/scripts/smoke-check.mjs`, step 1: a cleared app is a brand-new install, so the step now looks for the tour first (the gate's own words are in the uiautomator tree under the overlay). It taps «التالي» once, waits for screen 2's title, taps «تخطي», and then waits for the gate as before. Its PASS line starts with «tour turned a page and skipped». No other step meets the tour, because only step 1 clears the app.

## Packages, native, config, env, migrations
None. No new package, no native module (`expo-file-system/legacy` is already guarded and used by `deviceStore`), no `app.config.ts` change, no env var, no migration.

## Integration / owner steps
- Integration: run `npm run strings` in `server/` (12 new keys and the `tour` group) and update the brief.
- Owner, optional, no build needed afterwards: fill the four pictures in the dashboard, «جولة أول فتح للتطبيق», Arabic and English each. Reword any text in «نصوص التطبيق» → group «جولة أول فتح للتطبيق».
- Ships only with store build 2.0.0. An OTA on an older binary would also run it safely, since there is no native code.

## Proposals awaiting a decision (not built)
1. **Hidden replay**: a long-press on the version line in «عن النادي» deletes the mark and shows the tour again. It is a few lines, if wanted.
2. **Language link on screen 1**: today a visitor who wants the other language first skips the tour and uses the gate's language link, as before.
3. Whether members who were **signed out** when they updated should see it once: today they do, because they stand at the gate exactly like a new visitor. That is the conservative reading of "new install"; the alternative needs an "install existed before 2.0.0" signal.

## Not verified
- Not seen on a device or emulator: under the session rules there was no emulator, Metro or smoke run. Swipe direction, the photo fade and the «تخطي» placement on both platforms need the integration smoke run (step 1 now covers the tour) and a look on the iPhone.
- TalkBack/VoiceOver: the overlay sets `accessibilityViewIsModal` (iOS). On Android, TalkBack can still reach the gate's controls under the overlay; the gate's file belongs to sibling sessions, so it was left as is.
- If a sibling (`m365-wa-autofill`, `m365-passkey`) makes the gate's number field auto-focus, the keyboard would rise under the tour: keep the field unfocused while the tour shows.

## Checks
- App `tsc --noEmit`: clean for every file of mine. The one error is sibling `HomeFilmDoors.tsx` mid-edit (`home.filmDoorPartners` key).
- `eslint` on `FirstOpenTour.tsx` and `_layout.tsx`: clean. `smoke-check.mjs` reports `Buffer` no-undef at lines 179/182; this is old code, also in HEAD.
- Server `node --test src/m365.tour.test.ts`: 1/1 pass. Server `tsc`: errors only in sibling `m365.home-doors.test.ts`.
