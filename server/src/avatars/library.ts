import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { COUNTRIES } from '../hub/phone.js';

/**
 * M315 (owner, 2026-12-01: «لازم كل اكونت ليه صورة… النظام اوتوماتيك يعرف العضو منين ويختارله صوره مناسبة حسب الدولة»):
 * the club's own avatar library — the owner's sheets cut into single faces by `scripts/avatars-cut.mjs` (files and
 * `manifest.json` under `server/assets/avatars`). An account that uploaded no photo and picked no avatar wears one of
 * the faces of its country's group, always the same one (drawn from its contact id) — a woman's face when its first
 * name reads as a woman's (`names.ts`).
 */
export type AvatarGroup = 'gulf' | 'oman' | 'yemen' | 'arab' | 'maghreb' | 'sudan' | 'southasia' | 'eastasia' | 'seasia' | 'central' | 'western' | 'latin' | 'africa' | 'niqab';
/** `woman`: a face of the women's sheets (ids `w-<group>-NN`). */
export type LibraryAvatar = { id: string; group: AvatarGroup; woman?: boolean };

const ASSETS = new URL('../../assets/avatars/', import.meta.url);
export const AVATAR_ID = /^(?:w-)?[a-z]+-\d{2}$/;

let cached: LibraryAvatar[] | null = null;
/** Every face of the library, in the manifest's order. Empty when the folder is missing (the directory then shows no picture). */
export function avatarLibrary(): LibraryAvatar[] {
  if (cached) return cached;
  try {
    cached = (JSON.parse(readFileSync(new URL('manifest.json', ASSETS), 'utf8')) as LibraryAvatar[]).filter((item) => AVATAR_ID.test(item.id));
  } catch {
    cached = [];
  }
  return cached;
}

export const isLibraryAvatar = (id: string): boolean => avatarLibrary().some((item) => item.id === id);
/** Whether a face belongs to the women's sheets. */
export const isWomanAvatar = (id: string): boolean => avatarLibrary().some((item) => item.id === id && item.woman === true);

/**
 * M329 (owner, 2026-12-03: «يشوف صفحة الدليل… بس كلها مطموسة»): the faces the LOCKED directory page draws under its
 * blur for a visitor without the annual membership. A fixed pick of the library — the same for everyone, whoever
 * is in the directory and however many — so it says nothing about any member (not even how many there are).
 */
export function previewFaces(): string[] {
  const library = avatarLibrary();
  const of = (woman: boolean, count: number) => library.filter((item) => item.group === 'gulf' && (item.woman === true) === woman).slice(0, count).map((item) => item.id);
  const [men, women] = [of(false, 6), of(true, 2)];
  // Laid so the two women's faces do not sit side by side in the two-column grid.
  return [...men.slice(0, 2), ...women.slice(0, 1), ...men.slice(2, 5), ...women.slice(1), ...men.slice(5)];
}

/** The picture file of a library face; null for an unknown id. */
export function readLibraryAvatar(id: string, thumb = false): Buffer | null {
  if (!isLibraryAvatar(id)) return null;
  try {
    return readFileSync(new URL(`${thumb ? 't/' : ''}${id}.webp`, ASSETS));
  } catch {
    return null;
  }
}

const list = (codes: string): string[] => codes.split(' ');
/** Which groups dress an account of a country, the closest first. A country named nowhere wears the suits (`western`). */
const COUNTRY_GROUPS: [string[], AvatarGroup[]][] = [
  [list('sa ae kw qa bh'), ['gulf']],
  [list('om'), ['oman', 'gulf']],
  [list('ye'), ['yemen', 'arab']],
  [list('eg jo lb sy iq ps ly'), ['arab']],
  [list('ma dz tn mr'), ['maghreb', 'arab']],
  [list('sd'), ['sudan', 'arab']],
  [list('in pk bd lk np af mv bt'), ['southasia']],
  [list('cn jp kr kp tw hk mo mn vn'), ['eastasia']],
  [list('my id ph th sg bn kh la mm tl'), ['seasia']],
  [list('tr kz uz az tm kg tj ir'), ['central', 'arab']],
  [list('mx br ar co cl pe ve ec bo py uy cu do gt hn sv ni cr pa pr'), ['latin']],
  [list('ng gh ke et za sn tz ug so dj td ml ne cm ci bf bj tg gn sl lr gm gw cv ao mz zm zw mw bw na ls sz rw bi cd cg ga gq cf er ss km mg mu sc st'), ['africa']],
];
const DEFAULT_GROUPS: AvatarGroup[] = ['western'];

export function groupsOfCountry(country: string): AvatarGroup[] {
  return COUNTRY_GROUPS.find(([codes]) => codes.includes(country))?.[1] ?? (country ? DEFAULT_GROUPS : ['gulf']);
}

/**
 * The face an account wears by itself: one of its country's first group, fixed by its contact id. An unknown country
 * (no number on the account) reads as the club's home, the Gulf.
 */
export function autoAvatar(contactId: number, country: string, woman = false): string {
  const library = avatarLibrary().filter((item) => (item.woman === true) === woman);
  if (!library.length) return woman ? autoAvatar(contactId, country) : '';
  // The closest group that has a face of this kind. The women's sheets draw fewer regions: a woman of a country with
  // none of her own wears a businesswoman's suit (`arab`), and where a hijab is the custom the `gulf` faces follow.
  const groups = woman ? [...groupsOfCountry(country), 'arab' as const, 'gulf' as const] : groupsOfCountry(country);
  const pool = groups.map((group) => library.filter((item) => item.group === group)).find((faces) => faces.length) ?? [];
  const faces = pool.length ? pool : library;
  const pick = createHash('sha256').update(`avatar:${contactId}`).digest().readUInt32BE(0) % faces.length;
  return faces[pick]?.id ?? '';
}

/** The library as a picker shows it to one account: the faces of its own kind, its own country's first. */
export function libraryFor(country: string, woman = false): LibraryAvatar[] {
  const groups = groupsOfCountry(country);
  const rank = (group: AvatarGroup): number => (groups.includes(group) ? groups.indexOf(group) : groups.length);
  // Owner (2026-12-01: «ما ينفع رجل يختار افتار ست او ست تختار افتار رجل»): a man is offered the men's faces only and
  // a woman the women's only (the niqab faces among them), the faces of the account's own country first.
  return avatarLibrary()
    .filter((item) => (item.woman === true) === woman)
    .sort((a, b) => rank(a.group) - rank(b.group));
}

const FLAGS = new URL('../../assets/flags/', import.meta.url);
/** The round flag picture of a country (cut by `scripts/flags-cut.mjs`); null for an unknown code. */
export function readFlag(country: string): Buffer | null {
  if (!/^[a-z]{2}$/.test(country)) return null;
  try {
    return readFileSync(new URL(`${country}.webp`, FLAGS));
  } catch {
    return null;
  }
}
/** Where the app reads a country's round flag; '' when the account names no country. */
export const flagUrl = (publicUrl: string, country: string | undefined): string => (country && /^[a-z]{2}$/.test(country) ? `${publicUrl}/flags/${country}.webp` : '');

const DIALS = [...new Set(COUNTRIES.map((country) => country.dial))].sort((a, b) => b.length - a.length);

/**
 * The country of an account, read from its number as the hub keeps it: a Saudi number is stored 05XXXXXXXX, every
 * other one as international digits. Two countries behind one dial code (1, 7) read as the first of the list.
 * '' = no number, or one that names no country.
 */
export function countryOfPhone(phone: string): string {
  let digits = phone.replace(/\D+/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!digits) return '';
  if ((digits.length === 10 && digits.startsWith('05')) || (digits.length === 9 && digits.startsWith('5'))) return 'sa';
  const dial = DIALS.find((code) => digits.startsWith(code));
  return (dial && COUNTRIES.find((country) => country.dial === dial)?.code) || '';
}
