// M315: the round flag pins of the members directory. Each country's flag (the square drawing of the MIT-licensed
// `country-flag-icons` package, a dev dependency used here only) is rendered once into a small round WebP under
// server/assets/flags — the app draws that picture inside its gold rim, so the flag looks the same on every phone
// (an emoji flag is drawn differently, and off-centre, by each system).
// Run: node scripts/flags-cut.mjs
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const OUT = path.resolve('assets/flags');
const SIZE = 96;
const codes = [...readFileSync(path.resolve('src/hub/countries.ts'), 'utf8').matchAll(/code: '([a-z]{2})'/g)].map((match) => match[1]);
const circle = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}"><circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${SIZE / 2}" fill="#fff"/></svg>`);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const missing = [];
let bytes = 0;
for (const code of new Set(codes)) {
  let svg;
  try {
    svg = readFileSync(path.resolve(`node_modules/country-flag-icons/1x1/${code.toUpperCase()}.svg`));
  } catch {
    missing.push(code);
    continue;
  }
  const body = await sharp(svg, { density: 300 }).resize(SIZE, SIZE, { fit: 'cover' }).composite([{ input: circle, blend: 'dest-in' }]).webp({ quality: 90 }).toBuffer();
  writeFileSync(path.join(OUT, `${code}.webp`), body);
  bytes += body.length;
}
console.log(`${new Set(codes).size - missing.length} flags, ${Math.round(bytes / 1024)} KB${missing.length ? `, no drawing for: ${missing.join(' ')}` : ''}`);
