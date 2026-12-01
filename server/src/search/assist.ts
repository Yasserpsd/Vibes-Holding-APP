import type { FastifyBaseLogger } from 'fastify';

import { RateLimiter } from '../auth/rateLimit.js';
import { fold } from '../directory/service.js';
import { riyadhDay } from '../riyadh.js';
import type { KV } from '../store.js';

/**
 * M317, the last resort (owner, 2026-12-02, «نفذ» on «المستشار يتدخل لما النتائج تبقى ضعيفة — وده له تكلفة تشغيل على كل
 * بحث»): when the typed words and their closest spellings find NOTHING, the advisor's model is asked what the member
 * most likely means and answers with a few search words; the search then runs on those words over the same texts.
 * The model never writes a result and never sees a member's data — only the typed query goes out.
 *
 * Cost is kept small on purpose: one short call (a few dozen tokens back), only on an empty result, never for a
 * query under four letters, answers remembered (the same query is never asked twice), a dozen calls per
 * account in ten minutes, and a daily ceiling for the whole club. Any failure answers «no words»: the search then
 * simply shows what it found, as before.
 */
const ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const TIMEOUT_MS = 5_000;
const STATE_KEY = 'search:assist';
const REMEMBERED = 600;
export const ASSIST_DAILY_CAP = 400;
const PER_ACCOUNT = { limit: 12, windowMs: 10 * 60_000 };
const SYSTEM = [
  'You help the search box of a Saudi business club app (Investors Club). It searches four things: investment projects of a "Projects Bank" (startups by sector and stage), club meetups and events, club services, and management messages.',
  'The member typed a query that found nothing. Most members are Saudi: expect Saudi (Najdi or Hijazi) and Gulf dialect first, sometimes Egyptian or Levantine; it may also hold typing mistakes, a transliteration, or describe the thing in other words.',
  'Answer ONLY with a JSON array of up to 6 single-word search keywords most likely to appear in the titles or descriptions the member is looking for: corrected spellings first, then close synonyms; Modern Standard Arabic words first, an English word only when useful. No sentences, no explanations.',
].join(' ');

type State = { day: string; calls: number; answers: [string, string[]][] };

export type SearchAssistDeps = { apiKey: string; model: string; kv: KV; log: FastifyBaseLogger; fetchImpl?: typeof fetch; dailyCap?: number };

export class SearchAssist {
  private readonly limiter = new RateLimiter();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: SearchAssistDeps) {}

  private async load(now: number): Promise<State> {
    const saved = await this.deps.kv.get<Partial<State>>(STATE_KEY);
    const day = riyadhDay(now);
    return { day, calls: saved?.day === day ? (saved.calls ?? 0) : 0, answers: saved?.answers ?? [] };
  }

  /**
   * The words the model suggests for a query that found nothing; [] when it has none, may not be asked (the caps),
   * or failed. `who` names the asker for the per-account cap (a contact id or an address).
   */
  async keywords(q: string, who: string, now = Date.now()): Promise<string[]> {
    const key = fold(q);
    if (key.replace(/\s/g, '').length < 4) return [];
    const state = await this.load(now);
    const known = state.answers.find(([query]) => query === key);
    if (known) return known[1];
    if (state.calls >= (this.deps.dailyCap ?? ASSIST_DAILY_CAP) || !this.limiter.hit(who, PER_ACCOUNT.limit, PER_ACCOUNT.windowMs)) return [];
    const words = await this.ask(q);
    // One writer at a time: two searches finishing together must not lose each other's answer or count.
    const save = this.chain.then(async () => {
      const fresh = await this.load(now);
      fresh.calls += 1;
      if (words) fresh.answers = [...fresh.answers.filter(([query]) => query !== key), [key, words] as [string, string[]]].slice(-REMEMBERED);
      await this.deps.kv.set(STATE_KEY, fresh);
    });
    this.chain = save.catch(() => undefined);
    await save.catch((error: unknown) => this.deps.log.warn({ err: error }, 'search assist: could not remember an answer'));
    return words ?? [];
  }

  /** One short call; null on any failure (nothing is remembered for it, so a later search may ask again). */
  private async ask(q: string): Promise<string[] | null> {
    try {
      const response = await (this.deps.fetchImpl ?? fetch)(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.deps.apiKey}` },
        body: JSON.stringify({ model: this.deps.model, temperature: 0, max_tokens: 80, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: q.slice(0, 80) }] }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`model answered ${response.status}`);
      const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
      const text = body.choices?.[0]?.message?.content ?? '';
      const list: unknown = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
      if (!Array.isArray(list)) return [];
      return list
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length >= 2 && item.length <= 40)
        .slice(0, 6);
    } catch (error) {
      this.deps.log.warn({ err: error }, 'search assist: the model did not answer');
      return null;
    }
  }
}
