import { useSyncExternalStore } from 'react';

import { loadSetting, saveSetting } from '@/lib/deviceStore';

/**
 * M302: the last few searches, kept on this phone only (never sent anywhere, like lib/readPosts.ts). A search is
 * remembered when the member opens one of its results or presses the keyboard's search key — not on every letter.
 */
const KEY = 'investorsclub.search.recent';
const KEEP = 8;

let recent: string[] = [];
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

function ensureLoaded(): Promise<void> {
  loading ??= (async () => {
    try {
      const stored: unknown = JSON.parse((await loadSetting(KEY)) ?? '[]');
      if (Array.isArray(stored)) recent = stored.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).slice(0, KEEP);
    } catch {
      recent = [];
    }
    notify();
  })();
  return loading;
}

function store(next: string[]): void {
  recent = next;
  notify();
  void saveSetting(KEY, next.length ? JSON.stringify(next) : null).catch(() => undefined);
}

export function rememberSearch(text: string): void {
  const q = text.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (q.length < 2) return;
  void ensureLoaded().then(() => store([q, ...recent.filter((entry) => entry !== q)].slice(0, KEEP)));
}

export function clearRecentSearches(): void {
  void ensureLoaded().then(() => store([]));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  void ensureLoaded();
  return () => listeners.delete(listener);
}

/** The remembered searches, newest first; empty until the stored list has been read. */
export function useRecentSearches(): readonly string[] {
  return useSyncExternalStore(subscribe, () => recent);
}
