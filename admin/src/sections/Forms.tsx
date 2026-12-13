import { useEffect, useState, type FormEvent } from 'react';

import { api, type FormSubmission, type NotifySettings, type RequestStatus } from '../api';
import { formatDateTime, formatNumber } from '../format';
import { Async, Chips, MemberLink, Pill, SearchBox, SectionHead, messageOf, sessionOver, useLoad, useShell } from '../ui';
import { SuccessPartnersBlock } from './SuccessPartners';

/** M335: the four steps a registration walks through; «مرفوض» also holds the rare «ملغي». */
type Stage = '' | 'pending' | 'in_progress' | 'done' | 'rejected';

/** The Success Partners form: its registrations live in a page of their own (M322). */
const SUCCESS_FORM = 'success-partners';
/** M193: an uploaded attachment (the pitch deck) is stored as a link under /forms/files/. */
const FILE_LINK = /^https?:\/\/[^\s]+\/forms\/files\//;
const fileOf = (row: FormSubmission): string | null => row.answers.find((answer) => FILE_LINK.test(answer.value))?.value ?? null;
/** The server stores a ticked box as «1» (forms/service.ts AGREED). */
const AGREED = '1';

const statusOf = (row: FormSubmission): RequestStatus => row.status ?? (row.handled ? 'done' : 'pending');
const stageOf = (row: FormSubmission): Exclude<Stage, ''> => {
  const status = statusOf(row);
  return status === 'cancelled' ? 'rejected' : status;
};
const STAGE_LABEL: Record<Exclude<Stage, ''>, string> = { pending: 'جديد', in_progress: 'جارٍ التنفيذ', done: 'تم', rejected: 'مرفوض' };
/** One name per status everywhere on the page: the tab, the card and the buttons say the same word. */
const labelOf = (status: RequestStatus): string => (status === 'cancelled' ? 'ملغي' : STAGE_LABEL[status]);
const STATUS_TONE: Record<RequestStatus, string> = { pending: 'new', in_progress: 'gold', done: 'ok', rejected: 'danger', cancelled: 'muted' };

/** A number as WhatsApp's link wants it: digits only, a Saudi 05… number gets its 966. */
function waNumber(phone: string): string {
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (/^05\d{8}$/.test(digits)) digits = `966${digits.slice(1)}`;
  return digits;
}

/**
 * M16 «نماذج التسجيل»: the in-app registration forms (شركاء النجاح, الورشة…) land here, and the
 * notification-recipients list is edited here — who receives the mail when someone registers or pays.
 * M322: the Success Partners registrations are a page of their own (`scope="success"`).
 * M335 (owner, 2026-12-08: «ادوس تم… بيتحول جاري التنفيذ برده… مش بعرف اصلا فين بيودي علي فين»): «تم» did save, but
 * the row then sank to the end of the list and the next row («جارٍ التنفيذ») took its place. Now every registration
 * is a card that stays where it is (newest first, nothing re-sorts on a change), the status is three plain buttons,
 * the tabs follow the four steps (جديد / جارٍ التنفيذ / تم / مرفوض — a rejection no longer counts as waiting), a card
 * just changed stays in view with a line saying which tab now holds it, and the page says who is told what.
 */
export function Forms({ scope, stamp }: { scope: 'success' | 'others'; stamp: number }) {
  const success = scope === 'success';
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.formSubmissions(), []);
  const recipients = useLoad(() => api.notifySettings(), []);
  const [formKey, setFormKey] = useState('');
  const [stage, setStage] = useState<Stage>('');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  /** The cards changed since the tab was picked: they stay in view until another tab is picked. */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());

  const all = (state.data?.submissions ?? []).filter((row) => (row.formKey === SUCCESS_FORM) === success);
  const forms = (state.data?.forms ?? []).filter((form) => form.key !== SUCCESS_FORM);
  const inForm = formKey ? all.filter((row) => row.formKey === formKey) : all;
  const countIn = (wanted: Exclude<Stage, ''>) => inForm.filter((row) => stageOf(row) === wanted).length;
  const waiting = all.filter((row) => stageOf(row) === 'pending' || stageOf(row) === 'in_progress').length;
  const words = query.trim().toLowerCase();
  const rows = inForm
    .filter((row) => !stage || stageOf(row) === stage || touched.has(row.id))
    .filter((row) => !words || [row.name, row.phone, row.email, row.formTitle, ...row.answers.map((answer) => answer.value)].some((value) => (value ?? '').toLowerCase().includes(words)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const countOf = (key: string) => all.filter((row) => row.formKey === key).length;
  const mailTo = recipients.data?.settings.recipients ?? [];

  function pickStage(next: Stage) {
    setTouched(new Set());
    setStage(next);
  }

  // M138: the member (when it is a member) hears of every change on WhatsApp or by mail, and by a push.
  async function setStatus(row: FormSubmission, status: RequestStatus) {
    let note = '';
    if (status === 'rejected') {
      const reason = window.prompt('سبب الرفض (يصل لصاحب التسجيل كما تكتبه، ويمكن تركه فارغًا):', '');
      if (reason === null) return;
      note = reason;
    }
    setBusyId(row.id);
    try {
      await api.formStatus(row.id, status, note);
      setTouched((before) => new Set(before).add(row.id));
      const label = labelOf(status);
      notify('ok', row.contactId !== null ? `صارت الحالة «${label}»، وأُبلغ صاحب التسجيل.` : `صارت الحالة «${label}». صاحب التسجيل زائر بدون حساب فلا يصله إشعار.`);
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
      <div className="flow-note">
        <div>
          <strong>تسجيل جديد</strong>
          <span>
            {mailTo.length ? (
              <>
                يصل إيميل فوري إلى: <bdi dir="ltr">{mailTo.join('، ')}</bdi>
              </>
            ) : (
              'لا يصل إيميل: قائمة المستلمين فارغة.'
            )}
          </span>
        </div>
        <div>
          <strong>تغيير الحالة</strong>
          <span>يصل لصاحب التسجيل واتساب (أو إيميل) وإشعار في التطبيق بالحالة الجديدة. الزائر بدون حساب لا يصله شيء.</span>
        </div>
        {success ? null : (
          <div>
            <strong>شركاء النجاح</strong>
            <span>تسجيلاتهم في قسمها الخاص.</span>
          </div>
        )}
      </div>
      <div className="filters">
        <Chips<Stage>
          label="الحالة"
          value={stage}
          onChange={pickStage}
          options={[
            { value: '', label: 'الكل', count: state.data ? inForm.length : null },
            { value: 'pending', label: 'جديد', count: state.data ? countIn('pending') : null },
            { value: 'in_progress', label: 'جارٍ التنفيذ', count: state.data ? countIn('in_progress') : null },
            { value: 'done', label: 'تم', count: state.data ? countIn('done') : null },
            { value: 'rejected', label: 'مرفوض', count: state.data ? countIn('rejected') : null },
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
          <SearchBox value={query} onChange={setQuery} placeholder={success ? 'بحث بالاسم أو الشركة أو الجوال أو البريد' : 'بحث بالاسم أو الجوال أو البريد'} />
        </div>
      </div>
      <Async state={state} rows={5} empty={() => rows.length === 0} emptyText={formKey || stage || words ? 'لا توجد تسجيلات بهذا التحديد.' : 'لا توجد تسجيلات بعد.'}>
        {() => (
          <div className="sub-cards">
            {rows.map((row) => (
              <SubmissionCard key={row.id} row={row} success={success} busy={busyId === row.id} moved={Boolean(stage) && stageOf(row) !== stage} onStatus={(status) => void setStatus(row, status)} />
            ))}
          </div>
        )}
      </Async>
      {success ? <SuccessPartnersBlock stamp={stamp} /> : <NotifyCard />}
    </>
  );
}

/** One answer as the team reads it: a ticked box shows its sentence, a file opens, the rest as written. */
function AnswerValue({ label, value }: { label: string; value: string }) {
  if (FILE_LINK.test(value)) {
    return (
      <a href={value} target="_blank" rel="noreferrer">
        فتح الملف المرفق
      </a>
    );
  }
  if (value === AGREED && label.length > 25) return <span>✓ نعم</span>;
  return <span className="prose">{value}</span>;
}

/** M360: a link answer of شركاء النجاح — the link itself, or the member's «لا يوجد» as plain words. */
function LinkOrNone({ value }: { value: string }) {
  if (!/^[^\s.]+(\.[^\s.]+)+$/.test(value)) return <span>{value}</span>;
  return (
    <a href={/^https?:\/\//.test(value) ? value : `https://${value}`} target="_blank" rel="noreferrer">
      <bdi dir="ltr">{value}</bdi>
    </a>
  );
}

function ReachLine({ row }: { row: FormSubmission }) {
  const phone = row.phone.trim();
  const wa = phone ? waNumber(phone) : '';
  return (
    <div className="sub-reach">
      {phone ? (
        <>
          <bdi dir="ltr" className="num">{phone}</bdi>
          {wa ? (
            <a className="reach-btn" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">
              واتساب
            </a>
          ) : null}
          <a className="reach-btn" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>
            اتصال
          </a>
        </>
      ) : (
        <span className="muted">بدون جوال</span>
      )}
      {row.email ? (
        <a className="sub-mail" href={`mailto:${row.email}`}>
          <bdi dir="ltr">{row.email}</bdi>
        </a>
      ) : null}
    </div>
  );
}

function SubmissionCard({ row, success, busy, moved, onStatus }: { row: FormSubmission; success: boolean; busy: boolean; moved: boolean; onStatus: (status: RequestStatus) => void }) {
  const status = statusOf(row);
  const stage = stageOf(row);
  const answer = (key: string) => row.answers.find((entry) => entry.key === key)?.value.trim() ?? '';
  const file = fileOf(row);
  const shown = row.answers.filter((entry) => entry.value.trim());
  const company = success ? answer('company') : '';
  const place = success ? [answer('city'), answer('country')].filter(Boolean).join('، ') : '';
  const website = success ? answer('website') : '';
  // A ticked box is stored «نعم» (forms/service.ts since M268; «1» on the oldest rows). Only «1» was read here, so
  // the two wishes never showed.
  const ticked = (key: string) => answer(key) === 'نعم' || answer(key) === AGREED;
  const wants = success ? [ticked('wantWebsite') ? 'يرغب في موقع إلكتروني' : '', ticked('wantApp') ? 'يرغب في تطبيق' : ''].filter(Boolean) : [];
  // M360: the venture's app (its two store links, each a link or «لا يوجد») and the two company papers.
  const stores = success
    ? [
        { name: 'Google Play', value: answer('androidLink') },
        { name: 'App Store', value: answer('iosLink') },
      ].filter((store) => store.value)
    : [];
  const hasApp = success ? answer('hasApp') : '';
  const papers = success
    ? [
        { label: 'فتح السجل التجاري', value: answer('crFile') },
        { label: 'فتح عقد التأسيس', value: answer('articlesFile') },
      ].filter((paper) => FILE_LINK.test(paper.value))
    : [];
  const person = row.contactId !== null ? <MemberLink id={row.contactId} name={row.name || row.email || '—'} /> : <span>{`${row.name || '—'} (زائر)`}</span>;

  return (
    <article className={`sub-card ${stage}`}>
      <header className="sub-head">
        <div className="sub-title">
          {success ? (
            <>
              <h3>{company || 'بدون اسم شركة'}</h3>
              <div className="sub-person">{person}</div>
            </>
          ) : (
            <>
              <h3 className="sub-name">{person}</h3>
              <div className="muted">{row.formTitle}</div>
            </>
          )}
        </div>
        <div className="sub-state">
          <span className={`sub-status ${STATUS_TONE[status]}`}>{labelOf(status)}</span>
          <span className="muted num">{formatDateTime(row.createdAt)}</span>
        </div>
      </header>

      {moved ? <p className="sub-moved">{`صارت الحالة «${STAGE_LABEL[stage]}»: تجده الآن في تبويب «${STAGE_LABEL[stage]}».`}</p> : null}

      {success ? (
        <>
          <div className="pills">
            {answer('sector') ? <Pill tone="gold">{answer('sector')}</Pill> : null}
            {answer('stage') ? <Pill>{answer('stage')}</Pill> : null}
            {row.personaLabel ? <Pill>{row.personaLabel}</Pill> : null}
            {wants.map((want) => (
              <Pill key={want} tone="blue">
                {want}
              </Pill>
            ))}
          </div>
          {answer('summary') ? <p className="sub-summary prose">{answer('summary')}</p> : null}
          <dl className="sub-facts">
            <div>
              <dt>التواصل</dt>
              <dd>
                <ReachLine row={row} />
              </dd>
            </div>
            {place ? (
              <div>
                <dt>المكان</dt>
                <dd>{place}</dd>
              </div>
            ) : null}
            {website ? (
              <div>
                <dt>الموقع</dt>
                <dd>
                  <LinkOrNone value={website} />
                </dd>
              </div>
            ) : null}
            {hasApp ? (
              <div>
                <dt>التطبيق</dt>
                <dd>
                  {stores.length ? (
                    stores.map((store) => (
                      <div key={store.name}>
                        <bdi dir="ltr">{store.name}</bdi>
                        {': '}
                        <LinkOrNone value={store.value} />
                      </div>
                    ))
                  ) : (
                    <span>{hasApp}</span>
                  )}
                </dd>
              </div>
            ) : null}
          </dl>
          <div className="sub-file">
            {file ? (
              <a className="file-open" href={file} target="_blank" rel="noreferrer">
                فتح ملف العرض
              </a>
            ) : (
              <span className="muted">لم يُرفق ملف عرض</span>
            )}
            {papers.map((paper) => (
              <a key={paper.label} className="file-open" href={paper.value} target="_blank" rel="noreferrer">
                {paper.label}
              </a>
            ))}
          </div>
          <details className="sub-all">
            <summary>{`كل الإجابات (${formatNumber(shown.length)})`}</summary>
            <dl className="sub-answers">
              {shown.map((entry) => (
                <div key={entry.key}>
                  <dt>{entry.label}</dt>
                  <dd>
                    <AnswerValue label={entry.label} value={entry.value.trim()} />
                  </dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      ) : (
        <>
          <ReachLine row={row} />
          {shown.length ? (
            <dl className="sub-answers">
              {shown.map((entry) => (
                <div key={entry.key}>
                  <dt>{entry.label}</dt>
                  <dd>
                    <AnswerValue label={entry.label} value={entry.value.trim()} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </>
      )}

      {row.adminNote ? <p className="sub-note">{`ملاحظة الإدارة: ${row.adminNote}`}</p> : null}

      <footer className="sub-foot">
        <div className="sub-actions" role="group" aria-label="تغيير الحالة">
          {(['in_progress', 'done', 'rejected'] as const).map((choice) => (
            <button key={choice} type="button" className={`sub-act ${choice}${status === choice ? ' on' : ''}`} aria-pressed={status === choice} disabled={busy || status === choice} onClick={() => onStatus(choice)}>
              {status === choice ? `✓ ${labelOf(choice)}` : labelOf(choice)}
            </button>
          ))}
        </div>
        <span className="muted hint">
          {busy
            ? 'جارٍ الحفظ…'
            : row.handledAt && status !== 'pending'
              ? `آخر تحديث${row.handledBy ? ` بواسطة ${row.handledBy}` : ''}: ${formatDateTime(row.handledAt)}`
              : row.contactId !== null
                ? 'أي تغيير يصل لصاحب التسجيل فورًا.'
                : 'زائر بدون حساب: تواصل معه بالجوال.'}
        </span>
      </footer>
    </article>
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
