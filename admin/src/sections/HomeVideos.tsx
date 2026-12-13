import { useEffect, useState } from 'react';

import { api, uploadFile, type UploadConfig } from '../api';
import { DEFAULT_UPLOAD_CONFIG, fileProblem, typedFile } from '../media';
import type { ContentValue } from '../types';
import { Async, messageOf, SectionHead, sessionOver, useLoad, useShell } from '../ui';

/**
 * M362 (owner, 2026-12-14: «اي رائد أعمال… يلاقي في وشه الفيديوهات دي بدل الصورة… تبقي ثابتة طول الوقت فوق», then
 * «اقدر اغير من داشبورد فيديو المحايدين و فيديو المستثمرين… ولو شلت الفيديو خالص ترجع الصور اللي فوق زي ما هي… سيكشن
 * جديد»): the film at the top of each persona's home. One row per persona, an Arabic film and its English twin (empty
 * English = the English app plays the Arabic film). Saved through «القيم والأسعار»'s own value route: the home block's
 * `personas.<persona>.videoUrl`, so the two places always show the same value.
 */
const PERSONAS: { key: string; label: string }[] = [
  { key: 'entrepreneur', label: 'رواد الأعمال' },
  { key: 'neutral', label: 'المحايدون' },
  { key: 'investor', label: 'المستثمرون' },
];
const pathOf = (persona: string) => `personas.${persona}.videoUrl`;

/** Bunny's own still for a streamed film; null for any other link. */
const thumbOf = (url: string): string | null => (/\/playlist\.m3u8(\?.*)?$/u.test(url) ? url.replace(/\/playlist\.m3u8(\?.*)?$/u, '/thumbnail.jpg') : null);

export function HomeVideos() {
  const state = useLoad(() => api.contentValues(), []);
  const [config, setConfig] = useState<UploadConfig>(DEFAULT_UPLOAD_CONFIG);
  useEffect(() => {
    let alive = true;
    api.uploadsConfig().then((loaded) => (alive ? setConfig(loaded) : undefined)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="stack">
      <SectionHead
        title="فيديو أعلى الرئيسية"
        hint="فيديو ثابت أعلى الصفحة الرئيسية لكل فئة، مكان الصور. يشغّله العضو بضغطة داخل الصفحة. إذا حذفت الفيديو عادت الصور كما كانت. التطبيق الإنجليزي يعرض الفيديو الإنجليزي، وإن تركته فارغًا عرض الفيديو العربي."
        onReload={state.reload}
        busy={state.loading}
      />
      <Async state={state}>
        {(data) => (
          <div className="stack">
            {PERSONAS.map((persona) => {
              const item = data.items.find((entry) => entry.block === 'home' && entry.path === pathOf(persona.key));
              return item ? (
                <PersonaVideo key={persona.key} label={persona.label} item={item} config={config} onSaved={state.reload} />
              ) : (
                <div key={persona.key} className="card">
                  <h3>{persona.label}</h3>
                  <p className="muted hint">هذه الخانة لم تصل من الخادم بعد: حدّث الصفحة بعد تحديث الخادم.</p>
                </div>
              );
            })}
          </div>
        )}
      </Async>
    </div>
  );
}

function PersonaVideo({ label, item, config, onSaved }: { label: string; item: ContentValue; config: UploadConfig; onSaved: () => void }) {
  return (
    <div className="card">
      <h3>{label}</h3>
      <div className="stack">
        <VideoSlot title="الفيديو العربي" item={item} lang="ar" value={String(item.value ?? '')} config={config} onSaved={onSaved} />
        <VideoSlot title="الفيديو الإنجليزي" item={item} lang="en" value={item.en ?? ''} config={config} onSaved={onSaved} />
      </div>
    </div>
  );
}

function VideoSlot({ title, item, lang, value, config, onSaved }: { title: string; item: ContentValue; lang: 'ar' | 'en'; value: string; config: UploadConfig; onSaved: () => void }) {
  const { signOut, notify } = useShell();
  const [busy, setBusy] = useState<string | null>(null);
  const [link, setLink] = useState('');

  const save = async (next: string) => {
    setBusy('جارٍ الحفظ…');
    try {
      await api.saveContentValue({ block: item.block, path: item.path, value: next, ...(lang === 'en' ? { lang: 'en' as const } : {}) });
      notify('ok', next ? 'تم حفظ الفيديو، ويظهر في التطبيق خلال دقائق.' : 'تم حذف الفيديو، وعادت الصور في التطبيق.');
      setLink('');
      onSaved();
    } catch (error) {
      if (sessionOver(error)) signOut();
      else notify('error', messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const pick = async (raw: File | undefined) => {
    if (!raw) return;
    const file = typedFile(raw);
    if (!file.type.startsWith('video/')) {
      notify('error', 'اختر ملف فيديو (MP4 أو MOV أو WebM).');
      return;
    }
    const problem = fileProblem(file, config.videos);
    if (problem) {
      notify('error', problem);
      return;
    }
    try {
      const uploaded = await uploadFile(file, (fraction) => setBusy(`${file.name} · ${Math.round(fraction * 100)}%`));
      await save(uploaded.url);
    } catch (error) {
      setBusy(null);
      if (sessionOver(error)) signOut();
      else notify('error', messageOf(error));
    }
  };

  const thumb = value ? thumbOf(value) : null;
  return (
    <div className="sheet-block">
      <strong>{title}</strong>
      {value ? (
        <div className="stack">
          {thumb ? <img src={thumb} alt="" style={{ maxWidth: 320, width: '100%', borderRadius: 12 }} /> : null}
          <a className="link" href={value} target="_blank" rel="noreferrer">
            {value}
          </a>
        </div>
      ) : (
        <p className="muted hint">{lang === 'en' ? 'لا يوجد فيديو إنجليزي: التطبيق الإنجليزي يعرض الفيديو العربي.' : 'لا يوجد فيديو: تظهر الصور أعلى الرئيسية.'}</p>
      )}
      {busy ? <p className="muted">{busy}</p> : null}
      <div className="actions">
        <label className="primary" style={{ cursor: busy ? 'default' : 'pointer' }}>
          {value ? 'استبدال برفع ملف' : 'رفع ملف فيديو'}
          <input type="file" accept="video/*" hidden disabled={busy !== null} onChange={(event) => void pick(event.target.files?.[0] ?? undefined)} />
        </label>
        {value ? (
          <button type="button" disabled={busy !== null} onClick={() => (window.confirm('حذف هذا الفيديو؟') ? void save('') : undefined)}>
            حذف الفيديو
          </button>
        ) : null}
      </div>
      <div className="actions">
        <input type="url" dir="ltr" placeholder="أو الصق رابط فيديو (يوتيوب أو رابط مباشر)" value={link} onChange={(event) => setLink(event.target.value)} disabled={busy !== null} />
        <button type="button" disabled={busy !== null || !link.trim()} onClick={() => void save(link.trim())}>
          حفظ الرابط
        </button>
      </div>
    </div>
  );
}
