import type { FastifyBaseLogger } from 'fastify';

import { BACKUP_ADMIN_UUID_KEY } from '../backup/service.js';
import { hubCall, type HubAccount, type HubClient } from '../hub/types.js';
import { parseHubTime } from '../riyadh.js';
import type { KV } from '../store.js';
import type { RegistryMember } from './service.js';

const PAGE = 100;
/** 200 pages × 100 = 20,000 active members before the list stops growing (it never loops on a bad answer). */
const MAX_PAGES = 200;
const FRESH_MS = 5 * 60_000;
/** A hub hiccup keeps the last good list this long; after that the directory falls back to the saved cards only. */
const STALE_MS = 60 * 60_000;

/** M314: one hub account as the directory reads it. Only an account whose membership is running now is a member. */
export function registryMember(account: HubAccount): RegistryMember | null {
  if (account.state !== 'member') return null;
  const honorary = account.honorary === 1;
  return {
    contactId: account.id,
    name: String(account.name ?? '').trim(),
    persona: String(account.persona ?? ''),
    jobTitle: String(account.job_title ?? '').trim(),
    honorary,
    // M309: «دافع» = the annual membership; honorary and Success Partners are given by the dashboard.
    paid: !honorary && account.partner !== 1,
    since: isoOf(String(account.created_at ?? '')),
  };
}

/** The hub's `Y-m-d H:i:s` (UTC) as ISO, so «newest first» compares it with the saved cards' own dates. */
function isoOf(value: string): string {
  const at = parseHubTime(value);
  return Number.isNaN(at) ? '' : new Date(at).toISOString();
}

/**
 * M314 (owner, 2026-12-01: «كنت عايز كل الأعضاء اوتوماتيك تظهر وبس اللي يختار انه يختفي هو اللي ما يظهر»): the active
 * members of the hub's registry (rule 2: the hub is the one identity source; this is read, kept minutes in memory,
 * never written anywhere). `admin_accounts` needs a verified admin's uuid — the one the dashboard remembers, as the
 * backup's members export and the WhatsApp audiences use it. Null = no list can be read now (no admin visited the
 * dashboard yet, or the hub stopped answering midway): the directory then shows the saved cards only, as before.
 */
export function memberRegistry(deps: { hub: HubClient; kv: KV; log?: FastifyBaseLogger; now?: () => number }): () => Promise<RegistryMember[] | null> {
  const now = deps.now ?? Date.now;
  let cache: { at: number; members: RegistryMember[] } | null = null;
  let running: Promise<RegistryMember[] | null> | null = null;

  const read = async (): Promise<RegistryMember[] | null> => {
    const saved = await deps.kv.get<{ uuid: string }>(BACKUP_ADMIN_UUID_KEY);
    if (!saved?.uuid) return null;
    const members: RegistryMember[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const slice = await hubCall(deps.hub, 'admin_accounts', { uuid: saved.uuid, q: '', state: 'member', page, per_page: PAGE });
      for (const account of slice.items) {
        const member = registryMember(account);
        if (member) members.push(member);
      }
      if (slice.items.length === 0 || page * (slice.per_page || PAGE) >= slice.total) break;
    }
    return members;
  };

  return async () => {
    if (cache && now() - cache.at < FRESH_MS) return cache.members;
    running ??= read()
      .then((members) => {
        if (members) cache = { at: now(), members };
        return members ?? (cache && now() - cache.at < STALE_MS ? cache.members : null);
      })
      .catch((error: unknown) => {
        deps.log?.warn({ err: error }, 'directory: hub member list unavailable, showing saved cards only');
        return cache && now() - cache.at < STALE_MS ? cache.members : null;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
}
