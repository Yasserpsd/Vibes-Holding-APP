import { riyadhDay, riyadhHour } from './riyadh.js';

/**
 * M294 «قائمة الانتظار» (owner, 2026-11-29): a FULL event or a FULL headquarters time offers a place in line.
 * When a seat frees, the first in line hears ONE app notification and the seat is held for him for
 * `WAITLIST_HOLD_MS`; if he does not take it, it goes to the next. Offers leave only between 08:00 and 22:00
 * Riyadh time (a seat freed at night is offered at 08:00), and an offer never repeats: the entry changes to
 * «offered» inside the store's write lock before the notification leaves.
 *
 * The two stores (agenda/service.ts, hq/service.ts) keep their own lines; these are the rules they share.
 */
export const WAITLIST_HOLD_MS = 12 * 60 * 60_000;
export const WAITLIST_OFFER_FROM_HOUR = 8;
export const WAITLIST_OFFER_UNTIL_HOUR = 22;
/** How often the server looks for a freed seat or a hold that ran out. */
export const WAITLIST_SWEEP_MS = 60_000;

/** True while an offer may leave (08:00 up to 22:00, Riyadh). */
export function offersOpen(now: number): boolean {
  const hour = riyadhHour(now);
  return hour >= WAITLIST_OFFER_FROM_HOUR && hour < WAITLIST_OFFER_UNTIL_HOUR;
}

/** What every entry of a line carries about its offer; both null while it still waits. */
export type WaitOffer = { offeredAt: string | null; holdUntil: string | null };

/** A seat is held for this entry right now. */
export function holdLive(entry: WaitOffer, now: number): boolean {
  return entry.holdUntil !== null && Date.parse(entry.holdUntil) > now;
}

/** The hold ran out: the entry leaves the line at the next sweep and counts for nothing meanwhile. */
export function holdOver(entry: WaitOffer, now: number): boolean {
  return entry.holdUntil !== null && Date.parse(entry.holdUntil) <= now;
}

/** The member's own place as the app shows it: his number among those still waiting, or the seat held for him. */
export type WaitlistView = { id: string; place: number; state: 'waiting' | 'offered'; holdUntil: string | null };

/**
 * The place of one entry in its own line. `line` = the entries of the same event or the same time IN STORED ORDER:
 * the stores only ever append, so the stored order is the order of arrival (two joins in one millisecond included).
 */
export function viewOf<T extends WaitOffer & { id: string }>(entry: T, line: T[], now: number): WaitlistView {
  if (holdLive(entry, now)) return { id: entry.id, place: 0, state: 'offered', holdUntil: entry.holdUntil };
  const waiting = line.filter((other) => other.holdUntil === null);
  return { id: entry.id, place: waiting.findIndex((other) => other.id === entry.id) + 1, state: 'waiting', holdUntil: null };
}

/** What one sweep did, by entry id: the offers that left and the holds that ran out. */
export type WaitlistSweep = { offered: string[]; expired: string[] };

/** `21:30` on the Riyadh clock, and the Riyadh day, of an instant: the notification says until when the seat is held. */
export function riyadhClock(ms: number): { day: string; time: string } {
  return { day: riyadhDay(ms), time: new Date(ms + 3 * 3_600_000).toISOString().slice(11, 16) };
}
