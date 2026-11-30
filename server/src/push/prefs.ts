import type { KV } from '../store.js';
import { isSwitchableKind, SWITCHABLE_KINDS, type SwitchableKind } from './kinds.js';

/**
 * M297: which kinds of app notification each ACCOUNT silenced (kv `push:prefs`). Only what is OFF is stored:
 * an account that never opened the screen has no row and hears everything, and a kind added later starts ON for
 * everyone. The choice belongs to the account, not to a device — every phone he signs in on follows it.
 *
 * Only the push is held. The message, event, project or reminder itself is untouched: it stays in the inbox and
 * everywhere else in the app.
 */
export const PREFS_KEY = 'push:prefs';

type Stored = { off: Record<string, string[]> };

/**
 * M87b: the advisor's mute existed before this file (kv `companion:muted`, the switch in the account menu). The
 * «advisor» kind IS that mute — read and written through the companion service, never a second copy here.
 */
export type AdvisorMute = { ids: () => Promise<Set<number>>; set: (contactId: number, muted: boolean) => Promise<unknown> };

export type PrefsView = { kinds: { key: SwitchableKind; on: boolean }[] };
/** Whether this account silenced this kind — one snapshot answers for a whole send. */
export type Silenced = (contactId: number, kind: SwitchableKind) => boolean;

export class PushPrefs {
  private chain: Promise<unknown> = Promise.resolve();
  private advisor: AdvisorMute | null = null;

  constructor(private readonly kv: KV) {}

  /** Wired once the companion service exists; until then the «advisor» kind is neither listed nor held here. */
  setAdvisorMute(advisor: AdvisorMute): void {
    this.advisor = advisor;
  }

  private async load(): Promise<Stored> {
    const stored = await this.kv.get<Stored>(PREFS_KEY);
    return { off: { ...(stored?.off ?? {}) } };
  }

  /** The kinds the app lists, in order (the «advisor» switch only when its mute is wired). */
  private listed(): SwitchableKind[] {
    return SWITCHABLE_KINDS.filter((kind) => kind !== 'advisor' || this.advisor !== null);
  }

  private async offOf(contactId: number): Promise<Set<SwitchableKind>> {
    const off = new Set<SwitchableKind>(((await this.load()).off[String(contactId)] ?? []).filter(isSwitchableKind));
    off.delete('advisor');
    if (this.advisor && (await this.advisor.ids()).has(contactId)) off.add('advisor');
    return off;
  }

  /** What the member's screen shows: every kind with its switch (on unless he turned it off). */
  async view(contactId: number): Promise<PrefsView> {
    const off = await this.offOf(contactId);
    return { kinds: this.listed().map((key) => ({ key, on: !off.has(key) })) };
  }

  /** The member flipped one or more switches; a kind this server does not know is ignored (a newer app). */
  async change(contactId: number, changes: Record<string, boolean>): Promise<PrefsView> {
    const wanted = Object.entries(changes).filter((entry): entry is [SwitchableKind, boolean] => isSwitchableKind(entry[0]));
    const advisor = wanted.find(([kind]) => kind === 'advisor');
    if (advisor && this.advisor) await this.advisor.set(contactId, !advisor[1]);
    const own = wanted.filter(([kind]) => kind !== 'advisor');
    if (own.length) {
      const run = this.chain.then(async () => {
        const stored = await this.load();
        const off = new Set((stored.off[String(contactId)] ?? []).filter(isSwitchableKind));
        for (const [kind, on] of own) {
          if (on) off.delete(kind);
          else off.add(kind);
        }
        if (off.size) stored.off[String(contactId)] = SWITCHABLE_KINDS.filter((kind) => off.has(kind));
        else delete stored.off[String(contactId)];
        await this.kv.set(PREFS_KEY, stored);
      });
      this.chain = run.catch(() => undefined);
      await run;
    }
    return this.view(contactId);
  }

  /** M216: a deleted account leaves no choice behind (the advisor's mute is the companion service's own row). */
  async forget(contactId: number): Promise<void> {
    const run = this.chain.then(async () => {
      const stored = await this.load();
      if (!(String(contactId) in stored.off)) return;
      delete stored.off[String(contactId)];
      await this.kv.set(PREFS_KEY, stored);
    });
    this.chain = run.catch(() => undefined);
    await run;
  }

  /** One reading of every account's choice, for one send. */
  async snapshot(): Promise<Silenced> {
    const [stored, muted] = await Promise.all([this.load(), this.advisor ? this.advisor.ids() : Promise.resolve(new Set<number>())]);
    return (contactId, kind) => (kind === 'advisor' ? muted.has(contactId) : (stored.off[String(contactId)] ?? []).includes(kind));
  }
}
