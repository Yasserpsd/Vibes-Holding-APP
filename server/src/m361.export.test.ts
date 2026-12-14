import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import ExcelJS from 'exceljs';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import type { AdminActor } from './dashboard/service.js';
import { ExportService, exportFileName, type ExportSources } from './export/service.js';
import { when } from './export/workbook.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubAccount } from './hub/types.js';
import { LogMailer } from './mail/mailer.js';
import { MemoryKV } from './store.js';

// M361 (owner, 2026-12-14): «اعمل اكسبورد لكل الداتا اللي عندي في شكل شيت اكسيل فيه كل بياناتهم» and, the same day,
// «افلتر نفس فكرة الأعضاء بالظبط». One admin-only workbook, read at the moment of the tap: the accounts first, then a
// sheet per list. Under a selection of the members page (owner, on his first filtered file: «يظهرلي في الشيت بس اللي
// طلبته… ميظهرش كل ده») the file is ONE sheet: the selected accounts and nothing beside them. No secret in it.

const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });
const kv = new MemoryKV();
const hub = new MockHubClient({ seed: true });
let built: BuiltApp;
let app: BuiltApp['app'];
type Account = { token: string; id: number };
let admin: Account;
let investor: Account;
let founder: Account;
const PASSWORD = 'secret123';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });

async function signUp(name: string, email: string, phone: string, persona: 'investor' | 'entrepreneur'): Promise<Account> {
  const registered = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { name, country: 'sa', phone, email, password: PASSWORD, persona, bio: 'حساب اختبار تصدير البيانات إلى ملف Excel.' } });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE } });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

async function read(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer as unknown as Parameters<typeof book.xlsx.load>[0]);
  return book;
}
const headers = (sheet: ExcelJS.Worksheet): string[] => (sheet.getRow(1).values as unknown[]).slice(1).map(String);
const columnOf = (sheet: ExcelJS.Worksheet, header: string): number => {
  const index = headers(sheet).indexOf(header);
  assert.ok(index >= 0, `the sheet «${sheet.name}» has the column «${header}»`);
  return index + 1;
};
const rowOf = (sheet: ExcelJS.Worksheet, id: number): ExcelJS.Row => {
  const at = columnOf(sheet, 'رقم الحساب');
  for (let n = 2; n <= sheet.rowCount; n += 1) if (sheet.getRow(n).getCell(at).value === id) return sheet.getRow(n);
  throw new Error(`no row for account ${id} in «${sheet.name}»`);
};
const idsOf = (sheet: ExcelJS.Worksheet): number[] => {
  const at = columnOf(sheet, 'رقم الحساب');
  const ids: number[] = [];
  for (let n = 2; n <= sheet.rowCount; n += 1) ids.push(Number(sheet.getRow(n).getCell(at).value));
  return ids;
};
const sheetText = (entry: ExcelJS.Worksheet): string => {
  const parts: string[] = [];
  entry.eachRow((row) => row.eachCell((cell) => parts.push(String(cell.value ?? ''))));
  return parts.join('\n');
};
/** Every piece of text the file holds: sheet names, headers and cells. */
function everyText(book: ExcelJS.Workbook): string {
  const parts: string[] = [];
  book.eachSheet((sheet) => {
    parts.push(sheet.name);
    sheet.eachRow((row) => row.eachCell((cell) => parts.push(cell.value instanceof Date ? cell.value.toISOString() : String(cell.value ?? ''))));
  });
  return parts.join('\n');
}
const sheet = (book: ExcelJS.Workbook, name: string): ExcelJS.Worksheet => {
  const found = book.getWorksheet(name);
  assert.ok(found, `the workbook has the sheet «${name}» (it has: ${book.worksheets.map((entry) => entry.name).join('، ')})`);
  return found;
};

before(async () => {
  built = await buildApp({ config, kv, hub, mailer: new LogMailer() });
  app = built.app;
  admin = await signUp('ناصر العلي', 'm361.admin@gmail.com', '0558361401', 'investor');
  investor = await signUp('سالم القحطاني', 'm361.investor@gmail.com', '0558361402', 'investor');
  founder = await signUp('فهد الدوسري', 'm361.founder@gmail.com', '0558361403', 'entrepreneur');
  // The mock hub makes every new account an admin (the test-environment gate); these two are plain accounts.
  const contacts = (hub as unknown as { state: { contacts: Map<number, { role: string }> } }).state.contacts;
  for (const account of [investor, founder]) contacts.get(account.id)!.role = 'member';
});

after(async () => {
  await app.close();
});

test('the export is the admins’ alone: a guest and a plain member are refused, in Arabic, with no file', async () => {
  const guest = await get('/api/admin/export.xlsx');
  assert.equal(guest.statusCode, 401, guest.body);
  const member = await get('/api/admin/export.xlsx', investor.token);
  assert.equal(member.statusCode, 403, member.body);
  assert.match(member.headers['content-type'] ?? '', /json/);
  assert.match(member.json().error.message, /[؀-ۿ]/);
  const wrong = await get('/api/admin/export.xlsx?persona=everyone', admin.token);
  assert.equal(wrong.statusCode, 400, 'a filter the members page does not have is refused');
});

test('an admin gets ONE workbook: the accounts first, then a sheet per list, right-to-left with a frozen Arabic header', async () => {
  const answer = await get('/api/admin/export.xlsx', admin.token);
  assert.equal(answer.statusCode, 200, answer.body.slice(0, 300));
  assert.equal(answer.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(answer.headers['cache-control'], 'no-store');
  assert.equal(answer.headers['content-disposition'], `attachment; filename="${exportFileName()}"`);
  assert.match(exportFileName(new Date('2026-12-14T22:30:00Z')), /^investors-club-data-2026-12-15\.xlsx$/, 'the file carries the Riyadh day');

  const book = await read(answer.rawPayload);
  const names = book.worksheets.map((entry) => entry.name);
  assert.equal(names[0], 'الأعضاء');
  for (const name of ['شركاء النجاح', 'طلبات الخدمات', 'مدفوعات الخدمات', 'مدفوعات العضوية والموقع', 'اشتراكات المتاجر', 'ممثلو النادي', 'الدعوات', 'تسجيلات أجندة النادي', 'تسجيلات الورش', 'حجوزات المقر', 'طلبات الكروت', 'طلبات تغيير الفئة', 'طلبات التواصل', 'رسائل الأعضاء', 'التذاكر', 'العملاء المحتملون', 'استخدام أكواد الخصم', 'روابط الدفع', 'ملخص التصدير']) {
    assert.ok(names.includes(name), `the sheet «${name}» is in the file (it has: ${names.join('، ')})`);
  }
  for (const entry of book.worksheets) {
    const view = entry.views[0];
    assert.equal(view?.rightToLeft, true, `«${entry.name}» reads right to left`);
    assert.equal(view?.state, 'frozen', `«${entry.name}» keeps its header row`);
    assert.equal((view as { ySplit?: number }).ySplit, 1);
    for (const header of headers(entry)) assert.match(header, /[؀-ۿ]/, `«${entry.name}»: the header «${header}» is Arabic`);
  }

  const members = sheet(book, 'الأعضاء');
  for (const header of ['رقم الحساب', 'الاسم', 'الجوال', 'البريد الإلكتروني', 'الدولة', 'المدينة', 'الفئة', 'الشركة', 'المسمى الوظيفي', 'حالة العضوية', 'دفع الاشتراك السنوي', 'نهاية العضوية', 'تاريخ التسجيل', 'آخر نشاط', 'كود الدعوة المستخدم', 'الاهتمامات']) columnOf(members, header);

  // The same accounts the members page lists (the visitors' list beside them), one row each.
  const listed = await get('/api/admin/accounts?per_page=100&sort=newest', admin.token);
  const hubRows = listed.json().items as HubAccount[];
  const ids = idsOf(members);
  assert.equal(new Set(ids).size, ids.length, 'one row per account');
  for (const account of hubRows) assert.ok(ids.includes(account.id), `account ${account.id} is in the file`);

  // Real Excel types: the id a number, the dates dates, the phone text with its digits as the hub holds them.
  const mine = hubRows.find((account) => account.id === founder.id);
  assert.ok(mine);
  const row = rowOf(members, founder.id);
  assert.equal(typeof row.getCell(columnOf(members, 'رقم الحساب')).value, 'number');
  assert.equal(row.getCell(columnOf(members, 'الاسم')).value, 'فهد الدوسري');
  const phone = row.getCell(columnOf(members, 'الجوال'));
  assert.equal(typeof phone.value, 'string');
  assert.equal(phone.value, mine.phone);
  assert.equal(phone.numFmt, '@', 'a phone is a text cell: its + and its zeros stay');
  assert.equal(row.getCell(columnOf(members, 'البريد الإلكتروني')).value, 'm361.founder@gmail.com');
  assert.equal(row.getCell(columnOf(members, 'الفئة')).value, 'رائد أعمال');
  assert.equal(row.getCell(columnOf(members, 'الدولة')).value, 'السعودية');
  const created = row.getCell(columnOf(members, 'تاريخ التسجيل')).value;
  assert.ok(created instanceof Date, 'the sign-up time is a real date');
  assert.deepEqual(created, when(mine.created_at));

  // Nothing secret: no password, no session token, and no column that would name one.
  const text = everyText(book);
  for (const secret of [PASSWORD, admin.token, investor.token, founder.token]) assert.ok(!text.includes(secret), 'no password and no session token in the file');
  book.eachSheet((entry) => {
    for (const header of headers(entry)) assert.doesNotMatch(header, /password|token|uuid|secret|كلمة المرور|رمز الدخول/i);
  });

  const summary = sheet(book, 'ملخص التصدير');
  assert.equal(summary.getRow(2).getCell(1).value, 'الأعضاء');
  assert.equal(summary.getRow(2).getCell(2).value, ids.length);
});

test('the members page’s filters choose the file: one category, a name search, unpaid investors — one sheet, the page’s own list', async () => {
  const answer = await get('/api/admin/export.xlsx?persona=entrepreneur', admin.token);
  assert.equal(answer.statusCode, 200, answer.body.slice(0, 300));
  assert.match(String(answer.headers['content-disposition']), /investors-club-selection-\d{4}-\d{2}-\d{2}\.xlsx/);
  const book = await read(answer.rawPayload);
  const members = sheet(book, 'الأعضاء');
  const listed = (await get('/api/admin/accounts?persona=entrepreneur&per_page=100&sort=newest', admin.token)).json() as { items: HubAccount[]; total: number };
  assert.deepEqual(idsOf(members).sort(), listed.items.map((account) => account.id).sort(), 'the file is the page’s own list');
  assert.ok(idsOf(members).includes(founder.id));
  assert.ok(!idsOf(members).includes(investor.id), 'an investor is not in the entrepreneurs’ file');
  const at = columnOf(members, 'الفئة');
  for (let n = 2; n <= members.rowCount; n += 1) assert.equal(members.getRow(n).getCell(at).value, 'رائد أعمال');
  assert.deepEqual(book.worksheets.map((entry) => entry.name), ['الأعضاء'], 'a selection is that list alone: no other sheet');

  const searched = await read((await get(`/api/admin/export.xlsx?q=${encodeURIComponent('سالم القحطاني')}`, admin.token)).rawPayload);
  assert.deepEqual(idsOf(sheet(searched, 'الأعضاء')), [investor.id]);

  const unpaid = await read((await get('/api/admin/export.xlsx?persona=investor&state=unpaid', admin.token)).rawPayload);
  const unpaidList = (await get('/api/admin/accounts?persona=investor&state=unpaid&per_page=100&sort=newest', admin.token)).json() as { items: HubAccount[] };
  assert.deepEqual(idsOf(sheet(unpaid, 'الأعضاء')).sort(), unpaidList.items.map((account) => account.id).sort());
  assert.equal(unpaid.worksheets.length, 1);
  const stateAt = columnOf(sheet(unpaid, 'الأعضاء'), 'حالة العضوية');
  for (let n = 2; n <= sheet(unpaid, 'الأعضاء').rowCount; n += 1) assert.equal(sheet(unpaid, 'الأعضاء').getRow(n).getCell(stateAt).value, 'غير دافع');
});

// ——— The lists, from sources of the test's own: what each sheet holds, what it leaves out, and a list that fails. ———

const actor = { session: { uuid: 'admin-hub-uuid-never-exported' }, me: { id: 1, name: 'الإدارة', email: 'admin@example.com' } } as unknown as AdminActor;
const account = (id: number, name: string, extra: Partial<HubAccount> = {}): HubAccount & { pb: null } =>
  ({ id, name, email: `member${id}@example.com`, phone: `+96655000000${id}`, state: 'unpaid', role: 'member', persona: 'investor', job_title: '', company: '', city: 'الرياض', created_at: '2026-12-01 09:30:00', verified_at: '2026-12-01 09:31:00', last_at: null, last_login_at: null, site: 'app', msg_count: 0, is_member: 0, member_left: null, member_days: 0, member_end: '', never_expires: 0, daily_limit: 5, daily_left: 5, intent: 0, intent_label: '', has_password: 1, pb: null, ...extra }) as HubAccount & { pb: null };

function sources(overrides: Partial<ExportSources> = {}, whole = true): ExportSources {
  const accounts = whole ? [account(7, 'سارة المطيري'), account(8, 'خالد العتيبي')] : [account(7, 'سارة المطيري')];
  const none = async () => [];
  return {
    dashboard: {
      exportAccounts: async () => ({ accounts, whole }),
      exportHubPayments: none,
      exportHubTickets: none,
      exportHubLeads: none,
      storePurchases: async () => ({ events: [] }),
      successPartners: async () => ({ partners: [], projects: [] }),
      ownPhotos: async () => new Map(),
    } as ExportSources['dashboard'],
    auth: { lastActiveAll: async () => new Map([[7, '2026-12-13T18:00:00.000Z']]) },
    log: { warn: () => undefined } as unknown as ExportSources['log'],
    ...overrides,
  };
}

const submission = (id: string, contactId: number, formKey: string, formTitle: string, answers: { key: string; label: string; value: string }[]) =>
  ({ id, formKey, formTitle, contactId, name: contactId === 7 ? 'سارة المطيري' : 'خالد العتيبي', phone: `+96655000000${contactId}`, email: `member${contactId}@example.com`, personaLabel: 'مستثمر', answers, createdAt: '2026-12-10T10:00:00.000Z', handled: false, handledBy: null, handledAt: null });

test('every form is a sheet of its own with a column per question; ticket secrets, pay links and hub ids never leave', async () => {
  const forms = {
    list: async () => [
      submission('s1', 7, 'success_partners', 'شركاء النجاح', [{ key: 'company', label: 'اسم الشركة', value: 'شركة المثال' }, { key: 'capital', label: 'رأس المال', value: '500000' }]),
      submission('s2', 8, 'success_partners', 'شركاء النجاح', [{ key: 'company', label: 'اسم الشركة', value: 'مؤسسة التجربة' }]),
      submission('s3', 8, 'valuation', 'طلب تقييم', [{ key: 'sector', label: 'القطاع', value: 'التقنية' }]),
    ],
  } as unknown as ExportSources['forms'];
  const agenda = {
    adminEvents: async () => [{ id: 'e1', title: 'لقاء المستثمرين', date: '2026-12-20' }],
    registrations: async () => [{ id: 'r1', eventId: 'e1', contactId: 7, name: 'سارة المطيري', phone: '+966550000007', email: 'member7@example.com', personaLabel: 'مستثمر', attendance: 'hq', member: false, paid: true, paymentId: 'p1', createdAt: '2026-12-11T08:00:00.000Z', confirmedAt: '2026-12-11T08:05:00.000Z', passCode: 'VCEV-PASS-SECRET-361', amountSar: 150 }],
  } as unknown as ExportSources['agenda'];
  const paylinks = {
    list: async () => [{ id: 'l1', kind: 'membership', label: 'عضوية سنوية', amountSar: 2500, days: 365, contactId: 7, contactName: 'سارة المطيري', customer: { name: 'سارة المطيري', phone: '+966550000007', email: 'member7@example.com' }, paymentId: 'pay-1', checkoutUrl: 'https://pay.example.com/checkout/SECRET-LINK-361', createdBy: 'الإدارة', createdAt: '2026-12-12T08:00:00.000Z', paidAt: null, activation: 'auto', activationNote: null }],
  } as unknown as ExportSources['paylinks'];
  const personaRequests = {
    list: async () => [{ id: 'q1', contactId: 8, uuid: 'member-hub-uuid-never-exported', name: 'خالد العتيبي', email: 'member8@example.com', from: 'investor', to: 'entrepreneur', note: 'أسست شركة', status: 'pending', createdAt: '2026-12-12T09:00:00.000Z', decidedAt: null, decidedBy: null, adminNote: null }],
  } as unknown as ExportSources['personaRequests'];

  const result = await new ExportService(sources({ forms, agenda, paylinks, personaRequests })).workbook(actor);
  const book = await read(result.buffer);

  const partners = sheet(book, 'نموذج شركاء النجاح');
  assert.equal(partners.rowCount, 3, 'one row per submission under the header');
  assert.equal(partners.getRow(2).getCell(columnOf(partners, 'اسم الشركة')).value, 'شركة المثال');
  assert.equal(partners.getRow(2).getCell(columnOf(partners, 'رأس المال')).value, '500000');
  assert.equal(partners.getRow(2).getCell(columnOf(partners, 'الجوال')).value, '+966550000007', 'the + of a phone survives');
  assert.ok(partners.getRow(2).getCell(columnOf(partners, 'تاريخ الإرسال')).value instanceof Date);
  assert.equal(sheet(book, 'نموذج طلب تقييم').rowCount, 2);

  const seats = sheet(book, 'تسجيلات أجندة النادي');
  assert.equal(seats.getRow(2).getCell(columnOf(seats, 'الفعالية')).value, 'لقاء المستثمرين');
  assert.equal(seats.getRow(2).getCell(columnOf(seats, 'المبلغ المدفوع')).value, 150);
  assert.equal(sheet(book, 'روابط الدفع').getRow(2).getCell(columnOf(sheet(book, 'روابط الدفع'), 'المبلغ')).value, 2500);
  assert.equal(sheet(book, 'طلبات تغيير الفئة').getRow(2).getCell(columnOf(sheet(book, 'طلبات تغيير الفئة'), 'إلى فئة')).value, 'رائد أعمال');

  // The app's last activity is on the accounts sheet, in Riyadh's wall time (18:00 UTC = 21:00).
  const members = sheet(book, 'الأعضاء');
  const seen = rowOf(members, 7).getCell(columnOf(members, 'آخر نشاط')).value;
  assert.ok(seen instanceof Date);
  assert.equal(seen.toISOString(), '2026-12-13T21:00:00.000Z');

  const text = everyText(book);
  for (const secret of ['VCEV-PASS-SECRET-361', 'SECRET-LINK-361', 'pay.example.com', 'never-exported']) assert.ok(!text.includes(secret), `«${secret}» is not in the file`);
});

test('under a selection the file is the selected accounts alone — no other list is even read; in the whole file a list that fails leaves a note', async () => {
  let formReads = 0;
  const forms = {
    list: async () => {
      formReads += 1;
      return [submission('s1', 7, 'success_partners', 'شركاء النجاح', [{ key: 'company', label: 'اسم الشركة', value: 'شركة المثال' }])];
    },
  } as unknown as ExportSources['forms'];
  const workshops = {
    list: async () => {
      throw new Error('store down');
    },
  } as unknown as ExportSources['workshops'];

  const chosen = await new ExportService(sources({ forms, workshops }, false)).workbook(actor, { q: '', state: 'unpaid', persona: 'investor', ends: 'all', wa: 'all', photo: 'all' });
  assert.equal(chosen.whole, false);
  assert.match(chosen.fileName, /^investors-club-selection-/);
  assert.deepEqual(chosen.sheets, [{ name: 'الأعضاء', rows: 1, ok: true }]);
  const one = await read(chosen.buffer);
  assert.deepEqual(one.worksheets.map((entry) => entry.name), ['الأعضاء']);
  assert.deepEqual(idsOf(sheet(one, 'الأعضاء')), [7]);
  assert.equal(formReads, 0, 'the forms were not read for a selection');

  const whole = await new ExportService(sources({ forms, workshops })).workbook(actor);
  assert.equal(whole.whole, true);
  assert.match(whole.fileName, /^investors-club-data-/);
  const book = await read(whole.buffer);
  assert.equal(sheet(book, 'نموذج شركاء النجاح').rowCount, 2);
  const failed = sheet(book, 'تسجيلات الورش');
  assert.match(String(failed.getRow(2).getCell(1).value), /تعذّر تحميل هذه البيانات/);
  assert.deepEqual(whole.sheets.find((entry) => entry.name === 'تسجيلات الورش'), { name: 'تسجيلات الورش', rows: 0, ok: false });
  assert.match(sheetText(sheet(book, 'ملخص التصدير')), /تعذّر تحميل هذه البيانات/, 'the summary says which list is missing');
});

test('the honorary members and the accounts with no phone never reach a file; the honorary ones only when «عضوية شرفية» is chosen', async () => {
  const people = [account(7, 'سارة المطيري'), account(9, 'فهد الشمري', { state: 'member', honorary: 1 }), account(10, 'نورة القحطاني', { phone: '' }), account(11, 'ماجد الدوسري', { state: 'member', honorary: 1, phone: ' ' })];
  const withPeople = (whole: boolean): ExportSources => {
    const base = sources({}, whole);
    return { ...base, dashboard: { ...base.dashboard, exportAccounts: async () => ({ accounts: people, whole }) } };
  };

  const all = await new ExportService(withPeople(true)).workbook(actor);
  assert.deepEqual(idsOf(sheet(await read(all.buffer), 'الأعضاء')), [7]);

  const investors = await new ExportService(withPeople(false)).workbook(actor, { q: '', state: 'all', persona: 'investor', ends: 'all', wa: 'all', photo: 'all' });
  assert.deepEqual(idsOf(sheet(await read(investors.buffer), 'الأعضاء')), [7]);

  const honorary = await new ExportService(withPeople(false)).workbook(actor, { q: '', state: 'honorary', persona: 'all', ends: 'all', wa: 'all', photo: 'all' });
  assert.deepEqual(idsOf(sheet(await read(honorary.buffer), 'الأعضاء')), [7, 9], 'chosen: the honorary ones come, still never without a phone');
});

test('in the whole file every other sheet leaves out the honorary members and the phoneless accounts too, by account number or by phone', async () => {
  const people = [account(7, 'سارة المطيري'), account(9, 'فهد الشمري', { state: 'member', honorary: 1 }), account(10, 'نورة القحطاني', { phone: '' })];
  const base = sources({}, true);
  const forms = {
    list: async () => [7, 9, 10].map((id) => submission(`s${id}`, id, 'success_partners', 'شركاء النجاح', [{ key: 'company', label: 'اسم الشركة', value: `شركة ${id}` }])),
  } as unknown as ExportSources['forms'];
  const link = (id: string, phone: string) => ({ id, kind: 'other', label: 'خدمة', amountSar: 100, days: 0, contactId: null, contactName: null, customer: { name: 'عميل', phone, email: 'c@example.com' }, paymentId: null, checkoutUrl: 'https://pay.example.com/x', createdBy: 'الإدارة', createdAt: '2026-12-12T08:00:00.000Z', paidAt: null, activation: 'none', activationNote: null });
  const paylinks = { list: async () => [link('l1', '+966 55 000 0009'), link('l2', '+966550000077')] } as unknown as ExportSources['paylinks'];
  const file = await new ExportService({ ...base, forms, paylinks, dashboard: { ...base.dashboard, exportAccounts: async () => ({ accounts: people, whole: true }) } }).workbook(actor);
  const book = await read(file.buffer);
  assert.equal(sheet(book, 'نموذج شركاء النجاح').rowCount, 2, 'only the plain member’s submission is left');
  assert.equal(sheet(book, 'روابط الدفع').rowCount, 2, 'the link to the honorary member’s phone is gone, the stranger’s stays');
  assert.deepEqual(file.sheets.find((entry) => entry.name === 'نموذج شركاء النجاح'), { name: 'نموذج شركاء النجاح', rows: 1, ok: true });
});
