import { useEffect, useState } from 'react';

import { api } from '../api';
import { daysText, formatDay, formatNumber, formatRelative } from '../format';
import type { Account, AccountFilter, AccountRow, EndsFilter, MembersView, PersonaFilter, WaFilter } from '../types';
import { AsyncPage, Chips, ErrorCard, Pill, SearchBox, SectionHead, useDebounced, useLoad, useShell, type Tone } from '../ui';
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

const PER_PAGE = 25;
const FILTERS: { value: AccountFilter; label: string }[] = [
  { value: 'all', label: 'الكل' },
  { value: 'registered', label: 'الحسابات المسجّلة' },
  // M337 (owner, 2026-12-08): the annual payers only; the honorary members have their own chip, the Success Partners their category.
  { value: 'member', label: 'أعضاء مدفوعون' },
  { value: 'honorary', label: 'العضوية الشرفية' },
  { value: 'unpaid', label: 'لم يدفع' },
  { value: 'expired', label: 'انتهت عضويتهم' },
  { value: 'publisher', label: 'موديريتور' },
  { value: 'admin', label: 'الإدارة' },
  { value: 'lead', label: 'عملاء محتملون' },
];

const STATES: Record<Account['state'], { label: string; tone: Tone }> = {
  member: { label: 'مدفوع ✓', tone: 'gold' },
  unpaid: { label: 'لم يدفع', tone: 'muted' },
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
          <span className="row-badge" aria-hidden="true">{PERSONA_ICON[account.persona] ?? '✦'}</span>
          <span className="row-main">
            <strong>{account.name || account.email || `حساب رقم ${account.id}`}</strong>
            <span className="muted member-contact">
              {account.phone ? <bdi dir="ltr" className="row-phone">{account.phone}</bdi> : account.email ? <bdi dir="ltr" className="row-email">{account.email}</bdi> : null}
              <span>آخر نشاط {formatRelative(account.last_at ?? account.created_at)}</span>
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

/** Every account of the hub: search, the states with their counts, and beside each annual member what he has left. The shell remounts it to open on another state. */
export function Members({ initial, stamp }: { initial: MembersView; stamp: number }) {
  const { setMembersView } = useShell();
  const [filter, setFilter] = useState<AccountFilter>(initial.state);
  const [persona, setPersona] = useState<PersonaFilter>(initial.persona);
  const [wa, setWa] = useState<WaFilter>(initial.wa);
  const [ends, setEnds] = useState<EndsFilter>(initial.ends);
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounced(text.trim());
  const state = useLoad(() => api.accounts({ q, state: filter, persona, wa, ends, page, perPage: PER_PAGE }), [q, filter, persona, wa, ends, page, stamp]);
  // M86: the category counts over ALL accounts — the buttons show them and a tap filters the list.
  const personas = useLoad(() => api.personas('all'), [stamp]);

  useEffect(() => setPage(1), [q, filter, persona, wa, ends]);
  // The address follows the chips (a reload or Back lands on the same list); a card of the home arrives through the same address.
  useEffect(() => setMembersView({ state: filter, persona, wa, ends }), [filter, persona, wa, ends, setMembersView]);

  const counts = state.data?.counts;
  const personaCount = (value: PersonaFilter): number | null =>
    personas.data ? (value === 'all' ? personas.data.total : (personas.data[value] ?? null)) : null;
  return (
    <>
      <SectionHead title="الأعضاء" hint={state.data ? `الحسابات في هذا العرض: ${formatNumber(state.data.total)}` : undefined} onReload={state.reload} busy={state.loading} />
      {/* M275: who holds which project. */}
      <SuccessPartnersBlock stamp={stamp} />
      <div className="filters">
        <SearchBox value={text} onChange={setText} placeholder="ابحث بالاسم أو البريد أو الجوال" />
        <Chips label="حالة الحساب" options={FILTERS.map((entry) => ({ ...entry, count: entry.value === 'registered' ? (counts?.all !== undefined ? counts.all : null) : (counts?.[entry.value] ?? null) }))} value={filter} onChange={setFilter} />
        <Chips label="الفئة" options={PERSONA_FILTERS.map((entry) => ({ ...entry, count: personaCount(entry.value) }))} value={persona} onChange={setPersona} />
        <Chips label="انتهاء العضوية" options={ENDS_FILTERS} value={ends} onChange={setEnds} />
        {/* M210: shown only when the hub answers the WhatsApp counts (2.28.4+). */}
        {counts && counts.wa_yes !== undefined ? (
          <Chips label="توثيق WhatsApp" options={WA_FILTERS.map((entry) => ({ ...entry, count: entry.value === 'all' ? null : (counts[entry.value === 'yes' ? 'wa_yes' : 'wa_no'] ?? null) }))} value={wa} onChange={setWa} />
        ) : null}
      </div>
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
