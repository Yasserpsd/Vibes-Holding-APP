# M365 — m365-project-extras (items 11 + 16)

Session: `m365-project-extras`, 2026-12-17. No git writes, no deploy, no build.

## What was built

### M365-11 «مشاركة المشروع»
- **App**: a «مشاركة المشروع» / "Share project" button (ghost) on the project page, right under «متابعة المشروع». It opens the system share sheet with one formal sentence in the app language plus the link `https://api.vibesholdingsa.com/go/project/<id>` (the test host `api-test…` when the build talks to the test API).
- **Opening the link** needs no new app code: M312's `linkTarget` already maps `/go/project/<id>` → `/project/<id>`. A signed-out visitor goes through the gate and `DeepLinkResume` then lands them on the project (existing M312 flow).
- **Server**: new route `GET /go/project/:id` (more specific than M312's `/go/*`, so it wins):
  - a phone without the app (iPhone / Android, not a preview robot) → 302 to its store, same as every `/go` link (M312 rule);
  - a link-preview robot (WhatsApp, Facebook/iMessage, X, Telegram, Slack, LinkedIn, Discord…) or a desktop → a white bilingual club page (original logo, official App Store / Google Play badges, «اضغط على الشعار للتحميل · Tap the badge to download»), with `og:` / `twitter:` tags;
  - `Cache-Control: no-store`, because the answer depends on the User-Agent; `noindex`.
- **Hard rule 4**: the page and its preview are built from two fields only: the project's public title and its sector, in Arabic and English. Both are shown to every visitor of the bank. No founder name, company, description, photo, deck or contact. The title also passes through `stripContacts`. The og image is the club logo. An unknown id or a cold feed gets the generic club page.
- **No tracking**: the link carries no sharer id, and the server records nothing beyond what `/go` already did (nothing).

### M365-16 «ملاحظاتي»
- **Server**:
  - `ProjectNotesService` stores one document per member in the kv table, `projectsBank:notes:<contactId>`, with the notes keyed by project id.
  - Limits: 2,000 characters per note, 300 notes per member.
  - Text cleanup: CRLF becomes LF, control characters are stripped, at most one blank line in a row.
  - Routes (session only; the account comes from the session, never from the request; every answer is `no-store`):
    - `GET /api/projects/notes` → `{ ids }`
    - `GET /api/projects/:id/note`
    - `PUT /api/projects/:id/note {text}` (empty text deletes the note)
    - `DELETE /api/projects/:id/note`
  - Autosave rate limit: 240 writes per 15 min per member. An unknown project → 404.
  - The note text is never logged. It appears in no project, list, brief, advisor or dashboard answer.
  - Deleted together with the account (dashboard deletion `forgetContact`, which is also where the 30-day flow ends).
- **App**:
  - A note box under the share button, right after «متابعة المشروع»: a lock icon, the title «ملاحظاتي», a multi-line field, and autosave about 0.9 s after typing pauses, again on blur, and again when the page closes.
  - A status line: «جارٍ الحفظ…» → «✓ حُفظت». On a failure: «تعذّر حفظ الملاحظة. اضغط لإعادة المحاولة.» (tap to retry).
  - The privacy sentence «هذه الملاحظة تظهر لك وحدك، ولا يطّلع عليها أحد غيرك.» shows only while the field is focused (form-hints-on-tap).
  - A guest sees nothing.
  - Cache keys carry the account id, and the app's query cache is memory-only and cleared on sign-out.
- **Keyboard**: the project page had no text field before. It now uses `Screen`'s proven `KeyboardAvoidingView behavior="padding"` with the header offset, plus `useFieldScroller` / `FieldScrollProvider` (memory android-keyboard-edge-to-edge).
- **Marker**: on the bank's «أتابعها» list, a small dark pill with a `document-text` icon sits at the top end of the cover of each project with a note (the accessibility label is «لديك ملاحظة على هذا المشروع»). It costs one light `ids` request, made only while «أتابعها» is on.

## Files touched
New:
- `server/src/projectsBank/notes.ts`, `server/src/projectsBank/notesRoutes.ts`, `server/src/projectsBank/shareLanding.ts`
- `server/src/m365.project-extras.test.ts`
- `app/src/api/projectNotes.ts`, `app/src/components/project/ProjectNote.tsx`, `app/src/components/project/ProjectShare.tsx`

Edited (only my own lines, all labelled M365-11 / M365-16):
- **`server/src/app.ts` (shared)**:
  - three imports after the `ProjectFollowService` import;
  - `const projectNotes = new ProjectNotesService(kv)` after `projectFollow`;
  - two `app.register` lines right after `projectsRoutes`;
  - `/* M365-16 */ await projectNotes.forgetContact(contactId);` appended inside the `dashboard.setDirectory({ forgetContact … })` line.
- `server/src/errorEnglish.ts`: one entry (the notes-cap message). The too-long message reuses the existing «النص أطول من المسموح…» pattern.
- **String tables (shared)**: `app/src/i18n/strings/ar.json` + `en.json` get 9 keys right after `project.followHint`: `project.share`, `project.shareMessage`, `project.noteTitle`, `project.notePlaceholder`, `project.notePrivate`, `project.noteSaving`, `project.noteSaved`, `project.noteFailed`, `project.noteMarker`. `npm run strings` was not run (integration does it).
- `app/src/lib/deepLink.ts`: added pure `projectShareUrl(projectId, apiBaseUrl)` at the end. No new import, so `+native-intent` loads nothing new.
- `app/src/app/project/[id].tsx`: imports; scroll ref, field scroller and header height; the outer `View` → `KeyboardAvoidingView` (same style); `FieldScrollProvider` around the ScrollView; `ref`, `keyboardShouldPersistTaps` and the scroller props on the ScrollView; `ProjectShare` + `ProjectNote` blocks after `ProjectFollow`.
- `app/src/components/ProjectCard.tsx`: an optional `noted` prop, the pill, and a `notePill` style.
- `app/src/app/(tabs)/projects.tsx`: `me` from `useAuth`, `useNotedProjects` (only while «أتابعها» is on), `noted` on `ProjectCard`, `extraData={noted.data}` on the FlatList.

## Packages / native / config / env / migrations
- No new package, native module, config or env var. Share uses RN's built-in `Share`.
- No SQL migration: the notes live in the existing `kv` table, as every other per-member store on this server does (follows, gold alerts…). The brief said «a table keyed by member + project»; one kv document per member, keyed by project, is the same thing in this server's single store, and the deletion stays one `delete`.

## Tests / checks
- `server`: `node --import tsx --test src/m365.project-extras.test.ts` → 5/5 pass. The tests cover:
  - the store redirects and the robot / desktop page;
  - no field from mapper `PRIVATE_FIELDS` (whatsapp, email, website, pitch_deck), no company, description, cover, gallery or contact trace in the page, including a title with an embedded e-mail and phone;
  - the generic page for an unknown id;
  - signed-in only and `no-store`;
  - A never reads or changes B's note, and B's marker list never shows A's;
  - the note absent from `/api/projects/:id`, the list, `following=1`, `/access` and `/api/me`;
  - the length cap (ar + en message), the unknown project, empty = delete, the cap of 300;
  - dashboard deletion removes the notes, leaves no copy anywhere in kv, and another member keeps theirs.
- Related existing suites, all passing (27/27): `m216.delete`, `m298.follow`, `whatsapp/m312.links`, `legal/legal`.
- `server` typecheck clean. (Earlier in the session the only errors were in the sibling `m365.home-doors.test.ts`; clean at the end.)
- `app`: `tsc --noEmit` clean; `eslint` clean on every file I touched. (Mid-session `MyFilesSheet.tsx` from m365-files had errors; clean at the end.)

## Owner steps on live systems
- None for these items beyond the normal M365 ship: the server deploy (push to main) and store build 2.0.0.
- The share link works on M312-capable binaries (store builds after 1.3.8); older binaries land on the store page.

## Proposals awaiting a decision (built the conservative way)
1. **Phones without the app go straight to the store** (M312 rule), so after installing, the member lands on the home screen, not on the project. Deferred deep linking (opening the project on the first launch after install) could ride AppsFlyer OneLink. Not built.
2. **The share preview image is the club logo**, not the project's cover. The brief allowed only name + sector. The cover is public in the app, so using it would be the owner's call.
3. **Share button placement**: a ghost button under «متابعة المشروع». A share icon in the header is the alternative.
4. **The note marker shows only on the «أتابعها» list** (as the brief asked), not on every list. Showing it everywhere costs nothing extra but makes more noise.
5. **The off-site backup (M129) copies every kv document, notes included**, like every other member datum. A note deleted with an account survives in older backup snapshots until they rotate.

## Not verified
- Not seen on a device or emulator (no emulator in M365 sessions):
  - the note box under the keyboard (Android edge-to-edge + iOS);
  - RTL / LTR alignment and light / dark look;
  - the card pill;
  - the native share sheet;
  - a real WhatsApp / iMessage preview of the link.
- The integration smoke run should open a project and type a note with the keyboard up, and share to WhatsApp against the test server.
- The robot list is a User-Agent regex. A preview fetcher not on the list that sends a phone User-Agent would get the store redirect, so its preview would show the store page.

## Summary
I built both items, with tests. Share: a button on the project page sends `…/go/project/<id>`; a phone goes to its store; preview robots and desktops get a white bilingual club page whose title and og tags carry only the project's public name and sector (tested against rule 4's field list). Notes: a private per-member note per project, saved automatically on the server under the member's session only, `no-store`, removed with the account, with a «حُفظت» status line, a privacy line shown on tap, and a small marker on «أتابعها». Typecheck, lint and tests pass. No packages, env vars, migrations or live steps. Not seen on a device.
