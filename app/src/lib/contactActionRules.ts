/**
 * M365-3: the rules of the notification buttons of a contact request, apart from everything native so that they are
 * tested by Node (`scripts/m365-contact-meet.test.mjs`). `lib/contactActions.ts` does the device's part.
 */
export const CONTACT_CATEGORY = 'contact_request';
export const ACTION_ACCEPT = 'accept';
export const ACTION_DECLINE = 'decline';
/** A press waits in the queue this long at most. */
export const KEEP_MS = 7 * 86_400_000;
const QUEUE_MAX = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type Pending = { id: string; accept: boolean; at: number };
export type Press = { id: string; accept: boolean; notificationId: string | null };

type RawResponse = { actionIdentifier?: unknown; notification?: { request?: { identifier?: unknown; content?: { data?: unknown; dataString?: unknown } } } };

/**
 * The request a pressed button answers; null for anything that is not one of the two buttons — a plain tap on the
 * notification (the system's default action), a silent push that woke the same background task, another button.
 * The response listener hands the notification's data as an object; the background task hands it as the system
 * kept it, Expo's data still a JSON string (`dataString`).
 */
export function readPress(raw: unknown): Press | null {
  const response = (raw ?? {}) as RawResponse;
  const action = response.actionIdentifier;
  if (action !== ACTION_ACCEPT && action !== ACTION_DECLINE) return null;
  const request = response.notification?.request;
  const content = request?.content;
  let data = content?.data as { requestId?: unknown } | null | undefined;
  if ((!data || typeof data !== 'object' || typeof data.requestId !== 'string') && typeof content?.dataString === 'string') {
    try {
      data = JSON.parse(content.dataString) as { requestId?: unknown };
    } catch {
      data = null;
    }
  }
  const id = data && typeof data === 'object' && typeof data.requestId === 'string' ? data.requestId : '';
  if (!UUID.test(id)) return null;
  return { id, accept: action === ACTION_ACCEPT, notificationId: typeof request?.identifier === 'string' ? request.identifier : null };
}

/** What the device kept, read back: only well-formed lines younger than `KEEP_MS`. */
export function cleanQueue(stored: unknown, now: number): Pending[] {
  if (!Array.isArray(stored)) return [];
  return stored.filter((entry): entry is Pending => {
    const line = entry as Partial<Pending> | null;
    return typeof line?.id === 'string' && UUID.test(line.id) && typeof line.accept === 'boolean' && typeof line.at === 'number' && now - line.at < KEEP_MS;
  });
}

/** One line per request: a later press on the same request replaces the earlier one. */
export function queueWith(queue: Pending[], press: { id: string; accept: boolean }, now: number): Pending[] {
  return [...queue.filter((entry) => entry.id !== press.id), { id: press.id, accept: press.accept, at: now }].slice(-QUEUE_MAX);
}

/**
 * What a failed answer means, from its HTTP status (0 = no connection). `gone`: the server will never take it — not
 * his request any more, another account on this phone, a malformed id. `later`: keep the line and try again — no
 * connection, a session that must be renewed (401), a number still to prove (403), a busy or failing server.
 */
export function failureOutcome(status: number): 'gone' | 'later' {
  if (status >= 400 && status < 500 && ![401, 403, 408, 426, 429].includes(status)) return 'gone';
  return 'later';
}
