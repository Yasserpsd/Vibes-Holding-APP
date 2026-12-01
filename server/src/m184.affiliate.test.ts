import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { localizeReferrals } from './affiliate/routes.js';
import { AffiliateService, DECISION_PUSH, DEFAULT_AFFILIATE_CONFIG } from './affiliate/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubContact, HubOp, HubResponse } from './hub/types.js';
import { InvitesService } from './invites/service.js';
import type { AppLang } from './lang.js';
import { LogMailer } from './mail/mailer.js';
import { Notifier } from './mail/notify.js';
import { MemoryKV } from './store.js';

// M184: «برنامج ممثلي نادي المستثمرين» — the full-form application, the mailed agreement, the dashboard's
// approval as the only activation, hub-verified referrals, and the manual payout flow.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'admin@vcmem.com', PUBLIC_URL: 'https://api-test.vibesholdingsa.com' });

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
let memberCode = '';
// M198: the member shares his SHORT alias («MMT-11»); the membership number stays the hub's referral key.
let shortCode = '';
let adminToken = '';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown> | undefined, token?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), headers: bearer(token) });

let nextPhone = 7714250;
const register = (email: string, extra: Record<string, unknown> = {}) =>
  send('POST', '/api/auth/register', {
    name: 'ممثل نادي المستثمرين',
    country: 'sa',
    phone: `055${(nextPhone += 1)}`,
    email,
    password: 'secret123',
    persona: 'neutral',
    bio: 'حساب اختبار لبرنامج ممثلي نادي المستثمرين.',
    ...extra,
  });

async function signUp(email: string, extra: Record<string, unknown> = {}): Promise<{ token: string; id: number }> {
  const registered = await register(email, extra);
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

const APPLY = {
  entityType: 'individual' as const,
  bankName: 'البنك الأهلي السعودي',
  // Owner (2026-11-02): the bank account is English; the rest of the form takes Arabic freely.
  accountName: 'Mumathil Al Nadi',
  iban: 'SA44 2000 0001 2345 6789 1234',
  city: 'الرياض',
  address: 'حي العليا، شارع الأمير محمد بن عبدالعزيز',
  heardFrom: 'منصة إكس',
  heardFromNote: '',
};

before(async () => {
  built = await buildApp({ config, kv: new MemoryKV(), hub, mailer });
  app = built.app;
  const member = await signUp('m184+member@gmail.com', { persona: 'investor' });
  memberToken = member.token;
  memberId = member.id;
  hub.members.add(memberId);
  await get('/api/me?fresh=1', memberToken);
  memberCode = (await get('/api/me', memberToken)).json().me.cardNumber as string;
  adminToken = (await signUp('m184.admin@gmail.com')).token;
});

after(async () => {
  await app.close();
});

test('every signed-in account sees the program pitch, the agreement and the options', async () => {
  assert.equal((await get('/api/affiliate')).statusCode, 401);
  const mine = await get('/api/affiliate', memberToken);
  assert.equal(mine.statusCode, 200, mine.body);
  assert.equal(mine.json().status, 'none');
  assert.match(mine.json().agreementText as string, /250 ريال سعودي/);
  assert.match(mine.json().introText as string, /250 ريال سعودي/);
  // Owner (2026-11-02): the minimum payout (5 paid members) is named in the texts.
  assert.match(mine.json().introText as string, /5 أعضاء/);
  assert.match(mine.json().agreementText as string, /5 أعضاء/);
  assert.ok((mine.json().heardOptions as string[]).includes('عن طريق صديق'));
  assert.equal(mine.json().code, undefined);

  // The English app reads the English pitch («Club Affiliates Program», SAR amounts).
  const english = await app.inject({ method: 'GET', url: '/api/affiliate', headers: { ...bearer(memberToken), 'x-app-lang': 'en' } });
  assert.match(english.json().introText as string, /Affiliates Program/);
  assert.match(english.json().introText as string, /SAR 250/);
  // The agreement follows the app language too (owner, 2026-11-02); Arabic stays authoritative.
  assert.match(english.json().agreementText as string, /Affiliates Program Agreement/);
  assert.match(english.json().agreementText as string, /SAR 250/);
  assert.match(english.json().agreementText as string, /minimum for paying out and transferring dues is 5 paying members/);
});

test('the application needs the full form, and the agreement is mailed to the applicant', async () => {
  const badIban = await send('POST', '/api/affiliate/apply', { ...APPLY, iban: '12345' }, memberToken);
  assert.equal(badIban.statusCode, 400, badIban.body);

  const noEntity = await send('POST', '/api/affiliate/apply', { ...APPLY, entityType: 'team' }, memberToken);
  assert.equal(noEntity.statusCode, 400, noEntity.body);

  const badSource = await send('POST', '/api/affiliate/apply', { ...APPLY, heardFrom: 'مصدر غير موجود' }, memberToken);
  assert.equal(badSource.statusCode, 400, badSource.body);
  assert.equal(badSource.json().error.code, 'heard_from');

  // The account holder name is English only (owner, 2026-11-02); the Arabic fields stay Arabic.
  const arabicAccount = await send('POST', '/api/affiliate/apply', { ...APPLY, accountName: 'ممثل نادي المستثمرين التجريبي' }, memberToken);
  assert.equal(arabicAccount.statusCode, 400, arabicAccount.body);
  assert.match(arabicAccount.json().error.message as string, /الإنجليزية/);

  const before = mailer.sent.length;
  const applied = await send('POST', '/api/affiliate/apply', APPLY, memberToken);
  assert.equal(applied.statusCode, 200, applied.body);
  assert.equal(applied.json().application.status, 'agreement');
  // The IBAN is stored normalized (upper case, no spaces).
  assert.equal(applied.json().application.iban, 'SA4420000001234567891234');

  assert.equal(mailer.sent.length, before + 1);
  const mail = mailer.sent.at(-1);
  assert.deepEqual(mail?.to, ['m184+member@gmail.com']);
  assert.match(mail?.subject ?? '', /اتفاقية برنامج ممثلي/);
  assert.match(mail?.text ?? '', /لا يتحمّل النادي أي مسؤولية/);
  assert.match(mail?.text ?? '', /250 ريال سعودي/);
});

test('accepting the agreement sends the request to the administration — nothing activates itself', async () => {
  // The dashboard cannot approve before the applicant accepted the agreement.
  const early = await send('POST', `/api/admin/affiliates/${memberId}/decision`, { status: 'approved' }, adminToken);
  assert.equal(early.statusCode, 400, early.body);
  assert.equal(early.json().error.code, 'agreement_pending');

  const before = mailer.sent.length;
  const accepted = await send('POST', '/api/affiliate/agreement', {}, memberToken);
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal(accepted.json().application.status, 'pending');
  assert.ok(accepted.json().application.agreementAcceptedAt);

  const mail = mailer.sent.at(-1);
  assert.equal(mailer.sent.length, before + 1);
  assert.match(mail?.subject ?? '', /طلب انضمام لبرنامج ممثلي نادي المستثمرين/);
  assert.match(mail?.text ?? '', /SA4420000001234567891234/);
  assert.match(mail?.text ?? '', /منصة إكس/);
  assert.match(mail?.text ?? '', /صفة مقدّم الطلب: فرد/);

  // Accepting twice changes nothing and sends no second mail.
  const again = await send('POST', '/api/affiliate/agreement', {}, memberToken);
  assert.equal(again.json().application.status, 'pending');
  assert.equal(mailer.sent.length, before + 1);

  // Still no referral link, and no payouts either.
  const mine = await get('/api/affiliate', memberToken);
  assert.equal(mine.json().status, 'pending');
  assert.equal(mine.json().code, undefined);
  assert.equal((await send('POST', '/api/affiliate/payout', { bankName: 'بنك', accountName: 'Account Holder', iban: 'SA4420000001234567891234' }, memberToken)).statusCode, 403);
});

test('the dashboard approval activates the affiliate and hands him his link', async () => {
  // The decision is the admins' alone.
  assert.equal((await send('POST', `/api/admin/affiliates/${memberId}/decision`, { status: 'approved' }, memberToken)).statusCode, 403);

  const before = mailer.sent.length;
  const approved = await send('POST', `/api/admin/affiliates/${memberId}/decision`, { status: 'approved' }, adminToken);
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal(approved.json().affiliate.status, 'approved');

  const mail = mailer.sent.at(-1);
  assert.equal(mailer.sent.length, before + 1);
  assert.deepEqual(mail?.to, ['m184+member@gmail.com']);
  shortCode = approved.json().affiliate.shortCode as string;
  assert.match(shortCode, /^MMT[2-9]$/);
  assert.match(mail?.text ?? '', new RegExp(shortCode));

  const mine = await get('/api/affiliate', memberToken);
  assert.equal(mine.json().status, 'approved');
  assert.equal(mine.json().code, shortCode);
  assert.equal(mine.json().membershipCode, undefined); // M202: the long number left the affiliate's screen.
  assert.equal(mine.json().link, `https://api-test.vibesholdingsa.com/go/r/${shortCode.toLowerCase()}`);
  assert.ok((mine.json().shareText as string).includes(shortCode));
  assert.equal(mine.json().balance.available, 0);
  // The mock hub hands this member an active membership: the member tier applies (M186).
  assert.equal(mine.json().balance.commission, 350);
  assert.equal(mine.json().balance.commissionBase, 250);
  assert.equal(mine.json().cycle.target, 10);
  assert.equal(mine.json().cycle.daysLeft, 30);
  assert.equal(mine.json().cycle.state, 'running');

  // No paid members yet: the minimum (5 paid) shuts the payout door first.
  const payout = await send('POST', '/api/affiliate/payout', { bankName: 'بنك', accountName: 'Account Holder', iban: 'SA4420000001234567891234' }, memberToken);
  assert.equal(payout.statusCode, 400, payout.body);
  assert.equal(payout.json().error.code, 'payout_min');
  assert.equal(mine.json().balance.minPaid, 5);
});

test('the referral link page shows the code; an unknown code falls back to /app', async () => {
  const page = await get(`/r/${encodeURIComponent(memberCode)}`);
  assert.equal(page.statusCode, 200, page.body);
  assert.match(page.headers['content-type'] as string, /text\/html/);
  assert.equal(page.headers['cache-control'], 'no-store');
  // M198: the page shows the short alias even when the link carried the membership number.
  assert.ok(page.body.includes(shortCode));
  assert.ok(page.body.includes('كود الدعوة'));

  const unknown = await get('/r/I-0009999999');
  assert.equal(unknown.statusCode, 302);
  assert.equal(unknown.headers.location, '/app');
});

test('M313: /go/r/<code> serves the referral page and its store badge carries the code into the app', async () => {
  const at = (url: string, ua: string) => app.inject({ method: 'GET', url, headers: { 'user-agent': ua } });
  const play = `https://play.google.com/store/apps/details?id=com.vcmem.investorsclub&amp;referrer=ic_ref%3D${shortCode}`;
  // The more specific /go/r/:code wins over M312's /go/* (which would send the phone to the store without the code).
  const android = await at(`/go/r/${shortCode.toLowerCase()}`, 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131');
  assert.equal(android.statusCode, 200, android.body);
  assert.equal(android.headers['cache-control'], 'no-store');
  assert.ok(android.body.includes(shortCode));
  assert.ok(android.body.includes(play), 'the Play badge holds the install referrer');
  assert.ok(!android.body.includes('apps.apple.com'));

  const iphone = await at(`/go/r/${shortCode}`, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1');
  assert.ok(iphone.body.includes('data-copy="1"'), 'the App Store badge copies the code first');
  assert.ok(iphone.body.includes('السماح باللصق'));
  assert.ok(!iphone.body.includes('play.google.com'));

  const desktop = await at(`/go/r/${encodeURIComponent(memberCode)}`, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  assert.ok(desktop.body.includes(play) && desktop.body.includes('apps.apple.com'));
  assert.ok(desktop.body.includes(shortCode), 'an old form of the code still shows the short alias');

  const unknown = await at('/go/r/ZZZ9', 'Mozilla/5.0 (Linux; Android 14)');
  assert.equal(unknown.statusCode, 302);
  assert.equal(unknown.headers.location, '/app');
  // M312's other links are untouched.
  const other = await at('/go/persona', 'Mozilla/5.0 (Linux; Android 14)');
  assert.equal(other.statusCode, 302);
  assert.match(String(other.headers.location), /^https:\/\/play\.google\.com\/store\/apps\/details\?id=com\.vcmem\.investorsclub$/);
});

test('a registration through the code shows in the panel as an unpaid member', async () => {
  const registered = await register('m184.referral@gmail.com', { inviteCode: memberCode, name: 'عضو محال' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);

  const mine = await get('/api/affiliate', memberToken);
  const referrals = mine.json().referrals as { name: string; paid: boolean }[];
  assert.equal(referrals.length, 1);
  assert.equal(referrals[0]?.paid, false);
  assert.equal(mine.json().balance.referrals, 1);
  assert.equal(mine.json().balance.unpaid, 1);
  assert.equal(mine.json().balance.available, 0);

  // The dashboard sees the affiliate with his stats.
  const list = await get('/api/admin/affiliates', adminToken);
  assert.equal(list.statusCode, 200, list.body);
  assert.equal((await get('/api/admin/affiliates', memberToken)).statusCode, 403);
  const row = (list.json().affiliates as { contactId: number; status: string; stats: { referrals: number; paid: number } }[]).find((entry) => entry.contactId === memberId);
  assert.ok(row);
  assert.equal(row.status, 'approved');
  assert.equal(row.stats.referrals, 1);
  assert.equal(row.stats.paid, 0);
});

test('the owner edits the program content from the dashboard', async () => {
  const saved = await send(
    'POST',
    '/api/admin/affiliates/config',
    { commission: 300, heardOptions: ['منصة إكس', 'عن طريق صديق', 'أخرى'], shareText: 'سجّل من رابطي {link} بالرمز {code}.' },
    adminToken,
  );
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().config.commission, 300);

  const mine = await get('/api/affiliate', memberToken);
  assert.equal(mine.json().balance.commissionBase, 300);
  assert.match(mine.json().introText as string, /300 ريال سعودي/);
  assert.equal(mine.json().heardOptions.length, 3);
  assert.equal(mine.json().shareText, `سجّل من رابطي https://api-test.vibesholdingsa.com/go/r/${shortCode.toLowerCase()} بالرمز ${shortCode}.`);

  // Back to the default commission for the tests after this one.
  await send('POST', '/api/admin/affiliates/config', { commission: 250 }, adminToken);
});

test('a paid referral earns the commission and the payout runs its manual course', async () => {
  const kv = new MemoryKV();
  const payoutMailer = new LogMailer();
  const notifier = new Notifier({ mailer: payoutMailer, recipients: ['admin@vcmem.com'], log: built.app.log, appEnv: 'test' });
  const invites = new InvitesService({ kv, hub, notifier, log: built.app.log });
  const service = new AffiliateService({ kv, invites, notifier, log: built.app.log, publicUrl: 'https://api-test.vibesholdingsa.com' });

  const member = { contactId: 70, name: 'ممثل مستقل', email: 'rep@gmail.com', phone: '0550001111', code: 'N-0000000070' };
  await service.apply(member, { ...APPLY, iban: 'SA4420000001234567891234' });
  await service.acceptAgreement(70);
  await service.decide(70, 'approved', '', 'الإدارة');
  // The default minimum (5 paid members) blocks the payout; the owner may lower it from the dashboard.
  await service.saveConfig({ minPayoutPaid: 1 });

  // Two hub-verified registrations through his code; one went on and PAID (server-confirmed activation).
  const invitee = (id: number, name: string) => ({ id, name, phone: '055', email: `${id}@gmail.com` }) as unknown as HubContact;
  await invites.recordFromRegister(invitee(71, 'عضو دافع'), 70, member.name, member.code);
  await invites.recordFromRegister(invitee(72, 'عضو غير دافع'), 70, member.name, member.code);
  await invites.onActivated(71);

  const balance = await service.balance(70);
  assert.equal(balance.paid, 1);
  assert.equal(balance.unpaid, 1);
  assert.equal(balance.earned, 250);
  assert.equal(balance.available, 250);
  const referrals = await service.referrals(70);
  assert.deepEqual(referrals.map((person) => person.paid).sort(), [false, true]);

  // Below the minimum the request is refused with the counts named.
  await service.saveConfig({ minPayoutPaid: 5 });
  await assert.rejects(service.requestPayout(70, { bankName: 'البنك الأهلي', accountName: 'Mumathil Mustaqil', iban: 'SA4420000001234567891234' }), /أعضاء مسدّدين/);
  await service.saveConfig({ minPayoutPaid: 1 });

  // «سحب الأرباح»: the full balance, one open request at a time, the administration mailed.
  const payout = await service.requestPayout(70, { bankName: 'البنك الأهلي', accountName: 'Mumathil Mustaqil', iban: 'SA4420000001234567891234' });
  assert.equal(payout.amount, 250);
  assert.match(payoutMailer.sent.at(-1)?.subject ?? '', /طلب سحب أرباح/);
  await assert.rejects(service.requestPayout(70, { bankName: 'ب', accountName: 'ا', iban: 'SA1' }), /قيد المراجعة/);
  assert.equal((await service.balance(70)).available, 0);

  // Marked paid in the dashboard → the affiliate is mailed; the balance stays withdrawn.
  const done = await service.decidePayout(payout.id, 'paid', 'حوالة بنكية', 'الإدارة');
  assert.equal(done?.status, 'paid');
  assert.match(payoutMailer.sent.at(-1)?.subject ?? '', /تم تحويل أرباحك/);
  assert.equal((await service.balance(70)).available, 0);
  assert.equal((await service.decidePayout(payout.id, 'paid', '', 'الإدارة')), null);

  // The second referral pays too: new balance. A rejected payout releases its amount back.
  await invites.onActivated(72);
  assert.equal((await service.balance(70)).available, 250);
  const second = await service.requestPayout(70, { bankName: 'البنك الأهلي', accountName: 'ممثل مستقل', iban: 'SA4420000001234567891234' });
  assert.equal((await service.balance(70)).available, 0);
  await service.decidePayout(second.id, 'rejected', 'راجع بيانات الحساب', 'الإدارة');
  assert.equal((await service.balance(70)).available, 250);
});

test('a rejected application can be sent again; the config falls back whole', async () => {
  const kv = new MemoryKV();
  const notifier = new Notifier({ mailer: new LogMailer(), recipients: [], log: built.app.log, appEnv: 'test' });
  const invites = new InvitesService({ kv, hub, notifier, log: built.app.log });
  const service = new AffiliateService({ kv, invites, notifier, log: built.app.log, publicUrl: '' });

  assert.deepEqual(await service.config(), DEFAULT_AFFILIATE_CONFIG);

  const member = { contactId: 80, name: 'متقدم', email: 'a80@gmail.com', phone: '055', code: 'N-0000000080' };
  await service.apply(member, APPLY);
  await service.acceptAgreement(80);
  await service.decide(80, 'rejected', 'بيانات غير مكتملة', 'الإدارة');
  assert.equal((await service.find(80))?.status, 'rejected');

  // Applying again restarts from the agreement step.
  const again = await service.apply(member, APPLY);
  assert.equal(again.status, 'agreement');
  assert.equal(again.agreementAcceptedAt, null);

  // While approved or pending, a second application is refused.
  await service.acceptAgreement(80);
  await assert.rejects(service.apply(member, APPLY), /قيد مراجعة/);
});

// M242 (complaint «مش بيظهر غير بعد 3-4 مرات»): an app left open on «pending» learned of the approval only
// when its process was killed. The decision is pushed now; a tap opens the programme page, which re-reads itself.
type DecisionPush = { title: string; body: string; data?: Record<string, string> };
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('the dashboard decision is pushed to the applicant in his app language; a failing push never blocks it', async () => {
  const kv = new MemoryKV();
  const notifier = new Notifier({ mailer: new LogMailer(), recipients: [], log: built.app.log, appEnv: 'test' });
  const invites = new InvitesService({ kv, hub, notifier, log: built.app.log });
  const pushed: { contactId: number; ar: DecisionPush; en: DecisionPush }[] = [];
  let gatewayDown = false;
  const notify = {
    sendTo: async (contactId: number, messageOf: (lang: AppLang) => DecisionPush) => {
      if (gatewayDown) throw new Error('push gateway down');
      pushed.push({ contactId, ar: messageOf('ar'), en: messageOf('en') });
      return { sent: 1 };
    },
  };
  const service = new AffiliateService({ kv, invites, notifier, log: built.app.log, publicUrl: '', notify });
  const applicant = (contactId: number, name: string) => ({ contactId, name, email: `rep${contactId}@gmail.com`, phone: `05500061${contactId}`, code: `N-00000000${contactId}` });
  const data = { screen: '/affiliate', type: 'affiliate' };

  await service.apply(applicant(61, 'سلمان القحطاني'), APPLY);
  await service.acceptAgreement(61);
  await settle();
  assert.equal(pushed.length, 0, 'nothing is pushed before the decision');

  await service.decide(61, 'approved', '', 'الإدارة');
  await settle();
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0]?.contactId, 61);
  assert.deepEqual(pushed[0]?.ar, {
    title: 'تم اعتماد انضمامك',
    body: 'اعتُمد انضمامك إلى برنامج ممثلي نادي المستثمرين. افتح صفحتك في التطبيق للحصول على رمز الإحالة ورابطك الخاص.',
    data,
  });
  assert.deepEqual(pushed[0]?.en, {
    title: 'Your application is approved',
    body: 'You are now part of the Investors Club Affiliates Program. Open your page in the app for your referral code and link.',
    data,
  });

  await service.apply(applicant(62, 'هند الدوسري'), APPLY);
  await service.acceptAgreement(62);
  await service.decide(62, 'rejected', 'بيانات الحساب البنكي غير مكتملة', 'الإدارة');
  await settle();
  assert.equal(pushed.length, 2);
  assert.equal(pushed[1]?.contactId, 62);
  assert.deepEqual(pushed[1]?.ar, {
    title: 'قرار بشأن طلب انضمامك',
    body: 'صدر قرار الإدارة بشأن طلب انضمامك إلى برنامج ممثلي نادي المستثمرين. التفاصيل داخل التطبيق.',
    data,
  });
  assert.deepEqual(pushed[1]?.en, {
    title: 'A decision on your application',
    body: 'The management has decided on your application to the Investors Club Affiliates Program. The details are in the app.',
    data,
  });
  // The management's note stays in the e-mail and the app: a lock screen never shows it.
  assert.ok(!JSON.stringify(pushed[1]).includes('البنكي'));
  for (const text of Object.values(DECISION_PUSH).flatMap((langs) => Object.values(langs)).flatMap((message) => [message.title, message.body])) {
    assert.ok(!/مجان|كريديت|الصفقات/u.test(text), text);
  }

  // The same decision saved again (a double click on the dashboard) is not a new decision: no second push.
  await service.decide(61, 'approved', '', 'الإدارة');
  await service.decide(62, 'rejected', 'بيانات الحساب البنكي غير مكتملة', 'الإدارة');
  await settle();
  assert.equal(pushed.length, 2);
  // A decision that really changes — an approval taken back — is told.
  await service.decide(61, 'rejected', '', 'الإدارة');
  await settle();
  assert.equal(pushed.length, 3);
  assert.deepEqual([pushed[2]?.contactId, pushed[2]?.ar.title], [61, 'قرار بشأن طلب انضمامك']);

  // The push gateway fails: the decision is saved and answered all the same.
  gatewayDown = true;
  await service.apply(applicant(63, 'ماجد العنزي'), APPLY);
  await service.acceptAgreement(63);
  const decided = await service.decide(63, 'approved', '', 'الإدارة');
  await settle();
  assert.equal(decided?.status, 'approved');
  assert.equal((await service.find(63))?.status, 'approved');
  assert.equal(pushed.length, 3);

  // A server with no push service at all decides as before.
  const bare = new AffiliateService({ kv: new MemoryKV(), invites, notifier, log: built.app.log, publicUrl: '' });
  await bare.apply(applicant(64, 'ريم الحربي'), APPLY);
  await bare.acceptAgreement(64);
  assert.equal((await bare.decide(64, 'approved', '', 'الإدارة'))?.status, 'approved');
});

test('the decision push does not ride the automatic-push switch (AUTO_PUSH=0)', async () => {
  const quietHub = new LeveledHub();
  const quiet = await buildApp({ config: loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'admin@vcmem.com', AUTO_PUSH: '0' }), kv: new MemoryKV(), hub: quietHub, mailer: new LogMailer() });
  try {
    const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, token?: string) => quiet.app.inject({ method, url, ...(payload ? { payload } : {}), headers: bearer(token) });
    const registered = await call('POST', '/api/auth/register', { name: 'تركي السبيعي', country: 'sa', phone: '0557714999', email: 'm242.quiet@gmail.com', password: 'secret123', persona: 'neutral', bio: 'حساب اختبار لإشعار قرار برنامج الممثلين.' });
    assert.equal(registered.statusCode, 200, registered.body);
    const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
    assert.equal(verified.statusCode, 200, verified.body);
    // The mock hub makes a verified account an admin: it applies, and the dashboard route decides.
    const token = verified.json().token as string;
    const id = verified.json().me.id as number;
    const sentTo: { contactId: number; message: DecisionPush }[] = [];
    quiet.push.sendTo = async (contactId, messageOf) => {
      sentTo.push({ contactId, message: messageOf('ar') });
      return { sent: 1, failed: 0, dropped: 0 };
    };
    assert.equal((await call('POST', '/api/affiliate/apply', APPLY, token)).statusCode, 200);
    assert.equal((await call('POST', '/api/affiliate/agreement', {}, token)).statusCode, 200);
    const decided = await call('POST', `/api/admin/affiliates/${id}/decision`, { status: 'approved' }, token);
    assert.equal(decided.statusCode, 200, decided.body);
    await settle();
    assert.deepEqual(sentTo, [{ contactId: id, message: { ...DECISION_PUSH.approved.ar, data: { screen: '/affiliate', type: 'affiliate' } } }]);
  } finally {
    await quiet.app.close();
  }
});

// M242: a new referral's name could hold the affiliate's whole page for up to 20 s (the app gives up after 15 s).
test('the affiliate page never waits long for the English names', async () => {
  const rows = [
    { name: 'خالد الشمري', paid: true },
    { name: 'منى الزهراني', paid: false },
  ];
  const latin = new Map([
    ['خالد الشمري', 'Khalid Al-Shammari'],
    ['منى الزهراني', 'Mona Al-Zahrani'],
  ]);
  // Like the real transliterator: slow the first time a name is seen, instant once it is cached.
  const cached = new Set<string>();
  const slowNames = {
    names: async (list: string[]) => {
      if (!list.every((name) => cached.has(name))) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        for (const name of list) cached.add(name);
      }
      return list.map((name) => latin.get(name) ?? name);
    },
  };
  const started = Date.now();
  const first = await localizeReferrals(rows, slowNames, 'en', 40);
  assert.ok(Date.now() - started < 250, 'answered at the deadline, not when the transliteration ended');
  assert.deepEqual(first, rows, 'the stored names for now, every other field untouched');

  // The transliteration finished behind the answer: the next call shows the Latin names.
  await new Promise((resolve) => setTimeout(resolve, 320));
  const second = await localizeReferrals(rows, slowNames, 'en', 40);
  assert.deepEqual(second.map((row) => row.name), ['Khalid Al-Shammari', 'Mona Al-Zahrani']);
  assert.deepEqual(second.map((row) => row.paid), [true, false]);

  // A transliterator that fails answers the stored names; an empty list asks nothing.
  const failing = { names: async (): Promise<string[]> => Promise.reject(new Error('model down')) };
  assert.deepEqual(await localizeReferrals(rows, failing, 'en', 40), rows);
  let asked = 0;
  const counting = { names: async (list: string[]) => ((asked += 1), list) };
  assert.deepEqual(await localizeReferrals([], counting, 'en', 40), []);
  assert.equal(asked, 0);
});
