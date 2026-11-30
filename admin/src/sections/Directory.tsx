import { useState } from 'react';

import { api, type DirectoryAdmin } from '../api';
import { formatDateTime, formatNumber } from '../format';
import { Async, Chips, DataTable, MemberLink, messageOf, Pill, SectionHead, sessionOver, useLoad, useShell, type Tone } from '../ui';

type MemberRow = DirectoryAdmin['members'][number];
type RequestRow = DirectoryAdmin['requests'][number];
type View = 'requests' | 'members';

/**
 * M308: where a request stands, in the team's words. It waits for the team first; only an approved one reaches the
 * listed member, who then answers himself. A request older than the gate carries no decision of the team.
 */
type Stage = 'team' | 'member' | 'accepted' | 'declined' | 'rejected';
const stageOf = (row: RequestRow): Stage =>
  row.review === 'waiting' ? 'team' : row.review === 'rejected' ? 'rejected' : row.state === 'pending' ? 'member' : row.state === 'accepted' ? 'accepted' : 'declined';
const STAGE_LABEL: Record<Stage, string> = { team: 'بانتظار قرار الإدارة', member: 'بانتظار رد العضو', accepted: 'مقبول', declined: 'اعتذر العضو', rejected: 'رفضته الإدارة' };
const STAGE_TONE: Record<Stage, Tone> = { team: 'gold', member: 'muted', accepted: 'ok', declined: 'danger', rejected: 'danger' };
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
 * M308 (owner, 2026-11-30: «خليها تظهر عندي في داشبورد برده بحيث اقدر ارفض او اقبل طلب التواصل ده»): every new
 * request waits here for «قبول الطلب» or «رفض الطلب» before the listed member hears of it; the waiting ones lead
 * the table.
 */
export function Directory() {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.directory(), []);
  const [view, setView] = useState<View>('requests');
  const [busy, setBusy] = useState<string | null>(null);
  const data = state.data;
  const waiting = data?.requests.filter((row) => row.state === 'accepted' && !row.introducedAt).length ?? 0;
  const toDecide = data?.requests.filter((row) => row.review === 'waiting').length ?? 0;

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

  function decide(row: RequestRow, approve: boolean) {
    const question = approve
      ? `قبول طلب «${row.fromName}» للتعارف مع «${row.toName}»؟ يصل الطلب إلى العضو مع إشعار، ثم يقبل أو يعتذر بنفسه.`
      : `رفض طلب «${row.fromName}» للتعارف مع «${row.toName}»؟ يُغلق الطلب ولا يصل العضو، ولا يُشعَر صاحب الطلب بالرفض.`;
    if (!window.confirm(question)) return;
    void act(row.id, () => api.directoryReview(row.id, approve), approve ? 'قُبل الطلب ووصل إلى العضو.' : 'رُفض الطلب وأُغلق دون إشعار أحد.');
  }

  return (
    <>
      <SectionHead
        title="دليل الأعضاء"
        hint={data ? `بانتظار قراركم: ${formatNumber(toDecide)} · في الدليل: ${formatNumber(data.members.filter((row) => row.visible).length)} · مقبولة بانتظار التعريف: ${formatNumber(waiting)}` : undefined}
        onReload={state.reload}
        busy={state.loading}
      />
      <p className="muted">
        لا يظهر في الدليل إلا من اختار ذلك بنفسه من التطبيق، ولا يظهر فيه رقم ولا بريد. بعد قبول طلب التعارف يصل كل طرف رقم الآخر على واتساب تلقائيًا، ويصل البريد لمن اختار صاحبه مشاركته. من لا يوجد في حسابه رقم موثّق على واتساب لا يصل منه شيء، والتعريف به على فريق النادي. افتح العضو من اسمه للاطلاع على بياناته.
      </p>
      <p className="muted">
        كل طلب تعارف جديد ينتظر قراركم أولًا: عند «قبول الطلب» يصل إلى العضو مع إشعاره، ثم يقبل أو يعتذر بنفسه. عند «رفض الطلب» يُغلق دون إشعار أيٍّ من الطرفين، ويبقى صاحب الطلب يقرأ «بانتظار الرد».
      </p>
      <p className="muted">يظهر للأعضاء في الدليل الاسم والفئة فقط. الوظيفة والنبذة والاهتمامات والرقم تصل إلى الطرف الآخر بعد قبولكم ثم قبول العضو.</p>
      <div className="filters">
        <Chips<View>
          label="العرض"
          value={view}
          onChange={setView}
          options={[
            { value: 'requests', label: 'طلبات التعارف', count: data?.requests.length ?? null },
            { value: 'members', label: 'بطاقات الدليل', count: data?.members.length ?? null },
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
              rows={[...loaded.requests].sort((a, b) => Number(b.review === 'waiting') - Number(a.review === 'waiting'))}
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
                      <Pill tone={STAGE_TONE[stageOf(row)]}>{STAGE_LABEL[stageOf(row)]}</Pill>
                      {/* The team's own decision carries its time in the next column. */}
                      {row.decidedAt && row.review !== 'rejected' ? ` ${formatDateTime(row.decidedAt)}` : ''}
                    </>
                  ),
                },
                {
                  key: 'review',
                  label: 'قرار الإدارة',
                  cell: (row) =>
                    row.review === 'waiting' ? (
                      <div className="row-actions">
                        <button type="button" disabled={busy === row.id} onClick={() => decide(row, true)}>
                          قبول الطلب
                        </button>
                        <button type="button" className="danger" disabled={busy === row.id} onClick={() => decide(row, false)}>
                          رفض الطلب
                        </button>
                      </div>
                    ) : row.reviewedAt ? (
                      <>
                        <span>{row.review === 'rejected' ? 'رفضته الإدارة' : 'قبلته الإدارة'}</span>
                        {` ${formatDateTime(row.reviewedAt)}`}
                        {row.reviewedBy ? <div className="muted">{row.reviewedBy}</div> : null}
                      </>
                    ) : (
                      '—'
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
              caption="بطاقات دليل الأعضاء"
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
                      {row.hidden ? <Pill tone="danger">مخفي بقرار الإدارة</Pill> : row.lapsed ? <Pill tone="muted">انتهت عضويته</Pill> : row.paused ? <Pill tone="muted">أخفاها العضو</Pill> : <Pill tone="ok">ظاهر</Pill>}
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
