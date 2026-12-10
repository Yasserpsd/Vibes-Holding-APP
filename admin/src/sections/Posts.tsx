import { useEffect, useRef, useState, type ReactNode } from 'react';

import { api, type Post, type PostAudience, type PostChannels, type PostKind, type PostFollow, type PostFollowRow, type PostSchedule, type PostWhatsapp, type PostWhatsappRow } from '../api';
import { formatDateTime, formatEventDate, formatNumber } from '../format';
import { paidLabel, personaLabel, PostEditor, unverifiedConfirm } from '../PostEditor';
import { Async, messageOf, Pill, SectionHead, sessionOver, Sheet, useLoad, useShell } from '../ui';
import { ChannelReach, composeTaken, composeWaiting, refusalText } from './Reach';
import { Visitors } from './Visitors';

const audienceOf = (post: Post): PostAudience => post.audience ?? { type: 'all' };

const KIND_TABS: { key: PostKind | 'all'; label: string }[] = [
  { key: 'all', label: 'الكل' },
  { key: 'post', label: 'رسائل الإدارة' },
  { key: 'event', label: 'فعاليات' },
  { key: 'poll', label: 'استفتاءات' },
  { key: 'popup', label: 'بوب أب' },
];
const KIND_NAME: Record<PostKind, string> = { post: 'رسالة الإدارة', event: 'فعالية', poll: 'استفتاء', popup: 'بوب أب' };
const dayMonth = new Intl.DateTimeFormat('ar-u-nu-latn-ca-gregory', { day: 'numeric', month: 'long', timeZone: 'Asia/Riyadh' });

/** M278: the card's banner — the cover (an older post's first image), the kind, and an event's day on top. */
function PostCover({ post }: { post: Post }) {
  const cover = post.cover ?? (post.cover === undefined ? post.images[0] : null) ?? null;
  const kind = post.kind ?? 'post';
  const day = kind === 'event' && post.event ? dayMonth.formatToParts(new Date(post.event.date.length === 10 ? `${post.event.date}T12:00:00+03:00` : post.event.date)) : null;
  return (
    <div className={cover ? 'post-cover' : 'post-cover empty'}>
      {cover ? <img src={cover} alt="" referrerPolicy="no-referrer" loading="lazy" /> : <span className="muted">بدون غلاف</span>}
      <span className="kind-tag">{KIND_NAME[kind]}</span>
      {day ? (
        <span className="date-chip">
          <b>{day.find((part) => part.type === 'day')?.value}</b>
          <small>{day.find((part) => part.type === 'month')?.value}</small>
        </span>
      ) : null}
    </div>
  );
}

/**
 * M296: where the WhatsApp reminder of a message for the unproven numbers stands — the newest send and its figures
 * (sent, left alone because reminded inside the week, no reachable number, failed). Read-only.
 */
function UnverifiedRun({ post }: { post: Post }) {
  const run = post.unverifiedRun;
  if (!run || audienceOf(post).type !== 'unverified') return null;
  if (run.state === 'running') return <p className="muted" aria-live="polite">{`تذكير واتساب: جارٍ الإرسال… أُرسل حتى الآن ${formatNumber(run.sent)}`}</p>;
  const figures = `تذكير واتساب (${formatDateTime(run.at)}): أُرسل ${formatNumber(run.sent)} · تُخطّي ${formatNumber(run.skipped)} · بلا رقم يصله واتساب ${formatNumber(run.unreachable)} · تعذّر ${formatNumber(run.failed)}`;
  return (
    <p className="muted" aria-live="polite">
      {figures}
      {run.state === 'stopped' ? ' · توقّف الإرسال قبل اكتماله، أعد التذكير لاحقًا' : ''}
    </p>
  );
}

/** M29: who the message is for, named on its row. Nothing shows for a public post. */
function AudiencePill({ post }: { post: Post }) {
  const audience = audienceOf(post);
  if (audience.type === 'all') return null;
  // M273: «لم يدفع · رائد الأعمال» — the payment state first, then the category when one is chosen.
  if (audience.type === 'persona') return audience.paid ? <Pill tone="gold">{paidLabel(audience.paid)} · {personaLabel(audience.persona)}</Pill> : <Pill tone="gold">لفئة {personaLabel(audience.persona)}</Pill>;
  if (audience.type === 'paid') return <Pill tone="gold">{paidLabel(audience.paid)}</Pill>;
  // M310: «لفئات محايد، العضوية الشرفية»
  if (audience.type === 'groups') return <Pill tone="gold">{audience.paid ? `${paidLabel(audience.paid)} · ` : 'لفئات '}{audience.groups.map(personaLabel).join('، ')}</Pill>;
  if (audience.type === 'partners') return <Pill tone="blue">شركاء النجاح</Pill>;
  // M296
  if (audience.type === 'unverified') return <Pill tone="gold">لغير الموثّقين على واتساب</Pill>;
  if (audience.type === 'member') return <Pill tone="gold">لعضو: {audience.name || `#${audience.contactId}`}</Pill>;
  const [first] = audience.members;
  if (audience.members.length === 1 && first) return <Pill tone="gold">لعضو: {first.name || `#${first.contactId}`}</Pill>;
  return <span title={audience.members.map((member) => member.name || `#${member.contactId}`).join('، ')}><Pill tone="gold">لأعضاء محددين: {audience.members.length}</Pill></span>;
}

/** M293: the notices the owner chose to go out with a scheduled publish. */
function scheduleNotices(schedule: PostSchedule): string {
  if (schedule.push && schedule.whatsapp) return 'إشعار التطبيق ورسالة واتساب';
  if (schedule.push) return 'إشعار التطبيق فقط';
  return schedule.whatsapp ? 'رسالة واتساب فقط' : 'بدون إشعار';
}

/** M293: a scheduled message's time on its card (Riyadh time), or the notice that its time passed with nothing sent. */
function ScheduleLine({ post }: { post: Post }) {
  const schedule = post.status === 'published' ? null : post.schedule;
  if (!schedule) return null;
  if (schedule.state === 'missed') return <p className="error">{`فات موعدها (${formatDateTime(schedule.at)}) ولم تُنشر، ولم يُرسل أي إشعار. اضغط «تعديل» لاختيار موعد جديد أو لنشرها الآن.`}</p>;
  return (
    <p className="event-line">
      {`🕓 موعد النشر: ${formatDateTime(schedule.at)} بتوقيت الرياض`} · <span>{scheduleNotices(schedule)}</span>
    </p>
  );
}

/** How the hand-over to the hub went: the websites' feed and the assistant hear a published post through it. */
function HubSync({ post }: { post: Post }) {
  const sync = post.hubSync;
  if (post.status !== 'published') return null;
  // A targeted message is private, and a poll cannot be voted on a website: both stay in the app.
  if (audienceOf(post).type !== 'all' || post.kind === 'poll' || post.kind === 'popup') return <Pill tone="muted">داخل التطبيق فقط</Pill>;
  if (!sync) return null;
  if (sync.state === 'ok') return <Pill tone="ok">وصل للمواقع والمستشار</Pill>;
  if (sync.state === 'unsupported') return <Pill tone="muted">المواقع تحتاج إضافة الهب 2.7.0</Pill>;
  return <Pill tone="danger">لم يصل للمواقع بعد · يُعاد عند التعديل التالي</Pill>;
}

/** M31: the poll's live numbers on its card. M278: ranked, the leader in gold, shares large, names one tap away. */
function PollResults({ post, picked = null, onPick }: { post: Post; picked?: string | null; onPick?: (optionId: string) => void }) {
  const results = post.pollResults;
  if (post.kind !== 'poll' || !results) return null;
  const total = results.totalVotes ?? 0;
  const ranked = [...results.options].sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0));
  const best = ranked[0]?.votes ?? 0;
  const left = results.closesAt && !results.closed ? timeLeft(results.closesAt) : null;
  return (
    <div className="poll-results">
      <div className="poll-chips">
        <span className="stat-chip gold">👥 المصوتون {formatNumber(total)}</span>
        {left ? <span className="stat-chip gold">⏳ {left}</span> : null}
        {results.closesAt ? <span className="stat-chip">{results.closed ? 'أُغلق' : 'يُغلق'} {formatEventDate(results.closesAt)}</span> : null}
        {results.resultsVisible ? null : <span className="stat-chip">النتائج للوحة فقط</span>}
      </div>
      {ranked.map((option) => {
        const votes = option.votes ?? 0;
        const share = total > 0 ? Math.round((votes / total) * 100) : 0;
        const top = best > 0 && votes === best;
        return (
          <div className={top ? 'poll-option top' : votes === 0 ? 'poll-option none' : 'poll-option'} key={option.id}>
            <div className="poll-head">
              <span className="poll-label" data-content="" dir="auto">
                {top ? <span className="lead-tag">★ الأعلى</span> : null}
                {option.label}
              </span>
              <span className="poll-share">
                <b>{share}%</b>
                <small>{votes === 0 ? 'لا أصوات' : counted(votes, ['صوت واحد', 'صوتان', 'أصوات', 'صوتًا'])}</small>
              </span>
            </div>
            <div className="bar"><span style={{ width: `${share}%` }} /></div>
            {/* M274: the names behind an option, one tap away (admins). */}
            {onPick && votes > 0 ? (
              <button type="button" className={picked === option.id ? 'names-pill on' : 'names-pill'} aria-pressed={picked === option.id} onClick={() => onPick(option.id)}>
                {picked === option.id ? 'إخفاء الأسماء' : `👥 ${votes === 1 ? 'اسم واحد' : votes === 2 ? 'اسمان' : `${formatNumber(votes)} ${votes % 100 >= 3 && votes % 100 <= 10 ? 'أسماء' : 'اسمًا'}`}`}
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** M278: «باقي …» while a poll closes within the week; null otherwise. A bare day lasts until it ends in Riyadh. */
function timeLeft(closesAt: string, now = Date.now()): string | null {
  const end = closesAt.length === 10 ? Date.parse(`${closesAt}T23:59:59+03:00`) : Date.parse(closesAt);
  const ms = end - now;
  if (!(ms > 0)) return null;
  const days = Math.floor(ms / 86_400_000);
  if (days >= 7) return null;
  if (days === 0) return `باقي ${counted(Math.max(1, Math.round(ms / 3_600_000)), ['ساعة واحدة', 'ساعتان', 'ساعات', 'ساعة'])}`;
  return `باقي ${counted(days, ['يوم واحد', 'يومان', 'أيام', 'يومًا'])}`;
}

/** Arabic counting: one, two, 3–10 (plural), 11 and over (singular accusative). */
function counted(count: number, [one, two, few, many]: [string, string, string, string]): string {
  if (count === 1) return one;
  if (count === 2) return two;
  return `${formatNumber(count)} ${count % 100 >= 3 && count % 100 <= 10 ? few : many}`;
}

/** M274: which rows of the follow-up list show — everyone, one state, or one poll option (`option:<id>`). */
type FollowView = 'all' | 'voted' | 'opened' | 'unopened' | `option:${string}`;
const FOLLOW_PAGE = 100;
const followState = (row: PostFollowRow): 'voted' | 'opened' | 'unopened' => (row.vote !== null ? 'voted' : row.opened ? 'opened' : 'unopened');

/**
 * M243 (owner: «اعرف مين فتح المقال ... واقدر اضغط علي العضو اشوف مين ده») + M274 (owner, 2026-11-25: «مش عارف مين فتح
 * ومين ما فتح… ومين سجل وسجل وين»): the message followed member by member. The admin unfolds every account of its
 * audience — who voted and for what, who only opened, who has not opened — filters it, and a name opens the member's
 * sheet; an option of the poll opens the names behind it. A moderator sees the numbers only.
 */
function Tracking({ post, isAdmin, children }: { post: Post; isAdmin: boolean; children?: ReactNode }) {
  const { openMember } = useShell();
  const [view, setView] = useState<FollowView | null>(null);
  const [data, setData] = useState<PostFollow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(FOLLOW_PAGE);
  const isPoll = post.kind === 'poll';
  const tracked = post.status === 'published' && post.kind !== 'popup';
  const canFollow = isAdmin && tracked;
  const count = post.opened ?? 0;
  const show = async (next: FollowView | null) => {
    const wasClosed = view === null;
    setView(next);
    setLimit(FOLLOW_PAGE);
    if (next === null || !wasClosed) return;
    setError(null);
    setData(null);
    try {
      setData(await api.postFollow(post.id));
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const rank = { voted: 0, opened: 1, unopened: 2 };
  const rows = [...(data?.rows ?? [])].sort(
    (a, b) => rank[followState(a)] - rank[followState(b)] || (b.opened?.last ?? '').localeCompare(a.opened?.last ?? '') || a.name.localeCompare(b.name, 'ar'),
  );
  const total = (state: 'voted' | 'opened' | 'unopened') => rows.filter((row) => followState(row) === state).length;
  const optionLabel = (id: string) => data?.options.find((option) => option.id === id)?.label ?? '';
  const shown = rows.filter((row) => (view === null || view === 'all' ? true : view.startsWith('option:') ? row.vote === view.slice(7) : followState(row) === view));
  const stateLabel = { voted: 'صوّت', opened: isPoll ? 'فتح ولم يصوّت' : 'فتح', unopened: 'لم يفتح' };
  const chip = (key: FollowView, text: string, number: number, long = false) => (
    <button key={key} type="button" className={`${view === key ? 'chip on' : 'chip'}${long ? ' long' : ''}`} aria-pressed={view === key} title={long ? text : undefined} onClick={() => void show(key)}>
      <span data-content={long ? '' : undefined} dir={long ? 'auto' : undefined}>{text}</span>
      <span className="num">{formatNumber(number)}</span>
    </button>
  );
  // M278: the follow-up opens from number tiles («فتحوا», «صوّتوا», then «واتساب» as `children`); the lists unfold under them.
  const following = view !== null && view !== 'voted' && !view.startsWith('option:');
  const votes = post.pollResults?.totalVotes ?? 0;
  return (
    <>
      <PollResults post={post} picked={view?.startsWith('option:') ? view.slice(7) : null} onPick={canFollow ? (optionId) => void show(view === `option:${optionId}` ? 'all' : `option:${optionId}`) : undefined} />
      {!tracked ? null : (
        <div className="stat-row">
          <button type="button" className={following ? 'stat-tile on' : 'stat-tile'} disabled={!canFollow} aria-expanded={canFollow ? following : undefined} onClick={() => void show(view === null ? 'all' : null)}>
            <span className="tile-label">👁 فتحوا</span>
            <b>{formatNumber(count)}</b>
            <span className="tile-note">{!canFollow ? (count === 0 ? 'لم يفتحها أحد بعد' : 'عضو') : view !== null ? 'إخفاء المتابعة' : 'متابعة بالأسماء'}</span>
          </button>
          {isPoll ? (
            <button type="button" className={view === 'voted' ? 'stat-tile on' : 'stat-tile'} disabled={!canFollow} aria-expanded={canFollow ? view === 'voted' : undefined} onClick={() => void show(view === 'voted' ? null : 'voted')}>
              <span className="tile-label">☑ صوّتوا</span>
              <b>{formatNumber(votes)}</b>
              <span className="tile-note">{count > 0 ? `${Math.min(100, Math.round((votes / count) * 100))}% ممن فتحوا` : 'لا أحد بعد'}</span>
              <span className="mini"><i style={{ width: `${count > 0 ? Math.min(100, (votes / count) * 100) : 0}%` }} /></span>
            </button>
          ) : null}
          {children}
          {view !== null && canFollow ? (
            <div className="stat-panel post-opens">
              {error ? <p className="muted">{error}</p> : null}
              {!error && data === null ? <p className="muted">جارٍ التحميل…</p> : null}
              {data ? (
                <>
                  <div className="chips" role="group" aria-label="تصفية المتابعة">
                    {chip('all', 'الكل', rows.length)}
                    {isPoll ? chip('voted', stateLabel.voted, total('voted')) : null}
                    {chip('opened', stateLabel.opened, total('opened'))}
                    {chip('unopened', stateLabel.unopened, total('unopened'))}
                  </div>
                  {isPoll ? (
                    <div className="chips" role="group" aria-label="حسب الاختيار">
                      {data.options.map((option) => chip(`option:${option.id}`, option.label, rows.filter((row) => row.vote === option.id).length, true))}
                    </div>
                  ) : null}
                  {data.complete ? null : <p className="muted hint">تعذّرت قراءة سجل الأعضاء الآن، فقائمة «لم يفتح» قد تكون ناقصة. أعد المحاولة بعد قليل.</p>}
                  {shown.length === 0 ? <p className="muted">لا يوجد أحد في هذه القائمة.</p> : null}
              <ul className="list">
                {shown.slice(0, limit).map((row) => (
                  <li key={row.contactId}>
                    <button type="button" className="list-row" onClick={() => openMember(row.contactId)}>
                      <span className="list-main">
                        <strong>{row.name || `حساب رقم ${row.contactId}`}</strong>
                        <span className="muted">
                          {personaLabel(row.persona) || 'محايد'}
                          {row.vote !== null ? <> · اختار: <span data-content="" dir="auto">{optionLabel(row.vote)}</span></> : null}
                          {row.opened ? <> · فتحها {formatDateTime(row.opened.last)}</> : null}
                          {row.opened && row.opened.count > 1 ? ` · ${counted(row.opened.count, ['مرة واحدة', 'مرتان', 'مرات', 'مرة'])} (أول مرة ${formatDateTime(row.opened.first)})` : ''}
                        </span>
                      </span>
                      <Pill tone={followState(row) === 'voted' ? 'ok' : followState(row) === 'opened' ? 'gold' : 'muted'}>{stateLabel[followState(row)]}</Pill>
                    </button>
                  </li>
                ))}
              </ul>
              {shown.length > limit ? <button type="button" className="link" onClick={() => setLimit(limit + FOLLOW_PAGE)}>عرض المزيد ({formatNumber(shown.length - limit)})</button> : null}
            </>
          ) : null}
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}

/** M274 (owner: «في رسالة توصل مع الاستفتاء مش ظاهرة»): the words the member reads, on the card — three lines, the rest on a tap. */
function BodyText({ post }: { post: Post }) {
  const [full, setFull] = useState(false);
  const text = post.body.trim();
  if (!text) return null;
  const long = text.length > 200 || text.split('\n').length > 3;
  return (
    <div className="post-body">
      <p className={full || !long ? 'prose' : 'prose clamp'} data-content="" dir="auto">{text}</p>
      {long ? <button type="button" className="link" onClick={() => setFull(!full)}>{full ? 'إخفاء النص' : 'عرض النص كاملًا'}</button> : null}
    </div>
  );
}

/**
 * M251 (owner: «اجباري يوصل لكل الناس على واتس اب»): where the message's WhatsApp notice stands — how many numbers it
 * reached, and by name the ones it has not: still on its way, held back by WhatsApp and being tried again, or refused.
 */
function WhatsappDelivery({ post }: { post: Post }) {
  const { openMember } = useShell();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<PostWhatsapp | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [showReached, setShowReached] = useState(false);
  // M278c (owner: «حالة واتس اب مش ظاهرة… لازم اضغط عليها»): the numbers load by themselves once the tile is on screen.
  const tile = useRef<HTMLButtonElement>(null);
  const tracked = post.status === 'published' && post.kind !== 'popup';
  useEffect(() => {
    const node = tile.current;
    if (!tracked || !node || data !== undefined) return;
    let alive = true;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      api
        .postOpens(post.id)
        .then((loaded) => (alive ? setData(loaded.whatsapp ?? null) : undefined))
        .catch((cause: unknown) => (alive ? setError(messageOf(cause)) : undefined));
    }, { rootMargin: '200px' });
    seen.observe(node);
    return () => {
      alive = false;
      seen.disconnect();
    };
  }, [tracked, post.id, data]);
  if (!tracked) return null;
  const names = new Map<number, string>();
  if (post.audience?.type === 'members') for (const member of post.audience.members) names.set(member.contactId, member.name);
  if (post.audience?.type === 'member') names.set(post.audience.contactId, post.audience.name);
  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next) return;
    setError(null);
    try {
      setData((await api.postOpens(post.id)).whatsapp ?? null);
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  /** M269: the member's name (the hub's), else the name the audience carries, else the account number. */
  const labelOf = (row: { to: string; contactId: number | null; name?: string | null }) =>
    row.name || (row.contactId !== null && names.get(row.contactId)) || (row.contactId !== null ? `حساب رقم ${row.contactId}` : `+${row.to}`);
  const reached = data?.reached ?? [];
  const total = data ? data.delivered + data.sent + data.retrying + data.failed : 0;
  // M342 (owner: «يظهرلي ايه السبب اللي مش بيخلي ناس كتير تستلم»): whoever did not get it, grouped by the reason —
  // each reason with its count, its members behind it. Meta's own answer never reaches this screen.
  const groupOf = (row: PostWhatsappRow) =>
    row.state === 'sent'
      ? 'في الطريق، لم يؤكد واتساب وصولها بعد'
      : row.state === 'retrying'
        ? 'حجبها واتساب مؤقتًا عن هذا الرقم، وتُعاد المحاولة تلقائيًا'
        : refusalText(row.reason);
  type Line = { key: string; contactId: number | null; label: string; note: string };
  const groups = new Map<string, Line[]>();
  const put = (group: string, line: Line) => groups.set(group, [...(groups.get(group) ?? []), line]);
  for (const row of data?.rows ?? []) put(groupOf(row), { key: `${row.to}-${row.at}`, contactId: row.contactId, label: labelOf(row), note: row.mailed ? `أُرسلت إلى بريده الإلكتروني بدلًا منها · ${formatDateTime(row.at)}` : formatDateTime(row.at) });
  for (const row of data?.missed ?? []) put(refusalText(row.reason), { key: `missed-${row.contactId}`, contactId: row.contactId, label: row.name || `حساب رقم ${row.contactId}`, note: 'لم تُرسل إليه رسالة واتساب' });
  // «أسباب أخرى» closes the list, whatever its size.
  const reasons = [...groups].sort((a, b) => Number(a[0] === refusalText('other')) - Number(b[0] === refusalText('other')) || b[1].length - a[1].length);
  const missedCount = data?.missed?.length ?? 0;
  // M278: a number tile next to «فتحوا»; its list unfolds under the tiles.
  return (
    <>
    <button ref={tile} type="button" className={open ? 'stat-tile on' : 'stat-tile'} aria-expanded={open} onClick={() => void toggle()}>
      <span className="tile-label">💬 واتساب</span>
      <b>{data && total > 0 ? formatNumber(data.delivered) : '—'}</b>
      <span className="tile-note">{data === undefined ? (error ? 'تعذّر التحميل، اضغط للمحاولة' : 'جارٍ التحميل…') : data && total > 0 ? `وصلت من ${formatNumber(total)}` : 'لا رسائل'}</span>
      {data && total > 0 ? <span className="mini wa"><i style={{ width: `${(data.delivered / total) * 100}%` }} /></span> : null}
    </button>
    {open ? (
    <div className="stat-panel post-opens">
      {open && error ? <p className="muted">{error}</p> : null}
      {open && !error && data === undefined ? <p className="muted">جارٍ التحميل…</p> : null}
      {open && !error && data !== undefined && total === 0 ? <p className="muted">لا توجد رسائل واتساب مسجلة لهذه الرسالة</p> : null}
      {open && data && total > 0 ? (
        <>
          <p className="muted">
            {[
              `وصلت إلى ${formatNumber(data.delivered)} من ${formatNumber(total)}`,
              data.sent ? `في الطريق: ${formatNumber(data.sent)}` : '',
              data.retrying ? `تُعاد المحاولة: ${formatNumber(data.retrying)}` : '',
              data.failed ? `لم تصل: ${formatNumber(data.failed)}` : '',
              missedCount ? `لم تُرسل إليهم: ${formatNumber(missedCount)}` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {reasons.length > 0 ? (
            <div className="reason-list">
              <p className="muted">لماذا لم تصل؟ اضغط على السبب لعرض أصحابه.</p>
              {reasons.map(([reason, lines]) => (
                <details key={reason} className="reason-fold">
                  <summary>
                    <span>{reason}</span>
                    <b className="num">{formatNumber(lines.length)}</b>
                  </summary>
                  <ul className="list">
                    {lines.map((line) => (
                      <li key={line.key}>
                        <button type="button" className="list-row" disabled={line.contactId === null} onClick={() => (line.contactId === null ? undefined : openMember(line.contactId))}>
                          <span className="list-main">
                            <strong dir="auto">{line.label}</strong>
                            <span className="muted">{line.note}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          ) : null}
          {reached.length > 0 ? (
            <>
              <button type="button" className="link" onClick={() => setShowReached(!showReached)} aria-expanded={showReached}>
                ✅ {showReached ? 'إخفاء من وصلتهم الرسالة' : `عرض من وصلتهم الرسالة (${formatNumber(reached.length)})`}
              </button>
              {showReached ? (
                <ul className="list">
                  {reached.map((row) => (
                    <li key={`${row.to}-${row.at}`}>
                      <button type="button" className="list-row" disabled={row.contactId === null} onClick={() => (row.contactId === null ? undefined : openMember(row.contactId))}>
                        <span className="list-main">
                          <strong dir="auto">{labelOf(row)}</strong>
                          <span className="muted">{`وصلت على واتساب · ${formatDateTime(row.at)}`}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </div>
    ) : null}
    </>
  );
}

/** «رسائل الإدارة»: messages and events. Publishing one reaches the app, the websites and the assistant together. */
export function Posts({ onEditing, isAdmin }: { onEditing: (editing: boolean) => void; isAdmin: boolean }) {
  const { signOut, notify } = useShell();
  const state = useLoad(() => api.posts(), []);
  // M342: «راسل هذا الاختيار» on the members page opens a new message with that selection's audience.
  const [startAudience] = useState<PostAudience | null>(() => (isAdmin ? composeWaiting() : null));
  const [editing, setEditing] = useState<Post | 'new' | null>(() => (isAdmin && composeWaiting() ? 'new' : null));
  useEffect(() => composeTaken(), []);
  // M342: «إرسال تذكير» first shows whom it reaches now on every channel, and why it leaves the others.
  const [reminding, setReminding] = useState<{ post: Post; target: string; channels: PostChannels | null; error: string | null } | null>(null);
  // The saved post replaces its row at once: a second edit must never start from the older copy,
  // because saving that copy would make the server remove the files uploaded in between.
  const [saved, setSaved] = useState<Post[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  // M278: tabs by kind, a search, and cards or rows — the last view stays for the next visit.
  const [filter, setFilter] = useState<PostKind | 'all'>('all');
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'grid' | 'list'>(() => {
    try { return localStorage.getItem('posts.view') === 'list' ? 'list' : 'grid'; } catch { return 'grid'; }
  });
  const pickView = (next: 'grid' | 'list') => {
    setView(next);
    try { localStorage.setItem('posts.view', next); } catch { /* private window: the choice lasts this visit only */ }
  };

  useEffect(() => {
    onEditing(editing !== null);
    return () => onEditing(false);
  }, [editing, onEditing]);

  // Closing or reloading the tab with the editor open asks first (the browser words the question itself). The
  // listener lives only while the editor does: a page that always has one loses the browser's back-forward cache.
  useEffect(() => {
    if (editing === null) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers ask only when this is set.
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [editing]);

  const devices = state.data?.devices ?? 0;
  const loaded = state.data?.posts ?? [];
  // M296: while a reminder for the unproven numbers is being sent (or was started a moment ago), its figures are read again.
  const sending = loaded.some((post) => audienceOf(post).type === 'unverified' && post.status === 'published' && (post.unverifiedRun ? post.unverifiedRun.state === 'running' : Date.now() - Date.parse(post.publishedAt ?? '') < 90_000));
  const reloadPosts = state.reload;
  useEffect(() => {
    if (!sending || editing) return undefined;
    const timer = window.setTimeout(reloadPosts, 4000);
    return () => window.clearTimeout(timer);
  }, [sending, editing, reloadPosts, state.data]);
  const mine = new Map(saved.map((post) => [post.id, post]));
  const rows = loaded.map((entry) => {
    const own = mine.get(entry.id);
    mine.delete(entry.id);
    return own && own.updatedAt > entry.updatedAt ? own : entry;
  });
  // What is left was saved a moment ago and the list has not brought it yet.
  const posts = [...mine.values(), ...rows];
  const counts = new Map<PostKind | 'all', number>([['all', posts.length]]);
  for (const post of posts) counts.set(post.kind ?? 'post', (counts.get(post.kind ?? 'post') ?? 0) + 1);
  const needle = query.trim();
  const shown = posts.filter((post) => (filter === 'all' || (post.kind ?? 'post') === filter) && (!needle || post.title.includes(needle) || post.body.includes(needle)));

  function fail(failure: unknown) {
    if (sessionOver(failure)) signOut();
    notify('error', messageOf(failure));
  }

  async function remove(post: Post) {
    if (!window.confirm(`حذف المنشور «${post.title}» نهائيًا؟`)) return;
    setBusyId(post.id);
    try {
      await api.deletePost(post.id);
      setSaved((current) => current.filter((entry) => entry.id !== post.id));
      notify('ok', 'تم حذف المنشور.');
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusyId(null);
    }
  }

  /** M296: the reminder button on a message for the unproven numbers — count, confirm, send; the figures land on the card. */
  async function remindUnverified(post: Post) {
    setBusyId(post.id);
    try {
      const count = (await api.postReach({ type: 'unverified' })).unverified ?? null;
      if (!count) return notify('error', 'تعذّر حساب غير الموثّقين الآن، فلم يُرسل شيء. أعد المحاولة بعد قليل.');
      // At night the server refuses with its own sentence, so nothing is asked.
      if (!count.night && !window.confirm(unverifiedConfirm(count))) return;
      const result = await api.notifyPost(post.id);
      notify(result.whatsapp === 'started' ? 'ok' : 'error', result.whatsapp === 'started' ? 'بدأ إرسال تذكير واتساب، وتظهر أعداده على الرسالة عند اكتماله.' : 'واتساب: غير مفعّل على هذا الخادم.');
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusyId(null);
    }
  }

  /** M269: «إرسال تذكير» — the app's notification and a WhatsApp notice, only to whoever did not open the message yet. */
  async function push(post: Post) {
    const audience = audienceOf(post);
    // M296: a second press for the unproven numbers shows the same figures as the first, and asks.
    if (audience.type === 'unverified') return void remindUnverified(post);
    const target = audience.type === 'all' ? 'جميع الأعضاء' : audience.type === 'persona' ? `فئة ${personaLabel(audience.persona)}${audience.paid ? ` (${paidLabel(audience.paid)})` : ''}` : audience.type === 'groups' ? `فئات ${audience.groups.map(personaLabel).join('، ')}${audience.paid ? ` (${paidLabel(audience.paid)})` : ''}` : audience.type === 'paid' ? `كل من حالته «${paidLabel(audience.paid)}»` : audience.type === 'partners' ? 'شركاء النجاح' : audience.type === 'member' ? `العضو ${audience.name || `#${audience.contactId}`}` : `الأعضاء المحددين (${audience.members.length})`;
    // M342: the figures of this very reminder, read from the server before anything leaves; the owner confirms on them.
    setReminding({ post, target, channels: null, error: null });
    try {
      const { channels } = await api.postRemindReach(post.id);
      setReminding((now) => (now?.post.id === post.id ? { ...now, channels } : now));
    } catch (failure) {
      if (sessionOver(failure)) return signOut();
      setReminding((now) => (now?.post.id === post.id ? { ...now, error: messageOf(failure) } : now));
    }
  }

  /** The reminder itself, after the owner read its figures and said yes. */
  async function sendReminder(post: Post) {
    setReminding(null);
    setBusyId(post.id);
    try {
      const result = await api.notifyPost(post.id);
      const app = result.sent > 0 ? `إشعار التطبيق: وصل إلى ${formatNumber(result.sent)} جهاز${result.failed ? `، وفشل ${formatNumber(result.failed)}` : ''}.` : result.failed ? `إشعار التطبيق: لم يصل إلى أي جهاز (فشل ${formatNumber(result.failed)}).` : 'إشعار التطبيق: لا يوجد جهاز يحتاج تذكيرًا.';
      const whatsapp = result.whatsapp === 'started' ? 'واتساب: بدأ الإرسال، وتظهر الأسماء تحت مربع «واتساب».' : result.whatsapp === 'night' ? 'واتساب: لم يُرسل لأن الوقت ليل، أعد التذكير بعد 8 صباحًا.' : 'واتساب: غير مفعّل على هذا الخادم.';
      notify(result.ok ? 'ok' : 'error', `${app} ${whatsapp}`);
      state.reload();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusyId(null);
    }
  }

  if (editing) {
    return (
      <PostEditor
        startAudience={editing === 'new' ? startAudience : null}
        isAdmin={isAdmin}
        post={editing === 'new' ? null : editing}
        onClose={(post) => {
          setEditing(null);
          if (!post) return;
          setSaved((current) => [post, ...current.filter((entry) => entry.id !== post.id)]);
          notify('ok', post.status !== 'published' && post.schedule?.state === 'pending' ? 'تمت جدولة النشر، وتخرج الرسالة في موعدها.' : post.kind === 'event' ? 'تم حفظ الفعالية.' : post.kind === 'poll' ? 'تم حفظ الاستفتاء.' : post.kind === 'popup' ? 'تم حفظ البوب أب.' : 'تم حفظ رسالة الإدارة.');
          state.reload();
        }}
      />
    );
  }

  return (
    <>
      {reminding ? (
        <Sheet title={reminding.post.kind === 'poll' ? 'تذكير من لم يصوّت' : 'تذكير من لم يفتح'} onClose={() => setReminding(null)} wide>
          <div className="stack">
            <p>{`تذكير بهذا المنشور إلى ${reminding.target}: إشعار على التطبيق ورسالة واتساب، ${reminding.post.kind === 'poll' ? 'لمن لم يصوّت بعد' : 'لمن لم يفتح الرسالة بعد'} فقط.`}</p>
            {reminding.error ? <p className="error" role="alert">{reminding.error}</p> : null}
            {!reminding.channels && !reminding.error ? <p className="muted" aria-live="polite">جارٍ حساب من يصله التذكير الآن…</p> : null}
            {reminding.channels ? <ChannelReach channels={reminding.channels} remind /> : null}
            <p className="muted">واتساب: رسالة واحدة في اليوم لكل رقم، ولا يُرسل ليلًا (من 10 مساءً إلى 8 صباحًا). الرسائل تُحتسب على حساب واتساب، ولا يمكن التراجع بعد الإرسال.</p>
            <div className="sheet-actions">
              <button type="button" onClick={() => setReminding(null)}>إلغاء</button>
              <button className="primary" type="button" disabled={!reminding.channels} onClick={() => void sendReminder(reminding.post)}>إرسال التذكير الآن</button>
            </div>
          </div>
        </Sheet>
      ) : null}
      <SectionHead title="أدوات التواصل" hint={state.data ? `الأجهزة المسجلة للإشعارات: ${formatNumber(devices)}` : undefined} onReload={state.reload} busy={state.loading}>
        <button className="primary" type="button" onClick={() => setEditing('new')}>أداة جديدة</button>
      </SectionHead>
      {/* M326: the visitors' devices are the admins' (the registry and its sends are closed to moderators). */}
      {isAdmin ? <Visitors /> : null}
      {state.data && devices === 0 ? <p className="muted">لم يسجّل أي جهاز للإشعارات بعد، فيذهب التذكير على واتساب فقط. يبدأ التسجيل بعد تثبيت نسخة التطبيق التي تدعم الإشعارات وتسجيل الدخول منها.</p> : null}
      <div className="posts-toolbar">
        <div className="chips" role="group" aria-label="نوع الأداة">
          {KIND_TABS.map((tab) => (
            <button key={tab.key} type="button" className={filter === tab.key ? 'chip on' : 'chip'} aria-pressed={filter === tab.key} onClick={() => setFilter(tab.key)}>
              {tab.label} <span className="count">{formatNumber(counts.get(tab.key) ?? 0)}</span>
            </button>
          ))}
        </div>
        <input className="posts-search" type="search" placeholder="بحث في العناوين والنصوص" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="chips" role="group" aria-label="طريقة العرض">
          <button type="button" className={view === 'grid' ? 'chip on' : 'chip'} aria-pressed={view === 'grid'} onClick={() => pickView('grid')}>كروت</button>
          <button type="button" className={view === 'list' ? 'chip on' : 'chip'} aria-pressed={view === 'list'} onClick={() => pickView('list')}>قائمة</button>
        </div>
      </div>
      <Async state={state} rows={5} empty={() => posts.length === 0} emptyText="لا توجد أدوات تواصل بعد.">
        {() => (
          shown.length === 0 ? <p className="muted">لا توجد نتائج لهذا البحث.</p> : (
          <ul className={view === 'grid' ? 'posts grid' : 'posts'}>
            {shown.map((post) => (
              <li key={post.id} className="card post-card">
                <PostCover post={post} />
                <div className="row">
                  <h2>{post.pinned ? '📌 ' : ''}{post.title}</h2>
                  <span className="pills">
                    {post.kind === 'event' ? <Pill tone="gold">فعالية</Pill> : null}
                    {post.kind === 'poll' ? <Pill tone="gold">استفتاء</Pill> : null}
                    {post.kind === 'popup' ? <Pill tone="gold">بوب أب</Pill> : null}
                    {(post.kind ?? 'post') === 'post' ? <Pill tone="muted">رسالة الإدارة</Pill> : null}
                    <AudiencePill post={post} />
                    {/* M293: a scheduled message is not published yet; one whose time passed unsent says so. */}
                    {post.status !== 'published' && post.schedule ? (
                      post.schedule.state === 'missed' ? <Pill tone="danger">فات موعدها</Pill> : <Pill tone="blue">مجدولة</Pill>
                    ) : (
                      <span className={post.status === 'published' ? 'badge on' : 'badge'}>{post.status === 'published' ? 'منشور' : 'مسودة'}</span>
                    )}
                  </span>
                </div>
                <ScheduleLine post={post} />
                {post.kind === 'event' && post.event ? <p className="event-line">{formatEventDate(post.event.date)}{post.event.place ? ` · ${post.event.place}` : ''}{post.event.onlineUrl ? ' · حضور عن بُعد' : ''}</p> : null}
                <p className="muted">
                  {post.status === 'published' ? `نُشر: ${formatDateTime(post.publishedAt)}` : `آخر تعديل: ${formatDateTime(post.updatedAt)}`}
                  {post.kind === 'popup' ? ` · ${post.popup?.until ? `يظهر حتى ${formatEventDate(post.popup.until)}` : 'يظهر حتى إلغاء نشره'}` : ''}
                  {post.notifiedAt ? ` · إشعار: ${formatDateTime(post.notifiedAt)}` : ''}
                  {post.images.length > 0 ? ` · صور: ${post.images.length}` : ''}
                  {post.video ? ' · فيديو مرفوع' : ''}
                </p>
                <BodyText post={post} />
                <HubSync post={post} />
                {post.status === 'published' && post.whatsappSkipped ? <Pill tone="danger">لم تُرسل رسالة واتساب عند النشر المجدول · أرسلها بزر التذكير</Pill> : null}
                {/* M347: first published at night — the WhatsApp notice waits for the morning, and the card says so. */}
                {post.status === 'published' && post.whatsappHeld?.state === 'waiting' ? <Pill tone="gold">يُرسل واتساب 8:00 ص</Pill> : null}
                {post.status === 'published' && post.whatsappHeld?.state === 'missed' ? <Pill tone="danger">لم تُرسل رسالة واتساب في الصباح · أرسلها بزر التذكير</Pill> : null}
                <UnverifiedRun post={post} />
                <Tracking post={post} isAdmin={isAdmin}>{isAdmin ? <WhatsappDelivery post={post} /> : null}</Tracking>
                {/* M278: the reminder leads, «تعديل» beside it, and «حذف» waits behind «⋯». */}
                <div className="card-actions">
                  {post.kind === 'popup' ? null : <button className="remind" type="button" onClick={() => void push(post)} disabled={busyId === post.id || post.status !== 'published'}>🔔 {post.kind === 'poll' ? 'تذكير من لم يصوّت' : audienceOf(post).type === 'unverified' ? 'تذكير غير الموثّقين' : 'تذكير من لم يفتح'}</button>}
                  <button type="button" onClick={() => setEditing(post)} disabled={busyId === post.id}>✎ تعديل</button>
                  <details className="more-menu">
                    <summary aria-label="المزيد" title="المزيد">⋯</summary>
                    <div className="menu">
                      <button className="danger-item" type="button" onClick={(e) => { (e.currentTarget.closest('details') as HTMLDetailsElement | null)?.removeAttribute('open'); void remove(post); }} disabled={busyId === post.id}>🗑 حذف</button>
                    </div>
                  </details>
                </div>
              </li>
            ))}
          </ul>
          )
        )}
      </Async>
    </>
  );
}
