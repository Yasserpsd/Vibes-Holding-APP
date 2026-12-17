/**
 * M365-2: the plain rules of the face / fingerprint sign-in — who sees the gate's button and who is offered the
 * registration. No React and no native module here, so `scripts/m365-passkey-rules.test.mjs` pins them as they are.
 */

/** How a passkey sign-in on this phone ended (see `PasskeyProblem` in lib/passkey.ts). */
export type SignInOutcome = 'ok' | 'cancelled' | 'none' | 'unknown' | 'exists' | 'unavailable' | 'failed';

/**
 * Owner (2026-12-17: «خلي الزر يختفي عند اللي ما فعّلهاش»): the gate's «الدخول ببصمة الوجه» is drawn only on a phone
 * where the face sign-in is known to be on. Everyone else sees the gate exactly as it was.
 */
export function gateButtonShown(input: { usable: boolean; marked: boolean }): boolean {
  return input.usable && input.marked;
}

/**
 * What a sign-in attempt does to the phone's mark: a passkey that signed in sets it; a phone that holds none, or
 * whose passkey the club no longer accepts, loses it; a closed sheet or a network failure says nothing either way.
 */
export function markAfterSignIn(outcome: SignInOutcome, marked: boolean): boolean {
  if (outcome === 'ok') return true;
  if (outcome === 'none' || outcome === 'unknown') return false;
  return marked;
}

/** After the member removed passkeys: the mark goes when this phone's own passkey went, or when none is left at all. */
export function markAfterRemoval(input: { marked: boolean; hadOneHere: boolean; goneHere: boolean; left: number }): boolean {
  if (input.left === 0) return false;
  if (input.hadOneHere && input.goneHere) return false;
  return input.marked;
}

export type OfferState = '' | 'pending' | 'done';

/**
 * The one-time offer «سجّل بصمة الوجه وادخل بها», per account per phone. Owner (2026-12-17: «اعرض البصمة مرة واحدة على
 * الأعضاء المسجّلين دخول حاليًا»): a session that was already there when the app opened waits for the offer exactly as
 * a fresh sign-in or sign-up does. A session that began with a passkey is never offered what it already has, and an
 * offer that was shown once is never shown again.
 */
export function offerAfterSession(input: { byPasskey: boolean; current: OfferState }): OfferState {
  if (input.current === 'done' || input.byPasskey) return 'done';
  return 'pending';
}

/**
 * Whether the offer may open now. Never for a guest, never while the number is unproven, never over another popup or
 * a playing film, never away from the tabs, never where this phone already holds the account's passkey.
 */
export function offerMayOpen(input: {
  usable: boolean;
  accountId: number;
  onTabs: boolean;
  calm: boolean;
  free: boolean;
  filmPlaying: boolean;
  state: OfferState;
  hasPasskeyHere: boolean;
}): boolean {
  if (!input.usable || !input.accountId || !input.onTabs || !input.calm || !input.free || input.filmPlaying) return false;
  return input.state === 'pending' && !input.hasPasskeyHere;
}

/** After a sign-in the home settles for this long before the offer. */
export const OFFER_SETTLE_MS = 2_500;
/**
 * A member who opens the app already signed in meets his home and its film first (owner, 2026-12-17: «اول شئ يكون
 * الفيديو»): the offer waits this long on the tabs, and it never opens over a film that is playing.
 */
export const OFFER_LAUNCH_SETTLE_MS = 12_000;

export function offerSettleMs(freshSignIn: boolean): number {
  return freshSignIn ? OFFER_SETTLE_MS : OFFER_LAUNCH_SETTLE_MS;
}
