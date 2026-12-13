import { useEffect, useState } from 'react';

import { api, type PostAudience, type PostPaid, type PostReach } from '../api';
import { activeText, daysText, formatDay, formatNumber, formatRelative } from '../format';
import type { Account, AccountFilter, AccountRow, EndsFilter, MembersView, PersonaFilter, WaFilter } from '../types';
import { AsyncPage, Chips, ErrorCard, Pill, SearchBox, SectionHead, useDebounced, useLoad, useShell, type Tone } from '../ui';
import { ChannelReach, composeFor } from './Reach';
import type { PhotoFilter } from '../types';
import { SuccessPartnersBlock } from './SuccessPartners';

// M86 (owner): «اعرف كام مستثمر وكام رائد أعمال وكام محايد — بوتون أدوس عليها ويتفلتر لوحده».
const PERSONA_FILTERS: { value: PersonaFilter; label: string }[] = [
  { value: 'all', label: 'كل الفئات' },
  { value: 'neutral', label: 'محايد' },
  { value: 'entrepreneur', label: 'رائد أعمال' },
  { value: 'investor', label: 'مستثمر' },
  // M275 (owner, 2026-11-25): read from the membership, beside the category the member chose.
  { value: 'partners', label: 'شركاء النجاح' },
];

// The home cards «تنتهي خلال 7 أيام / 30 يومًا» open these (same words).
const ENDS_FILTERS: { value: EndsFilter; label: string }[] = [
  { value: 'all', label: 'الكل' },
  { value: '7', label: 'تنتهي خلال 7 أيام' },
  { value: '30', label: 'تنتهي خلال 30 يومًا' },
];

// M210 (owner, 2026-11-07: «يظهر عندي الأعضاء الموثقين عبر واتس اب والغير موثقين» — and in the dashboard for the admin).
const WA_FILTERS: { value: WaFilter; label: string }[] = [
  { value: 'all', label: 'الكل' },
  { value: 'yes', label: 'موثّق عبر WhatsApp' },
  { value: 'no', label: 'غير موثّق' },
];

// M350 (owner, 2026-12-10: «اعرف مين من داشبورد اللي رافع صورته وأشوفها»): the accounts whose OWN photo is up.
const PHOTO_FILTERS: { value: PhotoFilter; label: string }[] = [
  { value: 'all', label: 'الكل' },
  { value: 'own', label: 'رفعوا صورتهم' },
];

const PER_PAGE = 25;
const FILTERS: { value: AccountFilter; label: string }[] = [
  { value: 'all', label: 'الكل' },
  { value: 'registered', label: 'الحسابات المسجّلة' },
  // M337 (owner, 2026-12-08): the annual payers only; the honorary members have their own chip, the Success Partners their category.
  { value: 'member', label: 'أعضاء مدفوعون' },
  { value: 'honorary', label: 'العضوية الشرفية' },
  // M342 (owner, 2026-12-08): the two halves of «لم يدفع», each with its own number; the two may be held together.
  { value: 'unpaid', label: 'غير دافع' },
  { value: 'expired', label: 'انتهت عضويتهم' },
  { value: 'publisher', label: 'موديريتور' },
  { value: 'admin', label: 'الإدارة' },
  { value: 'lead', label: 'عملاء محتملون' },
];

const STATES: Record<Account['state'], { label: string; tone: Tone }> = {
  member: { label: 'مدفوع ✓', tone: 'gold' },
  unpaid: { label: 'غير دافع', tone: 'muted' },
  expired: { label: 'انتهت العضوية', tone: 'danger' },
  lead: { label: 'عميل محتمل', tone: 'muted' },
};

export function StatePill({ account }: { account: Pick<Account, 'state' | 'role' | 'honorary' | 'partner'> }) {
  // M205: the honorary membership reads as its own state, never as a paid subscription.
  // M271: and so does the Success Partners membership, in its own blue.
  const state = account.honorary
    ? { label: 'عضوية شرفية', tone: 'gold' as Tone }
    : account.partner
      ? { label: 'شركاء النجاح', tone: 'blue' as Tone }
      : (STATES[account.state] ?? { label: account.state, tone: 'muted' as Tone });
  return (
    <>
      <Pill tone={state.tone}>{state.label}</Pill>
      {account.role === 'admin' ? <Pill tone="gold">إدارة</Pill> : account.role === 'publisher' ? <Pill tone="gold">موديريتور</Pill> : null}
    </>
  );
}

/** "باقي 120 يومًا" for a dated membership, the plain fact for one without an end. */
/** M210: whether the account's CURRENT number is the one that received a WhatsApp code (hub 2.28.4+; nothing on an older hub). */
export function WaPill({ account }: { account: Pick<Account, 'phone_verified' | 'phone'> }) {
  if (account.phone_verified === undefined) return null;
  if (account.phone_verified === 1) return <Pill tone="ok">موثّق عبر WhatsApp</Pill>;
  return <Pill tone="danger">{account.phone ? 'غير موثّق' : 'غير موثّق — بدون جوال'}</Pill>;
}

export function memberLeft(account: Pick<Account, 'never_expires' | 'member_left' | 'member_end' | 'honorary' | 'partner' | 'partner_left'>): string {
  if (account.honorary) return 'شرفية مفتوحة';
  if (account.partner && account.partner_left != null) return `باقي ${daysText(account.partner_left)}`;
  if (account.never_expires) return 'بلا تاريخ انتهاء';
  if (account.member_left === null) return '—';
  return `باقي ${daysText(account.member_left)}`;
}

/** Today's adviser «رصيد». The hub answers null when it has no figure for the account: that never means "no limit". */
export function dailyLeft(account: Pick<Account, 'daily_left' | 'daily_limit'>): string {
  return account.daily_left === null ? '—' : `${formatNumber(account.daily_left)} من ${formatNumber(account.daily_limit)}`;
}

/** M116 (owner): the member's category, readable at a glance on the row and the sheet. */
export function personaLabel(persona: string | null | undefined): string | null {
  return PERSONA_FILTERS.find((entry) => entry.value === persona && !['all', 'partners'].includes(entry.value))?.label ?? null;
}

/** M279: the category as a small emblem — on the list row and at the top of the member sheet. */
export const PERSONA_ICON: Record<string, string> = { entrepreneur: '🚀', investor: '💼', neutral: '✦' };

/** M284b: also the rows of the members map country list. */
export function MemberRow({ account }: { account: AccountRow }) {
  const { openMember } = useShell();
  const member = account.state === 'member';
  const persona = personaLabel(account.persona);
  return (
    <li>
      <button type="button" className="member-row" onClick={() => openMember(account.id)}>
        {/* M280 (owner: «يكون ظاهر رقم الجوال مش ايميل»): one compact line — emblem, name with the number under it, the state pills. */}
        <span className="member-line">
          {/* M350: his own uploaded photo takes the emblem's place on the row (the category stays in its pill). */}
          {account.ownPhoto ? (
            <span className="row-badge row-photo" title="رفع صورته الشخصية"><img src={account.ownPhoto.url} alt="" loading="lazy" /></span>
          ) : (
          <span className="row-badge" aria-hidden="true">{PERSONA_ICON[account.persona] ?? '✦'}</span>
          )}
          <span className="row-main">
            <strong>{account.name || account.email || `حساب رقم ${account.id}`}</strong>
            <span className="muted member-contact">
              {account.phone ? <bdi dir="ltr" className="row-phone">{account.phone}</bdi> : account.email ? <bdi dir="ltr" className="row-email">{account.email}</bdi> : null}
              {/* M347: the member sheet's own «آخر نشاط» (the app's real activity); a list without it keeps the hub's time. */}
              <span>آخر نشاط {account.lastActiveAt !== undefined ? activeText(account.lastActiveAt, account.last_login_at) : formatRelative(account.last_at ?? account.created_at)}</span>
            </span>
          </span>
          <span className="pills">
            {persona ? <Pill tone="muted">{persona}</Pill> : null}
            <StatePill account={account} />
            <WaPill account={account} />
          </span>
        </span>
        {/* M116 (owner's «الحتة التنظيمية»): what this account cares about, right on the row. */}
        {account.interests?.length ? (
          <span className="pills" style={{ marginTop: 4 }}>
            {account.interests.map((label) => <Pill key={label} tone="gold">{label}</Pill>)}
          </span>
        ) : null}
        {member ? (
          <span className="member-facts">
            <span className={!account.never_expires && account.member_left !== null && account.member_left <= 7 ? 'fact alert' : 'fact'}>
              <i>العضوية</i>
              <b className="num">{memberLeft(account)}</b>
              {account.member_end && !account.never_expires ? <small>حتى {formatDay(account.member_end)}</small> : null}
            </span>
            <span className="fact">
              <i>رصيد المستشار اليوم</i>
              <b className="num">{dailyLeft(account)}</b>
            </span>
            <span className="fact">
              <i>رصيد بنك المشاريع</i>
              <b className="num">{account.pb ? `${formatNumber(account.pb.left)} من ${formatNumber(account.pb.left + account.pb.used)}` : '—'}</b>
              {account.pb ? <small>استخدم {formatNumber(account.pb.used)}</small> : null}
            </span>
          </span>
        ) : account.state === 'expired' && account.member_end ? (
          <span className="muted hint">انتهت في {formatDay(account.member_end)}</span>
        ) : null}
      </button>
    </li>
  );
}

/**
 * M342: the management message whose audience is this selection — a category, «أعضاء مدفوعون», «غير دافع»,
 * «انتهت عضويتهم» (or the two together), the Success Partners, the honorary members, or the numbers not proven on
 * WhatsApp. Null when no message audience says the same (a search, the staff, the leads, an ending date): nothing is
 * offered then rather than a near miss. `note` says where the message's audience is not the list's, in the owner's words.
 */
const PAIR: readonly AccountFilter[] = ['unpaid', 'expired'];
/** Is this chip of «حالة الحساب» lit? The pair is lit together under `unpaid_expired`. */
export const stateOn = (chip: AccountFilter, held: AccountFilter): boolean => chip === held || (held === 'unpaid_expired' && PAIR.includes(chip));
/** The state after a tap: every chip replaces the choice, except the pair — its two chips add up and let go one by one. */
export function stateAfter(chip: AccountFilter, held: AccountFilter): AccountFilter {
  if (!PAIR.includes(chip)) return chip;
  const on = PAIR.filter((half) => stateOn(half, held) !== (half === chip));
  return on.length === 2 ? 'unpaid_expired' : (on[0] ?? 'all');
}

export function audienceOfView(view: MembersView, q: string): { audience: PostAudience; note: string | null } | null {
  // M350: no message audience is «whoever uploaded a photo».
  if (view.photo === 'own') return null;
  if (q || view.ends !== 'all') return null;
  const open = view.state === 'all' || view.state === 'registered';
  if (view.wa === 'no' && open && view.persona === 'all') return { audience: { type: 'unverified' }, note: 'تذكير غير الموثّقين لا يشمل من وثّقت الإدارة رقمه ولا أصحاب العضوية الشرفية.' };
  if (view.wa !== 'all') return null;
  const honoraryOut = 'أصحاب العضوية الشرفية لا تصلهم رسائل الإدارة، فليسوا ضمن جمهور الرسالة.';
  if (view.persona === 'partners') return open ? { audience: { type: 'partners' }, note: null } : null;
  if (view.state === 'honorary') return view.persona === 'all' ? { audience: { type: 'groups', groups: ['honorary'] }, note: null } : null;
  // The chip and the message audience are the same people: «غير دافع» = never, «انتهت عضويتهم» = expired, both = unpaid.
  const PAID: Partial<Record<AccountFilter, PostPaid>> = { member: 'paid', unpaid: 'never', expired: 'expired', unpaid_expired: 'unpaid' };
  const paid = PAID[view.state] ?? null;
  if (!paid && !open) return null;
  const note = paid ? null : honoraryOut;
  if (view.persona !== 'all') return { audience: { type: 'persona', persona: view.persona, ...(paid ? { paid } : {}) }, note };
  return { audience: paid ? { type: 'paid', paid } : { type: 'all' }, note };
}

/**
 * M342 (owner, 2026-12-08: «يكون في تحديد فعلي للرقم الحقيقي اللي هرسله»): under the chips, whom a message to this
 * selection would really reach on every channel right now — the senders' own plan, counted — and the button that
 * opens a new message with this audience. Asked again a moment after every change of the chips.
 */
function SelectionReach({ view, q, total }: { view: MembersView; q: string; total: number | null }) {
  const target = audienceOfView(view, q);
  const key = target ? JSON.stringify(target.audience) : '';
  const [answer, setAnswer] = useState<{ key: string; reach: PostReach | null } | null>(null);
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    const timer = window.setTimeout(() => {
      api.postReach(JSON.parse(key) as PostAudience).then(
        (reach) => live && setAnswer({ key, reach }),
        () => live && setAnswer({ key, reach: null }),
      );
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key]);
  if (!target) {
    return <p className="reach-foot">الوصول الفعلي يظهر عند اختيار جمهور رسالة: فئة، أو «أعضاء مدفوعون»، أو «غير دافع»، أو «انتهت عضويتهم».</p>;
  }
  const channels = answer?.key === key ? (answer.reach?.channels ?? null) : undefined;
  const differs = channels?.audience != null && total !== null && channels.audience !== total;
  return (
    <section className="reach-card" aria-live="polite">
      <header>
        <h3>الوصول الفعلي لرسالة إلى هذا الاختيار</h3>
        {channels?.audience != null ? <span className="muted">{`جمهور الرسالة: ${formatNumber(channels.audience)} حسابًا`}</span> : null}
        <button className="primary" type="button" onClick={() => composeFor(target.audience)}>راسل هذا الاختيار</button>
      </header>
      {channels === undefined ? <p className="reach-foot">جارٍ حساب من تصلهم الرسالة…</p> : null}
      {channels === null ? <p className="reach-foot">تعذّر حساب الوصول الآن. أعد المحاولة بعد قليل.</p> : null}
      {channels ? <ChannelReach channels={channels} /> : null}
      {channels && differs && target.note ? <p className="reach-foot">{target.note}</p> : null}
    </section>
  );
}

/** Every account of the hub: search, the states with their counts, and beside each annual member what he has left. The shell remounts it to open on another state. */
export function Members({ initial, stamp }: { initial: MembersView; stamp: number }) {
  const { setMembersView, notify } = useShell();
  // M361 (owner, 2026-12-14): the selection on the screen as one Excel workbook, read at the tap.
  const [exporting, setExporting] = useState(false);
  const [filter, setFilter] = useState<AccountFilter>(initial.state);
  const [persona, setPersona] = useState<PersonaFilter>(initial.persona);
  const [wa, setWa] = useState<WaFilter>(initial.wa);
  const [ends, setEnds] = useState<EndsFilter>(initial.ends);
  // M350: «رفعوا صورتهم».
  const [photo, setPhoto] = useState<PhotoFilter>(initial.photo ?? 'all');
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounced(text.trim());
  const state = useLoad(() => api.accounts({ q, state: filter, persona, wa, ends, photo, page, perPage: PER_PAGE }), [q, filter, persona, wa, ends, photo, page, stamp]);
  // M342 (owner: «الأرقام دي تتغير… حسب الخانة اللي انا مختارها»): every chip's number for the selection held now —
  // one answer for the four rows, asked again when a chip or the search changes. Until it arrives the chips show the
  // numbers of the selection before it, dimmed.
  const facets = useLoad(() => api.accountFacets({ q, state: filter, persona, wa, ends, photo }), [q, filter, persona, wa, ends, photo, stamp]);

  useEffect(() => setPage(1), [q, filter, persona, wa, ends, photo]);
  // The address follows the chips (a reload or Back lands on the same list); a card of the home arrives through the same address.
  useEffect(() => setMembersView({ state: filter, persona, wa, ends, ...(photo === 'own' ? { photo } : {}) }), [filter, persona, wa, ends, photo, setMembersView]);

  const counted = facets.data;
  const total = counted?.total ?? state.data?.total ?? null;
  const chips = facets.loading ? 'filters counting' : 'filters';
  // No chip and no search = everything the dashboard holds; otherwise the file is this selection alone: one sheet, these accounts.
  const selected = Boolean(q) || filter !== 'all' || persona !== 'all' || wa !== 'all' || ends !== 'all' || photo !== 'all';
  const exportExcel = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { blob, fileName } = await api.exportExcel({ q, state: filter, persona, wa, ends, photo });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      notify('ok', 'تم تنزيل ملف Excel');
    } catch (failure) {
      notify('error', failure instanceof Error && failure.message ? failure.message : 'تعذّر تجهيز الملف الآن. أعد المحاولة بعد قليل.');
    } finally {
      setExporting(false);
    }
  };
  const reload = () => {
    state.reload();
    facets.reload();
  };
  return (
    <>
      <SectionHead title="الأعضاء" hint={total !== null ? `الحسابات في هذا العرض: ${formatNumber(total)}` : undefined} onReload={reload} busy={state.loading || facets.loading}>
        <button className="primary" type="button" onClick={exportExcel} disabled={exporting} title={selected ? 'ملف Excel فيه حسابات هذا الاختيار فقط، بأحدث البيانات لحظة الضغط' : 'ملف Excel واحد فيه الحسابات وكل ما يخصّها: النماذج والطلبات والمدفوعات وغيرها، بأحدث البيانات لحظة الضغط'}>
          {exporting ? 'جارٍ تجهيز الملف…' : selected ? 'تصدير هذا الاختيار إلى Excel' : 'تصدير كل البيانات إلى Excel'}
        </button>
      </SectionHead>
      {/* M275: who holds which project. */}
      <SuccessPartnersBlock stamp={stamp} />
      <div className={chips}>
        <SearchBox value={text} onChange={setText} placeholder="ابحث بالاسم أو البريد أو الجوال" />
        <div className="chips" role="group" aria-label="حالة الحساب">
          {FILTERS.map((entry) => {
            const on = stateOn(entry.value, filter);
            const count = counted?.state[entry.value];
            return (
              <button key={entry.value} type="button" className={on ? 'chip on' : 'chip'} aria-pressed={on} title={PAIR.includes(entry.value) ? 'يمكن اختيار «غير دافع» و«انتهت عضويتهم» معًا' : undefined} onClick={() => setFilter(stateAfter(entry.value, filter))}>
                {entry.label}
                {typeof count === 'number' ? <span className="num">{formatNumber(count)}</span> : null}
              </button>
            );
          })}
        </div>
        <Chips label="الفئة" options={PERSONA_FILTERS.map((entry) => ({ ...entry, count: counted?.persona[entry.value] ?? null }))} value={persona} onChange={setPersona} />
        <Chips label="انتهاء العضوية" options={ENDS_FILTERS.map((entry) => ({ ...entry, count: counted?.ends[entry.value] ?? null }))} value={ends} onChange={setEnds} />
        {/* M210: shown only when the hub says which numbers are proven on WhatsApp (2.28.4+). */}
        {counted?.wa ? (
          <Chips label="توثيق WhatsApp" options={WA_FILTERS.map((entry) => ({ ...entry, count: entry.value === 'all' ? null : counted.wa?.[entry.value] ?? null }))} value={wa} onChange={setWa} />
        ) : null}
        {/* M350: shown once the server says who uploaded a photo of his own. */}
        {counted?.photo ? (
          <Chips label="الصورة الشخصية" options={PHOTO_FILTERS.map((entry) => ({ ...entry, count: entry.value === 'own' ? counted.photo?.own ?? null : null }))} value={photo} onChange={setPhoto} />
        ) : null}
      </div>
      <SelectionReach view={{ state: filter, persona, wa, ends, photo }} q={q} total={total} />
      <AsyncPage state={state} onPage={setPage} rows={8} emptyText={q ? 'لا توجد حسابات تطابق البحث.' : 'لا توجد حسابات في هذه الحالة.'}>
        {(data) => (
          <>
            {data.pbError ? <ErrorCard error={{ code: data.pbError.code, message: `رصيد بنك المشاريع غير متاح الآن: ${data.pbError.message}` }} /> : null}
            <ul className="member-list">
              {data.items.map((account) => <MemberRow key={account.id} account={account} />)}
            </ul>
          </>
        )}
      </AsyncPage>
    </>
  );
}
