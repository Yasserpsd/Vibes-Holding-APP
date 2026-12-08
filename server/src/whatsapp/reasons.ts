/**
 * M342 (owner, 2026-12-08: «يظهرلي ايه السبب اللي مش بيخلي ناس كتير تستلم التذكير»): why WhatsApp did not deliver a
 * message, as a short name the dashboard turns into a sentence. The message log keeps Meta's own answer («131049
 * Meta chose not to deliver», «(#131042) Business eligibility payment issue»); a raw code never reaches a screen.
 *
 *  - `marketing_hold`    131049  Meta's own limit of promotional messages per person: tried again by itself (M251)
 *  - `stopped_marketing` 131050  the member turned off promotional messages from this business
 *  - `meta_experiment`   130472  the number is in an experiment of Meta's and gets no promotional message
 *  - `not_on_whatsapp`   131026  the number is not on WhatsApp, or cannot receive
 *  - `unpaid_balance`    131042  the account's balance at Meta is unpaid: every message is refused
 *  - `template`          132xxx  the template is paused, disabled, missing, or its values do not fit
 *  - `rate_limit`        the sending limits (130429, 131048, 131056, 80007, 133016)
 *  - `restricted`        the WhatsApp account itself is locked or restricted (131031, 368, 130497)
 *  - `meta_down`         a fault on Meta's side (131000, 131016, 131057, 133004)
 *  - `other`             anything else: still counted, still listed
 */
export const REFUSALS = ['marketing_hold', 'stopped_marketing', 'meta_experiment', 'not_on_whatsapp', 'unpaid_balance', 'template', 'rate_limit', 'restricted', 'meta_down', 'other'] as const;
export type Refusal = (typeof REFUSALS)[number];

const BY_CODE: Record<string, Refusal> = {
  131049: 'marketing_hold',
  131050: 'stopped_marketing',
  130472: 'meta_experiment',
  131026: 'not_on_whatsapp',
  131042: 'unpaid_balance',
  130429: 'rate_limit',
  131048: 'rate_limit',
  131056: 'rate_limit',
  80007: 'rate_limit',
  133016: 'rate_limit',
  131031: 'restricted',
  368: 'restricted',
  130497: 'restricted',
  131000: 'meta_down',
  131016: 'meta_down',
  131057: 'meta_down',
  133004: 'meta_down',
};

/** Meta's code inside a stored answer: «131049 …» from a delivery report, «(#131042) …» from a refused send. */
export function metaCode(error: string | null | undefined): string | null {
  const text = String(error ?? '');
  return (/^\s*(\d{2,6})\b/.exec(text) ?? /\(#(\d{2,6})\)/.exec(text) ?? /\b(13[0-3]\d{3})\b/.exec(text))?.[1] ?? null;
}

export function refusalOf(error: string | null | undefined): Refusal {
  const code = metaCode(error);
  if (!code) return 'other';
  return BY_CODE[code] ?? (/^132\d{3}$/.test(code) ? 'template' : 'other');
}

/** The refusals that stop every message of the account, not one member's. */
export const ACCOUNT_WIDE: ReadonlySet<Refusal> = new Set<Refusal>(['unpaid_balance', 'restricted']);
