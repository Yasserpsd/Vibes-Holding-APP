// M315: cuts the owner's avatar sheets (Desktop\صور الشخصيات, square grids; the women's in its sub-folder «سيدات») into single 384×384 WebP faces under
// server/assets/avatars, tagged by region, the repeated faces (marked '-' below, judged by eye) left out. Run: node scripts/avatars-cut.mjs
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const SRC = process.env.AVATAR_SHEETS ?? 'C:/Users/LENOVO/OneDrive/Desktop/صور الشخصيات';
const OUT = path.resolve('assets/avatars');
const SIZE = 384;
// The picker shows the whole library at once: a small copy of each face under t/.
const THUMB = 128;
// One row of tags per row of a sheet, in the files' name order; '-' = left out: a repeat of another face, a face
// drawn as a cartoon, or an outfit that reads oddly (the owner's review of 2026-12-01).
const G = 'gulf', A = 'arab', M = 'maghreb', S = 'sudan', Y = 'yemen', O = 'oman', I = 'southasia', E = 'eastasia', P = 'seasia', C = 'central', W = 'western', L = 'latin', F = 'africa', X = '-';
const SHEETS = [
  [[G, G, G, G, G], [G, G, G, G, G], [G, G, G, G, G]],
  // Sheet 2 is drawn in a cartoon style (owner: «عايز الصور كلها واقعية جدا»): none of it is used.
  [[X, X, X, X, X], [X, X, X, X, X], [X, X, X, X, X], [X, X, X, X, X]],
  // Sheet 3: its first row is the same cartoon style; the cream head-cloth of 2:2 reads oddly.
  [[X, X, X, X, X], [G, X, G, G, G], [G, G, G, G, G]],
  [[I, I, I, I, I], [E, E, E, E, C], [P, P, P, P, C]],
  // 3:2 wears a ceremony stole.
  [[W, W, W, W, W], [X, W, L, L, L], [F, X, F, F, W], [X, X, X, X, X]],
  // Sheet 6: the doll-like face of 1:2, a shemagh over a suit (2:3), and the fez and the two turbans of row 3 are out.
  [[G, X, G, G, G], [A, A, X, A, A], [X, A, X, X, A], [X, X, X, X, X]],
  [[A, E, I, W, F], [W, A, W, F, L], [E, I, W, F, W]],
  // Sheet 8: a head-cloth over a suit jacket (3:1, 3:2) is out.
  [[L, W, F, W, F], [F, W, W, W, F], [X, X, A, G, W], [W, X, X, X, X]],
];
// M315, the same evening (owner: «اختار للستات صور ستات اتفضل دي صور ستات اهو», then «ضيف كمان صور بنات منتقبة تقدر الست
// تختار بينهم»): the women's sheets, kept in the sub-folder «سيدات» of the same folder. Their faces are
// `w-<group>-NN`; `gulf` = hijab or abaya, `arab` = a suit, `niqab` = the third sheet (offered in the picker, never
// given by default).
const N = 'niqab';
const WOMEN = [
  [[G, G, A, G, A], [X, X, G, G, G], [A, G, A, G, A], [X, X, X, G, X]],
  [[I, I, I, I, I], [E, E, E, E, E], [P, P, P, P, C]],
  [[N, N, N, N, N], [N, N, N, N, N], [X, N, X, X, N]],
];

/** Runs of true in a profile, as [start, end) pairs at least `min` long. */
function bands(flags, min) {
  const out = [];
  let start = -1;
  flags.forEach((on, i) => {
    if (on && start < 0) start = i;
    if ((!on || i === flags.length - 1) && start >= 0) {
      const end = on ? i + 1 : i;
      if (end - start >= min) out.push([start, end]);
      start = -1;
    }
  });
  return out;
}

async function cells(file) {
  const { data, info } = await sharp(file).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const dark = (x, y) => data[y * width + x] < 246;
  const rowOn = Array.from({ length: height }, (_, y) => { let n = 0; for (let x = 0; x < width; x += 2) if (dark(x, y)) n += 1; return n > width * 0.2; });
  const found = [];
  for (const [top, bottom] of bands(rowOn, 200)) {
    const colOn = Array.from({ length: width }, (_, x) => { let n = 0; for (let y = top; y < bottom; y += 2) if (dark(x, y)) n += 1; return n > (bottom - top) * 0.3; });
    found.push(bands(colOn, 200).map(([left, right]) => ({ left, top, width: right - left, height: bottom - top })));
  }
  return found;
}

const sheetsIn = (dir) => readdirSync(dir).filter((name) => /\.(png|webp|jpe?g)$/i.test(name)).sort().map((name) => path.join(dir, name));
const SETS = [
  { files: sheetsIn(SRC), plans: SHEETS, prefix: '' },
  { files: sheetsIn(path.join(SRC, 'سيدات')), plans: WOMEN, prefix: 'w-' },
];
for (const set of SETS) if (set.files.length !== set.plans.length) throw new Error(`expected ${set.plans.length} sheets, found ${set.files.length}`);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(path.join(OUT, 't'), { recursive: true });
const counters = {};
const made = [];
for (const set of SETS) for (const [s, file] of set.files.entries()) {
  const grid = await cells(file);
  const plan = set.plans[s];
  if (grid.length !== plan.length || grid.some((row, r) => row.length !== plan[r].length)) throw new Error(`sheet ${s + 1}: found ${grid.map((row) => row.length).join('/')} cells, planned ${plan.map((row) => row.length).join('/')}`);
  for (const [r, row] of grid.entries()) {
    for (const [c, box] of row.entries()) {
      const group = plan[r][c];
      if (group === X) continue;
      // The face square: the card's top, a little inside its rounded corners.
      const inset = Math.round(box.width * 0.05);
      const side = Math.min(box.width - inset * 2, box.height - inset);
      const body = await sharp(file).extract({ left: box.left + inset, top: box.top + inset, width: side, height: side }).resize(SIZE, SIZE).webp({ quality: 82 }).toBuffer();
      const counter = `${set.prefix}${group}`;
      counters[counter] = (counters[counter] ?? 0) + 1;
      const id = `${counter}-${String(counters[counter]).padStart(2, '0')}`;
      made.push({ id, group, body, ...(set.prefix ? { woman: true } : {}) });
    }
  }
}
const kept = made;
for (const item of kept) {
  writeFileSync(path.join(OUT, `${item.id}.webp`), item.body);
  writeFileSync(path.join(OUT, 't', `${item.id}.webp`), await sharp(item.body).resize(THUMB, THUMB).webp({ quality: 78 }).toBuffer());
}
writeFileSync(path.join(OUT, 'manifest.json'), `${JSON.stringify(kept.map(({ id, group, woman }) => ({ id, group, ...(woman ? { woman } : {}) })), null, 0)}\n`);
const bytes = kept.reduce((sum, item) => sum + item.body.length, 0);
console.log(`${kept.length} avatars, ${Math.round(bytes / 1024)} KB`, Object.fromEntries(Object.entries(counters)));
