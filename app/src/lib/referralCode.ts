/**
 * M313: reading a representative's code out of a deep link, a Play install referrer and the iPhone clipboard.
 * Plain functions with no React Native import, so they are checked on their own (see lib/referral.ts).
 */

/** What a link may carry: the short code, an old alias or the membership number — the server resolves them all. */
const LINK_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,29}$/;
/** What the clipboard may give: today's short code only (three letters and a digit 2–9). */
const PASTED_CODE = /^[A-Za-z]{3}[2-9]$/;

/** `/r/FAR2` (what `linkTarget` makes of `…/go/r/far2`) → `FAR2`; anything else → null. */
export function referralCodeFromTarget(target: string | null | undefined): string | null {
  const match = /^\/r\/([^/?#]+)\/?(?:\?.*)?$/.exec(target ?? '');
  const code = match?.[1] ?? '';
  return LINK_CODE.test(code) ? code.toUpperCase() : null;
}

/** The code inside a Play install referrer (`ic_ref=FAR2&utm_source=…`), or null. */
export function referralCodeFromReferrer(referrer: string | null | undefined): string | null {
  for (const pair of (referrer ?? '').split('&')) {
    const [name = '', value = ''] = pair.split('=', 2);
    if (name !== 'ic_ref') continue;
    let code = value;
    try {
      code = decodeURIComponent(value);
    } catch {
      return null;
    }
    return LINK_CODE.test(code) ? code.toUpperCase() : null;
  }
  return null;
}

/** A clipboard text that is exactly a short code (spaces around it forgiven), or null. */
export function referralCodeFromPaste(text: string | null | undefined): string | null {
  const code = (text ?? '').trim();
  return PASTED_CODE.test(code) ? code.toUpperCase() : null;
}
