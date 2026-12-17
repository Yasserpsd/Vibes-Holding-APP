# M365 (18) «نماذج العقود» — session m365-contracts

The library ships EMPTY. No contract text, sample clause, template file or legal wording was written.

## Built
- **Server:** library stored in the KV store (`content:contracts`, like the other dashboard content; no SQL table).
  Dashboard admin CRUD (title ar/en, short description ar/en, PDF ar + en, kind nda/mou/other, order, visible) and the
  owner's notice line (ar/en, empty by default). Signed-in list + per-file download. Moderators are refused.
- **Files are members' files:** `/media/<key>` returns 404 for them (hidden templates too); download goes through
  `GET /api/contracts/:id/file`, which answers the bucket's short-lived link. English falls back to Arabic per field.
- **Dashboard:** «نماذج العقود» page (after «شركاؤنا»), Arabic + English dictionary.
- **App:** `/contracts` page + a row at the bottom of «خدمات النادي». Hidden for guests, while the library is empty,
  and against a server without the route. A file opens in the existing in-app PDF viewer (`/deck`), with its
  «تحميل على الجوال» button. `deck.tsx` itself was not changed.

## Routes
`GET /api/contracts`, `GET /api/contracts/:id/file` (signed in) · `GET/POST /api/admin/contracts`,
`PUT /api/admin/contracts/settings`, `PUT/DELETE /api/admin/contracts/:id`.

## Files
New: `server/src/contracts/{service,routes}.ts`, `server/src/m365.contracts.test.ts`,
`admin/src/sections/Contracts.tsx`, `app/src/api/contracts.ts`, `app/src/app/contracts.tsx`,
`app/src/components/ContractsEntry.tsx`.

Shared files (only these lines are mine):
- `server/src/app.ts`: 2 imports, `ContractsService` + `media.alsoPrivate(...)` after `keepPrivate`, 1 `register`.
- `server/src/media/service.ts`: new method `alsoPrivate`.
- `server/src/errorEnglish.ts`: «النموذج غير موجود».
- `admin/src/api.ts`: 5 methods + 4 types. `admin/src/App.tsx`: import, section entry, render line.
  `admin/src/ui.tsx`: `'contracts'` in `SectionKey`. `admin/src/i18n/en.json`: appended entries.
- `app/src/app/_layout.tsx`: 1 `Stack.Screen`. `app/src/app/services/index.tsx`: import + `<ContractsEntry />`.
- `app/src/i18n/strings/{ar,en}.json`: `nav.contracts`, `contracts.*` (7 keys); `groups.json`: `contracts`.

No new packages, native modules, config, env vars or migrations.

## For integration
Run `npm run strings` (new app keys + group).

## Owner steps (live)
1. Server and dashboard go live with the normal push; the app page rides build 2.0.0.
2. In the dashboard «نماذج العقود»: upload each PDF (Arabic, and English if there is one) from him or the lawyer.
   Until then nothing shows in the app.

## Proposals awaiting a decision
1. **Entry point** (now: bottom of «خدمات النادي»). Alternatives: top of that page under the wallet card; a home quick
   tile; a row in «حسابي»; a link on the project page or in «ملفاتي».
2. **Notice line** — not shipped, the field is empty. Suggested, for him or the lawyer to confirm:
   «هذه نماذج عامة للاسترشاد ولا تُعدّ استشارة قانونية، وننصح بمراجعة محامٍ قبل التوقيع.» /
   "These are general forms for guidance, not legal advice. Please have a lawyer review them before signing."
3. **Who may download** — now every signed-in account; the alternative is annual members only.
4. **Word files** — PDF only now (it opens inside the app). An editable DOCX copy would be an addition.
5. **Screenshots** — the shared PDF viewer blocks screenshots (it was built for pitch decks); it could be lifted for
   templates.

## Verification
- Server: typecheck (only sibling `m365.home-doors.test.ts` errors at the time), `m365.contracts.test.ts` 5/5,
  `m122.lang.test.ts` 10/10. Full suite (2026-12-17, shared tree): 1153/1158. The 5 failures were the strings catalog
  (cleared by integration's `npm run strings`) and 4 account-deletion tests while a sibling was mid-edit in
  `directory/service.ts`; those 4 files passed 40/40 (with mine) on a re-run.
- Dashboard: `npm run build` (typecheck + vite) passes.
- App: typecheck clean for these files (one sibling error in `HomeFilmDoors.tsx` at the time); eslint clean on them.
- **Not verified:** nothing was seen on screen (no emulator or preview allowed); the bucket download link was not tried
  against the real bucket. On a LOCAL server with the disk store the file link answers 404 (existing behaviour of
  members-only files, same as workshop slides), so open a file on the test server, not on the mock.
