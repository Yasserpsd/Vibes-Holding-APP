import type { FastifyBaseLogger } from 'fastify';

import type { AffiliateService } from '../affiliate/service.js';
import type { AgendaService } from '../agenda/service.js';
import type { PersonaRequestsService } from '../auth/personaRequests.js';
import type { AuthService } from '../auth/service.js';
import { activeBanOf } from '../bans/store.js';
import type { CardService } from '../card/service.js';
import type { ContactService } from '../contact/service.js';
import { countryOfPhone } from '../dashboard/countries.js';
import { activityMs, type AccountsView, type AdminActor, type DashboardService } from '../dashboard/service.js';
import type { DirectoryService } from '../directory/service.js';
import type { DiscountsService } from '../discounts/service.js';
import type { FormsService } from '../forms/service.js';
import type { HqService } from '../hq/service.js';
import { COUNTRIES } from '../hub/phone.js';
import type { HubAccount } from '../hub/types.js';
import type { InterestsService } from '../interests/service.js';
import type { InvitesService } from '../invites/service.js';
import { isHonorary } from '../membership/honorary.js';
import type { PayLinksService } from '../paylinks/service.js';
import type { PaymentsService } from '../payments/service.js';
import type { RequestsService } from '../requests/service.js';
import type { WorkshopsService } from '../workshops/service.js';
import { buildWorkbook, when, yesNo, type CellValue, type ColumnKind, type SheetSpec } from './workbook.js';

/**
 * M361 (owner, 2026-12-14: «اعمل اكسبورد لكل الداتا اللي عندي في شكل شيت اكسيل فيه كل بياناتهم»): ONE workbook with
 * everything the dashboard lists about people — the accounts first, then a sheet per list. Every sheet is read from
 * the source its own page reads (the hub for accounts, memberships and its payments — rule 2: nothing is kept here).
 *
 * Never in the file: passwords, session or device tokens, hub uuids, ticket and pass secrets, payment links and
 * gateway secrets, and the Projects Bank founders' contact data and decks (rule 4).
 */
export type ExportSources = {
  dashboard: Pick<DashboardService, 'exportAccounts' | 'exportHubPayments' | 'exportHubTickets' | 'exportHubLeads' | 'storePurchases' | 'successPartners' | 'ownPhotos'>;
  auth: Pick<AuthService, 'lastActiveAll'>;
  log: FastifyBaseLogger;
  interests?: Pick<InterestsService, 'labelsFor'>;
  invites?: Pick<InvitesService, 'list'>;
  affiliate?: Pick<AffiliateService, 'list' | 'balance'>;
  payments?: Pick<PaymentsService, 'adminList'>;
  forms?: Pick<FormsService, 'list'>;
  requests?: Pick<RequestsService, 'list'>;
  workshops?: Pick<WorkshopsService, 'list'>;
  agenda?: Pick<AgendaService, 'adminEvents' | 'registrations'>;
  hq?: Pick<HqService, 'adminList'>;
  card?: Pick<CardService, 'list'>;
  directory?: Pick<DirectoryService, 'adminList'>;
  contact?: Pick<ContactService, 'adminList'>;
  discounts?: Pick<DiscountsService, 'adminList' | 'usesOf'>;
  paylinks?: Pick<PayLinksService, 'list'>;
  personaRequests?: Pick<PersonaRequestsService, 'list'>;
};

/**
 * The members page's own selection. Owner, 2026-12-14, on his first filtered file: «يظهرلي في الشيت بس اللي طلبته…
 * ميظهرش كل ده» — under a selection the file is ONE sheet, the selected accounts; the other lists come only with
 * the whole export.
 */
export type ExportView = AccountsView & { q: string };
export const EVERYTHING: ExportView = { q: '', state: 'all', persona: 'all', ends: 'all', wa: 'all', photo: 'all' };

export type ExportResult = { buffer: Buffer; fileName: string; whole: boolean; sheets: { name: string; rows: number; ok: boolean }[] };

type Column<T> = { header: string; kind?: ColumnKind; width?: number; value: (row: T) => CellValue };

const table = <T>(name: string, columns: Column<T>[], rows: readonly T[]): SheetSpec => ({
  name,
  columns: columns.map(({ header, kind, width }) => ({ header, kind, width })),
  rows: rows.map((row) => columns.map((column) => column.value(row))),
});

const PERSONA: Record<string, string> = { neutral: 'محايد', entrepreneur: 'رائد أعمال', investor: 'مستثمر' };
const STATE: Record<string, string> = { member: 'مدفوع', unpaid: 'غير دافع', expired: 'انتهت العضوية', lead: 'عميل محتمل' };
const ROLE: Record<string, string> = { admin: 'إدارة', publisher: 'موديريتور', member: 'عضو' };
const MEMBER_TYPE: Record<string, string> = { individual: 'فرد', company: 'شركة' };
const REQUEST_STATUS: Record<string, string> = { pending: 'قيد المراجعة', in_progress: 'جارٍ التنفيذ', done: 'تم', rejected: 'مرفوض', cancelled: 'ملغي', approved: 'مقبول', confirmed: 'مؤكَّد' };
const PAYMENT_STATUS: Record<string, string> = { created: 'لم يكتمل', paid: 'مدفوع', failed: 'فشل' };
const AFFILIATE_STATUS: Record<string, string> = { agreement: 'بانتظار الموافقة على الاتفاقية', pending: 'قيد المراجعة', approved: 'مقبول', rejected: 'مرفوض' };
const INTRO_STATE: Record<string, string> = { pending: 'بانتظار رد العضو', accepted: 'مقبول', declined: 'اعتذر العضو' };
const INTRO_REVIEW: Record<string, string> = { waiting: 'بانتظار قرار الإدارة', approved: 'وافقت الإدارة', rejected: 'رفضته الإدارة' };
const ATTENDANCE: Record<string, string> = { hq: 'حضوري', online: 'أونلاين' };
const SPACE: Record<string, string> = { office: 'مكتب خاص', meeting: 'قاعة الاجتماعات' };
const CARD_METHOD: Record<string, string> = { pickup: 'استلام من المقر', delivery: 'توصيل' };
const PAYLINK_KIND: Record<string, string> = { membership: 'عضوية سنوية', workshop: 'ورشة / فعالية', other: 'أخرى' };
const ACTIVATION: Record<string, string> = { auto: 'بانتظار الدفع', done: 'تم تفعيل العضوية', failed: 'تحتاج مراجعة', none: 'بدون تفعيل', activated: 'تم التفعيل', pending: 'قيد التفعيل', ignored: 'لم يُحتسب', skipped: 'لم يُحتسب', duplicate: 'مكرّر' };
const LANG: Record<string, string> = { ar: 'العربية', en: 'الإنجليزية' };
const COUNTRY = new Map(COUNTRIES.map((country) => [country.code, country.name]));

const label = (map: Record<string, string>, value: unknown): string => (typeof value === 'string' && value ? (map[value] ?? value) : '');
const countryName = (phone: string): string => {
  const code = countryOfPhone(phone);
  return code === '?' ? '' : (COUNTRY.get(code) ?? '');
};
/** The membership as the members page names it: honorary and Success Partners read as their own, never as a paid one. */
const membership = (account: HubAccount): string => (account.honorary === 1 ? 'عضوية شرفية' : account.partner === 1 ? 'شركاء النجاح' : label(STATE, account.state));
const failureNote = 'تعذّر تحميل هذه البيانات الآن. أعد التصدير بعد قليل.';

/** The file's day, in Riyadh. */
export function exportFileName(now = new Date(), whole = true): string {
  return `investors-club-${whole ? 'data' : 'selection'}-${new Date(now.getTime() + 3 * 60 * 60_000).toISOString().slice(0, 10)}.xlsx`;
}

/** The accounts no sheet may show (M361c/d): the honorary members and every account with no phone. */
type Hidden = { ids: Set<number>; phones: Set<string> };
const digits = (phone: unknown): string => (typeof phone === 'string' ? phone.replace(/\D/g, '') : '');
const isIdColumn = (header: string): boolean => header === 'رقم الحساب' || header === 'رقم الحساب المطابق' || header.startsWith('رقم حساب ');
const isPhoneColumn = (header: string): boolean => header === 'الجوال' || header.startsWith('جوال ');

/** A sheet without any row that names a hidden account, by its account number or its phone. */
function withoutHidden(spec: SheetSpec, hidden: Hidden): SheetSpec {
  if (!hidden.ids.size) return spec;
  const ids = spec.columns.flatMap((column, i) => (isIdColumn(column.header) ? [i] : []));
  const phones = spec.columns.flatMap((column, i) => (isPhoneColumn(column.header) ? [i] : []));
  if (!ids.length && !phones.length) return spec;
  const rows = spec.rows.filter((row) => !ids.some((i) => typeof row[i] === 'number' && hidden.ids.has(row[i] as number)) && !phones.some((i) => hidden.phones.has(digits(row[i]))));
  return rows.length === spec.rows.length ? spec : { ...spec, rows };
}

export class ExportService {
  constructor(private readonly sources: ExportSources) {}

  async workbook(admin: AdminActor, view: ExportView = EVERYTHING, now = new Date()): Promise<ExportResult> {
    const specs: SheetSpec[] = [];
    const report: ExportResult['sheets'] = [];
    // The accounts are the file: without them there is no export, and the hub's own sentence is the answer.
    const { spec: members, whole, hidden } = await this.members(admin, view);
    specs.push(members);
    report.push({ name: members.name, rows: members.rows.length, ok: true });
    // A selection is that list and nothing beside it.
    if (!whole) return { buffer: await buildWorkbook(specs, now), fileName: exportFileName(now, false), whole, sheets: report };
    // Every other list stands alone: one that fails leaves a sheet saying so, never a failed download.
    for (const [name, build] of this.others(admin)) {
      try {
        for (const built of await build()) {
          const spec = withoutHidden(built, hidden);
          specs.push(spec);
          report.push({ name: spec.name, rows: spec.rows.length, ok: true });
        }
      } catch (error) {
        this.sources.log.warn({ err: error, sheet: name }, 'export: a sheet could not be read');
        specs.push({ name, columns: [{ header: 'ملاحظة', width: 60 }], rows: [[failureNote]] });
        report.push({ name, rows: 0, ok: false });
      }
    }
    const stamp = new Date(now.getTime() + 3 * 60 * 60_000).toISOString().slice(0, 16).replace('T', ' ');
    specs.push({
      name: 'ملخص التصدير',
      columns: [{ header: 'الورقة', width: 36 }, { header: 'عدد السجلات', kind: 'number', width: 16 }, { header: 'الحالة', width: 40 }],
      rows: [...report.map((entry): CellValue[] => [entry.name, entry.rows, entry.ok ? 'تم' : failureNote]), ['وقت التصدير (كل الأوقات في الملف بتوقيت الرياض)', null, stamp]],
    });
    return { buffer: await buildWorkbook(specs, now), fileName: exportFileName(now, true), whole, sheets: report };
  }

  /** Sheet one: every account, every field the members page and the member sheet show for it. */
  private async members(admin: AdminActor, view: ExportView): Promise<{ spec: SheetSpec; whole: boolean; hidden: Hidden }> {
    const { dashboard, auth, interests, invites, affiliate } = this.sources;
    const own = await dashboard.ownPhotos();
    const chosen = await dashboard.exportAccounts(admin, view, new Set(own.keys()));
    const { whole } = chosen;
    // Owner, 2026-12-14: «عزل كامل… كإنهم مش موجودين غير لو فقط انا حبيت» — the honorary members leave every file
    // except the one he asks for by choosing «عضوية شرفية»; «اي رقم بدون جوال ميطلعش» — an account with no phone never does.
    const honoraryChosen = view.state === 'honorary';
    const accounts = chosen.accounts.filter((account) => Boolean(account.phone?.trim()) && (honoraryChosen || !isHonorary(account)));
    // M361d («شيلهم من باقي الشيتات كمان»): the same people leave every other sheet of the whole file, by account or phone.
    const hidden: Hidden = { ids: new Set(), phones: new Set() };
    for (const account of chosen.accounts) {
      if (!isHonorary(account) && account.phone?.trim()) continue;
      hidden.ids.add(account.id);
      if (digits(account.phone)) hidden.phones.add(digits(account.phone));
    }
    const optional = async <T>(read: (() => Promise<T>) | undefined, empty: T): Promise<T> => (read ? read().catch(() => empty) : empty);
    const [active, labels, invited, affiliates] = await Promise.all([
      optional(() => auth.lastActiveAll(), new Map<number, string>()),
      optional(interests ? () => interests.labelsFor(accounts.map((account) => account.id)) : undefined, {} as Record<number, string[]>),
      optional(invites ? () => invites.list() : undefined, []),
      optional(affiliate ? () => affiliate.list() : undefined, []),
    ]);
    const names = new Map(accounts.map((account) => [account.id, account.name]));
    const inviteOf = new Map(invited.map((invite) => [invite.inviteeId, invite]));
    const codeOf = new Map(affiliates.map((record) => [record.contactId, record.shortCode || record.code]));
    const lastActivity = (account: HubAccount): Date | string | null => {
      const ms = activityMs(active.get(account.id), account.last_login_at);
      return ms > 0 ? when(ms) : null;
    };
    type Row = (typeof accounts)[number];
    const spec = table<Row>(
      'الأعضاء',
      [
        { header: 'رقم الحساب', kind: 'number', value: (a) => a.id },
        { header: 'الاسم', width: 28, value: (a) => a.name },
        { header: 'الجوال', value: (a) => a.phone },
        { header: 'البريد الإلكتروني', width: 32, value: (a) => a.email },
        { header: 'الدولة', value: (a) => countryName(a.phone) },
        { header: 'المدينة', value: (a) => a.city },
        { header: 'الفئة', value: (a) => (a.state === 'lead' ? '' : label(PERSONA, a.persona)) },
        { header: 'نوع العضو', value: (a) => label(MEMBER_TYPE, a.member_type) },
        { header: 'الشركة', value: (a) => a.company },
        { header: 'المسمى الوظيفي', value: (a) => a.job_title },
        { header: 'حالة العضوية', value: membership },
        { header: 'دفع الاشتراك السنوي', value: (a) => yesNo(a.state === 'member' && a.honorary !== 1 && a.partner !== 1) },
        { header: 'الصلاحية', value: (a) => label(ROLE, a.role) },
        { header: 'نهاية العضوية', kind: 'date', value: (a) => (a.never_expires === 1 ? null : when(a.member_end)) },
        { header: 'الأيام المتبقية', kind: 'number', value: (a) => (a.never_expires === 1 ? null : a.member_left) },
        { header: 'بلا تاريخ انتهاء', value: (a) => yesNo(a.never_expires) },
        { header: 'عضوية شرفية', value: (a) => yesNo(a.honorary) },
        { header: 'العضوية الشرفية منذ', kind: 'date', value: (a) => when(a.honorary_since) },
        { header: 'شريك نجاح', value: (a) => yesNo(a.partner) },
        { header: 'بداية شراكة النجاح', kind: 'date', value: (a) => when(a.partner_since) },
        { header: 'نهاية شراكة النجاح', kind: 'date', value: (a) => when(a.partner_end) },
        { header: 'تاريخ التسجيل', kind: 'datetime', value: (a) => when(a.created_at) },
        { header: 'تاريخ تأكيد الحساب', kind: 'datetime', value: (a) => when(a.verified_at) },
        { header: 'الرقم موثّق عبر WhatsApp', value: (a) => (a.phone_verified === undefined ? '' : yesNo(a.phone_verified)) },
        { header: 'آخر نشاط', kind: 'datetime', value: lastActivity },
        { header: 'آخر تسجيل دخول', kind: 'datetime', value: (a) => when(a.last_login_at) },
        { header: 'الموقع المصدر', value: (a) => a.site },
        { header: 'كود الدعوة المستخدم', value: (a) => inviteOf.get(a.id)?.code ?? '' },
        { header: 'اسم الداعي', value: (a) => inviteOf.get(a.id)?.inviterName || (a.referred_by ? (names.get(a.referred_by) ?? '') : '') },
        { header: 'رقم حساب الداعي', kind: 'number', value: (a) => a.referred_by || inviteOf.get(a.id)?.inviterId || null },
        { header: 'كوده كممثل للنادي', value: (a) => codeOf.get(a.id) ?? '' },
        { header: 'الاهتمامات', width: 36, value: (a) => (labels[a.id] ?? []).join('، ') },
        { header: 'رسائل المستشار', kind: 'number', value: (a) => a.msg_count },
        { header: 'رصيد المستشار اليوم', kind: 'number', value: (a) => a.daily_left },
        { header: 'درجة الاهتمام', value: (a) => a.intent_label },
        { header: 'رصيد بنك المشاريع المتبقي', kind: 'number', value: (a) => a.pb?.left ?? null },
        { header: 'مشاريع فتحها من بنك المشاريع', kind: 'number', value: (a) => a.pb?.used ?? null },
        { header: 'رفع صورته الشخصية', value: (a) => yesNo(own.has(a.id)) },
        { header: 'محظور الآن', value: (a) => yesNo(activeBanOf(a.id) !== null) },
      ],
      accounts,
    );
    return { spec, whole, hidden };
  }

  private others(admin: AdminActor): [string, () => Promise<SheetSpec[]>][] {
    const s = this.sources;
    const person = <T extends { name: string; phone: string; email: string }>(): Column<T>[] => [
      { header: 'الاسم', width: 28, value: (r) => r.name },
      { header: 'الجوال', value: (r) => r.phone },
      { header: 'البريد الإلكتروني', width: 32, value: (r) => r.email },
    ];
    const list: [string, () => Promise<SheetSpec[]>][] = [];
    const add = (name: string, build: () => Promise<SheetSpec | SheetSpec[]>) => list.push([name, async () => [await build()].flat()]);

    add('شركاء النجاح', async () => {
      const { partners } = await s.dashboard.successPartners(admin);
      return table('شركاء النجاح', [
        { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
        { header: 'الاسم', width: 28, value: (r) => r.name },
        { header: 'الجوال', value: (r) => r.phone },
        { header: 'بداية العضوية', kind: 'date', value: (r) => when(r.since) },
        { header: 'نهاية العضوية', kind: 'date', value: (r) => when(r.end) },
        { header: 'الأيام المتبقية', kind: 'number', value: (r) => r.left },
        { header: 'المشروع المرتبط', width: 36, value: (r) => r.project?.title ?? '' },
      ], partners);
    });

    const forms = s.forms;
    if (forms) {
      add('نماذج التسجيل', async () => {
        const submissions = await forms.list();
        // One sheet per form, so every question is a column of its own.
        const byForm = new Map<string, typeof submissions>();
        for (const entry of submissions) byForm.set(entry.formKey, [...(byForm.get(entry.formKey) ?? []), entry]);
        type Row = (typeof submissions)[number];
        const sheets: SheetSpec[] = [];
        for (const rows of byForm.values()) {
          const questions = new Map<string, string>();
          for (const entry of rows) for (const answer of entry.answers) if (!questions.has(answer.key)) questions.set(answer.key, answer.label || answer.key);
          const fixed = new Set(['رقم الطلب', 'رقم الحساب', 'الاسم', 'الجوال', 'البريد الإلكتروني', 'الفئة', 'تاريخ الإرسال', 'الحالة', 'ملاحظة الإدارة', 'راجعه', 'تاريخ المراجعة', 'لغة التطبيق']);
          const columns: Column<Row>[] = [
            { header: 'رقم الطلب', value: (r) => r.id },
            { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
            ...person<Row>(),
            { header: 'الفئة', value: (r) => r.personaLabel },
            { header: 'تاريخ الإرسال', kind: 'datetime', value: (r) => when(r.createdAt) },
            { header: 'الحالة', value: (r) => label(REQUEST_STATUS, r.status ?? (r.handled ? 'done' : 'pending')) },
            { header: 'ملاحظة الإدارة', width: 30, value: (r) => r.adminNote ?? '' },
            { header: 'راجعه', value: (r) => r.handledBy ?? '' },
            { header: 'تاريخ المراجعة', kind: 'datetime', value: (r) => when(r.handledAt) },
            { header: 'لغة التطبيق', value: (r) => label(LANG, r.lang) },
            ...[...questions].map(([key, text]): Column<Row> => ({ header: fixed.has(text) ? `${text} (في النموذج)` : text, width: 30, value: (r) => r.answers.filter((answer) => answer.key === key).map((answer) => answer.value).join('\n') })),
          ];
          sheets.push(table(`نموذج ${rows[0]?.formTitle || rows[0]?.formKey || ''}`, columns, rows));
        }
        return sheets.length ? sheets : [table<Row>('نماذج التسجيل', [{ header: 'رقم الطلب', value: (r) => r.id }, ...person<Row>()], [])];
      });
    }

    const requests = s.requests;
    if (requests) {
      add('طلبات الخدمات', async () => {
        const entries = await requests.list();
        type Row = (typeof entries)[number];
        return table<Row>('طلبات الخدمات', [
          { header: 'رقم الطلب', value: (r) => r.id },
          { header: 'النوع', value: (r) => (r.kind === 'golden' ? 'الشركات الذهبية' : 'خدمة') },
          { header: 'الطلب', width: 34, value: (r) => r.title },
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          ...person<Row>(),
          { header: 'تاريخ الطلب', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'الحالة', value: (r) => label(REQUEST_STATUS, r.status) },
          { header: 'آخر تحديث', kind: 'datetime', value: (r) => when(r.updatedAt) },
          { header: 'راجعه', value: (r) => r.decidedBy ?? '' },
          { header: 'ملاحظة الإدارة', width: 30, value: (r) => r.adminNote ?? '' },
          { header: 'تفاصيل الطلب', width: 60, value: (r) => r.rows.map((row) => `${row.label}: ${row.value}`).join('\n') },
        ], entries);
      });
    }

    const payments = s.payments;
    if (payments) {
      add('مدفوعات الخدمات', async () => {
        const rows = await payments.adminList(null);
        type Row = (typeof rows)[number];
        return table<Row>('مدفوعات الخدمات', [
          { header: 'رقم العملية', value: (r) => r.id },
          { header: 'رقم الفاتورة', kind: 'number', value: (r) => r.invoiceNo ?? null },
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          ...person<Row>(),
          { header: 'الخدمة', width: 34, value: (r) => r.serviceTitle },
          { header: 'المبلغ', kind: 'money', value: (r) => r.amount },
          { header: 'العملة', value: (r) => r.currency },
          { header: 'الحالة', value: (r) => label(PAYMENT_STATUS, r.status) },
          { header: 'سعر الأعضاء', value: (r) => yesNo(r.memberPrice) },
          { header: 'كود الخصم', value: (r) => r.discountCode ?? '' },
          { header: 'نسبة الخصم %', kind: 'number', value: (r) => r.discountPercent ?? null },
          { header: 'المبلغ قبل الخصم', kind: 'money', value: (r) => r.preDiscountSar ?? null },
          { header: 'بوابة الدفع', value: (r) => r.provider },
          { header: 'رقم العملية لدى البوابة', value: (r) => r.transactionId ?? '' },
          { header: 'تاريخ الإنشاء', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'تاريخ الدفع', kind: 'datetime', value: (r) => when(r.paidAt) },
          { header: 'سبب الفشل', width: 30, value: (r) => r.failureReason ?? '' },
          { header: 'بيانات الطلب', width: 60, value: (r) => r.answers.map((answer) => `${answer.label}: ${answer.value}`).join('\n') },
        ], rows);
      });
    }

    add('مدفوعات العضوية والموقع', async () => {
      const rows = await s.dashboard.exportHubPayments(admin);
      type Row = (typeof rows)[number];
      return table<Row>('مدفوعات العضوية والموقع', [
        { header: 'الرقم', kind: 'number', value: (r) => r.id },
        { header: 'رقم الحساب', kind: 'number', value: (r) => r.contact_id || null },
        ...person<Row>(),
        { header: 'المبلغ', kind: 'money', value: (r) => r.amount_cents / 100 },
        { header: 'العملة', value: (r) => r.currency },
        { header: 'ناجحة', value: (r) => yesNo(r.success) },
        { header: 'الغرض', value: (r) => r.action },
        { header: 'رقم العملية', value: (r) => r.txn_id },
        { header: 'رقم الطلب', value: (r) => r.order_id },
        { header: 'ملاحظة', width: 30, value: (r) => r.note },
        { header: 'التاريخ', kind: 'datetime', value: (r) => when(r.created_at) },
      ], rows);
    });

    add('اشتراكات المتاجر', async () => {
      const events = (await s.dashboard.storePurchases(admin)).events;
      type Row = (typeof events)[number];
      return table<Row>('اشتراكات المتاجر', [
        { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
        { header: 'الاسم', width: 28, value: (r) => r.name },
        { header: 'المتجر', value: (r) => r.store },
        { header: 'نوع الحدث', value: (r) => r.type },
        { header: 'المنتج', value: (r) => r.productId },
        { header: 'تاريخ الشراء', kind: 'datetime', value: (r) => when(r.purchasedAt) },
        { header: 'تاريخ الانتهاء', kind: 'datetime', value: (r) => when(r.expiresAt) },
        { header: 'عدد الأيام', kind: 'number', value: (r) => r.days },
        { header: 'التفعيل', value: (r) => label(ACTIVATION, r.activation) },
        { header: 'ملاحظة', width: 30, value: (r) => r.note ?? '' },
        { header: 'تجريبي', value: (r) => yesNo(r.test) },
        { header: 'رقم العملية', value: (r) => r.transactionId ?? '' },
        { header: 'وقت الاستلام', kind: 'datetime', value: (r) => when(r.receivedAt) },
      ], events);
    });

    const affiliate = s.affiliate;
    if (affiliate) {
      add('ممثلو النادي', async () => {
        const records = await affiliate.list();
        const rows = await Promise.all(records.map(async (record) => ({ ...record, stats: await affiliate.balance(record.contactId).catch(() => null) })));
        type Row = (typeof rows)[number];
        return table<Row>('ممثلو النادي', [
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          ...person<Row>(),
          { header: 'الكود', value: (r) => r.shortCode || r.code },
          { header: 'رقم العضوية', value: (r) => r.code },
          { header: 'الحالة', value: (r) => label(AFFILIATE_STATUS, r.status) },
          { header: 'النوع', value: (r) => label(MEMBER_TYPE, r.entityType) },
          { header: 'المدينة', value: (r) => r.city },
          { header: 'العنوان', width: 30, value: (r) => r.address },
          { header: 'عرف عن البرنامج من', value: (r) => [r.heardFrom, r.heardFromNote].filter(Boolean).join(' — ') },
          { header: 'اسم البنك', value: (r) => r.bankName },
          { header: 'اسم صاحب الحساب', value: (r) => r.accountName },
          { header: 'الآيبان', width: 30, value: (r) => r.iban },
          { header: 'تاريخ التقديم', kind: 'datetime', value: (r) => when(r.appliedAt) },
          { header: 'تاريخ القرار', kind: 'datetime', value: (r) => when(r.decidedAt) },
          { header: 'راجعه', value: (r) => r.decidedBy ?? '' },
          { header: 'ملاحظة الإدارة', width: 30, value: (r) => r.adminNote ?? '' },
          { header: 'المسجّلون بكوده', kind: 'number', value: (r) => r.stats?.referrals ?? null },
          { header: 'منهم دفعوا', kind: 'number', value: (r) => r.stats?.paid ?? null },
          { header: 'إجمالي العمولات', kind: 'money', value: (r) => r.stats?.earned ?? null },
          { header: 'المسحوب', kind: 'money', value: (r) => r.stats?.withdrawn ?? null },
          { header: 'المتاح للسحب', kind: 'money', value: (r) => r.stats?.available ?? null },
        ], rows);
      });
    }

    const invites = s.invites;
    if (invites) {
      add('الدعوات', async () => {
        const rows = await invites.list();
        type Row = (typeof rows)[number];
        return table<Row>('الدعوات', [
          { header: 'رقم حساب المدعو', kind: 'number', value: (r) => r.inviteeId },
          { header: 'اسم المدعو', width: 28, value: (r) => r.inviteeName },
          { header: 'جوال المدعو', value: (r) => r.inviteePhone },
          { header: 'بريد المدعو', width: 32, value: (r) => r.inviteeEmail },
          { header: 'رقم حساب الداعي', kind: 'number', value: (r) => r.inviterId },
          { header: 'اسم الداعي', width: 28, value: (r) => r.inviterName },
          { header: 'رقم عضوية الداعي', value: (r) => r.inviterNumber },
          { header: 'الكود المستخدم', value: (r) => r.code },
          { header: 'تاريخ التسجيل', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'تاريخ تأكيد الحساب', kind: 'datetime', value: (r) => when(r.verifiedAt) },
          { header: 'تاريخ تفعيل العضوية', kind: 'datetime', value: (r) => when(r.activatedAt) },
          { header: 'الهدية', width: 30, value: (r) => r.gift?.note ?? '' },
          { header: 'تاريخ تسليم الهدية', kind: 'datetime', value: (r) => when(r.gift?.doneAt) },
        ], rows);
      });
    }

    const agenda = s.agenda;
    if (agenda) {
      add('تسجيلات أجندة النادي', async () => {
        const events = await agenda.adminEvents();
        const rows = (await Promise.all(events.map(async (event) => (await agenda.registrations(event.id)).map((registration) => ({ ...registration, eventTitle: event.title, eventDate: event.date }))))).flat();
        type Row = (typeof rows)[number];
        return table<Row>('تسجيلات أجندة النادي', [
          { header: 'الفعالية', width: 34, value: (r) => r.eventTitle },
          { header: 'تاريخ الفعالية', kind: 'date', value: (r) => when(r.eventDate) },
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          ...person<Row>(),
          { header: 'الفئة', value: (r) => r.personaLabel },
          { header: 'نوع الحضور', value: (r) => label(ATTENDANCE, r.attendance) },
          { header: 'عضو وقت التسجيل', value: (r) => yesNo(r.member) },
          { header: 'مؤكَّد', value: (r) => yesNo(r.paid) },
          { header: 'المبلغ المدفوع', kind: 'money', value: (r) => r.amountSar ?? null },
          { header: 'كود الخصم', value: (r) => r.discountCode ?? '' },
          { header: 'تاريخ التسجيل', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'تاريخ التأكيد', kind: 'datetime', value: (r) => when(r.confirmedAt) },
          { header: 'حضر فعليًا', kind: 'datetime', value: (r) => when(r.attendedAt) },
        ], rows);
      });
    }

    const workshops = s.workshops;
    if (workshops) {
      add('تسجيلات الورش', async () => {
        const rows = await workshops.list();
        type Row = (typeof rows)[number];
        return table<Row>('تسجيلات الورش', [
          { header: 'الورشة', width: 34, value: (r) => r.workshopTitle },
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          ...person<Row>(),
          { header: 'الفئة', value: (r) => r.personaLabel },
          { header: 'ملاحظة العضو', width: 30, value: (r) => r.note },
          { header: 'تاريخ التسجيل', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'الحالة', value: (r) => label(REQUEST_STATUS, r.status ?? 'pending') },
          { header: 'راجعه', value: (r) => r.decidedBy ?? '' },
          { header: 'ملاحظة الإدارة', width: 30, value: (r) => r.adminNote ?? '' },
        ], rows);
      });
    }

    const hq = s.hq;
    if (hq) {
      add('حجوزات المقر', async () => {
        const rows = await hq.adminList(null);
        type Row = (typeof rows)[number];
        return table<Row>('حجوزات المقر', [
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          ...person<Row>(),
          { header: 'اليوم', kind: 'date', value: (r) => when(r.date) },
          { header: 'من', value: (r) => r.time },
          { header: 'إلى', value: (r) => r.endTime },
          { header: 'نوع الحجز', value: (r) => (r.space ? label(SPACE, r.space) : 'زيارة') },
          { header: 'عدد الساعات', kind: 'number', value: (r) => r.hours },
          { header: 'الغرض', width: 30, value: (r) => r.purpose },
          { header: 'ملاحظة العضو', width: 30, value: (r) => r.note },
          { header: 'الحالة', value: (r) => label(REQUEST_STATUS, r.status) },
          { header: 'ملاحظة الإدارة', width: 30, value: (r) => r.adminNote ?? '' },
          { header: 'تاريخ الطلب', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'تاريخ القرار', kind: 'datetime', value: (r) => when(r.decidedAt) },
        ], rows);
      });
    }

    const card = s.card;
    if (card) {
      add('طلبات الكروت', async () => {
        const rows = await card.list();
        type Row = (typeof rows)[number];
        return table<Row>('طلبات الكروت', [
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          { header: 'رقم العضوية', value: (r) => r.cardNumber },
          ...person<Row>(),
          { header: 'الفئة', value: (r) => r.personaLabel },
          { header: 'المسمى الوظيفي', value: (r) => r.jobTitle },
          { header: 'طريقة الاستلام', value: (r) => label(CARD_METHOD, r.method ?? 'delivery') },
          { header: 'المدينة', value: (r) => r.city },
          { header: 'العنوان', width: 34, value: (r) => r.address },
          { header: 'ملاحظة العضو', width: 30, value: (r) => r.note },
          { header: 'الحالة', value: (r) => label(REQUEST_STATUS, r.status) },
          { header: 'بدل فاقد', value: (r) => yesNo(r.replacement) },
          { header: 'تاريخ الطلب', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'تاريخ التنفيذ', kind: 'datetime', value: (r) => when(r.doneAt) },
          { header: 'نفّذه', value: (r) => r.doneBy ?? '' },
          { header: 'ملاحظة الإدارة', width: 30, value: (r) => r.adminNote ?? '' },
        ], rows);
      });
    }

    const personaRequests = s.personaRequests;
    if (personaRequests) {
      add('طلبات تغيير الفئة', async () => {
        const rows = await personaRequests.list(null);
        type Row = (typeof rows)[number];
        return table<Row>('طلبات تغيير الفئة', [
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          { header: 'الاسم', width: 28, value: (r) => r.name },
          { header: 'البريد الإلكتروني', width: 32, value: (r) => r.email },
          { header: 'من فئة', value: (r) => label(PERSONA, r.from) },
          { header: 'إلى فئة', value: (r) => label(PERSONA, r.to) },
          { header: 'سبب الطلب', width: 34, value: (r) => r.note },
          { header: 'الحالة', value: (r) => label(REQUEST_STATUS, r.status) },
          { header: 'تاريخ الطلب', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'تاريخ القرار', kind: 'datetime', value: (r) => when(r.decidedAt) },
          { header: 'راجعه', value: (r) => r.decidedBy ?? '' },
          { header: 'ملاحظة الإدارة', width: 30, value: (r) => r.adminNote ?? '' },
        ], rows);
      });
    }

    const directory = s.directory;
    if (directory) {
      add('طلبات التواصل', async () => {
        const rows = (await directory.adminList()).requests;
        type Row = (typeof rows)[number];
        return table<Row>('طلبات التواصل', [
          { header: 'رقم حساب الطالب', kind: 'number', value: (r) => r.fromId },
          { header: 'اسم الطالب', width: 28, value: (r) => r.fromName },
          { header: 'رقم عضوية الطالب', value: (r) => r.fromCardNumber },
          { header: 'رقم حساب المطلوب', kind: 'number', value: (r) => r.toId },
          { header: 'اسم المطلوب', width: 28, value: (r) => r.toName },
          { header: 'رقم عضوية المطلوب', value: (r) => r.toCardNumber },
          { header: 'رسالة الطلب', width: 40, value: (r) => r.note },
          { header: 'قرار الإدارة', value: (r) => label(INTRO_REVIEW, r.review) },
          { header: 'رد العضو', value: (r) => label(INTRO_STATE, r.state) },
          { header: 'تاريخ الطلب', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'تاريخ الرد', kind: 'datetime', value: (r) => when(r.decidedAt) },
          { header: 'تم التعريف بينهما', kind: 'datetime', value: (r) => when(r.introducedAt) },
        ], rows);
      });
    }

    const contact = s.contact;
    if (contact) {
      add('رسائل الأعضاء', async () => {
        const rows = await contact.adminList();
        type Row = (typeof rows)[number];
        return table<Row>('رسائل الأعضاء', [
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          { header: 'الاسم', width: 28, value: (r) => r.name },
          { header: 'رقم العضوية', value: (r) => r.cardNumber },
          { header: 'الفئة', value: (r) => r.personaLabel },
          { header: 'آخر رسالة', width: 60, value: (r) => r.lastText },
          { header: 'آخر رسالة من', value: (r) => (r.lastFrom === 'admin' ? 'الإدارة' : 'العضو') },
          { header: 'رسائل لم تُقرأ', kind: 'number', value: (r) => r.unread },
          { header: 'آخر تحديث', kind: 'datetime', value: (r) => when(r.updatedAt) },
        ], rows);
      });
    }

    add('التذاكر', async () => {
      const rows = await s.dashboard.exportHubTickets(admin);
      type Row = (typeof rows)[number];
      return table<Row>('التذاكر', [
        { header: 'رقم التذكرة', value: (r) => r.ref },
        { header: 'رقم الحساب', kind: 'number', value: (r) => r.contact_id || null },
        ...person<Row>(),
        { header: 'الفعالية', width: 34, value: (r) => r.event_title },
        { header: 'موعد الفعالية', value: (r) => r.event_date },
        { header: 'المكان', value: (r) => r.event_place },
        { header: 'المصدر', value: (r) => r.source },
        { header: 'حضر', value: (r) => yesNo(r.checked_in) },
        { header: 'تاريخ الحجز', kind: 'datetime', value: (r) => when(r.created_at) },
      ], rows);
    });

    add('العملاء المحتملون', async () => {
      const rows = await s.dashboard.exportHubLeads(admin);
      type Row = (typeof rows)[number];
      return table<Row>('العملاء المحتملون', [
        { header: 'الرقم', kind: 'number', value: (r) => r.id },
        { header: 'رقم الحساب', kind: 'number', value: (r) => r.contact_id || null },
        { header: 'الاسم', width: 28, value: (r) => r.name },
        { header: 'الجوال', value: (r) => r.phone },
        { header: 'الشركة', value: (r) => r.company },
        { header: 'النوع', value: (r) => r.ltype },
        { header: 'السبب', width: 34, value: (r) => r.reason },
        { header: 'ملاحظات', width: 40, value: (r) => r.notes },
        { header: 'الحالة', value: (r) => r.status },
        { header: 'درجة الاهتمام', value: (r) => r.intent_label },
        { header: 'الموقع المصدر', value: (r) => r.site },
        { header: 'التاريخ', kind: 'datetime', value: (r) => when(r.created_at) },
      ], rows);
    });

    const discounts = s.discounts;
    if (discounts) {
      add('استخدام أكواد الخصم', async () => {
        const codes = await discounts.adminList();
        const rows = (await Promise.all(codes.map((code) => discounts.usesOf(code.code)))).flat();
        type Row = (typeof rows)[number];
        return table<Row>('استخدام أكواد الخصم', [
          { header: 'الكود', value: (r) => r.code },
          { header: 'رقم الحساب', kind: 'number', value: (r) => r.contactId },
          { header: 'الاسم', width: 28, value: (r) => r.name },
          { header: 'استُخدم في', width: 34, value: (r) => r.label },
          { header: 'المبلغ قبل الخصم', kind: 'money', value: (r) => r.amountBefore },
          { header: 'المبلغ بعد الخصم', kind: 'money', value: (r) => r.amountAfter },
          { header: 'رقم عملية الدفع', value: (r) => r.paymentId ?? '' },
          { header: 'التاريخ', kind: 'datetime', value: (r) => when(r.at) },
        ], rows);
      });
    }

    const paylinks = s.paylinks;
    if (paylinks) {
      add('روابط الدفع', async () => {
        const rows = await paylinks.list();
        type Row = (typeof rows)[number];
        return table<Row>('روابط الدفع', [
          { header: 'النوع', value: (r) => label(PAYLINK_KIND, r.kind) },
          { header: 'الوصف', width: 34, value: (r) => r.label },
          { header: 'المبلغ', kind: 'money', value: (r) => r.amountSar },
          { header: 'اسم العميل', width: 28, value: (r) => r.customer.name },
          { header: 'جوال العميل', value: (r) => r.customer.phone },
          { header: 'بريد العميل', width: 32, value: (r) => r.customer.email },
          { header: 'رقم الحساب المطابق', kind: 'number', value: (r) => r.contactId },
          { header: 'اسم الحساب المطابق', width: 28, value: (r) => r.contactName },
          { header: 'أيام العضوية', kind: 'number', value: (r) => r.days },
          { header: 'رابط دائم', value: (r) => yesNo(r.permanent) },
          { header: 'أنشأه', value: (r) => r.createdBy },
          { header: 'تاريخ الإنشاء', kind: 'datetime', value: (r) => when(r.createdAt) },
          { header: 'تاريخ الدفع', kind: 'datetime', value: (r) => when(r.paidAt) },
          { header: 'التفعيل', value: (r) => label(ACTIVATION, r.activation) },
          { header: 'ملاحظة التفعيل', width: 30, value: (r) => r.activationNote ?? '' },
        ], rows);
      });
    }

    return list;
  }
}
