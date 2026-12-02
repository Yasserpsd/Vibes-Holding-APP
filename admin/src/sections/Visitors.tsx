import { useState } from 'react';

import { api, type VisitorSettings, type VisitorText } from '../api';
import { formatNumber } from '../format';
import { Async, Pill, messageOf, sessionOver, useLoad, useShell } from '../ui';

/**
 * M326 «زوار لم يسجّلوا»: the devices of people who opened the app, accepted its notifications and never made an
 * account. The card shows how many they are, sends them one message now, and holds the three automatic reminders
 * (a day, three days and seven days after the first opening) with their switch and wording.
 */
const STEP_LABEL = ['بعد يوم واحد', 'بعد 3 أيام', 'بعد 7 أيام'];
const EMPTY: VisitorText = { title: '', body: '', titleEn: '', bodyEn: '' };

function TextFields({ value, onChange }: { value: VisitorText; onChange: (patch: Partial<VisitorText>) => void }) {
  return (
    <>
      <label>
        العنوان
        <input lang="ar" value={value.title} maxLength={80} onChange={(event) => onChange({ title: event.target.value })} />
      </label>
      <label>
        النص
        <textarea lang="ar" rows={2} maxLength={240} value={value.body} onChange={(event) => onChange({ body: event.target.value })} />
      </label>
      <label>
        العنوان بالإنجليزية
        <input dir="ltr" value={value.titleEn} maxLength={80} onChange={(event) => onChange({ titleEn: event.target.value })} />
      </label>
      <label>
        النص بالإنجليزية
        <textarea dir="ltr" rows={2} maxLength={240} value={value.bodyEn} onChange={(event) => onChange({ bodyEn: event.target.value })} />
      </label>
    </>
  );
}

export function Visitors() {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.visitors(), []);
  const [draft, setDraft] = useState<VisitorSettings | null>(null);
  const [message, setMessage] = useState<VisitorText>(EMPTY);
  const [busy, setBusy] = useState(false);

  function fail(failure: unknown) {
    if (sessionOver(failure)) signOut();
    notify('error', messageOf(failure));
  }

  const settings = draft ?? state.data?.settings ?? null;
  const count = state.data?.visitors ?? 0;

  const editStep = (index: number, patch: Partial<VisitorText>) => {
    if (!settings) return;
    setDraft({ ...settings, messages: settings.messages.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)) });
  };

  async function save() {
    if (!draft || busy) return;
    if (draft.messages.some((entry) => !entry.title.trim() || !entry.body.trim())) return notify('error', 'اكتب عنوان كل تذكير ونصه بالعربية.');
    setBusy(true);
    try {
      await api.saveVisitors(draft);
      notify('ok', 'حُفظ تذكير الزوار.');
      setDraft(null);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (busy) return;
    if (!message.title.trim() || !message.body.trim()) return notify('error', 'اكتب عنوان الإشعار ونصه.');
    if (!window.confirm(`إرسال هذا الإشعار الآن إلى ${formatNumber(count)} جهاز لزوار لم يسجّلوا؟`)) return;
    setBusy(true);
    try {
      const result = await api.sendVisitors(message);
      notify(result.sent > 0 ? 'ok' : 'error', result.sent > 0 ? `وصل الإشعار إلى ${formatNumber(result.sent)} جهاز.` : 'لم يصل الإشعار إلى أي جهاز.');
      if (result.sent > 0) setMessage(EMPTY);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="card">
      <summary>
        <strong>زوار لم يسجّلوا</strong> <span className="muted">{state.data ? `${formatNumber(count)} جهاز` : ''}</span>
      </summary>
      <Async state={state} rows={3} empty={() => !state.data} emptyText="تعذر تحميل بيانات الزوار.">
        {(data) => (
          <div className="stack">
            <p className="muted">
              من فتح التطبيق ووافق على الإشعارات ولم ينشئ حسابًا. يخرج من هذه القائمة فور تسجيله، ولا تصله رسائل الأعضاء.
            </p>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-start' }}>
              <Pill tone="muted">{`آيفون: ${formatNumber(data.byPlatform.ios)}`}</Pill>
              <Pill tone="muted">{`أندرويد: ${formatNumber(data.byPlatform.android)}`}</Pill>
              <Pill tone={data.joined ? 'ok' : 'muted'}>{`سجّلوا بعد الزيارة: ${formatNumber(data.joined)}`}</Pill>
            </div>
            {count === 0 ? <p className="muted">لا يوجد زوار بعد. يبدأ العدّ بعد نزول نسخة التطبيق الجديدة في المتاجر.</p> : null}

            <section className="card editor">
              <h3>إشعار الآن</h3>
              <TextFields value={message} onChange={(patch) => setMessage((current) => ({ ...current, ...patch }))} />
              <div className="row-actions">
                <button type="button" className="primary" disabled={busy || count === 0} onClick={() => void send()}>
                  {busy ? 'جارٍ الإرسال…' : 'إرسال إلى الزوار'}
                </button>
              </div>
            </section>

            {settings ? (
              <section className="card editor">
                <h3>التذكير التلقائي</h3>
                <p className="muted">ثلاث رسائل فقط لكل جهاز ثم يتوقف. لا يخرج شيء ليلًا (من 10 مساءً إلى 9 صباحًا بتوقيت الرياض).</p>
                <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: 8 }}>
                  <input type="checkbox" style={{ width: 'auto', margin: 0 }} checked={settings.enabled} onChange={(event) => setDraft({ ...settings, enabled: event.target.checked })} />
                  التذكير التلقائي مفعّل
                </label>
                {settings.messages.map((entry, index) => (
                  <div className="card editor" key={index} style={{ marginBottom: 8 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-start' }}>
                      <strong>{STEP_LABEL[index] ?? ''}</strong>
                      <Pill tone="muted">{`أُرسل: ${formatNumber(data.stats.sent[index] ?? 0)}`}</Pill>
                    </div>
                    <TextFields value={entry} onChange={(patch) => editStep(index, patch)} />
                  </div>
                ))}
                <div className="row-actions">
                  <button type="button" className="primary" disabled={busy || !draft} onClick={() => void save()}>
                    {busy ? 'جارٍ الحفظ…' : 'حفظ التذكير'}
                  </button>
                </div>
              </section>
            ) : null}
          </div>
        )}
      </Async>
    </details>
  );
}
