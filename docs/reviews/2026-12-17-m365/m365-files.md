# M365 (17) «ملفاتي» — session `m365-files`

The member uploads a document once (commercial register, pitch deck, articles of association, other) and attaches it to any form with a file field in one tap. The work covers the server and the app. The dashboard was not touched.

## What exists (mapped first)
- **The only form attachment in the app** is `FormFileField` (M193). `FormEmbed` draws it for every dashboard form with a `file` field; today that is Success Partners: deck, commercial register and articles.
- **How a form upload works:** `POST /api/forms/:key/upload` gives a ticket, and the phone sends the bytes straight to the **private Railway bucket** (S3, `durable: true`) under `forms/YYYY/MM/<uuid>.<ext>`. The answer is the capability link `/forms/files/<key>`, which only the management sees.
- **Not form attachments** (left alone):
  - The advisor's `FileButton` (a chat attachment).
  - Member pictures (M315: base64 through the server to `avatars`).
- `expo-document-picker` is **already installed** and has been in the binaries since M151. No new package, no npm install, no `app/package.json` change.

## What was built
**Server: `server/src/files/library.ts` and `server/src/files/routes.ts` (new)**
- **Storage:** the same media store, under `library/<contactId>/<uuid>.<ext>`.
  - Outside `posts/`, so the media sweep never sees it.
  - Outside `forms/`, so `/forms/files` never serves it.
  - `/media/*` refuses it (tested).
- **Metadata:** kv `memberFiles:<contactId>`. It holds id, kind, label, file name, type, size, date and state.
- **Routes.** All need the session, answer only about the caller's own files, and send `Cache-Control: no-store`.
  - `GET /api/me/files`: the list. The storage key is never sent.
  - `POST /api/me/files/upload {filename, contentType, size, kind, label}`: returns a ticket, and the bytes go straight to the bucket.
  - `POST /api/me/files/:id/confirm`: reads the bytes back and **sniffs the real type** by magic bytes:
    - PDF `%PDF-`, PNG, JPEG;
    - OLE2 for doc/ppt;
    - a zip with `[Content_Types].xml` plus `word/` or `ppt/` for docx/pptx.
    - A mismatch (for example a renamed .exe) is deleted at once and answers 400.
  - `PATCH /api/me/files/:id {label?, kind?}`: the schema has no `.default()`, so a label-only rename keeps the kind (the zod4 pitfall).
  - `DELETE /api/me/files/:id`
  - `POST /api/me/files/:id/link`: returns a **10-minute signed link**, `/api/files/open/<token>`, for the in-app browser, which cannot send the session.
    - The token holds no file name. Its signature uses a per-process secret, so a restart ends open links.
    - With the bucket it answers a 302 to a presigned URL; on the disk store it streams with `nosniff`.
  - `POST /api/me/files/:id/attach {form}`: the form must have a file field (same rule as a direct upload).
- **Limits:**
  - Types are the same whitelist as form files: PDF, PPT/PPTX, DOC/DOCX, JPG, PNG. Nothing executable is allowed.
  - 25 MB per file.
  - 30 files per member. Unfinished uploads count; ones older than 2 hours are pruned along with their bytes.
- **Attach = COPY (decision).** The bytes are copied to a fresh `forms/YYYY/MM/<uuid>.<ext>` key. The answer is that copy's normal `/forms/files/` link, exactly what a direct upload gives. Deleting the document from «ملفاتي» later never breaks a request already submitted (tested).
- **Dashboard:** no route lists or browses a library (tested). The management sees a document only as an attachment of a request it already sees.
- **Logs:** nothing is logged. Request logs show only uuids and the short-lived token; file names never appear in a URL.
- **Account deletion:** the dashboard's immediate delete (M216, which is also how the M117 30-day request is executed) now removes every library object under `library/<id>/`, including unfinished uploads, and the kv record (tested).
- Hard rule 4 is untouched: this is the member's own library, not the Projects Bank decks.

**App**
- **`app/src/api/files.ts` (new):** the API, `useMyFiles`, the upload (ticket → bytes → confirm, with progress and cancel), the guarded document picker and size formatting.
- **`app/src/app/files.tsx` (new), the «ملفاتي» page:**
  - Upload: tap «رفع ملف», pick the kind (السجل التجاري / العرض التقديمي / عقد التأسيس / أخرى), and the picker opens.
  - Files are grouped by kind, each with فتح (in-app browser), تعديل الاسم (a sheet with the name field and kind chips; `KeyboardAvoidingView` uses `height` inside the Modal on Android), and حذف (confirm dialog).
  - Guests see the locked notice. Styles are themed through `themedStyles` (light and dark).
  - No always-visible form help (form-hints-on-tap). The empty-state line shows only while the list is empty.
- **`app/src/components/MyFilesSheet.tsx` (new):** the «اختر من ملفاتي» bottom sheet, with a «إدارة ملفاتي» button that opens the page.
- **`FormFileField.tsx`:** «اختر من ملفاتي» now sits beside «إرفاق ملف». One tap attaches through `/attach`, and the field gets the copy's link like a normal upload.
- **Older binaries without the document picker:**
  - The form field shows the existing notice plus «اختر من ملفاتي», so existing library files can still be attached.
  - The «ملفاتي» page hides the upload button and shows a short notice.
  - The native module is looked up with `requireOptionalNativeModule('ExpoDocumentPicker')` before any `require`, so this is OTA-safe.

## Files touched
New:
- `server/src/files/library.ts`
- `server/src/files/routes.ts`
- `server/src/m365.files.test.ts`
- `app/src/api/files.ts`
- `app/src/app/files.tsx`
- `app/src/components/MyFilesSheet.tsx`

Shared files (only my own lines added):
- `server/src/app.ts`: 2 imports after `formsRoutes`; `const memberFiles = new MemberFiles(...)` after `forms.attachFiles(formFiles)`; `app.register(memberFilesRoutes, …)` and `dashboard.addForgetter(memberFiles)` after `formsRoutes` registration. All are marked `M365-17`.
- `server/src/dashboard/service.ts`: a new `forgetters` list and `addForgetter()` under `setDirectory()`, plus one line in `deleteAccount()` after `directory?.forgetContact`. I used a separate hook so I did not edit the long `setDirectory` line that other sessions write.
- `server/src/errorEnglish.ts`: 5 English twins under the forms block.
- `app/src/api/forms.ts`: appended `UploadTicket` type and `sendToUploadTicket()`. Existing code is unchanged and the file stays CRLF.
- `app/src/components/FormFileField.tsx`: the library button, the sheet and the no-picker branch.
- `app/src/app/(tabs)/account.tsx`: one `MenuRow` «ملفاتي» after «طلباتي».
- `app/src/app/_layout.tsx`: one `Stack.Screen name="files"` after `picture`.
- `app/src/i18n/strings/ar.json` and `en.json`: 24 `files.*` keys appended at the end. `npm run strings` was **not** run; integration does it.

Unchanged:
- Packages, native modules and config: no changes.
- Env vars: none new.
- Migrations: none (kv documents only).

## Checks
- **Server:** `tsc --noEmit` passes. `m365.files.test.ts` (6 tests) plus `m122.lang`, `m193.formfile` and `m216.delete` give 26/26 passing.
  - The new tests cover: sniffing; no session → 401; exe/shell/oversize/unknown kind → 400; a renamed executable refused and removed; confirm before the bytes arrive → 400; the 30-file cap → 409; the full flow with `no-store`; the open link names no file and a forged one gets 404; **A cannot list, confirm, rename, open, attach or delete B's file (404)**; no admin library route; **attach then delete, and the copy still serves**; **account deletion removes the files and the kv record**.
- **App:** `tsc --noEmit` passes; `expo lint` (full) passes.
- **Admin:** not touched.

## Owner decisions / proposals
1. **Off-site backup keeps copies (privacy risk).**
   - The M129 backup mirrors **every** bucket object, `library/` included, to the Hostinger box.
   - It never deletes a mirrored file, so a document the member deleted, or that went with a deleted account, stays in the backup.
   - Options: (a) exclude `library/` from the media mirror (the bucket is durable on its own), or (b) add a delete pass to the mirror.
   - I changed nothing in `backup/`. The same is already true of form attachments.
2. **Attached copies outlive a deleted account.** The copy belongs to the request; like every form submission, M216 does not erase it today. If the owner wants requests' attachments purged with the account, that is a separate change in `forms/`.
3. **Excel (xls/xlsx).** It was left out so that every library file is accepted by every form file field. Adding it means extending `FORM_FILE_TYPES` and its key pattern in `forms/files.ts`.
4. **The advisor's attachment button** (`FileButton`) could also offer «اختر من ملفاتي». It is not a form, so it was not built.
5. **Limits** of 30 files and 25 MB each are my choice, made conservatively.

## Not verified
- Not seen on an emulator or a phone (no emulator in this session). Still to look at:
  - the page and both sheets in RTL, light and dark;
  - the keyboard in the rename sheet on Android;
  - opening a PDF through the in-app browser with the presigned redirect.
- Not exercised against the real Railway bucket. Tests use the disk store. The S3 path reuses the same presigned POST/GET as M193, plus `GetObject`/`PutObject`, which the bucket client already uses for image variants.
- `/confirm` reads the whole object (up to 25 MB) into memory once, which is acceptable for single uploads.

## Owner steps on live systems
None beyond the normal flow: a push deploys the server, and the 2.0.0 store build carries the app.
