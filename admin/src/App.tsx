import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api, session, type Me } from './api';
import { LangSwitch } from './LangSwitch';
import { WhatsappAlert } from './WhatsappAlert';
import { Login } from './Login';
import { Affiliates } from './sections/Affiliates';
import { Agenda } from './sections/Agenda';
import { Discounts } from './sections/Discounts';
import { Home } from './sections/Home';
import { Interests } from './sections/Interests';
import { Journey } from './sections/Journey';
import { Audit, CardRequests, Invites, Leads, Mail, MemberRequests, PersonaRequests, Tickets, Workshops } from './sections/Lists';
import { HqBookings } from './sections/Hq';
import { Forms } from './sections/Forms';
import { MemberMail } from './sections/MemberMail';
import { Members } from './sections/Members';
import { People } from './sections/People';
import { MemberSheet } from './sections/MemberSheet';
import { Partners } from './sections/Partners';
import { Paylinks } from './sections/Paylinks';
import { Payments } from './sections/Payments';
import { Posts } from './sections/Posts';
import { Projects } from './sections/Projects';
import { Ratings } from './sections/Ratings';
import { Directory } from './sections/Directory';
import { Security } from './sections/Security';
import { SignupIssues } from './sections/SignupIssues';
import { Threads } from './sections/Threads';
import { Content } from './sections/Content';
import { Contracts } from './sections/Contracts'; // M365-18
import { HomeVideos } from './sections/HomeVideos';
import { News } from './sections/News';
import { MembersMap } from './sections/MembersMap';
import { Stats } from './sections/Stats';
import { Wording } from './sections/Wording';
import { parseView, viewQuery } from './membersView';
import { Boundary, Broken, Icon, ShellContext, Sheet, type IconName, type SectionKey, type Shell } from './ui';

const SECTIONS: { key: SectionKey; label: string; icon: IconName }[] = [
  { key: 'home', label: 'الرئيسية', icon: 'home' },
  // M232 (owner): «أدوات التواصل» — the first thing after the home.
  { key: 'posts', label: 'أدوات التواصل', icon: 'posts' },
  // Owner, 2026-12-05 («طلع الأعضاء… تحت ادوات التواصل يعني تبقي 3 اختيار بالظبط»): the members list is the third choice.
  { key: 'members', label: 'الأعضاء', icon: 'members' },
  // M284 (owner, 2026-11-27): the 3D globe of the accounts by country, right after the members list.
  { key: 'map', label: 'خريطة الأعضاء', icon: 'map' },
  // M315 (owner, 2026-12-01: «معرفتش منين اعرف طلبات التواصل… لازم نميزها جدا وتحطها في مكان لوحده» and «نماذج
  // التسجيل… صفحة مهمة جدا وطلعها فوق»): the members' contact requests in a place of their own, and the forms beside them.
  { key: 'contacts', label: 'طلبات التواصل', icon: 'people' },
  // M322 (owner, 2026-12-02: «شركاء النجاح عايزها تطلع برا لوحدها»): the Success Partners registrations (with the pitch file) and the partners themselves, in a page of their own.
  { key: 'success', label: 'شركاء النجاح', icon: 'partners' },
  { key: 'forms', label: 'نماذج التسجيل', icon: 'forms' },
  { key: 'stats', label: 'الإحصائيات', icon: 'stats' },
  { key: 'payments', label: 'المدفوعات', icon: 'payments' },
  { key: 'paylinks', label: 'روابط الدفع', icon: 'paylinks' },
  { key: 'discounts', label: 'أكواد الخصم', icon: 'discounts' },
  { key: 'interests', label: 'اهتمامات الأعضاء', icon: 'interests' },
  // M341 (owner, 2026-12-08): the paid member's steps card on the home and the answers to «كيف كانت تجربتك؟».
  { key: 'journey', label: 'تجربة العضو', icon: 'companion' },
  { key: 'signup', label: 'أسباب تعثّر التسجيل', icon: 'stats' },
  // M340 (owner, 2026-12-08: «تحكم كامل في اي مشروع»): every project of the Projects Bank, edited and deleted from here.
  { key: 'projects', label: 'بنك المشاريع', icon: 'projects' },
  { key: 'ratings', label: 'تقييمات المشاريع', icon: 'ratings' },
  { key: 'partners', label: 'شركاؤنا', icon: 'partners' },
  // M365-18: the contract templates the app's members open.
  { key: 'contracts', label: 'نماذج العقود', icon: 'content' },
  { key: 'cards', label: 'طلبات الكروت', icon: 'cards' },
  // M295: the cards of the app's members directory (the contact requests have their own section since M315).
  { key: 'directory', label: 'دليل الأعضاء', icon: 'members' },
  { key: 'invites', label: 'الدعوات', icon: 'invites' },
  { key: 'affiliates', label: 'ممثلو نادي المستثمرين', icon: 'partners' },
  { key: 'inbox', label: 'رسائل الأعضاء', icon: 'inbox' },
  { key: 'agenda', label: 'أجندة النادي', icon: 'agenda' },
  { key: 'hq', label: 'حجوزات المقر', icon: 'home' },
  { key: 'people', label: 'شخصية ومسيرة', icon: 'people' },
  { key: 'personas', label: 'طلبات تغيير الفئة', icon: 'members' },
  { key: 'workshops', label: 'تسجيلات الورش', icon: 'workshops' },
  { key: 'requests', label: 'طلبات الخدمات', icon: 'forms' },
  { key: 'tickets', label: 'التذاكر', icon: 'tickets' },
  { key: 'leads', label: 'العملاء المحتملون', icon: 'leads' },
  { key: 'threads', label: 'المحادثات', icon: 'threads' },
  { key: 'mail', label: 'البريد', icon: 'mail' },
  { key: 'audit', label: 'سجل الإجراءات', icon: 'audit' },
  { key: 'wording', label: 'نصوص التطبيق', icon: 'wording' },
  { key: 'content', label: 'محتوى التطبيق', icon: 'content' },
  // M362 (owner, 2026-12-14): the film at the top of each persona's home.
  { key: 'homevideos', label: 'فيديو أعلى الرئيسية', icon: 'content' },
  { key: 'news', label: 'مصادر الأخبار', icon: 'news' },
  { key: 'security', label: 'أمان الحساب', icon: 'security' },
  // M325 (owner, 2026-12-02: «عايز ألغي الذهب خالص»): the «تنبيه الذهب» section left the list — the server sends no gold push any more.
];
/** M140: what a moderator's dashboard holds besides the posts. */
const MODERATOR_SECTIONS: SectionKey[] = ['posts', 'security'];
/** A phone's bar holds four sections and «المزيد»; a desk's rail lists them all. */
const BAR: SectionKey[] = ['home', 'members', 'payments', 'threads'];
const LEAVE_EDITOR = 'لم تحفظ ما كتبته بعد. هل تترك الصفحة وتفقده؟';
const NOTICE_MS = 6000;

/** `#threads/45@12`: the section, the open conversation, and the member whose sheet is up. The phone's back button walks them. */
type Route = { section: SectionKey; thread: number | null; member: number | null; /** The members list's filters (`persona=investor`), kept in the address so a reload and Back keep them. */ filter: string };

function readRoute(): Route {
  const match = /^#?([a-z]+)(?:\/(\d+))?(?:@(\d+))?(?:\?([a-z0-9=&]*))?$/.exec(window.location.hash);
  const section = SECTIONS.find((entry) => entry.key === match?.[1])?.key ?? 'home';
  return { section, thread: section === 'threads' && match?.[2] ? Number(match[2]) : null, member: match?.[3] ? Number(match[3]) : null, filter: section === 'members' && match?.[4] ? match[4] : '' };
}

const toHash = (route: Route) => `#${route.section}${route.thread ? `/${route.thread}` : ''}${route.member ? `@${route.member}` : ''}${route.filter ? `?${route.filter}` : ''}`;

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(Boolean(session.get()));
  const [route, setRoute] = useState<Route>(readRoute);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [more, setMore] = useState(false);
  // M322 (owner, 2026-12-02: «يكون في زي رسالة بريد كده +1 +2… يعرفني ان هنا في شئ جديد»): what nobody of the team has touched yet, per section.
  const [waiting, setWaiting] = useState<Record<string, number>>({});
  // Bumped whenever the address (not a chip) changes the members list's filters, so the list opens again on them.
  const [membersTurn, setMembersTurn] = useState(0);
  const [stamp, setStamp] = useState(0);
  const editing = useRef(false);
  // The route on screen. After the phone's back button the address has already moved on; this has not.
  const shown = useRef(route);
  shown.current = route;
  // True when the sheet was opened from inside the page: closing it then steps back instead of piling history up.
  const pushedMember = useRef(false);
  // The same for a conversation opened from its list.
  const pushedThread = useRef(false);

  const signOut = useCallback(() => {
    session.set(null);
    setMe(null);
  }, []);

  useEffect(() => {
    if (!session.get()) return;
    api
      .me()
      .then((result) => (result.me.isAdmin || result.me.isModerator ? setMe(result.me) : signOut()))
      .catch(() => signOut())
      .finally(() => setChecking(false));
  }, [signOut]);

  /** Leaving the posts section with the editor open drops the draft and its uploads: whoever asks to leave, the owner is asked once. */
  const mayLeave = useCallback((next: Route): boolean => {
    if (!editing.current || next.section === shown.current.section) return true;
    if (!window.confirm(LEAVE_EDITOR)) return false;
    editing.current = false;
    return true;
  }, []);

  useEffect(() => {
    const onHash = () => {
      const next = readRoute();
      if (!mayLeave(next)) {
        // The back button has moved the address already: the editor's own address goes back on top, and nothing on screen changes.
        window.history.pushState(null, '', toHash(shown.current));
        return;
      }
      if (!next.member) pushedMember.current = false;
      if (!next.thread) pushedThread.current = false;
      if (next.filter !== shown.current.filter) setMembersTurn((value) => value + 1);
      shown.current = next;
      setRoute(next);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [mayLeave]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // A section opens at its top; without this the page keeps the scroll position of the section before it.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route.section]);

  /** Moves to another address. False when nothing was pushed: the owner stayed in the editor, or is there already. */
  const go = useCallback(
    (next: Route): boolean => {
      if (!mayLeave(next)) return false;
      setMore(false);
      if (toHash(next) === toHash(readRoute())) return false;
      window.location.hash = toHash(next);
      return true;
    },
    [mayLeave],
  );

  /** Closes what was opened over a page: one step back when the page itself pushed it, else the address is rewritten in place. */
  const stepBack = useCallback((pushed: { current: boolean }, to: Route) => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
      return;
    }
    window.history.replaceState(null, '', toHash(to));
    shown.current = to;
    setRoute(to);
  }, []);
  const closeMember = useCallback(() => stepBack(pushedMember, { ...readRoute(), member: null }), [stepBack]);
  const closeThread = useCallback(() => stepBack(pushedThread, { section: 'threads', thread: null, member: null, filter: '' }), [stepBack]);

  /** A conversation picked from the list. Beside an open one (a desk shows both) it takes that one's place, so back always leads to the list. */
  const pickThread = useCallback(
    (contactId: number) => {
      const next: Route = { section: 'threads', thread: contactId, member: null, filter: '' };
      if (shown.current.section !== 'threads' || !shown.current.thread) {
        if (go(next)) pushedThread.current = true;
        return;
      }
      if (shown.current.thread === contactId) return;
      window.history.replaceState(null, '', toHash(next));
      shown.current = next;
      setRoute(next);
    },
    [go],
  );

  const shell = useMemo<Shell>(
    () => ({
      signOut,
      notify: (kind, text) => setNotice({ kind, text }),
      openMember: (contactId) => {
        if (go({ ...readRoute(), member: contactId })) pushedMember.current = true;
      },
      openMembers: (view) => {
        setMembersTurn((value) => value + 1);
        go({ section: 'members', thread: null, member: null, filter: viewQuery(view ?? {}) });
      },
      // A chip on the members list: the address follows in place (no new history entry), the list itself already shows it.
      setMembersView: (view) => {
        const next: Route = { ...readRoute(), filter: viewQuery(view) };
        if (toHash(next) === toHash(readRoute())) return;
        window.history.replaceState(null, '', toHash(next));
        shown.current = next;
        setRoute(next);
      },
      openSection: (section) => go({ section, thread: null, member: null, filter: '' }),
      openThread: (contactId) => {
        // The sheet was opened from this very conversation: closing it is the whole way back.
        if (shown.current.section === 'threads' && shown.current.thread === contactId && shown.current.member) return closeMember();
        if (!go({ section: 'threads', thread: contactId, member: null, filter: '' })) return;
        // Reached from a member's sheet, not from the list: the arrow in the conversation then rewrites the address instead of stepping back into the sheet.
        pushedMember.current = false;
        pushedThread.current = false;
      },
    }),
    [signOut, go, closeMember],
  );

  // The counters: read at sign-in, at every change of section (the work just done there shows at once) and once a minute.
  const isAdmin = me?.isAdmin === true;
  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    const load = () => void api.attention().then((answer) => alive && setWaiting(answer.counts)).catch(() => undefined);
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [isAdmin, route.section]);
  const waitingTotal = Object.values(waiting).reduce((sum, count) => sum + count, 0);
  // The browser tab says it too, so a parked tab still calls for a look.
  const baseTitle = useRef(document.title);
  useEffect(() => {
    document.title = isAdmin && waitingTotal > 0 ? '(' + waitingTotal + ') ' + baseTitle.current : baseTitle.current;
  }, [isAdmin, waitingTotal]);

  const onEditing = useCallback((value: boolean) => {
    editing.current = value;
  }, []);

  if (checking) return <main className="login"><p className="muted">جارٍ التحميل…</p></main>;
  if (!me) return <Login onSignedIn={setMe} />;

  // M28: a moderator's dashboard is the posts section alone; any other address lands there too.
  const sections = me.isAdmin ? SECTIONS : SECTIONS.filter((entry) => MODERATOR_SECTIONS.includes(entry.key));
  const bar = me.isAdmin ? BAR : sections.map((entry) => entry.key);
  const section = me.isAdmin || MODERATOR_SECTIONS.includes(route.section) ? route.section : 'posts';
  const inBar = bar.includes(section);
  const navButton = (entry: (typeof SECTIONS)[number]) => (
    <button key={entry.key} type="button" className={entry.key === section ? 'nav-item on' : 'nav-item'} aria-current={entry.key === section ? 'page' : undefined} onClick={() => shell.openSection(entry.key)}>
      <Icon name={entry.icon} />
      <span>{entry.label}</span>
      {waiting[entry.key] ? <bdi className="nav-badge num" title="بانتظار المتابعة">{'+' + waiting[entry.key]}</bdi> : null}
    </button>
  );
  const waitingSections = sections.filter((entry) => (waiting[entry.key] ?? 0) > 0);
  const hiddenWaiting = waitingSections.filter((entry) => !bar.includes(entry.key)).reduce((sum, entry) => sum + (waiting[entry.key] ?? 0), 0);
  const logout = () => void api.logout().catch(() => undefined).finally(signOut);

  return (
    <ShellContext.Provider value={shell}>
      <div className="app">
        <aside className="rail">
          <div className="brand">
            <strong>نادي المستثمرين</strong>
            <span>لوحة الإدارة</span>
          </div>
          <nav className="rail-nav" aria-label="أقسام اللوحة">{sections.map(navButton)}</nav>
          <div className="rail-foot">
            <span className="muted">{me.name || me.email}{me.isAdmin ? '' : ' — موديريتور'}</span>
            <LangSwitch />
            <button className="link" type="button" onClick={logout}>خروج</button>
          </div>
        </aside>

        <header className="topbar">
          <div className="brand">
            <strong>نادي المستثمرين</strong>
            <span>لوحة الإدارة</span>
          </div>
          <span className="muted topbar-name">{me.name}</span>
          <LangSwitch />
          <button className="icon-button" type="button" onClick={logout} aria-label="خروج">
            <Icon name="logout" size={18} />
          </button>
        </header>

        <main className="main">
          {me.isAdmin ? <WhatsappAlert /> : null}
          {notice ? (
            <p className={`toast ${notice.kind}`} role="status">
              <span>{notice.text}</span>
              <button className="icon-button" type="button" onClick={() => setNotice(null)} aria-label="إخفاء">
                <Icon name="close" size={14} />
              </button>
            </p>
          ) : null}
          {/* A section that throws while drawing shows a card in its place: the bars around it keep working, and another address tries again. */}
          <Boundary key={section} watch={route.thread}>
            {section === 'home' && me.isAdmin && waitingSections.length ? (
              <section className="card" aria-label="يحتاج انتباهك">
                <h3>يحتاج انتباهك</h3>
                <p className="muted">هذه الأقسام فيها ما لم يتابعه أحد من الفريق بعد. اضغط القسم لفتحه.</p>
                <div className="attention-list">
                  {waitingSections.map((entry) => (
                    <button key={entry.key} type="button" onClick={() => shell.openSection(entry.key)}>
                      <span>{entry.label}</span>
                      <bdi className="nav-badge num">{'+' + waiting[entry.key]}</bdi>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            {section === 'home' ? <Home stamp={stamp} /> : null}
            {section === 'stats' ? <Stats /> : null}
            {section === 'map' ? <MembersMap /> : null}
            {section === 'members' ? <Members key={membersTurn} initial={parseView(route.filter)} stamp={stamp} /> : null}
            {section === 'payments' ? <Payments /> : null}
            {section === 'paylinks' ? <Paylinks /> : null}
            {section === 'discounts' ? <Discounts /> : null}
            {section === 'interests' ? <Interests /> : null}
            {section === 'journey' ? <Journey /> : null}
            {section === 'signup' ? <SignupIssues /> : null}
            {section === 'projects' ? <Projects /> : null}
            {section === 'ratings' ? <Ratings /> : null}
            {section === 'partners' ? <Partners /> : null}
            {section === 'contracts' ? <Contracts /> : null}
            {section === 'cards' ? <CardRequests /> : null}
            {section === 'contacts' ? <Directory only="requests" /> : null}
            {section === 'directory' ? <Directory only="members" /> : null}
            {section === 'invites' ? <Invites /> : null}
            {section === 'affiliates' ? <Affiliates /> : null}
            {section === 'inbox' ? <MemberMail /> : null}
            {section === 'agenda' ? <Agenda /> : null}
            {section === 'hq' ? <HqBookings /> : null}
            {section === 'people' ? <People /> : null}
            {section === 'personas' ? <PersonaRequests /> : null}
            {section === 'workshops' ? <Workshops /> : null}
            {section === 'success' ? <Forms scope="success" stamp={stamp} /> : null}
            {section === 'forms' ? <Forms scope="others" stamp={stamp} /> : null}
            {section === 'requests' ? <MemberRequests /> : null}
            {section === 'tickets' ? <Tickets /> : null}
            {section === 'leads' ? <Leads /> : null}
            {section === 'threads' ? <Threads openId={route.thread} onOpen={pickThread} onClose={closeThread} /> : null}
            {section === 'mail' ? <Mail /> : null}
            {section === 'audit' ? <Audit /> : null}
            {section === 'posts' ? <Posts onEditing={onEditing} isAdmin={me.isAdmin} /> : null}
            {section === 'wording' ? <Wording /> : null}
            {section === 'content' ? <Content /> : null}
            {section === 'homevideos' ? <HomeVideos /> : null}
            {section === 'news' ? <News /> : null}
            {section === 'security' ? <Security /> : null}
          </Boundary>
        </main>

        <nav className="tabbar" aria-label="أقسام اللوحة">
          {sections.filter((entry) => bar.includes(entry.key)).map(navButton)}
          {sections.length > bar.length ? (
            <button type="button" className={!inBar || more ? 'nav-item on' : 'nav-item'} aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(true)}>
              <Icon name="more" />
              <span>المزيد</span>
              {hiddenWaiting ? <bdi className="nav-badge num">{'+' + hiddenWaiting}</bdi> : null}
            </button>
          ) : null}
        </nav>

        {more ? (
          <Sheet title="كل الأقسام" onClose={() => setMore(false)}>
            <nav className="more-nav" aria-label="باقي الأقسام">{sections.filter((entry) => !bar.includes(entry.key)).map(navButton)}</nav>
          </Sheet>
        ) : null}

        {me.isAdmin && route.member ? (
          <Boundary key={route.member} fallback={(retry) => <Sheet title="بيانات الحساب" onClose={closeMember}><Broken onRetry={retry} /></Sheet>}>
            <MemberSheet contactId={route.member} onClose={closeMember} onChanged={() => setStamp((value) => value + 1)} />
          </Boundary>
        ) : null}
      </div>
    </ShellContext.Provider>
  );
}
