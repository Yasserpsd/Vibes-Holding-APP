/**
 * M365-12: an agenda event as one phone-calendar entry, for the same hand-off the HQ booking uses
 * (`lib/calendar.ts`). Only type imports on purpose: the test loads this file with plain Node.
 */
import type { CalendarEvent } from '@/lib/calendar';

type AgendaDays = { title: string; date: string; dates?: string[]; time: string; endTime: string };

const DAY_MS = 86_400_000;
/** An event with a start and no end takes two hours in the calendar; the member can change it before saving. */
const DEFAULT_LENGTH_MS = 2 * 3_600_000;

/** The event's own https address: opens the app on it (M312 `/go/…`), or the store when the app is not there. */
export function agendaEventLink(id: string, production: boolean): string {
  return `https://${production ? 'api' : 'api-test'}.vibesholdingsa.com/go/agenda/${id}`;
}

/**
 * Event days and times are Riyadh's (UTC+3, no daylight saving). Consecutive days make one entry from the first
 * start to the last end; hand-picked days cannot share one entry, so it is the next day still ahead (the notes
 * list them all). No time = an all-day entry on the phone's own calendar day.
 */
export function agendaCalendarEvent(event: AgendaDays, extra: { location?: string; notes?: string; now: number }): CalendarEvent {
  const days = event.dates?.length ? [...event.dates].sort() : [event.date];
  const firstDay = days[0] ?? event.date;
  const consecutive = days.every((day, index) => index === 0 || Date.parse(`${day}T12:00:00Z`) - Date.parse(`${days[index - 1]}T12:00:00Z`) === DAY_MS);
  const riyadh = (day: string, time: string) => Date.parse(`${day}T${time}:00+03:00`);
  const endOfDay = (day: string) => riyadh(day, '23:59');
  const next = days.find((day) => endOfDay(day) >= extra.now) ?? days.at(-1) ?? firstDay;
  const from = consecutive ? firstDay : next;
  const to = consecutive ? (days.at(-1) ?? firstDay) : next;
  const base = { title: event.title, location: extra.location || undefined, notes: extra.notes || undefined };

  // Noon without an offset is the same calendar day on every phone.
  if (!event.time) return { ...base, start: `${from}T12:00:00`, end: `${to}T12:00:00`, allDay: true };

  const start = riyadh(from, event.time);
  const lastStart = riyadh(to, event.time);
  const written = event.endTime ? riyadh(to, event.endTime) : NaN;
  const end = written > lastStart ? written : lastStart + DEFAULT_LENGTH_MS;
  return { ...base, start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}
