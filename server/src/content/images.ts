import { createHash } from 'node:crypto';

import type { AppLang } from '../lang.js';
import type { KV } from '../store.js';
import { getServicesContent } from './services.js';

/**
 * M81 «صور التطبيق»: the owner's REAL imagery, employed in context — HQ photos on the HQ screen,
 * the studio photos on the podcast service, and so on. The slots are code-defined (like the values
 * editor's rule: adding rows stays code-side); the owner fills each slot from the dashboard with an
 * upload, and the app receives the urls inside the content it already reads (hq photos, service
 * images). Nothing is bundled in the binary; everything stays server-driven.
 *
 * M270 (owner, 2026-11-25: «عايزك تزود اوي الصور… وزعها علي كامل التطبيق… صور طول الوقت متجددة… وشوية ونضيف
 * صور جديدة» + «يبقي كله انجليزي في النسخة الانجليزي»): three more families of slots — the home's moving
 * banners, the membership's banner and benefit photos, the photo of each home door card — and an ENGLISH
 * picture beside every slot that carries lettering. The English app reads the English picture where one
 * was uploaded and the slot's own picture otherwise, so a photo with no words is uploaded once.
 */
export type ImageSlot = {
  key: string;
  label: string;
  group: string;
  url: string | null;
  /** M270: the same slot's picture for the English app (null = the English app shows `url`). */
  urlEn: string | null;
  /** M270: the slot's pictures usually carry words, so the dashboard offers the English upload beside it. */
  bilingual: boolean;
};

export const IMAGES_KEY = 'content:images';

/**
 * The HQ gallery: up to this many photos, shown in slot order on the HQ screen.
 * M270 (owner, 2026-11-25: «استخدم كله… استخدم اكبر كمية ممكنة»): twelve, so the new hall photographs join his own six.
 */
const HQ_SLOTS = 12;

/**
 * M105 (owner, 2026-10-19): every service page carries an auto-rotating banner — up to this many photos.
 * M270: twelve (it was six), so new posters are ADDED to a service whose six were already his.
 */
const SERVICE_SLOTS = 12;

/** One document: `<slot>` → the picture, `en:<slot>` → the English app's picture of the same slot. */
type StoredImages = Record<string, string>;
const EN = 'en:';

const stored = async (kv: KV): Promise<StoredImages> => (await kv.get<StoredImages>(IMAGES_KEY)) ?? {};

/** What one language's app sees: every slot's own picture, and for English its English picture on top. */
function seenIn(saved: StoredImages, lang: AppLang): StoredImages {
  const view: StoredImages = {};
  for (const [key, url] of Object.entries(saved)) if (!key.startsWith(EN)) view[key] = url;
  if (lang === 'en') for (const [key, url] of Object.entries(saved)) if (key.startsWith(EN)) view[key.slice(EN.length)] = url;
  return view;
}

const hqKeys = (): string[] => Array.from({ length: HQ_SLOTS }, (_, index) => `hq.${index + 1}`);

/** M121: the owner's photo on the premium «فرصة Vibes Ventures» home card — the golden emblem wash stands in while empty. */
const OPPORTUNITY_SLOT = { key: 'golden.opportunity', label: 'صورة فرصة Vibes Ventures', group: 'الفرصة الذهبية (كارت الرئيسية)' };

/** Screen banners (M81 extension, owner 2026-10-18): a wide image slot per key screen — shown only when filled. */
const BANNER_SLOTS: { key: string; label: string }[] = [
  { key: 'home.banner', label: 'بانر الرئيسية (تحت المقدمة)' },
  { key: 'golden.banner', label: 'بانر الشركات الذهبية' },
  { key: 'membership.banner', label: 'بانر العضوية' },
  { key: 'about.banner', label: 'بانر عن النادي' },
  // M270: the meetups and the agenda screens open on a picture too.
  { key: 'meetups.banner', label: 'بانر الملتقيات' },
  { key: 'agenda.banner', label: 'بانر أجندة النادي' },
];

/**
 * M308 (owner, 2026-11-30: «صورة وتحت بوتون… والاثنين يكونوا جنب بعض»): the two picture tiles of the home — the
 * founder's portrait over «لقاء مع المؤسس» and a club photograph over «دليل الأعضاء». Served with the screen
 * banners (`images`), one picture for both languages (a photograph carries no lettering). An empty slot keeps
 * the tile: the app draws its golden emblem there instead.
 */
const TILE_SLOTS: { key: string; label: string }[] = [
  { key: 'home.tile.founder', label: 'صورة مربع «لقاء مع المؤسس» (صورة طولية للوجه)' },
  { key: 'home.tile.directory', label: 'صورة مربع «دليل الأعضاء» (صورة طولية)' },
];
const TILE_GROUP = 'مربعات الرئيسية (لقاء مع المؤسس ودليل الأعضاء)';
/**
 * M365-10: the first-open tour — one picture per screen, shown before sign-in (`GET /api/images` is public), with an
 * English picture each (a lettered picture needs its twin). Served with the screen banners; an empty slot keeps the
 * photograph bundled in the app.
 */
const TOUR_SLOTS: { key: string; label: string }[] = [
  { key: 'tour.1', label: 'جولة أول فتح — الشاشة 1 (نادي أعمال)' },
  { key: 'tour.2', label: 'جولة أول فتح — الشاشة 2 (فرص الشراكات)' },
  { key: 'tour.3', label: 'جولة أول فتح — الشاشة 3 (الخدمات)' },
  { key: 'tour.4', label: 'جولة أول فتح — الشاشة 4 (العلاقات لا تُقدَّر بثمن)' },
];
const TOUR_GROUP = 'جولة أول فتح للتطبيق (صورة لكل شاشة قبل بوابة الدخول)';

/**
 * M365-20 (owner, 2026-12-17): the pictures right under the persona film — the neutral's two tiles «شركاء النجاح» and
 * «بنك المشاريع» (upright, like the M308 tiles) and the investor's one wide «بنك المشاريع» picture. Each has an
 * English twin (`en:<slot>`, dashboard rule 2026-12-10); an empty slot keeps its door on the golden emblem. Served
 * with the screen banners (`images`). The `home.door.` prefix keeps them apart from the M308 `home.tile.` pair.
 */
export const DOOR_SLOTS: { key: string; label: string }[] = [
  { key: 'home.door.partners', label: 'صورة مربع «شركاء النجاح» — رئيسية المحايد (صورة طولية)' },
  { key: 'home.door.bank', label: 'صورة مربع «بنك المشاريع» — رئيسية المحايد (صورة طولية)' },
  { key: 'home.door.investor-bank', label: 'صورة «بنك المشاريع» — رئيسية المستثمر (صورة عريضة)' },
];

/**
 * Owner, 2026-12-18 («كل مرة صورة جديدة وحاجه جديدة»): the two upright tiles take up to this many pictures — the slot
 * itself plus `<slot>.2` … `<slot>.N` — and every `GET /api/images` answers the next one in turn, so each opening of
 * the home shows another. The app still reads the one `home.door.*` key: older binaries rotate too, no build.
 * The English app turns only through pictures that HAVE an English twin (nothing Arabic in the English app); with
 * none it shows the slot's own picture as before.
 */
export const DOOR_ROTATING = ['home.door.partners', 'home.door.bank'];
export const DOOR_ROTATE_SLOTS = 8;
const doorRotationKeys = (key: string): string[] => [key, ...Array.from({ length: DOOR_ROTATE_SLOTS - 1 }, (_, index) => `${key}.${index + 2}`)];
let doorTurn = 0;

/**
 * Owner, 2026-12-18 («عايز الصور تتغير كل مرة»): one shared counter let a member see the same tile twice in a row
 * whenever other phones asked in between. Each viewer now keeps a turn of their own, starting at a random picture,
 * so their next opening always shows the next picture. A viewer is the signed-in token (hashed, never stored as
 * is), else the address + phone model; at most DOOR_VIEWERS are remembered (the oldest forgotten first, in memory).
 */
const DOOR_VIEWERS = 20_000;
const doorViewers = new Map<string, number>();
function nextDoorTurn(viewer: string | undefined): number {
  if (!viewer) return (doorTurn += 1);
  const last = doorViewers.get(viewer);
  const turn = last === undefined ? Math.floor(Math.random() * 1_000_000) : last + 1;
  doorViewers.delete(viewer);
  doorViewers.set(viewer, turn);
  if (doorViewers.size > DOOR_VIEWERS) {
    const oldest = doorViewers.keys().next().value;
    if (oldest !== undefined) doorViewers.delete(oldest);
  }
  return turn;
}

/** The viewer a rotation is kept for: a hash of the sign-in token, else of the address + user agent. */
export function doorViewer(authorization: string | undefined, ip: string, userAgent: string | undefined): string {
  const who = authorization ? `t:${authorization}` : `a:${ip}|${userAgent ?? ''}`;
  return createHash('sha256').update(who).digest('base64url').slice(0, 22);
}

/** The door's pictures the asking language may turn through, in slot order. */
export function doorChoices(saved: StoredImages, key: string, lang: AppLang): string[] {
  const keys = doorRotationKeys(key);
  if (lang === 'en') {
    const english = keys.map((slot) => saved[EN + slot]).filter((url): url is string => Boolean(url));
    if (english.length) return english;
    return saved[key] ? [saved[key]] : [];
  }
  return keys.map((slot) => saved[slot]).filter((url): url is string => Boolean(url));
}
const DOOR_GROUP = 'تحت فيديو الرئيسية (شركاء النجاح وبنك المشاريع)';

/**
 * M270: the home's moving banners. A banner is a finished advertisement that opens a screen, so each slot is
 * named by the screen it opens — the owner drops a picture in «يفتح العضوية» and the tap is already right,
 * with no link to type. The app plays the filled slots round-robin (the first of each door, then the second…).
 */
const SLIDE_DOORS: { key: string; label: string; route: string; slots: number }[] = [
  { key: 'membership', label: 'يفتح العضوية', route: '/membership', slots: 3 },
  { key: 'partners', label: 'يفتح شركاء النجاح', route: '/service/success-partners', slots: 2 },
  { key: 'meetups', label: 'يفتح الملتقيات', route: '/meetups', slots: 2 },
  { key: 'agenda', label: 'يفتح أجندة النادي', route: '/agenda', slots: 2 },
  { key: 'services', label: 'يفتح خدمات النادي', route: '/services', slots: 2 },
  { key: 'hq', label: 'يفتح مقر النادي', route: '/hq', slots: 2 },
];
const SLIDE_GROUP = 'بنرات الرئيسية المتحركة (كل خانة تفتح شاشتها)';

/** M270: photo sets the app reads whole, in slot order — `<set>.<n>`. */
const PHOTO_SETS: { key: string; label: string; group: string; slots: number; bilingual: boolean }[] = [
  { key: 'membership.slide', label: 'بانر العضوية المتحرك', group: 'العضوية (بانر متحرك أعلى صفحة العضوية)', slots: 4, bilingual: true },
  { key: 'membership.photo', label: 'صورة مزايا العضوية', group: 'مزايا العضوية (صورة أعلى كل كارت في الرئيسية)', slots: 8, bilingual: false },
  { key: 'home.card.success-partners', label: 'كارت شركاء النجاح', group: 'كروت الرئيسية (صورة الكارت)', slots: 4, bilingual: false },
  { key: 'home.card.app-publish', label: 'كارت انشر تطبيقك', group: 'كروت الرئيسية (صورة الكارت)', slots: 2, bilingual: false },
  // Owner (2026-11-25: «وعايزين صور في صفحة الدخول برده»): the gate's photograph and the strip over the sign-in form.
  // Owner, the same hour («عايز كله يكون كده… كل الصفحات»): the photograph every titled page opens on.
  { key: 'page.photo', label: 'صورة أعلى الصفحات', group: 'أعلى الصفحات (كل صفحة تفتح على صورة منها)', slots: 12, bilingual: false },
  { key: 'auth.photo', label: 'صورة شاشات الدخول', group: 'شاشات الدخول (أعلى شاشة البداية وتسجيل الدخول)', slots: 6, bilingual: false },
];

/** M304: `id` names the banner for the tap counter — its slot and a mark of its picture; a new picture is a new banner. */
export type HomeSlide = { url: string; route: string; id: string };

/**
 * M304: the id of the banner standing in a home slot now. The mark comes from the slot's own picture (the English
 * picture is the same banner in another language), so replacing the picture starts a new count and the old
 * banner's taps stay stored under its old id, out of sight.
 */
function slideId(saved: StoredImages, key: string): string | null {
  const base = saved[key] ?? saved[EN + key];
  return base ? `${key}~${createHash('sha256').update(base).digest('hex').slice(0, 8)}` : null;
}

/** M304: the home banners that are filled now — slot key → banner id — for the dashboard's tap counts. */
export async function homeBannerIds(kv: KV): Promise<Record<string, string>> {
  const saved = await stored(kv);
  const ids: Record<string, string> = {};
  for (const door of SLIDE_DOORS) {
    for (let index = 1; index <= door.slots; index += 1) {
      const key = `home.slide.${door.key}.${index}`;
      const id = slideId(saved, key);
      if (id) ids[key] = id;
    }
  }
  return ids;
}
/**
 * `doors` (owner, 2026-12-18: the bank tile sat on one picture while he looked at the home): every picture each
 * upright tile may turn through, in slot order, so the app (2.0.1+) cross-fades through them while the home is open,
 * starting at `images[<slot>]` — this viewer's picture of the turn. Additive: 1.x / 2.0.0 read `images` alone.
 */
export type AppImages = { images: Record<string, string>; slides: HomeSlide[]; sets: Record<string, string[]>; doors: Record<string, string[]> };

/** The catalog the dashboard shows: every slot, labeled in the owner's words, filled or empty. */
export async function imageSlots(kv: KV): Promise<ImageSlot[]> {
  const [saved, services] = await Promise.all([stored(kv), getServicesContent(kv)]);
  const slots: ImageSlot[] = [];
  const add = (key: string, label: string, group: string, bilingual: boolean) =>
    slots.push({ key, label, group, url: saved[key] ?? null, urlEn: saved[EN + key] ?? null, bilingual });

  hqKeys().forEach((key, index) => add(key, `صورة المقر ${index + 1}`, 'مقر النادي (معرض الصور)', false));
  for (const door of SLIDE_DOORS) {
    for (let index = 1; index <= door.slots; index += 1) add(`home.slide.${door.key}.${index}`, `بنر ${door.label} — ${index}`, SLIDE_GROUP, true);
  }
  for (const set of PHOTO_SETS) {
    for (let index = 1; index <= set.slots; index += 1) add(`${set.key}.${index}`, `${set.label} — ${index}`, set.group, set.bilingual);
  }
  for (const service of [...services.services].sort((a, b) => a.order - b.order)) {
    // M105: slot 1 keeps its historic key (older uploads stay); slots 2..N extend the rotating banner.
    for (let index = 1; index <= SERVICE_SLOTS; index += 1) {
      const key = index === 1 ? `service.${service.key}` : `service.${service.key}.${index}`;
      add(key, index === 1 ? service.title : `${service.title} — صورة ${index}`, 'الخدمات (بانر متحرك أعلى صفحة الخدمة)', true);
    }
  }
  for (const tile of TILE_SLOTS) add(tile.key, tile.label, TILE_GROUP, false);
  for (const slot of TOUR_SLOTS) add(slot.key, slot.label, TOUR_GROUP, true);
  for (const door of DOOR_SLOTS) {
    add(door.key, door.label, DOOR_GROUP, true);
    if (!DOOR_ROTATING.includes(door.key)) continue;
    doorRotationKeys(door.key).slice(1).forEach((key, index) => add(key, `${door.label} — صورة ${index + 2} (تتبدّل كل مرة)`, DOOR_GROUP, true));
  }
  for (const banner of BANNER_SLOTS) add(banner.key, banner.label, 'بانرات الشاشات (تظهر فقط عند رفع صورة)', true);
  add(OPPORTUNITY_SLOT.key, OPPORTUNITY_SLOT.label, OPPORTUNITY_SLOT.group, false);
  return slots;
}

/** M121: the premium opportunity card's photo, or null while the owner has not filled the slot. */
export async function opportunityImage(kv: KV, lang: AppLang = 'ar'): Promise<string | null> {
  // M351: every slot has an English picture — this one is read in the asking app's language too.
  const saved = seenIn(await stored(kv), lang);
  return saved[OPPORTUNITY_SLOT.key] ?? null;
}

/** The filled screen banners, key → url, in the asking app's language. */
export async function bannerImages(kv: KV, lang: AppLang = 'ar'): Promise<Record<string, string>> {
  return (await appImages(kv, lang)).images;
}

/**
 * Everything `GET /api/images` serves, from one read: the screen banners, the home's moving banners with the
 * screen each opens, and the photo sets — filled slots only, in the asking app's language.
 */
export async function appImages(kv: KV, lang: AppLang = 'ar', viewer?: string): Promise<AppImages> {
  const saved = await stored(kv);
  const seen = seenIn(saved, lang);
  const images: Record<string, string> = {};
  for (const banner of BANNER_SLOTS) {
    const url = seen[banner.key];
    if (url) images[banner.key] = url;
  }
  for (const tile of TILE_SLOTS) {
    const url = seen[tile.key];
    if (url) images[tile.key] = url;
  }
  for (const slot of TOUR_SLOTS) {
    const url = seen[slot.key];
    if (url) images[slot.key] = url;
  }
  // M365-20: the pictures under the persona film, filled slots only.
  // 2026-12-18: the two upright tiles answer the next of their pictures on every call.
  const turn = nextDoorTurn(viewer);
  const doors: Record<string, string[]> = {};
  for (const door of DOOR_SLOTS) {
    const rotating = DOOR_ROTATING.includes(door.key);
    const choices = rotating ? doorChoices(saved, door.key, lang) : [seen[door.key]].filter((url): url is string => Boolean(url));
    const pick = choices[turn % Math.max(choices.length, 1)];
    if (pick) images[door.key] = pick;
    if (rotating && choices.length) doors[door.key] = choices;
  }
  const slides: HomeSlide[] = [];
  const rounds = Math.max(...SLIDE_DOORS.map((door) => door.slots));
  for (let index = 1; index <= rounds; index += 1) {
    for (const door of SLIDE_DOORS) {
      const key = `home.slide.${door.key}.${index}`;
      const url = index <= door.slots ? seen[key] : undefined;
      if (url) slides.push({ url, route: door.route, id: slideId(saved, key) ?? key });
    }
  }
  const sets: Record<string, string[]> = {};
  for (const set of PHOTO_SETS) {
    const urls: string[] = [];
    for (let index = 1; index <= set.slots; index += 1) {
      const url = seen[`${set.key}.${index}`];
      if (url) urls.push(url);
    }
    if (urls.length) sets[set.key] = urls;
  }
  return { images, slides, sets, doors };
}

/** Saves one slot (`url: null` clears it) — its own picture, or with `lang: 'en'` its English one. Refuses a key outside the catalog. */
export async function saveImage(kv: KV, key: string, url: string | null, lang: AppLang = 'ar'): Promise<ImageSlot | null> {
  const slots = await imageSlots(kv);
  const slot = slots.find((entry) => entry.key === key);
  if (!slot) return null;
  const saved = await stored(kv);
  const field = lang === 'en' ? EN + key : key;
  if (url) saved[field] = url;
  else delete saved[field];
  await kv.set(IMAGES_KEY, saved);
  return lang === 'en' ? { ...slot, urlEn: url } : { ...slot, url };
}

/** The HQ gallery in slot order — only the filled slots. */
export async function hqPhotos(kv: KV, lang: AppLang = 'ar'): Promise<string[]> {
  // M351: a gallery slot's English picture (where the owner gave one) stands in its place for the English app.
  const saved = seenIn(await stored(kv), lang);
  return hqKeys()
    .map((key) => saved[key])
    .filter((url): url is string => Boolean(url));
}

/** service key → uploaded image url (the banner's FIRST photo), for overlaying onto the public services. */
export async function serviceImages(kv: KV, lang: AppLang = 'ar'): Promise<Record<string, string>> {
  const galleries = await serviceGalleries(kv, lang);
  const byService: Record<string, string> = {};
  for (const [key, urls] of Object.entries(galleries)) {
    const first = urls[0];
    if (first) byService[key] = first;
  }
  return byService;
}

/** M105: service key → every uploaded banner photo in slot order (filled slots only), in the asking app's language. */
export async function serviceGalleries(kv: KV, lang: AppLang = 'ar'): Promise<Record<string, string[]>> {
  const seen = seenIn(await stored(kv), lang);
  const byService: Record<string, string[]> = {};
  for (const [key, url] of Object.entries(seen)) {
    if (!key.startsWith('service.')) continue;
    const rest = key.slice('service.'.length);
    const match = /^(.+?)\.(\d+)$/.exec(rest);
    const service = match ? (match[1] as string) : rest;
    const order = match ? Number(match[2]) : 1;
    (byService[service] ??= []).push(`${String(order).padStart(2, '0')}:${url}`);
  }
  const out: Record<string, string[]> = {};
  for (const [service, tagged] of Object.entries(byService)) {
    out[service] = tagged.sort().map((entry) => entry.slice(entry.indexOf(':') + 1));
  }
  return out;
}
