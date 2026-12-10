import type { KV } from '../store.js';

/**
 * M351 (owner, 2026-12-10: «فيديو عربي وفيديو انجليزي… لو سبته فاضي هيتم استخدام نفس الفيديو العربي»): the English twin
 * of a video value of «القيم والأسعار». A value lives once in the stored block and is the same in both languages;
 * a VIDEO is the exception — a form's `video` (a YouTube id) and a service's `videoUrl` may have an English version.
 * The English one is kept apart from the block (`content:values:en`: `block|path` → value) and laid over the block as
 * the English app reads it (`localizeBlock`). No entry, an empty one, or a path the block no longer has = the Arabic
 * video stands. The Arabic block itself is never touched, so every reader of it (the Arabic app, the dashboard's
 * values list, a save from a dashboard tab opened before this) sees exactly what it saw before.
 */
export const VALUES_EN_KEY = 'content:values:en';
export type EnglishValues = Record<string, string>;

/** The last path segments that are a video the owner gives in two languages. */
const TWIN_SEGMENTS = new Set(['video', 'videoUrl']);
export const hasEnglishTwin = (path: string): boolean => TWIN_SEGMENTS.has(path.split('.').pop() ?? '');

export const englishValueKey = (block: string, path: string): string => `${block}|${path}`;

export async function readEnglishValues(kv: KV): Promise<EnglishValues> {
  const stored = await kv.get<Record<string, unknown>>(VALUES_EN_KEY);
  const out: EnglishValues = {};
  for (const [key, value] of Object.entries(stored ?? {})) if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  return out;
}

/** Writes or (empty value) removes one English twin. */
export async function writeEnglishValue(kv: KV, block: string, path: string, value: string): Promise<void> {
  const values = await readEnglishValues(kv);
  if (value.trim()) values[englishValueKey(block, path)] = value.trim();
  else delete values[englishValueKey(block, path)];
  await kv.set(VALUES_EN_KEY, values);
}

const NAME_KEYS = ['key', 'code', 'id'] as const;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A list item's name in a path — its own key when it has one, else its position (the same rule as content/values.ts). */
function nameOf(item: unknown, index: number): string {
  if (isRecord(item)) {
    for (const name of NAME_KEYS) {
      const value = item[name];
      if (typeof value === 'string' && value && !value.includes('.')) return value;
    }
  }
  return String(index);
}

/** A copy with the string leaf at `segments` replaced; a path that is not there (or is not a string) changes nothing. */
function withLeaf(node: unknown, segments: string[], value: string): unknown {
  const [head, ...rest] = segments;
  if (head === undefined) return typeof node === 'string' ? value : node;
  if (Array.isArray(node)) return node.map((item, index) => (nameOf(item, index) === head ? withLeaf(item, rest, value) : item));
  if (isRecord(node) && head in node) return { ...node, [head]: withLeaf(node[head], rest, value) };
  return node;
}

/** The block as the English app reads it: every English twin of this block laid over its Arabic value. */
export function withEnglishValues<T>(block: string, doc: T, values: EnglishValues): T {
  const prefix = `${block}|`;
  let out: unknown = doc;
  for (const [key, value] of Object.entries(values)) {
    if (!key.startsWith(prefix) || !value) continue;
    const path = key.slice(prefix.length);
    if (hasEnglishTwin(path)) out = withLeaf(out, path.split('.'), value);
  }
  return out as T;
}
