/**
 * M366 «أضف صورتك الشخصية»: when the photo popup may open (plain rules, no React Native, so
 * `node --test scripts/m366-picture-offer.test.mjs` checks them).
 *
 * Owner, 2026-11-06 (M204): «متخليش الناس تمل منك وتمسح التطبيق». So: never while he wears his own photo, never in
 * the two weeks a new account has the home's «أضف صورتك» card (M350), at most THREE times per account on a phone,
 * at least FOURTEEN days apart, and only once the screen is free (the one automatic popup of a launch, M128).
 */
export const OFFER_MAX_SHOWS = 3;
export const OFFER_GAP_DAYS = 14;
const DAY_MS = 24 * 60 * 60_000;
/**
 * After a sign-in the face sign-in offer comes first (2.5 s, M365-2) and takes the launch; a launch it leaves free
 * gets this one a little later.
 */
export const PICTURE_SETTLE_MS = 20_000;
/** An app opened already signed in: the home and its film come first (owner, 2026-12-17: «اول شئ يكون الفيديو»). */
export const PICTURE_LAUNCH_SETTLE_MS = 45_000;

/** What this phone remembers per account: how many times it was shown, and when last (or when the card last stood). */
export type OfferMark = { shows: number; at: number };

export function parseMark(saved: string | null | undefined): OfferMark {
  try {
    const value = saved ? (JSON.parse(saved) as Partial<OfferMark>) : null;
    return { shows: Math.max(0, Math.floor(Number(value?.shows) || 0)), at: Math.max(0, Number(value?.at) || 0) };
  } catch {
    return { shows: 0, at: 0 };
  }
}

export function offerDue(mark: OfferMark, now: number): boolean {
  return mark.shows < OFFER_MAX_SHOWS && (!mark.at || now - mark.at >= OFFER_GAP_DAYS * DAY_MS);
}

/** The popup really appeared (its `onShow`). */
export function markShown(mark: OfferMark, now: number): OfferMark {
  return { shows: mark.shows + 1, at: now };
}

/** The home's «أضف صورتك» card stands for this account: the popup's two weeks count from the card's last day. */
export function markCardSeen(mark: OfferMark, now: number): OfferMark {
  return { shows: mark.shows, at: now };
}

export function pictureSettleMs(freshSignIn: boolean): number {
  return freshSignIn ? PICTURE_SETTLE_MS : PICTURE_LAUNCH_SETTLE_MS;
}

export type OfferReady = {
  accountId: number;
  /** He wears his own photo (or the answer is not in yet: null). */
  hasPhoto: boolean | null;
  onTabs: boolean;
  /** No number step is waiting (that comes first). */
  calm: boolean;
  /** No popup is up or deciding. */
  free: boolean;
  filmPlaying: boolean;
  /** The phone can give a picture at all: a found one, the camera or the photo picker. */
  anyChoice: boolean;
};

export function offerMayOpen(input: OfferReady): boolean {
  return Boolean(input.accountId) && input.hasPhoto === false && input.onTabs && input.calm && input.free && !input.filmPlaying && input.anyChoice;
}
