import { useEffect, useRef, useState } from 'react';

import { api, type AdminBrief, type AdminBriefInput, type AdminBriefLang, type AdminProject, type AdminProjectInput, type AdminProjectRow, type AdminProjectState, type AdminProjectsPage, type ProjectTerm, type ProjectTermOption } from '../api';
import { formatDateTime, formatNumber, formatProjects } from '../format';
import { tx } from '../i18n';
import { ProjectsFollowUp } from './ProjectsFollowUp';
import { Chips, DataTable, ErrorCard, messageOf, Pager, Pill, SearchBox, SectionHead, sessionOver, Sheet, Skeleton, useDebounced, useLoad, useShell } from '../ui';

/**
 * M340 «بنك المشاريع» (owner, 2026-12-08: «تحكم كامل في اي مشروع»): every project of the site — published, hidden and
 * trashed — read live through the bridge. A save changes the project ON THE SITE and the app follows at once.
 * «حذف» moves the project to the site's trash (30 days to restore it from «المحذوفات»); «حذف نهائي» is the second step.
 * Strengths, weaknesses and the summary are the advisor's brief: a part written here replaces the automatic one and
 * survives a regeneration.
 */

const PER_PAGE = 30;
type Sort = 'recent' | 'number' | 'views';
type Tab = 'main' | 'text' | 'media' | 'founder' | 'brief';
type Options = Pick<AdminProjectsPage, 'counts' | 'sectors' | 'stages'>;

const names = (terms: ProjectTerm[]): string => terms.map((term) => term.name).join('، ') || '—';

function Cover({ src, size = 44 }: { src: string | null; size?: number }) {
  const box = { inlineSize: size, blockSize: size };
  if (!src) return <span className="pb-cover empty" style={box} aria-hidden="true" />;
  // The site refuses pictures asked for with another site's address in the request: none is sent.
  return <img className="pb-cover" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" style={box} />;
}

/** The plugin's own «update the plugin» answer, without the older hint the shared card adds to it. */
function LoadError({ error, onRetry }: { error: { code: string; message: string }; onRetry: () => void }) {
  if (error.code !== 'pb_not_supported') return <ErrorCard error={error} onRetry={onRetry} />;
  return (
    <div className="state-card upgrade" role="alert">
      <strong>{error.message}</strong>
      <button type="button" onClick={onRetry}>إعادة المحاولة</button>
    </div>
  );
}

export function Projects() {
  const { signOut, notify } = useShell();
  const [state, setState] = useState<AdminProjectState>('publish');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const [sector, setSector] = useState('');
  const [stage, setStage] = useState('');
  const [golden, setGolden] = useState(false);
  const [sort, setSort] = useState<Sort>('recent');
  const [page, setPage] = useState(1);
  const list = useLoad(() => api.projectsList({ state, q, sector, stage, golden, sort, page, limit: PER_PAGE }), [state, q, sector, stage, golden, sort, page]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  // The tabs' counts and the two pickers keep their last answer while another page loads.
  const [options, setOptions] = useState<Options | null>(null);
  useEffect(() => {
    if (list.data) setOptions({ counts: list.data.counts, sectors: list.data.sectors, stages: list.data.stages });
  }, [list.data]);

  const fail = (failure: unknown) => {
    if (sessionOver(failure)) signOut();
    else notify('error', messageOf(failure));
  };
  const first = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPage(1);
  };
  const act = async (row: AdminProjectRow, run: () => Promise<{ kind: 'ok' | 'error'; text: string }>) => {
    setBusyId(row.id);
    try {
      const done = await run();
      notify(done.kind, done.text);
      list.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusyId(null);
    }
  };
  const trash = (row: AdminProjectRow) => {
    if (!window.confirm(tx(`حذف «${row.title}»؟ يختفي من الموقع ومن التطبيق فورًا، ويبقى في «المحذوفات» 30 يومًا يمكن استرجاعه خلالها.`))) return;
    void act(row, async () => {
      await api.trashProject(row.id);
      return { kind: 'ok', text: 'نُقل المشروع إلى المحذوفات واختفى من الموقع والتطبيق' };
    });
  };
  const restore = (row: AdminProjectRow) =>
    void act(row, async () => {
      const answer = await api.restoreProject(row.id);
      // The site can hold a restored project back (its founder's membership): its own reason is shown as it came.
      if (answer.notice) return { kind: 'error', text: answer.notice };
      return { kind: 'ok', text: answer.state === 'publish' ? 'عاد المشروع إلى الموقع والتطبيق' : 'عاد المشروع إلى «مخفي» كما كان قبل الحذف' };
    });
  const remove = (row: AdminProjectRow) => {
    if (!window.confirm(tx(`حذف «${row.title}» نهائيًا؟ يُحذف المشروع وصوره وملف عرضه من الموقع، ولا يمكن استرجاعه بعد ذلك.`))) return;
    void act(row, async () => {
      await api.deleteProject(row.id);
      return { kind: 'ok', text: 'حُذف المشروع نهائيًا من الموقع' };
    });
  };

  const counts = options?.counts;
  return (
    <section className="stack">
      <SectionHead title="بنك المشاريع" hint="كل مشاريع الموقع. ما تحفظه هنا يتغيّر في الموقع نفسه ويظهر في التطبيق فورًا." onReload={list.reload} busy={list.loading} />

      {/* M344: what members answered a week after an unlock — «هل تواصلت مع صاحب المشروع؟». */}
      <ProjectsFollowUp />

      <div className="filters">
        <Chips<AdminProjectState>
          label="حالة المشروع"
          value={state}
          onChange={first(setState)}
          options={[
            { value: 'publish', label: 'منشور', count: counts?.publish },
            { value: 'hidden', label: 'مخفي', count: counts?.hidden },
            { value: 'trash', label: 'المحذوفات', count: counts?.trash },
          ]}
        />
        <div className="row wrap">
          <SearchBox value={search} onChange={first(setSearch)} placeholder="ابحث باسم المشروع أو الشركة أو الرقم" />
          <select className="pb-select" aria-label="القطاع" value={sector} onChange={(event) => first(setSector)(event.target.value)}>
            <option value="">كل القطاعات</option>
            {(options?.sectors ?? []).map((term) => (
              <option key={term.slug} value={term.slug} data-content="">{`${term.name} (${formatNumber(term.count)})`}</option>
            ))}
          </select>
          <select className="pb-select" aria-label="المرحلة" value={stage} onChange={(event) => first(setStage)(event.target.value)}>
            <option value="">كل المراحل</option>
            {(options?.stages ?? []).map((term) => (
              <option key={term.slug} value={term.slug} data-content="">{`${term.name} (${formatNumber(term.count)})`}</option>
            ))}
          </select>
          <select className="pb-select" aria-label="الترتيب" value={sort} onChange={(event) => first(setSort)(event.target.value as Sort)}>
            <option value="recent">الأحدث تعديلًا</option>
            <option value="number">برقم المشروع</option>
            <option value="views">الأكثر مشاهدة</option>
          </select>
          <label className="check">
            <input type="checkbox" checked={golden} onChange={(event) => first(setGolden)(event.target.checked)} />
            الشركات الذهبية فقط
          </label>
        </div>
      </div>

      {state === 'trash' ? <p className="muted hint">المشروع المحذوف لا يظهر في الموقع ولا في التطبيق. يبقى هنا 30 يومًا: «استرجاع» يعيده كما كان، و«حذف نهائي» يزيله مع صوره وملف عرضه.</p> : null}

      {list.error ? (
        <LoadError error={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <Skeleton rows={6} />
      ) : list.data.items.length === 0 ? (
        <div className="state-card empty">{state === 'trash' ? 'لا توجد مشاريع محذوفة' : 'لا توجد مشاريع بهذه المواصفات'}</div>
      ) : (
        <div className="card">
          <p className="muted hint">{formatProjects(list.data.total)}</p>
          <DataTable<AdminProjectRow>
            caption="بنك المشاريع"
            rows={list.data.items}
            rowKey={(row) => row.id}
            columns={[
              {
                key: 'project',
                label: 'المشروع',
                cell: (row) => (
                  <span className="pb-row">
                    <Cover src={row.image} />
                    <span className="pb-row-main">
                      <strong data-content="" dir="auto">{row.title || '—'}</strong>
                      <span className="muted" data-content="" dir="auto">{[row.number ? `#${row.number}` : '', row.company].filter(Boolean).join(' · ') || '—'}</span>
                    </span>
                  </span>
                ),
              },
              {
                key: 'sector',
                label: 'القطاع والمرحلة',
                cell: (row) => (
                  <span className="pb-row-main pb-words">
                    <span data-content="">{names(row.sectors)}</span>
                    <span className="muted" data-content="">{names(row.stages)}</span>
                  </span>
                ),
              },
              { key: 'views', label: 'المشاهدات', num: true, cell: (row) => formatNumber(row.views) },
              {
                key: 'marks',
                label: 'علامات',
                cell: (row) => (
                  <span className="pills">
                    {row.golden ? <Pill tone="gold">ذهبية</Pill> : null}
                    {row.hasPitch ? <Pill tone="blue">ملف عرض</Pill> : null}
                    {row.briefEdited ? <Pill tone="ok">ملخص معدّل</Pill> : null}
                    {!row.golden && !row.hasPitch && !row.briefEdited ? <span className="muted">—</span> : null}
                  </span>
                ),
              },
              {
                key: 'actions',
                label: '',
                cell: (row) =>
                  row.state === 'trash' ? (
                    <span className="row-actions pb-actions">
                      <button type="button" disabled={busyId === row.id} onClick={() => restore(row)}>استرجاع</button>
                      <button type="button" className="danger" disabled={busyId === row.id} onClick={() => remove(row)}>حذف نهائي</button>
                    </span>
                  ) : (
                    <span className="row-actions pb-actions">
                      <button type="button" className="pick" disabled={busyId === row.id} onClick={() => setOpenId(row.id)}>تعديل</button>
                      <button type="button" className="danger" disabled={busyId === row.id} onClick={() => trash(row)}>حذف</button>
                    </span>
                  ),
              },
            ]}
          />
          <Pager page={page} perPage={PER_PAGE} total={list.data.total} onPage={setPage} />
        </div>
      )}

      {openId !== null ? <ProjectSheet key={openId} id={openId} onClose={() => setOpenId(null)} onChanged={list.reload} /> : null}
    </section>
  );
}

/** What the form holds: text as typed, and the pictures still kept. */
type Draft = {
  title: string;
  titleEn: string;
  excerpt: string;
  excerptEn: string;
  details: string;
  detailsEn: string;
  company: string;
  companyEn: string;
  founderName: string;
  founderNameEn: string;
  number: string;
  goldenPartnerUrl: string;
  whatsapp: string;
  email: string;
  website: string;
  featuredOrder: string;
  sectors: string[];
  stages: string[];
  golden: boolean;
  published: boolean;
  gallery: number[];
  removePitch: boolean;
  removeThumbnail: boolean;
  image: string | null;
};
const TEXTS = ['title', 'titleEn', 'excerpt', 'excerptEn', 'details', 'detailsEn', 'company', 'companyEn', 'founderName', 'founderNameEn', 'number', 'goldenPartnerUrl', 'whatsapp', 'email', 'website'] as const;

const draftOf = (project: AdminProject): Draft => ({
  title: project.title,
  titleEn: project.titleEn,
  excerpt: project.excerpt,
  excerptEn: project.excerptEn,
  details: project.details,
  detailsEn: project.detailsEn,
  company: project.company,
  companyEn: project.companyEn,
  founderName: project.founderName,
  founderNameEn: project.founderNameEn,
  number: project.number,
  goldenPartnerUrl: project.goldenPartnerUrl,
  whatsapp: project.whatsapp,
  email: project.email,
  website: project.website,
  featuredOrder: project.featuredOrder > 0 ? String(project.featuredOrder) : '',
  sectors: project.sectors.map((term) => term.slug),
  stages: project.stages.map((term) => term.slug),
  golden: project.golden,
  published: project.state === 'publish',
  gallery: project.gallery.map((picture) => picture.id),
  removePitch: false,
  removeThumbnail: false,
  image: null,
});

const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/** Only what changed goes to the site; a refusal names the field in the owner's words. */
function changesOf(from: Draft, to: Draft): { input: AdminProjectInput; problem: string | null } {
  const input: AdminProjectInput = {};
  for (const key of TEXTS) if (to[key] !== from[key]) input[key] = to[key];
  if (!sameSet(from.sectors, to.sectors)) input.sectors = to.sectors;
  if (!sameSet(from.stages, to.stages)) input.stages = to.stages;
  if (to.golden !== from.golden) input.golden = to.golden;
  if (to.published !== from.published) input.published = to.published;
  if (to.gallery.length !== from.gallery.length) input.gallery = to.gallery;
  if (to.removePitch) input.removePitch = true;
  if (to.image) input.image = to.image;
  else if (to.removeThumbnail) input.removeThumbnail = true;
  let problem: string | null = null;
  if (to.title.trim() === '') problem = 'اسم المشروع مطلوب';
  else if (!/^\d{0,9}$/.test(to.number.trim())) problem = 'رقم المشروع أرقام فقط';
  else if (to.featuredOrder !== from.featuredOrder) {
    const order = Number(to.featuredOrder);
    if (to.featuredOrder.trim() !== '' && (!Number.isInteger(order) || order < 1 || order > 9999)) problem = 'ترتيب الشركة الذهبية رقم صحيح من 1 إلى 9999';
    else if (to.featuredOrder.trim() !== '') input.featuredOrder = order;
  }
  return { input, problem };
}

/** A phone photo is far larger than a cover needs: 1600 px on the long side, JPEG, on white (a logo with no background). */
async function pictureOf(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.86);
}

function Terms({ label, options, value, onChange }: { label: string; options: ProjectTermOption[]; value: string[]; onChange: (value: string[]) => void }) {
  return (
    <div className="pb-field">
      <span className="pb-label">{label}</span>
      <div className="pb-terms" role="group" aria-label={label}>
        {options.map((term) => {
          const on = value.includes(term.slug);
          return (
            <button key={term.slug} type="button" className={on ? 'chip on' : 'chip'} aria-pressed={on} data-content="" onClick={() => onChange(on ? value.filter((slug) => slug !== term.slug) : [...value, term.slug])}>
              {term.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ProjectSheet({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => void }) {
  const { signOut, notify } = useShell();
  const loaded = useLoad(() => api.project(id), [id]);
  const [project, setProject] = useState<AdminProject | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tab, setTab] = useState<Tab>('main');
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Once per sheet: a later re-read of the same project must not wipe what is being typed.
    const fresh = loaded.data?.project;
    if (!fresh) return;
    setProject((current) => current ?? fresh);
    setDraft((current) => current ?? draftOf(fresh));
  }, [loaded.data]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => (current ? { ...current, [key]: value } : current));
  const fail = (failure: unknown) => {
    if (sessionOver(failure)) signOut();
    else notify('error', messageOf(failure));
  };

  const original = project ? draftOf(project) : null;
  const pending = original && draft ? changesOf(original, draft) : null;
  const dirty = pending !== null && Object.keys(pending.input).length > 0;

  const save = async () => {
    if (!pending || !dirty) return;
    if (pending.problem) return notify('error', pending.problem);
    setBusy(true);
    try {
      const answer = await api.saveProject(id, pending.input);
      setProject(answer.project);
      setDraft(draftOf(answer.project));
      // The site can keep a project unpublished (its founder's membership): its own reason is shown as it came.
      if (answer.notice) notify('error', answer.notice);
      else notify('ok', answer.project.state === 'publish' ? 'حُفظ التعديل وظهر في الموقع والتطبيق' : 'حُفظ التعديل — المشروع مخفي عن الموقع والتطبيق');
      onChanged();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  };

  const pick = async (file: File | undefined) => {
    if (!file) return;
    try {
      const data = await pictureOf(file);
      setDraft((current) => (current ? { ...current, image: data, removeThumbnail: false } : current));
    } catch {
      notify('error', 'تعذّرت قراءة الصورة. اختر صورة JPG أو PNG أو WebP.');
    }
  };

  const text = (key: (typeof TEXTS)[number] | 'featuredOrder', label: string, extra: { ltr?: boolean; rows?: number; type?: string } = {}) =>
    draft ? (
      <label>
        {label}
        {extra.rows ? (
          <textarea rows={extra.rows} dir={extra.ltr ? 'ltr' : 'auto'} value={draft[key]} onChange={(event) => set(key, event.target.value)} />
        ) : (
          <input type={extra.type ?? 'text'} dir={extra.ltr ? 'ltr' : 'auto'} value={draft[key]} onChange={(event) => set(key, event.target.value)} />
        )}
      </label>
    ) : null;

  const close = () => {
    if (dirty && !window.confirm(tx('توجد تعديلات لم تُحفظ. إغلاق النافذة دون حفظ؟'))) return;
    onClose();
  };
  const cover = draft?.image ?? (draft?.removeThumbnail ? null : project?.thumbnail?.url ?? null);
  return (
    <Sheet title={project ? tx(`تعديل «${project.title}»`) : 'تعديل المشروع'} onClose={close} wide>
      {loaded.error ? (
        <LoadError error={loaded.error} onRetry={loaded.reload} />
      ) : !project || !draft || !loaded.data ? (
        <Skeleton rows={6} />
      ) : (
        <div className="stack">
          <Chips<Tab>
            label="أقسام المشروع"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'main', label: 'الأساسية' },
              { value: 'text', label: 'الوصف والتفاصيل' },
              { value: 'media', label: 'الصور والملفات' },
              { value: 'founder', label: 'المؤسس والتواصل' },
              { value: 'brief', label: 'نقاط القوة والضعف' },
            ]}
          />

          {tab === 'brief' ? (
            <BriefEditor id={id} onChanged={onChanged} />
          ) : (
            <form
              className="stack"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              {tab === 'main' ? (
                <div className="sheet-block">
                  <div className="pb-two">
                    {text('title', 'اسم المشروع')}
                    {text('titleEn', 'اسم المشروع بالإنجليزية', { ltr: true })}
                    {text('company', 'اسم الشركة')}
                    {text('companyEn', 'اسم الشركة بالإنجليزية', { ltr: true })}
                    {text('number', 'رقم المشروع', { ltr: true })}
                  </div>
                  <Terms label="القطاع" options={loaded.data.sectors} value={draft.sectors} onChange={(value) => set('sectors', value)} />
                  <Terms label="المرحلة" options={loaded.data.stages} value={draft.stages} onChange={(value) => set('stages', value)} />
                  <label className="check">
                    <input type="checkbox" checked={draft.published} onChange={(event) => set('published', event.target.checked)} />
                    منشور في الموقع والتطبيق
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={draft.golden} onChange={(event) => set('golden', event.target.checked)} />
                    شركة ذهبية
                  </label>
                  {draft.golden ? (
                    <div className="pb-two">
                      {text('featuredOrder', 'ترتيبها بين الشركات الذهبية', { ltr: true })}
                      {text('goldenPartnerUrl', 'رابط صفحة الشركة الذهبية', { ltr: true })}
                    </div>
                  ) : null}
                  <p className="muted hint">
                    <a href={project.url} target="_blank" rel="noreferrer">فتح صفحة المشروع في الموقع</a>
                    {` · ${tx('المشاهدات')}: ${formatNumber(project.views)} · ${tx('آخر تعديل')}: ${formatDateTime(project.modifiedAt)}`}
                  </p>
                </div>
              ) : null}

              {tab === 'text' ? (
                <div className="sheet-block">
                  {text('excerpt', 'نبذة مختصرة', { rows: 3 })}
                  {text('details', 'تفاصيل المشروع', { rows: 10 })}
                  {text('excerptEn', 'النبذة بالإنجليزية', { rows: 3, ltr: true })}
                  {text('detailsEn', 'التفاصيل بالإنجليزية', { rows: 10, ltr: true })}
                </div>
              ) : null}

              {tab === 'media' ? (
                <>
                  <div className="sheet-block">
                    <span className="pb-label">الصورة الرئيسية</span>
                    <div className="pb-cover-row">
                      <Cover src={cover} size={120} />
                      <div className="row-actions">
                        <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => { void pick(event.target.files?.[0]); event.target.value = ''; }} />
                        <button type="button" onClick={() => picker.current?.click()}>{cover ? 'تغيير الصورة' : 'اختيار صورة'}</button>
                        {draft.image ? <button type="button" className="link" onClick={() => set('image', null)}>تراجع</button> : null}
                        {!draft.image && project.thumbnail && !draft.removeThumbnail ? <button type="button" className="danger" onClick={() => set('removeThumbnail', true)}>إزالة الصورة</button> : null}
                        {draft.removeThumbnail ? <button type="button" className="link" onClick={() => set('removeThumbnail', false)}>تراجع عن الإزالة</button> : null}
                      </div>
                    </div>
                    {draft.image ? <p className="muted hint">الصورة الجديدة تُرفع إلى الموقع عند الحفظ.</p> : null}
                  </div>

                  <div className="sheet-block">
                    <span className="pb-label">{`${tx('صور المعرض')} (${formatNumber(draft.gallery.length)})`}</span>
                    {project.gallery.length === 0 ? (
                      <p className="muted">لا توجد صور في المعرض.</p>
                    ) : (
                      <ul className="thumbs">
                        {project.gallery.map((picture) => {
                          const kept = draft.gallery.includes(picture.id);
                          return (
                            <li key={picture.id} className={kept ? 'thumb' : 'thumb pb-dropped'}>
                              <img src={picture.url} alt="" loading="lazy" referrerPolicy="no-referrer" />
                              <div className="thumb-actions">
                                {kept ? (
                                  <button type="button" className="link" onClick={() => set('gallery', draft.gallery.filter((item) => item !== picture.id))}>إزالة</button>
                                ) : (
                                  <button type="button" className="link" onClick={() => set('gallery', project.gallery.map((item) => item.id).filter((item) => item === picture.id || draft.gallery.includes(item)))}>تراجع</button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  <div className="sheet-block">
                    <span className="pb-label">ملف العرض</span>
                    {project.pitch ? (
                      <div className="row">
                        <a href={project.pitch.url} target="_blank" rel="noreferrer" data-content="" dir="auto">{project.pitch.name || tx('فتح ملف العرض')}</a>
                        {draft.removePitch ? (
                          <button type="button" className="link" onClick={() => set('removePitch', false)}>تراجع عن الإزالة</button>
                        ) : (
                          <button type="button" className="danger" onClick={() => set('removePitch', true)}>إزالة ملف العرض</button>
                        )}
                      </div>
                    ) : (
                      <p className="muted">لا يوجد ملف عرض لهذا المشروع.</p>
                    )}
                    {draft.removePitch ? <p className="warn">يُحذف ملف العرض من الموقع عند الحفظ.</p> : null}
                    <p className="muted hint">رفع ملف عرض جديد يتم من لوحة الموقع.</p>
                  </div>
                </>
              ) : null}

              {tab === 'founder' ? (
                <div className="sheet-block">
                  <p className="muted hint">بيانات التواصل لا تظهر للعضو إلا بعد فتحه بيانات هذا المشروع.</p>
                  <div className="pb-two">
                    {text('founderName', 'اسم المؤسس')}
                    {text('founderNameEn', 'اسم المؤسس بالإنجليزية', { ltr: true })}
                    {text('whatsapp', 'رقم واتساب', { ltr: true, type: 'tel' })}
                    {text('email', 'البريد الإلكتروني', { ltr: true, type: 'email' })}
                    {text('website', 'الموقع الإلكتروني', { ltr: true })}
                  </div>
                </div>
              ) : null}

              <div className="pb-save">
                <button type="submit" className="primary" disabled={busy || !dirty}>{busy ? 'جارٍ الحفظ…' : 'حفظ التعديلات'}</button>
                {dirty && !busy ? <button type="button" className="link" onClick={() => setDraft(draftOf(project))}>إلغاء التغييرات</button> : null}
                {dirty ? <span className="warn">توجد تعديلات لم تُحفظ</span> : null}
              </div>
            </form>
          )}
        </div>
      )}
    </Sheet>
  );
}

type BriefPartKey = 'summary' | 'strengths' | 'risks';
const MAX_LINES = 8;
const clean = (lines: string[]): string[] => lines.map((line) => line.trim()).filter(Boolean);
const sameLines = (a: string[], b: string[]): boolean => a.length === b.length && a.every((line, index) => line === b[index]);

/** The advisor's summary as the member reads it, part by part: written by hand, or back to the automatic text. */
function BriefEditor({ id, onChanged }: { id: number; onChanged: () => void }) {
  const { signOut, notify } = useShell();
  const loaded = useLoad(() => api.projectBrief(id), [id]);
  const [brief, setBrief] = useState<AdminBrief | null>(null);
  const [lang, setLang] = useState<'ar' | 'en'>('ar');
  const [turn, setTurn] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (loaded.data) setBrief(loaded.data);
  }, [loaded.data]);

  const send = async (input: AdminBriefInput, done: string) => {
    setBusy(true);
    try {
      setBrief(await api.saveProjectBrief(id, input));
      setTurn((value) => value + 1);
      notify('ok', done);
      onChanged();
    } catch (failure) {
      if (sessionOver(failure)) signOut();
      else notify('error', messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  if (loaded.error) return <LoadError error={loaded.error} onRetry={loaded.reload} />;
  if (!brief) return <Skeleton rows={5} />;
  if (!brief.available) return <div className="state-card empty">نقاط القوة والضعف تُكتب للمشروع المنشور الظاهر في التطبيق. انشر المشروع أولًا ثم عد إلى هنا.</div>;
  return (
    <div className="stack">
      <p className="muted hint">هذا ما يقرؤه العضو في «ملخص المستشار» داخل صفحة المشروع. ما تكتبه هنا يحلّ محل النص التلقائي ويبقى حتى لو أُعيد توليد الملخص.</p>
      <Chips<'ar' | 'en'> label="لغة الملخص" value={lang} onChange={setLang} options={[{ value: 'ar', label: 'النسخة العربية' }, { value: 'en', label: 'النسخة الإنجليزية' }]} />
      <BriefForm key={`${lang}:${turn}`} lang={lang} data={brief[lang]} busy={busy} onSend={send} />
    </div>
  );
}

function Lines({ label, value, onChange, ltr }: { label: string; value: string[]; onChange: (value: string[]) => void; ltr: boolean }) {
  return (
    <div className="pb-lines" role="group" aria-label={label}>
      {value.map((line, index) => (
        <div className="pb-line" key={index}>
          <span className="order">{formatNumber(index + 1)}</span>
          <textarea rows={2} dir={ltr ? 'ltr' : 'auto'} value={line} aria-label={`${tx(label)} ${index + 1}`} onChange={(event) => onChange(value.map((item, at) => (at === index ? event.target.value : item)))} />
          <button type="button" className="link" onClick={() => onChange(value.filter((_, at) => at !== index))}>حذف</button>
        </div>
      ))}
      {value.length < MAX_LINES ? <button type="button" className="pb-add" onClick={() => onChange([...value, ''])}>+ إضافة نقطة</button> : <p className="muted hint">ثماني نقاط على الأكثر.</p>}
    </div>
  );
}

function BriefForm({ lang, data, busy, onSend }: { lang: 'ar' | 'en'; data: AdminBriefLang; busy: boolean; onSend: (input: AdminBriefInput, done: string) => Promise<void> }) {
  const { notify } = useShell();
  const [summary, setSummary] = useState(data.shown.summary);
  const [strengths, setStrengths] = useState(data.shown.strengths);
  const [risks, setRisks] = useState(data.shown.risks);
  const ltr = lang === 'en';
  const edited = (part: BriefPartKey): boolean => data.edit?.[part] !== undefined;

  const input: AdminBriefInput = { lang };
  if (summary.trim() !== data.shown.summary.trim()) input.summary = summary.trim();
  if (!sameLines(clean(strengths), clean(data.shown.strengths))) input.strengths = clean(strengths);
  if (!sameLines(clean(risks), clean(data.shown.risks))) input.risks = clean(risks);
  const dirty = Object.keys(input).length > 1;

  const save = () => {
    if (typeof input.summary === 'string' && input.summary.length < 10) return notify('error', 'الملخص قصير جدًا');
    if (input.strengths?.length === 0) return notify('error', 'اكتب نقطة قوة واحدة على الأقل، أو اضغط «رجوع للتلقائي»');
    if (input.risks?.length === 0) return notify('error', 'اكتب نقطة ضعف واحدة على الأقل، أو اضغط «رجوع للتلقائي»');
    void onSend(input, 'حُفظ الملخص ويظهر للأعضاء الآن');
  };
  const head = (part: BriefPartKey, title: string) => (
    <div className="row">
      <span className="pills">
        <strong>{title}</strong>
        {edited(part) ? <Pill tone="gold">مكتوب يدويًا</Pill> : <Pill>تلقائي</Pill>}
      </span>
      {edited(part) ? <button type="button" className="link" disabled={busy} onClick={() => void onSend({ lang, [part]: null }, 'عاد هذا الجزء إلى النص التلقائي')}>رجوع للتلقائي</button> : null}
    </div>
  );

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="sheet-block">
        {head('strengths', 'نقاط القوة')}
        <Lines label="نقطة قوة" value={strengths} onChange={setStrengths} ltr={ltr} />
      </div>
      <div className="sheet-block">
        {head('risks', 'نقاط الضعف')}
        <p className="muted hint">تظهر في التطبيق بعنوان «مخاطر تستحق الانتباه».</p>
        <Lines label="نقطة ضعف" value={risks} onChange={setRisks} ltr={ltr} />
      </div>
      <div className="sheet-block">
        {head('summary', 'الملخص')}
        <textarea rows={4} dir={ltr ? 'ltr' : 'auto'} value={summary} aria-label="الملخص" onChange={(event) => setSummary(event.target.value)} />
      </div>
      {data.edit ? <p className="muted hint">{`${tx('آخر تعديل يدوي')}: ${formatDateTime(data.edit.at)} — ${data.edit.by}`}</p> : null}
      <div className="pb-save">
        <button type="submit" className="primary" disabled={busy || !dirty}>{busy ? 'جارٍ الحفظ…' : 'حفظ نقاط القوة والضعف'}</button>
        {dirty ? <span className="warn">توجد تعديلات لم تُحفظ</span> : null}
      </div>
    </form>
  );
}
