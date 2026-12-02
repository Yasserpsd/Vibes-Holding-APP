import { useEffect, useState, type FormEvent } from 'react';

import { api, type FormSubmission, type NotifySettings, type RequestStatus } from '../api';
import { formatDateTime, formatNumber } from '../format';
import { Async, Chips, DataTable, MemberLink, Pill, SearchBox, SectionHead, messageOf, sessionOver, useLoad, useShell } from '../ui';
import { RequestStatusControl } from './Lists';
import { SuccessPartnersBlock } from './SuccessPartners';

type Stage = '' | 'waiting' | 'handled';

/** The Success Partners form: its registrations live in a page of their own (M322). */
const SUCCESS_FORM = 'success-partners';
/** M193: an uploaded attachment (the pitch deck) is stored as a link under /forms/files/. */
const FILE_LINK = /^https?:\/\/[^\s]+\/forms\/files\//;
const fileOf = (row: FormSubmission): string | null => row.answers.find((answer) => FILE_LINK.test(answer.value))?.value ?? null;

/**
 * M16 «نماذج التسجيل»: the in-app registration forms (شركاء النجاح, الورشة…) land here, and the
 * notification-recipients list is edited here — who receives the mail when someone registers or pays.
 * M315 (owner, 2026-12-01: «لازم نماذج التسجيل تكون اوضح وأنضف من كده بكتير»): the list comes first — what waits
 * leads it, one row per registration with the form under the name and the phone over the mail; the form is picked
 * from a menu (the row of chips ran off the page), a search finds a name or a number, and the mail settings fold
 * away under the list.
 * M322 (owner, 2026-12-02: «مش شايف فين الملف PDF» and «شركاء النجاح عايزها تطلع برا لوحدها»): the Success Partners
 * registrations are a page of their own (`scope="success"`), every row says in a column of its own whether a pitch
 * file came with it and opens it with one button, and the partners and their projects sit under the list.
 */
export function Forms({ scope, stamp }: { scope: 'success' | 'others'; stamp: number }) {
  const success = scope === 'success';
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.formSubmissions(), []);
  const [formKey, setFormKey] = useState('');
  const [stage, setStage] = useState<Stage>('');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const all = (state.data?.submissions ?? []).filter((row) => (row.formKey === SUCCESS_FORM) === success);
  const forms = (state.data?.forms ?? []).filter((form) => form.key !== SUCCESS_FORM);
  const waiting = all.filter((row) => !row.handled).length;
  const inForm = formKey ? all.filter((row) => row.formKey === formKey) : all;
  const words = query.trim().toLowerCase();
  const rows = inForm
    .filter((row) => (stage === 'waiting' ? !row.handled : stage === 'handled' ? row.handled : true))
    .filter((row) => !words || [row.name, row.phone, row.email, row.formTitle].some((value) => (value ?? '').toLowerCase().includes(words)))
    // What still waits leads the list; the newest first inside each part (the server's order).
    .sort((a, b) => Number(a.handled) - Number(b.handled));
  const countOf = (key: string) => all.filter((row) => row.formKey === key).length;

  // M138: the finer control — the member (when it is a member) is mailed and pushed on every change.
  async function setStatus(row: FormSubmission, status: RequestStatus, note: string) {
    setBusyId(row.id);
    try {
      await api.formStatus(row.id, status, note);
      notify('ok', 'تحدّثت الحالة وأُبلغ صاحب التسجيل.');
      state.reload();
    } catch (failure) {
      if (sessionOver(failure)) signOut();
      notify('error', messageOf(failure));
    } finally {
      setBusyId(null);
    }
  }

  async function toggle(row: FormSubmission) {
    if (row.handled && !window.confirm(`إعادة التسجيل «${row.name || row.formTitle}» إلى قائمة الانتظار؟`)) return;
    setBusyId(row.id);
    try {
      await api.formHandled(row.id, !row.handled);
      notify('ok', row.handled ? 'رجع التسجيل إلى قائمة الانتظار.' : 'سُجّلت المعالجة.');
      state.reload();
    } catch (failure) {
      if (sessionOver(failure)) signOut();
      notify('error', messageOf(failure));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <SectionHead title={success ? 'شركاء النجاح' : 'نماذج التسجيل'} hint={state.data ? `بانتظار المعالجة: ${formatNumber(waiting)}` : undefined} onReload={state.reload} busy={state.loading} />
      {success ? (
        <p className="muted">كل صف مشروع قدّمه صاحبه من نموذج «شركاء النجاح» داخل التطبيق. عمود «ملف العرض» يفتح الملف الذي رفعه، وإن لم يرفع ملفًا يظهر ذلك في العمود نفسه.</p>
      ) : (
        <p className="muted">كل صف تسجيل أُرسل من نموذج داخل التطبيق. ما ينتظر المعالجة يظهر أولًا، وبعد التواصل مع صاحب التسجيل غيّر حالته. تسجيلات «شركاء النجاح» في قسمها الخاص.</p>
      )}
      <div className="filters">
        <Chips<Stage>
          label="الحالة"
          value={stage}
          onChange={setStage}
          options={[
            { value: '', label: 'الكل', count: state.data ? all.length : null },
            { value: 'waiting', label: 'بانتظار المعالجة', count: state.data ? waiting : null },
            { value: 'handled', label: 'عولجت', count: state.data ? all.length - waiting : null },
          ]}
        />
        <div className="row start wrap">
          {success ? null : (
          <label className="inline-select">
            <span>النموذج</span>
            <select value={formKey} onChange={(event) => setFormKey(event.target.value)}>
              <option value="">كل النماذج</option>
              {forms.map((form) => (
                <option key={form.key} value={form.key}>
                  {`${form.title} (${formatNumber(countOf(form.key))})`}
                </option>
              ))}
            </select>
          </label>
          )}
          <SearchBox value={query} onChange={setQuery} placeholder="بحث بالاسم أو الجوال أو البريد" />
        </div>
      </div>
      <Async state={state} rows={5} empty={() => rows.length === 0} emptyText={formKey || stage || words ? 'لا توجد تسجيلات بهذا التحديد.' : 'لا توجد تسجيلات بعد.'}>
        {() => (
          <DataTable<FormSubmission>
            caption="نماذج التسجيل"
            rows={rows}
            rowKey={(row) => row.id}
            columns={[
              {
                key: 'who',
                label: 'المسجّل',
                cell: (row) => (
                  <>
                    {row.contactId !== null ? <MemberLink id={row.contactId} name={row.name || row.email || '—'} /> : <span>{`${row.name || '—'} (زائر)`}</span>}
                    <div className="muted">{row.formTitle}</div>
                  </>
                ),
              },
              {
                key: 'reach',
                label: 'الجوال والبريد',
                cell: (row) => (
                  <>
                    <div>{row.phone ? <bdi dir="ltr" className="num">{row.phone}</bdi> : '—'}</div>
                    {row.email ? (
                      <div className="muted">
                        <bdi dir="ltr" className="num">{row.email}</bdi>
                      </div>
                    ) : null}
                  </>
                ),
              },
              {
                key: 'answers',
                label: 'الإجابات',
                cell: (row) => (
                  <details>
                    <summary>{formatNumber(row.answers.length)} إجابة</summary>
                    <ul className="answers">
                      {row.answers
                        .filter((answer) => answer.value)
                        .map((answer) => (
                          <li key={answer.key}>
                            <strong>{answer.label}:</strong>{' '}
                            {/* M193: an uploaded attachment (the pitch deck) opens from here. */}
                            {FILE_LINK.test(answer.value) ? (
                              <a href={answer.value} target="_blank" rel="noreferrer">
                                فتح الملف المرفق
                              </a>
                            ) : (
                              answer.value
                            )}
                          </li>
                        ))}
                    </ul>
                  </details>
                ),
              },
              {
                key: 'file',
                label: 'ملف العرض',
                cell: (row) => {
                  const link = fileOf(row);
                  return link ? (
                    <a className="file-open" href={link} target="_blank" rel="noreferrer">
                      فتح ملف العرض (PDF)
                    </a>
                  ) : (
                    <span className="muted">لم يُرفق ملف</span>
                  );
                },
              },
              { key: 'at', label: 'سجّل', cell: (row) => formatDateTime(row.createdAt) },
              {
                key: 'status',
                label: 'الحالة',
                cell: (row) =>
                  row.handled ? (
                    <button type="button" className="link" disabled={busyId === row.id} onClick={() => void toggle(row)} title="إعادة إلى قائمة الانتظار">
                      <Pill tone="ok">{`عولج${row.handledBy ? ` · ${row.handledBy}` : ''}`}</Pill>
                    </button>
                  ) : (
                    <RequestStatusControl status={row.status ?? 'pending'} busy={busyId === row.id} onChange={(status, note) => void setStatus(row, status, note)} />
                  ),
              },
            ]}
          />
        )}
      </Async>
      {success ? <SuccessPartnersBlock stamp={stamp} /> : <NotifyCard />}
    </>
  );
}

/** Who receives the notification mails (registrations, payments, visit bookings…). */
function NotifyCard() {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.notifySettings(), []);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft((state.data?.settings.recipients ?? []).join('\n')), [state.data]);

  async function run(work: () => Promise<{ settings: NotifySettings }>, done: string) {
    setBusy(true);
    try {
      await work();
      notify('ok', done);
      state.reload();
    } catch (failure) {
      if (sessionOver(failure)) signOut();
      notify('error', messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  const save = (event: FormEvent) => {
    event.preventDefault();
    const recipients = draft.split(/[\n,،;]+/u).map((value) => value.trim()).filter(Boolean);
    void run(() => api.saveNotifySettings(recipients), 'حُفظت القائمة. الإشعارات القادمة تصل إلى هذه العناوين.');
  };

  return (
    <Async state={state} rows={2}>
      {(data) => (
        <details className="card fold">
          <summary>
            <strong>مستلمو إشعارات البريد</strong>
            <Pill tone={data.settings.source === 'dashboard' ? 'gold' : 'muted'}>
              {data.settings.source === 'dashboard' ? `قائمة اللوحة${data.settings.by ? ` · ${data.settings.by}` : ''}` : 'قيمة الخادم (NOTIFY_EMAIL)'}
            </Pill>
          </summary>
        <form className="editor" onSubmit={save}>
          <p className="muted">
            كل بريد إشعار يرسله التطبيق (تسجيل في نموذج، دفعة، حجز زيارة، رسالة عضو…) يصل إلى هذه العناوين. عنوان في كل سطر، والحد 10 عناوين.
          </p>
          <label>
            العناوين
            <textarea rows={3} dir="ltr" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={'owner@vcmem.com\nteam@vcmem.com'} />
          </label>
          <div className="row start">
            <button type="submit" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ القائمة'}</button>
            {data.settings.source === 'dashboard' ? (
              <button type="button" className="link" disabled={busy} onClick={() => void run(() => api.resetNotifySettings(), 'رجعت القائمة إلى قيمة الخادم.')}>
                استرجاع قيمة الخادم ({data.settings.envRecipients.length ? data.settings.envRecipients.join('، ') : 'غير مضبوطة'})
              </button>
            ) : null}
          </div>
        </form>
        </details>
      )}
    </Async>
  );
}
