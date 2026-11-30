import { useState } from 'react';

import { api, type DirectoryAdmin } from '../api';
import { formatDateTime, formatNumber } from '../format';
import { Async, Chips, DataTable, MemberLink, messageOf, Pill, SectionHead, sessionOver, useLoad, useShell, type Tone } from '../ui';

type MemberRow = DirectoryAdmin['members'][number];
type RequestRow = DirectoryAdmin['requests'][number];
type View = 'requests' | 'members';

const STATE_LABEL: Record<RequestRow['state'], string> = { pending: 'بانتظار الرد', accepted: 'مقبول', declined: 'اعتذر العضو' };
const STATE_TONE: Record<RequestRow['state'], Tone> = { pending: 'muted', accepted: 'ok', declined: 'danger' };
const SHARED_LABEL: Record<string, string> = { whatsapp: 'رقم واتساب', email: 'البريد الإلكتروني' };

/**
 * What passed from a side at the acceptance, in words (M295b: the WhatsApp number by itself, the e-mail when its
 * owner ticked it); the detail itself is in the member's own sheet. Each label
 * is its own element, so the English mode finds it in the dictionary (a joined sentence would stay Arabic).
 */
function Shared({ shared }: { shared: string[] }) {
  if (!shared.length) return <span>لا شيء: لا يوجد في حسابه رقم موثّق على واتساب</span>;
  return <Labels items={shared.map((item) => SHARED_LABEL[item] ?? item)} />;
}

function Labels({ items }: { items: string[] }) {
  return (
    <>
      {items.map((item, index) => (
        <span key={item}>
          {index ? ' · ' : ''}
          <span>{item}</span>
        </span>
      ))}
    </>
  );
}

/**
 * M295 «دليل الأعضاء»: who chose to appear, and every introduction request with its state. The team can hide a
 * card, and marks an accepted request once it made the introduction itself.
 */
export function Directory() {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.directory(), []);
  const [view, setView] = useState<View>('requests');
  const [busy, setBusy] = useState<string | null>(null);
  const data = state.data;
  const waiting = data?.requests.filter((row) => row.state === 'accepted' && !row.introducedAt).length ?? 0;

  async function act(key: string, work: () => Promise<unknown>, done: string) {
    setBusy(key);
    try {
      await work();
      notify('ok', done);
      state.reload();
    } catch (failure) {
      if (sessionOver(failure)) signOut();
      notify('error', messageOf(failure));
    } finally {
      setBusy(null);
    }
  }

  function toggleHidden(row: MemberRow) {
    const question = row.hidden ? `إظهار بطاقة «${row.name}» في الدليل من جديد؟` : `إخفاء بطاقة «${row.name}» من دليل الأعضاء؟ لن تظهر لأي عضو، ويتوقف رمز بطاقته عن العمل حتى تُظهرها.`;
    if (!window.confirm(question)) return;
    void act(`m${row.contactId}`, () => api.directoryHide(row.contactId, !row.hidden), row.hidden ? 'عادت البطاقة إلى الظهور في الدليل.' : 'أُخفيت البطاقة من الدليل.');
  }

  return (
    <>
      <SectionHead
        title="دليل الأعضاء"
        hint={data ? `في الدليل: ${formatNumber(data.members.filter((row) => row.visible).length)} · مقبولة بانتظار التعريف: ${formatNumber(waiting)}` : undefined}
        onReload={state.reload}
        busy={state.loading}
      />
      <p className="muted">
        لا يظهر في الدليل إلا من اختار ذلك بنفسه من التطبيق، ولا يظهر فيه رقم ولا بريد. بعد قبول طلب التعارف يصل كل طرف رقم الآخر على واتساب تلقائيًا، ويصل البريد لمن اختار صاحبه مشاركته. من لا يوجد في حسابه رقم موثّق على واتساب لا يصل منه شيء، والتعريف به على فريق النادي. افتح العضو من اسمه للاطلاع على بياناته.
      </p>
      <div className="filters">
        <Chips<View>
          label="العرض"
          value={view}
          onChange={setView}
          options={[
            { value: 'requests', label: 'طلبات التعارف', count: data?.requests.length ?? null },
            { value: 'members', label: 'الظاهرون في الدليل', count: data?.members.length ?? null },
          ]}
        />
      </div>
      <Async
        state={state}
        rows={6}
        empty={(loaded) => (view === 'requests' ? loaded.requests.length === 0 : loaded.members.length === 0)}
        emptyText={view === 'requests' ? 'لا توجد طلبات تعارف بعد.' : 'لم يختر أي عضو الظهور في الدليل بعد.'}
      >
        {(loaded) =>
          view === 'requests' ? (
            <DataTable<RequestRow>
              caption="طلبات التعارف"
              rows={loaded.requests}
              rowKey={(row) => row.id}
              columns={[
                { key: 'from', label: 'صاحب الطلب', cell: (row) => <MemberLink id={row.fromId} name={row.fromName} /> },
                { key: 'to', label: 'إلى العضو', cell: (row) => <MemberLink id={row.toId} name={row.toName} /> },
                { key: 'note', label: 'رسالته', cell: (row) => (row.note ? <span lang="ar">{row.note}</span> : '—') },
                { key: 'at', label: 'أُرسل', cell: (row) => formatDateTime(row.createdAt) },
                {
                  key: 'state',
                  label: 'الحالة',
                  cell: (row) => (
                    <>
                      <Pill tone={STATE_TONE[row.state]}>{STATE_LABEL[row.state]}</Pill>
                      {row.decidedAt ? ` ${formatDateTime(row.decidedAt)}` : ''}
                    </>
                  ),
                },
                {
                  key: 'shared',
                  label: 'ما وصل كل طرف',
                  cell: (row) =>
                    row.state === 'accepted' ? (
                      <>
                        <div>
                          <span>من صاحب الطلب:</span> <Shared shared={row.fromShared} />
                        </div>
                        <div>
                          <span>من العضو:</span> <Shared shared={row.toShared} />
                        </div>
                      </>
                    ) : (
                      '—'
                    ),
                },
                {
                  key: 'intro',
                  label: 'تعريف الإدارة',
                  cell: (row) =>
                    row.state !== 'accepted' ? (
                      '—'
                    ) : row.introducedAt ? (
                      <Pill tone="ok">تم التعريف {formatDateTime(row.introducedAt)}</Pill>
                    ) : (
                      <div className="row-actions">
                        <button type="button" disabled={busy === row.id} onClick={() => void act(row.id, () => api.directoryIntroduced(row.id), 'سُجّل أن الإدارة عرّفت الطرفين.')}>
                          تم التعريف
                        </button>
                      </div>
                    ),
                },
              ]}
            />
          ) : (
            <DataTable<MemberRow>
              caption="الظاهرون في دليل الأعضاء"
              rows={loaded.members}
              rowKey={(row) => row.contactId}
              columns={[
                { key: 'who', label: 'العضو', cell: (row) => <MemberLink id={row.contactId} name={row.name} /> },
                { key: 'persona', label: 'الفئة والوظيفة', cell: (row) => (
                    <>
                      {row.personaLabel ? <span>{row.personaLabel}</span> : null}
                      {row.personaLabel && row.jobTitle ? ' · ' : ''}
                      {row.jobTitle ? <span lang="ar">{row.jobTitle}</span> : null}
                    </>
                  ),
                },
                { key: 'headline', label: 'نبذته', cell: (row) => <span lang="ar">{row.headline}</span> },
                { key: 'interests', label: 'اهتماماته', cell: (row) => (row.interests.length ? <Labels items={row.interests} /> : '—') },
                { key: 'share', label: 'بريده بعد التعارف', cell: (row) => <span>{row.share.email ? 'يشاركه' : 'لا يشاركه'}</span> },
                { key: 'at', label: 'انضم', cell: (row) => formatDateTime(row.joinedAt) },
                {
                  key: 'state',
                  label: 'الظهور',
                  cell: (row) => (
                    <>
                      {row.hidden ? <Pill tone="danger">مخفي بقرار الإدارة</Pill> : row.lapsed ? <Pill tone="muted">انتهت عضويته</Pill> : <Pill tone="ok">ظاهر</Pill>}
                      {row.hidden && row.hiddenBy ? ` ${row.hiddenBy}` : ''}
                      <div className="row-actions">
                        <button type="button" className={row.hidden ? undefined : 'danger'} disabled={busy === `m${row.contactId}`} onClick={() => toggleHidden(row)}>
                          {row.hidden ? 'إظهار في الدليل' : 'إخفاء من الدليل'}
                        </button>
                      </div>
                    </>
                  ),
                },
              ]}
            />
          )
        }
      </Async>
    </>
  );
}
