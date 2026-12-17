/**
 * M365-19 / M365-8: the clock of a member's own timezone. Availability windows are written as the member lives them
 * («الأحد 10:00–13:00» where he is), a meeting slot is one instant; this file reads an instant as a weekday and a
 * minute of the day in a named timezone. `Intl` does the daylight-saving work; nothing here keeps an offset.
 */
const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterOf(timeZone: string): Intl.DateTimeFormat | null {
  if (!formatters.has(timeZone)) {
    try {
      formatters.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
    } catch {
      formatters.set(timeZone, null);
    }
  }
  return formatters.get(timeZone) ?? null;
}

/** An IANA timezone name this server's `Intl` knows («Asia/Riyadh»). */
export function isTimeZone(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)*$/.test(value) && formatterOf(value) !== null;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export type LocalMoment = {
  /** `YYYY-MM-DD` where the member is. */
  date: string;
  /** 0 = Sunday … 6 = Saturday. */
  day: number;
  /** Minutes since the local midnight. */
  minutes: number;
};

/** An instant as the weekday and the minute of the day it is in `timeZone`; null for a timezone nobody knows. */
export function localMoment(ms: number, timeZone: string): LocalMoment | null {
  const formatter = formatterOf(timeZone);
  if (!formatter || !Number.isFinite(ms)) return null;
  const parts = new Map(formatter.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  const day = WEEKDAYS.indexOf(parts.get('weekday') ?? '');
  const hour = Number(parts.get('hour'));
  const minute = Number(parts.get('minute'));
  if (day < 0 || !Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return { date: `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`, day, minutes: (hour % 24) * 60 + minute };
}

/** «09:30» → 570; «24:00» (the end of a day) → 1440. NaN for anything else. */
export function minutesOf(clock: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) return Number.NaN;
  const value = Number(match[1]) * 60 + Number(match[2]);
  return value >= 0 && value <= 24 * 60 && Number(match[2]) < 60 ? value : Number.NaN;
}
