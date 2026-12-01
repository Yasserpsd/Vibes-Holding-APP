import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { COUNTRIES } from '../hub/phone.js';

/**
 * M315 (owner, 2026-12-01: «لازم كل اكونت ليه صورة… النظام اوتوماتيك يعرف العضو منين ويختارله صوره مناسبة حسب الدولة»):
 * the club's own avatar library — the owner's sheets cut into single faces by `scripts/avatars-cut.mjs` (files and
 * `manifest.json` under `server/assets/avatars`). An account that uploaded no photo and picked no avatar wears one of
 * the faces of its country's group, always the same one (drawn from its contact id).
 */
export type AvatarGroup = 'gulf' | 'oman' | 'yemen' | 'arab' | 'maghreb' | 'sudan' | 'southasia' | 'eastasia' | 'seasia' | 'central' | 'western' | 'latin' | 'africa';
export type LibraryAvatar = { id: string; group: AvatarGroup };

const ASSETS = new URL('../../assets/avatars/', import.meta.url);
export const AVATAR_ID = /^[a-z]+-\d{2}$/;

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
export function autoAvatar(contactId: number, country: string): string {
  const library = avatarLibrary();
  if (!library.length) return '';
  const groups = groupsOfCountry(country);
  const pool = library.filter((item) => item.group === groups[0]);
  const faces = pool.length ? pool : library;
  const pick = createHash('sha256').update(`avatar:${contactId}`).digest().readUInt32BE(0) % faces.length;
  return faces[pick]?.id ?? '';
}

/** The library as a picker shows it: the faces of the account's own country first, then every other one. */
export function libraryFor(country: string): LibraryAvatar[] {
  const groups = groupsOfCountry(country);
  const rank = (group: AvatarGroup): number => (groups.includes(group) ? groups.indexOf(group) : groups.length);
  return [...avatarLibrary()].sort((a, b) => rank(a.group) - rank(b.group));
}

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
