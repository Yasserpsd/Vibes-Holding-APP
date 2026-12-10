import { randomUUID } from 'node:crypto';

import sharp from 'sharp';

import { RequestError } from '../auth/guard.js';
import type { MediaStore } from '../media/store.js';
import type { KV } from '../store.js';
import { autoAvatar, countryOfPhone, flagUrl, isLibraryAvatar, isWomanAvatar, libraryFor } from './library.js';
import { looksFemale } from './names.js';

/**
 * M315: the picture every account wears in the members directory. Three sources, the first that exists wins:
 *  1. the photo he uploaded himself (cut square, 512 px WebP, kept in the club's storage under `avatars/`);
 *  2. the library face he picked;
 *  3. a library face of his country, drawn from his contact id (`autoAvatar`) — a woman's face when the first name
 *     reads as a woman's — so no account is without a picture.
 * What is kept here is only his own choice (a file name or a face id by contact id): no name, no number (rule 2).
 */
export const AVATARS_KEY = 'avatars:state';
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const PHOTO_SIZE = 512;
export const PHOTO_FILE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.webp$/;

/** `woman`: the team's own word on which faces this account is offered (M315); absent = read from the first name. */
type Pick = { photo?: string; /** M350: when `photo` was uploaded (absent on an upload from before M350). */ photoAt?: string; avatar?: string; woman?: boolean; at: string };
type State = { picks: Record<string, Pick> };

export type PictureSource = 'photo' | 'library' | 'auto';
export type MyPicture = {
  url: string;
  source: PictureSource;
  /** The face he wears or picked ('' while his own photo shows). */
  avatar: string;
  country: string;
  /** Which faces the account is offered: the women's sheets or the men's. */
  woman: boolean;
  /** The round flag picture of that country; '' unknown. */
  flag: string;
  /** The library, the faces of his country first. */
  library: { id: string; url: string; thumb: string }[];
};

/**
 * M350 (owner, 2026-12-10: «الصور بتاعة الأعضاء المرفوعة اقدر اشوف من داشبورد… اعرف مين اللي رافع صورته وأشوفها»):
 * a member's OWN photo as the dashboard shows it. `at` is the upload time when it is known for sure; for an upload
 * from before M350 on a pick the team touched since, only «not after `notAfter`» is known — never a guessed date.
 */
export type OwnPhoto = { url: string; at: string | null; notAfter: string | null };

/**
 * When the photo of a pick was uploaded. Since M350 the upload writes `photoAt`. Before it, `at` was the time of the
 * pick's last write: the upload itself, unless the team set the account's kind (`woman`) — then `at` may be that later
 * moment, so it is only an upper limit.
 */
function photoTime(pick: Pick): { at: string | null; notAfter: string | null } {
  if (pick.photoAt) return { at: pick.photoAt, notAfter: null };
  return pick.woman === undefined ? { at: pick.at, notAfter: null } : { at: null, notAfter: pick.at };
}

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

  /** The women's faces or the men's: the team's word when it gave one, else the first name's reading. */
  private kind(pick: Pick | undefined, name: string): boolean {
    return pick?.woman ?? looksFemale(name);
  }

  libraryUrl(id: string): string {
    return `${this.deps.publicUrl}/avatars/${id}.webp`;
  }

  private photoUrl(file: string): string {
    return `${this.deps.publicUrl}/avatars/photo/${file}`;
  }

  private resolve(pick: Pick | undefined, contactId: number, country: string, name: string): { url: string; source: PictureSource; avatar: string } {
    if (pick?.photo) return { url: this.photoUrl(pick.photo), source: 'photo', avatar: '' };
    const woman = this.kind(pick, name);
    // A picked face of the other kind (the team changed the account's kind since) does not show.
    if (pick?.avatar && isLibraryAvatar(pick.avatar) && isWomanAvatar(pick.avatar) === woman) return { url: this.libraryUrl(pick.avatar), source: 'library', avatar: pick.avatar };
    const avatar = autoAvatar(contactId, country, woman);
    return { url: avatar ? this.libraryUrl(avatar) : '', source: 'auto', avatar };
  }

  /** The pictures of many accounts with one read: contact id → URL ('' only when the library itself is missing). */
  async many(members: { contactId: number; country: string; name: string }[]): Promise<Map<number, string>> {
    const state = members.length ? await this.load() : { picks: {} };
    return new Map(members.map((member) => [member.contactId, this.resolve(state.picks[String(member.contactId)], member.contactId, member.country, member.name).url]));
  }

  /** Who uploaded a photo of his own (the dashboard marks those: only they can be taken down). */
  async uploaded(): Promise<Set<number>> {
    const state = await this.load();
    return new Set(Object.entries(state.picks).filter(([, pick]) => pick.photo).map(([id]) => Number(id)));
  }

  /** M350: every member's own uploaded photo, by contact id — the dashboard's filter, row picture and sheet. */
  async ownPhotos(): Promise<Map<number, OwnPhoto>> {
    const state = await this.load();
    const found = new Map<number, OwnPhoto>();
    for (const [id, pick] of Object.entries(state.picks)) if (pick.photo) found.set(Number(id), { url: this.photoUrl(pick.photo), ...photoTime(pick) });
    return found;
  }

  /** M350: the picture an account wears, for its dashboard sheet: his own photo with its date, or the club's face he shows with. */
  async sheet(contactId: number, phone: string, name: string): Promise<{ url: string; source: PictureSource; own: OwnPhoto | null }> {
    const state = await this.load();
    const pick = state.picks[String(contactId)];
    const shown = this.resolve(pick, contactId, countryOfPhone(phone), name);
    return { url: shown.url, source: shown.source, own: pick?.photo ? { url: this.photoUrl(pick.photo), ...photoTime(pick) } : null };
  }

  async mine(contactId: number, phone: string, name: string): Promise<MyPicture> {
    const country = countryOfPhone(phone);
    const state = await this.load();
    const pick = state.picks[String(contactId)];
    const woman = this.kind(pick, name);
    return { ...this.resolve(pick, contactId, country, name), country, woman, flag: flagUrl(this.deps.publicUrl, country), library: libraryFor(country, woman).map((item) => ({ id: item.id, url: this.libraryUrl(item.id), thumb: `${this.deps.publicUrl}/avatars/thumb/${item.id}.webp` })) };
  }

  /** He picks a library face; '' = back to the face of his country. His own photo, if any, is removed: the pick shows. */
  async choose(contactId: number, avatar: string, name: string, now = Date.now()): Promise<void> {
    if (avatar && !isLibraryAvatar(avatar)) throw new RequestError('invalid_avatar', 'هذه الصورة غير متاحة، اختر صورة أخرى', 400);
    const old = await this.mutate((state) => {
      const current = state.picks[String(contactId)];
      // A man picks among the men's faces and a woman among the women's — the server's rule, not only the screen's.
      if (avatar && isWomanAvatar(avatar) !== this.kind(current, name)) throw new RequestError('invalid_avatar', 'هذه الصورة غير متاحة لحسابك، اختر صورة من الصور المعروضة', 400);
      const previous = current?.photo ?? '';
      const kept = current?.woman === undefined ? {} : { woman: current.woman };
      if (avatar) state.picks[String(contactId)] = { avatar, ...kept, at: new Date(now).toISOString() };
      else if (current?.woman === undefined) delete state.picks[String(contactId)];
      else state.picks[String(contactId)] = { ...kept, at: new Date(now).toISOString() };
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
      state.picks[String(contactId)] = { photo: file, photoAt: new Date(now).toISOString(), ...(previous?.avatar ? { avatar: previous.avatar } : {}), ...(previous?.woman === undefined ? {} : { woman: previous.woman }), at: new Date(now).toISOString() };
      return previous?.photo ?? '';
    });
    if (old) await this.deps.store.remove(`avatars/${old}`).catch(() => undefined);
  }

  /** His photo is taken down (by himself, by the team, or with his account); the face he picked before — or his country's — shows again. */
  async removePhoto(contactId: number, forget = false): Promise<boolean> {
    const old = await this.mutate((state) => {
      const pick = state.picks[String(contactId)];
      const previous = pick?.photo ?? '';
      if (forget || (pick && !pick.avatar && pick.woman === undefined)) delete state.picks[String(contactId)];
      else if (pick) {
        delete pick.photo;
        delete pick.photoAt;
      }
      return previous;
    });
    if (old) await this.deps.store.remove(`avatars/${old}`).catch(() => undefined);
    return Boolean(old);
  }

  /**
   * The team says which faces an account is offered (a first name the list read wrongly). A face he had picked from
   * the other sheets stops showing by itself (`resolve`).
   */
  async setKind(contactId: number, woman: boolean, now = Date.now()): Promise<void> {
    await this.mutate((state) => {
      const pick = state.picks[String(contactId)];
      // M350: the photo keeps its upload time — an older upload's `at` is still exact here, so it is written down before `at` moves.
      const uploadedAt = pick?.photo ? photoTime(pick).at : null;
      state.picks[String(contactId)] = { ...(pick?.photo ? { photo: pick.photo, ...(uploadedAt ? { photoAt: uploadedAt } : {}) } : {}), ...(pick?.avatar && isWomanAvatar(pick.avatar) === woman ? { avatar: pick.avatar } : {}), woman, at: new Date(now).toISOString() };
    });
  }

  /** Of these accounts, the ones offered the women's faces (the dashboard's column). */
  async women(members: { contactId: number; name: string }[]): Promise<Set<number>> {
    const state = members.length ? await this.load() : { picks: {} as State['picks'] };
    return new Set(members.filter((member) => this.kind(state.picks[String(member.contactId)], member.name)).map((member) => member.contactId));
  }

  /** The stored photo behind `/avatars/photo/<file>`. */
  async readPhoto(file: string): Promise<Buffer | null> {
    if (!PHOTO_FILE.test(file)) return null;
    return (await this.deps.store.read(`avatars/${file}`))?.body ?? null;
  }
}
