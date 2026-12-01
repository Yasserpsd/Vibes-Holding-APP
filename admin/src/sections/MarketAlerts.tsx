import { useState } from 'react';

import { api, type MarketAlertSettings } from '../api';
import { Async, Pill, messageOf, sessionOver, useLoad, useShell } from '../ui';

/**
 * M179 «تنبيهات الأسواق»: the advisor pushes when a quote moves sharply against the previous close. The owner sets
 * the on/off switch, the threshold per group, the daily cap per member and the quiet hours (Riyadh). The text uses
 * only the feed's numbers; the same member mute as the daily message applies; TASI always says it is 15 minutes late.
 * M316 (owner, 2026-12-01): the alert runs for GOLD ONLY — one threshold of its own, one push a day to everyone on
 * the day gold rises or falls that much. The other groups' thresholds are kept by the server and not shown here.
 */
export function MarketAlerts() {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.marketAlerts(), []);
  const [draft, setDraft] = useState<MarketAlertSettings | null>(null);
  const [busy, setBusy] = useState(false);

  function fail(failure: unknown) {
    if (sessionOver(failure)) signOut();
    notify('error', messageOf(failure));
  }

  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    try {
      await api.saveMarketAlerts(draft);
      notify('ok', 'حُفظت إعدادات تنبيه الذهب.');
      setDraft(null);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    if (busy) return;
    setBusy(true);
    try {
      const answer = await api.testMarketAlert();
      notify('ok', answer.sent ? 'أُرسل إشعار تجريبي لأجهزتك.' : 'لا يوجد جهاز مسجّل لحسابك لاستلام الإشعار.');
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h3>تنبيه الذهب لكل الأعضاء</h3>
      <Async state={state} rows={3} empty={() => !state.data} emptyText="تعذر تحميل الإعدادات.">
        {(data) => {
          const settings = draft ?? data.settings;
          const change = (patch: Partial<MarketAlertSettings>) => setDraft({ ...settings, ...patch });
          return (
            <>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {data.enabled ? <Pill tone="ok">الخدمة مفعّلة</Pill> : <Pill tone="muted">الخدمة موقوفة (MARKET_ALERTS=0)</Pill>}
                <Pill tone={data.sentToday.length ? 'gold' : 'muted'}>{`أُرسل اليوم: ${data.sentToday.length}`}</Pill>
              </div>
              <p className="muted">يراقب المستشار سعر الذهب كل يوم. في اليوم الذي يرتفع فيه الذهب أو ينخفض عن الإغلاق السابق بالنسبة أدناه أو أكثر، يصل كل الأعضاء إشعار واحد بالحركة والسعر. في الأيام الهادئة يصلهم سطر يومي واحد بسعر الذهب وحركته في الساعة المحددة أدناه (إشعار واحد عن الذهب في اليوم على الأكثر، ولا شيء في عطلة السوق).</p>
              <p className="muted">النص أرقام السوق الحقيقية فقط مع عبارة «للاطلاع فقط وليست توصية استثمارية». من أوقف رسائل المستشار لا يصله شيء.</p>
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" checked={settings.enabled} onChange={(event) => change({ enabled: event.target.checked })} />
                تشغيل تنبيه الذهب
              </label>
              <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                <label>
                  نسبة حركة الذهب التي تستحق التنبيه (%)
                  <input type="number" min={0.5} max={20} step={0.1} value={settings.goldPercent ?? 1} onChange={(event) => change({ goldPercent: Number(event.target.value) })} />
                </label>
                <label>
                  بداية ساعات الهدوء (الرياض)
                  <input type="number" min={0} max={23} value={settings.quietFrom} onChange={(event) => change({ quietFrom: Number(event.target.value) })} />
                </label>
                <label>
                  نهاية ساعات الهدوء
                  <input type="number" min={0} max={23} value={settings.quietTo} onChange={(event) => change({ quietTo: Number(event.target.value) })} />
                </label>
              </div>
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" checked={settings.goldDaily ?? true} onChange={(event) => change({ goldDaily: event.target.checked })} />
                سطر يومي عن الذهب في الأيام الهادئة
              </label>
              <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                <label>
                  ساعة السطر اليومي (الرياض)
                  <input type="number" min={0} max={23} value={settings.goldDailyHour ?? 17} onChange={(event) => change({ goldDailyHour: Number(event.target.value) })} />
                </label>
              </div>
              <div className="row-actions">
                <button type="button" className="primary" disabled={busy || !draft} onClick={() => void save()}>{busy ? 'جارٍ الحفظ…' : 'حفظ'}</button>
                <button type="button" className="ghost" disabled={busy || !draft} onClick={() => setDraft(null)}>تراجع</button>
                <button type="button" className="ghost" disabled={busy} onClick={() => void test()}>إرسال تجريبي لجهازي</button>
              </div>
              <h4>الذهب الآن</h4>
              <ul className="list">
                {data.watching.map((row) => (
                  <li key={row.key} className="value-row">
                    <div className="value-main">
                      <strong>{row.label}</strong>
                      <span className="muted">{` — الحد ${row.threshold}%${row.delayedMin ? ` · متأخر ${row.delayedMin} دقيقة` : ''}`}</span>
                    </div>
                    <Pill tone={row.crossed ? 'gold' : 'muted'}>{`${row.changePct > 0 ? '+' : ''}${row.changePct}%`}</Pill>
                    {data.sentToday.includes(row.key) ? <Pill tone="ok">أُرسل اليوم</Pill> : null}
                  </li>
                ))}
              </ul>
            </>
          );
        }}
      </Async>
    </section>
  );
}
