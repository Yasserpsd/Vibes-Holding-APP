import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import { LogMailer } from './mail/mailer.js';
import { MemoryKV } from './store.js';

// M16: the in-app registration forms (شركاء النجاح public, the workshop behind the account) and
// the dashboard's notification-recipients list over the NOTIFY_EMAIL fallback.
// M324: the شركاء النجاح pitch file is required, so the form needs the account and every submission attaches a file.
const PUBLIC_URL = 'http://localhost:3000';
const uploadsDir = mkdtempSync(join(tmpdir(), 'm16-uploads-'));
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'admin@vcmem.com', PUBLIC_URL, UPLOADS_DIR: uploadsDir });

/** The mock hub makes every verified account an admin; chosen ids become plain members here. */
class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  readonly members = new Set<number>();
  private readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    if (contact && this.members.has(contact.id)) return { ...response, contact: { ...contact, is_admin: 0, role: 'member' } };
    return response;
  }
}

const hub = new LeveledHub();
const mailer = new LogMailer();
let built: BuiltApp;
let app: BuiltApp['app'];
let memberToken = '';
let memberId = 0;
let adminToken = '';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown> | undefined, token?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), headers: bearer(token) });

/**
 * M338: شركاء النجاح takes one request at a time, so the management answers the waiting one before a test sends the
 * next (the same member registers several companies below).
 */
async function answered(): Promise<void> {
  const rows = (await get('/api/admin/forms', adminToken)).json().submissions as { id: string; formKey: string; contactId: number | null; status?: string }[];
  for (const row of rows.filter((entry) => entry.formKey === 'success-partners' && entry.contactId === memberId && entry.status !== 'done')) {
    assert.equal((await send('POST', `/api/admin/forms/${row.id}/status`, { status: 'done' }, adminToken)).statusCode, 200);
  }
}

const PARTNER_ANSWERS = {
  firstName: 'سالم',
  lastName: 'العتيبي',
  country: 'السعودية',
  city: 'الرياض',
  whatsapp: '+966500000001',
  email: 'salem@example.com',
  company: 'شركة تجربة',
  stage: 'بدأت بتحقيق دخل',
  sector: 'التجارة والتجزئة',
  summary: 'منصة تجارة متخصصة تبحث عن شركاء.',
  // M360: the website (a link or «لا يوجد») and the app question are required.
  website: 'https://example.com',
  hasApp: 'لا',

  ownership: '1',
  nda: '1',
  // M358: the two evaluation paths, tapped.
  pathEvents: '1',
  pathBank: '1',
};

/** Uploads one pitch file with the account's session and returns the link the form takes as its answer. */
async function deck(token: string): Promise<string> {
  const ticket = await send('POST', '/api/forms/success-partners/upload', { filename: 'deck.pdf', contentType: 'application/pdf', size: PDF.length }, token);
  assert.equal(ticket.statusCode, 201, ticket.body);
  const { url, upload } = ticket.json() as { url: string; upload: { url: string; headers: Record<string, string> } };
  const put = await app.inject({ method: 'PUT', url: upload.url.slice(PUBLIC_URL.length), headers: upload.headers, payload: PDF });
  assert.equal(put.statusCode, 204, put.body);
  return url;
}

async function signUp(email: string, phone: string): Promise<{ token: string; id: number }> {
  const registered = await send('POST', '/api/auth/register', { name: 'عضو النماذج', country: 'sa', phone, email, password: 'secret123', persona: 'entrepreneur', bio: 'حساب اختبار نماذج التسجيل داخل التطبيق.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

before(async () => {
  built = await buildApp({ config, kv: new MemoryKV(), hub, mailer });
  app = built.app;
  const member = await signUp('m16.member@gmail.com', '0558618841');
  memberToken = member.token;
  memberId = member.id;
  adminToken = (await signUp('m16.admin@gmail.com', '0558618842')).token;
  hub.members.add(memberId);
  await get('/api/me?fresh=1', memberToken);
});

after(async () => {
  await app.close();
  rmSync(uploadsDir, { recursive: true, force: true });
});

test('the definitions answer publicly, in both languages, and an unknown key is 404', async () => {
  const ar = await get('/api/forms/success-partners');
  assert.equal(ar.statusCode, 200);
  assert.equal(ar.json().form.title, 'التسجيل في شركاء النجاح');
  assert.equal(ar.json().form.access, 'signedIn');
  assert.ok((ar.json().form.fields as { key: string }[]).some((field) => field.key === 'nda'));

  const en = await get('/api/forms/workshop?lang=en');
  assert.equal(en.statusCode, 200);
  assert.equal(en.json().form.title, 'Workshop registration');

  assert.equal((await get('/api/forms/nothing')).statusCode, 404);
});

test('the services catalogue now points both services at the native forms', async () => {
  const services = await get('/api/services');
  assert.equal(services.statusCode, 200);
  const list = services.json().services as { key: string; action: { type: string; formKey?: string } | null }[];
  assert.deepEqual(list.find((entry) => entry.key === 'success-partners')?.action, { type: 'form', formKey: 'success-partners', label: 'سجّل مشروعك' });
  assert.deepEqual(list.find((entry) => entry.key === 'workshop')?.action, { type: 'form', formKey: 'workshop', label: 'سجّل في الورشة' });
});

test('an account registers in شركاء النجاح: validated, stored, mailed; a guest and a missing pitch file are refused', async () => {
  const mailCount = mailer.sent.length;

  // M324: the form needs the account now, and its pitch file.
  assert.equal((await send('POST', '/api/forms/success-partners', { answers: PARTNER_ANSWERS })).statusCode, 401);
  const noFile = await send('POST', '/api/forms/success-partners', { answers: PARTNER_ANSWERS }, memberToken);
  assert.equal(noFile.statusCode, 400);
  assert.equal(noFile.json().error.code, 'invalid_field');
  assert.match(noFile.json().error.message as string, /ارفع/);
  assert.equal(mailer.sent.length, mailCount);
  const deckFile = await deck(memberToken);
  // M354: the commercial register is a required attachment too.
  const noRegister = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile } }, memberToken);
  assert.equal(noRegister.statusCode, 400);
  assert.match(noRegister.json().error.message as string, /السجل التجاري/);
  const crFile = await deck(memberToken);
  // M360: the articles of association are a required attachment of their own.
  const noArticles = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile, crFile } }, memberToken);
  assert.equal(noArticles.statusCode, 400);
  assert.match(noArticles.json().error.message as string, /عقد التأسيس/);
  const articlesFile = await deck(memberToken);

  // Required fields are refused one by one, in the server's own words.
  const missing = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile, crFile, articlesFile, company: ' ' } }, memberToken);
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.json().error.code, 'invalid_field');

  const badChoice = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile, crFile, articlesFile, stage: 'مرحلة من عندي' } }, memberToken);
  assert.equal(badChoice.statusCode, 400);

  const notAgreed = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile, crFile, articlesFile, nda: '' } }, memberToken);
  assert.equal(notAgreed.statusCode, 400);
  assert.match(notAgreed.json().error.message as string, /وافق/);

  const sent = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile, crFile, articlesFile } }, memberToken);
  assert.equal(sent.statusCode, 201, sent.body);
  assert.equal(sent.json().submission.formKey, 'success-partners');

  // The management's mail (the member's own receipt leaves beside it since the form needs the account).
  const mails = mailer.sent.slice(mailCount).filter((entry) => /شريك نجاح جديد/.test(entry.subject));
  assert.equal(mails.length, 1);
  const mail = mails[0]!;
  assert.match(mail.text, /سالم العتيبي/);
  assert.match(mail.text, /شركة تجربة/);
  assert.deepEqual(mail.to, ['admin@vcmem.com']);

  // M338: a second request before the management answered is refused, and the management is not mailed again.
  const twice = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile: await deck(memberToken), crFile: await deck(memberToken), articlesFile: await deck(memberToken) } }, memberToken);
  assert.deepEqual([twice.statusCode, twice.json().error.code], [409, 'already_registered']);
  assert.equal(mailer.sent.slice(mailCount).filter((entry) => /شريك نجاح جديد/.test(entry.subject)).length, 1);
});

test('the English app may send the English choice of a select', async () => {
  await answered();
  const sent = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile: await deck(memberToken), crFile: await deck(memberToken), articlesFile: await deck(memberToken), stage: 'Started generating revenue', company: 'شركة اللغة' } }, memberToken);
  assert.equal(sent.statusCode, 201, sent.body);
});

test('the workshop form needs the account, registers once, and shows under mine', async () => {
  const guest = await send('POST', '/api/forms/workshop', { answers: { city: 'جدة', mode: 'عبر الإنترنت', bio: 'رائد أعمال.', terms: '1' } });
  assert.equal(guest.statusCode, 401);

  const first = await send('POST', '/api/forms/workshop', { answers: { city: 'جدة', mode: 'عبر الإنترنت', bio: 'رائد أعمال.', terms: '1' } }, memberToken);
  assert.equal(first.statusCode, 201, first.body);

  const again = await send('POST', '/api/forms/workshop', { answers: { city: 'جدة', mode: 'عبر الإنترنت', bio: 'رائد أعمال.', terms: '1' } }, memberToken);
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error.code, 'already_registered');

  const mine = await get('/api/forms/mine', memberToken);
  assert.equal(mine.statusCode, 200);
  assert.equal((mine.json().submissions as { formKey: string }[]).filter((entry) => entry.formKey === 'workshop').length, 1);
});

test('the dashboard lists the submissions and the handled toggle keeps the admin name', async () => {
  assert.equal((await get('/api/admin/forms', memberToken)).statusCode, 403);

  const listed = await get('/api/admin/forms', adminToken);
  assert.equal(listed.statusCode, 200);
  const submissions = listed.json().submissions as { id: string; formKey: string; contactId: number | null; name: string; handled: boolean }[];
  assert.ok(submissions.length >= 3);
  const partner = submissions.find((entry) => entry.formKey === 'success-partners' && entry.contactId === memberId);
  assert.ok(partner, 'the Success Partners submission is in the list');
  assert.equal(partner.name, 'سالم العتيبي');
  assert.ok((listed.json().forms as { key: string }[]).some((entry) => entry.key === 'workshop'));

  const done = await send('POST', `/api/admin/forms/${partner.id}/handled`, { handled: true }, adminToken);
  assert.equal(done.statusCode, 200);
  assert.equal(done.json().submission.handled, true);
  assert.ok(done.json().submission.handledBy);

  const back = await send('POST', `/api/admin/forms/${partner.id}/handled`, { handled: false }, adminToken);
  assert.equal(back.json().submission.handled, false);
  assert.equal(back.json().submission.handledBy, null);
});

test('the notification recipients: env fallback, dashboard list, validation, reset', async () => {
  const initial = await get('/api/admin/notify', adminToken);
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.json().settings, { recipients: ['admin@vcmem.com'], source: 'env', envRecipients: ['admin@vcmem.com'], by: null, at: null });

  assert.equal((await send('PUT', '/api/admin/notify', { recipients: [] }, adminToken)).statusCode, 400);
  assert.equal((await send('PUT', '/api/admin/notify', { recipients: ['not-a-mail'] }, adminToken)).statusCode, 400);

  const saved = await send('PUT', '/api/admin/notify', { recipients: ['Owner@vcmem.com', 'team@vcmem.com', 'owner@vcmem.com'] }, adminToken);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().settings.recipients, ['owner@vcmem.com', 'team@vcmem.com']);
  assert.equal(saved.json().settings.source, 'dashboard');

  // The very next notification mail goes to the dashboard's list, not the variable's.
  await answered();
  const mailCount = mailer.sent.length;
  const sent = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile: await deck(memberToken), crFile: await deck(memberToken), articlesFile: await deck(memberToken), company: 'شركة القائمة' } }, memberToken);
  assert.equal(sent.statusCode, 201);
  const teamMail = () => mailer.sent.filter((entry) => /شريك نجاح جديد/.test(entry.subject)).at(-1)!;
  assert.equal(mailer.sent.slice(mailCount).filter((entry) => /شريك نجاح جديد/.test(entry.subject)).length, 1);
  assert.deepEqual(teamMail().to, ["owner@vcmem.com", "team@vcmem.com"]);

  const reset = await send('DELETE', '/api/admin/notify', undefined, adminToken);
  assert.equal(reset.statusCode, 200);
  assert.equal(reset.json().settings.source, 'env');

  await answered();
  await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile: await deck(memberToken), crFile: await deck(memberToken), articlesFile: await deck(memberToken), company: 'شركة الرجوع' } }, memberToken);
  assert.deepEqual(teamMail().to, ['admin@vcmem.com']);
});

// M268 (owner, 2026-11-22): the two things the programme can build — optional tick boxes on the Success Partners form.
// An optional box left empty must read «لا» in the record (it was written «نعم» whatever the member did).
test('m268: the website and app choices are optional and recorded as the member left them', async () => {
  const form = (await get('/api/forms/success-partners')).json().form as { fields: { key: string; type: string; required: boolean; label: string }[] };
  const keys = form.fields.map((field) => field.key);
  for (const key of ['wantWebsite', 'wantApp']) {
    const field = form.fields.find((entry) => entry.key === key);
    assert.ok(field, key);
    assert.equal(field.type, 'agree');
    assert.equal(field.required, false);
    assert.match(field.label, /محل تفاوض وستزيد عن 10%/);
    assert.ok(keys.indexOf(key) < keys.indexOf('ownership'), `${key} comes before the ownership line`);
  }

  await answered();
  const sent = await send('POST', '/api/forms/success-partners', { answers: { ...PARTNER_ANSWERS, deckFile: await deck(memberToken), crFile: await deck(memberToken), articlesFile: await deck(memberToken), company: 'شركة الاختيارات', website: 'لا يوجد', wantWebsite: '1' } }, memberToken);
  assert.equal(sent.statusCode, 201, sent.body);
  const listed = await get('/api/admin/forms', adminToken);
  const mine = (listed.json().submissions as { id: string; answers: { key: string; value: string }[] }[]).find((entry) => entry.id === sent.json().submission.id);
  assert.ok(mine, 'the submission is listed');
  const valueOf = (key: string) => mine.answers.find((answer) => answer.key === key)?.value;
  assert.equal(valueOf('wantWebsite'), 'نعم');
  assert.equal(valueOf('wantApp'), 'لا');
  assert.equal(valueOf('ownership'), 'نعم');

  // The service page carries the programme showcase, and its choices name those same two boxes.
  const service = (await get('/api/services/success-partners')).json().service as { program?: { options: { key: string; note: string }[]; fullTitle: string; points: string[] } };
  assert.deepEqual(service.program?.options.map((option) => option.key), ['wantWebsite', 'wantApp']);
  assert.ok(service.program?.options.every((option) => /تزيد عن 10%/.test(option.note)));
  assert.match(service.program?.fullTitle ?? '', /كامل مزايا برنامج شركاء النجاح/);
  const english = (await app.inject({ method: 'GET', url: '/api/services/success-partners', headers: { 'x-app-lang': 'en' } })).json().service as { program?: { title: string; options: { title: string }[] } };
  assert.doesNotMatch(JSON.stringify(english.program), /[؀-ۿ]/);
});
