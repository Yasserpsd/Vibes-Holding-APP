import { useMemo, useRef, useState } from 'react';

import { api, uploadFile, type ImageSlot } from '../api';
import { formatNumber } from '../format';
import { Async, Chips, SectionHead, messageOf, sessionOver, useLoad, useShell } from '../ui';

type SlotLang = 'ar' | 'en';
/** M304: the periods of the taps beside each home banner — the same three the «الإحصائيات» page offers. */
type TapsRange = '30' | '90' | '180';
const TAPS_RANGES: { value: TapsRange; label: string }[] = [
  { value: '30', label: '30 يومًا' },
  { value: '90', label: '90 يومًا' },
  { value: '180', label: '180 يومًا' },
];
const HOME_SLIDE = 'home.slide.';

/**
 * M81 «صور التطبيق»: the owner's real photos, employed in context — each slot names where the photo
 * shows in the app (the HQ gallery, the top of a service page). Upload fills the slot, «إزالة» clears
 * it, and open apps see the change within seconds. Adding new slots stays code-side.
 *
 * M270: a slot whose pictures carry words (banners, service pages) takes a second, optional picture for the
 * English app. Left empty, the English app shows the slot's own picture.
 */
export function Images() {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.contentImages(), []);
  // M304: how many times each home banner was tapped in the app. A failed count never hides the editor.
  const [tapsRange, setTapsRange] = useState<TapsRange>('30');
  const taps = useLoad(() => api.bannerTaps(Number(tapsRange)), [tapsRange, state.data]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const fileRefs = useRef(new Map<string, HTMLInputElement>());
  // M351 (owner: «ارفع صورة عربي وصورة انجليزي»): every slot takes an English picture. A lettered slot shows its
  // English row at once; a photograph shows it once it has one or the owner asks for it, so the page stays short.
  const [openEnglish, setOpenEnglish] = useState<ReadonlySet<string>>(new Set());
  const showsEnglish = (slot: ImageSlot) => slot.bilingual || Boolean(slot.urlEn) || openEnglish.has(slot.key);

  function fail(failure: unknown) {
    if (sessionOver(failure)) signOut();
    notify('error', messageOf(failure));
  }

  const groups = useMemo(() => {
    const slots = state.data?.slots ?? [];
    const byGroup = new Map<string, ImageSlot[]>();
    for (const slot of slots) {
      const list = byGroup.get(slot.group) ?? [];
      list.push(slot);
      byGroup.set(slot.group, list);
    }
    return [...byGroup.entries()];
  }, [state.data]);

  const nameOf = (slot: ImageSlot, lang: SlotLang) => (lang === 'en' ? `${slot.label} (النسخة الإنجليزية)` : slot.label);

  async function pick(slot: ImageSlot, lang: SlotLang, file: File | undefined) {
    if (!file || busyKey) return;
    const busy = `${lang}:${slot.key}`;
    setBusyKey(busy);
    try {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== 'image') throw new Error('اختر صورة.');
      await api.saveContentImage(slot.key, uploaded.url, lang);
      notify('ok', `حُفظت «${nameOf(slot, lang)}». تصل للتطبيقات المفتوحة خلال ثوانٍ.`);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusyKey(null);
      const input = fileRefs.current.get(busy);
      if (input) input.value = '';
    }
  }

  async function clear(slot: ImageSlot, lang: SlotLang) {
    if (busyKey || !window.confirm(`إزالة صورة «${nameOf(slot, lang)}»؟`)) return;
    setBusyKey(`${lang}:${slot.key}`);
    try {
      await api.saveContentImage(slot.key, null, lang);
      notify('ok', `أُزيلت صورة «${nameOf(slot, lang)}».`);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusyKey(null);
    }
  }

  /** One picture of a slot: its preview, the upload and «إزالة». */
  function picture(slot: ImageSlot, lang: SlotLang) {
    const url = lang === 'en' ? slot.urlEn : slot.url;
    const busy = `${lang}:${slot.key}`;
    return (
      <div className="row-actions" style={{ alignItems: 'center', gap: 12 }}>
        {showsEnglish(slot) ? <span className="muted hint" style={{ minWidth: 92 }}>{lang === 'en' ? 'النسخة الإنجليزية' : 'النسخة العربية'}</span> : null}
        {url ? (
          <img src={url} alt="" style={{ width: 120, height: 68, objectFit: 'cover', borderRadius: 8 }} referrerPolicy="no-referrer" />
        ) : (
          <>
            {/* M351: the Arabic picture dimmed — what the English app shows while this one is empty. */}
            {lang === 'en' && slot.url ? <img src={slot.url} alt="" style={{ width: 120, height: 68, objectFit: 'cover', borderRadius: 8, opacity: 0.45 }} referrerPolicy="no-referrer" /> : null}
            <span className="muted hint">{lang === 'en' ? 'إن تُركت فارغة تظهر الصورة العربية نفسها' : 'بدون صورة بعد'}</span>
          </>
        )}
        <input
          ref={(element) => {
            if (element) fileRefs.current.set(busy, element);
          }}
          type="file"
          accept="image/*"
          disabled={busyKey !== null}
          onChange={(event) => void pick(slot, lang, event.target.files?.[0])}
        />
        {url ? (
          <button type="button" className="ghost" disabled={busyKey !== null} onClick={() => void clear(slot, lang)}>
            إزالة
          </button>
        ) : null}
        {busyKey === busy ? <span className="muted hint">جارٍ الحفظ…</span> : null}
      </div>
    );
  }

  return (
    <div className="stack">
      <SectionHead
        title="صور التطبيق"
        hint="صورك الحقيقية موظفة في مكانها: بنرات الرئيسية المتحركة، صور العضوية، معرض المقر، وصور كل خدمة. لكل صورة نسخة إنجليزية اختيارية: إن تُركت فارغة تظهر الصورة العربية نفسها."
        onReload={state.reload}
        busy={state.loading}
      />
      <Async state={state} rows={4} empty={() => (state.data?.slots.length ?? 0) === 0} emptyText="لا توجد خانات صور.">
        {() => (
          <>
            {groups.map(([group, slots]) => (
              <section className="card" key={group}>
                <h3>{group}</h3>
                {slots.some((slot) => slot.key.startsWith(HOME_SLIDE)) ? (
                  <>
                    <p className="muted hint">النقرات: عدد مرات الضغط على البنر في التطبيق خلال الفترة، من النسخة الجديدة من التطبيق فصاعدًا. البنر الذي تُستبدل صورته يبدأ عدّه من جديد.</p>
                    <Chips label="فترة النقرات" options={TAPS_RANGES} value={tapsRange} onChange={setTapsRange} />
                  </>
                ) : null}
                <ul className="list">
                  {slots.map((slot) => (
                    <li key={slot.key} className="value-row">
                      <div className="value-main">
                        <div className="row">
                          <strong>{slot.label}</strong>
                          <bdi dir="ltr" className="muted hint">{slot.key}</bdi>
                          {slot.key.startsWith(HOME_SLIDE) && (slot.url || slot.urlEn) && taps.data ? <span className="pill gold num">{`النقرات: ${formatNumber(taps.data.taps[slot.key] ?? 0)}`}</span> : null}
                        </div>
                        {picture(slot, 'ar')}
                        {showsEnglish(slot) ? (
                          picture(slot, 'en')
                        ) : (
                          <button type="button" className="link" onClick={() => setOpenEnglish((current) => new Set(current).add(slot.key))}>
                            إضافة نسخة إنجليزية
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}
      </Async>
    </div>
  );
}
