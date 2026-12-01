import { randomUUID } from 'node:crypto';

import sharp from 'sharp';

import { RequestError } from '../auth/guard.js';
import type { MediaStore } from '../media/store.js';
import type { KV } from '../store.js';
import { autoAvatar, countryOfPhone, isLibraryAvatar, libraryFor } from './library.js';

/**
 * M315: the picture every account wears in the members directory. Three sources, the first that exists wins:
 *  1. the photo he uploaded himself (cut square, 512 px WebP, kept in the club's storage under `avatars/`);
 *  2. the library face he picked;
 *  3. a library face of his country, drawn from his contact id (`autoAvatar`) — so no account is without a picture.
 * What is kept here is only his own choice (a file name or a face id by contact id): no name, no number (rule 2).
 */
export const AVATARS_KEY = 'avatars:state';
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const PHOTO_SIZE = 512;
export const PHOTO_FILE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.webp$/;

type Pick = { photo?: string; avatar?: string; at: string };
type State = { picks: Record<string, Pick> };

export type PictureSource = 'photo' | 'library' | 'auto';
export type MyPicture = {
  url: string;
  source: PictureSource;
  /** The face he wears or picked ('' while his own photo shows). */
  avatar: string;
  country: string;
  /** The library, the faces of his country first. */
  library: { id: string; url: string; thumb: string }[];
};

export type AvatarDeps = { kv: KV; store: MediaStore; publicUrl: string };

export class AvatarService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: AvatarDeps) {}

  private async load(): Promise<State> {
    return { picks: (await this.deps.kv.get<Partial<State>>(AVATARS_KEY))?.picks ?? {} };
  }

  private mutate<T>(change: (state: State) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const state = await this.load();
      const result = change(state);
      await this.deps.kv.set(AVATARS_KEY, state);
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  libraryUrl(id: string): string {
    return `${this.deps.publicUrl}/avatars/${id}.webp`;
  }

  private photoUrl(file: string): string {
    return `${this.deps.publicUrl}/avatars/photo/${file}`;
  }

  private resolve(pick: Pick | undefined, contactId: number, country: string): { url: string; source: PictureSource; avatar: string } {
    if (pick?.photo) return { url: this.photoUrl(pick.photo), source: 'photo', avatar: '' };
    if (pick?.avatar && isLibraryAvatar(pick.avatar)) return { url: this.libraryUrl(pick.avatar), source: 'library', avatar: pick.avatar };
    const avatar = autoAvatar(contactId, country);
    return { url: avatar ? this.libraryUrl(avatar) : '', source: 'auto', avatar };
  }

  /** The pictures of many accounts with one read: contact id → URL ('' only when the library itself is missing). */
  async many(members: { contactId: number; country: string }[]): Promise<Map<number, string>> {
    const state = members.length ? await this.load() : { picks: {} };
    return new Map(members.map((member) => [member.contactId, this.resolve(state.picks[String(member.contactId)], member.contactId, member.country).url]));
  }

  /** Who uploaded a photo of his own (the dashboard marks those: only they can be taken down). */
  async uploaded(): Promise<Set<number>> {
    const state = await this.load();
    return new Set(Object.entries(state.picks).filter(([, pick]) => pick.photo).map(([id]) => Number(id)));
  }

  async mine(contactId: number, phone: string): Promise<MyPicture> {
    const country = countryOfPhone(phone);
    const state = await this.load();
    return { ...this.resolve(state.picks[String(contactId)], contactId, country), country, library: libraryFor(country).map((item) => ({ id: item.id, url: this.libraryUrl(item.id), thumb: `${this.deps.publicUrl}/avatars/thumb/${item.id}.webp` })) };
  }

  /** He picks a library face; '' = back to the face of his country. His own photo, if any, is removed: the pick shows. */
  async choose(contactId: number, avatar: string, now = Date.now()): Promise<void> {
    if (avatar && !isLibraryAvatar(avatar)) throw new RequestError('invalid_avatar', 'هذه الصورة غير متاحة، اختر صورة أخرى', 400);
    const old = await this.mutate((state) => {
      const previous = state.picks[String(contactId)]?.photo ?? '';
      if (avatar) state.picks[String(contactId)] = { avatar, at: new Date(now).toISOString() };
      else delete state.picks[String(contactId)];
      return previous;
    });
    if (old) await this.deps.store.remove(`avatars/${old}`).catch(() => undefined);
  }

  /** His own photo: any phone picture, turned upright, cut square around the middle and stored small. */
  async upload(contactId: number, body: Buffer, now = Date.now()): Promise<void> {
    if (body.length > PHOTO_MAX_BYTES) throw new RequestError('too_large', 'حجم الصورة أكبر من 8 ميجابايت، اختر صورة أصغر', 413);
    let picture: Buffer;
    try {
      picture = await sharp(body, { failOn: 'none', limitInputPixels: 60_000_000 }).rotate().resize(PHOTO_SIZE, PHOTO_SIZE, { fit: 'cover', position: 'attention' }).webp({ quality: 84 }).toBuffer();
    } catch {
      throw new RequestError('invalid_image', 'تعذّرت قراءة الصورة. اختر صورة بصيغة JPG أو PNG', 400);
    }
    const file = `${randomUUID()}.webp`;
    await this.deps.store.put(`avatars/${file}`, picture, 'image/webp');
    const old = await this.mutate((state) => {
      const previous = state.picks[String(contactId)];
      state.picks[String(contactId)] = { photo: file, ...(previous?.avatar ? { avatar: previous.avatar } : {}), at: new Date(now).toISOString() };
      return previous?.photo ?? '';
    });
    if (old) await this.deps.store.remove(`avatars/${old}`).catch(() => undefined);
  }

  /** His photo is taken down (by himself, by the team, or with his account); the face he picked before — or his country's — shows again. */
  async removePhoto(contactId: number, forget = false): Promise<boolean> {
    const old = await this.mutate((state) => {
      const pick = state.picks[String(contactId)];
      const previous = pick?.photo ?? '';
      if (forget || (pick && !pick.avatar)) delete state.picks[String(contactId)];
      else if (pick) delete pick.photo;
      return previous;
    });
    if (old) await this.deps.store.remove(`avatars/${old}`).catch(() => undefined);
    return Boolean(old);
  }

  /** The stored photo behind `/avatars/photo/<file>`. */
  async readPhoto(file: string): Promise<Buffer | null> {
    if (!PHOTO_FILE.test(file)) return null;
    return (await this.deps.store.read(`avatars/${file}`))?.body ?? null;
  }
}
