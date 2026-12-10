import { normalizePhone } from './phone.js';

/**
 * M342 (owner, 2026-12-08: «يكون في تحديد فعلي للرقم الحقيقي اللي هرسله… ايه السبب اللي مش بيخلي ناس كتير تستلم»):
 * who a WhatsApp notice leaves to, and why each of the others is left out — decided in ONE place. The senders
 * (whatsapp/tell.ts) send to `send` and nothing else; the dashboard's figures before a send are the same answer
 * counted, so the number shown and the number sent cannot disagree.
 *
 * The reasons, in the order they are judged:
 *  - `opened`      a reminder only: he already opened the message (a poll: already voted)
 *  - `no_phone`    the account holds no number
 *  - `bad_phone`   the number cannot be dialled on WhatsApp (not international, too short…)
 *  - `not_on_whatsapp`  M347: Meta answered inside the last 30 days that this number is not on WhatsApp (131026)
 *  - `told_today`  a reminder only: this account, or this number, already heard a management notice today (M269)
 *  - `same_phone`  another account of the same send holds the same number: one number, one notice (M252)
 *  - `over_cap`    the send is full (BROADCAST_CAP protects the number's daily limit at Meta)
 */
export type NoticeSkip = 'opened' | 'no_phone' | 'bad_phone' | 'not_on_whatsapp' | 'told_today' | 'same_phone' | 'over_cap';
export const NOTICE_SKIPS: readonly NoticeSkip[] = ['opened', 'no_phone', 'bad_phone', 'not_on_whatsapp', 'told_today', 'same_phone', 'over_cap'];

export type NoticePerson = { id: number; phone?: unknown };
export type NoticeRule = {
  /** One notice per number inside this send. */
  dedupe: boolean;
  /** The most notices one send may carry. */
  cap: number;
  /** A reminder: whoever needs none. */
  done?: ReadonlySet<number>;
  /** A reminder: the numbers and accounts already told today. */
  told?: { phones: ReadonlySet<string>; accounts: ReadonlySet<number> };
  /** M347: the numbers remembered as not on WhatsApp (`WhatsappService.notOnWhatsapp`); counted, never sent to. */
  unreachable?: (phone: string) => boolean;
};
export type NoticeTarget<T> = { person: T; /** The number as the hub holds it (what the sender is given). */ raw: string; /** Its dialable form. */ phone: string };
export type NoticePlan<T> = { send: NoticeTarget<T>[]; skipped: { person: T; reason: NoticeSkip }[] };

/** Pure: the same people and the same rule always give the same plan, in the people's own order. */
export function planNotices<T extends NoticePerson>(people: readonly T[], rule: NoticeRule): NoticePlan<T> {
  const plan: NoticePlan<T> = { send: [], skipped: [] };
  const seen = new Set<string>();
  for (const person of people) {
    const raw = String(person.phone ?? '').trim();
    const phone = normalizePhone(raw);
    const reason: NoticeSkip | null = rule.done?.has(person.id)
      ? 'opened'
      : !raw
        ? 'no_phone'
        : !phone
          ? 'bad_phone'
          : rule.unreachable?.(phone)
            ? 'not_on_whatsapp'
            : rule.told && (rule.told.accounts.has(person.id) || rule.told.phones.has(phone))
              ? 'told_today'
              : rule.dedupe && seen.has(phone)
                ? 'same_phone'
                : plan.send.length >= rule.cap
                  ? 'over_cap'
                  : null;
    if (reason || !phone) {
      plan.skipped.push({ person, reason: reason ?? 'bad_phone' });
      continue;
    }
    seen.add(phone);
    plan.send.push({ person, raw, phone });
  }
  return plan;
}

/** The skipped people counted by reason, in the fixed order above; a reason nobody met is left out. */
export function countSkips<T>(skipped: readonly { person: T; reason: NoticeSkip }[]): { reason: NoticeSkip; count: number }[] {
  return NOTICE_SKIPS.map((reason) => ({ reason, count: skipped.filter((entry) => entry.reason === reason).length })).filter((entry) => entry.count > 0);
}
