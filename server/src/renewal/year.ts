import { firstName } from '../companion/tips.js';
import type { HubContact } from '../hub/types.js';
import type { AppLang } from '../lang.js';
import { APP_STORE_URL, PLAY_STORE_URL } from '../legal/applink.js';
import { arabicDay, englishDay } from '../mail/notify.js';
import { isHonorary } from '../membership/honorary.js';
import { isPartner } from '../membership/partner.js';
import { DAY_MS, riyadhDay, riyadhDayStart } from '../riyadh.js';

/**
 * M305, on top of M299's renewal code: «عامك مع النادي» (the member's year, which he can share) and the club's
 * greeting on the anniversary of his joining. This file holds what is pure — the membership's first day, its
 * anniversaries, the window the year page counts, and the words. The sweep, the trace and the counting stay in
 * `service.ts` (one sender, one recap).
 *
 * The dates are the hub's (CLAUDE.md rule 2): the first day is read from what the hub answers, never kept as a
 * registry here. Nothing in these words sells (rule 3): no price, no pay link, no promised return, no money figure.
 */

/** The greeting still goes this many days after the anniversary (a missed sweep, a hub that did not answer); later it is skipped for good. */
export const ANNIVERSARY_LATE_DAYS = 2;
/** The greeting stays in the inbox, and on top of the year page, for this many days. */
export const ANNIVERSARY_TRACE_DAYS = 7;
/** The year page is offered once the membership is this old, and never tells less than this many days. */
export const YEAR_MIN_DAYS = 90;
/** The year page inside the app: the recap screen in its year view. */
export const YEAR_SCREEN = '/recap?view=year';

const DAY_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;
const leapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

function validDay(value: string | null | undefined): string | null {
  const day = String(value ?? '').slice(0, 10);
  return DAY_SHAPE.test(day) && Number.isFinite(riyadhDayStart(day)) ? day : null;
}

/** A day moved by whole calendar years; 29 February lands on the 28th in a year that has none. */
export function shiftYears(day: string, years: number): string {
  const parts = DAY_SHAPE.exec(day);
  if (!parts) return day;
  const year = Number(parts[1]) + years;
  const date = parts[2] === '02' && parts[3] === '29' && !leapYear(year) ? '28' : parts[3];
  return `${String(year).padStart(4, '0')}-${parts[2]}-${date}`;
}

/** Whole days from one Riyadh day to another (negative when `to` is earlier). */
export function dayGap(from: string, to: string): number {
  return Math.round((riyadhDayStart(to) - riyadhDayStart(from)) / DAY_MS);
}

/**
 * The Riyadh day the running membership began, from the hub's own answer: the honorary membership from the day it
 * was given, the Success Partners year from its own day, a paid one from its end date minus its days (M299's
 * derivation). A paid period of whole years is taken back by calendar years, so its anniversary is the same date.
 * null = the hub gave nothing to derive it from.
 */
export function membershipStart(contact: HubContact): string | null {
  if (isHonorary(contact)) return validDay(contact.honorary_since);
  if (isPartner(contact)) {
    const partner = validDay(contact.partner_since);
    if (partner) return partner;
  }
  const end = validDay(isPartner(contact) ? contact.partner_end || contact.member_end : contact.member_end);
  if (!end || !(contact.member_days > 0)) return null;
  const years = contact.member_days / 365;
  if (Number.isInteger(years)) return shiftYears(end, -years);
  return riyadhDay(riyadhDayStart(end) - contact.member_days * DAY_MS);
}

export type Anniversary = { date: string; years: number };

/** The anniversary of `start` that is today or passed no more than `late` days ago; null in the first year and on every other day. */
export function anniversaryNear(start: string, today: string, late: number): Anniversary | null {
  const startYear = Number(start.slice(0, 4));
  const thisYear = Number(today.slice(0, 4));
  for (const year of [thisYear, thisYear - 1]) {
    const years = year - startYear;
    if (years < 1) continue;
    const date = shiftYears(start, years);
    const age = dayGap(date, today);
    if (age >= 0 && age <= late) return { date, years };
  }
  return null;
}

export type YearWindow = {
  /** The first day the numbers count. */
  from: string;
  /** Whole years of membership behind the member today. */
  years: number;
  /** The window still starts at the membership's first day (nothing of an earlier year is left outside it). */
  whole: boolean;
};

/**
 * What «عامك مع النادي» counts: from the last anniversary until today — and, in the first YEAR_MIN_DAYS days after
 * an anniversary, from the one before it, so the page that the greeting opens tells the year that has just ended
 * and never a few empty days.
 */
export function yearWindow(start: string, today: string): YearWindow {
  let years = Math.max(0, Number(today.slice(0, 4)) - Number(start.slice(0, 4)));
  if (years > 0 && shiftYears(start, years) > today) years -= 1;
  const last = shiftYears(start, years);
  const back = years >= 1 && dayGap(last, today) < YEAR_MIN_DAYS;
  const from = back ? shiftYears(start, years - 1) : last;
  return { from, years, whole: from === start };
}

/** The greeting's words: formal Arabic or English, warm and short. `page` = the copy on top of the year page (it does not send the reader to itself). */
export function anniversaryWords(lang: AppLang, years: number, page = false): { title: string; body: string } {
  if (lang === 'en') {
    return {
      title: years <= 1 ? 'One year with the club' : `${years} years with the club`,
      body: page
        ? 'Congratulations on the anniversary of joining Investors Club. We are glad to have you with us.'
        : 'Congratulations on the anniversary of joining Investors Club. We are glad to have you with us. See your year with the club: your meetups, your relationships and what you took part in.',
    };
  }
  const span = years <= 1 ? 'عام' : years === 2 ? 'عامان' : years <= 10 ? `${years} أعوام` : `${years} عامًا`;
  return {
    title: `${span} على انضمامك إلى النادي`,
    body: page
      ? 'نهنئك بذكرى انضمامك إلى نادي المستثمرين، ونعتز بوجودك بيننا.'
      : 'نهنئك بذكرى انضمامك إلى نادي المستثمرين، ونعتز بوجودك بيننا. اطّلع على عامك مع النادي: لقاءاتك وعلاقاتك وما شاركت فيه.',
  };
}

/** The year's lines in the order of the story: the relationships and the meetups first. */
export const YEAR_ORDER = ['introductions', 'meetups', 'hqVisits', 'hqHours', 'partnerships', 'projects', 'services'] as const;
export type YearLineKey = (typeof YEAR_ORDER)[number];

/** `page` speaks to the member; `share` is what he says about himself when he shares it. */
const LINE_WORDS: Record<YearLineKey, Record<AppLang, { page: string; share: string }>> = {
  introductions: {
    ar: { page: 'تعارفات تمّت بينك وبين أعضاء النادي', share: 'تعارفات مع أعضاء النادي' },
    en: { page: 'Introductions made between you and club members', share: 'Introductions with club members' },
  },
  meetups: {
    ar: { page: 'لقاءات وورش أكّدت حضورك فيها', share: 'لقاءات وورش أكّدت حضوري فيها' },
    en: { page: 'Meetups and workshops you confirmed', share: 'Meetups and workshops I confirmed' },
  },
  hqVisits: {
    ar: { page: 'حجوزات مؤكدة في مقر النادي', share: 'حجوزات مؤكدة في مقر النادي' },
    en: { page: 'Confirmed bookings at the club venue', share: 'Confirmed bookings at the club venue' },
  },
  hqHours: {
    ar: { page: 'ساعات حجزتها في مقر النادي', share: 'ساعات حجزتها في مقر النادي' },
    en: { page: 'Hours you booked at the club venue', share: 'Hours I booked at the club venue' },
  },
  partnerships: {
    ar: { page: 'فرص شراكة أبديت اهتمامك بها', share: 'فرص شراكة أبديت اهتمامي بها' },
    en: { page: 'Partnership opportunities you showed interest in', share: 'Partnership opportunities I showed interest in' },
  },
  projects: {
    ar: { page: 'مشاريع فتحت بيانات التواصل معها', share: 'مشاريع اطّلعت على بيانات التواصل معها' },
    en: { page: 'Projects whose contact details you opened', share: 'Projects whose contact details I opened' },
  },
  services: {
    ar: { page: 'خدمات طلبتها', share: 'خدمات طلبتها' },
    en: { page: 'Services you requested', share: 'Services I requested' },
  },
};

export function yearLineText(key: YearLineKey, lang: AppLang): string {
  return LINE_WORDS[key][lang].page;
}

/**
 * The text the member shares: his first name and his own numbers only — never another member, a phone, an e-mail,
 * a price or a pay link. It ends with the app's public download line, the one the invitation text carries
 * (invites/service.ts), in the member's language.
 */
export function yearShareText(lang: AppLang, input: { name: string; since: string; lines: { key: YearLineKey; count: number }[] }): string {
  const en = lang === 'en';
  const first = firstName(input.name);
  const day = en ? englishDay(input.since) : arabicDay(input.since);
  const member = en ? `a member of the club since ${day}` : `عضو في نادي المستثمرين منذ ${day}`;
  const who = first ? `${first} — ${member}` : en ? `A member of the club since ${day}` : member;
  return [
    en ? 'My year with Investors Club' : 'عامي مع Investors Club',
    who,
    '',
    ...input.lines.map((line) => `• ${LINE_WORDS[line.key][lang].share}: ${line.count}`),
    '',
    en ? 'Relationships are your real capital.' : 'العلاقات هي رأس مالك الحقيقي.',
    '',
    en ? 'Download the app:' : 'حمّل التطبيق:',
    `iPhone: ${APP_STORE_URL}`,
    `Android: ${PLAY_STORE_URL}`,
  ].join('\n');
}
