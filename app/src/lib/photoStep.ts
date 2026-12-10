import { loadSetting, saveSetting } from '@/lib/deviceStore';

/**
 * M350 (owner, 2026-12-10: «خلي في خطوة بعد ما يخلص تسجيل براحته خالص… يختار انه يرفع صورته»): the optional «أضف
 * صورتك» step is owed to a NEW account only — a registration marks it, exactly like the intro film (lib/introGate) —
 * and to that account once: «لاحقًا» or an uploaded photo closes it for good. An account that signs in on this phone
 * without having registered here (every older account) is never owed it.
 */
const DUE_KEY = 'investorsclub.photoStepDue';
const accountKey = (accountId: string): string => `investorsclub.photoStep.v1.${accountId}`;
const CLOSED = 'closed';
/** A registration's mark waits this long for its session; after that it is nobody's (a sign-up left half-way). */
const BIND_WINDOW_MS = 30 * 60_000;
/** The step is a welcome, not a standing reminder: two weeks after the sign-up it leaves by itself. */
const OFFER_DAYS = 14;

// Read synchronously the moment the new session is announced (the storage write is asynchronous).
let dueNow = 0;
// What this launch already decided per account, ahead of the asynchronous store; the questions are answered one at a
// time, so two of them asked together (a screen mounted twice) read the same answer.
const known = new Map<string, string>();
let queue: Promise<unknown> = Promise.resolve();

/** A brand-new account just registered. Called with `markIntroDue`, BEFORE the session is announced. */
export function markPhotoStepDue(now = Date.now()): void {
  dueNow = now;
  void saveSetting(DUE_KEY, String(now));
}

/** Is the step still owed to this account on this phone? The first call after a registration binds the mark to the account. */
export function photoStepOwed(accountId: string, now = Date.now()): Promise<boolean> {
  const answer = queue.then(() => decide(accountId, now));
  queue = answer.catch(() => undefined);
  return answer;
}

async function decide(accountId: string, now: number): Promise<boolean> {
  const saved = known.get(accountId) ?? (await loadSetting(accountKey(accountId)));
  if (saved === CLOSED) return false;
  let since = Number(saved) || 0;
  if (!since) {
    const due = dueNow || Number(await loadSetting(DUE_KEY)) || 0;
    if (!due) return false;
    dueNow = 0;
    void saveSetting(DUE_KEY, null);
    if (now - due > BIND_WINDOW_MS) return false;
    since = due;
    known.set(accountId, String(since));
    void saveSetting(accountKey(accountId), String(since));
  }
  if (now - since > OFFER_DAYS * 24 * 60 * 60_000) {
    closePhotoStep(accountId);
    return false;
  }
  return true;
}

/** «لاحقًا», or his own photo is up: the step never returns for this account. */
export function closePhotoStep(accountId: string): void {
  known.set(accountId, CLOSED);
  void saveSetting(accountKey(accountId), CLOSED);
}
