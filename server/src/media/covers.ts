import type { KV } from '../store.js';

/**
 * M364 (owner, 2026-12-15: «اي فيديو موجود في ابلكيشن… بدل ما يختار هو صورة اقدر انا اضيفله صورة من عندي… بحيث يكون في
 * ثمبنيل مناسب لعنوان الفيديو»): the owner's own cover picture for a Bunny film, kept per Bunny video id (an Arabic film
 * and its English twin are two ids, so each language gets its own cover). The film's stable poster link
 * `/media/stream/<id>/thumbnail.jpg` then leads to that picture instead of Bunny's frame, so every app already in the
 * stores shows it without a build. The covers live in one kv document, so the media sweep keeps their files.
 */
export const STREAM_COVERS_KEY = 'media:streamCovers';

export type StreamCover = { url: string; at: string };
export type StreamCovers = Record<string, StreamCover>;

/** A short path segment that changes with every new cover: the app caches pictures by link, so a new cover needs a new link. */
export function coverTag(cover: StreamCover): string {
  const time = Date.parse(cover.at);
  return `c${(Number.isFinite(time) ? time : 0).toString(36)}`;
}

export const COVER_TAG = /^c[0-9a-z]{1,12}$/;

export class StreamCoverStore {
  private cached: { at: number; covers: StreamCovers } | null = null;

  constructor(
    private readonly kv: KV,
    private readonly ttlMs = 30_000,
  ) {}

  async all(): Promise<StreamCovers> {
    if (this.cached && Date.now() - this.cached.at < this.ttlMs) return this.cached.covers;
    const covers = (await this.kv.get<StreamCovers>(STREAM_COVERS_KEY)) ?? {};
    this.cached = { at: Date.now(), covers };
    return covers;
  }

  async get(id: string): Promise<StreamCover | null> {
    return (await this.all())[id] ?? null;
  }

  async set(id: string, url: string, now = new Date()): Promise<StreamCover> {
    const covers = { ...((await this.kv.get<StreamCovers>(STREAM_COVERS_KEY)) ?? {}) };
    const cover = { url, at: now.toISOString() };
    covers[id] = cover;
    await this.kv.set(STREAM_COVERS_KEY, covers);
    this.cached = null;
    return cover;
  }

  async remove(id: string): Promise<void> {
    const covers = { ...((await this.kv.get<StreamCovers>(STREAM_COVERS_KEY)) ?? {}) };
    if (!(id in covers)) return;
    delete covers[id];
    await this.kv.set(STREAM_COVERS_KEY, covers);
    this.cached = null;
  }

  /**
   * Every `/media/stream/<id>/playlist.m3u8` link in a response whose film has a cover gains the cover's tag
   * (`/media/stream/<id>/<tag>/playlist.m3u8`): the app derives the poster from the film link, so the poster link
   * changes too and a phone that cached Bunny's frame fetches the cover. Other values pass through untouched.
   */
  async tagLinks<T>(value: T): Promise<T> {
    const covers = await this.all();
    if (Object.keys(covers).length === 0) return value;
    const pattern = /\/media\/stream\/([0-9a-f-]{36})\/(playlist\.m3u8|thumbnail\.jpg)(?=$|[?#])/giu;
    const walk = (node: unknown): unknown => {
      if (typeof node === 'string') {
        return node.includes('/media/stream/') ? node.replace(pattern, (whole, id: string, file: string) => (covers[id] ? `/media/stream/${id}/${coverTag(covers[id])}/${file}` : whole)) : node;
      }
      if (Array.isArray(node)) return node.map(walk);
      if (node && typeof node === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(node))) return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, walk(child)]));
      return node;
    };
    return walk(value) as T;
  }
}
