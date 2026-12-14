// The legacy entry gates its own native module (M92 pattern): safe on every binary.
import * as FileSystem from 'expo-file-system/legacy';
import { PixelRatio } from 'react-native';

/** The widths the server encodes (server/src/media/images.ts); anything else is rounded up to one of them. */
const WIDTHS = [160, 320, 480, 640, 960] as const;

/** A project cover in a list or a carousel: 640 px on the densest phones, 480 px on the others (owner: tiny over pristine). */
export const PROJECT_COVER_POINTS = 213;

/**
 * M169: a picture of ours (`/media/posts/…`) is asked for at the width it is drawn — the server answers a
 * small WebP cached for a year instead of the uploaded original. `points` is the drawn width in layout points;
 * the device's pixel density is applied here and capped at 960 px (the owner prefers tiny over pristine).
 * Since 2026-12-10 the Projects Bank pictures (`/img/pb/…`) are resized by the server the same way.
 * Any other URL (YouTube thumbnails, partner logos) passes through untouched.
 */
export function sized(uri: string, points: number): string;
export function sized(uri: string | null | undefined, points: number): string | undefined;
export function sized(uri: string | null | undefined, points: number): string | undefined {
  if (!uri) return undefined;
  if ((!uri.includes('/media/posts/') && !uri.includes('/img/pb/')) || uri.includes('?')) return uri;
  const pixels = Math.max(1, points) * PixelRatio.get();
  const width = WIDTHS.find((candidate) => candidate >= pixels) ?? 960;
  return `${uri}?w=${width}`;
}

/**
 * M363: the shape (width / height) of the pictures a banner has already measured, remembered across launches.
 * A moving banner sizes its box from its pictures' shapes; until they were measured the box stood at a default
 * height and then jumped, on every open. The shapes are kept in memory and in one small file, read back behind the
 * splash (app/_layout.tsx), so from the second open on the box has its final height in the first frame.
 * Keyed by the picture's own address (no `?w=`): every width of it has the same shape. Public pictures only.
 */
const RATIO_FILE = 'banner-ratios.v1.json';
const RATIO_LIMIT = 300;
const ratios = new Map<string, number>();
let ratioTimer: ReturnType<typeof setTimeout> | null = null;

const ratioFileUri = (): string | null => (FileSystem.documentDirectory ? `${FileSystem.documentDirectory}${RATIO_FILE}` : null);
const bare = (uri: string): string => uri.split('?')[0] ?? uri;

/** The remembered shape of a picture, or undefined when it was never measured. */
export function ratioOf(uri: string | null | undefined): number | undefined {
  return uri ? ratios.get(bare(uri)) : undefined;
}

/** Remembers a picture's shape; returns true when it is new (the caller draws again). Never throws. */
export function rememberRatio(uri: string | null | undefined, width: number, height: number): boolean {
  if (!uri || !(width > 0) || !(height > 0)) return false;
  const key = bare(uri);
  const ratio = Math.round((width / height) * 1000) / 1000;
  // Two measurements of one picture (a small copy, the drawn variant) may differ in the third decimal: not a new shape.
  const known = ratios.get(key);
  if (known !== undefined && Math.abs(known / ratio - 1) < 0.01) return false;
  // The oldest entries leave first (a Map keeps insertion order): banners that were replaced long ago.
  ratios.delete(key);
  ratios.set(key, ratio);
  while (ratios.size > RATIO_LIMIT) {
    const oldest = ratios.keys().next().value;
    if (oldest === undefined) break;
    ratios.delete(oldest);
  }
  ratioTimer ??= setTimeout(() => {
    ratioTimer = null;
    const file = ratioFileUri();
    if (!file) return;
    try {
      void FileSystem.writeAsStringAsync(file, JSON.stringify([...ratios])).catch(() => undefined);
    } catch {
      // Skipped: the shapes are measured again on the next open.
    }
  }, 1500);
  return true;
}

/** Reads the remembered shapes back (behind the splash). Never throws: a missing or bad file is an empty memory. */
export async function restoreRatios(): Promise<void> {
  const file = ratioFileUri();
  if (!file) return;
  try {
    const saved = JSON.parse(await FileSystem.readAsStringAsync(file)) as unknown;
    if (!Array.isArray(saved)) return;
    for (const entry of saved) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number' && entry[1] > 0 && !ratios.has(entry[0])) ratios.set(entry[0], entry[1]);
    }
  } catch {
    // No file yet.
  }
}
