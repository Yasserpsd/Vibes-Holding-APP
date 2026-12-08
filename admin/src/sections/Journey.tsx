import { useState } from 'react';

import { api } from '../api';
import { formatDateTime, formatNumber, LOCALE } from '../format';
import type { JourneyBi, JourneyConfig, JourneyReport, JourneyStep, JourneyStepKey, JourneySubjectKind } from '../journeyTypes';
import { Async, Chips, DataTable, MemberLink, messageOf, Pill, SectionHead, sessionOver, useLoad, useShell } from '../ui';

/**
 * M341 «تجربة العضو» (owner, 2026-12-08): two things the app draws exactly as this page saves them.
 * «خطوات العضو» — the short steps card on a PAID member's home: its words in both languages, the order, each step's
 * switch and how long it stays. The server ticks every step from a real fact; nothing here can tick one.
 * «رضا الأعضاء» — the answers to «كيف كانت تجربتك؟» after a meetup or a finished request: the average and the count
 * per meetup / per service, and the low answers with the member's name so the management can call him.
 */
type Tab = 'steps' | 'satisfaction';

/** What the server checks for each step — said in plain words so the owner knows why a step is ticked. */
const STEP_FACT: Record<JourneyStepKey, string> = {
  profile: 'تُعلَّم تلقائيًا عند اكتمال بيانات الملف الشخصي (الوظيفة، الشركة، المدينة، النبذة، الموقع، حسابات التواصل).',
  interests: 'تُعلَّم تلقائيًا عند حفظ العضو لاهتماماته.',
  booking: 'تُعلَّم تلقائيًا عند وجود حجز مؤكد للعضو في فعالية أو ورشة.',
  advisor: 'تُعلَّم تلقائيًا عند إرسال العضو أول رسالة إلى المستشار.',
};
const STEP_NAME: Record<JourneyStepKey, string> = { profile: 'الملف الشخصي', interests: 'الاهتمامات', booking: 'حجز لقاء', advisor: 'المستشار' };
const KIND_NAME: Record<JourneySubjectKind, string> = { meetup: 'لقاء', service: 'خدمة' };

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <button type="button" className="stat-tile" disabled>
      <span className="tile-label">{label}</span>
      <b>{value}</b>
    </button>
  );
}

/** A score or an average out of 5: one decimal when it has one (3.6 is never shown as 4). */
const scoreText = (value: number): string => value.toLocaleString(LOCALE, { maximumFractionDigits: 1 });

function Score({ value }: { value: number }) {
  return <span style={{ color: '#b8860b', fontWeight: 600 }}>★ {scoreText(value)}</span>;
}

/** One wording in both languages: the Arabic the Arabic app shows, the English the English app shows. */
function BiField({ label, value, max, onChange, area }: { label: string; value: JourneyBi; max: number; onChange: (next: JourneyBi) => void; area?: boolean }) {
  return (
    <div className="row" style={{ alignItems: 'flex-start', gap: 12 }}>
      <label style={{ flex: '1 1 260px' }}>
        {label}
        {area ? (
          <textarea rows={2} lang="ar" dir="rtl" maxLength={max} value={value.ar} onChange={(event) => onChange({ ...value, ar: event.target.value })} />
        ) : (
          <input lang="ar" dir="rtl" maxLength={max} value={value.ar} onChange={(event) => onChange({ ...value, ar: event.target.value })} />
        )}
      </label>
      <label style={{ flex: '1 1 260px' }}>
        <span>بالإنجليزية</span>
        {area ? (
          <textarea rows={2} lang="en" dir="ltr" maxLength={max} value={value.en} onChange={(event) => onChange({ ...value, en: event.target.value })} />
        ) : (
          <input lang="en" dir="ltr" maxLength={max} value={value.en} onChange={(event) => onChange({ ...value, en: event.target.value })} />
        )}
      </label>
    </div>
  );
}

const filled = (text: JourneyBi): boolean => Boolean(text.ar.trim() && text.en.trim());
const complete = (config: JourneyConfig): boolean =>
  filled(config.checklist.title) &&
  filled(config.checklist.subtitle) &&
  config.checklist.steps.every((step) => filled(step.title) && filled(step.hint)) &&
  filled(config.satisfaction.question) &&
  filled(config.satisfaction.noteHint) &&
  filled(config.satisfaction.thanks);

export function Journey() {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.journey(), []);
  const [tab, setTab] = useState<Tab>('steps');
  const [draft, setDraft] = useState<JourneyConfig | null>(null);
  const [busy, setBusy] = useState(false);

  const config = draft ?? state.data?.config ?? null;

  const editChecklist = (patch: Partial<JourneyConfig['checklist']>) => config && setDraft({ ...config, checklist: { ...config.checklist, ...patch } });
  const editSatisfaction = (patch: Partial<JourneyConfig['satisfaction']>) => config && setDraft({ ...config, satisfaction: { ...config.satisfaction, ...patch } });
  const editStep = (key: JourneyStepKey, patch: Partial<JourneyStep>) => config && editChecklist({ steps: config.checklist.steps.map((step) => (step.key === key ? { ...step, ...patch } : step)) });
  const moveStep = (index: number, by: -1 | 1) => {
    if (!config) return;
    const steps = [...config.checklist.steps];
    const [step] = steps.splice(index, 1);
    if (!step) return;
    steps.splice(index + by, 0, step);
    editChecklist({ steps });
  };

  async function save() {
    if (!draft || busy) return;
    if (!complete(draft)) {
      notify('error', 'أكمل النص بالعربية والإنجليزية في كل خانة قبل الحفظ.');
      return;
    }
    setBusy(true);
    try {
      await api.saveJourney(draft);
      notify('ok', 'حُفظت الإعدادات، وتظهر في التطبيق عند الفتح التالي.');
      setDraft(null);
      state.reload();
    } catch (failure) {
      if (sessionOver(failure)) signOut();
      notify('error', messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  const saveBar = (
    <div className="row-actions">
      <button type="button" className="primary" disabled={busy || !draft} onClick={() => void save()}>
        {busy ? 'جارٍ الحفظ…' : 'حفظ التعديلات'}
      </button>
      {draft ? (
        <button type="button" className="ghost" disabled={busy} onClick={() => setDraft(null)}>
          تراجع عن التعديلات
        </button>
      ) : null}
    </div>
  );

  return (
    <div className="stack">
      <SectionHead title="تجربة العضو" hint="خطوات العضو على الصفحة الرئيسية، وسؤال الرضا بعد اللقاء أو الخدمة." onReload={state.reload} busy={state.loading} />
      <Chips<Tab>
        label="القسم"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'steps', label: 'خطوات العضو' },
          { value: 'satisfaction', label: 'رضا الأعضاء', count: state.data?.satisfaction.total ?? null },
        ]}
      />
      <Async state={state} rows={5} empty={() => !state.data} emptyText="تعذر تحميل الإعدادات.">
        {(data: JourneyReport) =>
          !config ? null : tab === 'steps' ? (
            <>
              <section className="card">
                <div className="row" style={{ gap: 8, justifyContent: 'flex-start' }}>
                  {config.checklist.enabled ? <Pill tone="ok">البطاقة ظاهرة للأعضاء</Pill> : <Pill tone="muted">البطاقة موقوفة</Pill>}
                  <Pill tone="gold">للأعضاء المدفوعين فقط</Pill>
                </div>
                <p className="muted">
                  بطاقة قصيرة تحت واجهة الصفحة الرئيسية تدل العضو المدفوع على ما بقي له. كل خطوة يعلّمها النظام من الواقع، وتختفي البطاقة عند
                  اكتمال الخطوات أو عند ضغط العضو «إخفاء» أو بعد انتهاء المدة.
                </p>
                <div className="stat-row">
                  <Tile label="ظهرت لهم البطاقة" value={formatNumber(data.checklist.seen)} />
                  <Tile label="أكملوا كل الخطوات" value={formatNumber(data.checklist.completed)} />
                  <Tile label="لم يكملوا بعد" value={formatNumber(data.checklist.open)} />
                  <Tile label="أخفوا البطاقة" value={formatNumber(data.checklist.dismissed)} />
                </div>
              </section>

              <section className="card editor">
                <h3>البطاقة</h3>
                <label className="row" style={{ justifyContent: 'flex-start', gap: 8 }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={config.checklist.enabled} onChange={(event) => editChecklist({ enabled: event.target.checked })} />
                  <span>إظهار البطاقة في التطبيق</span>
                </label>
                <label style={{ maxWidth: 260 }}>
                  مدة بقاء البطاقة (بالأيام)
                  <input type="number" min={1} max={365} dir="ltr" value={config.checklist.days} onChange={(event) => editChecklist({ days: Math.max(1, Math.min(365, Math.round(Number(event.target.value) || 1))) })} />
                </label>
                <BiField label="العنوان" max={80} value={config.checklist.title} onChange={(title) => editChecklist({ title })} />
                <BiField label="السطر التوضيحي" max={160} value={config.checklist.subtitle} onChange={(subtitle) => editChecklist({ subtitle })} />
              </section>

              {config.checklist.steps.map((step, index) => (
                <section className="card editor" key={step.key}>
                  <div className="row">
                    <h3 style={{ margin: 0 }}>{STEP_NAME[step.key]}</h3>
                    <div className="row" style={{ gap: 8 }}>
                      <span className="stat-chip">
                        <span>أنجزها</span>
                        <b>{formatNumber(data.checklist.steps[step.key])}</b>
                      </span>
                      <button type="button" className="ghost" disabled={index === 0} onClick={() => moveStep(index, -1)}>
                        تقديم
                      </button>
                      <button type="button" className="ghost" disabled={index === config.checklist.steps.length - 1} onClick={() => moveStep(index, 1)}>
                        تأخير
                      </button>
                    </div>
                  </div>
                  <p className="muted">{STEP_FACT[step.key]}</p>
                  <label className="row" style={{ justifyContent: 'flex-start', gap: 8 }}>
                    <input type="checkbox" style={{ width: 'auto' }} checked={step.on} onChange={(event) => editStep(step.key, { on: event.target.checked })} />
                    <span>إظهار هذه الخطوة</span>
                  </label>
                  <BiField label="اسم الخطوة" max={60} value={step.title} onChange={(title) => editStep(step.key, { title })} />
                  <BiField label="الوصف القصير" max={140} value={step.hint} onChange={(hint) => editStep(step.key, { hint })} />
                </section>
              ))}
              {saveBar}
            </>
          ) : (
            <>
              <section className="card">
                <div className="row" style={{ gap: 8, justifyContent: 'flex-start' }}>
                  {config.satisfaction.enabled ? <Pill tone="ok">السؤال مفعّل</Pill> : <Pill tone="muted">السؤال موقوف</Pill>}
                  <Pill tone="muted">داخل التطبيق فقط، بدون إشعارات</Pill>
                </div>
                <p className="muted">
                  يُسأل العضو مرة واحدة بعد لقاء كان له فيه حجز مؤكد، وبعد إغلاق طلب خدمته بحالة «تم». الإجابات تراها الإدارة فقط، ولا يراها أي عضو آخر.
                </p>
                <div className="stat-row">
                  <Tile label="عدد التقييمات" value={formatNumber(data.satisfaction.total)} />
                  <Tile label="متوسط التقييم من 5" value={data.satisfaction.average === null ? '—' : scoreText(data.satisfaction.average)} />
                  <Tile label="تحتاج متابعة (3 فأقل)" value={formatNumber(data.satisfaction.low.length)} />
                  <Tile label="تخطّوا السؤال" value={formatNumber(data.satisfaction.dismissed)} />
                </div>
                {data.satisfaction.total > 0 ? (
                  <div className="row" style={{ gap: 8, justifyContent: 'flex-start' }}>
                    {[5, 4, 3, 2, 1].map((score) => (
                      <span className="stat-chip" key={score}>
                        <Score value={score} />
                        <b>{formatNumber(data.satisfaction.scores[score - 1] ?? 0)}</b>
                      </span>
                    ))}
                  </div>
                ) : null}
              </section>

              <section className="card">
                <h3>تقييمات تحتاج متابعة</h3>
                {data.satisfaction.low.length === 0 ? (
                  <p className="state-card empty">لا توجد تقييمات منخفضة.</p>
                ) : (
                  <DataTable<JourneyReport['satisfaction']['low'][number]>
                    caption="تقييمات تحتاج متابعة"
                    rows={data.satisfaction.low}
                    rowKey={(row) => `${row.contactId}-${row.subject}`}
                    columns={[
                      { key: 'who', label: 'العضو', cell: (row) => <MemberLink id={row.contactId} name={row.name} /> },
                      { key: 'phone', label: 'الجوال', cell: (row) => (row.phone ? <bdi dir="ltr">{row.phone}</bdi> : '—') },
                      { key: 'score', label: 'التقييم', cell: (row) => <Score value={row.score} /> },
                      { key: 'kind', label: 'النوع', cell: (row) => KIND_NAME[row.kind] },
                      { key: 'title', label: 'الموضوع', cell: (row) => <span lang="ar">{row.title}</span> },
                      { key: 'note', label: 'الملاحظة', cell: (row) => (row.note ? <span lang="ar">{row.note}</span> : '—') },
                      { key: 'at', label: 'التاريخ', cell: (row) => formatDateTime(row.at) },
                    ]}
                  />
                )}
              </section>

              <section className="card">
                <h3>المتوسط لكل لقاء وكل خدمة</h3>
                {data.satisfaction.groups.length === 0 ? (
                  <p className="state-card empty">لم تصل أي تقييمات بعد.</p>
                ) : (
                  <DataTable<JourneyReport['satisfaction']['groups'][number]>
                    caption="المتوسط لكل لقاء وكل خدمة"
                    rows={data.satisfaction.groups}
                    rowKey={(row) => row.group}
                    columns={[
                      { key: 'title', label: 'الموضوع', cell: (row) => <span lang="ar">{row.title}</span> },
                      { key: 'kind', label: 'النوع', cell: (row) => KIND_NAME[row.kind] },
                      { key: 'average', label: 'المتوسط', cell: (row) => <Score value={row.average} /> },
                      { key: 'count', label: 'عدد التقييمات', num: true, cell: (row) => formatNumber(row.count) },
                      { key: 'low', label: 'تحتاج متابعة', num: true, cell: (row) => formatNumber(row.low) },
                      { key: 'last', label: 'آخر تقييم', cell: (row) => formatDateTime(row.lastAt) },
                    ]}
                  />
                )}
              </section>

              <section className="card editor">
                <h3>نص السؤال</h3>
                <label className="row" style={{ justifyContent: 'flex-start', gap: 8 }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={config.satisfaction.enabled} onChange={(event) => editSatisfaction({ enabled: event.target.checked })} />
                  <span>تفعيل السؤال في التطبيق</span>
                </label>
                <label style={{ maxWidth: 260 }}>
                  مدة بقاء السؤال بعد الموضوع (بالأيام)
                  <input type="number" min={1} max={90} dir="ltr" value={config.satisfaction.days} onChange={(event) => editSatisfaction({ days: Math.max(1, Math.min(90, Math.round(Number(event.target.value) || 1))) })} />
                </label>
                <BiField label="السؤال" max={80} value={config.satisfaction.question} onChange={(question) => editSatisfaction({ question })} />
                <BiField label="تلميح خانة الملاحظة" max={80} value={config.satisfaction.noteHint} onChange={(noteHint) => editSatisfaction({ noteHint })} />
                <BiField label="رسالة الشكر" max={160} area value={config.satisfaction.thanks} onChange={(thanks) => editSatisfaction({ thanks })} />
              </section>
              {saveBar}
            </>
          )
        }
      </Async>
    </div>
  );
}
