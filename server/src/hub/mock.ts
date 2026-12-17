import { createHash } from 'node:crypto';
import { maskEmail } from '../auth/adminOtp.js';

import { EMAIL_POLICY_TEXT, normEmail, normPhone, phoneIntl, phoneLocal } from './phone.js';
import { MOCK_HUB_VERSION, MockAdmin } from './mockAdmin.js';
import { MockChat } from './mockChat.js';
import { blankContact, MOCK_PARTNER_DAYS, mockPartnerEnd, newMockState, nextId, seedDemo, type MockContact } from './mockData.js';
import { HubError, type HubBody, type HubClient, type HubContact, type HubOp, type HubPasskey, type HubResponse } from './types.js';

/**
 * In-memory stand-in for the hub, used locally and in tests (never in production).
 * Rules for testers: the e-mail code is always 123456; every verified account counts as a hub
 * admin (so the test-environment admin gate passes); an e-mail containing "+member@" becomes an
 * active member on verification and one containing "+expired@" an expired member.
 * Bridge v2 (docs/BRIDGE_V2.md): the dashboard ops live in mockAdmin.ts over the same contacts; `seed: true`
 * adds the demo club of mockData.ts (the server's own mock hub does, tests start empty).
 */
export const MOCK_CODE = '123456';
const MOCK_DAILY_LIMIT = 20;
const PERSONAS = ['neutral', 'entrepreneur', 'investor'];

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
const str = (body: HubBody, key: string, max = 500): string =>
  typeof body[key] === 'string' ? (body[key] as string).trim().slice(0, max) : '';
const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** Bridge v2 answers carry fields the generic `HubResponse` does not list (see `HubResults`). */
const answer = <T extends { ok: true }>(value: T): HubResponse => value as unknown as HubResponse;

/** Mirrors the live hub default (allowed_email_domains = '*'): any well-formed address is accepted. */
function emailAllowed(email: string): boolean {
  return email !== '';
}

export class MockHubClient implements HubClient {
  readonly mode = 'mock' as const;
  private readonly state = newMockState();
  private readonly contacts = this.state.contacts;
  private readonly visitors = new Map<string, number>();
  private readonly chat: MockChat;
  private readonly admin: MockAdmin;

  /** M272: false = a hub older than 2.34.0, which wants an e-mail from every sign-up. */
  emailOptional = true;

  /** options.replyDelayMs: how long a canned chat reply stays hidden (the real workflow takes a few seconds). */
  constructor(options: { replyDelayMs?: number; seed?: boolean } = {}) {
    this.chat = new MockChat(options.replyDelayMs ?? 1500);
    this.admin = new MockAdmin({ state: this.state, chat: this.chat, visitors: this.visitors, publicContact: (contact) => this.publicContact(contact) });
    if (options.seed) seedDemo(this.state, this.chat, Date.now());
  }

  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    switch (op) {
      case 'ping':
        return answer({ ok: true, hub: 'mock', site: 'app', version: MOCK_HUB_VERSION });
      case 'register':
        return this.register(body);
      case 'resend_code':
        return this.resendCode(body);
      case 'verify':
        return this.verify(body);
      case 'login':
        return this.login(body);
      case 'phone_check': {
        // Plugin 2.29.0 (M211): the number's spellings and whether an active account owns it; nothing is stored.
        const norm = phoneIntl(str(body, 'country', 5).toLowerCase() || 'sa', str(body, 'phone', 40));
        if (!norm) throw new HubError('phone', 'رقم الجوال غير صحيح أو ناقص', 400);
        const taken = [...this.contacts.values()].some((contact) => contact.verified && contact.phoneNorm === norm);
        return { ok: true, taken: taken ? 1 : 0, phone_norm: norm, phone_local: phoneLocal(norm), ...(this.emailOptional ? { email_optional: 1 as const } : {}) };
      }
      case 'phone_login': {
        // Plugin 2.31.0 (M259): one active account, its number proven, not staff; `check` only asks.
        const norm = phoneIntl(str(body, 'country', 5).toLowerCase() || 'sa', str(body, 'phone', 40));
        if (!norm) throw new HubError('phone', 'رقم الجوال غير صحيح أو ناقص', 400);
        const owners = [...this.contacts.values()].filter((contact) => contact.verified && contact.passHash !== '' && contact.phoneNorm === norm);
        if (!owners.length) throw new HubError('no_account', 'لا يوجد حساب مسجل بهذا الرقم', 404);
        if (owners.length > 1) throw new HubError('phone_shared', 'هذا الرقم مسجل على أكثر من حساب', 409);
        const owner = owners[0] as MockContact;
        // The live hub refuses admins too; here every verified account is an admin (the mock's rule), so only a publisher shows the refusal.
        if (owner.role === 'publisher') throw new HubError('password_only', 'هذا الحساب يسجّل الدخول بكلمة المرور', 403);
        // Plugin 2.34.0 (M272): the app server may say the code itself is to prove the number (its switch).
        if (owner.phone === '' || (owner.phoneVerified !== owner.phone && !body.unproven_ok)) throw new HubError('phone_unproven', 'سجّل الدخول بكلمة المرور مرة واحدة لتأكيد رقمك', 403);
        if (body.check === 1 || body.check === '1') return { ok: true, eligible: 1, contact_id: owner.id, phone_norm: norm, phone_local: phoneLocal(norm), lang: 'ar' } as HubResponse;
        owner.lastLoginAt = Date.now();
        this.visitors.set(this.uuid(body), owner.id);
        return { ok: true, contact: this.publicContact(owner) };
      }
      // Plugin 2.36.0 (M365-2): passkeys. The hub keeps public keys only; the app server checks the signature.
      case 'passkey_add':
      case 'passkey_list':
      case 'passkey_remove':
      case 'passkey_login':
        return this.passkeyOp(op, body);
      case 'social_login':
        return this.socialLogin(body);
      case 'logout':
        this.visitors.delete(this.uuid(body, false));
        return { ok: true };
      case 'account': {
        const contact = this.byUuid(body);
        return { ok: true, contact: contact ? this.publicContact(contact) : null };
      }
      case 'profile':
        return this.profile(body);
      case 'reset_request': {
        // Plugin 2.26.3 (M197): an unknown login is an error, and the answer names the inbox (masked).
        const account = this.findAccount(str(body, 'login', 190));
        if (!account) throw new HubError('not_found', 'لا يوجد حساب بهذا البريد أو الجوال — تأكد منه، أو سجّل حسابًا جديدًا', 404);
        account.resetPending = true;
        // Plugin 2.27.0 (M203): `channel: whatsapp` names the number.
        if (str(body, 'channel', 10) === 'whatsapp' && account.phone) return { ok: true, sent: true, sent_to: `•••${account.phone.slice(-3)}`, sent_via: 'whatsapp', provider: '' };
        return { ok: true, sent: true, sent_to: maskEmail(account.email), sent_via: 'mail', provider: '' };
      }
      case 'reset_confirm':
        return this.resetConfirm(body);
      case 'delete_account':
        return this.deleteAccount(body);
      case 'activate_member':
        return this.activateMember(body);
      case 'member_status': {
        // M44: the hub answers other systems about a person's membership by phone or e-mail.
        // M205 (hub 2.28.0): by contact id too.
        const contact = this.contacts.get(Number(body.contact_id)) ?? this.findAccount(str(body, 'email', 190)) ?? this.findAccount(str(body, 'phone', 40));
        return contact ? { ok: true, found: true, contact: this.publicContact(contact) } : { ok: true, found: false };
      }
      case 'config':
        return this.chat.config();
      case 'message': {
        const contact = this.byUuid(body);
        if (!contact || !contact.passHash) throw new HubError('bad_uuid', 'معرّف الزائر غير صحيح', 400);
        return this.chat.message(contact.id, this.publicContact(contact), body);
      }
      case 'poll': {
        const contact = this.byUuid(body);
        return this.chat.poll(contact?.id ?? null, contact ? this.publicContact(contact) : null, body);
      }
      case 'history': {
        const contact = this.byUuid(body);
        return this.chat.history(contact?.id ?? null, contact ? this.publicContact(contact) : null);
      }
      case 'admin_stats':
        return answer(this.admin.stats(body));
      case 'admin_accounts':
        return answer(this.admin.accounts(body));
      case 'admin_member':
        return answer(this.admin.member(body));
      case 'admin_payments':
        return answer(this.admin.payments(body));
      case 'payment_get':
        return answer(this.admin.paymentGet(body));
      case 'admin_tickets':
        return answer(this.admin.tickets(body));
      case 'admin_leads':
        return answer(this.admin.leads(body));
      case 'admin_threads':
        return answer(this.admin.threads(body));
      case 'admin_thread':
        return answer(this.admin.thread(body));
      case 'admin_reply':
        return answer(this.admin.reply(body));
      case 'admin_mail':
        return answer(this.admin.mail(body));
      case 'admin_grant':
        return answer(this.admin.grant(body));
      case 'admin_set_role':
        return answer(this.admin.setRole(body));
      case 'admin_delete': {
        const deleted = this.admin.deleteAccount(body);
        // M365-2 (hub 2.36.0 wipe_contact): the deleted account's passkeys go with it.
        this.dropPasskeys(Number(body.contact_id));
        return answer(deleted);
      }
      case 'changes':
        return answer(this.admin.changes(body));
      case 'publish':
        return answer(this.admin.publish(body));
      case 'feed':
        return answer(this.admin.feed(body));
      default:
        throw new HubError('not_found', 'عملية غير معروفة', 404);
    }
  }

  // ---- Plugin 2.36.0 (M365-2): passkeys, mirroring class-vai-hub.php op_passkey_*.

  /** M365-2: false = a hub older than 2.36.0 (the live client answers such an op with `hub_not_supported`). */
  passkeyOps = true;
  private readonly passkeys = new Map<number, { id: number; contactId: number; credId: string; publicKey: string; counter: number; transports: string; platform: string; label: string; backedUp: 0 | 1; createdAt: string; lastUsedAt: string }>();
  private passkeySeq = 0;

  private dropPasskeys(contactId: number): void {
    for (const [id, row] of this.passkeys) if (row.contactId === contactId) this.passkeys.delete(id);
  }

  private passkeyRows(contactId: number): HubPasskey[] {
    return [...this.passkeys.values()]
      .filter((row) => row.contactId === contactId)
      .map((row) => ({ id: row.id, cred_id: row.credId, platform: row.platform, label: row.label, transports: row.transports, backed_up: row.backedUp, created_at: row.createdAt, last_used_at: row.lastUsedAt }));
  }

  private passkeyOp(op: HubOp, body: HubBody): HubResponse {
    if (!this.passkeyOps) throw new HubError('hub_not_supported', 'هذه الخدمة غير متاحة حاليًا', 501);
    const text = (key: string, max: number): string => (/^[A-Za-z0-9_-]+$/.test(str(body, key, max + 1)) && str(body, key, max + 1).length <= max ? str(body, key, max) : '');
    const now = (): string => new Date().toISOString().slice(0, 19).replace('T', ' ');
    const source = str(body, 'source', 40).toLowerCase();
    if (op === 'passkey_login') {
      if (source !== 'app-ios' && source !== 'app-android') throw new HubError('app_only', 'الدخول من تطبيق Investors Club فقط', 403);
      const cred = text('cred_id', 1400);
      if (!cred) throw new HubError('bad_request', 'cred_id مطلوب', 400);
      const row = [...this.passkeys.values()].find((item) => item.credId === cred);
      const owner = row ? this.contacts.get(row.contactId) : undefined;
      if (!row || !owner || !owner.verified || owner.passHash === '') throw new HubError('no_passkey', 'هذا المفتاح غير مسجل لدينا — سجّل الدخول برمز واتساب', 404);
      if (body.check === 1 || body.check === '1') return { ok: true, eligible: 1, contact_id: owner.id, public_key: row.publicKey, counter: row.counter, lang: 'ar' };
      const uuid = this.uuid(body, false);
      if (uuid.length < 8) throw new HubError('bad_request', 'uuid مطلوب', 400);
      row.counter = Math.max(row.counter, Math.max(0, Math.trunc(Number(body.counter) || 0)));
      row.lastUsedAt = now();
      if (body.backed_up) row.backedUp = 1;
      owner.lastLoginAt = Date.now();
      this.visitors.set(uuid, owner.id);
      return { ok: true, contact: this.publicContact(owner) };
    }
    const owner = this.byUuid(body);
    if (!owner || !owner.verified || owner.passHash === '') throw new HubError('no_account', 'سجّل الدخول أولًا', 401);
    if (op === 'passkey_add') {
      const cred = text('cred_id', 1400);
      const key = text('public_key', 2000);
      if (cred.length < 16 || key.length < 40) throw new HubError('bad_request', 'cred_id و public_key مطلوبان', 400);
      const old = [...this.passkeys.values()].find((item) => item.credId === cred);
      if (old && old.contactId !== owner.id) throw new HubError('passkey_exists', 'هذا المفتاح مسجل على حساب آخر', 409);
      const fields = { publicKey: key, counter: Math.max(0, Math.trunc(Number(body.counter) || 0)), transports: str(body, 'transports', 120), platform: source === 'app-ios' || source === 'app-android' ? source : 'app', label: str(body, 'label', 120), backedUp: (body.backed_up ? 1 : 0) as 0 | 1 };
      if (old) Object.assign(old, fields);
      else {
        if (this.passkeyRows(owner.id).length >= 10) throw new HubError('passkey_limit', 'بلغت الحد الأقصى للأجهزة المفعّلة — احذف جهازًا قديمًا ثم أعد المحاولة', 409);
        const id = ++this.passkeySeq;
        this.passkeys.set(id, { id, contactId: owner.id, credId: cred, createdAt: now(), lastUsedAt: '', ...fields });
      }
      return { ok: true, passkeys: this.passkeyRows(owner.id) };
    }
    if (op === 'passkey_remove') {
      const before = this.passkeyRows(owner.id).length;
      if (body.all) this.dropPasskeys(owner.id);
      else {
        const id = Math.trunc(Number(body.id) || 0);
        if (id <= 0) throw new HubError('bad_request', 'id مطلوب', 400);
        if (this.passkeys.get(id)?.contactId === owner.id) this.passkeys.delete(id);
      }
      return { ok: true, removed: before - this.passkeyRows(owner.id).length, passkeys: this.passkeyRows(owner.id) };
    }
    return { ok: true, passkeys: this.passkeyRows(owner.id) };
  }

  private uuid(body: HubBody, strict = true): string {
    const uuid = str(body, 'uuid', 64).replace(/[^a-zA-Z0-9-]/g, '');
    if (uuid.length < 8 && strict) throw new HubError('bad_uuid', 'معرّف الزائر غير صحيح', 400);
    return uuid;
  }

  /** Store purchase → membership: `member_change(extend)`, idempotent on the store reference (plugin 2.7.0). */
  private activateMember(body: HubBody): HubResponse {
    const id = Number(body.contact_id);
    const contact = Number.isInteger(id) ? this.contacts.get(id) : undefined;
    if (!contact || !contact.verified) throw new HubError('not_found', 'الحساب غير موجود', 404);
    const { already } = this.admin.memberChange(contact, 'extend', Number(body.days), 'store', str(body, 'reference', 190), 0, str(body, 'product', 120));
    return { ok: true, contact: this.publicContact(contact), already };
  }

  private byUuid(body: HubBody): MockContact | null {
    const id = this.visitors.get(this.uuid(body));
    return id ? (this.contacts.get(id) ?? null) : null;
  }

  private findAccount(login: string): MockContact | null {
    const email = normEmail(login);
    const phone = email ? '' : normPhone(login);
    for (const contact of this.contacts.values()) {
      if (!contact.passHash) continue;
      if (email && contact.email === email) return contact;
      if (phone && contact.phoneNorm === phone) return contact;
    }
    return null;
  }

  private create(): MockContact {
    const contact = blankContact(nextId(this.state, 'contact'), Date.now());
    this.contacts.set(contact.id, contact);
    return contact;
  }

  /** M32, as plugin 2.7.2 resolves `referral`: digits → an existing, verified, active member — or the registration is refused. */
  private resolveReferral(body: HubBody): MockContact | null {
    const referral = str(body, 'referral', 40);
    if (!referral) return null;
    const id = Number.parseInt(referral.replace(/\D+/g, ''), 10);
    const contact = id > 0 ? this.contacts.get(id) : undefined;
    if (!contact || !contact.passHash || !contact.verified) {
      throw new HubError('referral', 'كود الدعوة غير صحيح — راجعه مع من دعاك، أو امسحه وأكمل التسجيل', 400);
    }
    return contact;
  }

  private register(body: HubBody): HubResponse {
    const name = str(body, 'name', 120);
    const country = str(body, 'country', 5).toLowerCase() || 'sa';
    const email = normEmail(str(body, 'email', 190));
    const persona = str(body, 'persona', 20).toLowerCase();
    const bio = str(body, 'bio', 600);
    const password = typeof body.password === 'string' ? body.password : '';
    // M69 (plugin 2.18.0): «فرد / شركة» — a company registration must carry the company name.
    const memberType = str(body, 'member_type', 20).toLowerCase() || 'individual';
    const companyName = str(body, 'company_name', 190);
    if (!name) throw new HubError('invalid', 'الاسم مطلوب', 400);
    if (memberType !== 'individual' && memberType !== 'company') throw new HubError('invalid', 'اختر نوع الحساب: فرد أو شركة', 400);
    if (memberType === 'company' && companyName.trim().length < 2) throw new HubError('company_name', 'اكتب اسم الشركة لإكمال التسجيل', 400);
    const phoneNorm = phoneIntl(country, str(body, 'phone', 40));
    if (!phoneNorm) throw new HubError('phone', 'رقم الجوال غير صحيح أو ناقص — اكتبه بدون مسافات وبدون رمز الدولة', 400);
    if (!PERSONAS.includes(persona)) throw new HubError('invalid', 'اختر فئتك: محايد، رائد أعمال، أو مستثمر', 400);
    // Plugin 2.27.0 (M203): the bio is asked later; a given one still has to say something.
    if (bio && bio.length < 10) throw new HubError('invalid', 'اكتب نبذة مختصرة عنك (سطر على الأقل) لنكمل التسجيل', 400);
    // Plugin 2.34.0 (M272): a number the app server proved may open an account with no e-mail.
    if (!email && !(this.emailOptional && body.phone_proven)) throw new HubError('invalid', 'البريد الإلكتروني مطلوب — يصلك عليه رمز التفعيل', 400);
    if (email && !emailAllowed(email)) throw new HubError('email_domain', `${EMAIL_POLICY_TEXT} — هذا البريد غير مقبول`, 400);
    if (password.length < 6) throw new HubError('invalid', 'كلمة المرور 6 أحرف على الأقل', 400);
    const referrer = this.resolveReferral(body);
    const uuid = this.uuid(body);
    const existing = [...this.contacts.values()].find(
      (contact) => contact.passHash && ((email !== '' && contact.email === email) || contact.phoneNorm === phoneNorm),
    );
    if (existing?.verified) {
      throw new HubError('exists', 'عندك حساب بهذا البريد أو الجوال — سجّل الدخول، أو استخدم «نسيت كلمة المرور»', 409);
    }
    const contact = existing ?? this.create();
    Object.assign(contact, {
      name,
      phone: phoneLocal(phoneNorm),
      phoneNorm,
      email,
      jobTitle: str(body, 'job_title', 150),
      persona,
      bio,
      memberType,
      ...(memberType === 'company' ? { company: companyName } : {}),
      passHash: hash(password),
      verified: false,
    });
    if (referrer && referrer.id !== contact.id) contact.referredBy = referrer.id;
    if (!existing) this.admin.event(contact.id, 'registered');
    this.visitors.set(uuid, contact.id);
    // Plugin 2.29.0 (M211): the app server proved the number first; the account opens here with no code.
    if (body.phone_proven) {
      contact.verified = true;
      contact.verifiedAt = Date.now();
      contact.phoneVerified = contact.phone;
      this.admin.event(contact.id, 'verified');
      return { ok: true, proven: 1, contact: this.publicContact(contact) };
    }
    return {
      ok: true,
      pending: true,
      mail_sent: 1,
      contact: this.publicContact(contact),
      referred_by: contact.referredBy,
      referred_name: contact.referredBy ? (this.contacts.get(contact.referredBy)?.name ?? '') : '',
      text: `أرسلنا رمز التفعيل إلى ${email}`,
    };
  }

  private resendCode(body: HubBody): HubResponse {
    const contact = this.byUuid(body);
    if (!contact || !contact.passHash || contact.verified) throw new HubError('invalid', 'لا يوجد حساب بانتظار التفعيل', 400);
    return { ok: true, mail_sent: 1, text: `أعدنا إرسال الرمز إلى ${contact.email}` };
  }

  private verify(body: HubBody): HubResponse {
    const contact = this.byUuid(body);
    const code = str(body, 'code', 10).replace(/\D+/g, '');
    if (!contact || !contact.passHash) throw new HubError('invalid', 'لا يوجد حساب بانتظار التفعيل', 400);
    if (contact.verified) return { ok: true, contact: this.publicContact(contact), already: true };
    if (code !== MOCK_CODE) throw new HubError('bad_code', 'الرمز غير صحيح أو انتهت صلاحيته', 400);
    contact.verified = true;
    contact.verifiedAt = Date.now();
    this.admin.event(contact.id, 'verified');
    if (contact.email.includes('+member@')) {
      contact.isMember = true;
      contact.memberStartedAt = Date.now();
      this.admin.event(contact.id, 'activated', { days: contact.memberDays, source: 'list' });
    } else if (contact.email.includes('+expired@')) {
      contact.isMember = true;
      contact.memberStartedAt = Date.now() - 400 * 86_400_000;
    }
    return { ok: true, contact: this.publicContact(contact) };
  }

  private login(body: HubBody): HubResponse {
    const password = typeof body.password === 'string' ? body.password : '';
    const account = this.findAccount(str(body, 'login', 190));
    if (!account || !password || account.passHash !== hash(password)) {
      throw new HubError('bad_login', 'البريد/الجوال أو كلمة المرور غير صحيحة', 401);
    }
    this.visitors.set(this.uuid(body), account.id);
    account.lastLoginAt = Date.now();
    if (!account.verified) {
      return { ok: true, pending: true, mail_sent: 1, contact: this.publicContact(account), text: `حسابك بانتظار التفعيل — أرسلنا الرمز إلى ${account.email}` };
    }
    return { ok: true, contact: this.publicContact(account) };
  }

  /** M46 (plugin 2.8.0): the server already verified the provider token — find or create the contact by e-mail. */
  private socialLogin(body: HubBody): HubResponse {
    const provider = str(body, 'provider', 20);
    const email = normEmail(str(body, 'email', 190));
    const sub = str(body, 'sub', 190);
    const name = str(body, 'name', 120) || email.slice(0, email.indexOf('@'));
    if (!email || !sub || (provider !== 'google' && provider !== 'apple')) {
      throw new HubError('invalid', 'بيانات الدخول غير مكتملة', 400);
    }
    let contact = [...this.contacts.values()].find((candidate) => candidate.email === email) ?? null;
    let created = false;
    if (!contact) {
      if (body.allow_create !== 1 && body.allow_create !== '1') {
        throw new HubError('registration_closed', 'التسجيل غير متاح في النسخة التجريبية حاليًا. سجّل الدخول بحساب الإدارة.', 403);
      }
      contact = this.create();
      created = true;
      // The random unusable password makes it a full account (has_account); a reset mail can replace it.
      Object.assign(contact, { name, email, verified: true, verifiedAt: Date.now(), passHash: hash(`social:${provider}:${sub}:${Date.now()}`) });
      this.admin.event(contact.id, 'registered');
      this.admin.event(contact.id, 'verified');
    } else if (!contact.verified) {
      // The provider vouches for the e-mail, so a pending account counts as verified now.
      contact.verified = true;
      contact.verifiedAt = Date.now();
      this.admin.event(contact.id, 'verified');
    }
    if (!contact.passHash) contact.passHash = hash(`social:${provider}:${sub}`);
    if (!contact.name) contact.name = name;
    contact.lastLoginAt = Date.now();
    this.visitors.set(this.uuid(body), contact.id);
    return { ok: true, contact: this.publicContact(contact), created: created ? 1 : 0 };
  }

  private profile(body: HubBody): HubResponse {
    const contact = this.byUuid(body);
    if (!contact || !contact.passHash) throw new HubError('no_account', 'سجّل الدخول أولًا', 401);
    const referrer = this.resolveReferral(body);
    if (referrer?.id === contact.id) throw new HubError('referral', 'كود الدعوة غير صحيح — راجعه مع من دعاك، أو امسحه وأكمل التسجيل', 400);
    const referred = referrer && !contact.referredBy && !contact.isMember ? referrer : null;
    if (referred) contact.referredBy = referred.id;
    if (str(body, 'name', 120)) contact.name = str(body, 'name', 120);
    const fields: [keyof MockContact & string, string, number][] = [
      ['jobTitle', 'job_title', 150],
      ['contactEmail', 'contact_email', 190],
      ['company', 'company', 190],
      ['city', 'city', 120],
      ['website', 'website', 300],
      ['bio', 'bio', 600],
      ['social', 'social', 800],
    ];
    for (const [field, key, max] of fields) {
      if (key in body) (contact as unknown as Record<string, string>)[field] = str(body, key, max);
    }
    // M147: the completion gate sends the phone (with its country) and the interests labels.
    if ('member_type' in body) {
      const kind = str(body, 'member_type', 20);
      if (kind === 'individual' || kind === 'company') contact.memberType = kind;
    }
    if ('phone' in body) {
      const phone = str(body, 'phone', 40).replace(/\D+/g, '');
      if (phone.length < 7) throw new HubError('phone', 'رقم الجوال غير صحيح', 400);
      const local = phone.startsWith('966') ? `0${phone.slice(3)}` : phone;
      // Plugin 2.27.0 (M203): the same refusal as the hub, and a dry run stores nothing.
      if ([...this.contacts.values()].some((other) => other.id !== contact.id && other.passHash && other.phone === local)) throw new HubError('exists', 'هذا الجوال مسجّل لحساب آخر', 400);
      if (body.dry_run) return { ok: true, contact: this.publicContact(contact), phone_norm: local, phone_local: local };
      contact.phone = local;
    }
    if (body.phone_verified) contact.phoneVerified = contact.phone;
    if ('interests' in body) contact.interests = str(body, 'interests', 300);
    // M74: the in-app category switch (mirrors the planned hub op_profile persona support).
    if ('persona' in body) {
      const persona = str(body, 'persona', 20).toLowerCase();
      if (!PERSONAS.includes(persona)) throw new HubError('invalid', 'اختر فئتك: محايد، رائد أعمال، أو مستثمر', 400);
      contact.persona = persona;
    }
    const password = typeof body.password === 'string' ? body.password : '';
    if (password) {
      if (password.length < 6) throw new HubError('invalid', 'كلمة المرور 6 أحرف على الأقل', 400);
      contact.passHash = hash(password);
    }
    return { ok: true, contact: this.publicContact(contact), ...(referred ? { referred_by: referred.id, referred_name: referred.name } : {}) };
  }

  private resetConfirm(body: HubBody): HubResponse {
    const account = this.findAccount(str(body, 'login', 190));
    const code = str(body, 'code', 10).replace(/\D+/g, '');
    const password = typeof body.password === 'string' ? body.password : '';
    if (!account || !account.resetPending || code !== MOCK_CODE) throw new HubError('bad_code', 'الرمز غير صحيح أو انتهت صلاحيته', 400);
    if (password.length < 6) throw new HubError('invalid', 'كلمة المرور 6 أحرف على الأقل', 400);
    account.passHash = hash(password);
    account.resetPending = false;
    return { ok: true };
  }

  private deleteAccount(body: HubBody): HubResponse {
    const contact = this.byUuid(body);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!contact || !contact.passHash) throw new HubError('no_account', 'سجّل الدخول أولًا', 401);
    if (!password || contact.passHash !== hash(password)) throw new HubError('bad_login', 'كلمة المرور غير صحيحة', 401);
    for (const [uuid, id] of this.visitors) {
      if (id === contact.id) this.visitors.delete(uuid);
    }
    this.contacts.delete(contact.id);
    this.dropPasskeys(contact.id); // M365-2
    this.chat.forget(contact.id);
    this.admin.event(contact.id, 'deleted');
    return { ok: true };
  }

  private publicContact(contact: MockContact): HubContact {
    // M271 (hub 2.33.0): the live period is whichever of the paid clock and the Success Partners clock ends later; a
    // lapsed partner year with nothing paid behind it reads as an expired membership.
    let held = contact.isMember;
    let days = contact.memberDays;
    let endMs = contact.memberStartedAt !== null ? contact.memberStartedAt + contact.memberDays * 86_400_000 : null;
    const partnerStart = typeof contact.honoraryAt === 'number' ? null : (contact.partnerAt ?? null);
    const partnerEndMs = partnerStart !== null ? partnerStart + MOCK_PARTNER_DAYS * 86_400_000 : null;
    if (partnerEndMs !== null && !(held && (endMs === null || endMs > partnerEndMs))) {
      held = true;
      days = MOCK_PARTNER_DAYS;
      endMs = partnerEndMs;
    }
    const daysLeft = held && endMs !== null ? Math.ceil((endMs - Date.now()) / 86_400_000) : null;
    const paid = held && (daysLeft === null || daysLeft > 0);
    const partnerRunning = mockPartnerEnd(contact);
    // M205 (hub 2.28.0): the honorary membership overrides the paid clock — a member with no days and no end date.
    const honorary = typeof contact.honoraryAt === 'number';
    const active = honorary || paid;
    return {
      referred_by: contact.referredBy ?? 0,
      honorary: honorary ? 1 : 0,
      honorary_since: honorary ? isoDate(contact.honoraryAt as number) : '',
      partner: partnerRunning !== null ? 1 : 0,
      partner_since: partnerRunning !== null ? isoDate(contact.partnerAt as number) : '',
      partner_end: partnerRunning !== null ? isoDate(partnerRunning) : '',
      partner_left: partnerRunning !== null ? Math.ceil((partnerRunning - Date.now()) / 86_400_000) : null,
      id: contact.id,
      name: contact.name,
      email: contact.email,
      phone: contact.phone,
      phone_verified: contact.phone !== '' && contact.phoneVerified === contact.phone ? 1 : 0,
      stage: contact.verified ? (active ? 2 : 1) : 0,
      is_member: active ? 1 : 0,
      member_left: honorary ? null : daysLeft,
      member_days: days,
      member_end: honorary ? '' : endMs !== null ? isoDate(endMs) : '',
      member_expired: held && !active ? 1 : 0,
      daily_limit: MOCK_DAILY_LIMIT,
      daily_left: active ? MOCK_DAILY_LIMIT : null,
      has_account: contact.passHash ? 1 : 0,
      verified: contact.verified ? 1 : 0,
      role: contact.role,
      is_admin: contact.verified && contact.role === 'admin' ? 1 : 0,
      job_title: contact.jobTitle,
      persona: contact.persona,
      website: contact.website,
      social: contact.social,
      avatar: contact.avatar,
      company: contact.company,
      member_type: contact.memberType,
      // M147: like hub 2.21.3 — present only once the member picked interests (an empty value would block every mock account).
      interests: contact.interests || undefined,
      // M156: like hub 2.26.0 — the real address of an Apple-relay account ('' until given).
      contact_email: contact.contactEmail ?? '',
      city: contact.city,
      bio: contact.bio,
      pending_pay: contact.passHash && contact.verified && !held && !honorary ? 1 : 0,
    };
  }
}
