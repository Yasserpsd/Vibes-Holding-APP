import type { AppLang } from '../lang.js';
import type { HomeContent, PortalKey } from './home.js';

/**
 * M365-20 (owner, 2026-12-17): what stands RIGHT UNDER the persona film on each persona's home.
 *
 * - entrepreneur: the gold «شركاء النجاح» card and its «انشر تطبيقك» door, moved up from the services block
 *   (the app no longer repeats them there);
 * - neutral: two picture tiles side by side, «شركاء النجاح» and «بنك المشاريع», each with its own button;
 * - investor: one wide picture with a «بنك المشاريع» button (the Projects Bank carousel lower down stays).
 *
 * The pictures are the dashboard slots `home.door.*` (content/images.ts), served with the screen banners in
 * `GET /api/images`; `slot` names the one a door reads (null = the door draws its own card, no picture).
 *
 * Additive: the field rides on `personas.<persona>.filmDoors` of `GET /api/home`, computed here and never stored,
 * so an older app ignores it and the owner's saved home block is untouched. A stored block that already carries
 * its own `filmDoors` (a later dashboard editor) wins. The doors are the same for a member and a non-member: the
 * route is public and sends no price and no payment link (hard rule 3).
 */
export type HomeFilmDoorKey = 'success-partners' | 'app-publish' | 'projects-bank';
/** `gold` = the services' gold card, `tile` = an upright picture tile (two side by side), `wide` = one wide picture. */
export type HomeFilmDoorLook = 'gold' | 'tile' | 'wide';
export type HomeFilmDoor = { key: HomeFilmDoorKey; look: HomeFilmDoorLook; title: string; route: string; slot: string | null };

/** The personas whose home carries doors under the film; the guest's home is unchanged. */
export const FILM_DOOR_PERSONAS = ['entrepreneur', 'neutral', 'investor'] as const satisfies readonly PortalKey[];

const TITLES: Record<HomeFilmDoorKey, Record<AppLang, string>> = {
  'success-partners': { ar: 'شركاء النجاح', en: 'Success Partners' },
  'app-publish': { ar: 'انشر تطبيقك بدون رسوم', en: 'Publish your app, no fees' },
  'projects-bank': { ar: 'بنك المشاريع', en: 'Projects Bank' },
};

const ROUTES: Record<HomeFilmDoorKey, string> = {
  'success-partners': '/service/success-partners',
  'app-publish': '/service/app-publish',
  'projects-bank': '/projects',
};

const LAYOUT: Record<(typeof FILM_DOOR_PERSONAS)[number], { key: HomeFilmDoorKey; look: HomeFilmDoorLook; slot: string | null }[]> = {
  entrepreneur: [
    { key: 'success-partners', look: 'gold', slot: null },
    { key: 'app-publish', look: 'gold', slot: null },
  ],
  neutral: [
    { key: 'success-partners', look: 'tile', slot: 'home.door.partners' },
    { key: 'projects-bank', look: 'tile', slot: 'home.door.bank' },
  ],
  investor: [{ key: 'projects-bank', look: 'wide', slot: 'home.door.investor-bank' }],
};

/** The doors under one persona's film, in the asking app's language. */
export function filmDoorsFor(persona: (typeof FILM_DOOR_PERSONAS)[number], lang: AppLang): HomeFilmDoor[] {
  return LAYOUT[persona].map((door) => ({ ...door, title: TITLES[door.key][lang], route: ROUTES[door.key] }));
}

/** The home block with each persona's `filmDoors` added (a persona the stored block lacks is left out, as before). */
export function withFilmDoors<T extends HomeContent>(home: T, lang: AppLang): T {
  if (!home.personas) return home;
  const personas = { ...home.personas };
  for (const persona of FILM_DOOR_PERSONAS) {
    const variant = personas[persona];
    if (!variant || Array.isArray(variant.filmDoors)) continue;
    personas[persona] = { ...variant, filmDoors: filmDoorsFor(persona, lang) };
  }
  return { ...home, personas };
}
