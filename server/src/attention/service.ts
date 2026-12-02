import type { FastifyBaseLogger } from 'fastify';

import { riyadhDay, riyadhHour } from '../riyadh.js';
import type { KV } from '../store.js';

/**
 * M322 (owner, 2026-12-02: «يكون في زي رسالة بريد كده +1 +2… يعرفني ان هنا في شئ جديد» and «دخلت لقيت في طلبات
 * تواصل ما وصلتني علي ايميل نهائي»): what still waits for the team, counted per dashboard section.
 *
 * A row counts while NOBODY of the team has touched it: a request still `pending`, a member message with no reply
 * after it, a contact request with no decision. The dashboard draws the count beside the section's name, and one
 * morning mail a day names the sections that hold something (the safety net for a mail that never arrived).
 */
export type AttentionSource = {
  /** The dashboard section's key (admin/src/App.tsx SECTIONS). */
  key: string;
  /** The section's Arabic name, for the morning mail. */
  label: string;
  count: () => Promise<number>;
};

export type AttentionCounts = { counts: Record<string, number>; total: number; at: string };

export const ATTENTION_DIGEST_KEY = 'attention:digest';
/** The morning window, Riyadh hours: a server that was down all morning skips the day instead of mailing at night. */
const DIGEST_FROM_HOUR = 9;
const DIGEST_UNTIL_HOUR = 12;
/** The dashboard asks once a minute from every open tab; one reading serves them all. */
const CACHE_MS = 20_000;

type Deps = {
  kv: KV;
  log: FastifyBaseLogger;
  sources: AttentionSource[];
  digest: (rows: { label: string; count: number }[], total: number) => void;
};

export class AttentionService {
  private cached: { at: number; value: AttentionCounts } | null = null;

  constructor(private readonly deps: Deps) {}

  /** Every section's count; a source that fails reads as 0 and is logged, so one broken store never hides the others. */
  async counts(now = Date.now(), fresh = false): Promise<AttentionCounts> {
    if (!fresh && this.cached && now - this.cached.at < CACHE_MS) return this.cached.value;
    const numbers = await Promise.all(
      this.deps.sources.map((source) =>
        source.count().catch((error: unknown) => {
          this.deps.log.warn({ err: error, section: source.key }, 'attention count failed');
          return 0;
        }),
      ),
    );
    const counts: Record<string, number> = {};
    this.deps.sources.forEach((source, index) => {
      counts[source.key] = Math.max(0, Math.floor(numbers[index] ?? 0));
    });
    const value = { counts, total: Object.values(counts).reduce((sum, count) => sum + count, 0), at: new Date(now).toISOString() };
    this.cached = { at: now, value };
    return value;
  }

  /** The morning mail: once a Riyadh day, inside the morning window, and only when something waits. */
  async run(now = Date.now()): Promise<'outside_morning' | 'already_sent' | 'nothing_waits' | 'sent'> {
    const hour = riyadhHour(now);
    if (hour < DIGEST_FROM_HOUR || hour >= DIGEST_UNTIL_HOUR) return 'outside_morning';
    const today = riyadhDay(now);
    const last = await this.deps.kv.get<{ day?: string }>(ATTENTION_DIGEST_KEY);
    if (last?.day === today) return 'already_sent';
    const { counts, total } = await this.counts(now, true);
    // The day is marked either way: a quiet morning stays quiet, it does not turn into a noon mail.
    await this.deps.kv.set(ATTENTION_DIGEST_KEY, { day: today, total });
    if (total === 0) return 'nothing_waits';
    const rows = this.deps.sources.map((source) => ({ label: source.label, count: counts[source.key] ?? 0 })).filter((row) => row.count > 0);
    this.deps.digest(rows, total);
    return 'sent';
  }
}
