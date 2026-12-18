import sharp from 'sharp';

import type { KV } from '../store.js';

/**
 * M366 (owner, 2026-12-18: «خليها تقترح عليه اننا نستخدم الصورة ده في حسابه… عايزين نفكر في حاجة تخلي ناس اكتر ترفع
 * صورهم»): the picture a member who still wears a library face may already have somewhere, offered with one tap.
 *
 * Two places, the first that exists wins:
 *  1. «ملفاتي»: the newest JPG/PNG on his «الصورة الشخصية» shelf (a form's personal photo, or a photo he kept there);
 *  2. his Google account's picture, remembered at a Google sign-in ONLY when it reads as a real photo — Google gives
 *     every account a coloured letter when it has none, and that must never be offered as «your picture».
 * Apple never sends a picture. What is kept here is a link by contact id, never the picture itself (rule 2).
 */
export const SOCIAL_PICTURES_KEY = 'avatars:social';
const GOOGLE_HOST = /(^|\.)googleusercontent\.com$/;
const FETCH_MS = 8_000;
const MAX_BYTES = 8 * 1024 * 1024;
/**
 * Grey-level entropy (bits, 0–8) at or above which a picture reads as a photo. Google's letter on a flat colour sits
 * near 1–2; a face photo, even on a plain wall, sits near 6–7.
 */
export const PHOTO_ENTROPY_MIN = 5;

type Entry = { url: string; at: string };
type State = { pictures: Record<string, Entry> };

/** Google's picture link as a 512 px square; null for anything that is not an https link on Google's picture host. */
export function googlePictureUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > 800) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !GOOGLE_HOST.test(url.hostname) || url.username || url.password || url.port) return null;
  url.search = '';
  url.hash = '';
  // The size rides at the end of the path («…=s96-c»); ask for a square big enough for the directory.
  url.pathname = `${url.pathname.replace(/=[\w-]*$/, '')}=s512-c`;
  return url.toString();
}

/** True when the picture reads as a photo (not Google's letter on a flat colour). */
export async function looksLikePhoto(body: Buffer): Promise<boolean> {
  try {
    const stats = await sharp(body, { failOn: 'none', limitInputPixels: 30_000_000 }).resize(256, 256, { fit: 'cover' }).stats();
    return stats.entropy >= PHOTO_ENTROPY_MIN;
  } catch {
    return false;
  }
}

export type SocialPicturesOptions = { kv: KV; fetch?: typeof fetch; log?: { warn: (data: object, message: string) => void } };

export class SocialPictures {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: SocialPicturesOptions) {}

  private async load(): Promise<State> {
    return { pictures: (await this.options.kv.get<Partial<State>>(SOCIAL_PICTURES_KEY))?.pictures ?? {} };
  }

  private mutate(change: (state: State) => void): Promise<void> {
    const run = this.chain.then(async () => {
      const state = await this.load();
      change(state);
      await this.options.kv.set(SOCIAL_PICTURES_KEY, state);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** The picture's bytes, read from Google's host only; null when it cannot be read. */
  async read(url: string): Promise<Buffer | null> {
    const safe = googlePictureUrl(url);
    if (!safe) return null;
    try {
      const response = await (this.options.fetch ?? fetch)(safe, { signal: AbortSignal.timeout(FETCH_MS), redirect: 'error' });
      if (!response.ok || !(response.headers.get('content-type') ?? '').startsWith('image/')) return null;
      const body = Buffer.from(await response.arrayBuffer());
      return body.length > 0 && body.length <= MAX_BYTES ? body : null;
    } catch {
      return null;
    }
  }

  /**
   * At a Google sign-in (never awaited): the account's picture is remembered when it reads as a photo, and forgotten
   * when it no longer does (he took his photo off Google). Never fails the sign-in.
   */
  async remember(contactId: number, raw: unknown, now = new Date()): Promise<void> {
    const url = googlePictureUrl(raw);
    if (!url || !contactId) return;
    try {
      const body = await this.read(url);
      if (!body) return;
      const photo = await looksLikePhoto(body);
      await this.mutate((state) => {
        if (photo) state.pictures[String(contactId)] = { url, at: now.toISOString() };
        else delete state.pictures[String(contactId)];
      });
    } catch (error) {
      this.options.log?.warn({ err: error }, 'social picture not kept');
    }
  }

  async get(contactId: number): Promise<string | null> {
    return (await this.load()).pictures[String(contactId)]?.url ?? null;
  }

  /** With his account (the dashboard's deletion). */
  async forgetContact(contactId: number): Promise<void> {
    if (!(await this.get(contactId))) return;
    await this.mutate((state) => {
      delete state.pictures[String(contactId)];
    });
  }
}
