import { useState } from 'react';

import { api, uploadFile, type ContractInput, type ContractKind, type ContractList, type ContractSettings, type ContractTemplate } from '../api';
import { typedFile } from '../media';
import { Async, DataTable, messageOf, Pill, SectionHead, sessionOver, Sheet, useLoad, useShell } from '../ui';

/**
 * M365-18 «نماذج العقود»: the templates the app's members open (NDA, MoU…). The files and every word come from the
 * owner or his lawyer — nothing is shipped here. An empty library hides the page and its row from the app.
 */

const KINDS: { key: ContractKind; label: string }[] = [
  { key: 'nda', label: 'اتفاقية عدم إفصاح' },
  { key: 'mou', label: 'مذكرة تفاهم' },
  { key: 'other', label: 'نموذج آخر' },
];
const kindLabel = (kind: ContractKind) => KINDS.find((entry) => entry.key === kind)?.label ?? 'نموذج آخر';

const EMPTY: ContractInput = { title: '', titleEn: '', description: '', descriptionEn: '', kind: 'other', fileUrl: '', fileUrlEn: null, visible: true };

type FileKey = 'fileUrl' | 'fileUrlEn';
type EditorState = { row: ContractTemplate | null; fields: ContractInput };

const fieldsOf = (row: ContractTemplate): ContractInput => ({
  title: row.title,
  titleEn: row.titleEn,
  description: row.description,
  descriptionEn: row.descriptionEn,
  kind: row.kind,
  fileUrl: row.fileUrl,
  fileUrlEn: row.fileUrlEn,
  order: row.order,
  visible: row.visible,
});

export function Contracts() {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.contracts(), []);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [settings, setSettings] = useState<ContractSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<FileKey | null>(null);

  function fail(failure: unknown) {
    if (sessionOver(failure)) signOut();
    notify('error', messageOf(failure));
  }

  const edit = (patch: Partial<ContractInput>) => setEditor((current) => (current ? { ...current, fields: { ...current.fields, ...patch } } : current));

  async function run(action: () => Promise<unknown>, done: string, close: () => void) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      notify('ok', done);
      close();
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  function save() {
    if (!editor) return;
    const { row, fields } = editor;
    if (!fields.title.trim()) return notify('error', 'اكتب اسم النموذج بالعربية.');
    if (!fields.fileUrl) return notify('error', 'ارفع ملف النموذج بالعربية بصيغة PDF.');
    void run(() => (row ? api.updateContract(row.id, fields) : api.createContract(fields)), 'حُفظ النموذج وظهر التحديث في التطبيق.', () => setEditor(null));
  }

  function remove(row: ContractTemplate) {
    if (!window.confirm(`حذف نموذج «${row.title}» نهائيًا؟ يختفي من التطبيق فورًا.`)) return;
    void run(() => api.deleteContract(row.id), 'حُذف النموذج.', () => setEditor(null));
  }

  async function pick(key: FileKey, input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file || uploading) return;
    setUploading(key);
    try {
      const uploaded = await uploadFile(typedFile(file));
      if (uploaded.kind !== 'document') {
        notify('error', 'اختر ملف PDF.');
        return;
      }
      edit({ [key]: uploaded.url });
    } catch (failure) {
      fail(failure);
    } finally {
      setUploading(null);
      input.value = '';
    }
  }

  /** What the chosen file is now: the stored one opens through its short-lived link, a fresh upload after saving. */
  function fileState(key: FileKey) {
    const url = editor?.fields[key];
    if (uploading === key) return <p className="muted">جارٍ رفع الملف…</p>;
    if (!url) return null;
    const link = editor?.row && editor.row[key] === url ? editor.row[key === 'fileUrl' ? 'fileLink' : 'fileLinkEn'] : null;
    if (link) {
      return (
        <a href={link} target="_blank" rel="noreferrer noopener">
          عرض الملف الحالي
        </a>
      );
    }
    return <p className="muted">{editor?.row && editor.row[key] === url ? 'الملف محفوظ.' : 'رُفع ملف جديد، يُعتمد بعد الحفظ.'}</p>;
  }

  return (
    <>
      <SectionHead title="نماذج العقود" hint={state.data ? `النماذج: ${state.data.templates.length}` : undefined} onReload={state.reload} busy={state.loading} />
      <p className="muted">
        مكتبة نماذج يفتحها صاحب الحساب المسجّل من «خدمات النادي» في التطبيق. الملفات ونصوصها منك أو من المحامي. ما دامت المكتبة فارغة لا يظهر
        القسم في التطبيق.
      </p>

      <Async state={state} rows={4}>
        {(data: ContractList) => (
          <div className="stack">
            <div className="row-actions">
              <button type="button" onClick={() => setEditor({ row: null, fields: { ...EMPTY } })}>+ إضافة نموذج</button>
              <button type="button" className="ghost" onClick={() => setSettings(data.settings)}>سطر التنبيه أعلى الصفحة</button>
            </div>
            {data.templates.length === 0 ? (
              <p className="state-card empty">لا توجد نماذج بعد.</p>
            ) : (
              <DataTable<ContractTemplate>
                caption="نماذج العقود"
                rows={data.templates}
                rowKey={(row) => row.id}
                columns={[
                  { key: 'title', label: 'النموذج', cell: (row) => <span>{row.title}</span> },
                  { key: 'kind', label: 'النوع', cell: (row) => kindLabel(row.kind) },
                  { key: 'english', label: 'الملف الإنجليزي', cell: (row) => (row.fileUrlEn ? 'مرفوع' : 'يُعرض العربي') },
                  { key: 'order', label: 'الترتيب', cell: (row) => <bdi dir="ltr" className="num">{row.order}</bdi> },
                  { key: 'state', label: 'الحالة', cell: (row) => (row.visible ? <Pill tone="ok">ظاهر في التطبيق</Pill> : <Pill tone="muted">مخفي</Pill>) },
                  {
                    key: 'actions',
                    label: '',
                    cell: (row) => (
                      <span className="row-actions">
                        <button type="button" onClick={() => setEditor({ row, fields: fieldsOf(row) })}>فتح</button>
                        <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api.updateContract(row.id, { visible: !row.visible }), row.visible ? 'أُخفي النموذج.' : 'ظهر النموذج.', () => undefined)}>
                          {row.visible ? 'إخفاء' : 'إظهار'}
                        </button>
                      </span>
                    ),
                  },
                ]}
              />
            )}
          </div>
        )}
      </Async>

      {editor ? (
        <Sheet title={editor.row ? `نموذج «${editor.row.title}»` : 'نموذج جديد'} onClose={() => setEditor(null)}>
          <form className="card editor" onSubmit={(event) => { event.preventDefault(); save(); }}>
            <label>
              اسم النموذج
              <input value={editor.fields.title} maxLength={120} onChange={(event) => edit({ title: event.target.value })} required />
            </label>
            <label>
              الاسم بالإنجليزية (فارغ = العربي)
              <input dir="ltr" value={editor.fields.titleEn ?? ''} maxLength={120} onChange={(event) => edit({ titleEn: event.target.value })} />
            </label>
            <label>
              وصف قصير (اختياري)
              <textarea rows={3} maxLength={400} value={editor.fields.description ?? ''} onChange={(event) => edit({ description: event.target.value })} />
            </label>
            <label>
              الوصف بالإنجليزية (فارغ = العربي)
              <textarea dir="ltr" rows={3} maxLength={400} value={editor.fields.descriptionEn ?? ''} onChange={(event) => edit({ descriptionEn: event.target.value })} />
            </label>
            <label>
              النوع
              <select value={editor.fields.kind ?? 'other'} onChange={(event) => edit({ kind: event.target.value as ContractKind })}>
                {KINDS.map((entry) => (
                  <option key={entry.key} value={entry.key}>{entry.label}</option>
                ))}
              </select>
            </label>
            <label>
              ملف النموذج بالعربية (PDF)
              <input type="file" accept="application/pdf" disabled={uploading !== null} onChange={(event) => void pick('fileUrl', event.target)} />
            </label>
            {fileState('fileUrl')}
            <label>
              ملف النموذج بالإنجليزية (PDF) — فارغ = يظهر الملف العربي للقارئ بالإنجليزية
              <input type="file" accept="application/pdf" disabled={uploading !== null} onChange={(event) => void pick('fileUrlEn', event.target)} />
            </label>
            {fileState('fileUrlEn')}
            {editor.fields.fileUrlEn ? (
              <div className="row-actions">
                <button type="button" className="ghost" onClick={() => edit({ fileUrlEn: null })}>إزالة الملف الإنجليزي</button>
              </div>
            ) : null}
            <label>
              ترتيب الظهور (الأصغر أولًا، فارغ = آخر القائمة)
              <input type="number" min={0} max={9999} value={editor.fields.order ?? ''} onChange={(event) => edit({ order: event.target.value === '' ? undefined : Number(event.target.value) })} />
            </label>
            <label className="row-actions">
              <input type="checkbox" checked={editor.fields.visible ?? true} onChange={(event) => edit({ visible: event.target.checked })} />
              ظاهر في التطبيق
            </label>
            <div className="row-actions">
              <button type="submit" disabled={busy || uploading !== null}>{busy ? 'جارٍ الحفظ…' : 'حفظ'}</button>
              {editor.row ? (
                <button type="button" className="ghost danger" disabled={busy} onClick={() => remove(editor.row as ContractTemplate)}>حذف</button>
              ) : null}
            </div>
          </form>
        </Sheet>
      ) : null}

      {settings ? (
        <Sheet title="سطر التنبيه أعلى الصفحة" onClose={() => setSettings(null)}>
          <form className="card editor" onSubmit={(event) => { event.preventDefault(); void run(() => api.saveContractSettings(settings), 'حُفظ السطر.', () => setSettings(null)); }}>
            <label>
              السطر الذي يقرؤه العضو أعلى قائمة النماذج (فارغ = لا يظهر شيء)
              <textarea rows={3} maxLength={600} value={settings.note} onChange={(event) => setSettings({ ...settings, note: event.target.value })} />
            </label>
            <label>
              السطر بالإنجليزية (فارغ = العربي)
              <textarea dir="ltr" rows={3} maxLength={600} value={settings.noteEn} onChange={(event) => setSettings({ ...settings, noteEn: event.target.value })} />
            </label>
            <div className="row-actions">
              <button type="submit" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ'}</button>
            </div>
          </form>
        </Sheet>
      ) : null}
    </>
  );
}
