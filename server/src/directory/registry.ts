import type { FastifyBaseLogger } from 'fastify';

import { BACKUP_ADMIN_UUID_KEY } from '../backup/service.js';
import { nameRuleIssue } from '../auth/name.js';
import { countryOfPhone } from '../avatars/library.js';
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

/**
 * M314b: what counts as an account registered in the app — the dashboard's «الحسابات المسجّلة» (M281): a confirmed
 * account, with or without a membership running. A sign-up still typing its code (`pending`) and a website lead are
 * not accounts.
 */
const REGISTERED = new Set(['member', 'unpaid', 'expired']);

/** M314 / M314b: one hub account as the directory reads it; null = not a registered account. */
export function registryMember(account: HubAccount): RegistryMember | null {
  if (!REGISTERED.has(account.state)) return null;
  const honorary = account.honorary === 1;
  const member = account.state === 'member';
  const name = String(account.name ?? '').trim();
  return {
    contactId: account.id,
    name,
    persona: String(account.persona ?? ''),
    jobTitle: String(account.job_title ?? '').trim(),
    honorary,
    member,
    // A dashboard role without a membership of its own is the team's working account, not a member of the club.
    staff: (account.role === 'admin' || account.role === 'publisher') && !member,
    // M156's rule pass (two words of letters, no placeholder, no kunya alone).
    realName: nameRuleIssue(name) === null,
    // M309: «دافع» = the annual membership running now; honorary and Success Partners are given by the dashboard.
    paid: member && !honorary && account.partner !== 1,
    since: isoOf(String(account.created_at ?? '')),
    // M315: the flag on his card and the face he wears by default follow the country of his number.
    country: countryOfPhone(String(account.phone ?? '')),
  };
}

/** The hub's `Y-m-d H:i:s` (UTC) as ISO, so «newest first» compares it with the saved cards' own dates. */
function isoOf(value: string): string {
  const at = parseHubTime(value);
  return Number.isNaN(at) ? '' : new Date(at).toISOString();
}

/**
 * M314 (owner, 2026-12-01: «كنت عايز كل الأعضاء اوتوماتيك تظهر وبس اللي يختار انه يختفي هو اللي ما يظهر»), M314b (the
 * same day: «انا عايز كل اللي مسجل حساب في ابلكيشن يظهر هنا»): every registered account of the hub's registry, with or
 * without a membership (rule 2: the hub is the one identity source; this is read, kept minutes in memory,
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
    // M314b: every registered account (the hub's `all`), one row per account — the hub pages by offset over a list
    // ordered by activity, so an account that turns active while the pages are read can show up twice (M230).
    const members = new Map<number, RegistryMember>();
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const slice = await hubCall(deps.hub, 'admin_accounts', { uuid: saved.uuid, q: '', state: 'all', page, per_page: PAGE });
      for (const account of slice.items) {
        const member = registryMember(account);
        if (member) members.set(member.contactId, member);
      }
      if (slice.items.length === 0 || page * (slice.per_page || PAGE) >= slice.total) break;
    }
    return [...members.values()];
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
