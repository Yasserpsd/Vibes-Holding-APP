import { hubCall, type HubClient } from '../hub/types.js';
import type { PushService } from '../push/service.js';
import { fitsGroups, type GroupSpec } from '../posts/groups.js';
import { DAY_MS, riyadhDay, riyadhDayStart, riyadhHour } from '../riyadh.js';
import { planNotices, type NoticePlan } from './audience.js';
import type { WhatsappService } from './service.js';
import { nameFor, toLang, type NoticeKind } from './templates.js';

export type TellDeps = {
  hub: HubClient;
  push: Pick<PushService, 'langOf'> & Partial<Pick<PushService, 'nameEnOf'>>;
  whatsapp?: Pick<WhatsappService, 'sendNotice' | 'enabled'> & Partial<Pick<WhatsappService, 'notOnWhatsapp'>>;
  /** M239: another source of the English form of an account's name; the member's own device (push.nameEnOf) is asked otherwise. */
  englishName?: (contactId: number) => Promise<string | null>;
};

/** M239 (owner, 2026-11-14): the name an English notice may carry — English form, else none (never Arabic script). */
export async function nameIn(deps: TellDeps, contactId: number, name: string | null | undefined, lang: string | null | undefined): Promise<string | null> {
  if (toLang(lang) !== 'en') return name ?? null;
  const source = deps.englishName ?? ((id: number) => deps.push.nameEnOf?.(id) ?? Promise.resolve(null));
  const english = await source(contactId).catch(() => null);
  return nameFor(name, 'en', english) || null;
}

/**
 * M235: one WhatsApp notice to an account known only by its id. The number and the name are the hub's (rule 2); the
 * language is the one his app runs in now, else the one he registered with. Never throws and never holds up the caller.
 */
export async function tellMember(deps: TellDeps, contactId: number, kind: NoticeKind, values: (string | number | null | undefined)[] = [], ref?: string, /** M287 */ template?: string | null): Promise<void> {
  try {
    if (!deps.whatsapp?.enabled) return;
    const { contact } = await deps.hub.call('member_status', { contact_id: contactId });
    // M342: the one rule of who a notice leaves to (whatsapp/audience.ts) — a named member is never capped or merged.
    if (!contact || contact.id !== contactId || planNotices([contact], NAMED_RULE).send.length === 0) return;
    const lang = (await deps.push.langOf(contactId).catch(() => null)) ?? contact.lang ?? null;
    await deps.whatsapp.sendNotice(kind, { phone: contact.phone, lang, name: await nameIn(deps, contactId, contact.name, lang), ref, template }, values);
  } catch {
    // The message in the app and its notification already went out.
  }
}

/**
 * M273: does this account of the hub's registry belong to a broadcast's audience? Only verified accounts (member, unpaid,
 * expired), never an honorary one (M232) unless the groups name «العضوية الشرفية» (M310); `persona` narrows to one
 * category or several groups, `paid` to whoever holds an active membership («دفع») or does not («لم يدفع»: never paid,
 * or expired) — an honorary member is given his membership, so the payment filter does not apply to him. One rule for
 * WhatsApp and for the dashboard's count.
 */
export function accountInAudience(account: { state?: unknown; honorary?: unknown; persona?: unknown; partner?: unknown }, persona: GroupSpec, paid: PaidSpec | null = null, partners = false): boolean {
  if (account.state !== 'member' && account.state !== 'unpaid' && account.state !== 'expired') return false;
  const honorary = account.honorary === 1;
  // M275: «شركاء النجاح» — only an account whose Success Partners membership is running.
  if (partners && (honorary || account.partner !== 1)) return false;
  if (!fitsGroups(persona, { persona: account.persona, honorary })) return false;
  // M337: «مدفوع» = paid the annual membership; a running Success Partners membership is neither paid nor unpaid.
  if (paid && !honorary && account.partner === 1 && !partners) return false;
  if (honorary || !paid) return true;
  // M342: «لم يدفع» in its two halves — `never` = never paid, `expired` = the membership ended; `unpaid` = both, as before.
  if (paid === 'never' || paid === 'expired') return account.state === (paid === 'never' ? 'unpaid' : 'expired');
  return (account.state === 'member') === (paid === 'paid');
}

/** The payment states an audience may ask for (posts/service.ts `PaidState`, kept apart so this file imports nothing of the posts). */
export type PaidSpec = 'paid' | 'unpaid' | 'never' | 'expired';

/** One broadcast never sends more than this: the number's daily limit at Meta is 2,000 and the rest of the day needs room. */
export const BROADCAST_CAP = 1500;

/** M342: what a sender, or a count, needs to know of an account: its place in the audience and where a notice would go. */
export type AudienceAccount = { id: number; name?: string | null; phone?: unknown; lang?: unknown; email?: unknown; state?: unknown; honorary?: unknown; persona?: unknown; partner?: unknown };
export type Registry = { rows: AudienceAccount[]; complete: boolean; error: string | null };

/** Every account of the hub's registry (rule 2), one row per account (M230). A hub that stops answering midway leaves what was read, marked incomplete. */
export async function sweepRegistry(hub: HubClient, uuid: string): Promise<Registry> {
  const rows = new Map<number, AudienceAccount>();
  try {
    for (let page = 1; page <= 50; page += 1) {
      const slice = await hubCall(hub, 'admin_accounts', { uuid, q: '', state: 'all', page, per_page: 100 });
      for (const account of slice.items) if (!rows.has(account.id)) rows.set(account.id, account);
      if (slice.items.length === 0 || page * slice.per_page >= slice.total) break;
    }
    return { rows: [...rows.values()], complete: true, error: null };
  } catch (error) {
    return { rows: [...rows.values()], complete: false, error: error instanceof Error ? error.message : 'error' };
  }
}

const NAMED_RULE = { dedupe: false, cap: Number.POSITIVE_INFINITY };

export type AudienceSpec = { uuid: string; persona: GroupSpec; /** M273 */ paid?: PaidSpec | null; /** M275 */ partners?: boolean; /** Named members instead of a category (M238). */ members?: readonly number[] };
export type PlanDeps = {
  hub: HubClient;
  whatsapp?: Partial<Pick<WhatsappService, 'toldToday' | 'notOnWhatsapp'>>;
  /** The registry as the caller already holds it (the dashboard's count); read from the hub when absent (a send). */
  registry?: (uuid: string) => Promise<Registry>;
};
export type AudiencePlan = NoticePlan<AudienceAccount> & {
  /** Accounts looked at, in or out of the audience. */
  seen: number;
  /** Accounts of the audience. */
  audience: AudienceAccount[];
  complete: boolean;
  error: string | null;
};

/**
 * M342: THE plan of a management notice on WhatsApp — the first announcement (`announce`) or the reminder (`remind`).
 * `tellAudience` / `remindAudience` send exactly `send`; the dashboard shows the same plan counted before the owner
 * confirms. A reminder leaves out whoever opened the message and whoever was told today (M269); a category is one
 * notice per number and never passes BROADCAST_CAP; named members are judged one by one.
 */
export async function planAudience(deps: PlanDeps, input: AudienceSpec & { mode: 'announce' | 'remind'; done?: ReadonlySet<number>; now?: number }): Promise<AudiencePlan> {
  const named = input.members ?? [];
  let audience: AudienceAccount[] = [];
  let seen = 0;
  let complete = true;
  let error: string | null = null;
  if (named.length && !deps.registry) {
    for (const contactId of named) {
      seen += 1;
      const contact = await deps.hub.call('member_status', { contact_id: contactId }).then((found) => found.contact, () => null);
      if (contact && contact.id === contactId) audience.push(contact);
    }
  } else {
    const registry = await (deps.registry ?? ((uuid: string) => sweepRegistry(deps.hub, uuid)))(input.uuid);
    ({ complete, error } = registry);
    if (named.length) {
      const byId = new Map(registry.rows.map((row) => [row.id, row]));
      seen = named.length;
      audience = named.map((id) => byId.get(id)).filter((row): row is AudienceAccount => row !== undefined);
    } else {
      seen = registry.rows.length;
      audience = registry.rows.filter((account) => accountInAudience(account, input.persona, input.paid ?? null, input.partners ?? false));
    }
  }
  const told = input.mode === 'remind' ? await deps.whatsapp?.toldToday?.('admin_message', input.now ?? Date.now()) : undefined;
  // M347: a number Meta answered «not on WhatsApp» inside the last 30 days is counted apart and not tried again.
  const unreachable = await deps.whatsapp?.notOnWhatsapp?.(input.now ?? Date.now());
  const rule = input.mode === 'remind' ? { dedupe: true, cap: BROADCAST_CAP, done: input.done, told, unreachable } : named.length ? { ...NAMED_RULE, unreachable } : { dedupe: true, cap: BROADCAST_CAP, unreachable };
  return { ...planNotices(audience, rule), seen, audience, complete, error };
}

type SendDeps = TellDeps & { log?: { info: (data: object, text: string) => void; warn: (data: object, text: string) => void } };

/** Sends the plan, one message at a time, each in the language the account's app runs in (else the one it registered with — M242). */
async function sendPlan(deps: SendDeps, plan: AudiencePlan, refOf: (accountId: number) => string, template: string | null | undefined): Promise<{ sent: number; skipped: number }> {
  const out = { sent: 0, skipped: plan.seen - plan.send.length };
  for (const { person, raw } of plan.send) {
    const stored = person.lang;
    const lang = (await deps.push.langOf(person.id).catch(() => null)) ?? (stored === 'en' || stored === 'ar' ? stored : null);
    const result = await deps.whatsapp!.sendNotice('admin_message', { phone: raw, lang, name: await nameIn(deps, person.id, person.name, lang), ref: refOf(person.id), template });
    if (result.channel === 'whatsapp' && result.error !== 'already_sent') out.sent += 1;
    else out.skipped += 1;
  }
  return out;
}

/**
 * M236 (owner, 2026-11-14: «نعم، للجميع»): a management message for everyone, or for one category, is announced on
 * WhatsApp to every verified account that fits (the hub's registry, rule 2) — never to an honorary member (M232), an
 * unverified sign-up or a lead. Each account hears it once (`ref`), in the language its app runs in (Arabic when it has
 * no device here). Meta bills every one of these messages. Runs in the background and never throws.
 * M342: who it leaves to is `planAudience` — one notice per number, at most BROADCAST_CAP.
 */
export async function tellAudience(deps: SendDeps, input: { uuid: string; persona: GroupSpec; /** M273 */ paid?: PaidSpec | null; /** M275 */ partners?: boolean; ref: string; /** M287: the notice's own template */ template?: string | null }): Promise<{ sent: number; skipped: number }> {
  let out = { sent: 0, skipped: 0 };
  try {
    if (!deps.whatsapp?.enabled) return out;
    const plan = await planAudience({ hub: deps.hub, whatsapp: deps.whatsapp }, { uuid: input.uuid, persona: input.persona, paid: input.paid, partners: input.partners, mode: 'announce' });
    out = await sendPlan(deps, plan, (accountId) => `${input.ref}:${accountId}`, input.template);
    if (plan.error) deps.log?.warn({ ref: input.ref, ...out, err: plan.error }, 'whatsapp announcement stopped early');
    else deps.log?.info({ ref: input.ref, ...out }, 'management message announced on whatsapp');
  } catch (error) {
    deps.log?.warn({ ref: input.ref, ...out, err: error instanceof Error ? error.message : 'error' }, 'whatsapp announcement stopped early');
  }
  return out;
}

/** M269: a WhatsApp reminder stays inside the day — nothing between 22:00 and 08:00 Riyadh. */
export function quietHour(ms: number): boolean {
  const hour = riyadhHour(ms);
  return hour >= 22 || hour < 8;
}

/** M347: when a WhatsApp notice held at night may leave — the coming 08:00 Riyadh (today's before 08:00, tomorrow's from 22:00). */
export function nextMorning(ms: number): number {
  const day = riyadhDay(riyadhHour(ms) >= 22 ? ms + DAY_MS : ms);
  return riyadhDayStart(day) + 8 * 3_600_000;
}

export type RemindDeps =Omit<TellDeps, 'whatsapp'> & {
  whatsapp?: Pick<WhatsappService, 'sendNotice' | 'enabled' | 'toldToday'> & Partial<Pick<WhatsappService, 'notOnWhatsapp'>>;
  log?: { info: (data: object, text: string) => void; warn: (data: object, text: string) => void };
};
export type RemindInput = { uuid: string; persona: GroupSpec; /** M273 */ paid?: PaidSpec | null; /** M275 */ partners?: boolean; members: number[]; done: ReadonlySet<number>; ref: string; now?: number; /** M287 */ template?: string | null };

/**
 * M269 (owner, 2026-11-23): the dashboard's «إرسال تذكير» — WhatsApp says again that a management message waits, only
 * to the accounts of its audience that did not open it (a poll: did not vote). The number is protected («حد ارسال يومي
 * مرة واحدة بس»): an account, or a number, that already heard a management notice today — the first announcement or
 * another reminder — hears nothing more until tomorrow; one reminder never passes BROADCAST_CAP, never goes out at
 * night, and the same reminder is never sent twice in a day (`ref`). Runs in the background and never throws.
 */
export async function remindAudience(deps: RemindDeps, input: RemindInput): Promise<{ sent: number; skipped: number }> {
  let out = { sent: 0, skipped: 0 };
  try {
    const whatsapp = deps.whatsapp;
    const now = input.now ?? Date.now();
    if (!whatsapp?.enabled || quietHour(now)) return out;
    // M342: who hears it is `planAudience` — the same plan the dashboard counted before the owner confirmed.
    const plan = await planAudience(deps, { uuid: input.uuid, persona: input.persona, paid: input.paid, partners: input.partners, members: input.members, done: input.done, mode: 'remind', now });
    const day = riyadhDay(now);
    out = await sendPlan({ ...deps, whatsapp }, plan, (accountId) => `${input.ref}:${accountId}:r${day}`, input.template);
    if (plan.error) deps.log?.warn({ ref: input.ref, ...out, err: plan.error }, 'whatsapp reminder stopped early');
    else deps.log?.info({ ref: input.ref, ...out }, 'management message reminder on whatsapp');
  } catch (error) {
    deps.log?.warn({ ref: input.ref, ...out, err: error instanceof Error ? error.message : 'error' }, 'whatsapp reminder stopped early');
  }
  return out;
}
