import { randomUUID } from 'node:crypto';

import type { KV } from '../store.js';

/**
 * M353 (owner, 2026-12-11, after a member's complaint about a non-business contact): the club's ban.
 * «حسابه شغال عادي ولكن محروم من كل مزايا العضوية… يظهر عنده ان حسابه محظور لمدة 30 يوم… ويظهر عداد».
 *
 * A ban is the SERVER's own mark on a hub account (like the directory's «hidden»): the hub's membership is not
 * touched, so the days keep running and nothing has to be given back when the ban ends. While it runs, `toMe`
 * answers the account as one without an active membership — every members-only gate of the server closes by the
 * rule it already has — and carries `ban` so the app says why, with the days left.
 * First breach = 30 days; a repeat = permanent (the wording members read before every contact request, M352).
 * Only an admin sets or lifts one (owner: «ادمن فقط»), from the member's sheet in the dashboard.
 */
export const BAN_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;
const BANS_KEY = 'bans:v1';
/** A second server instance (or a restart elsewhere) is followed within this long. */
const REFRESH_MS = 60_000;

export type BanRecord = {
  id: string;
  contactId: number;
  /** The member's name when he was banned (the hub may forget him later). */
  name: string;
  kind: 'days' | 'permanent';
  startedAt: string;
  /** null = permanent. */
  until: string | null;
  /** The admin's own note: for the team only, never sent to the member. */
  note: string;
  by: string;
  liftedAt: string | null;
  liftedBy: string | null;
};

/** What the member's own app is told: never the admin's note, never who banned him. */
export type MeBan = { permanent: boolean; startedAt: string; until: string | null };

const running = (ban: BanRecord, now: number): boolean => ban.liftedAt === null && (ban.until === null || Date.parse(ban.until) > now);

/*
 * The bans that run, by account — read by `toMe`, which is a plain function called from several services. One
 * process holds one server, so this is that server's list; every BanStore write and refresh replaces it.
 */
let active = new Map<number, BanRecord>();
let refresh: (() => void) | null = null;

/** The ban that closes this account's membership right now, or null. */
export function activeBanOf(contactId: number, now = Date.now()): MeBan | null {
  refresh?.();
  const ban = active.get(contactId);
  if (!ban || !running(ban, now)) return null;
  return { permanent: ban.kind === 'permanent', startedAt: ban.startedAt, until: ban.until };
}

export class BanStore {
  private chain: Promise<unknown> = Promise.resolve();
  private loadedAt = 0;
  private loading = false;

  constructor(private readonly kv: KV) {
    // A read by `activeBanOf` older than a minute asks kv again in the background; the answer in hand stands meanwhile.
    refresh = () => {
      if (this.loading || Date.now() - this.loadedAt < REFRESH_MS) return;
      this.loading = true;
      void this.load()
        .catch(() => undefined)
        .finally(() => {
          this.loading = false;
        });
    };
  }

  private publish(bans: BanRecord[]): void {
    const now = Date.now();
    active = new Map(bans.filter((ban) => running(ban, now)).map((ban) => [ban.contactId, ban]));
    this.loadedAt = now;
  }

  /** Reads the bans and makes the running ones the server's list. Awaited once at start. */
  async load(): Promise<BanRecord[]> {
    const bans = (await this.kv.get<{ bans: BanRecord[] }>(BANS_KEY))?.bans ?? [];
    this.publish(bans);
    return bans;
  }

  /** Every ban this account ever had, the newest first. */
  async historyOf(contactId: number): Promise<BanRecord[]> {
    return (await this.load()).filter((ban) => ban.contactId === contactId).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  private mutate<T>(run: (bans: BanRecord[]) => T): Promise<T> {
    const next = this.chain.then(async () => {
      const bans = (await this.kv.get<{ bans: BanRecord[] }>(BANS_KEY))?.bans ?? [];
      const result = run(bans);
      await this.kv.set(BANS_KEY, { bans });
      this.publish(bans);
      return result;
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  /**
   * Bans the account: 30 days, or for good. A ban that still runs is closed first (a 30-day ban turned permanent
   * leaves one running record, not two). Returns the new record.
   */
  ban(input: { contactId: number; name: string; kind: 'days' | 'permanent'; note: string; by: string }, now = Date.now()): Promise<BanRecord> {
    return this.mutate((bans) => {
      const at = new Date(now).toISOString();
      for (const ban of bans) {
        if (ban.contactId === input.contactId && running(ban, now)) {
          ban.liftedAt = at;
          ban.liftedBy = input.by;
        }
      }
      const record: BanRecord = {
        id: randomUUID(),
        contactId: input.contactId,
        name: input.name,
        kind: input.kind,
        startedAt: at,
        until: input.kind === 'permanent' ? null : new Date(now + BAN_DAYS * DAY_MS).toISOString(),
        note: input.note,
        by: input.by,
        liftedAt: null,
        liftedBy: null,
      };
      bans.push(record);
      return record;
    });
  }

  /** Ends the running ban now. false = the account has none. */
  lift(contactId: number, by: string, now = Date.now()): Promise<boolean> {
    return this.mutate((bans) => {
      const found = bans.filter((ban) => ban.contactId === contactId && running(ban, now));
      for (const ban of found) {
        ban.liftedAt = new Date(now).toISOString();
        ban.liftedBy = by;
      }
      return found.length > 0;
    });
  }

  /** M216: a deleted account leaves the list. */
  forgetContact(contactId: number): Promise<void> {
    return this.mutate((bans) => {
      for (let index = bans.length - 1; index >= 0; index -= 1) if (bans[index]?.contactId === contactId) bans.splice(index, 1);
    });
  }
}
