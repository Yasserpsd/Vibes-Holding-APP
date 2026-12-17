import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import { RequestError } from '../auth/guard.js';
import { FORM_FILE_MAX_BYTES, FORM_FILE_TYPES, isFormFileKey } from '../forms/files.js';
import type { MediaStore, UploadTicket } from '../media/store.js';
import type { KV } from '../store.js';

/**
 * M365-17 «ملفاتي»: the member's own document library (commercial register, pitch deck, articles of association…).
 * He uploads a document once and attaches it to any form with a file field in one tap.
 *
 * Storage: the same private media store as the form attachments (M193), under `library/<contactId>/` — outside the
 * posts' `posts/` prefix (the media sweep never touches it) and outside `forms/` (the management's `/forms/files/`
 * route never serves it). The phone sends the bytes straight to the store with a ticket, then confirms; the confirm
 * reads the bytes back and checks their real type (magic bytes), so a renamed executable never stays.
 *
 * Privacy: only the owner of a file lists, renames, deletes, opens or attaches it. A file is opened through a
 * short-lived signed link (10 minutes) that names no member and no file name. No route lets the dashboard browse a
 * library: the management sees a document only once the member attached it to a request.
 *
 * Attaching COPIES the bytes into `forms/` (a new random key, like a fresh upload): the submitted request owns its
 * copy, so deleting the document from «ملفاتي» later never breaks a request the management already holds.
 */
export const LIBRARY_KINDS = ['cr', 'deck', 'articles', 'other'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];
/** The same types as a form attachment, so every library file can be attached to every file field. */
export const LIBRARY_TYPES: Record<string, string> = FORM_FILE_TYPES;
export const LIBRARY_MAX_BYTES = FORM_FILE_MAX_BYTES;
export const LIBRARY_MAX_FILES = 30;
const PENDING_MS = 2 * 3_600_000;
const LINK_MS = 10 * 60_000;
const PREFIX = 'library/';
const kvKey = (contactId: number) => `memberFiles:${contactId}`;

const MESSAGES = {
  unavailable: 'رفع الملفات غير متاح حاليًا، حاول لاحقًا',
  badType: 'نوع الملف غير مدعوم: ارفع ملف PDF أو PowerPoint أو Word أو صورة JPG أو PNG',
  tooLarge: 'حجم الملف أكبر من 25 ميجابايت',
  tooMany: 'بلغت الحد الأعلى لملفاتك (30 ملفًا)، احذف ملفًا لا تحتاجه ثم أعد المحاولة',
  notFound: 'الملف غير موجود',
  notUploaded: 'لم يكتمل رفع الملف، ارفعه من جديد',
  mismatch: 'محتوى الملف لا يطابق نوعه، ارفع الملف الأصلي بصيغة PDF أو PowerPoint أو Word أو صورة JPG أو PNG',
  linkExpired: 'انتهت صلاحية رابط الملف، افتحه من «ملفاتي» من جديد',
} as const;
export const LIBRARY_MESSAGES = MESSAGES;

export const libraryUploadSchema = z.object({
  filename: z.string().trim().max(300).default(''),
  contentType: z.string().trim().toLowerCase().min(3).max(120),
  size: z.number().int().positive(),
  kind: z.enum(LIBRARY_KINDS).default('other'),
  label: z.string().trim().max(80).default(''),
});
export type LibraryUploadInput = z.infer<typeof libraryUploadSchema>;

/** No `.default()` here: a rename that sends only the label must not reset the kind (memory: zod4 partial defaults). */
export const libraryUpdateSchema = z
  .object({ label: z.string().trim().max(80).optional(), kind: z.enum(LIBRARY_KINDS).optional() })
  .refine((value) => value.label !== undefined || value.kind !== undefined);

type StoredFile = {
  id: string;
  key: string;
  kind: LibraryKind;
  label: string;
  filename: string;
  contentType: string;
  size: number;
  createdAt: string;
  state: 'pending' | 'ready';
};
type Library = { files: StoredFile[] };

/** What the member's app receives: never the storage key. */
export type LibraryFile = { id: string; kind: LibraryKind; label: string; filename: string; contentType: string; size: number; createdAt: string };

function publicFile(file: StoredFile): LibraryFile {
  return { id: file.id, kind: file.kind, label: file.label, filename: file.filename, contentType: file.contentType, size: file.size, createdAt: file.createdAt };
}

/** A display name only: no folders, no control characters, no bidi overrides; the stored key never uses it. */
export function cleanFilename(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '').trim().slice(0, 120);
}

const OLE2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/** True when the bytes really are the declared type (magic bytes; Office Open XML = a zip holding its own folder). */
export function sniffMatches(body: Buffer, contentType: string): boolean {
  switch (LIBRARY_TYPES[contentType]) {
    case 'pdf':
      return body.subarray(0, 1024).includes('%PDF-');
    case 'png':
      return body.subarray(0, 8).equals(PNG);
    case 'jpg':
      return body.length > 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
    case 'doc':
    case 'ppt':
      return body.subarray(0, 8).equals(OLE2);
    case 'docx':
      return body.subarray(0, 4).equals(ZIP) && body.includes('[Content_Types].xml') && body.includes('word/');
    case 'pptx':
      return body.subarray(0, 4).equals(ZIP) && body.includes('[Content_Types].xml') && body.includes('ppt/');
    default:
      return false;
  }
}

export type MemberFilesOptions = {
  kv: KV;
  store: MediaStore;
  /** The public origin of this server (the open links and the attached copies' links). */
  origin: string;
  enabled: boolean;
  /** The form attachment link of a `forms/` key (FormFiles.linkFor). */
  formLink: (key: string) => string;
};

export class MemberFiles {
  private readonly secret = randomBytes(32);
  private readonly chains = new Map<number, Promise<unknown>>();

  constructor(private readonly options: MemberFilesOptions) {}

  get store(): MediaStore {
    return this.options.store;
  }

  /** One read-modify-write at a time per member, so two quick taps never lose a file. */
  private locked<T>(contactId: number, work: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(contactId) ?? Promise.resolve();
    const next = previous.then(work, work);
    const tail = next.catch(() => undefined);
    this.chains.set(contactId, tail);
    void tail.then(() => {
      if (this.chains.get(contactId) === tail) this.chains.delete(contactId);
    });
    return next;
  }

  private async load(contactId: number): Promise<Library> {
    return (await this.options.kv.get<Library>(kvKey(contactId))) ?? { files: [] };
  }

  private async save(contactId: number, library: Library): Promise<void> {
    if (library.files.length === 0) await this.options.kv.delete(kvKey(contactId));
    else await this.options.kv.set(kvKey(contactId), library);
  }

  /** Drops uploads that were started and never confirmed (their bytes too, if any arrived). */
  private async prune(library: Library, now: number): Promise<boolean> {
    const stale = library.files.filter((file) => file.state === 'pending' && now - Date.parse(file.createdAt) > PENDING_MS);
    if (stale.length === 0) return false;
    for (const file of stale) await this.options.store.remove(file.key).catch(() => undefined);
    library.files = library.files.filter((file) => !stale.includes(file));
    return true;
  }

  async list(contactId: number, now = new Date()): Promise<LibraryFile[]> {
    return this.locked(contactId, async () => {
      const library = await this.load(contactId);
      if (await this.prune(library, now.getTime())) await this.save(contactId, library);
      return library.files
        .filter((file) => file.state === 'ready')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(publicFile);
    });
  }

  async startUpload(contactId: number, input: LibraryUploadInput, now = new Date()): Promise<{ file: LibraryFile; upload: UploadTicket }> {
    if (!this.options.enabled) throw new RequestError('uploads_unavailable', MESSAGES.unavailable, 503);
    const extension = LIBRARY_TYPES[input.contentType];
    if (!extension) throw new RequestError('unsupported_type', MESSAGES.badType);
    if (input.size > LIBRARY_MAX_BYTES) throw new RequestError('too_large', MESSAGES.tooLarge);
    return this.locked(contactId, async () => {
      const library = await this.load(contactId);
      await this.prune(library, now.getTime());
      if (library.files.length >= LIBRARY_MAX_FILES) throw new RequestError('too_many', MESSAGES.tooMany, 409);
      const id = randomUUID();
      const file: StoredFile = {
        id,
        key: `${PREFIX}${contactId}/${id}.${extension}`,
        kind: input.kind,
        label: input.label,
        filename: cleanFilename(input.filename) || `file.${extension}`,
        contentType: input.contentType,
        size: input.size,
        createdAt: now.toISOString(),
        state: 'pending',
      };
      const upload = await this.options.store.ticket(file.key, file.contentType, LIBRARY_MAX_BYTES);
      library.files.push(file);
      await this.save(contactId, library);
      return { file: publicFile(file), upload };
    });
  }

  /** The bytes arrived: check their size and their real type, then the file joins the library. */
  async confirm(contactId: number, id: string): Promise<LibraryFile> {
    return this.locked(contactId, async () => {
      const library = await this.load(contactId);
      const file = library.files.find((entry) => entry.id === id);
      if (!file) throw new RequestError('not_found', MESSAGES.notFound, 404);
      if (file.state === 'ready') return publicFile(file);
      const object = await this.options.store.read(file.key);
      if (!object || object.body.length === 0) throw new RequestError('not_uploaded', MESSAGES.notUploaded);
      const refuse = async (error: RequestError): Promise<never> => {
        await this.options.store.remove(file.key).catch(() => undefined);
        library.files = library.files.filter((entry) => entry !== file);
        await this.save(contactId, library);
        throw error;
      };
      if (object.body.length > LIBRARY_MAX_BYTES) return refuse(new RequestError('too_large', MESSAGES.tooLarge));
      if (!sniffMatches(object.body, file.contentType)) return refuse(new RequestError('unsupported_type', MESSAGES.mismatch));
      file.state = 'ready';
      file.size = object.body.length;
      await this.save(contactId, library);
      return publicFile(file);
    });
  }

  async update(contactId: number, id: string, change: { label?: string; kind?: LibraryKind }): Promise<LibraryFile> {
    return this.locked(contactId, async () => {
      const library = await this.load(contactId);
      const file = library.files.find((entry) => entry.id === id && entry.state === 'ready');
      if (!file) throw new RequestError('not_found', MESSAGES.notFound, 404);
      if (change.label !== undefined) file.label = change.label;
      if (change.kind !== undefined) file.kind = change.kind;
      await this.save(contactId, library);
      return publicFile(file);
    });
  }

  async remove(contactId: number, id: string): Promise<void> {
    await this.locked(contactId, async () => {
      const library = await this.load(contactId);
      const file = library.files.find((entry) => entry.id === id);
      if (!file) throw new RequestError('not_found', MESSAGES.notFound, 404);
      await this.options.store.remove(file.key);
      library.files = library.files.filter((entry) => entry !== file);
      await this.save(contactId, library);
    });
  }

  private async ready(contactId: number, id: string): Promise<StoredFile> {
    const file = (await this.load(contactId)).files.find((entry) => entry.id === id && entry.state === 'ready');
    if (!file) throw new RequestError('not_found', MESSAGES.notFound, 404);
    return file;
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.secret).update(payload).digest('base64url').slice(0, 27);
  }

  /** A short-lived link that opens the file in the in-app browser (it cannot send the session header). */
  async openLink(contactId: number, id: string, now = Date.now()): Promise<{ url: string; expiresAt: string }> {
    await this.ready(contactId, id);
    const expires = now + LINK_MS;
    // Compact (route params stop at 100 characters): member, file id without dashes, expiry, all base36/hex.
    const payload = `${contactId.toString(36)}-${id.replace(/-/g, '')}-${expires.toString(36)}`;
    return { url: `${this.options.origin}/api/files/open/${payload}.${this.sign(payload)}`, expiresAt: new Date(expires).toISOString() };
  }

  /** The file behind an open link; null when the link is forged, expired or its file is gone. */
  async resolve(token: string, now = Date.now()): Promise<{ key: string; contentType: string; filename: string } | null> {
    const [payload, signature] = token.split('.');
    if (!payload || !signature) return null;
    const expected = Buffer.from(this.sign(payload));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    const match = /^([0-9a-z]+)-([0-9a-f]{32})-([0-9a-z]+)$/.exec(payload);
    if (!match) return null;
    const contactId = parseInt(match[1]!, 36);
    const hex = match[2]!;
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    if (parseInt(match[3]!, 36) < now) return null;
    const file = (await this.load(contactId)).files.find((entry) => entry.id === id && entry.state === 'ready');
    return file ? { key: file.key, contentType: file.contentType, filename: file.filename } : null;
  }

  /**
   * Attaches a library file to a form: the bytes are copied to a fresh `forms/` key and the answer is that copy's
   * management link — exactly what a direct upload would have given. The caller checks the form takes files.
   */
  async attach(contactId: number, id: string, now = new Date()): Promise<{ url: string; name: string; size: number }> {
    if (!this.options.enabled) throw new RequestError('uploads_unavailable', MESSAGES.unavailable, 503);
    const file = await this.ready(contactId, id);
    const object = await this.options.store.read(file.key);
    if (!object) throw new RequestError('not_found', MESSAGES.notFound, 404);
    const month = now.toISOString().slice(0, 7).replace('-', '/');
    const key = `forms/${month}/${randomUUID()}.${LIBRARY_TYPES[file.contentType]}`;
    if (!isFormFileKey(key)) throw new RequestError('unsupported_type', MESSAGES.badType);
    await this.options.store.put(key, object.body, file.contentType);
    return { url: this.options.formLink(key), name: file.filename, size: object.body.length };
  }

  /** M216: the account was deleted — every document and every unfinished upload of it goes. */
  async forgetContact(contactId: number): Promise<void> {
    await this.locked(contactId, async () => {
      const library = await this.load(contactId);
      const keys = new Set(library.files.map((file) => file.key));
      for (const object of await this.options.store.list(`${PREFIX}${contactId}/`)) keys.add(object.key);
      for (const key of keys) await this.options.store.remove(key).catch(() => undefined);
      await this.options.kv.delete(kvKey(contactId));
    });
  }
}
