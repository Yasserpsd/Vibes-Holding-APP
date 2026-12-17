# M365 — m365-home (items 20 + 21)

Session `m365-home`, 2026-12-17. Nothing committed, nothing deployed, no live system touched.

## What was built

### (20) Right under the persona film
- **Entrepreneur:** the gold «شركاء النجاح» card (the flagship `FeaturedProgramCard`, or the gold «+» stand-in while the services load) and the gold «انشر تطبيقك» door now stand right under the film. The services block no longer draws them (the M102 branch was removed); `app-publish` and `success-partners` stay out of his grid, so they are not repeated there. His grid now shows **4** tiles up front, like every persona (it was 2 because the two doors took two of the four places).
- **Neutral:** two picture tiles side by side, «شركاء النجاح» (→ `/service/success-partners`) and «بنك المشاريع» (→ `/projects`), each with its own gold button (same look as the M308 founder/directory tiles).
- **Investor:** one wide 16:9 picture with a «بنك المشاريع» button (→ `/projects`). Nothing else was removed from his home.
- **Guest:** unchanged (no persona film, no doors).
- **Pictures:** three NEW dashboard photo slots, each bilingual (English twin `en:<slot>`), shown with the golden emblem + icon until filled:
  - `home.door.partners` — «صورة مربع «شركاء النجاح» — رئيسية المحايد (صورة طولية)»
  - `home.door.bank` — «صورة مربع «بنك المشاريع» — رئيسية المحايد (صورة طولية)»
  - `home.door.investor-bank` — «صورة «بنك المشاريع» — رئيسية المستثمر (صورة عريضة)»
  - Dashboard group: «تحت فيديو الرئيسية (شركاء النجاح وبنك المشاريع)». The admin Images section renders slots generically and offers the English upload for bilingual slots — no admin code change was needed.
  - The entrepreneur's gold cards keep their existing picture sets (`home.card.success-partners`, `home.card.app-publish`).
- **Server:** `GET /api/home` gains `personas.<entrepreneur|neutral|investor>.filmDoors` — `{ key, look: 'gold'|'tile'|'wide', title, route, slot }[]`, titles in the asking language. Computed on the way out (`server/src/content/filmDoors.ts`), never stored, so the owner's saved home block is untouched and older apps ignore it. A stored block that one day carries its own `filmDoors` wins. The app falls back to the same layout (`defaultFilmDoors`) when an older server sends none.

### (21) «مزايا العضوية»
- **Non-member** (guest, or a signed-in account whose `membership.status !== 'active'`): one slim row «مزايا العضوية ←» in the block's old place (after the subscribe card, before the founder/directory tiles). It opens `/membership` (the membership page that lists the benefits). The arrow is `arrowForward()`: ← in Arabic, → in English. The full benefits block now renders at the very bottom, right before the HQ / about links.
- **Active member:** neither the row nor the block.
- While the account is still loading (`status === 'loading'`) neither shows, so a member never sees a flash.
- No price, no payment link, no call to pay anywhere in these pieces (hard rule 3; the subscribe card is unchanged and still opens the in-app store gate).

## Exact home order after M365 (top → bottom)

Common head for every signed-in persona:
1. Hero (emblem + title + subtitle) — nothing above it (`WorkshopAdPopup` is an overlay).
2. «أرباحي» (approved affiliates only).
3. Persona film, if the dashboard has one. Without a film: an active member gets the moving banners / HQ photo; a non-member gets nothing here (unchanged M288/M362 rule).
4. **NEW — the doors under the film** (see below per persona).
5. Next HQ visit / «كيف كانت تجربتك؟» / unlock follow-up / steps card / «أضف صورتك» (each only when it has something).
6. Subscribe card (non-member only, unchanged).
7. **NEW — slim row «مزايا العضوية ←»** (non-member only).
8. «لقاء مع المؤسس» + «دليل الأعضاء» tiles.
9. The persona's blocks (first two, then the news carousel, then the rest).
10. **MOVED — the full «مزايا العضوية» block** (non-member only).
11. HQ / about links.

Step 9 per persona, from the server SEED order (the live block is what the dashboard saved and may differ; blocks without data render nothing):
- **Entrepreneur:** posts → services (gold doors no longer inside) → news carousel → projectsBank → agenda → meetups → podcast → quickActions → famous → partners → videos → tour.
- **Neutral:** posts → agenda → news carousel → advisor → quickActions → meetups → famous → videos → podcast → projectsBank → services (still led by the gold «شركاء النجاح» card) → savings → partners → tour.
- **Investor:** opportunity → posts → news carousel → quickActions → agenda → services → meetups → partners → videos → famous → tour.

Step 4 per persona:
- Entrepreneur: gold «شركاء النجاح» card, then gold «انشر تطبيقك بدون رسوم» door (stacked).
- Neutral: [«شركاء النجاح» tile | «بنك المشاريع» tile] side by side.
- Investor: one wide picture, button «بنك المشاريع».

By membership state: member = steps 6, 7, 10 absent; non-member = all present. Guest: hero → subscribe card → slim row → founder/directory tiles → guest blocks → full benefits block → links (no doors).

## Files touched
- `server/src/content/filmDoors.ts` — NEW.
- `server/src/content/images.ts` — `DOOR_SLOTS` + group, added to the slot catalog and to `appImages().images` (my lines sit beside m365-tour's `TOUR_SLOTS`; both coexist).
- `server/src/content/home.ts` — type-only: `filmDoors?: HomeFilmDoor[]` on `HomePersonaVariant` + its type import.
- `server/src/content/routes.ts` — `/api/home` wraps with `withFilmDoors(...)` + import.
- `server/src/m365.home-doors.test.ts` — NEW (5 tests).
- `app/src/app/(tabs)/index.tsx` — doors under the film, entrepreneur branch removed from services, `shownFirst = 4`, slim row in place of the block, full block before the footer links.
- `app/src/components/HomeFilmDoors.tsx` — NEW.
- `app/src/components/HomeDoorTiles.tsx` — `Door`, `Picture`, `TileButton`, `Tile` exported; `Picture` takes an optional `width`.
- `app/src/components/MembershipBenefitsBlock.tsx` — NEW `MembershipBenefitsRow` + 3 styles.
- `app/src/api/content.ts` — `HomeFilmDoor` type, `filmDoors?` on the variant.
- **Shared string tables:** `app/src/i18n/strings/ar.json` + `en.json` — ONE new key `home.filmDoorPartners` («شركاء النجاح» / "Success Partners"), inserted right after `home.benefitsAll`. `groups.json` not touched by me.

No new packages, no native code, no config, no env vars, no migrations.

## Checks
- Server: `tsc --noEmit` clean; `npm test` 1158/1159 — the one failure is `appStrings.test.ts` «ar.json changed: run "npm run strings"», expected until integration runs `npm run strings` (siblings' strings too). My 5 tests pass: 3 personas × member / non-member (real hub activation), guest, both languages, no price/pay link/«مجان», stored block untouched, stored `filmDoors` wins, slots bilingual and served only once filled, M308 `home.tile.` pair unchanged.
- App: `tsc --noEmit` clean; eslint clean on every file I touched. `expo lint` reports 3 errors only in `app/src/components/project/ProjectNote.tsx` (a sibling's file, not mine). The app has no unit tests.
- Admin: `tsc --noEmit` clean (no admin change).

## Not verified
- Not seen on a screen (no emulator in this pass; the app has no web target). Integration's emulator pass should check: the neutral pair fits two upright tiles in RTL and LTR, the wide investor picture, the arrow direction of the slim row in Arabic (←) and English (→), light + dark mode, and an entrepreneur cold start that adopts a saved account (the doors mount fresh under a persona key; nothing is re-sorted).

## Owner steps on live systems (after deploy)
- Upload the three pictures (and their English twins) in the dashboard «صور التطبيق» → group «تحت فيديو الرئيسية (شركاء النجاح وبنك المشاريع)». Until then the doors show the golden emblem.

## Proposals awaiting a decision
1. **Investor «carousel lower down stays»:** in the server SEED the investor's home hides `projectsBank` (M102: «the carousel block leaves»). If the live home block still hides it, the investor has no Projects Bank carousel lower down at all. I did not change it (conservative). If the owner expects it, unhide `projectsBank` for the investor in the live home block (content edit, no build).
2. **Neutral repeat:** the neutral's services block still opens on the gold «شركاء النجاح» card (owner, 2026-11-22), so «شركاء النجاح» appears twice on his home now (tile under the film + gold card in services). The brief says «not repeated» only for the entrepreneur, so I kept it. Removing it is one line in `index.tsx`.
3. **Entrepreneur grid:** 4 tiles up front now (was 2 + the two doors). Kept the «four things up front» rule.
4. **Persona with no film:** the doors still show at the same place (right under the hero/banners). The other option is to show them only when a film is set.
