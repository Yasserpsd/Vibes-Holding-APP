import { useEffect, useState, type ReactNode } from 'react';

import { api } from '../api';
import { formatCents, formatDateTime, formatMoney, formatNumber } from '../format';
import type { AppPayment, HubPayment, StorePurchase } from '../types';
import { Async, AsyncPage, Chips, DataTable, MemberLink, Pager, Pill, SearchBox, SectionHead, useDebounced, useLoad, type Tone } from '../ui';

const PER_PAGE = 25;
type Source = 'hub' | 'app' | 'store';
const SOURCES: { value: Source; label: string }[] = [
  { value: 'hub', label: 'مدفوعات المواقع (بيموب)' },
  { value: 'app', label: 'خدمات التطبيق' },
  { value: 'store', label: 'عضويات المتجر' },
];

/** M286: the summary row on top of every tab — a few numbers, each with one name. */
function PayTile({ label, value, note, tone }: { label: string; value: ReactNode; note?: string; tone?: 'gold' | 'alert' }) {
  return (
    <div className={`tile${tone ? ` ${tone}` : ''}`}>
      <span className="tile-label">{label}</span>
      <strong className="tile-value num">{value}</strong>
      {note ? <span className="tile-note">{note}</span> : null}
    </div>
  );
}

/** A result pill with its explanation as a short line under it. */
function Outcome({ tone, label, note }: { tone: Tone; label: string; note?: string | null }) {
  return (
    <div className="pay-outcome">
      <Pill tone={tone}>{label}</Pill>
      {note ? <span className="pay-note">{note}</span> : null}
    </div>
  );
}

/** The member's name, opening the member's sheet; the account number only when the hub gave no name. */
function Who({ id, name }: { id: number | null; name: string }) {
  if (!id) return <span className="muted">{name || 'حساب غير معروف'}</span>;
  return <MemberLink id={id} name={name || `حساب رقم ${id}`} />;
}

const HUB_ACTIONS: Record<string, string> = { membership: 'عضوية سنوية', workshop: 'ورشة', ticket: 'تذكرة', service: 'خدمة' };
const hubAction = (action: string) => HUB_ACTIONS[action] ?? 'دفعة';

type HubStatus = 'all' | 'ok' | 'failed';
const HUB_STATUSES: { value: HubStatus; label: string }[] = [
  { value: 'all', label: 'الكل' },
  { value: 'ok', label: 'ناجحة' },
  { value: 'failed', label: 'فاشلة' },
];

/** The hub's Paymob log: what the websites collected, membership payments included. */
function HubPayments() {
  const [text, setText] = useState('');
  const [status, setStatus] = useState<HubStatus>('all');
  const [page, setPage] = useState(1);
  const q = useDebounced(text.trim());
  const state = useLoad(() => api.hubPayments({ q, status, page, perPage: PER_PAGE }), [q, status, page]);
  useEffect(() => setPage(1), [q, status]);
  return (
    <>
      <div className="filters">
        <SearchBox value={text} onChange={setText} placeholder="ابحث بالاسم أو الجوال أو رقم العملية" />
        <Chips label="حالة الدفع" options={HUB_STATUSES} value={status} onChange={setStatus} />
      </div>
      <AsyncPage state={state} onPage={setPage} rows={8} emptyText="لا توجد مدفوعات تطابق هذا العرض.">
        {(data) => (
          <>
            <div className="tiles pay-tiles">
              <PayTile label="المبالغ المحصّلة" value={formatCents(data.sum_cents_ok)} tone="gold" note="العمليات الناجحة في هذا العرض" />
              <PayTile label="عدد العمليات" value={formatNumber(data.total)} note={status === 'all' ? 'الناجحة والفاشلة' : status === 'ok' ? 'الناجحة فقط' : 'الفاشلة فقط'} />
            </div>
            <DataTable<HubPayment>
              caption="مدفوعات المواقع"
              rows={data.items}
              rowKey={(row) => row.id}
              columns={[
                { key: 'who', label: 'الدافع', cell: (row) => <MemberLink id={row.contact_id} name={row.name || row.email || row.phone} /> },
                { key: 'action', label: 'الغرض', cell: (row) => hubAction(row.action) },
                { key: 'amount', label: 'المبلغ', num: true, cell: (row) => <strong>{formatCents(row.amount_cents, row.currency)}</strong> },
                { key: 'status', label: 'الحالة', cell: (row) => <Pill tone={row.success ? 'ok' : 'danger'}>{row.success ? 'ناجحة' : 'فاشلة'}</Pill> },
                { key: 'at', label: 'الوقت', cell: (row) => <span className="pay-time pay-nowrap">{formatDateTime(row.created_at)}{row.txn_id ? <bdi dir="ltr" className="num pay-ref">{row.txn_id}</bdi> : null}</span> },
              ]}
            />
          </>
        )}
      </AsyncPage>
    </>
  );
}

type AppStatus = 'all' | AppPayment['status'];
const APP_STATUSES: Record<AppPayment['status'], { label: string; tone: Tone }> = {
  paid: { label: 'مدفوعة', tone: 'ok' },
  created: { label: 'لم تكتمل', tone: 'muted' },
  failed: { label: 'فاشلة', tone: 'danger' },
};

/** The gateway's own reason is English and free-form: the page says what it means in Arabic, never the raw text. */
function appFailure(reason: string | null): string | null {
  if (!reason) return null;
  if (reason.startsWith('amount mismatch')) return 'المبلغ المدفوع لا يطابق المطلوب';
  if (/expired/i.test(reason)) return 'انتهت مهلة الدفع قبل إتمامه';
  if (/insufficient/i.test(reason)) return 'الرصيد غير كافٍ لدى البطاقة';
  return 'لم تقبل بوابة الدفع العملية';
}

const appSource = (row: AppPayment) => (row.provider === 'mock' ? 'تجريبي' : row.provider === 'hub' ? 'من الموقع' : null);

/** Services paid inside the app. The status comes only from the server's verified gateway callback. */
/** M359: the priced choice the member picked on the service page (Pitch Deck: one language, or Arabic + English). */
const optionOf = (row: AppPayment): string | null => row.answers?.find((answer) => answer.key === 'option')?.value.trim() || null;

function AppPayments() {
  const [status, setStatus] = useState<AppStatus>('all');
  const [page, setPage] = useState(1);
  const state = useLoad(() => api.appPayments(), []);
  useEffect(() => setPage(1), [status]);
  const all = state.data?.payments ?? [];
  const count = (key: AppPayment['status']) => all.filter((row) => row.status === key).length;
  return (
    <>
      <div className="filters">
        <Chips
          label="حالة الدفع"
          options={[{ value: 'all' as AppStatus, label: 'الكل', count: all.length }, ...(['paid', 'created', 'failed'] as const).map((key) => ({ value: key as AppStatus, label: APP_STATUSES[key].label, count: count(key) }))]}
          value={status}
          onChange={setStatus}
        />
      </div>
      <Async state={state} rows={6} empty={(data) => data.payments.length === 0} emptyText="لم يدفع أحد خدمة من داخل التطبيق بعد.">
        {(data) => {
          const rows = data.payments.filter((row) => status === 'all' || row.status === status);
          const paid = data.payments.filter((row) => row.status === 'paid' && row.provider !== 'mock');
          return (
            <>
              <div className="tiles pay-tiles">
                <PayTile label="المبالغ المحصّلة" value={formatMoney(paid.reduce((sum, row) => sum + row.amount, 0))} tone="gold" note="دون عمليات الاختبار" />
                <PayTile label="مدفوعة" value={formatNumber(count('paid'))} />
                <PayTile label="لم تكتمل" value={formatNumber(count('created'))} note="بدأ العضو الدفع ولم يُتمّه" />
                <PayTile label="فاشلة" value={formatNumber(count('failed'))} tone={count('failed') > 0 ? 'alert' : undefined} />
              </div>
              {rows.length === 0 ? <p className="state-card empty">لا توجد عمليات بهذه الحالة.</p> : null}
              <DataTable<AppPayment>
                caption="مدفوعات خدمات التطبيق"
                rows={rows.slice((page - 1) * PER_PAGE, page * PER_PAGE)}
                rowKey={(row) => row.id}
                columns={[
                  { key: 'who', label: 'العضو', cell: (row) => <Who id={row.contactId} name={row.name || row.email} /> },
                  { key: 'service', label: 'الخدمة', cell: (row) => <span className="pay-time">{row.serviceTitle}{optionOf(row) ? <span className="pay-note">{optionOf(row)}</span> : null}{row.memberPrice ? <span className="pay-note">بسعر الأعضاء</span> : null}</span> },
                  { key: 'amount', label: 'المبلغ', num: true, cell: (row) => <strong>{formatMoney(row.amount, row.currency)}</strong> },
                  {
                    key: 'status',
                    label: 'الحالة',
                    cell: (row) => <Outcome tone={APP_STATUSES[row.status].tone} label={`${APP_STATUSES[row.status].label}${appSource(row) ? ` · ${appSource(row)}` : ''}`} note={row.status === 'failed' ? appFailure(row.failureReason) : null} />,
                  },
                  { key: 'at', label: 'الوقت', cell: (row) => <span className="pay-nowrap">{formatDateTime(row.paidAt ?? row.failedAt ?? row.createdAt)}</span> },
                ]}
              />
              <Pager page={page} perPage={PER_PAGE} total={rows.length} onPage={setPage} />
            </>
          );
        }}
      </Async>
    </>
  );
}

/** Every store event in Arabic: the ones the stores send today, and a neutral name for any new kind. */
const STORE_TYPES: Record<string, string> = {
  INITIAL_PURCHASE: 'اشتراك جديد',
  RENEWAL: 'تجديد',
  NON_RENEWING_PURCHASE: 'شراء لمرة واحدة',
  UNCANCELLATION: 'إعادة تفعيل التجديد',
  PRODUCT_CHANGE: 'تغيير الباقة',
  CANCELLATION: 'إيقاف التجديد',
  EXPIRATION: 'انتهاء الاشتراك',
  BILLING_ISSUE: 'تعذّر التحصيل',
  SUBSCRIPTION_PAUSED: 'إيقاف مؤقت',
  SUBSCRIPTION_EXTENDED: 'تمديد',
  TRANSFER: 'نقل الاشتراك',
  SYNC: 'تحقّق من التطبيق',
  TEST: 'إشعار اختبار',
};
const storeType = (type: string) => STORE_TYPES[type] ?? 'حدث من المتجر';
const STORES: Record<string, string> = { APP_STORE: 'آب ستور', PLAY_STORE: 'جوجل بلاي' };
const ACTIVATIONS: Record<StorePurchase['activation'], { label: string; tone: Tone }> = {
  activated: { label: 'فُعّلت العضوية', tone: 'ok' },
  pending: { label: 'تحتاج تفعيلًا يدويًا', tone: 'danger' },
  ignored: { label: 'للعلم فقط', tone: 'muted' },
  skipped: { label: 'لم تُحتسب', tone: 'muted' },
  duplicate: { label: 'مكررة', tone: 'muted' },
};

type StoreView = 'real' | 'test';

/** Annual memberships bought through Apple and Google, as the store reported them. They carry no amount. */
function StorePurchases() {
  const [view, setView] = useState<StoreView>('real');
  const [page, setPage] = useState(1);
  const state = useLoad(() => api.storePurchases(), []);
  useEffect(() => setPage(1), [view]);
  const all = state.data?.events ?? [];
  const real = all.filter((row) => !row.test);
  const tests = all.length - real.length;
  return (
    <Async state={state} rows={6} empty={(data) => data.events.length === 0} emptyText="لم تصل أي عملية من المتجر بعد.">
      {() => {
        const counted = real.filter((row) => row.activation === 'activated' || row.activation === 'pending');
        const fresh = counted.filter((row) => row.type !== 'RENEWAL').length;
        const renewals = counted.filter((row) => row.type === 'RENEWAL').length;
        const stopped = real.filter((row) => row.type === 'CANCELLATION').length;
        const pending = real.filter((row) => row.activation === 'pending').length;
        const rows = view === 'real' ? real : all.filter((row) => row.test);
        return (
          <>
            <div className="tiles pay-tiles">
              <PayTile label="اشتراكات جديدة" value={formatNumber(fresh)} tone="gold" note="شراء فعلي من المتجر" />
              <PayTile label="تجديدات" value={formatNumber(renewals)} note="تجديد تلقائي من المتجر" />
              <PayTile label="إيقاف التجديد" value={formatNumber(stopped)} note="تبقى العضوية سارية حتى نهايتها" />
              <PayTile label="تحتاج تفعيلًا يدويًا" value={formatNumber(pending)} tone={pending > 0 ? 'alert' : undefined} note={pending > 0 ? 'افتح العضو وفعّل عضويته' : 'لا شيء معلّق'} />
            </div>
            <div className="filters">
              <Chips
                label="نوع العمليات"
                options={[
                  { value: 'real' as StoreView, label: 'العمليات الفعلية', count: real.length },
                  { value: 'test' as StoreView, label: 'العمليات التجريبية', count: tests },
                ]}
                value={view}
                onChange={setView}
              />
            </div>
            {view === 'test' ? <p className="muted">عمليات اختبار من بيئة المتجر التجريبية، لا تُحتسب في الأرقام أعلاه ولا تفعّل عضوية حقيقية.</p> : null}
            {rows.length === 0 ? <p className="state-card empty">{view === 'real' ? 'لم تصل عملية فعلية من المتجر بعد.' : 'لا توجد عمليات تجريبية.'}</p> : null}
            <DataTable<StorePurchase>
              caption="عضويات المتجر"
              rows={rows.slice((page - 1) * PER_PAGE, page * PER_PAGE)}
              rowKey={(row) => row.id}
              columns={[
                { key: 'who', label: 'العضو', cell: (row) => <Who id={row.contactId} name={row.name} /> },
                { key: 'type', label: 'الحدث', cell: (row) => <span className="pay-nowrap">{storeType(row.type)}</span> },
                { key: 'store', label: 'المتجر', cell: (row) => <span className="pay-nowrap">{STORES[row.store] ?? 'المتجر'}</span> },
                { key: 'result', label: 'النتيجة', cell: (row) => <Outcome tone={ACTIVATIONS[row.activation]?.tone ?? 'muted'} label={ACTIVATIONS[row.activation]?.label ?? 'للعلم فقط'} note={row.note} /> },
                { key: 'at', label: 'الوقت', cell: (row) => <span className="pay-nowrap">{formatDateTime(row.receivedAt)}</span> },
              ]}
            />
            <Pager page={page} perPage={PER_PAGE} total={rows.length} onPage={setPage} />
          </>
        );
      }}
    </Async>
  );
}

/** Money from the three doors: the websites' Paymob, services paid inside the app, and the stores' memberships. */
export function Payments() {
  const [source, setSource] = useState<Source>('hub');
  return (
    <>
      <SectionHead title="المدفوعات" />
      <Chips label="مصدر المدفوعات" options={SOURCES} value={source} onChange={setSource} />
      {source === 'hub' ? <HubPayments /> : source === 'app' ? <AppPayments /> : <StorePurchases />}
    </>
  );
}
