import type { FastifyBaseLogger } from 'fastify';

import type { Mailer } from './mailer.js';
import { adminRoyal } from './adminMail.js';
import { royalHtml, royalText, type RoyalMail, type RoyalRow } from './royal.js';

/**
 * Management notifications: one plain-text Arabic e-mail per action, in the style of the website's
 * own notifications (subject prefix [Vibes Ventures], Riyadh time), sent to the NOTIFY_EMAIL list.
 * Sending never blocks or fails a request: mails go out in the background and errors are logged.
 */
const SUBJECT_PREFIX = '[Vibes Ventures]';
const APP_NAME = 'تطبيق نادي المستثمرين';
const DASHBOARD_URL = 'https://dashboard.vibesholdingsa.com';
const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const riyadhFormat = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', {
  timeZone: 'Asia/Riyadh',
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const dayFormat = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });

export function riyadhDateTime(value: string | number | Date): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : riyadhFormat.format(date);
}

/** «الأحد 20 سبتمبر 2026» for a YYYY-MM-DD date. */
export function arabicDay(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return `${WEEKDAYS[parsed.getUTCDay()]} ${dayFormat.format(parsed)}`;
}

export function formatAmount(amount: number, currency: string): string {
  return `${new Intl.NumberFormat('en-US').format(amount)} ${currency === 'SAR' ? 'ريال' : currency}`;
}

// M122: the same helpers in English, for the member pushes of English-language devices.
const riyadhFormatEn = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Riyadh',
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const dayFormatEn = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

export function riyadhDateTimeEn(value: string | number | Date): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : riyadhFormatEn.format(date);
}

/** "Sunday 20 September 2026" for a YYYY-MM-DD date. */
export function englishDay(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : dayFormatEn.format(parsed);
}

export function formatAmountEn(amount: number, currency: string): string {
  return `${new Intl.NumberFormat('en-US').format(amount)} ${currency}`;
}

type Person = { name: string; phone: string; email: string };
type Answer = { label: string; value: string };

export type VisitLike = Person & {
  id: string;
  date: string;
  time: string;
  endTime: string;
  purpose: string;
  note: string;
  createdAt: string;
  adminNote: string | null;
};

export type PaymentLike = Person & {
  id: string;
  serviceTitle: string;
  amount: number;
  currency: string;
  memberPrice: boolean;
  answers: Answer[];
  provider: string;
  createdAt: string;
  transactionId: string | null;
  failureReason: string | null;
};

export type ServiceRequestLike = { serviceTitle: string; answers: Answer[]; sender: Person | null; channel: string };

export type ActivationLike = {
  contactId: number;
  name: string;
  email: string;
  phone: string;
  productId: string;
  store: string;
  reference: string;
  days: number;
  expiresAt: string | null;
  environment: string;
  /** M156: the real address of an Apple-relay account (hub 2.26.0), '' when none. */
  contactEmail?: string;
  /** M156: the member's language for his own mail. */
  lang?: 'ar' | 'en';
  /** M156: the number on the membership card. */
  cardNumber?: string;
};

/**
 * The annual membership price as the admins read it on a store-activation mail (owner, 2026-12-11).
 * Fixed wording: the store charges each member in his own currency and the server never receives
 * the paid amount. Admin mail only — never on a member-facing surface (CLAUDE.md rule 3).
 */
const ANNUAL_PRICE_LINE = '1,900 ريال بدلًا من 3,900 ريال';

export type NotifierDeps = { mailer: Mailer; recipients: string[]; log: FastifyBaseLogger; appEnv: 'test' | 'production'; publicUrl?: string };

/** The store as a member reads it on his mail. */
function storeLabel(store: string, lang: 'ar' | 'en'): string {
  const key = store.toUpperCase();
  if (key === 'APP_STORE') return lang === 'en' ? 'Apple App Store' : 'متجر Apple App Store';
  if (key === 'PLAY_STORE') return lang === 'en' ? 'Google Play' : 'متجر Google Play';
  if (key === 'PAYMOB_LINK' || key === 'MOYASAR' || key === 'PAYMOB') return lang === 'en' ? 'online payment' : 'الدفع الإلكتروني';
  return store;
}

function personLines(person: Person | null): string[] {
  if (!person) return ['المرسل: زائر بدون حساب'];
  return [`الاسم: ${person.name || '—'}`, `الجوال: ${person.phone || '—'}`, `البريد: ${person.email || '—'}`];
}

function answerLines(answers: Answer[]): string[] {
  return answers.filter((answer) => answer.value.trim()).map((answer) => `${answer.label}: ${answer.value.trim()}`);
}

function gatewayName(provider: string): string {
  if (provider === 'code') return 'بدون بوابة — كود خصم 100%';
  if (provider === 'moyasar') return 'ميسر (Moyasar)';
  return provider === 'mock' ? 'تجريبية (بدون بوابة حقيقية)' : 'Paymob';
}

export class Notifier {
  /** The active list: the variable's at construction, the dashboard's once one is saved (M16). */
  private recipients: string[];

  constructor(private readonly deps: NotifierDeps) {
    this.recipients = deps.recipients;
  }

  setRecipients(recipients: string[]): void {
    this.recipients = recipients;
  }

  get configured(): boolean {
    return this.deps.mailer.configured && this.recipients.length > 0;
  }

  status(): { configured: boolean; recipients: number } {
    return { configured: this.configured, recipients: this.recipients.length };
  }

  private dispatch(subject: string, lines: (string | null)[], html?: string): void {
    const fullSubject = `${SUBJECT_PREFIX}${this.deps.appEnv === 'test' ? ' [تجريبي]' : ''} ${subject}`;
    const body = lines.filter((line): line is string => line !== null);
    const stamp = `${riyadhDateTime(Date.now())} (الرياض)`;
    const text = [...body, '', `التاريخ: ${stamp}`, `المصدر: ${APP_NAME}`].join('\n');
    if (!this.recipients.length) {
      this.deps.log.info({ subject: fullSubject }, 'notification skipped: no recipients (NOTIFY_EMAIL or the dashboard list)');
      return;
    }
    this.deps.mailer
      .send({ to: this.recipients, subject: fullSubject, text, html: html ?? royalHtml(adminRoyal(subject, body, stamp)) })
      .then((sent) => this.deps.log.info({ subject: fullSubject, sent }, 'notification'))
      .catch((error: unknown) => this.deps.log.error({ err: error, subject: fullSubject }, 'notification mail failed'));
  }

  /** M156: a royal (HTML + text) mail to ONE member, in his language; the [تجريبي] mark in the test environment only. */
  private sendRoyal(to: string, subject: string, mail: RoyalMail, what: string): void {
    const address = to.trim();
    if (!address) {
      this.deps.log.warn({ what }, 'member mail skipped: no address');
      return;
    }
    const fullSubject = `${this.deps.appEnv === 'test' ? '[تجريبي] ' : ''}${subject}`;
    const seal = this.deps.publicUrl ? { sealUrl: `${this.deps.publicUrl}/pay/invoice-stamp.png` } : {};
    this.deps.mailer
      .send({ to: [address], subject: fullSubject, text: royalText(mail), html: royalHtml({ ...mail, ...seal }) })
      .then((sent) => this.deps.log.info({ subject: fullSubject, sent, what }, 'member mail'))
      .catch((error: unknown) => this.deps.log.error({ err: error, subject: fullSubject, what }, 'member mail failed'));
  }

  /** M138: one royal mail to a member — the receipts and status notices built in requests/mail.ts. */
  memberMail(to: string, subject: string, mail: RoyalMail, what: string): void {
    this.sendRoyal(to, subject, mail, what);
  }

  /** M138b: a ready document (the M108 invoice layout) to ONE member — the receipts built in requests/mail.ts. */
  memberDocument(to: string, subject: string, html: string, text: string, what: string): void {
    const address = to.trim();
    if (!address) {
      this.deps.log.warn({ what }, 'member mail skipped: no address');
      return;
    }
    const fullSubject = `${this.deps.appEnv === 'test' ? '[تجريبي] ' : ''}${subject}`;
    this.deps.mailer
      .send({ to: [address], subject: fullSubject, text, html })
      .then((sent) => this.deps.log.info({ subject: fullSubject, sent, what }, 'member mail'))
      .catch((error: unknown) => this.deps.log.error({ err: error, subject: fullSubject, what }, 'member mail failed'));
  }

  hqVisitRequested(visit: VisitLike): void {
    this.dispatch(`حجز زيارة للمقر من التطبيق: ${visit.name}`, [
      `طلب العضو حجز زيارة لمقر النادي من ${APP_NAME}.`,
      '',
      ...personLines(visit),
      `يوم الزيارة: ${arabicDay(visit.date)}`,
      `الوقت: من ${visit.time} إلى ${visit.endTime}`,
      `الغرض: ${visit.purpose}`,
      visit.note ? `ملاحظة العضو: ${visit.note}` : null,
      `تاريخ الحجز: ${riyadhDateTime(visit.createdAt)} (الرياض)`,
      `رقم الحجز: ${visit.id}`,
      '',
      'الحالة: بانتظار تأكيد الإدارة. التأكيد أو الرفض من التطبيق: حسابي ← طلبات زيارة المقر (إدارة).',
    ]);
  }

  hqVisitCancelled(visit: VisitLike): void {
    this.dispatch(`إلغاء زيارة للمقر من التطبيق: ${visit.name}`, [
      `ألغى العضو حجز زيارته لمقر النادي من ${APP_NAME}.`,
      '',
      ...personLines(visit),
      `يوم الزيارة: ${arabicDay(visit.date)}`,
      `الوقت: من ${visit.time} إلى ${visit.endTime}`,
      `الغرض: ${visit.purpose}`,
      `رقم الحجز: ${visit.id}`,
    ]);
  }

  hqVisitDecided(visit: VisitLike, status: 'confirmed' | 'rejected', adminName: string): void {
    this.dispatch(`${status === 'confirmed' ? 'تأكيد' : 'رفض'} زيارة للمقر: ${visit.name}`, [
      `${status === 'confirmed' ? 'أكدت' : 'رفضت'} الإدارة (${adminName}) حجز زيارة لمقر النادي من ${APP_NAME}.`,
      status === 'confirmed' ? 'صدر للعضو باركود دخول صالح لهذا الموعد فقط.' : null,
      '',
      ...personLines(visit),
      `يوم الزيارة: ${arabicDay(visit.date)}`,
      `الوقت: من ${visit.time} إلى ${visit.endTime}`,
      `الغرض: ${visit.purpose}`,
      visit.adminNote ? `ملاحظة الإدارة: ${visit.adminNote}` : null,
      `رقم الحجز: ${visit.id}`,
    ]);
  }

  /** M32: an invited registration confirmed its e-mail — the administration prepares the gift by hand. */
  inviteVerified(invite: { id: string; inviteeName: string; inviteePhone: string; inviteeEmail: string; inviterName: string; inviterNumber: string }): void {
    this.dispatch(`تسجيل جديد بدعوة عضو: ${invite.inviteeName}`, [
      `سجّل عضو جديد في ${APP_NAME} بكود دعوة أحد الأعضاء وفعّل بريده، والهدية عليه من الإدارة (تحددونها وتسلّمونها بأنفسكم).`,
      '',
      `العضو الجديد: ${invite.inviteeName || '—'}`,
      `جواله: ${invite.inviteePhone || '—'}`,
      `بريده: ${invite.inviteeEmail || '—'}`,
      '',
      `الداعي: ${invite.inviterName || '—'}`,
      `رقم عضوية الداعي: ${invite.inviterNumber}`,
      '',
      'القائمة الكاملة في لوحة الإدارة: قسم «الدعوات». عند تسليم الهدية اضغط «تم تسليم الهدية» واكتب ما سلّمتموه.',
    ]);
  }

  /** M184: the program agreement, mailed to the applicant the moment the application lands. M195: in his language. */
  affiliateAgreement(record: { name: string; email: string; lang?: 'ar' | 'en' }, agreementText: string, commissionLabel: string): void {
    const paragraphs = agreementText.replaceAll('{commission}', commissionLabel).split('\n').map((line) => line.trim()).filter(Boolean);
    if (record.lang === 'en') {
      this.sendRoyal(
        record.email,
        'Investors Club Affiliates Program agreement',
        {
          lang: 'en',
          title: 'Investors Club Affiliates Program agreement',
          subtitle: 'This agreement reaches you before your membership in the program is activated',
          greeting: `Welcome, ${record.name}`,
          lead: [
            'Your application to the Investors Club Affiliates Program has arrived. The full agreement follows; to continue, open the app: My account → Investors Club affiliates, then tap «I accept the agreement».',
            ...paragraphs,
          ],
          note: 'The application goes to the club management after you accept the agreement; only their approval activates your participation.',
        },
        'affiliate agreement',
      );
      return;
    }
    this.sendRoyal(
      record.email,
      'اتفاقية برنامج ممثلي نادي المستثمرين',
      {
        lang: 'ar',
        title: 'اتفاقية برنامج ممثلي نادي المستثمرين',
        subtitle: 'تصلك هذه الاتفاقية قبل تفعيل انضمامك',
        greeting: `أهلًا بك يا ${record.name}`,
        lead: [
          'وصل طلب انضمامك إلى برنامج ممثلي نادي المستثمرين. نرفق لك نص الاتفاقية كاملًا، وللمتابعة افتح التطبيق: حسابي ← ممثلو نادي المستثمرين، ثم اضغط «أوافق على الاتفاقية».',
          ...paragraphs,
        ],
        note: 'يُعرض الطلب على إدارة النادي بعد موافقتك على الاتفاقية، ولا يُفعَّل الانضمام إلا باعتماد الإدارة.',
      },
      'affiliate agreement',
    );
  }

  /** M184: the applicant accepted the agreement — the decision is the dashboard's. */
  affiliateApplied(record: { name: string; phone: string; email: string; code: string; entityType: string; bankName: string; iban: string; city: string; address: string; heardFrom: string; heardFromNote: string; lang?: 'ar' | 'en' }): void {
    this.dispatch(`طلب انضمام لبرنامج ممثلي نادي المستثمرين: ${record.name}`, [
      `قدّم أحد الأعضاء طلب انضمام لبرنامج ممثلي نادي المستثمرين من ${APP_NAME} ووافق على الاتفاقية.`,
      '',
      `الاسم: ${record.name || '—'}`,
      `صفة مقدّم الطلب: ${record.entityType === 'company' ? 'شركة' : 'فرد'}`,
      `الجوال: ${record.phone || '—'}`,
      `البريد: ${record.email || '—'}`,
      `رقم العضوية: ${record.code}`,
      `البنك: ${record.bankName}`,
      `الآيبان: ${record.iban}`,
      `المدينة: ${record.city}`,
      `العنوان: ${record.address}`,
      // M195 (owner): the source stands alone (no «Tell us the source» note), and the member's language is named.
      `عرفنا عن طريق: ${record.heardFrom}`,
      `لغة العضو: ${record.lang === 'en' ? 'English' : 'العربية'}`,
      '',
      'القبول أو الرفض من لوحة الإدارة: قسم «ممثلو نادي المستثمرين». لا يُفعَّل الممثل إلا بقراركم.',
    ]);
  }

  /** M184: the dashboard decided — the applicant hears it in a royal mail. M195: in his language. */
  affiliateDecided(record: { name: string; email: string; code: string; shortCode?: string; status: string; adminNote: string | null; lang?: 'ar' | 'en' }, link: string): void {
    // M198: the member is told the short alias he shares; the membership number stays his card's.
    const code = record.shortCode ?? record.code;
    const approved = record.status === 'approved';
    if (record.lang === 'en') {
      this.sendRoyal(
        record.email,
        approved ? 'Your Investors Club Affiliates Program membership is approved' : 'A decision on your Affiliates Program application',
        {
          lang: 'en',
          title: approved ? 'Your membership is approved' : 'The management’s decision on your application',
          greeting: `Welcome, ${record.name}`,
          lead: approved
            ? [
                'The club management approved your membership in the Investors Club Affiliates Program. Your referral link and your dashboard are in the app: My account → Investors Club affiliates.',
                'Reminder: the commission is earned for every member who registers through your code and actually pays the annual membership fee.',
              ]
            : ['Thank you for your interest in the Investors Club Affiliates Program. After review, the management has not approved the application at this time; you may apply again later.'],
          rows: approved
            ? [
                { label: 'Referral code', value: code },
                ...(link ? [{ label: 'Referral link', value: link }] : []),
              ]
            : record.adminNote
              ? [{ label: 'Management note', value: record.adminNote }]
              : [],
        },
        'affiliate decision',
      );
      return;
    }
    this.sendRoyal(
      record.email,
      approved ? 'اعتماد انضمامك لبرنامج ممثلي نادي المستثمرين' : 'قرار بشأن طلب انضمامك لبرنامج ممثلي نادي المستثمرين',
      {
        lang: 'ar',
        title: approved ? 'تم اعتماد انضمامك' : 'قرار الإدارة بشأن طلبك',
        greeting: `أهلًا بك يا ${record.name}`,
        lead: approved
          ? [
              'اعتمدت إدارة النادي انضمامك إلى برنامج ممثلي نادي المستثمرين. تجد رابط الإحالة الخاص بك ولوحة المتابعة في التطبيق: حسابي ← ممثلو نادي المستثمرين.',
              'تذكير: تُستحق العمولة عن كل عضو سجّل عبر رمزك وسدّد رسوم العضوية السنوية فعليًا.',
            ]
          : ['نشكر لك اهتمامك بالانضمام إلى برنامج ممثلي نادي المستثمرين. بعد المراجعة لم تعتمد الإدارة الطلب في الوقت الحالي، ويمكنك التقديم مجددًا لاحقًا.'],
        rows: approved
          ? [
              { label: 'رمز الإحالة', value: code },
              ...(link ? [{ label: 'رابط الإحالة', value: link }] : []),
            ]
          : record.adminNote
            ? [{ label: 'ملاحظة الإدارة', value: record.adminNote }]
            : [],
      },
      'affiliate decision',
    );
  }

  /** M184: «سحب الأرباح» — the manual bank transfer is the administration's work. */
  affiliatePayoutRequested(payout: { id: string; name: string; amount: number; bankName: string; accountName: string; iban: string }): void {
    this.dispatch(`طلب سحب أرباح من ممثل نادي المستثمرين: ${payout.name}`, [
      `قدّم أحد ممثلي نادي المستثمرين طلب سحب أرباحه من ${APP_NAME}. التحويل يدوي من الإدارة، ثم يُعلَّم الطلب «تم الدفع» من لوحة الإدارة: قسم «ممثلو نادي المستثمرين».`,
      '',
      `الممثل: ${payout.name}`,
      `المبلغ: ${payout.amount} ريال سعودي`,
      `اسم صاحب الحساب: ${payout.accountName}`,
      `البنك: ${payout.bankName}`,
      `الآيبان: ${payout.iban}`,
      `رقم الطلب: ${payout.id}`,
    ]);
  }

  /** M184: the transfer decision reaches the affiliate. English-only sweep (2026-12-08): in the language of his app. */
  affiliatePayoutDecided(payout: { name: string; amount: number; status: string; adminNote: string | null; iban: string }, email: string, lang: 'ar' | 'en' = 'ar'): void {
    const paid = payout.status === 'paid';
    if (lang === 'en') {
      this.sendRoyal(
        email,
        paid ? 'Your earnings were transferred — Investors Club Affiliates Program' : 'A decision on your payout request',
        {
          lang: 'en',
          title: paid ? 'Your earnings were transferred' : 'A decision on your payout request',
          greeting: `Welcome, ${payout.name}`,
          lead: paid
            ? ['The club management transferred your earnings to your registered bank account. Thank you for your effort in introducing the club.']
            : ['The management reviewed your payout request and did not approve it in its current form. Your balance stays in your account, and you can send a new request.'],
          rows: [
            { label: 'Amount', value: `SAR ${payout.amount}` },
            { label: 'IBAN', value: payout.iban },
            ...(payout.adminNote ? [{ label: 'Management note', value: payout.adminNote }] : []),
          ],
        },
        'affiliate payout',
      );
      return;
    }
    this.sendRoyal(
      email,
      paid ? 'تم تحويل أرباحك — برنامج ممثلي نادي المستثمرين' : 'قرار بشأن طلب سحب الأرباح',
      {
        lang: 'ar',
        title: paid ? 'تم تحويل أرباحك' : 'قرار بشأن طلب السحب',
        greeting: `أهلًا بك يا ${payout.name}`,
        lead: paid
          ? ['حوّلت إدارة النادي مبلغ أرباحك إلى حسابك البنكي المسجّل. شكرًا لجهدك في التعريف بالنادي.']
          : ['راجعت الإدارة طلب سحب الأرباح ولم يُعتمد في صورته الحالية. رصيدك يبقى محفوظًا في حسابك، ويمكنك تقديم طلب جديد.'],
        rows: [
          { label: 'المبلغ', value: `${payout.amount} ريال سعودي` },
          { label: 'الآيبان', value: payout.iban },
          ...(payout.adminNote ? [{ label: 'ملاحظة الإدارة', value: payout.adminNote }] : []),
        ],
      },
      'affiliate payout',
    );
  }

  /** M202: his code and link by e-mail, for a number WhatsApp could not reach. */
  affiliateLink(record: { name: string; email: string; lang?: 'ar' | 'en' }, code: string, link: string): void {
    const en = record.lang === 'en';
    this.sendRoyal(
      record.email,
      en ? 'Your code and link in the Investors Club Affiliates Program' : 'رمزك ورابطك في برنامج ممثلي نادي المستثمرين',
      {
        lang: en ? 'en' : 'ar',
        title: en ? 'Your code and link' : 'رمزك ورابطك',
        greeting: en ? `Hello, ${record.name}` : `مرحبًا ${record.name}`,
        lead: [
          en
            ? 'Here are your details in the Investors Club Affiliates Program. Any earlier code or link of yours keeps working, and you can see the details in your account in the app.'
            : 'هذه بياناتك في برنامج ممثلي نادي المستثمرين. أي رمز أو رابط سابق لك يظل يعمل كما هو، ويمكنك الاطلاع على التفاصيل من حسابك في التطبيق.',
        ],
        rows: [
          { label: en ? 'Code' : 'الرمز', value: code },
          { label: en ? 'Link' : 'الرابط', value: link },
        ],
      },
      'affiliate link',
    );
  }

  /** M186: the cycle target was met inside the window — the allowance joined the affiliate's balance. */
  affiliateBonus(record: { name: string; email: string; lang?: 'ar' | 'en' }, cycle: { n: number; target: number; bonus: number }): void {
    // English-only sweep (2026-12-08): in the language of his app, like his agreement and decision mails.
    if (record.lang === 'en') {
      this.sendRoyal(
        record.email,
        'Congratulations — you earned the transportation and incidental-expenses allowance',
        {
          lang: 'en',
          title: 'An achievement worth recognising',
          greeting: `Welcome, ${record.name}`,
          lead: [
            `You reached the performance cycle target by bringing in ${cycle.target} paying members. In recognition of your effort, the club management added the transportation and incidental-expenses allowance to your balance in the Investors Club Affiliates Program.`,
            'The allowance is paid out with your commissions under the payout terms. The details are in the app: My account → Investors Club affiliates.',
          ],
          rows: [
            { label: 'Cycle number', value: String(cycle.n) },
            { label: 'Allowance', value: `SAR ${cycle.bonus.toLocaleString('en-US')}` },
          ],
        },
        'affiliate bonus',
      );
      return;
    }
    this.sendRoyal(
      record.email,
      'تهانينا — استحققت بدل المواصلات والمصروفات النثرية',
      {
        lang: 'ar',
        title: 'إنجاز يستحق التقدير',
        greeting: `أهلًا بك يا ${record.name}`,
        lead: [
          `بلغت هدف دورة الأداء باستقطاب ${cycle.target} أعضاء دافعين، وتقديرًا لجهدك أضافت إدارة النادي بدل المواصلات والمصروفات النثرية إلى رصيدك في برنامج ممثلي نادي المستثمرين.`,
          'يُصرف البدل مع عمولاتك وفق أحكام صرف المستحقات، وتجد التفاصيل في التطبيق: حسابي ← برنامج ممثلي نادي المستثمرين.',
        ],
        rows: [
          { label: 'رقم الدورة', value: String(cycle.n) },
          { label: 'البدل', value: `${cycle.bonus.toLocaleString('en-US')} ريال سعودي` },
        ],
      },
      'affiliate bonus',
    );
  }

  /** M186: the counter ran out — the team renews it from the dashboard with a new duration and target. */
  affiliateCycleEnded(record: { name: string; phone: string; email: string; code: string }, cycle: { n: number; startAt: string; endAt: string; target: number; paid: number | null; bonusAt: string | null }): void {
    this.dispatch(`طلب تجديد دورة ممثل نادي المستثمرين: ${record.name}`, [
      `انتهت مدة دورة الأداء لأحد ممثلي نادي المستثمرين في ${APP_NAME}، وينتظر تجديد الدورة بمدة جديدة وعدد أعضاء جديد.`,
      '',
      `الممثل: ${record.name || '—'}`,
      `الجوال: ${record.phone || '—'}`,
      `البريد: ${record.email || '—'}`,
      `رقم العضوية: ${record.code}`,
      `رقم الدورة: ${cycle.n}`,
      `المدة: من ${cycle.startAt.slice(0, 10)} إلى ${cycle.endAt.slice(0, 10)}`,
      `الأعضاء الدافعون خلال الدورة: ${cycle.paid ?? 0} من ${cycle.target}`,
      `بدل المواصلات: ${cycle.bonusAt ? 'استُحق وأُضيف إلى الرصيد' : 'لم يُستحق في هذه الدورة'}`,
      '',
      'التجديد من لوحة الإدارة: قسم «ممثلو نادي المستثمرين» ← «تجديد الدورة».',
    ]);
  }

  /** M186: the dashboard renewed the counter — the affiliate hears the new terms. */
  affiliateCycleRenewed(record: { name: string; email: string; lang?: 'ar' | 'en' }, cycle: { n: number; endAt: string; target: number; bonus: number }): void {
    // English-only sweep (2026-12-08): in the language of his app.
    if (record.lang === 'en') {
      this.sendRoyal(
        record.email,
        'A new performance cycle has started — Investors Club Affiliates Program',
        {
          lang: 'en',
          title: 'A new performance cycle',
          greeting: `Welcome, ${record.name}`,
          lead: [
            'The club management renewed your performance cycle in the Investors Club Affiliates Program, and the counter is now running in the app.',
            ...(cycle.bonus > 0 ? [`Bring in ${cycle.target} paying members before the cycle ends to receive the transportation and incidental-expenses allowance.`] : []),
          ],
          rows: [
            { label: 'Cycle number', value: String(cycle.n) },
            { label: 'Ends on', value: cycle.endAt.slice(0, 10) },
            { label: 'Target', value: `${cycle.target} paying members` },
            ...(cycle.bonus > 0 ? [{ label: 'Allowance', value: `SAR ${cycle.bonus.toLocaleString('en-US')}` }] : []),
          ],
        },
        'affiliate cycle',
      );
      return;
    }
    this.sendRoyal(
      record.email,
      'بدأت دورة أداء جديدة — برنامج ممثلي نادي المستثمرين',
      {
        lang: 'ar',
        title: 'دورة أداء جديدة',
        greeting: `أهلًا بك يا ${record.name}`,
        lead: [
          'جدّدت إدارة النادي دورة الأداء الخاصة بك في برنامج ممثلي نادي المستثمرين، والعدّاد يعمل الآن في التطبيق.',
          ...(cycle.bonus > 0 ? [`استقطب ${cycle.target} أعضاء دافعين قبل نهاية الدورة لتحصل على بدل المواصلات والمصروفات النثرية.`] : []),
        ],
        rows: [
          { label: 'رقم الدورة', value: String(cycle.n) },
          { label: 'تنتهي في', value: cycle.endAt.slice(0, 10) },
          { label: 'الهدف', value: `${cycle.target} أعضاء دافعين` },
          ...(cycle.bonus > 0 ? [{ label: 'البدل', value: `${cycle.bonus.toLocaleString('en-US')} ريال سعودي` }] : []),
        ],
      },
      'affiliate cycle',
    );
  }

  /** M215 (owner, 2026-11-07): the management hears of every honorary membership given or taken back. */
  honoraryChanged(record: { on: boolean; name: string; phone: string; email: string; contactId: number; by: string; note: string }): void {
    const action = record.on ? 'منح العضوية الشرفية' : 'سحب العضوية الشرفية';
    this.dispatch(`${action}: ${record.name || record.email}`, [
      record.on ? 'مُنح هذا العضو العضوية الشرفية من لوحة التحكم.' : 'سُحبت العضوية الشرفية من هذا العضو من لوحة التحكم.',
      '',
      ...personLines(record),
      `رقم الحساب: ${record.contactId}`,
      `نفّذ الإجراء: ${record.by || '—'}`,
      `الملاحظة: ${record.note}`,
    ]);
  }

  /** M271: the management hears of every Success Partners membership given or taken back; M275: a grant names its project. */
  partnerChanged(record: { on: boolean; name: string; phone: string; email: string; contactId: number; by: string; note: string; project?: string | null }): void {
    const action = record.on ? 'منح عضوية شركاء النجاح' : 'سحب عضوية شركاء النجاح';
    this.dispatch(`${action}: ${record.name || record.email}`, [
      record.on ? 'مُنح هذا العضو عضوية شركاء النجاح (360 يومًا) من لوحة التحكم.' : 'سُحبت عضوية شركاء النجاح من هذا العضو من لوحة التحكم.',
      '',
      ...personLines(record),
      ...(record.project ? [`المشروع المرتبط: ${record.project}`] : []),
      `رقم الحساب: ${record.contactId}`,
      `نفّذ الإجراء: ${record.by || '—'}`,
      `الملاحظة: ${record.note}`,
    ]);
  }

  /** M271: the member's own notice of a Success Partners grant (when WhatsApp cannot carry it) or of its end. */
  tellPartner(record: { on: boolean; to: string; lang: 'ar' | 'en'; name: string; until: string | null }): void {
    const { on, lang } = record;
    const name = record.name.trim();
    const appUrl = `${this.deps.publicUrl ?? 'https://vcmem.com'}/app`;
    const mail: RoyalMail =
      lang === 'en'
        ? {
            lang,
            title: on ? 'Success Partners Membership' : 'Your Success Partners Membership has ended',
            subtitle: 'Investors Club',
            greeting: name ? `Welcome, ${name}.` : 'Welcome.',
            lead: [on ? 'The administration has granted you the Success Partners Membership of Investors Club. The privileges of an active membership are open to you inside the app.' : 'Your Success Partners Membership has ended. Any active annual membership you hold is not affected.'],
            rows: on && record.until ? [{ label: 'Valid until', value: record.until }] : [],
            cta: { label: 'Open your membership card', url: appUrl },
          }
        : {
            lang,
            title: on ? 'عضوية شركاء النجاح' : 'انتهت عضوية شركاء النجاح',
            subtitle: 'Investors Club · نادي المستثمرين',
            greeting: name ? `أهلًا بك يا ${name}.` : 'أهلًا بك.',
            lead: [on ? 'منحتك الإدارة عضوية شركاء النجاح في نادي المستثمرين، ومزايا العضوية السارية متاحة لك من داخل التطبيق.' : 'انتهت عضوية شركاء النجاح الممنوحة لك، ولا يؤثر انتهاؤها في أي عضوية سنوية سارية لديك.'],
            rows: on && record.until ? [{ label: 'سارية حتى', value: record.until }] : [],
            cta: { label: 'افتح بطاقة عضويتك', url: appUrl },
          };
    this.sendRoyal(record.to, lang === 'en' ? (on ? 'Your Success Partners Membership' : 'Your Success Partners Membership has ended') : on ? 'عضوية شركاء النجاح' : 'انتهت عضوية شركاء النجاح', mail, 'success partners');
  }

  /** M216: the management's copy of a deletion from the dashboard. */
  accountDeletedByAdmin(record: { name: string; phone: string; email: string; contactId: number; by: string; note: string; told: boolean }): void {
    this.dispatch(`حذف حساب من لوحة التحكم: ${record.name || record.email}`, [
      'حُذف هذا الحساب نهائيًا من لوحة التحكم، وأُغلقت جلساته على جميع الأجهزة. الفواتير وسجلات الدفع محفوظة.',
      '',
      ...personLines(record),
      `رقم الحساب: ${record.contactId}`,
      `نفّذ الإجراء: ${record.by || '—'}`,
      `السبب: ${record.note}`,
      `إبلاغ صاحب الحساب بالبريد: ${record.told ? 'نعم' : 'لا'}`,
    ]);
  }

  /** M216: one short notice to the owner of a deleted account, when the admin chose to send it. */
  tellAccountDeleted(to: string, lang: 'ar' | 'en', name: string): void {
    const ar = lang === 'ar';
    const mail: RoyalMail = {
      lang,
      title: ar ? 'تم حذف حسابك' : 'Your account has been deleted',
      greeting: ar ? `السلام عليكم ${name}` : `Dear ${name}`,
      lead: ar
        ? ['نفيدكم بأن إدارة Investors Club حذفت حسابكم، ولم يعد الدخول إليه متاحًا.', 'إذا كان لديكم اشتراك عبر Apple أو Google فيمكنكم إلغاؤه من إعدادات المتجر، إذ لا يتوقف تلقائيًا بحذف الحساب.']
        : ['The Investors Club management has deleted your account, and it can no longer be accessed.', 'If you hold a subscription through Apple or Google, you can cancel it from the store settings: deleting the account does not stop it.'],
    };
    this.memberMail(to, ar ? 'حذف حسابك في Investors Club' : 'Your Investors Club account has been deleted', mail, 'account deleted notice');
  }

  /** M216: a member's 30 days ended; the deletion is executed from the member's sheet in the dashboard. */
  accountDeletionDue(row: { contactId: number; name: string; phone: string; email: string; requestedAt: string }): void {
    this.dispatch(`حان موعد حذف حساب: ${row.name || row.email}`, [
      `انتهت مهلة الثلاثين يومًا لطلب حذف الحساب (الطلب بتاريخ ${row.requestedAt.slice(0, 10)}).`,
      'نفّذوا الحذف من بطاقة العضو في لوحة التحكم:',
      `${DASHBOARD_URL}/#members@${row.contactId}`,
      '',
      ...personLines(row),
    ]);
  }

  /** M8: the web deletion page (legal/) — the deletion itself stays a verified manual step, never automatic. */
  accountDeletionRequested(request: { email: string; name: string; phone: string; note: string; ip: string }): void {
    this.dispatch(`طلب حذف حساب من صفحة الويب: ${request.email}`, [
      `وصل طلب حذف حساب من صفحة «حذف الحساب» العامة (وليس من داخل ${APP_NAME}).`,
      'مطلوب: التحقق من ملكية الحساب عبر البريد المسجل ثم تنفيذ الحذف خلال 30 يومًا كحد أقصى والرد على صاحبه.',
      '',
      `البريد المكتوب في الطلب: ${request.email}`,
      request.name ? `الاسم: ${request.name}` : null,
      request.phone ? `الجوال: ${request.phone}` : null,
      request.note ? `ملاحظة صاحب الطلب: ${request.note}` : null,
      `عنوان IP: ${request.ip}`,
      '',
      'تنبيه: النموذج عام ولا يتحقق من هوية المرسل — لا تحذفوا حسابًا قبل تأكيد صاحبه من بريده المسجل.',
    ]);
  }

  /** M30: a member asked for his membership card printed and delivered (his own choice, no charge). */
  /** M163: the member marked his printed card as received from the app; the dashboard shows the same mark. */
  /**
   * M288 (owner, 2026-11-29: «يوصلني ايميل ان عميل وثق حسابه… للعملاء اللي كانت مسجلة من قبل»): an account that
   * existed with an unproven number has just proven it on WhatsApp. A new sign-up is born proven and sends none.
   */
  phoneProven(member: { name: string; phone: string; email: string; contactId: number; how: 'signin' | 'app' }): void {
    this.dispatch(`✅ عميل وثّق حسابه عبر واتساب: ${member.name || member.phone}`, [
      member.how === 'signin'
        ? `وثّق العميل رقم واتساب الخاص بحسابه أثناء تسجيل الدخول إلى ${APP_NAME}.`
        : `وثّق العميل رقم واتساب الخاص بحسابه من داخل ${APP_NAME}.`,
      '',
      ...personLines(member),
      `رقم الحساب: ${member.contactId}`,
    ]);
  }

  /**
   * M304: yesterday's share of refused sign-in, sign-up and password-reset tries stood well above the days before.
   * One mail a morning at most (the funnel service decides); figures and causes only — no member is named.
   */
  signinStumbles(report: { day: string; share: number; baseline: number; baselineDays: number; tries: number; refused: number; steps: { label: string; tries: number; refused: number }[]; reasons: { label: string; step: string; count: number }[] }): void {
    this.dispatch(`⚠️ ارتفاع تعثّر الدخول والتسجيل أمس: ${report.share}% (المتوسط ${report.baseline}%)`, [
      `توقفت أمس (${report.day}) ${report.refused} محاولة من ${report.tries} عند تسجيل الدخول أو إنشاء الحساب أو استعادة كلمة المرور في ${APP_NAME}.`,
      `نسبة التوقف أمس: ${report.share}% · متوسط الأيام السابقة (${report.baselineDays}): ${report.baseline}%`,
      '',
      'حسب الخطوة:',
      ...report.steps.map((step) => `${step.label}: توقفت ${step.refused} من ${step.tries}`),
      '',
      'أكثر الأسباب:',
      ...report.reasons.map((reason) => `${reason.count} × ${reason.label}${reason.step ? ` (${reason.step})` : ''}`),
      '',
      'التفاصيل في لوحة التحكم: قسم «أسباب تعثّر التسجيل». الأرقام أعداد فقط، ولا يُحفظ اسم ولا بريد ولا رقم جوال.',
    ]);
  }

  cardReceivedByMember(request: { name: string; phone: string; email: string; cardNumber: string; method?: 'pickup' | 'delivery'; replacement?: boolean }): void {
    this.dispatch(`العضو أكد استلام كارت العضوية: ${request.name}`, [
      request.method === 'pickup'
        ? `أكد العضو من ${APP_NAME} أنه استلم كارت عضويته المطبوع من مقر النادي.`
        : `أكد العضو من ${APP_NAME} أن كارت عضويته المطبوع وصل إليه.`,
      request.replacement ? '(نسخة بديلة عن كارت سبق تسليمه)' : null,
      '',
      ...personLines(request),
      `رقم العضوية: ${request.cardNumber}`,
    ]);
  }

  /**
   * M295b (owner, 2026-11-30: «عايز إيميل مع كل طلب جديد كمان»): a member sent an introduction request from the
   * members directory. One mail per request, when it is sent: who asked and whom (name, membership number, category
   * and job of each), his note and the time. Like the acceptance mail it carries no phone and no e-mail of either.
   * M308 (owner: «اقدر ارفض او اقبل طلب التواصل ده»): the request now WAITS for the team, so the mail asks for its
   * decision and says what each choice does.
   */
  introductionRequested(mail: { id: string; at: string; from: { name: string; cardNumber: string; personaLabel: string; jobTitle: string }; to: { name: string; cardNumber: string; personaLabel: string; jobTitle: string }; note: string }): void {
    const side = (label: string, person: { name: string; cardNumber: string; personaLabel: string; jobTitle: string }): string[] =>
      [`${label}: ${person.name || '—'}`, person.cardNumber ? `رقم العضوية: ${person.cardNumber}` : '', [person.personaLabel, person.jobTitle].filter(Boolean).join(' · ')].filter(Boolean);
    this.dispatch(`طلب تواصل جديد بانتظار قراركم: ${mail.from.name} ← ${mail.to.name}`, [
      `أرسل عضو طلب تواصل إلى عضو آخر من دليل الأعضاء في ${APP_NAME}.`,
      'الطلب بانتظار قراركم، ولم يصل العضو بعد. عند قبولكم يصله الطلب وإشعاره، ثم يقبل أو يعتذر بنفسه. عند رفضكم يُغلق الطلب دون إشعار أيٍّ منهما.',
      'لا يصل أيًّا منهما رقم الآخر قبل قبول العضو نفسه.',
      '',
      ...side('صاحب الطلب', mail.from),
      '',
      ...side('العضو المطلوب التواصل معه', mail.to),
      mail.note ? '' : null,
      mail.note ? `رسالة صاحب الطلب: ${mail.note}` : null,
      '',
      `وقت الطلب: ${riyadhDateTime(mail.at)} (الرياض)`,
      `رقم الطلب: ${mail.id}`,
      'القبول أو الرفض من لوحة الإدارة: قسم «دليل الأعضاء». يصلكم بريد آخر عند قبول العضو للطلب.',
    ]);
  }

  /**
   * M295: an introduction request was accepted in the members directory. The team is told of every acceptance so it
   * can make the introduction itself; the mail names both members by name and membership number (their full records
   * open from the dashboard) and says which contact detail each one chose to pass — never the detail itself.
   */
  introductionAccepted(mail: { id: string; from: { name: string; cardNumber: string; personaLabel: string; jobTitle: string; shared: string[] }; to: { name: string; cardNumber: string; personaLabel: string; jobTitle: string; shared: string[] }; note: string }): void {
    // M295b: the WhatsApp number passes by itself; a side passes nothing only when its account holds no proven number.
    const passed = (shared: string[]): string => (shared.length ? shared.map((item) => (item === 'whatsapp' ? 'رقم واتساب' : 'البريد الإلكتروني')).join(' و') : 'لا شيء: لا يوجد في حسابه رقم موثّق على واتساب');
    const side = (label: string, person: { name: string; cardNumber: string; personaLabel: string; jobTitle: string; shared: string[] }): string[] => [
      `${label}: ${person.name || '—'}`,
      person.cardNumber ? `رقم العضوية: ${person.cardNumber}` : '',
      [person.personaLabel, person.jobTitle].filter(Boolean).join(' · '),
      `ما يصل الطرف الآخر منه: ${passed(person.shared)}`,
    ].filter(Boolean);
    const direct = mail.from.shared.length > 0 && mail.to.shared.length > 0;
    this.dispatch(`قبول طلب تواصل: ${mail.from.name} ← ${mail.to.name}`, [
      `قبل عضو طلب تواصل وصله من دليل الأعضاء في ${APP_NAME}.`,
      direct ? 'وصل كل طرف رقم الآخر على واتساب تلقائيًا، ويمكنهما التواصل مباشرة.' : 'أحد الطرفين لا يوجد في حسابه رقم موثّق على واتساب: يتولى فريق النادي التعريف بينهما.',
      '',
      ...side('صاحب الطلب', mail.from),
      '',
      ...side('العضو الذي قبل', mail.to),
      mail.note ? '' : null,
      mail.note ? `رسالة صاحب الطلب: ${mail.note}` : null,
      '',
      `رقم الطلب: ${mail.id}`,
      'التفاصيل في لوحة الإدارة: قسم «دليل الأعضاء». بعد التعريف علّم الطلب «تم التعريف».',
    ]);
  }

  cardPrintRequested(request: { id: string; name: string; phone: string; email: string; cardNumber: string; personaLabel: string; city: string; address: string; note: string; method?: 'pickup' | 'delivery' }): void {
    this.dispatch(`طلب طباعة كارت العضوية: ${request.name}`, [
      // M162: pickup at the HQ is free; delivery carries shipping fees by region (the management quotes them).
      request.method === 'pickup'
        ? `طلب العضو نسخة مطبوعة من كارت عضويته يستلمها من مقر النادي بدون رسوم (من ${APP_NAME}).`
        : `طلب العضو نسخة مطبوعة من كارت عضويته تُوصَّل إلى عنوانه، ومصاريف الشحن حسب المنطقة تُحدَّد له قبل الإرسال (من ${APP_NAME}).`,
      '',
      ...personLines(request),
      `رقم العضوية: ${request.cardNumber}`,
      request.personaLabel ? `الفئة: ${request.personaLabel}` : null,
      `المدينة: ${request.city}`,
      `العنوان: ${request.address}`,
      request.note ? `ملاحظة العضو: ${request.note}` : null,
      `رقم الطلب: ${request.id}`,
      '',
      'القائمة الكاملة في لوحة الإدارة: قسم «طلبات الكروت». عند التسليم علّم الطلب «تم التسليم».',
    ]);
  }

  /** M36: a member wrote to the management in «راسل الإدارة» and waits for an answer. */
  memberMessage(member: { name: string; phone: string; email: string; cardNumber: string; personaLabel: string; annual?: boolean }, text: string): void {
    this.dispatch(`رسالة جديدة من عضو: ${member.name || '—'}`, [
      `بعث أحد الأعضاء رسالة إلى الإدارة من ${APP_NAME} وينتظر الرد.`,
      '',
      ...personLines(member),
      member.cardNumber ? `رقم العضوية: ${member.cardNumber}` : null,
      member.personaLabel ? `الفئة: ${member.personaLabel}` : null,
      // M241: «راسل الإدارة» is open to every account, so the mail says who holds the annual membership.
      member.annual === undefined ? null : `العضوية السنوية: ${member.annual ? 'فعّالة' : 'غير مفعّلة'}`,
      '',
      `نص الرسالة:`,
      text,
      '',
      'الرد من لوحة الإدارة: قسم «رسائل الأعضاء». الرد يصل للعضو داخل التطبيق مع إشعار.',
    ]);
  }

  /** M11: a member applied (or re-applied) to «شخصية ومسيرة» and waits for the review. */
  profileApplied(member: { name: string; phone: string; email: string; memberNumber: string; resubmission: boolean }): void {
    this.dispatch(`طلب جديد في «شخصية ومسيرة»: ${member.name || '—'}`, [
      member.resubmission
        ? `عدّل أحد الأعضاء ملفه المعتمد في «شخصية ومسيرة» من ${APP_NAME}؛ النسخة المعتمدة ما زالت الظاهرة والتعديل بانتظار المراجعة.`
        : `قدّم أحد الأعضاء ملفه في «شخصية ومسيرة» من ${APP_NAME} وينتظر الاعتماد.`,
      '',
      ...personLines(member),
      member.memberNumber ? `رقم العضوية: ${member.memberNumber}` : null,
      '',
      'المراجعة من لوحة الإدارة: قسم «شخصية ومسيرة» — اعتماد أو رفض مع سبب، ويمكن تعديل النص وإضافة الصورة قبل الاعتماد.',
    ]);
  }

  /** M41: a CONFIRMED attendance registration in «أجندة النادي» (members at once; fee payers after the webhook). */
  agendaRegistered(
    registration: { id: string; name: string; phone: string; email: string; personaLabel: string; attendance: 'hq' | 'online'; member: boolean; paid: boolean; paymentId: string | null },
    event: { title: string; date: string; time: string; place: string; feeSar: number },
  ): void {
    this.dispatch(`تسجيل حضور: ${event.title} — ${registration.name || '—'}`, [
      `سجّل ${registration.member ? 'عضو' : 'مستخدم'} حضوره في فعالية من «أجندة النادي» في ${APP_NAME}.`,
      '',
      `الفعالية: ${event.title}`,
      `الموعد: ${event.date}${event.time ? ` · ${event.time}` : ''}`,
      event.place ? `المكان: ${event.place}` : null,
      `طريقة الحضور: ${registration.attendance === 'hq' ? 'حضوري في المقر' : 'أونلاين'}`,
      registration.member ? 'الرسوم: عضو — بدون رسوم' : event.feeSar > 0 ? `الرسوم: ${event.feeSar} ريال — مدفوعة داخل التطبيق (رقم العملية ${registration.paymentId ?? '—'})` : 'الرسوم: بدون رسوم',
      '',
      ...personLines(registration),
      registration.personaLabel ? `الفئة: ${registration.personaLabel}` : null,
      `رقم التسجيل: ${registration.id}`,
      '',
      'القائمة الكاملة في لوحة الإدارة: قسم «أجندة النادي» — افتح الفعالية لترى كل المسجّلين.',
    ]);
  }

  /** M301: a member asked to bring a guest to an event; the team approves or declines from the event's sheet. */
  agendaGuestRequested(request: { hostName: string; hostPhone: string; guestName: string; guestPhone: string }, event: { title: string; date: string; time: string }): void {
    this.dispatch(`طلب دعوة ضيف: ${event.title} — ${request.hostName || '—'}`, [
      `طلب أحد الأعضاء اصطحاب ضيف إلى فعالية من «أجندة النادي» في ${APP_NAME}. الطلب بانتظار قرار الإدارة.`,
      '',
      `الفعالية: ${event.title}`,
      `الموعد: ${event.date}${event.time ? ` · ${event.time}` : ''}`,
      '',
      `العضو: ${request.hostName || '—'}`,
      request.hostPhone ? `جوال العضو: ${request.hostPhone}` : null,
      `الضيف: ${request.guestName}`,
      `جوال الضيف: ${request.guestPhone}`,
      '',
      'الموافقة أو الاعتذار من لوحة الإدارة: قسم «أجندة النادي» — افتح «المسجّلون» في الفعالية ثم «طلبات الضيوف». الضيف لا يصله أي إشعار من التطبيق.',
    ]);
  }

  /** M44: a payment-link sale was PAID — the mail says exactly what, who, and what happened to the activation. */
  payLinkPaid(
    link: { kind: 'membership' | 'workshop' | 'other'; label: string; amountSar: number; days: number | null; contactId: number | null; contactName: string; customer: { name: string; phone: string; email: string }; paymentId: string; activation: string; activationNote: string | null },
    payment: { transactionId: string | null },
    memberEnd: string,
  ): void {
    const kindLabel = link.kind === 'membership' ? 'عضوية سنوية' : link.kind === 'workshop' ? 'ورشة / فعالية' : 'أخرى';
    const who = link.customer.name || link.contactName || '—';
    this.dispatch(`✅ دفعة ${kindLabel}: ${link.label} — ${who} (${link.amountSar} ريال)`, [
      `دفعة ناجحة عبر رابط دفع أنشأته الإدارة من اللوحة — النوع والعميل معروفان بالكامل.`,
      '',
      `النوع: ${kindLabel}`,
      `الوصف: ${link.label}`,
      `المبلغ: ${link.amountSar} ريال`,
      '',
      `العميل: ${who}`,
      link.customer.phone ? `جواله: ${link.customer.phone}` : null,
      link.customer.email ? `بريده: ${link.customer.email}` : null,
      payment.transactionId ? `رقم عملية البوابة: ${payment.transactionId}` : null,
      `رقم العملية عندنا: ${link.paymentId}`,
      '',
      link.kind !== 'membership'
        ? 'التفعيل: لا يلزم — بيع بلا عضوية.'
        : link.activation === 'done'
          ? `التفعيل: ✅ تم تفعيل العضوية تلقائيًا لحساب ${link.contactName || `#${link.contactId}`}${memberEnd ? ` حتى ${memberEnd}` : ''} — لا شيء عليك.`
          : `التفعيل: ⚠️ لم يتم تلقائيًا (${link.activationNote ?? 'راجع الهاب'}) — فعّل يدويًا من لوحة الأعضاء.`,
    ]);
  }

  /** M44: a payment-link attempt failed at the gateway. */
  payLinkFailed(link: { kind: string; label: string; amountSar: number; customer: { name: string } }, payment: { failureReason: string | null }): void {
    this.dispatch(`❌ محاولة دفع لم تكتمل: ${link.label} (${link.amountSar} ريال)`, [
      `محاولة دفع عبر رابط الإدارة لم تنجح${link.customer.name ? ` — العميل: ${link.customer.name}` : ''}.`,
      payment.failureReason ? `سبب البوابة: ${payment.failureReason}` : null,
      'الرابط ما زال صالحًا: يمكن للعميل المحاولة مرة أخرى بنفس الرابط.',
    ]);
  }

  /** M10: someone registered his interest in a workshop from the guide page. */
  workshopRegistered(registration: { id: string; workshopTitle: string; name: string; phone: string; email: string; personaLabel: string; note: string }): void {
    this.dispatch(`تسجيل في ورشة: ${registration.workshopTitle} — ${registration.name || '—'}`, [
      `سجّل أحد مستخدمي ${APP_NAME} اهتمامه بحضور ورشة من صفحة «دليل المحايد».`,
      '',
      `الورشة: ${registration.workshopTitle}`,
      ...personLines(registration),
      registration.personaLabel ? `الفئة: ${registration.personaLabel}` : null,
      registration.note ? `ملاحظته: ${registration.note}` : null,
      `رقم التسجيل: ${registration.id}`,
      '',
      'القائمة الكاملة في لوحة الإدارة: قسم «تسجيلات الورش». تفاصيل الموعد والحضور ترسلها الإدارة بنفسها للمسجّلين.',
    ]);
  }

  /** M16: a registration form (شركاء النجاح, the workshop…) was filled inside the app. */
  formSubmitted(submission: { formKey?: string; formTitle: string; name: string; phone: string; email: string; personaLabel: string; contactId: number | null; answers: { key?: string; label: string; value: string }[]; id: string }): void {
    if (submission.formKey === 'success-partners') {
      this.successPartnerSubmitted(submission);
      return;
    }
    this.dispatch(`تسجيل جديد: ${submission.formTitle} — ${submission.name || '—'}`, [
      `وصل تسجيل جديد في نموذج «${submission.formTitle}» من ${APP_NAME}.`,
      '',
      ...personLines(submission.contactId !== null || submission.name || submission.phone || submission.email ? submission : null),
      submission.personaLabel ? `الفئة: ${submission.personaLabel}` : null,
      '',
      ...answerLines(submission.answers),
      `رقم التسجيل: ${submission.id}`,
      '',
      'القائمة الكاملة في لوحة الإدارة: قسم «نماذج التسجيل». بعد التواصل غيّر حالته إلى «جارٍ التنفيذ» ثم «تم».',
    ]);
  }

  /**
   * M335 (owner, 2026-12-08: «شركاء النجاح عايزه يوصل علي ايميل مرتب و منظم جدا»): the Success Partners registration
   * gets a mail of its own — the project in the title, the owner and the project in two titled tables, the pitch
   * file and the dashboard page as two buttons — instead of the generic list of every answer.
   */
  private successPartnerSubmitted(submission: { formTitle: string; name: string; phone: string; email: string; personaLabel: string; contactId: number | null; answers: { key?: string; label: string; value: string }[]; id: string }): void {
    const answer = (key: string) => submission.answers.find((entry) => entry.key === key)?.value.trim() ?? '';
    const isFile = (value: string) => /^https?:\/\/\S+\/forms\/files\//.test(value);
    // M354: the form carries two attachments now — the pitch file keeps the button, the commercial register gets its own row.
    const crFile = isFile(answer('crFile')) ? answer('crFile') : '';
    // M360: the articles of association are a third attachment, with a row of their own.
    const articlesFile = isFile(answer('articlesFile')) ? answer('articlesFile') : '';
    const papers = new Set(['crFile', 'articlesFile']);
    const file = isFile(answer('deckFile')) ? answer('deckFile') : (submission.answers.find((entry) => !papers.has(entry.key ?? '') && isFile(entry.value))?.value.trim() ?? '');
    const company = answer('company') || 'بدون اسم شركة';
    const name = submission.name || [answer('firstName'), answer('lastName')].filter(Boolean).join(' ') || '—';
    // A tick box is stored «نعم» or «لا» (forms/service.ts): only «نعم» is a wish. Until M360 any stored value counted,
    // so the mail named both wishes for every request.
    const ticked = (key: string): boolean => answer(key) === 'نعم' || answer(key) === '1';
    const wants = [ticked('wantWebsite') ? 'موقع إلكتروني تعريفي' : '', ticked('wantApp') ? 'تطبيق على Google Play و App Store' : ''].filter(Boolean);
    const known = new Set([
      'firstName', 'lastName', 'country', 'city', 'whatsapp', 'email', 'company', 'stage', 'sector', 'summary', 'deckFile', 'crFile', 'articlesFile',
      'website', 'wantWebsite', 'hasApp', 'androidLink', 'iosLink', 'wantApp',
    ]);
    const row = (label: string, value: string, ltr?: boolean): RoyalRow[] => (value ? [{ label, value, ...(ltr ? { ltr } : {}) }] : []);
    // M360: a link reads left-to-right; «لا يوجد» is Arabic prose.
    const linkRow = (label: string, value: string): RoyalRow[] => row(label, value, value !== 'لا يوجد');
    const dashboard = `${DASHBOARD_URL}/#success`;
    const mail: RoyalMail = {
      lang: 'ar',
      title: 'شريك نجاح جديد',
      subtitle: `${company} — ${name}`,
      status: { label: 'بانتظار المراجعة', tone: 'wait' },
      lead: [`قدّم ${name} مشروع «${company}» في برنامج شركاء النجاح من داخل ${APP_NAME}.`],
      groups: [
        {
          heading: 'صاحب المشروع',
          rows: [
            ...row('الاسم', name),
            ...row('الجوال', submission.phone || answer('whatsapp'), true),
            ...row('البريد', submission.email || answer('email'), true),
            ...row('الفئة', submission.personaLabel),
            ...row('المكان', [answer('city'), answer('country')].filter(Boolean).join('، ')),
            { label: 'الحساب', value: submission.contactId !== null ? 'مسجّل في التطبيق' : 'زائر بدون حساب' },
          ],
        },
        {
          heading: 'المشروع',
          rows: [
            ...row('الشركة', company),
            ...row('القطاع', answer('sector')),
            ...row('المرحلة', answer('stage')),
            ...row('الوصف', answer('summary')),
            ...linkRow('الموقع الإلكتروني', answer('website')),
            ...row('لديه تطبيق', answer('hasApp')),
            ...linkRow('التطبيق على Google Play', answer('androidLink')),
            ...linkRow('التطبيق على App Store', answer('iosLink')),
            ...row('يرغب ضمن البرنامج في', wants.join(' + ')),
            { label: 'ملف العرض', value: file ? 'مرفق: افتحه من الزر أدناه' : 'لم يُرفق ملف' },
            crFile ? { label: 'السجل التجاري', value: crFile, ltr: true } : { label: 'السجل التجاري', value: 'لم يُرفق' },
            articlesFile ? { label: 'عقد التأسيس', value: articlesFile, ltr: true } : { label: 'عقد التأسيس', value: 'لم يُرفق' },
          ],
        },
        {
          heading: 'إجابات أخرى',
          rows: submission.answers
            .filter((entry) => entry.value.trim() && !known.has(entry.key ?? ''))
            .map((entry) => ({ label: entry.label, value: entry.value.trim() === '1' ? 'نعم' : entry.value.trim() })),
        },
      ],
      cta: file ? { label: 'فتح ملف العرض', url: file } : { label: 'فتح شركاء النجاح في اللوحة', url: dashboard },
      ...(file ? { cta2: { label: 'فتح شركاء النجاح في اللوحة', url: dashboard } } : {}),
      note: `رقم التسجيل: ${submission.id} · ${riyadhDateTime(Date.now())} (الرياض). بعد التواصل غيّر حالته في اللوحة إلى «جارٍ التنفيذ» ثم «تم»، فيصل صاحب المشروع إشعار بكل تغيير.`,
    };
    this.dispatch(`شريك نجاح جديد: ${company} — ${name}`, royalText(mail).split('\n'), royalHtml(mail));
  }

  serviceRequested(request: ServiceRequestLike): void {
    this.dispatch(`طلب خدمة من التطبيق: ${request.serviceTitle} — ${request.sender?.name || 'زائر'}`, [
      `طلب جديد لخدمة «${request.serviceTitle}» من ${APP_NAME}. فتح التطبيق واتساب (${request.channel}) برسالة الطلب الجاهزة.`,
      '',
      ...personLines(request.sender),
      ...answerLines(request.answers),
    ]);
  }

  /** «سجّل اهتمامك» on a golden company's in-app offer page (PROJECT_BRIEF §5.1): the CTA stays in-app. */
  goldenInterest(request: { companyName: string; code: string; sender: Person | null; name: string; phone: string; note: string }): void {
    this.dispatch(`تسجيل اهتمام بشراكة: ${request.companyName}`, [
      `سجّل ${request.sender ? 'عضو' : 'زائر'} اهتمامه بفرصة الشراكة في «${request.companyName}» من صفحة العرض داخل ${APP_NAME}.`,
      '',
      ...(request.sender ? personLines(request.sender) : [`الاسم: ${request.name || '—'}`, `الجوال: ${request.phone || '—'}`]),
      request.note.trim() ? `ملاحظة: ${request.note.trim()}` : null,
      `الشركة: ${request.companyName} (${request.code})`,
    ]);
  }

  paymentStarted(payment: PaymentLike): void {
    this.dispatch(`بدء دفع من التطبيق: ${payment.serviceTitle} — ${payment.name}`, [
      `بدأ العضو عملية دفع لخدمة «${payment.serviceTitle}» من ${APP_NAME}. لم يكتمل الدفع بعد.`,
      '',
      ...personLines(payment),
      `المبلغ: ${formatAmount(payment.amount, payment.currency)}${payment.memberPrice ? ' (سعر الأعضاء)' : ''}`,
      ...answerLines(payment.answers),
      `رقم العملية: ${payment.id}`,
      `بوابة الدفع: ${gatewayName(payment.provider)}`,
    ]);
  }

  paymentPaid(payment: PaymentLike): void {
    this.dispatch(`دفع ناجح من التطبيق: ${payment.serviceTitle} — ${payment.name}`, [
      `اكتمل دفع خدمة «${payment.serviceTitle}» من ${APP_NAME} (تأكيد من بوابة الدفع بعد التحقق من التوقيع).`,
      '',
      ...personLines(payment),
      `المبلغ: ${formatAmount(payment.amount, payment.currency)}${payment.memberPrice ? ' (سعر الأعضاء)' : ''}`,
      ...answerLines(payment.answers),
      `رقم العملية: ${payment.id}`,
      payment.transactionId ? `رقم عملية البوابة: ${payment.transactionId}` : null,
      `بوابة الدفع: ${gatewayName(payment.provider)}`,
      '',
      'يرجى التواصل مع العميل لبدء تنفيذ الخدمة.',
    ]);
  }

  /**
   * M110: the invoice mail (HTML) the moment a payment settles paid — to the customer, and the
   * exact same invoice to every registered admin address (owner, 2026-10-20: «ابعت للأدمن زيها
   * بالظبط لكل الأدمن المسجل»). Separate sends, so the customer never sees the admin list.
   * The awaited form reports each send's error text, for the dashboard resend and the mail probe.
   */
  async invoiceSend(input: { email: string; subject: string; text: string; html: string }): Promise<{ customer: string | null; admins: string | null }> {
    const subject = `${this.deps.appEnv === 'test' ? '[تجريبي] ' : ''}${input.subject}`;
    const sendTo = async (to: string[], mailSubject: string): Promise<string | null> => {
      try {
        const sent = await this.deps.mailer.send({ to, subject: mailSubject, text: input.text, html: input.html });
        this.deps.log.info({ subject: mailSubject, sent }, 'invoice mail');
        return sent ? null : 'smtp_not_configured';
      } catch (error) {
        this.deps.log.error({ err: error, subject: mailSubject }, 'invoice mail failed');
        return String(error).slice(0, 300);
      }
    };
    return {
      customer: input.email.trim() ? await sendTo([input.email.trim()], subject) : 'no_customer_email',
      admins: this.recipients.length ? await sendTo(this.recipients, `${SUBJECT_PREFIX} نسخة الإدارة — ${input.subject}`) : 'no_recipients',
    };
  }

  /** A minimal awaited send that surfaces the SMTP error text (the dashboard's mail probe). */
  async probe(): Promise<{ sent: boolean; error: string | null; recipients: number }> {
    if (!this.recipients.length) return { sent: false, error: 'no_recipients', recipients: 0 };
    try {
      const sent = await this.deps.mailer.send({
        to: this.recipients,
        subject: `${SUBJECT_PREFIX} فحص البريد — ${riyadhDateTime(Date.now())}`,
        text: `رسالة فحص من ${APP_NAME}: لو وصلتك، فإرسال البريد من السيرفر يعمل.`,
      });
      return { sent, error: sent ? null : 'smtp_not_configured', recipients: this.recipients.length };
    } catch (error) {
      return { sent: false, error: String(error).slice(0, 300), recipients: this.recipients.length };
    }
  }

  paymentFailed(payment: PaymentLike): void {
    this.dispatch(`دفع غير مكتمل من التطبيق: ${payment.serviceTitle} — ${payment.name}`, [
      `لم يكتمل دفع خدمة «${payment.serviceTitle}» من ${APP_NAME}.`,
      '',
      ...personLines(payment),
      `المبلغ: ${formatAmount(payment.amount, payment.currency)}`,
      payment.failureReason ? `سبب البوابة: ${payment.failureReason}` : null,
      `رقم العملية: ${payment.id}`,
    ]);
  }

  membershipActivated(activation: ActivationLike): void {
    const sandbox = activation.environment === 'SANDBOX';
    const rows = [
      { label: 'الاسم', value: activation.name || '—' },
      { label: 'الجوال', value: activation.phone || '—' },
      { label: 'البريد', value: activation.email || '—' },
      ...(activation.contactEmail ? [{ label: 'بريد التواصل', value: activation.contactEmail }] : []),
      ...(activation.cardNumber ? [{ label: 'رقم العضوية', value: activation.cardNumber }] : []),
      { label: 'المنتج', value: activation.productId },
      { label: 'المتجر', value: `${storeLabel(activation.store, 'ar')}${sandbox ? ' (بيئة اختبار)' : ''}` },
      { label: 'السعر', value: ANNUAL_PRICE_LINE },
      { label: 'المدة', value: `${activation.days} يومًا${activation.expiresAt ? ` · تنتهي في ${riyadhDateTime(activation.expiresAt)}` : ''}` },
      { label: 'مرجع العملية', value: activation.reference },
    ];
    // M156 (owner): the admins' copy wears the same royal shell as the member's.
    const html = royalHtml({
      lang: 'ar',
      title: 'تفعيل عضوية سنوية من المتجر',
      subtitle: activation.name,
      lead: [`اشترى العضو العضوية السنوية لنادي المستثمرين من داخل ${APP_NAME} عبر المتجر، وفُعّلت عضويته في الهب فورًا.`],
      rows,
      note: `${riyadhDateTime(Date.now())} (الرياض) · ${APP_NAME}`,
      ...(this.deps.publicUrl ? { sealUrl: `${this.deps.publicUrl}/pay/invoice-stamp.png` } : {}),
    });
    this.dispatch(
      `تفعيل عضوية سنوية من المتجر: ${activation.name}`,
      [
        `اشترى العضو العضوية السنوية لنادي المستثمرين من داخل ${APP_NAME} عبر متجر التطبيقات، وفُعّلت عضويته في الهب.`,
        '',
        ...personLines(activation),
        activation.contactEmail ? `بريد التواصل: ${activation.contactEmail}` : null,
        `المنتج: ${activation.productId}`,
        `المتجر: ${activation.store}${sandbox ? ' (بيئة اختبار)' : ''}`,
        `السعر: ${ANNUAL_PRICE_LINE}`,
        `المدة: ${activation.days} يومًا${activation.expiresAt ? ` · تنتهي في ${riyadhDateTime(activation.expiresAt)}` : ''}`,
        `مرجع العملية: ${activation.reference}`,
      ],
      html,
    );
  }

  /**
   * M156 (owner, 2026-10-29: «أي حد يشتري عضوية لازم فورًا يوصله إيميل… ملكي… قصير… على إيميله الحقيقي»): the
   * member's own confirmation, sent the moment the hub activates the membership — to the real address he gave
   * us over an Apple relay, else to the account's e-mail (a relay forwards it to his inbox anyway).
   */
  memberActivated(activation: ActivationLike): void {
    const lang = activation.lang === 'en' ? 'en' : 'ar';
    const to = (activation.contactEmail ?? '').trim() || activation.email;
    const name = activation.name.trim();
    const store = storeLabel(activation.store, lang);
    const until = activation.expiresAt ? (lang === 'en' ? riyadhDateTimeEn(activation.expiresAt) : riyadhDateTime(activation.expiresAt)).split(' ')[0] : '';
    const appUrl = `${this.deps.publicUrl ?? 'https://vcmem.com'}/app`;
    const mail: RoyalMail =
      lang === 'en'
        ? {
            lang,
            title: 'Your membership is active',
            subtitle: 'Investors Club · annual membership',
            greeting: name ? `Welcome, ${name}.` : 'Welcome.',
            lead: ['Your annual Investors Club membership is now active. Every partnership, service and privilege of the club is open to you inside the app.'],
            rows: [
              ...(activation.cardNumber ? [{ label: 'Membership no.', value: activation.cardNumber }] : []),
              ...(until ? [{ label: 'Valid until', value: until }] : []),
              { label: 'Purchased via', value: store },
              { label: 'Reference', value: activation.reference },
            ],
            cta: { label: 'Open your membership card', url: appUrl },
            note: `This is your activation confirmation. The purchase receipt is issued by ${store} to your store account.`,
          }
        : {
            lang,
            title: 'عضويتك مفعّلة',
            subtitle: 'Investors Club · العضوية السنوية',
            greeting: name ? `أهلًا بك يا ${name}.` : 'أهلًا بك.',
            lead: ['فُعّلت عضويتك السنوية في نادي المستثمرين. كل الشراكات والخدمات والمزايا متاحة لك الآن من داخل التطبيق.'],
            rows: [
              ...(activation.cardNumber ? [{ label: 'رقم العضوية', value: activation.cardNumber }] : []),
              ...(until ? [{ label: 'سارية حتى', value: until }] : []),
              { label: 'تم الشراء عبر', value: store },
              { label: 'مرجع العملية', value: activation.reference },
            ],
            cta: { label: 'افتح بطاقة عضويتك', url: appUrl },
            note: `هذه الرسالة تأكيد تفعيل العضوية. إيصال الشراء يصلك من ${store} على حساب متجرك.`,
          };
    this.sendRoyal(to, lang === 'en' ? 'Your Investors Club membership is active' : 'عضويتك في Investors Club مفعّلة', mail, 'membership activation');
  }

  membershipActivationPending(activation: ActivationLike, reason: string): void {
    this.dispatch(`عضوية من المتجر تحتاج تفعيلًا يدويًا: ${activation.name}`, [
      `اشترى العضو العضوية السنوية من داخل ${APP_NAME}، لكن لم يمكن تفعيلها تلقائيًا في الهب (${reason}). يرجى تفعيلها يدويًا من لوحة الهب.`,
      '',
      ...personLines(activation),
      `رقم الحساب في الهب: ${activation.contactId}`,
      `المنتج: ${activation.productId}`,
      `المتجر: ${activation.store}${activation.environment === 'SANDBOX' ? ' (بيئة اختبار)' : ''}`,
      `المدة: ${activation.days} يومًا`,
      `مرجع العملية: ${activation.reference}`,
    ]);
  }

  /** M322: a member asked the team to change his category (his yearly change is used up) and waits for the decision. */
  personaChangeRequested(request: { id: string; name: string; phone: string; email: string; fromLabel: string; title: string; note: string }): void {
    this.dispatch(`طلب تغيير الفئة بانتظار قراركم: ${request.name || '—'}`, [
      `طلب أحد الأعضاء تغيير فئته من ${APP_NAME}، والطلب بانتظار قرار الإدارة.`,
      '',
      ...personLines(request),
      `الفئة الحالية: ${request.fromLabel || '—'}`,
      `الطلب: ${request.title}`,
      request.note ? `ملاحظة العضو: ${request.note}` : null,
      `رقم الطلب: ${request.id}`,
      '',
      'القبول أو الرفض من لوحة الإدارة: قسم «طلبات تغيير الفئة».',
    ]);
  }

  /**
   * M347 (owner, 2026-12-10): Meta refuses the club's WhatsApp messages because the account's balance is unpaid, so no
   * member receives a code. The caller (`WhatsappService`) sends this once per six hours at most; it names no member.
   */
  whatsappBalanceRefused(alert: { since: string; refused: number }): void {
    this.dispatch('تنبيه عاجل: Meta ترفض رسائل واتساب النادي لعدم سداد الرصيد', [
      `ترفض Meta حاليًا رسائل واتساب الصادرة من ${APP_NAME} لأن رصيد حساب واتساب للأعمال لديها غير مسدَّد.`,
      'ما دام الرصيد غير مسدَّد فلن يصل إلى الأعضاء رمز الدخول ولا رمز تأكيد الرقم ولا أي إشعار على واتساب.',
      '',
      `أول رسالة مرفوضة: ${riyadhDateTime(alert.since)} (الرياض)`,
      `الرسائل المرفوضة حتى الآن: ${alert.refused}`,
      '',
      'المطلوب: سداد الرصيد المستحق أو تحديث وسيلة الدفع في حساب واتساب للأعمال لدى Meta (إعدادات الفوترة والمدفوعات).',
      'يظهر التنبيه نفسه أعلى لوحة الإدارة، ويتحوّل إلى «عاد الإرسال» عند وصول أول رسالة بعد السداد. لا يُرسل هذا البريد أكثر من مرة كل 6 ساعات.',
      'للمرجع عند مراسلة دعم Meta: رمز الرفض لديها 131042.',
      '',
      `لوحة الإدارة: ${DASHBOARD_URL}`,
    ]);
  }

  /**
   * M322 (owner, 2026-12-02: «دخلت لقيت في طلبات تواصل ما وصلتني علي ايميل نهائي»): the morning's safety net. One mail
   * naming every dashboard section that still holds something waiting, with its count. The caller sends it once a
   * day and only when something waits; it names no member.
   */
  attentionDigest(rows: { label: string; count: number }[], total: number): void {
    this.dispatch(`🔔 ${total} بانتظاركم في لوحة الإدارة`, [
      `هذا ملخص ما ينتظر قراركم أو متابعتكم في لوحة إدارة ${APP_NAME} حتى هذه اللحظة.`,
      '',
      ...rows.map((row) => `${row.label}: ${row.count}`),
      '',
      `افتحوا اللوحة: ${DASHBOARD_URL}`,
      'يظهر العدد نفسه بجانب اسم كل قسم في القائمة الجانبية. يُرسل هذا الملخص مرة واحدة صباحًا، وفقط إذا وُجد ما ينتظر.',
    ]);
  }
}
