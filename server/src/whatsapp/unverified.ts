import { createHash } from 'node:crypto';

import { hubCall, type HubAccount, type HubClient } from '../hub/types.js';
import type { PushService } from '../push/service.js';
import { DAY_MS, riyadhDay } from '../riyadh.js';
import type { KV } from '../store.js';
import { normalizePhone } from './phone.js';
import type { WhatsappService } from './service.js';
import { accountInAudience, BROADCAST_CAP, nameIn, quietHour } from './tell.js';

/**
 * M296 (owner, 2026-11-29: «تذكير واتساب لغير الموثّقين بضغطة»): a management message addressed to every account whose
 * number is not proven on WhatsApp yet, and its WhatsApp notice. Since M288 the proof is mandatory, so these accounts
 * meet the verify cover until they prove the number.
 *
 * Who is in: an account of the hub's registry (rule 2) — verified, not honorary (M232) — whose `phone_verified` is 0,
 * minus the store reviewers (`PHONE_CODE_EXEMPT`) and the numbers an admin vouched for (M204): the same people the
 * M288 cover holds. The same rule answers «may this reader see the message» (`holds`).
 *
 * The rules of M252 are built in: ONE notice per number per `UNVERIFIED_REMIND_DAYS`, whatever the message and however
 * many times the button is pressed; nothing leaves between 22:00 and 08:00 Riyadh; one run never passes
 * `BROADCAST_CAP` and sends one message at a time, like the audience sender (tell.ts); a number WhatsApp cannot reach
 * (none, not dialable, or Meta answered «undeliverable») is not tried.
 */
export const UNVERIFIED_REMIND_DAYS = 7;

const LEDGER_KEY = 'wa:unverified-reminded';
const RUNS_KEY = 'wa:unverified-runs';
const KEEP_RUNS = 40;
/** Meta: «Message undeliverable» — the number is not on WhatsApp (or cannot receive). */
const UNDELIVERABLE = /\b131026\b/;
const keyOf = (phone: string): string => createHash('sha256').update(phone).digest('hex').slice(0, 32);

/** What the dashboard shows before a send: read-only figures, as they stand this minute. */
export type UnverifiedCount = {
  /** Accounts whose number is unproven (they read the message in the app once they are in). */
  accounts: number;
  /** A WhatsApp notice would leave to this many numbers now. */
  ready: number;
  /** Already reminded inside the window: left alone. */
  held: number;
  /** No number WhatsApp can reach. */
  unreachable: number;
  days: number;
  night: boolean;
  whatsapp: boolean;
};
export type UnverifiedRun = { at: string; state: 'running' | 'done' | 'stopped'; sent: number; skipped: number; unreachable: number; failed: number };
export type UnverifiedStart = 'started' | 'off' | 'night' | 'running';

type Log = { info: (data: object, text: string) => void; warn: (data: object, text: string) => void };
type Deps = {
  kv: KV;
  hub: HubClient;
  push: Pick<PushService, 'langOf'> & Partial<Pick<PushService, 'nameEnOf'>>;
  whatsapp?: Pick<WhatsappService, 'sendNotice' | 'enabled' | 'recent'> & Partial<Pick<WhatsappService, 'notOnWhatsapp'>>;
  /** The store reviewers' accounts (`PHONE_CODE_EXEMPT`): the rule the sign-in follows. */
  exempt: (account: { email: string }) => boolean;
  /** M204: an admin vouched for this account's number. */
  vouched: (contactId: number) => Promise<boolean>;
  log?: Log;
  now?: () => number;
};
type Ledger = { phones: Record<string, string> };
type Target = { id: number; raw: string; phone: string | null; name: string | null; lang: unknown };

export class UnverifiedReminder {
  private running = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  get enabled(): boolean {
    return this.deps.whatsapp?.enabled === true;
  }

  /** The one rule, for a signed-in reader: his number is unproven and nothing excuses him from proving it. */
  async holds(me: { id: number; email: string; phoneVerified: boolean | null }): Promise<boolean> {
    if (me.phoneVerified !== false || this.deps.exempt(me)) return false;
    return !(await this.deps.vouched(me.id).catch(() => true));
  }

  /** The audience as the hub's registry holds it this minute. Throws when the hub cannot answer. */
  private async audience(uuid: string): Promise<Target[]> {
    const out: Target[] = [];
    for (let page = 1; page <= 50; page += 1) {
      const slice = await hubCall(this.deps.hub, 'admin_accounts', { uuid, q: '', state: 'all', wa: 'no', page, per_page: 100 });
      for (const account of slice.items as (HubAccount & { lang?: unknown })[]) {
        // An older hub ignores `wa` and sends no `phone_verified`: nobody is unproven then, as at sign-in.
        if (account.phone_verified !== 0 || !accountInAudience(account, null) || this.deps.exempt(account)) continue;
        if (await this.deps.vouched(account.id)) continue;
        const raw = String(account.phone ?? '').trim();
        out.push({ id: account.id, raw, phone: normalizePhone(raw), name: account.name ?? null, lang: account.lang });
      }
      if (slice.items.length === 0 || page * slice.per_page >= slice.total) break;
    }
    return out;
  }

  /** The accounts of the audience, for the app's notification and the dashboard's lists; null when the hub cannot answer. */
  async ids(uuid: string): Promise<Set<number> | null> {
    try {
      return new Set((await this.audience(uuid)).map((target) => target.id));
    } catch {
      return null;
    }
  }

  /** The numbers reminded inside the window (older notes are forgotten as they are read). */
  private async ledger(now: number): Promise<Record<string, string>> {
    const stored = (await this.deps.kv.get<Ledger>(LEDGER_KEY))?.phones ?? {};
    const edge = now - UNVERIFIED_REMIND_DAYS * DAY_MS;
    return Object.fromEntries(Object.entries(stored).filter(([, at]) => Date.parse(at) > edge));
  }

  private mark(key: string, now: number): Promise<void> {
    const write = this.chain.then(async () => {
      const phones = await this.ledger(now);
      phones[key] = new Date(now).toISOString();
      await this.deps.kv.set(LEDGER_KEY, { phones } satisfies Ledger);
    });
    this.chain = write.catch(() => undefined);
    return write;
  }

  /** The numbers whose newest message Meta could not deliver at all, as far back as the message log goes. */
  private async undeliverable(): Promise<Set<string>> {
    const newest = new Map<string, boolean>();
    // `recent` answers newest first: the first record met for a number is its latest.
    for (const record of (await this.deps.whatsapp?.recent(5000)) ?? []) {
      if (!newest.has(record.to)) newest.set(record.to, record.status === 'failed' && UNDELIVERABLE.test(record.error ?? ''));
    }
    return new Set([...newest].filter(([, dead]) => dead).map(([to]) => to));
  }

  /** Who a send would reach now, split the way the send itself splits them. One number is counted once. */
  private async sort(uuid: string, now: number): Promise<{ ready: Target[]; held: number; unreachable: number; accounts: number }> {
    const people = await this.audience(uuid);
    const reminded = await this.ledger(now);
    const dead = await this.undeliverable();
    // M347: the 30-day memory of «not on WhatsApp» answers too (the message log may no longer hold that answer).
    const gone = await this.deps.whatsapp?.notOnWhatsapp?.(now);
    const seen = new Set<string>();
    const ready: Target[] = [];
    let held = 0;
    let unreachable = 0;
    for (const target of people) {
      if (!target.phone || dead.has(target.phone) || gone?.(target.phone)) unreachable += 1;
      else if (seen.has(target.phone) || reminded[keyOf(target.phone)]) held += 1;
      else {
        seen.add(target.phone);
        ready.push(target);
      }
    }
    return { ready, held, unreachable, accounts: people.length };
  }

  /** The figures the dashboard shows before the owner confirms; null when the hub cannot answer now. */
  async count(uuid: string, now = this.now()): Promise<UnverifiedCount | null> {
    try {
      const { ready, held, unreachable, accounts } = await this.sort(uuid, now);
      return { accounts, ready: Math.min(ready.length, BROADCAST_CAP), held: held + Math.max(ready.length - BROADCAST_CAP, 0), unreachable, days: UNVERIFIED_REMIND_DAYS, night: quietHour(now), whatsapp: this.enabled };
    } catch {
      return null;
    }
  }

  /** May a send start now? The caller refuses with its own sentence when it may not. */
  state(now = this.now()): UnverifiedStart {
    if (!this.enabled) return 'off';
    if (quietHour(now)) return 'night';
    return this.running ? 'running' : 'started';
  }

  /** Starts the notices of one message in the background; the figures are kept for the dashboard (`runs`). */
  start(input: { uuid: string; postId: string; template?: string | null; now?: number }): UnverifiedStart {
    const now = input.now ?? this.now();
    const state = this.state(now);
    if (state !== 'started') return state;
    this.running = true;
    void this.run({ ...input, now }).finally(() => (this.running = false));
    return 'started';
  }

  private async run(input: { uuid: string; postId: string; template?: string | null; now: number }): Promise<UnverifiedRun> {
    const whatsapp = this.deps.whatsapp;
    const out: UnverifiedRun = { at: new Date(input.now).toISOString(), state: 'running', sent: 0, skipped: 0, unreachable: 0, failed: 0 };
    await this.note(input.postId, out);
    try {
      if (!whatsapp) throw new Error('whatsapp_disabled');
      const sorted = await this.sort(input.uuid, input.now);
      out.skipped = sorted.held;
      out.unreachable = sorted.unreachable;
      const day = riyadhDay(input.now);
      for (const target of sorted.ready) {
        if (out.sent >= BROADCAST_CAP) {
          out.skipped += 1;
          continue;
        }
        const stored = target.lang;
        const lang = (await this.deps.push.langOf(target.id).catch(() => null)) ?? (stored === 'en' || stored === 'ar' ? stored : null);
        // The ref ends like every management notice's (`post:<id>:<account>…`), so the message's WhatsApp list shows these rows too.
        const result = await whatsapp.sendNotice('admin_message', { phone: target.raw, lang, name: await nameIn({ hub: this.deps.hub, push: this.deps.push }, target.id, target.name, lang), ref: `post:${input.postId}:${target.id}:u${day}`, template: input.template });
        if (result.channel === 'whatsapp' && result.error !== 'already_sent') {
          out.sent += 1;
          // Only a message Meta accepted starts the window: a failed try (an outage, a template on hold) may be pressed again.
          if (target.phone) await this.mark(keyOf(target.phone), input.now);
        } else if (result.error === 'already_sent') out.skipped += 1;
        else out.failed += 1;
      }
      out.state = 'done';
      this.deps.log?.info({ post: input.postId, sent: out.sent, skipped: out.skipped, unreachable: out.unreachable, failed: out.failed }, 'unverified accounts reminded on whatsapp');
    } catch (error) {
      out.state = 'stopped';
      this.deps.log?.warn({ post: input.postId, sent: out.sent, err: error instanceof Error ? error.message : 'error' }, 'unverified reminder stopped early');
    }
    await this.note(input.postId, out).catch(() => undefined);
    return out;
  }

  private note(postId: string, run: UnverifiedRun): Promise<void> {
    const write = this.chain.then(async () => {
      const runs = await this.runs();
      delete runs[postId];
      runs[postId] = { ...run };
      await this.deps.kv.set(RUNS_KEY, { runs: Object.fromEntries(Object.entries(runs).slice(-KEEP_RUNS)) });
    });
    this.chain = write.catch(() => undefined);
    return write;
  }

  /** The newest send of each message (by post id): where it stands and its figures. */
  async runs(): Promise<Record<string, UnverifiedRun>> {
    return (await this.deps.kv.get<{ runs: Record<string, UnverifiedRun> }>(RUNS_KEY))?.runs ?? {};
  }
}
