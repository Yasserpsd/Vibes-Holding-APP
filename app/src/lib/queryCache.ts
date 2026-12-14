import { dehydrate, hydrate, type QueryClient } from '@tanstack/react-query';
import { requireOptionalNativeModule } from 'expo';
// The legacy entry gates its own native module (M92 pattern): safe on every binary.
import * as FileSystem from 'expo-file-system/legacy';

import { env } from '@/config/env';
import { getLang, type Lang } from '@/i18n';

/**
 * M152 (owner: «التطبيق بطيء شوية عايزه أسرع»): the public content queries survive a relaunch.
 * The home paints at once from the last visit and TanStack refreshes whatever is stale behind it,
 * instead of a skeleton that waits for the network on every cold start. One JSON file in the app
 * sandbox (expo-file-system, already inside the 1.1.0 binary), written at most once a second.
 *
 * Only shared content is kept — never the account, the card, the wallet or anything the server sends
 * with `no-store` FOR THIS MEMBER (CLAUDE.md rule 8 stays on the wire; the keys cleared at sign-out
 * are rewritten the moment they are removed, so nothing of a signed-out member stays on disk).
 */
const FILE = 'query-cache.v1.json';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const WRITE_DELAY_MS = 1000;
// M165: 'auth' holds only the public registration config (countries, personas): the completion gate and
// the register screen draw their fields from the file at once and refresh behind.
// M363: 'images' (the home's moving banners, the photo sets, the page photographs), 'markets' and the affiliate guide
// are the same for every viewer and are what the first screens draw, so they come back from the file too.
const KEEP_ROOTS = new Set(['content', 'services', 'videos', 'partners', 'posts', 'people', 'agenda', 'projects', 'golden', 'meetups', 'auth', 'images', 'markets', 'affiliate-guide']);
// M363: roots of which only the shared part is kept — the second word of the key must be one of these. Everything
// else under them belongs to the member and never reaches the disk: 'hq' visits / wallet / pass / slots / waitlist /
// admin, 'news' prefs and the feed keyed by the member, and any other 'membership' key.
const KEEP_PARTS: Record<string, readonly string[]> = {
  hq: ['overview'],
  news: ['home', 'number', 'topics'],
  membership: ['content', 'store'],
};

// The server answers in the app's language (x-app-lang), so a snapshot belongs to the language it was
// saved in: after a language switch the other language's copy is dropped, never painted (owner, 2026-11-01).
// 2026-11-16: it also belongs to the BUNDLE that wrote it. After an update (or a reload into one) the new code never
// draws an older bundle's data shapes: a screen that throws on one was a route to the black window on Android.
type Snapshot = { savedAt: number; lang: Lang; bundle: string; state: ReturnType<typeof dehydrate> };

function fileUri(): string | null {
  const dir = FileSystem.documentDirectory;
  return dir ? `${dir}${FILE}` : null;
}

/** The bundle that is running: the id of the downloaded update, else the binary's own bundle by its version. */
function currentBundle(): string {
  try {
    const id = (requireOptionalNativeModule('ExpoUpdates') as { updateId?: unknown } | null)?.updateId;
    if (typeof id === 'string' && id) return id;
  } catch {
    // No updates module (development): the version below names the bundle.
  }
  return `embedded-${env.appVersion}`;
}

// One writer for the whole module, so the recovery screen can wait for a write in flight before it deletes the file.
let writing: Promise<void> = Promise.resolve();
let writesStopped = false;

/**
 * Deletes the saved snapshot and stops writing it for the rest of this launch (the recovery screen's «restart»: a
 * saved answer may be what broke a screen, so the next start draws from the server). Never throws.
 */
export async function dropQueryCacheFile(): Promise<void> {
  writesStopped = true;
  const uri = fileUri();
  if (!uri) return;
  try {
    await writing;
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    // Nothing to delete, or the file system refused: the bundle stamp and the 24-hour limit still stand.
  }
}

function keepQuery(queryKey: readonly unknown[]): boolean {
  const [root, part] = queryKey;
  if (typeof root !== 'string') return false;
  const parts = KEEP_PARTS[root];
  if (parts) return typeof part === 'string' && parts.includes(part);
  if (!KEEP_ROOTS.has(root)) return false;
  // The member's ticket (name and QR), the guest ticket he holds and the signed recording links never go to disk
  // (keys in api/agenda.ts: ['agenda', 'ticket' | 'guest-ticket' | 'recordings', …]). The same test drops them from
  // an older file on restore.
  if (root === 'agenda' && (part === 'ticket' || part === 'guest-ticket' || part === 'recordings')) return false;
  // M363: a projects list that was SEARCHED is not kept. With the longer life in memory (keepLonger below) every
  // word typed in the bank's search box would otherwise stay in the file as a list of its own for a day.
  if (root === 'projects' && typeof part === 'object' && part !== null && Boolean((part as { q?: unknown }).q)) return false;
  return true;
}

/**
 * M363: what the file keeps also stays in memory for as long as the file would hold it. The default life of an
 * unwatched query (30 minutes, app/_layout.tsx) removed the restored answers of every tab the member did not open in
 * that time — and a removal is written at once, so they left the file too and the next launch waited for the network.
 */
export function keepLonger(client: QueryClient): void {
  for (const root of KEEP_ROOTS) client.setQueryDefaults([root], { gcTime: MAX_AGE_MS });
  for (const [root, parts] of Object.entries(KEEP_PARTS)) for (const part of parts) client.setQueryDefaults([root, part], { gcTime: MAX_AGE_MS });
}

/** Fills the cache from the last launch's file (call after initI18n). Never throws: a missing or bad file is an empty cache. */
export async function restoreQueryCache(client: QueryClient): Promise<boolean> {
  const uri = fileUri();
  if (!uri) return false;
  try {
    const parsed = JSON.parse(await FileSystem.readAsStringAsync(uri)) as Partial<Snapshot> | null;
    if (!parsed || typeof parsed.savedAt !== 'number' || !parsed.state || !Array.isArray(parsed.state.queries)) return false;
    if (Date.now() - parsed.savedAt > MAX_AGE_MS) return false;
    if (parsed.lang !== getLang()) return false;
    // A file from another bundle (also every file written before the stamp existed) is not painted.
    if (parsed.bundle !== currentBundle()) return false;
    const fresh = parsed.state.queries.filter((query) => keepQuery(query.queryKey) && Date.now() - query.state.dataUpdatedAt <= MAX_AGE_MS);
    hydrate(client, { mutations: [], queries: fresh });
    return fresh.length > 0;
  } catch {
    return false;
  }
}

/**
 * Mirrors the kept queries to the file whenever one of them changes (coalesced). Returns the unsubscribe.
 * M363: the cache announces every observer that comes and goes and every fetch that starts; each of them used to
 * schedule a write, so the whole cache was turned into text and written about once a second while the member
 * browsed. Now only what changes the file's content writes it: new data for a kept query, or a kept query removed.
 */
export function persistQueryCache(client: QueryClient): () => void {
  const uri = fileUri();
  if (!uri) return () => undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (writesStopped) return;
    // Runs from a timer: a throw (an odd value that JSON cannot hold) would be an uncaught error, a crash in a release build.
    try {
      const snapshot: Snapshot = {
        savedAt: Date.now(),
        lang: getLang(),
        bundle: currentBundle(),
        state: dehydrate(client, { shouldDehydrateQuery: (query) => query.state.status === 'success' && keepQuery(query.queryKey), shouldDehydrateMutation: () => false }),
      };
      const text = JSON.stringify(snapshot);
      writing = writing.then(() => FileSystem.writeAsStringAsync(uri, text)).catch(() => undefined);
    } catch {
      // This snapshot is skipped; the next change writes a new one.
    }
  };
  // A removal is written at once: sign-out clears the whole cache, and an app killed inside the usual one-second
  // delay would keep the signed-out member's content in the file until the next launch. The cache reports each
  // removed query synchronously, one by one, while `clear()` is still emptying it, so the write waits for the end
  // of that synchronous run (a microtask): one write, taken when every removal of the run is done.
  let removalQueued = false;
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'removed' && event.type !== 'updated') return;
    if (!keepQuery(event.query.queryKey)) return;
    if (event.type === 'removed') {
      if (removalQueued) return;
      removalQueued = true;
      void Promise.resolve().then(() => {
        removalQueued = false;
        if (timer) clearTimeout(timer);
        flush();
      });
      return;
    }
    // 'success' = an answer from the server or setQueryData; 'setState' = a reset. A fetch that starts, fails or is
    // only marked stale leaves the data as it is: the file keeps the last good answer.
    if (event.action.type !== 'success' && event.action.type !== 'setState') return;
    timer ??= setTimeout(flush, WRITE_DELAY_MS);
  });
  return () => {
    unsubscribe();
    if (timer) clearTimeout(timer);
  };
}
