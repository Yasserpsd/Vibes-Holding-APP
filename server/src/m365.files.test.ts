import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import sharp from 'sharp';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { cleanFilename, kindForLabel, LIBRARY_MAX_FILES, sniffMatches } from './files/library.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { LogMailer } from './mail/mailer.js';
import { MemoryKV } from './store.js';

/** M365-17 «ملفاتي»: the member's own documents, uploaded once and attached to any form with a file field. */
const PUBLIC_URL = 'http://localhost:3000';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....[Content_Types].xml....word/document.xml....')]);
const EXE = Buffer.from('MZ\x90\x00\x03\x00\x00\x00 This program cannot be run in DOS mode');
const PDF_TYPE = 'application/pdf';
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const kv = new MemoryKV();
const hub = new MockHubClient({ seed: true });
let built: BuiltApp;
let app: BuiltApp['app'];
let uploadsDir = '';
let adminToken = '';
let caller = 0;

type Ticket = { file: { id: string; kind: string; label: string; filename: string }; upload: { url: string; headers: Record<string, string> } };

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>, token?: string) => {
  caller += 1;
  return app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.36.5.${(caller % 250) + 1}`, headers: token ? { authorization: `Bearer ${token}` } : {} });
};

let phone = 8365100;
async function signUp(email: string): Promise<{ token: string; id: number }> {
  phone += 1;
  const registered = await call('POST', '/api/auth/register', { name: 'سلطان العتيبي', country: 'sa', phone: `055${phone}`, email, password: 'secret123', persona: 'investor', job: 'مدير استثمار' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const id = verified.json().me.id as number;
  const token = verified.json().token as string;
  // The mock makes every verified account an admin: a plain member is set back by hand.
  if (!email.includes('admin')) {
    const contact = (hub as unknown as { state: { contacts: Map<number, { role: string }> } }).state.contacts.get(id);
    if (contact) contact.role = 'member';
    await call('GET', '/api/me?fresh=1', undefined, token);
  }
  return { token, id };
}

/** Starts an upload, sends the bytes and confirms; returns the confirm answer. */
async function store(token: string, body: Buffer, contentType: string, extra: Record<string, unknown> = {}) {
  const ticket = await call('POST', '/api/me/files/upload', { filename: 'doc', contentType, size: body.length, ...extra }, token);
  assert.equal(ticket.statusCode, 201, ticket.body);
  const { file, upload } = ticket.json() as Ticket;
  const put = await app.inject({ method: 'PUT', url: upload.url.slice(PUBLIC_URL.length), headers: upload.headers, payload: body });
  assert.equal(put.statusCode, 204, put.body);
  return { id: file.id, confirmed: await call('POST', `/api/me/files/${file.id}/confirm`, {}, token) };
}

async function libraryFiles(): Promise<string[]> {
  const entries = await readdir(join(uploadsDir, 'library'), { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

before(async () => {
  uploadsDir = await mkdtemp(join(tmpdir(), 'm365-files-'));
  const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PUBLIC_URL, UPLOADS_DIR: uploadsDir, NOTIFY_EMAIL: 'admin@vcmem.com' });
  built = await buildApp({ config, kv, hub, mailer: new LogMailer() });
  app = built.app;
  adminToken = (await signUp('m365files.admin@gmail.com')).token;
});

after(async () => {
  await app.close();
  await rm(uploadsDir, { recursive: true, force: true });
});

test('M365-17: the bytes must really be the declared type', () => {
  assert.ok(sniffMatches(PDF, PDF_TYPE));
  assert.ok(sniffMatches(PNG, 'image/png'));
  assert.ok(sniffMatches(DOCX, DOCX_TYPE));
  assert.ok(!sniffMatches(EXE, PDF_TYPE));
  assert.ok(!sniffMatches(PDF, 'image/png'));
  assert.ok(!sniffMatches(DOCX, 'application/vnd.openxmlformats-officedocument.presentationml.presentation'));
  assert.ok(!sniffMatches(PDF, 'application/x-msdownload'));
  assert.equal(cleanFilename('C:\\x\\..\\السجل\u202e.pdf'), 'السجل.pdf');
});

test('M365-17: a session, a supported type and a sane size are required', async () => {
  const { token } = await signUp('m365files.limits@example.com');
  assert.equal((await call('GET', '/api/me/files')).statusCode, 401);
  assert.equal((await call('POST', '/api/me/files/upload', { filename: 'a.pdf', contentType: PDF_TYPE, size: 10 })).statusCode, 401);
  assert.equal((await call('POST', '/api/me/files/upload', { filename: 'a.exe', contentType: 'application/x-msdownload', size: 10 }, token)).statusCode, 400);
  assert.equal((await call('POST', '/api/me/files/upload', { filename: 'a.sh', contentType: 'text/x-shellscript', size: 10 }, token)).statusCode, 400);
  assert.equal((await call('POST', '/api/me/files/upload', { filename: 'a.pdf', contentType: PDF_TYPE, size: 26 * 1024 * 1024 }, token)).statusCode, 400);
  assert.equal((await call('POST', '/api/me/files/upload', { filename: 'a.pdf', contentType: PDF_TYPE, size: 10, kind: 'passport' }, token)).statusCode, 400);

  // An executable renamed to .pdf is refused at the confirm, and nothing of it stays.
  const before = (await libraryFiles()).length;
  const { confirmed } = await store(token, EXE, PDF_TYPE);
  assert.equal(confirmed.statusCode, 400, confirmed.body);
  assert.equal(confirmed.json().error.code, 'unsupported_type');
  assert.equal((await libraryFiles()).length, before);
  assert.deepEqual((await call('GET', '/api/me/files', undefined, token)).json().files, []);

  // A confirm before the bytes arrived is refused.
  const early = await call('POST', '/api/me/files/upload', { filename: 'a.pdf', contentType: PDF_TYPE, size: PDF.length }, token);
  assert.equal((await call('POST', `/api/me/files/${(early.json() as Ticket).file.id}/confirm`, {}, token)).statusCode, 400);

  // The count cap counts unfinished uploads too.
  for (let index = 1; index < LIBRARY_MAX_FILES; index += 1) {
    assert.equal((await call('POST', '/api/me/files/upload', { filename: 'a.pdf', contentType: PDF_TYPE, size: 10 }, token)).statusCode, 201);
  }
  const over = await call('POST', '/api/me/files/upload', { filename: 'a.pdf', contentType: PDF_TYPE, size: 10 }, token);
  assert.equal(over.statusCode, 409, over.body);
  assert.equal(over.json().error.code, 'too_many');
});

test('M365-17: upload, list, rename, open, and the answers are never cached', async () => {
  const { token } = await signUp('m365files.flow@example.com');
  const { id, confirmed } = await store(token, PDF, PDF_TYPE, { filename: 'السجل التجاري.pdf', kind: 'cr' });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  assert.equal(confirmed.headers['cache-control'], 'no-store');

  const listed = await call('GET', '/api/me/files', undefined, token);
  assert.equal(listed.headers['cache-control'], 'no-store');
  const files = listed.json().files as Array<Record<string, unknown>>;
  assert.equal(files.length, 1);
  assert.equal(files[0]?.filename, 'السجل التجاري.pdf');
  assert.equal(files[0]?.kind, 'cr');
  assert.equal(files[0]?.size, PDF.length);
  assert.ok(!('key' in (files[0] ?? {})), 'the storage key never leaves the server');

  // A rename that sends only the label keeps the kind.
  const renamed = await call('PATCH', `/api/me/files/${id}`, { label: 'سجل 2026' }, token);
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal(renamed.json().file.label, 'سجل 2026');
  assert.equal(renamed.json().file.kind, 'cr');
  assert.equal((await call('PATCH', `/api/me/files/${id}`, {}, token)).statusCode, 400);

  const link = await call('POST', `/api/me/files/${id}/link`, {}, token);
  assert.equal(link.statusCode, 200, link.body);
  const url = link.json().url as string;
  assert.match(url, /^http:\/\/localhost:3000\/api\/files\/open\/[\w-]+\.[\w-]+$/);
  assert.doesNotMatch(url, /\.pdf|library|السجل|%D8/, 'the link names no file and no member');
  const opened = await app.inject({ method: 'GET', url: url.slice(PUBLIC_URL.length) });
  assert.equal(opened.statusCode, 200);
  assert.equal(opened.headers['content-type'], PDF_TYPE);
  assert.equal(opened.headers['cache-control'], 'no-store');
  assert.deepEqual(opened.rawPayload, PDF);

  // A forged link opens nothing; neither does the public media route.
  const [payload] = url.split('/api/files/open/')[1]!.split('.');
  assert.equal((await app.inject({ method: 'GET', url: `/api/files/open/${payload}.forged` })).statusCode, 404);
  for (const name of await libraryFiles()) {
    assert.notEqual((await app.inject({ method: 'GET', url: `/media/library/${name}` })).statusCode, 200);
  }
});

test('M365-17: member A never reaches member B’s file', async () => {
  const a = await signUp('m365files.a@example.com');
  const b = await signUp('m365files.b@example.com');
  const { id } = await store(a.token, PDF, PDF_TYPE, { kind: 'deck' });
  assert.deepEqual((await call('GET', '/api/me/files', undefined, b.token)).json().files, []);
  assert.equal((await call('POST', `/api/me/files/${id}/confirm`, {}, b.token)).statusCode, 404);
  assert.equal((await call('PATCH', `/api/me/files/${id}`, { label: 'x' }, b.token)).statusCode, 404);
  assert.equal((await call('POST', `/api/me/files/${id}/link`, {}, b.token)).statusCode, 404);
  assert.equal((await call('POST', `/api/me/files/${id}/attach`, { form: 'success-partners' }, b.token)).statusCode, 404);
  assert.equal((await call('DELETE', `/api/me/files/${id}`, undefined, b.token)).statusCode, 404);
  // Still there for A, untouched.
  const mine = (await call('GET', '/api/me/files', undefined, a.token)).json().files as Array<{ id: string; label: string }>;
  assert.deepEqual(mine.map((file) => [file.id, file.label]), [[id, '']]);
  // No dashboard route lists a member's library.
  for (const url of ['/api/admin/files', `/api/admin/members/${a.id}/files`, '/api/admin/library']) {
    assert.equal((await call('GET', url, undefined, adminToken)).statusCode, 404, url);
  }
});

test('M365-17: an attached copy outlives the deleted library file', async () => {
  const { token } = await signUp('m365files.attach@example.com');
  const { id } = await store(token, DOCX, DOCX_TYPE, { filename: 'عقد التأسيس.docx', kind: 'articles' });
  // A form without a file field takes no attachment.
  assert.equal((await call('POST', `/api/me/files/${id}/attach`, { form: 'workshop' }, token)).statusCode, 404);
  const attached = await call('POST', `/api/me/files/${id}/attach`, { form: 'success-partners' }, token);
  assert.equal(attached.statusCode, 201, attached.body);
  const { url, name } = attached.json() as { url: string; name: string };
  assert.equal(name, 'عقد التأسيس.docx');
  assert.match(url, /^http:\/\/localhost:3000\/forms\/files\/forms\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.docx$/);

  assert.equal((await call('DELETE', `/api/me/files/${id}`, undefined, token)).statusCode, 200);
  assert.deepEqual((await call('GET', '/api/me/files', undefined, token)).json().files, []);
  const copy = await app.inject({ method: 'GET', url: url.slice(PUBLIC_URL.length) });
  assert.equal(copy.statusCode, 200);
  assert.deepEqual(copy.rawPayload, DOCX);
});

test('M365-17: a deleted account takes its documents with it', async () => {
  const member = await signUp('m365files.deleted@example.com');
  await store(member.token, PDF, PDF_TYPE);
  await store(member.token, PNG, 'image/png');
  // An unfinished upload goes too.
  const pending = await call('POST', '/api/me/files/upload', { filename: 'x.pdf', contentType: PDF_TYPE, size: PDF.length }, member.token);
  const ticket = pending.json() as Ticket;
  await app.inject({ method: 'PUT', url: ticket.upload.url.slice(PUBLIC_URL.length), headers: ticket.upload.headers, payload: PDF });
  const folder = join(uploadsDir, 'library', String(member.id));
  assert.equal((await readdir(folder)).length, 3);

  const removed = await call('POST', `/api/admin/accounts/${member.id}/delete`, { note: 'مخالفة شروط الاستخدام', confirm: true }, adminToken);
  assert.equal(removed.statusCode, 200, removed.body);
  assert.deepEqual(await readdir(folder).catch(() => []), []);
  assert.equal(await kv.get(`memberFiles:${member.id}`), null);
});

// Owner (2026-12-17: «لو حد رفع مرة اي ملفات تكون متخزنه اوتوماتيك في ملفاتي… حتى لو صورتي»).
test('M365-17: a form field names its shelf by its label, in both languages', () => {
  assert.equal(kindForLabel('السجل التجاري: ملف PDF أو صورة'), 'cr');
  assert.equal(kindForLabel('سجل تجاري'), 'cr');
  assert.equal(kindForLabel('Commercial registration: PDF or picture'), 'cr');
  assert.equal(kindForLabel('عقد التأسيس: ملف PDF أو صورة'), 'articles');
  assert.equal(kindForLabel('Articles of association'), 'articles');
  assert.equal(kindForLabel('ملف Pitch Deck أو ملخص الجدوى: PDF أو PowerPoint أو Word أو صورة'), 'deck');
  assert.equal(kindForLabel('العرض التقديمي'), 'deck');
  assert.equal(kindForLabel('الصورة الشخصية'), 'photo');
  assert.equal(kindForLabel('Profile photo'), 'photo');
  // «صورة» alone (a picture OF a document) and anything unknown stay on the general shelf.
  assert.equal(kindForLabel('صورة الهوية'), 'other');
  assert.equal(kindForLabel('مرفق'), 'other');
});

test('M365-17: a form upload is kept in «ملفاتي» by itself, on its shelf, and never twice', async () => {
  const { token } = await signUp('m365files.auto@example.com');
  const other = await signUp('m365files.auto2@example.com');
  // An ordinary form attachment (M193): ticket, bytes.
  const ticket = await call('POST', '/api/forms/success-partners/upload', { filename: 'السجل التجاري 2026.pdf', contentType: PDF_TYPE, size: PDF.length }, token);
  assert.equal(ticket.statusCode, 201, ticket.body);
  const { url, upload } = ticket.json() as { url: string; upload: { url: string; headers: Record<string, string> } };
  assert.equal((await app.inject({ method: 'PUT', url: upload.url.slice(PUBLIC_URL.length), headers: upload.headers, payload: PDF })).statusCode, 204);

  // The app tells the server right after the upload: the document joins the library on the field's shelf.
  const body = { form: 'success-partners', field: 'crFile', url, filename: 'السجل التجاري 2026.pdf' };
  assert.equal((await call('POST', '/api/me/files/import', body)).statusCode, 401);
  const kept = await call('POST', '/api/me/files/import', body, token);
  assert.equal(kept.statusCode, 200, kept.body);
  assert.equal(kept.headers['cache-control'], 'no-store');
  assert.equal(kept.json().added, true);
  assert.deepEqual({ kind: kept.json().file.kind, filename: kept.json().file.filename, size: kept.json().file.size }, { kind: 'cr', filename: 'السجل التجاري 2026.pdf', size: PDF.length });
  const list = async (who = token) => ((await call('GET', '/api/me/files', undefined, who)).json().files as { id: string; kind: string }[]);
  assert.deepEqual((await list()).map((file) => file.kind), ['cr']);
  // The member renames it and moves it to another shelf, as with a file he uploaded there himself.
  const id = kept.json().file.id as string;
  assert.equal((await call('PATCH', `/api/me/files/${id}`, { label: 'سجل الشركة', kind: 'articles' }, token)).json().file.kind, 'articles');

  // The same document again — told twice, or attached FROM the library to another field — adds nothing.
  assert.equal((await call('POST', '/api/me/files/import', body, token)).json().added, false);
  const copy = await call('POST', `/api/me/files/${id}/attach`, { form: 'success-partners' }, token);
  assert.equal(copy.statusCode, 201, copy.body);
  const again = await call('POST', '/api/me/files/import', { ...body, field: 'articlesFile', url: copy.json().url }, token);
  assert.deepEqual({ added: again.json().added, id: again.json().file.id }, { added: false, id });
  assert.equal((await list()).length, 1);

  // Only a form's own file field, and only a form attachment that really arrived.
  assert.equal((await call('POST', '/api/me/files/import', { ...body, form: 'workshop' }, token)).statusCode, 404);
  assert.equal((await call('POST', '/api/me/files/import', { ...body, field: 'summary' }, token)).statusCode, 404);
  for (const bad of ['https://example.com/x.pdf', `${PUBLIC_URL}/forms/files/forms/2026/12/00000000-0000-4000-8000-000000000000.pdf`, `${PUBLIC_URL}/media/posts/x.pdf`]) {
    const refused = await call('POST', '/api/me/files/import', { ...body, url: bad }, token);
    assert.deepEqual([refused.statusCode, refused.json().file, refused.json().added], [200, null, false], bad);
  }
  // Another member's library is untouched.
  assert.deepEqual(await list(other.token), []);
});

test('M365-17: the picture a member uploads is kept with his documents', async () => {
  const { token } = await signUp('m365files.photo@example.com');
  const picture = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#335577' } }).jpeg().toBuffer();
  const sent = await call('POST', '/api/me/picture/photo', { contentType: 'image/jpeg', data: picture.toString('base64') }, token);
  assert.equal(sent.statusCode, 201, sent.body);
  // Kept in the background: the upload's answer never waits for it.
  let files: { kind: string; filename: string; size: number }[] = [];
  for (let tries = 0; tries < 50 && files.length === 0; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    files = (await call('GET', '/api/me/files', undefined, token)).json().files;
  }
  assert.equal(files.length, 1);
  assert.equal(files[0]?.kind, 'photo');
  assert.match(files[0]?.filename ?? '', /^photo-\d{4}-\d{2}-\d{2}\.jpg$/);
  assert.equal(files[0]?.size, picture.length);
});
