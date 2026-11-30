import { api, type FunnelReport, type FunnelStepKey } from '../api';
import { formatDay, formatNumber } from '../format';
import { Async, useLoad } from '../ui';

/** Each step in the owner's words, and how its number is counted (so a small number is never read as a fault). */
const STEPS: Record<FunnelStepKey, { label: string; note: string }> = {
  opened: { label: 'فتحوا التطبيق دون حساب', note: 'أشخاص، يُحسب كل زائر مرة واحدة في الفترة. من كل نسخ التطبيق.' },
  number: { label: 'أدخلوا رقم جوال جديدًا', note: 'أرقام جديدة أُرسل إليها رمز واتساب. يُحسب على الخادم، والرقم الواحد مرة في اليوم.' },
  proved: { label: 'أكّدوا رمز واتساب', note: 'أرقام أُثبتت بالرمز. يُحسب على الخادم.' },
  form: { label: 'أكملوا نموذج التسجيل', note: 'نماذج تسجيل قبلها الخادم، من أي طريق تسجيل (الرقم السريع أو Apple أو Google أو البريد). يُحسب على الخادم.' },
  membership: { label: 'فتحوا صفحة العضوية', note: 'أشخاص بلا عضوية فعّالة، يُحسب كلٌّ مرة واحدة في الفترة. من كل نسخ التطبيق.' },
  bought: { label: 'شراء جديد (عضويات المتجر)', note: 'من إشعارات المتجر نفسه، لا من التطبيق. التجديد لا يُحسب هنا.' },
};

const percent = (value: number): string => `${formatNumber(value)}%`;

/**
 * M304 «مسار الاشتراك»: from opening the app without an account to buying the membership, step by step — the count
 * of each step and the share that went on to the next. Read-only figures; the period is the page's own picker.
 */
export function FunnelCard({ days }: { days: number }) {
  const state = useLoad(() => api.funnel(days), [days]);
  return (
    <section className="card" aria-labelledby="funnel-title">
      <div className="row">
        <h2 id="funnel-title">مسار الاشتراك</h2>
        {state.data?.from ? <span className="muted num">{`من ${formatDay(state.data.from)} إلى ${formatDay(state.data.to)}`}</span> : null}
      </div>
      <p className="muted hint">من فتح التطبيق دون حساب إلى شراء العضوية: عدد كل خطوة، ونسبة من أكملوا إلى الخطوة التي بعدها. أعداد فقط، بلا أسماء ولا أرقام جوال.</p>
      <Async state={state} rows={6} empty={(data) => data.since === null} emptyText="لم تُسجَّل خطوات تسجيل بعد. يبدأ العدّ من أول تسجيل بعد تفعيل هذه البطاقة.">
        {(data: FunnelReport) => {
          const most = Math.max(1, ...data.steps.map((step) => step.count));
          const gap = data.steps.some((step, index) => index < data.steps.length - 1 && step.onward === null && step.count > 0);
          return (
            <>
              {data.clipped && data.since ? (
                <p className="warn">{`بدأ عدّ خطوات التسجيل يوم ${formatDay(data.since)}، فالبطاقة تعرض الأرقام من ذلك اليوم لا من أول الفترة.`}</p>
              ) : null}
              <ol className="rank-list">
                {data.steps.map((step, index) => (
                  <li key={step.key} className="rank-row">
                    <span className={`rank${index === data.steps.length - 1 ? ' top' : ''}`}>{formatNumber(index + 1)}</span>
                    <div className="rank-body">
                      <div className="row">
                        <span>{STEPS[step.key].label}</span>
                        <span className="num">
                          {formatNumber(step.count)}
                          {index < data.steps.length - 1 ? <span className="muted">{` · أكملوا: ${step.onward === null ? '—' : percent(step.onward)}`}</span> : null}
                        </span>
                      </div>
                      <span className="meter" aria-hidden="true"><i style={{ inlineSize: `${(step.count / most) * 100}%` }} /></span>
                      <span className="muted hint">{STEPS[step.key].note}</span>
                    </div>
                  </li>
                ))}
              </ol>
              {data.overall !== null ? <p className="muted num">{`من كل من فتحوا التطبيق دون حساب، اشترى العضوية: ${percent(data.overall)}`}</p> : null}
              {gap ? <p className="muted hint">تظهر «—» حين يزيد عدد الخطوة التالية على التي قبلها: عضو سابق عاد إلى صفحة العضوية، أو حساب أُنشئ دون المرور بالخطوة السابقة.</p> : null}
            </>
          );
        }}
      </Async>
    </section>
  );
}
