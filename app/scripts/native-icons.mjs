// M365-15 + M365-5: the native-shell pictures of the 2.0.0 binary, built from the official emblem and the V2 gold tokens.
//
//   node scripts/native-icons.mjs     (inside app/)
//
// Writes:
//   assets/images/icon-gold.png                1024×1024, opaque — iOS alternate icon + Android legacy square
//   assets/images/adaptive-icon-gold.png       1024×1024, full-bleed Android adaptive foreground (the gold field is
//                                              part of the foreground, so the launcher mask crops a gold shape; the
//                                              emblem sits inside the 66 % safe zone like adaptive-icon.png)
//   assets/images/quick-actions/qa_*.png       M365-5: Android quick-action glyphs (gold on the brand black, adaptive
//                                              foreground; iOS uses SF Symbols instead)
//
// The default icon is a gold emblem on black; the gold one turns it over: a champagne-gold field (goldLight → gold →
// goldDark, the tokens of src/theme/tokens.ts) with the emblem pressed into it in ink, lit on its lower edge like
// engraved metal. sharp is borrowed from server/node_modules (the app does not ship it).
import { Buffer } from 'node:buffer';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(appDir, '..', 'server', 'package.json'));
const sharp = require('sharp');

const SIZE = 1024;
const GOLD_LIGHT = '#F2CE74';
const GOLD = '#D9A83C';
const GOLD_DARK = '#A67C22';
const GOLD_NEON = '#FFD865';
const INK = '#141005';
const EMBLEM = path.join(appDir, 'assets', 'images', 'club-emblem.png');

/** The gold field: a lit corner, the body gold, a deeper rim, and a soft sheen across the top. */
function fieldSvg() {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">
  <defs>
    <linearGradient id="body" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${GOLD_LIGHT}"/>
      <stop offset="0.48" stop-color="${GOLD}"/>
      <stop offset="1" stop-color="${GOLD_DARK}"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.32" cy="0.22" r="0.75">
      <stop offset="0" stop-color="${GOLD_NEON}" stop-opacity="0.55"/>
      <stop offset="0.55" stop-color="${GOLD_NEON}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="rim" cx="0.5" cy="0.5" r="0.72">
      <stop offset="0.62" stop-color="#000" stop-opacity="0"/>
      <stop offset="1" stop-color="#3A2A08" stop-opacity="0.38"/>
    </radialGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFF6D8" stop-opacity="0.28"/>
      <stop offset="0.45" stop-color="#FFF6D8" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#body)"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#glow)"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#sheen)"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#rim)"/>
</svg>`);
}

/** The emblem's shape at `size` px, filled with one colour (its own alpha kept). */
async function silhouette(size, color, opacity = 1) {
  const alpha = await sharp(EMBLEM).resize(size, size, { fit: 'contain', background: '#0000' }).ensureAlpha().extractChannel('alpha').toBuffer();
  const { r, g, b } = hex(color);
  const scaled = opacity === 1 ? alpha : await sharp(alpha).linear(opacity, 0).toBuffer();
  return sharp({ create: { width: size, height: size, channels: 3, background: { r, g, b } } })
    .joinChannel(scaled)
    .png()
    .toBuffer();
}

function hex(value) {
  const n = Number.parseInt(value.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** Field + engraved emblem: a light lip below (the cut catches light), a dark shadow above, the ink on top. */
async function build(emblemSize, file) {
  const at = Math.round((SIZE - emblemSize) / 2);
  const lip = await silhouette(emblemSize, '#FFF1C2', 0.55);
  const shade = await sharp(await silhouette(emblemSize, '#2A1E05', 0.45)).blur(3).toBuffer();
  const ink = await silhouette(emblemSize, INK);
  const out = path.join(appDir, 'assets', 'images', file);
  await sharp(fieldSvg())
    .composite([
      { input: shade, left: at, top: at - 4 },
      { input: lip, left: at, top: at + 3 },
      { input: ink, left: at, top: at },
    ])
    .flatten({ background: GOLD })
    .png({ compressionLevel: 9 })
    .toFile(out);
  console.log(`wrote ${path.relative(appDir, out)}`);
}

// Same emblem sizes as the default icons (icon.png: 700 px; adaptive-icon.png: 532 px inside the safe zone).
await build(700, 'icon-gold.png');
await build(532, 'adaptive-icon-gold.png');

// ---- M365-5: Android quick-action glyphs (1024 canvas, glyph inside the central ~40 % like Material shortcut icons) ----
const GLYPHS = {
  // «بنك المشاريع»: a briefcase.
  qa_projects: `<rect x="332" y="420" width="360" height="260" rx="36" fill="none" stroke="url(#g)" stroke-width="36"/>
    <path d="M440 420 V378 a30 30 0 0 1 30 -30 h84 a30 30 0 0 1 30 30 V420" fill="none" stroke="url(#g)" stroke-width="36" stroke-linejoin="round"/>
    <path d="M332 536 H692" stroke="url(#g)" stroke-width="30"/>
    <rect x="482" y="508" width="60" height="56" rx="12" fill="url(#g)"/>`,
  // «المستشار»: the advisor tab's sparkles.
  qa_advisor: `<path d="M480 360 Q500 520 660 540 Q500 560 480 720 Q460 560 300 540 Q460 520 480 360 Z" fill="url(#g)"/>
    <path d="M662 300 Q670 366 736 374 Q670 382 662 448 Q654 382 588 374 Q654 366 662 300 Z" fill="url(#g)"/>`,
  // «بطاقة العضوية»: a member card with a portrait and two lines.
  qa_card: `<rect x="312" y="372" width="400" height="280" rx="40" fill="none" stroke="url(#g)" stroke-width="32"/>
    <circle cx="414" cy="476" r="42" fill="url(#g)"/>
    <path d="M350 600 a64 58 0 0 1 128 0 Z" fill="url(#g)"/>
    <path d="M520 474 H648 M520 540 H616" stroke="url(#g)" stroke-width="28" stroke-linecap="round"/>`,
};
const qaDir = path.join(appDir, 'assets', 'images', 'quick-actions');
mkdirSync(qaDir, { recursive: true });
for (const [name, body] of Object.entries(GLYPHS)) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}"><defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="300" y1="300" x2="724" y2="724"><stop offset="0" stop-color="${GOLD_LIGHT}"/><stop offset="1" stop-color="${GOLD}"/></linearGradient></defs>${body}</svg>`;
  const out = path.join(qaDir, `${name}.png`);
  await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(out);
  console.log(`wrote ${path.relative(appDir, out)}`);
}
