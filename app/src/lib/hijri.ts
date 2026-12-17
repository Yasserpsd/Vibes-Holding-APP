/**
 * M365-13: the Hijri (Umm al-Qura) date that stands beside the Gregorian one on events and bookings.
 *
 * Pure table, no Intl: Hermes hands DateTimeFormat to the phone's own libraries, so the `islamic-umalqura`
 * calendar is not guaranteed to be the same (or there at all) on both platforms and every OS version.
 * The table is the month lengths of the Umm al-Qura calendar for 1440–1500 AH (2018-09-11 to 2077), dumped
 * from ICU's `islamic-umalqura`; `scripts/m365-calendar-hijri.test.mjs` compares every day of it with ICU.
 * No imports here on purpose: the test loads this file with plain Node.
 */

const FIRST_YEAR = 1440;
/** 1 Muharram 1440. */
const FIRST_DAY = Date.UTC(2018, 8, 11);
const DAY_MS = 86_400_000;

/** One entry per year; bit 0 = Muharram … bit 11 = Dhu al-Hijjah; a set bit is a 30-day month, else 29. */
// prettier-ignore
const MONTH_BITS = [
  0x2ba, 0x5b5, 0x5aa, 0xd55, 0xa9a, 0x92e, 0x26e, 0x55d, 0xada, 0x6d4,
  0x6a5, 0xb27, 0xa4d, 0x4ad, 0x56d, 0xb5a, 0x754, 0xf49, 0xe92, 0xd26,
  0xa56, 0x356, 0x6b5, 0xbaa, 0xb92, 0xb25, 0x68b, 0xa9b, 0x55a, 0xada,
  0x5b4, 0xda9, 0xb52, 0xa9a, 0x536, 0x276, 0x575, 0xaf2, 0x6d4, 0x6a9,
  0x555, 0x2ad, 0x4bd, 0x9ba, 0x574, 0xb69, 0xb52, 0xa95, 0x52d, 0xa5d,
  0x4da, 0xad9, 0x6b2, 0xe95, 0xe2a, 0xc96, 0x92e, 0xaad, 0x56a, 0xd65,
  0xd4a,
];

const MONTHS_AR = ['محرم', 'صفر', 'ربيع الأول', 'ربيع الآخر', 'جمادى الأولى', 'جمادى الآخرة', 'رجب', 'شعبان', 'رمضان', 'شوال', 'ذو القعدة', 'ذو الحجة'];
const MONTHS_EN = ['Muharram', 'Safar', 'Rabiʻ al-Awwal', 'Rabiʻ al-Akhir', 'Jumada al-Ula', 'Jumada al-Akhirah', 'Rajab', 'Shaʻban', 'Ramadan', 'Shawwal', 'Dhu al-Qaʻdah', 'Dhu al-Hijjah'];

export type HijriDate = { year: number; month: number; day: number };
export type HijriLang = 'ar' | 'en';

/** The Umm al-Qura date of a "2026-12-17" day (anything after the day is ignored); null when unreadable or outside the table. */
export function toHijri(isoDate: string): HijriDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!match) return null;
  let left = Math.round((Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) - FIRST_DAY) / DAY_MS);
  if (left < 0) return null;
  for (let y = 0; y < MONTH_BITS.length; y += 1) {
    const bits = MONTH_BITS[y] ?? 0;
    for (let m = 0; m < 12; m += 1) {
      const length = bits & (1 << m) ? 30 : 29;
      if (left < length) return { year: FIRST_YEAR + y, month: m + 1, day: left + 1 };
      left -= length;
    }
  }
  return null;
}

const monthName = (date: HijriDate, lang: HijriLang) => (lang === 'en' ? MONTHS_EN : MONTHS_AR)[date.month - 1] ?? '';
const full = (date: HijriDate, lang: HijriLang) => `${date.day} ${monthName(date, lang)} ${date.year} ${lang === 'en' ? 'AH' : 'هـ'}`;

/** A plain day as written; an exact time becomes its day on the Riyadh clock (UTC+3, no daylight saving). */
export function riyadhDayOf(value: string): string {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const at = Date.parse(text);
  return Number.isNaN(at) ? '' : new Date(at + 3 * 3_600_000).toISOString().slice(0, 10);
}

/** "2026-12-17" → «8 رجب 1448 هـ» ("8 Rajab 1448 AH"); '' when there is no answer, so the line is simply not drawn. */
export function formatHijri(isoDate: string, lang: HijriLang): string {
  const date = toHijri(isoDate);
  return date ? full(date, lang) : '';
}

/**
 * The Hijri twin of `formatEventDays`: ranges in words (never a hyphen between two numbers), hand-picked days
 * listed, and the month decided by the HIJRI month — days of one Gregorian month may fall in two Hijri ones.
 */
export function formatHijriDays(dates: string[] | undefined, date: string, lang: HijriLang): string {
  if (!dates || dates.length < 2) return formatHijri(date, lang);
  const days = dates.map(toHijri).filter((day): day is HijriDate => day !== null);
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last || days.length !== dates.length) return '';
  const en = lang === 'en';
  const sameMonth = days.every((day) => day.year === first.year && day.month === first.month);
  const consecutive = dates.every((day, index) => index === 0 || Date.parse(`${day}T12:00:00Z`) - Date.parse(`${dates[index - 1]}T12:00:00Z`) === DAY_MS);
  if (consecutive) {
    const start = sameMonth ? String(first.day) : full(first, lang);
    return en ? `${start} to ${full(last, lang)}` : `من ${start} إلى ${full(last, lang)}`;
  }
  if (sameMonth) {
    const head = days.slice(0, -1).map((day) => String(day.day));
    return en ? `${head.join(', ')} and ${full(last, lang)}` : `${head.join('، ')} و${full(last, lang)}`;
  }
  return days.map((day) => full(day, lang)).join(en ? ', ' : '، ');
}
