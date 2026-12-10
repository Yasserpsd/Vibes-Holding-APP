import { useRef, useState } from 'react';

import { api, uploadFile, type AgendaCancelled, type AgendaEvent, type AgendaEventInput, type AgendaGuest, type AgendaMode, type AgendaRegistration, type AgendaSeats, type AgendaWaiting } from '../api';
import { formatDateTime, formatNumber } from '../format';
import { Async, DataTable, MemberLink, messageOf, Pill, SectionHead, sessionOver, Sheet, useLoad, useShell } from '../ui';

/** M41 «أجندة النادي»: events across the whole year, their registrations, and the members' push reminder. */

const MODE_LABEL: Record<AgendaMode, string> = { hq: 'حضوري', online: 'أونلاين', both: 'حضوري وأونلاين' };
const EMPTY: AgendaEventInput = { title: '', blurb: '', date: '', time: '', endTime: '', place: 'مقر النادي بالرياض', onlineUrl: '', imageUrl: null, coverUrl: null, imageUrlEn: null, coverUrlEn: null, mode: 'both', feeSar: 0, originalFeeSar: 0, memberFeeSar: 0, interests: [], open: true, seats: 0, recordings: [], files: [] };
const BUNNY_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DAY_NAMES = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع'];

/** M107: the unified interests (mirrors server/src/interests/types.ts). */
const INTEREST_OPTIONS: { key: string; label: string }[] = [
  { key: 'startups', label: 'ريادة الأعمال والشركات الناشئة' },
  { key: 'tech', label: 'التقنية والذكاء الاصطناعي' },
  { key: 'invest', label: 'الاستثمار والتمويل والأسواق المالية' },
  { key: 'realestate', label: 'العقار والإنشاءات' },
  { key: 'trade', label: 'التجارة والتجزئة والتجارة الإلكترونية' },
  { key: 'industry', label: 'الصناعة واللوجستيات' },
  { key: 'tourism', label: 'السياحة والترفيه والرياضة' },
  { key: 'health_edu', label: 'الصحة والتعليم' },
  { key: 'energy', label: 'الطاقة والتعدين' },
];

export function Agenda() {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.agenda(), []);
  const [editor, setEditor] = useState<{ row: AgendaEvent | null; input: AgendaEventInput; english: { title: string; blurb: string; place: string } } | null>(null);
  const [rows, setRows] = useState<({ event: AgendaEvent } & AgendaSeats) | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<'imageUrl' | 'coverUrl' | 'imageUrlEn' | 'coverUrlEn' | 'recording' | 'file' | 'banner' | null>(null);
  const [recordingProgress, setRecordingProgress] = useState(0);
  const recordingRef = useRef<HTMLInputElement>(null);
  const fileUploadRef = useRef<HTMLInputElement>(null);
  const [bunnyLink, setBunnyLink] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const upcoming = state.data?.events.filter((event) => !pastOf(event)).length ?? 0;

  function fail(failure: unknown) {
    if (sessionOver(failure)) signOut();
    notify('error', messageOf(failure));
  }

  function pastOf(event: AgendaEvent): boolean {
    // M70: a multi-day workshop ends with its LAST day.
    return (event.dates?.at(-1) ?? event.date) < new Date().toISOString().slice(0, 10);
  }

  async function save() {
    if (!editor || busy) return;
    setBusy(true);
    try {
      // M43: the fields always travel when filled; the server keeps them auto while they match the stored English.
      const english = editor.english.title.trim() || editor.english.blurb.trim() || editor.english.place.trim() ? editor.english : null;
      // M70: in the editor `input.dates` holds the EXTRA days; the payload carries the full list
      // (first day included) — or [] so the server collapses the event back to a single day.
      const extra = (editor.input.dates ?? []).filter(Boolean);
      const payload = { ...editor.input, dates: extra.length ? [editor.input.date, ...extra] : [] };
      if (editor.row) await api.updateAgendaEvent(editor.row.id, { ...payload, english });
      else await api.createAgendaEvent({ ...payload, english });
      notify('ok', 'حُفظت الفعالية.');
      setEditor(null);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function remove(row: AgendaEvent) {
    if (!window.confirm(`حذف فعالية «${row.title}» وكل تسجيلاتها نهائيًا؟`)) return;
    setBusy(true);
    try {
      await api.deleteAgendaEvent(row.id);
      notify('ok', 'حُذفت الفعالية.');
      setEditor(null);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function push(row: AgendaEvent) {
    if (!window.confirm(`إرسال إشعار عن «${row.title}» لكل الأجهزة المسجلة؟`)) return;
    setBusy(true);
    try {
      const outcome = await api.notifyAgendaEvent(row.id);
      notify('ok', `أُرسل الإشعار إلى ${formatNumber(outcome.sent)} جهازًا.`);
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function openRegistrations(row: AgendaEvent) {
    try {
      const answer = await api.agendaRegistrations(row.id);
      setRows({ event: row, ...answer });
    } catch (failure) {
      fail(failure);
    }
  }

  // M294: the team removes a confirmed booking (the seat goes to the waiting line) or takes a name out of the line.
  async function removeBooking(row: AgendaRegistration) {
    if (!rows || busy) return;
    const paid = (row.amountSar ?? 0) > 0;
    const text = paid
      ? `إلغاء حجز «${row.name}»؟ دفع ${formatNumber(row.amountSar ?? 0)} ر.س، وإعادة المبلغ تتم خارج التطبيق. يصله إشعار، ويذهب مقعده لأول اسم في قائمة الانتظار.`
      : `إلغاء حجز «${row.name}»؟ يصله إشعار، ويذهب مقعده لأول اسم في قائمة الانتظار.`;
    if (!window.confirm(text)) return;
    setBusy(true);
    try {
      await api.removeAgendaRegistration(rows.event.id, row.id);
      notify('ok', 'أُلغي الحجز وأُخطر صاحبه.');
      await openRegistrations(rows.event);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  // M301: the team answers a member's guest request; the member is told by an app notification, the guest by nobody.
  async function decideGuest(row: AgendaGuest, approve: boolean) {
    if (!rows || busy) return;
    const text = approve
      ? `الموافقة على حضور الضيف «${row.name}» مع العضو «${row.hostName}»؟ يأخذ مقعدًا إن توفّر، وإلا ينتظر دوره بعد قائمة الانتظار.`
      : `الاعتذار عن استقبال الضيف «${row.name}»؟ يصل العضو «${row.hostName}» إشعار، وحجزه هو يبقى كما هو.`;
    if (!window.confirm(text)) return;
    setBusy(true);
    try {
      const answer = await api.decideAgendaGuest(rows.event.id, row.id, approve);
      notify('ok', !approve ? 'سُجّل الاعتذار وأُخطر العضو.' : answer.guest.state === 'waiting' ? 'تمت الموافقة، والضيف بانتظار مقعد. أُخطر العضو.' : 'تمت الموافقة وصدرت تذكرة الضيف. أُخطر العضو.');
      await openRegistrations(rows.event);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function removeWaiting(row: AgendaWaiting) {
    if (!rows || busy || !window.confirm(`إخراج «${row.name}» من قائمة الانتظار؟`)) return;
    setBusy(true);
    try {
      await api.removeAgendaWaiting(rows.event.id, row.id);
      notify('ok', 'خرج الاسم من قائمة الانتظار.');
      await openRegistrations(rows.event);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  const edit = (patch: Partial<AgendaEventInput>) => setEditor((current) => (current ? { ...current, input: { ...current.input, ...patch } } : current));

  // M77: the big event image — uploaded like the partners' logos, shown on top of the event page in the app.
  // M167: a second, square one for the cards outside the page (`coverUrl`); the app falls back to the hero without it.
  async function pickImage(file: File | undefined, field: 'imageUrl' | 'coverUrl' = 'imageUrl') {
    if (!file || !editor || uploading) return;
    setUploading(field);
    try {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== 'image') throw new Error('اختر صورة للفعالية.');
      edit({ [field]: uploaded.url });
    } catch (failure) {
      fail(failure);
    } finally {
      setUploading(null);
      const input = field === 'coverUrl' ? coverRef.current : fileRef.current;
      if (input) input.value = '';
    }
  }

  // M351: the English version of the card picture or the page picture; empty = the Arabic one is shown.
  async function pickEnglishImage(input: HTMLInputElement, field: 'imageUrlEn' | 'coverUrlEn') {
    const file = input.files?.[0];
    if (!file || !editor || uploading) return;
    setUploading(field);
    try {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== 'image') throw new Error('اختر صورة للفعالية.');
      edit({ [field]: uploaded.url });
    } catch (failure) {
      fail(failure);
    } finally {
      setUploading(null);
      input.value = '';
    }
  }

  /** M351: one English picture of the event — the uploaded one, or the Arabic one dimmed as what English readers see. */
  function englishPicture(field: 'imageUrlEn' | 'coverUrlEn', arabic: string | null | undefined, size: { width: number; height: number }) {
    if (!editor) return null;
    const own = editor.input[field] ?? null;
    const style = { ...size, objectFit: 'cover' as const, borderRadius: 8 };
    return (
      <>
        <div className="row-actions" style={{ alignItems: 'center' }}>
          {own ? <img src={own} alt="" style={style} referrerPolicy="no-referrer" /> : arabic ? <img src={arabic} alt="" style={{ ...style, opacity: 0.45 }} referrerPolicy="no-referrer" /> : null}
          {own ? <button type="button" className="ghost" onClick={() => edit({ [field]: null })}>إزالة الصورة الإنجليزية</button> : <span className="muted hint">إن تُركت فارغة تُعرض الصورة العربية نفسها.</span>}
        </div>
        <input type="file" accept="image/*" disabled={uploading !== null} onChange={(event) => void pickEnglishImage(event.currentTarget, field)} />
        {uploading === field ? <p className="muted">جارٍ رفع الصورة…</p> : null}
      </>
    );
  }

  // M191: a workshop recording goes straight to Bunny Stream (resumable, up to 4K); the app plays it for active members only.
  async function pickRecording(file: File | undefined) {
    if (!file || !editor || uploading) return;
    setUploading('recording');
    setRecordingProgress(0);
    try {
      const uploaded = await uploadFile(file, setRecordingProgress);
      if (uploaded.kind !== 'video' || !uploaded.key.startsWith('stream/')) throw new Error('خادم الفيديو غير مفعّل على هذا الخادم بعد.');
      addRecording(uploaded.key.slice('stream/'.length));
    } catch (failure) {
      fail(failure);
    } finally {
      setUploading(null);
      if (recordingRef.current) recordingRef.current.value = '';
    }
  }

  // M192 (owner: «اضيف بانر شيك … لكل حلقة … جنب بعض»): one banner per day, the tile members tap in the app.
  async function pickBanner(index: number, file: File | undefined) {
    if (!file || !editor || uploading) return;
    setUploading('banner');
    try {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== 'image') throw new Error('اختر صورة للبانر.');
      edit({ recordings: (editor.input.recordings ?? []).map((recording, at) => (at === index ? { ...recording, image: uploaded.url } : recording)) });
    } catch (failure) {
      fail(failure);
    } finally {
      setUploading(null);
    }
  }
  const dropBanner = (index: number) => edit({ recordings: (editor?.input.recordings ?? []).map((recording, at) => (at === index ? { ...recording, image: null } : recording)) });

  /** The next day's name for a new recording: «اليوم الأول»، «اليوم الثاني»… */
  function addRecording(videoId: string) {
    const recordings = editor?.input.recordings ?? [];
    if (recordings.some((recording) => recording.videoId === videoId)) return;
    const title = recordings.length < DAY_NAMES.length ? `اليوم ${DAY_NAMES[recordings.length]}` : `الجزء ${recordings.length + 1}`;
    edit({ recordings: [...recordings, { title, videoId }] });
  }

  // M192 (owner: «ارفع علي bunny مباشر واديله بس لينك»): any Bunny link or Video ID of the club's library; the server checks it on save.
  function addBunnyLink() {
    const videoId = BUNNY_ID.exec(bunnyLink)?.[0]?.toLowerCase();
    if (!videoId) {
      fail(new Error('الصق رابط الفيديو من Bunny أو رقمه (Video ID).'));
      return;
    }
    addRecording(videoId);
    setBunnyLink('');
  }

  // M192: the slides shown at the workshop — a PDF, members-only in the app.
  async function pickSlides(file: File | undefined) {
    if (!file || !editor || uploading) return;
    setUploading('file');
    try {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== 'document') throw new Error('اختر ملف PDF.');
      edit({ files: [...(editor.input.files ?? []), { title: file.name.replace(/\.pdf$/i, ''), url: uploaded.url }] });
    } catch (failure) {
      fail(failure);
    } finally {
      setUploading(null);
      if (fileUploadRef.current) fileUploadRef.current.value = '';
    }
  }

  const editFile = (index: number, title: string | null) =>
    edit({ files: (editor?.input.files ?? []).flatMap((file, at) => (at !== index ? [file] : title === null ? [] : [{ ...file, title }])) });

  const editRecording = (index: number, title: string | null) =>
    edit({ recordings: (editor?.input.recordings ?? []).flatMap((recording, at) => (at !== index ? [recording] : title === null ? [] : [{ ...recording, title }])) });

  return (
    <>
      <SectionHead title="أجندة النادي" hint={state.data ? `فعاليات قادمة: ${formatNumber(upcoming)}` : undefined} onReload={state.reload} busy={state.loading} />
      <p className="muted">
        أضف فعاليات السنة كلها من هنا: لكل فعالية سعر لغير الأعضاء وسعر للأعضاء (0 = ضمن العضوية)، والدفع داخل التطبيق ولا يتأكد
        التسجيل إلا بعد نجاح الدفع — ومن تريده أن يحضر بدون دفع أعطه كود خصم 100% من قسم «أكواد الخصم». بعد التأكيد يحصل العضو على
        تذكرة بباركود، ويصله تذكير قبل الفعالية بيوم. رابط الأونلاين لا يظهر إلا للمؤكدين، واختيار الاهتمامات يوجّه الإشعار لأصحابها.
      </p>
      <div className="row-actions" style={{ marginBottom: 12 }}>
        <button type="button" onClick={() => setEditor({ row: null, input: { ...EMPTY }, english: { title: '', blurb: '', place: '' } })}>+ فعالية جديدة</button>
      </div>
      <Async state={state} rows={5} empty={() => (state.data?.events.length ?? 0) === 0} emptyText="لا توجد فعاليات بعد — أضف أول فعالية.">
        {(data) => (
          <DataTable<AgendaEvent>
            caption="فعاليات أجندة النادي"
            rows={data.events}
            rowKey={(row) => row.id}
            columns={[
              {
                key: 'when',
                label: 'الموعد',
                cell: (row) => (
                  <>
                    <bdi dir="ltr" className="num">{`${row.date}${row.time ? ` ${row.time}` : ''}`}</bdi>
                    {row.dates && row.dates.length > 1 ? <> <Pill tone="ok">{`${formatNumber(row.dates.length)} أيام`}</Pill></> : null}
                  </>
                ),
              },
              { key: 'title', label: 'الفعالية', cell: (row) => row.title },
              { key: 'mode', label: 'الحضور', cell: (row) => MODE_LABEL[row.mode] },
              {
                key: 'fee',
                label: 'الرسوم (غير العضو / العضو)',
                cell: (row) =>
                  `${row.feeSar > 0 ? `${formatNumber(row.feeSar)} ر.س` : 'بدون رسوم'} / ${(row.memberFeeSar ?? 0) > 0 ? `${formatNumber(row.memberFeeSar ?? 0)} ر.س` : 'ضمن العضوية'}`,
              },
              {
                key: 'counts',
                label: 'المسجّلون',
                cell: (row) => (
                  <button type="button" className="link" onClick={() => void openRegistrations(row)}>
                    {`${formatNumber(row.counts.confirmed)} مؤكد (${formatNumber(row.counts.hq)} حضوري · ${formatNumber(row.counts.online)} أونلاين)${row.counts.awaitingPayment ? ` · ${formatNumber(row.counts.awaitingPayment)} لم يدفع` : ''}`}
                    {(row.seats ?? 0) > 0 && row.mode !== 'online' ? <span>{` · المقاعد ${formatNumber(row.seats ?? 0)}`}</span> : null}
                    {row.counts.waiting ? <span>{` · ${formatNumber(row.counts.waiting)} في الانتظار`}</span> : null}
                    {row.counts.guestRequests ? <span>{` · ${formatNumber(row.counts.guestRequests)} طلب ضيف`}</span> : null}
                  </button>
                ),
              },
              {
                key: 'state',
                label: 'الحالة',
                cell: (row) => (pastOf(row) ? <Pill tone="muted">انتهت</Pill> : row.open ? <Pill tone="ok">التسجيل مفتوح</Pill> : <Pill tone="muted">مغلقة</Pill>),
              },
              {
                key: 'actions',
                label: '',
                cell: (row) => (
                  <span className="row-actions">
                    <button type="button" onClick={() => setEditor({ row, input: { title: row.title, blurb: row.blurb, date: row.date, dates: row.dates?.slice(1) ?? [], time: row.time, endTime: row.endTime, place: row.place, onlineUrl: row.onlineUrl, imageUrl: row.imageUrl ?? null, coverUrl: row.coverUrl ?? null, imageUrlEn: row.imageUrlEn ?? null, coverUrlEn: row.coverUrlEn ?? null, mode: row.mode, feeSar: row.feeSar, originalFeeSar: row.originalFeeSar ?? 0, memberFeeSar: row.memberFeeSar ?? 0, interests: row.interests ?? [], open: row.open, seats: row.seats ?? 0, recordings: row.recordings ?? [], files: row.files ?? [] }, english: { title: row.en?.title ?? '', blurb: row.en?.blurb ?? '', place: row.en?.place ?? '' } })}>تعديل</button>
                    <button type="button" disabled={busy} onClick={() => void push(row)}>إشعار</button>
                  </span>
                ),
              },
            ]}
          />
        )}
      </Async>

      {editor ? (
        <Sheet title={editor.row ? `تعديل «${editor.row.title}»` : 'فعالية جديدة'} onClose={() => setEditor(null)}>
          <form className="card editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <label>
              اسم الفعالية
              <input value={editor.input.title} maxLength={140} onChange={(event) => edit({ title: event.target.value })} required />
            </label>
            <label>
              وصف قصير
              <textarea rows={3} maxLength={1000} value={editor.input.blurb} onChange={(event) => edit({ blurb: event.target.value })} />
            </label>
            <label>
              اليوم{(editor.input.dates ?? []).length ? ' الأول' : ''}
              <input type="date" value={editor.input.date} onChange={(event) => edit({ date: event.target.value })} required />
            </label>
            <fieldset>
              <legend>ورشة على عدة أيام؟ أضف باقي الأيام — اختر الأيام اللي تناسبك (نفس الوقت كل يوم)</legend>
              {(editor.input.dates ?? []).map((day, index) => (
                <label key={index} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <input type="date" value={day} onChange={(event) => edit({ dates: (editor.input.dates ?? []).map((entry, at) => (at === index ? event.target.value : entry)) })} />
                  <button type="button" className="ghost" onClick={() => edit({ dates: (editor.input.dates ?? []).filter((_entry, at) => at !== index) })}>حذف اليوم</button>
                </label>
              ))}
              <div className="row-actions">
                <button type="button" onClick={() => edit({ dates: [...(editor.input.dates ?? []), ''] })} disabled={(editor.input.dates ?? []).length >= 13}>+ يوم إضافي</button>
              </div>
            </fieldset>
            <label>
              من الساعة (اختياري)
              <input type="time" value={editor.input.time} onChange={(event) => edit({ time: event.target.value })} />
            </label>
            <label>
              إلى الساعة (اختياري)
              <input type="time" value={editor.input.endTime} onChange={(event) => edit({ endTime: event.target.value })} />
            </label>
            <label>
              طريقة الحضور
              <select value={editor.input.mode} onChange={(event) => edit({ mode: event.target.value as AgendaMode })}>
                <option value="both">حضوري وأونلاين</option>
                <option value="hq">حضوري فقط</option>
                <option value="online">أونلاين فقط</option>
              </select>
            </label>
            {editor.input.mode !== 'online' ? (
              <label>
                عدد المقاعد الحضورية (0 = بدون حد)
                <input type="number" min={0} max={100000} value={editor.input.seats ?? 0} onChange={(event) => edit({ seats: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })} />
                <span className="muted hint">عند اكتمال المقاعد يظهر في التطبيق «انضم لقائمة الانتظار»، وأي مقعد يفرغ يُعرض على أول اسم في القائمة ويُحجز له 12 ساعة.</span>
              </label>
            ) : null}
            <label>
              المكان (للحضوري)
              <input value={editor.input.place} maxLength={200} onChange={(event) => edit({ place: event.target.value })} />
            </label>
            <label>
              رابط الأونلاين (يظهر للمسجّلين المؤكدين فقط)
              <input dir="ltr" value={editor.input.onlineUrl} maxLength={300} onChange={(event) => edit({ onlineUrl: event.target.value })} placeholder="https://…" />
            </label>
            <fieldset>
              <legend>صورة الكرت (مربعة 1:1) — تظهر برا: في الرئيسية وقائمة الأجندة والإشعارات</legend>
              {editor.input.coverUrl ? (
                <div className="row-actions" style={{ alignItems: 'center' }}>
                  <img src={editor.input.coverUrl} alt="" style={{ width: 80, height: 80, objectFit: 'cover', borderRadius: 8 }} referrerPolicy="no-referrer" />
                  <button type="button" className="ghost" onClick={() => edit({ coverUrl: null })}>إزالة الصورة</button>
                </div>
              ) : (
                <p className="muted">بدون صورة مربعة، الكروت تعرض صورة الصفحة العرضية.</p>
              )}
              <input ref={coverRef} type="file" accept="image/*" disabled={uploading !== null} onChange={(event) => void pickImage(event.target.files?.[0], 'coverUrl')} />
              {uploading === 'coverUrl' ? <p className="muted">جارٍ رفع الصورة…</p> : null}
            </fieldset>
            <fieldset>
              <legend>صورة الصفحة (عرضية 16:9) — تظهر جوا: كبيرة أعلى صفحة الفعالية في التطبيق</legend>
              {editor.input.imageUrl ? (
                <div className="row-actions" style={{ alignItems: 'center' }}>
                  <img src={editor.input.imageUrl} alt="" style={{ width: 120, height: 68, objectFit: 'cover', borderRadius: 8 }} referrerPolicy="no-referrer" />
                  <button type="button" className="ghost" onClick={() => edit({ imageUrl: null })}>إزالة الصورة</button>
                </div>
              ) : null}
              <input ref={fileRef} type="file" accept="image/*" disabled={uploading !== null} onChange={(event) => void pickImage(event.target.files?.[0])} />
              {uploading === 'imageUrl' ? <p className="muted">جارٍ رفع الصورة…</p> : null}
            </fieldset>
            <fieldset>
              <legend>تسجيلات الورشة — حصرية لأعضاء العضوية السنوية (فيديو لكل يوم، بجودة حتى 4K)</legend>
              {(editor.input.recordings ?? []).map((recording, index) => (
                <div key={recording.videoId} className="row-actions">
                  {recording.image ? <img src={recording.image} alt="" style={{ width: 45, height: 60, objectFit: 'cover', borderRadius: 6 }} referrerPolicy="no-referrer" /> : null}
                  <input value={recording.title} maxLength={120} onChange={(event) => editRecording(index, event.target.value)} aria-label="عنوان التسجيل" />
                  <label className="ghost" style={{ cursor: uploading ? 'default' : 'pointer', whiteSpace: 'nowrap' }}>
                    {recording.image ? 'تغيير البانر' : 'إضافة بانر'}
                    <input type="file" accept="image/*" hidden disabled={uploading !== null} onChange={(event) => void pickBanner(index, event.target.files?.[0])} />
                  </label>
                  {recording.image ? <button type="button" className="ghost" onClick={() => dropBanner(index)}>حذف البانر</button> : null}
                  <button type="button" className="ghost" onClick={() => editRecording(index, null)}>إزالة</button>
                </div>
              ))}
              <p className="muted">البانر يظهر للجميع في صفحة الورشة، والأيام جنب بعض (يُفضَّل طوليًا 3:4، مثل 900×1200). بدون بانر تظهر لقطة من الفيديو.</p>
              {uploading === 'banner' ? <p className="muted">جارٍ رفع البانر…</p> : null}
              <input ref={recordingRef} type="file" accept="video/*" disabled={uploading !== null} onChange={(event) => void pickRecording(event.target.files?.[0])} />
              {uploading === 'recording' ? <p className="muted">جارٍ رفع الفيديو… {Math.round(recordingProgress * 100)}% — لا تغلق الصفحة</p> : null}
              <div className="row-actions">
                <input value={bunnyLink} onChange={(event) => setBunnyLink(event.target.value)} placeholder="أو الصق رابط الفيديو من Bunny (أو Video ID)" dir="ltr" aria-label="رابط الفيديو من Bunny" />
                <button type="button" disabled={!bunnyLink.trim()} onClick={addBunnyLink}>إضافة من Bunny</button>
              </div>
              <p className="muted hint">بعد اكتمال الرفع انتظر دقائق حتى يجهز الفيديو ثم اضغط «حفظ». غير الأعضاء يرون عناوين التسجيلات مع دعوة للاشتراك فقط.</p>
            </fieldset>
            <fieldset>
              <legend>ملفات العرض (PDF) — حصرية لأعضاء العضوية السنوية</legend>
              {(editor.input.files ?? []).map((file, index) => (
                <div key={file.url} className="row-actions">
                  <input value={file.title} maxLength={120} onChange={(event) => editFile(index, event.target.value)} aria-label="عنوان الملف" />
                  <button type="button" className="ghost" onClick={() => editFile(index, null)}>إزالة</button>
                </div>
              ))}
              <input ref={fileUploadRef} type="file" accept="application/pdf" disabled={uploading !== null} onChange={(event) => void pickSlides(event.target.files?.[0])} />
              {uploading === 'file' ? <p className="muted">جارٍ رفع الملف…</p> : null}
            </fieldset>
            <label>
              سعر غير الأعضاء بالريال (0 = بدون رسوم للجميع)
              <input type="number" min={0} max={100000} value={editor.input.feeSar} onChange={(event) => edit({ feeSar: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })} />
            </label>
            <label>
              السعر الأصلي قبل دعم النادي بالريال (0 = لا يظهر؛ يظهر مشطوبًا مع نسبة الخصم)
              <input type="number" min={0} max={100000} value={editor.input.originalFeeSar ?? 0} onChange={(event) => edit({ originalFeeSar: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })} />
            </label>
            <label>
              سعر الأعضاء بالريال (0 = ضمن العضوية بدون رسوم إضافية)
              <input type="number" min={0} max={100000} value={editor.input.memberFeeSar ?? 0} onChange={(event) => edit({ memberFeeSar: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })} />
            </label>
            <fieldset>
              <legend>الاهتمامات المناسبة — الإشعار يصل لمن اختاروها (ولمن لم يحدد اهتماماته)</legend>
              {INTEREST_OPTIONS.map((option) => (
                <label key={option.key} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={(editor.input.interests ?? []).includes(option.key)}
                    onChange={(event) =>
                      edit({
                        interests: event.target.checked
                          ? [...(editor.input.interests ?? []), option.key]
                          : (editor.input.interests ?? []).filter((key) => key !== option.key),
                      })
                    }
                  />
                  {option.label}
                </label>
              ))}
            </fieldset>
            <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8, display: 'flex' }}>
              <input type="checkbox" checked={editor.input.open} onChange={(event) => edit({ open: event.target.checked })} /> التسجيل مفتوح
            </label>
            <fieldset>
              <legend>الإنجليزية — تُكتب تلقائيًا عند الحفظ، وتعديلك لها يثبّتها</legend>
              <label>
                الاسم بالإنجليزية
                <input dir="ltr" value={editor.english.title} maxLength={140} onChange={(event) => setEditor({ ...editor, english: { ...editor.english, title: event.target.value } })} placeholder={editor.row?.en ? '' : 'تُترجم تلقائيًا عند الحفظ'} />
              </label>
              <label>
                الوصف بالإنجليزية
                <textarea dir="ltr" rows={3} maxLength={1000} value={editor.english.blurb} onChange={(event) => setEditor({ ...editor, english: { ...editor.english, blurb: event.target.value } })} placeholder={editor.row?.en ? '' : 'تُترجم تلقائيًا عند الحفظ'} />
              </label>
              <label>
                المكان بالإنجليزية
                <input dir="ltr" value={editor.english.place} maxLength={200} onChange={(event) => setEditor({ ...editor, english: { ...editor.english, place: event.target.value } })} />
              </label>
              <div className="en-media">
                <div className="en-pic square">
                  <strong>صورة الكرت الإنجليزية (مربعة 1:1)</strong>
                  {/* What stands on an English card while this is empty: the English page picture if there is one, else the Arabic card picture. */}
                  {englishPicture('coverUrlEn', editor.input.imageUrlEn || editor.input.coverUrl || editor.input.imageUrl, { width: 80, height: 80 })}
                </div>
                <div className="en-pic">
                  <strong>صورة الصفحة الإنجليزية (عرضية 16:9)</strong>
                  {englishPicture('imageUrlEn', editor.input.imageUrl, { width: 120, height: 68 })}
                </div>
              </div>
            </fieldset>
            <div className="row-actions">
              <button type="submit" disabled={busy || uploading !== null}>{busy ? 'جارٍ الحفظ…' : 'حفظ'}</button>
              {editor.row ? <button type="button" className="ghost" disabled={busy} onClick={() => void remove(editor.row as AgendaEvent)}>حذف</button> : null}
            </div>
          </form>
        </Sheet>
      ) : null}

      {rows ? (
        <Sheet title={`مسجّلو «${rows.event.title}»`} onClose={() => setRows(null)}>
          {rows.seats && rows.seats.limit > 0 ? (
            <p className="muted">{`المقاعد الحضورية: ${formatNumber(rows.seats.taken)} من ${formatNumber(rows.seats.limit)} (المؤكدون، ومن يدفع الآن، والمقاعد المحجوزة لقائمة الانتظار).`}</p>
          ) : null}
          {/* M301: the guests who hold a seat count among the seats taken; the question's answers are two read-only figures. */}
          {rows.seats && rows.seats.limit > 0 && rows.guests?.some((guest) => guest.state === 'approved') ? (
            <p className="muted">{`من المقاعد المحجوزة ${formatNumber(rows.guests.filter((guest) => guest.state === 'approved').length)} لضيوف الأعضاء.`}</p>
          ) : null}
          {rows.feedback && rows.feedback.asked > 0 ? (
            <p className="muted">
              {`سؤال ما بعد الحضور (سُئل ${formatNumber(rows.feedback.asked)} ممن حضروا):`} <Pill tone="ok">{`راضٍ ${formatNumber(rows.feedback.happy)}`}</Pill> <Pill tone="muted">{`غير راضٍ ${formatNumber(rows.feedback.unhappy)}`}</Pill>
            </p>
          ) : null}
          {rows.registrations.length === 0 ? (
            <p className="state-card empty">لا توجد تسجيلات بعد.</p>
          ) : (
            <DataTable<AgendaRegistration>
              caption="التسجيلات"
              rows={rows.registrations}
              rowKey={(row) => row.id}
              columns={[
                { key: 'who', label: 'الاسم', cell: (row) => <MemberLink id={row.contactId} name={row.name || row.email} /> },
                { key: 'attend', label: 'الحضور', cell: (row) => (row.attendance === 'hq' ? 'حضوري' : 'أونلاين') },
                {
                  key: 'paid',
                  label: 'الحالة',
                  cell: (row) =>
                    row.paid ? (
                      <Pill tone="ok">{(row.amountSar ?? 0) > 0 ? `مؤكد — دفع ${formatNumber(row.amountSar ?? 0)} ر.س` : row.discountCode ? 'مؤكد — كود خصم' : row.member ? 'عضو — ضمن العضوية' : 'مؤكد'}</Pill>
                    ) : (
                      <Pill tone="muted">لم يكتمل الدفع</Pill>
                    ),
                },
                // M301: the door verified his ticket.
                { key: 'attended', label: 'حضر', cell: (row) => (row.attendedAt ? formatDateTime(row.attendedAt) : '—') },
                { key: 'code', label: 'الكود', cell: (row) => (row.discountCode ? <bdi dir="ltr" className="num">{row.discountCode}</bdi> : '—') },
                { key: 'phone', label: 'الجوال', cell: (row) => (row.phone ? <bdi dir="ltr" className="num">{row.phone}</bdi> : '—') },
                { key: 'at', label: 'سجّل', cell: (row) => formatDateTime(row.createdAt) },
                {
                  key: 'remove',
                  label: '',
                  cell: (row) => (row.paid ? <button type="button" className="danger" disabled={busy} onClick={() => void removeBooking(row)}>إلغاء الحجز</button> : null),
                },
              ]}
            />
          )}
          {rows.guests?.length ? (
            <>
              <h3>طلبات الضيوف</h3>
              <p className="muted">ضيف واحد لكل عضو له حجز حضوري مؤكد. الموافقة تمنح الضيف مقعدًا وتذكرة يحملها العضو بجانب تذكرته، والضيف نفسه لا يصله أي إشعار من التطبيق.</p>
              <DataTable<AgendaGuest>
                caption="طلبات الضيوف"
                rows={rows.guests}
                rowKey={(row) => row.id}
                columns={[
                  { key: 'guest', label: 'الضيف', cell: (row) => row.name },
                  { key: 'phone', label: 'جوال الضيف', cell: (row) => <bdi dir="ltr" className="num">{row.phone}</bdi> },
                  { key: 'host', label: 'صاحب الدعوة', cell: (row) => <MemberLink id={row.hostId} name={row.hostName} /> },
                  {
                    key: 'state',
                    label: 'الحالة',
                    cell: (row) =>
                      row.state === 'pending' ? (
                        <Pill tone="gold">بانتظار القرار</Pill>
                      ) : row.state === 'waiting' ? (
                        <Pill tone="gold">موافَق عليه — بانتظار مقعد</Pill>
                      ) : row.state === 'approved' ? (
                        <Pill tone="ok">{row.attendedAt ? 'يحمل تذكرة ضيف — حضر' : 'يحمل تذكرة ضيف'}</Pill>
                      ) : row.state === 'declined' ? (
                        <Pill tone="muted">اعتُذر عنه</Pill>
                      ) : (
                        <Pill tone="muted">{row.cancelledBy === 'booking' ? 'أُلغي مع حجز العضو' : 'ألغاه العضو'}</Pill>
                      ),
                  },
                  { key: 'at', label: 'طُلب', cell: (row) => formatDateTime(row.createdAt) },
                  {
                    key: 'decide',
                    label: '',
                    cell: (row) =>
                      row.state === 'pending' ? (
                        <span className="row-actions">
                          <button type="button" disabled={busy} onClick={() => void decideGuest(row, true)}>موافقة</button>
                          <button type="button" className="ghost" disabled={busy} onClick={() => void decideGuest(row, false)}>اعتذار</button>
                        </span>
                      ) : row.state === 'waiting' || row.state === 'approved' ? (
                        <button type="button" className="ghost" disabled={busy} onClick={() => void decideGuest(row, false)}>سحب الموافقة</button>
                      ) : row.state === 'declined' ? (
                        <button type="button" className="ghost" disabled={busy} onClick={() => void decideGuest(row, true)}>موافقة</button>
                      ) : null,
                  },
                ]}
              />
            </>
          ) : null}
          {rows.waitlist?.length ? (
            <>
              <h3>قائمة الانتظار</h3>
              <DataTable<AgendaWaiting>
                caption="قائمة الانتظار"
                rows={rows.waitlist}
                rowKey={(row) => row.id}
                columns={[
                  {
                    key: 'place',
                    label: 'الترتيب',
                    cell: (row) => (row.state === 'offered' ? <Pill tone="gold">{`مقعد محجوز له حتى ${formatDateTime(row.holdUntil ?? '')}`}</Pill> : formatNumber(row.place)),
                  },
                  { key: 'who', label: 'الاسم', cell: (row) => <MemberLink id={row.contactId} name={row.name || row.email} /> },
                  { key: 'phone', label: 'الجوال', cell: (row) => (row.phone ? <bdi dir="ltr" className="num">{row.phone}</bdi> : '—') },
                  { key: 'at', label: 'انضم', cell: (row) => formatDateTime(row.createdAt) },
                  { key: 'remove', label: '', cell: (row) => <button type="button" className="ghost" disabled={busy} onClick={() => void removeWaiting(row)}>إخراج من القائمة</button> },
                ]}
              />
            </>
          ) : null}
          {rows.cancelled?.length ? (
            <>
              <h3>حجوزات ملغاة</h3>
              <DataTable<AgendaCancelled>
                caption="حجوزات ملغاة"
                rows={rows.cancelled}
                rowKey={(row) => `${row.id}-${row.cancelledAt}`}
                columns={[
                  { key: 'who', label: 'الاسم', cell: (row) => <MemberLink id={row.contactId} name={row.name || row.email} /> },
                  { key: 'by', label: 'من ألغى', cell: (row) => (row.cancelledBy === 'team' ? 'الإدارة' : 'العضو نفسه') },
                  { key: 'paid', label: 'المدفوع', cell: (row) => ((row.amountSar ?? 0) > 0 ? `${formatNumber(row.amountSar ?? 0)} ر.س` : 'لم يدفع شيئًا') },
                  { key: 'at', label: 'أُلغي', cell: (row) => formatDateTime(row.cancelledAt) },
                ]}
              />
            </>
          ) : null}
        </Sheet>
      ) : null}
    </>
  );
}
