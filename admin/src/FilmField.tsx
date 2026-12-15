import { useEffect, useState } from 'react';

import { api, uploadFile } from './api';
import { DEFAULT_UPLOAD_CONFIG, fileProblem, typedFile } from './media';
import { messageOf, sessionOver, useShell } from './ui';

/** The Bunny video id of one of our film links; null for any other link. */
const streamIdOf = (url: string): string | null => /\/media\/stream\/([0-9a-f-]{36})\/playlist\.m3u8$/iu.exec(url)?.[1] ?? null;

/**
 * M364c (owner, 2026-12-15: «ارفع علي سيرفر مش يوتيوب و حط الصورة»): one club film field — upload a video file to the
 * club's video server, remove it, and give it the owner's own cover picture (M364). `save` stores the film link where
 * the caller keeps it (an empty string removes the film).
 */
export function FilmField({ title, hint, value, save }: { title: string; hint: string; value: string; save: (url: string) => Promise<void> }) {
  const { signOut, notify } = useShell();
  const [busy, setBusy] = useState<string | null>(null);
  const [cover, setCover] = useState<string | null>(null);
  const streamId = value ? streamIdOf(value) : null;

  useEffect(() => {
    let alive = true;
    if (!streamId) {
      setCover(null);
      return;
    }
    api
      .streamCovers()
      .then((loaded) => (alive ? setCover(loaded.covers[streamId]?.url ?? null) : undefined))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [streamId]);

  const run = async (label: string, work: () => Promise<void>, done: string) => {
    setBusy(label);
    try {
      await work();
      notify('ok', done);
    } catch (error) {
      if (sessionOver(error)) signOut();
      else notify('error', messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const pickFilm = (raw: File | undefined) => {
    if (!raw) return;
    const file = typedFile(raw);
    if (!file.type.startsWith('video/')) return notify('error', 'اختر ملف فيديو (MP4 أو MOV أو WebM).');
    void run(
      'جارٍ الرفع…',
      async () => {
        const uploaded = await uploadFile(file, (fraction) => setBusy(`${file.name} · ${Math.round(fraction * 100)}%`));
        setBusy('جارٍ الحفظ…');
        await save(uploaded.url);
      },
      'تم رفع الفيديو. يحتاج خادم الفيديو دقائق لتجهيزه، ثم يظهر في التطبيق.',
    );
  };

  const pickCover = (raw: File | undefined) => {
    if (!raw || !streamId) return;
    const file = typedFile(raw);
    if (!file.type.startsWith('image/')) return notify('error', 'اختر صورة (JPG أو PNG أو WebP).');
    const problem = fileProblem(file, DEFAULT_UPLOAD_CONFIG.images);
    if (problem) return notify('error', problem);
    void run(
      'جارٍ رفع الصورة…',
      async () => {
        const uploaded = await uploadFile(file);
        await api.setStreamCover(streamId, uploaded.url);
        setCover(uploaded.url);
      },
      'تم حفظ صورة الغلاف، وتظهر في التطبيق خلال دقائق.',
    );
  };

  return (
    <div className="sheet-block">
      <strong>{title}</strong>
      <span className="muted hint">{hint}</span>
      {value ? (
        <div className="stack">
          {streamId ? <img src={cover ?? value.replace(/\/playlist\.m3u8$/u, '/thumbnail.jpg')} alt="" style={{ maxWidth: 320, width: '100%', borderRadius: 12 }} /> : null}
          <a className="link" href={value} target="_blank" rel="noreferrer" dir="ltr">
            {value}
          </a>
        </div>
      ) : (
        <p className="muted hint">لا يوجد فيديو مرفوع.</p>
      )}
      {busy ? <p className="muted">{busy}</p> : null}
      <div className="actions">
        <label className="primary" style={{ cursor: busy ? 'default' : 'pointer' }}>
          {value ? 'استبدال الفيديو' : 'رفع ملف فيديو'}
          <input type="file" accept="video/*" hidden disabled={busy !== null} onChange={(event) => pickFilm(event.target.files?.[0] ?? undefined)} />
        </label>
        {streamId ? (
          <label style={{ cursor: busy ? 'default' : 'pointer' }}>
            {cover ? 'تغيير صورة الغلاف' : 'رفع صورة غلاف'}
            <input type="file" accept="image/*" hidden disabled={busy !== null} onChange={(event) => pickCover(event.target.files?.[0] ?? undefined)} />
          </label>
        ) : null}
        {streamId && cover ? (
          <button type="button" disabled={busy !== null} onClick={() => (window.confirm('حذف صورة الغلاف والعودة للقطة التلقائية؟') ? void run('جارٍ الحذف…', async () => { await api.removeStreamCover(streamId); setCover(null); }, 'تم حذف صورة الغلاف.') : undefined)}>
            حذف صورة الغلاف
          </button>
        ) : null}
        {value ? (
          <button type="button" disabled={busy !== null} onClick={() => (window.confirm('حذف هذا الفيديو؟') ? void run('جارٍ الحذف…', () => save(''), 'تم حذف الفيديو.') : undefined)}>
            حذف الفيديو
          </button>
        ) : null}
      </div>
    </div>
  );
}
