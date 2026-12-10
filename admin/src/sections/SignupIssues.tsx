import { useState } from 'react';

import { api, type CodeReport, type RefusalReport } from '../api';
import { formatNumber } from '../format';
import { isEn } from '../i18n';
import { Async, Chips, DataTable, SectionHead, useLoad } from '../ui';
import { refusalText } from './Reach';

type Period = '7' | '30' | '90';
type Reason = RefusalReport['steps'][number]['reasons'][number];

const share = (part: number, whole: number): string => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');

type CountryRow = CodeReport['countries'][number];
type ReasonRow = CodeReport['reasons'][number];

/**
 * M343 «أكواد واتساب» (owner, 2026-12-10: «عايز ضروري جدا نشوف ليه في ناس كتير تشتكي ان الرقم مش بيوصل واتس اب الكود»):
 * what happened to the WhatsApp codes of the period — how many steps started and finished, how many were finished by
 * the member's own message, what Meta delivered and why it refused the rest, by country. Counts only.
 */
function WhatsappCodes({ days }: { days: number }) {
  const state = useLoad(() => api.authCodes(days), [days]);
  return (
    <section style={{ marginBottom: 32 }}>
      <h3>أكواد واتساب</h3>
      <p className="muted">ماذا حدث لرموز التأكيد المرسلة على واتساب في هذه الفترة: كم وصل، كم لم يصل ولماذا، وكم عضوًا أكّد رقمه برسالة منه. أعداد فقط.</p>
      <Async state={state} rows={3} empty={(data) => !data.codes || (data.codes.sent === 0 && (data.steps?.started ?? 0) === 0)} emptyText="لا توجد رموز مرسلة في هذه الفترة بعد.">
        {(data: CodeReport) => {
          const codes = data.codes ?? { sent: 0, delivered: 0, read: 0, failed: 0, waiting: 0 };
          const steps = data.steps;
          return (
            <>
              <div className="tiles">
                <div className="tile gold">
                  <span className="tile-label">رموز أُرسلت</span>
                  <strong className="tile-value num">{formatNumber(codes.sent)}</strong>
                </div>
                <div className="tile">
                  <span className="tile-label">وصلت إلى العضو</span>
                  <strong className="tile-value num">{formatNumber(codes.delivered)}</strong>
                  <span className="tile-note num">{share(codes.delivered, codes.sent)}</span>
                </div>
                <div className="tile">
                  <span className="tile-label">لم تصل</span>
                  <strong className="tile-value num">{formatNumber(codes.failed)}</strong>
                  <span className="tile-note num">{share(codes.failed, codes.sent)}</span>
                </div>
                <div className="tile">
                  <span className="tile-label">بلا تقرير وصول من Meta</span>
                  <strong className="tile-value num">{formatNumber(codes.waiting)}</strong>
                </div>
              </div>
              {steps?.since ? (
                <div className="tiles" style={{ marginTop: 12 }}>
                  <div className="tile">
                    <span className="tile-label">خطوات تأكيد بدأت</span>
                    <strong className="tile-value num">{formatNumber(steps.started)}</strong>
                  </div>
                  <div className="tile">
                    <span className="tile-label">اكتملت</span>
                    <strong className="tile-value num">{formatNumber(steps.finished)}</strong>
                    <span className="tile-note num">{share(steps.finished, steps.started)}</span>
                  </div>
                  <div className="tile">
                    <span className="tile-label">اكتملت برسالة من العضو</span>
                    <strong className="tile-value num">{formatNumber(steps.byMessage)}</strong>
                  </div>
                  <div className="tile">
                    <span className="tile-label">لم تكتمل</span>
                    <strong className="tile-value num">{formatNumber(Math.max(0, steps.started - steps.finished))}</strong>
                    <span className="tile-note num">{share(Math.max(0, steps.started - steps.finished), steps.started)}</span>
                  </div>
                </div>
              ) : null}
              <p className="muted">
                {steps?.since ? `خطوات التأكيد محسوبة منذ ${steps.since}.` : 'خطوات التأكيد تُحسب من أول رمز بعد هذا التحديث.'}
                {data.logFrom ? ` سجل الرسائل يبدأ من ${data.logFrom}.` : ''}
                {data.readyMessage ? '' : ' زر «أرسل لنا رسالة واتساب» غير متاح للأعضاء الآن: تعذّرت قراءة رقم النادي من Meta.'}
              </p>
              {data.reasons.length ? (
                <DataTable<ReasonRow>
                  caption="أسباب عدم وصول الرموز"
                  rows={data.reasons}
                  rowKey={(row) => row.reason}
                  columns={[
                    { key: 'reason', label: 'السبب كما أبلغت Meta', cell: (row) => refusalText(row.reason) },
                    { key: 'count', label: 'العدد', num: true, cell: (row) => formatNumber(row.count) },
                    { key: 'share', label: 'من غير الواصلة', num: true, cell: (row) => share(row.count, codes.failed) },
                  ]}
                />
              ) : null}
              {data.countries.length ? (
                <DataTable<CountryRow>
                  caption="الرموز حسب الدولة"
                  rows={data.countries}
                  rowKey={(row) => row.dial || 'other'}
                  columns={[
                    { key: 'name', label: 'الدولة', cell: (row) => (isEn ? row.nameEn : row.name) },
                    { key: 'sent', label: 'أُرسلت', num: true, cell: (row) => formatNumber(row.sent) },
                    { key: 'delivered', label: 'وصلت', num: true, cell: (row) => formatNumber(row.delivered) },
                    { key: 'failed', label: 'لم تصل', num: true, cell: (row) => formatNumber(row.failed) },
                    { key: 'rate', label: 'نسبة الوصول', num: true, cell: (row) => share(row.delivered, row.sent) },
                  ]}
                />
              ) : null}
            </>
          );
        }}
      </Async>
    </section>
  );
}

/**
 * M255 «أسباب تعثّر التسجيل» (owner, 2026-11-19: many people stop while signing up and nobody knows why): where
 * sign-ups, sign-ins and password resets stopped, the commonest cause first. Counts only — no member is named.
 */
export function SignupIssues() {
  const [period, setPeriod] = useState<Period>('7');
  const state = useLoad(() => api.authRefusals(Number(period)), [period]);

  return (
    <>
      <SectionHead title="أسباب تعثّر التسجيل" hint={state.data ? `من ${state.data.from} إلى ${state.data.to}` : undefined} onReload={state.reload} busy={state.loading} />
      <p className="muted">
        كل محاولة توقفت عند إنشاء الحساب أو تسجيل الدخول أو استعادة كلمة المرور، مرتبة من السبب الأكثر تكرارًا. الأرقام أعداد فقط: لا يُحفظ اسم
        ولا بريد ولا رقم جوال.
      </p>
      <Chips<Period>
        label="الفترة"
        value={period}
        onChange={setPeriod}
        options={[
          { value: '7', label: 'آخر 7 أيام' },
          { value: '30', label: 'آخر 30 يومًا' },
          { value: '90', label: 'آخر 90 يومًا' },
        ]}
      />
      <WhatsappCodes days={Number(period)} />
      <Async state={state} rows={6} empty={(data) => data.steps.every((step) => step.passed + step.refused === 0)} emptyText="لا توجد محاولات مسجّلة في هذه الفترة بعد. العدّ يبدأ من تاريخ تفعيل هذه الصفحة.">
        {(data: RefusalReport) => (
          <>
            {data.steps.map((step) => {
              const attempts = step.passed + step.refused;
              return (
                <section key={step.step} style={{ marginTop: 24 }}>
                  <h3>{step.label}</h3>
                  <p className="muted">
                    {`المحاولات: ${formatNumber(attempts)} · نجحت: ${formatNumber(step.passed)} · توقفت: ${formatNumber(step.refused)} · نسبة التوقف: ${share(step.refused, attempts)}`}
                  </p>
                  {/* M257: how many opened the form against how many sent it — the ones who leave without pressing the button. */}
                  {step.opened > 0 ? (
                    <p className="muted">{`فتحوا الصفحة: ${formatNumber(step.opened)} · أرسلوا النموذج: ${formatNumber(attempts)} · غادروا دون إرسال: ${share(Math.max(step.opened - attempts, 0), step.opened)}`}</p>
                  ) : null}
                  {step.reasons.length === 0 ? (
                    <p className="state-card empty">لا توجد محاولات متوقفة في هذه الخطوة.</p>
                  ) : (
                    <DataTable<Reason>
                      caption={`أسباب التوقف في ${step.label}`}
                      rows={step.reasons}
                      rowKey={(row) => `${row.code}-${row.field}`}
                      columns={[
                        { key: 'label', label: 'السبب', cell: (row) => row.label },
                        { key: 'count', label: 'العدد', num: true, cell: (row) => formatNumber(row.count) },
                        { key: 'share', label: 'من المتوقفين', num: true, cell: (row) => share(row.count, step.refused) },
                        { key: 'ios', label: 'آيفون', num: true, cell: (row) => formatNumber(row.ios) },
                        { key: 'android', label: 'أندرويد', num: true, cell: (row) => formatNumber(row.android) },
                      ]}
                    />
                  )}
                </section>
              );
            })}
          </>
        )}
      </Async>
    </>
  );
}
