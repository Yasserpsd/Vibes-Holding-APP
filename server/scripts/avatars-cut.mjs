// M315: cuts the owner's avatar sheets (Desktop\صور الشخصيات, 2048×2048 grids) into single 384×384 WebP faces under
// server/assets/avatars, tagged by region, the repeated faces (marked '-' below, judged by eye) left out. Run: node scripts/avatars-cut.mjs
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const SRC = process.env.AVATAR_SHEETS ?? 'C:/Users/LENOVO/OneDrive/Desktop/صور الشخصيات';
const OUT = path.resolve('assets/avatars');
const SIZE = 384;
// The picker shows the whole library at once: a small copy of each face under t/.
const THUMB = 128;
// One row of tags per row of a sheet, in the files' name order; '-' = left out (a repeat of another face).
const G = 'gulf', A = 'arab', M = 'maghreb', S = 'sudan', Y = 'yemen', O = 'oman', I = 'southasia', E = 'eastasia', P = 'seasia', C = 'central', W = 'western', L = 'latin', F = 'africa', X = '-';
const SHEETS = [
  [[G, G, G, G, G], [G, G, G, G, G], [G, G, G, G, G]],
  [[G, G, G, G, G], [G, G, G, G, G], [G, G, G, G, G], [X, X, X, X, X]],
  [[G, G, G, G, G], [G, G, G, G, G], [G, G, G, G, G]],
  [[I, I, I, I, I], [E, E, E, E, C], [P, P, P, P, C]],
  [[W, W, W, W, W], [X, W, L, L, L], [F, F, F, F, W], [X, X, X, X, X]],
  [[G, O, G, G, G], [A, A, A, A, A], [M, A, Y, S, A], [X, X, X, X, X]],
  [[A, E, I, W, F], [W, A, W, F, L], [E, I, W, F, W]],
  [[L, W, F, W, F], [F, W, W, W, F], [G, G, A, G, W], [W, X, X, X, X]],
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

const files = readdirSync(SRC).filter((name) => name.toLowerCase().endsWith('.png')).sort();
if (files.length !== SHEETS.length) throw new Error(`expected ${SHEETS.length} sheets, found ${files.length}`);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(path.join(OUT, 't'), { recursive: true });
const counters = {};
const made = [];
for (const [s, name] of files.entries()) {
  const file = path.join(SRC, name);
  const grid = await cells(file);
  const plan = SHEETS[s];
  if (grid.length !== plan.length || grid.some((row, r) => row.length !== plan[r].length)) throw new Error(`sheet ${s + 1}: found ${grid.map((row) => row.length).join('/')} cells, planned ${plan.map((row) => row.length).join('/')}`);
  for (const [r, row] of grid.entries()) {
    for (const [c, box] of row.entries()) {
      const group = plan[r][c];
      if (group === X) continue;
      // The face square: the card's top, a little inside its rounded corners.
      const inset = Math.round(box.width * 0.05);
      const side = Math.min(box.width - inset * 2, box.height - inset);
      const body = await sharp(file).extract({ left: box.left + inset, top: box.top + inset, width: side, height: side }).resize(SIZE, SIZE).webp({ quality: 82 }).toBuffer();
      counters[group] = (counters[group] ?? 0) + 1;
      const id = `${group}-${String(counters[group]).padStart(2, '0')}`;
      made.push({ id, group, body });
    }
  }
}
const kept = made;
for (const item of kept) {
  writeFileSync(path.join(OUT, `${item.id}.webp`), item.body);
  writeFileSync(path.join(OUT, 't', `${item.id}.webp`), await sharp(item.body).resize(THUMB, THUMB).webp({ quality: 78 }).toBuffer());
}
writeFileSync(path.join(OUT, 'manifest.json'), `${JSON.stringify(kept.map(({ id, group }) => ({ id, group })), null, 0)}\n`);
const bytes = kept.reduce((sum, item) => sum + item.body.length, 0);
console.log(`${kept.length} avatars, ${Math.round(bytes / 1024)} KB`, Object.fromEntries(Object.entries(counters)));
