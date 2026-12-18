// Owner, 2026-12-18 (sent seven Success Partners pictures: «كل دي صور تنفع لشركاء النجاح ضيفها وخليها تتقلب لوحدها»
// … «ارفع علي كده توكل علي الله»). The tile is upright 4:5 with resizeMode cover, so every picture is first fitted
// to 1080×1350 here: a 4:5 picture as is, a tall one cropped from the top (keeps the headline), a square one cropped
// to its centre, a wide one fitted whole on a blurred copy of itself (cover would cut its headline).
// The main slot `home.door.partners` (approved logo + handshake) stays; the seven go into `.2`…`.8`.
//
//   node scripts/door-pictures-partners-2026-12-18.mjs <folder-with-3..9.webp>              → makes the files, dry run
//   node scripts/door-pictures-partners-2026-12-18.mjs <folder> prod --apply                  → uploads them
// `en` (owner, same day: «غير كل الكلام علي الصور و ارفعه»): the folder holds the same pictures with the wording in
// English; they go to the English twin of each slot. An English app turns through its English pictures ONLY, so the
// main picture (no Arabic on it) is written to the main slot's English twin too.
//   node scripts/door-pictures-partners-2026-12-18.mjs <folder-with-english-3..9.webp> prod en --apply
// `--only=<photo>` sends one picture again (photo 3, both languages: the «4.5» store rating was taken off it).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

import { adminCall, API, API_PROD } from './admin-session.mjs';

const [source, ...args] = process.argv.slice(2);
if (!source) throw new Error('usage: <folder> [prod] [--apply]');
const api = args.includes('prod') ? API_PROD : API;
const apply = args.includes('--apply');
const only = Number(args.find((one) => one.startsWith('--only='))?.slice(7)) || null;
const lang = args.includes('en') ? 'en' : 'ar';
const call = (pathname, options) => adminCall(pathname, options, api);
const out = new URL('./door-pictures/', import.meta.url);
const W = 1080;
const H = 1350;

// slot ← owner's picture number (order = the turn the tile shows)
const PLAN = [
  { key: 'home.door.partners.2', photo: 5, fit: 'center', what: 'handshake under the logo «من الفكرة إلى الشراكة»' },
  { key: 'home.door.partners.3', photo: 6, fit: 'asis', what: 'logo block + phone «مشروعك يستحق فرصة»' },
  { key: 'home.door.partners.4', photo: 4, fit: 'asis', what: 'glowing gate «افتح لمشروعك أبواب الفرص»' },
  { key: 'home.door.partners.5', photo: 7, fit: 'wide', what: 'member at the laptop «مشروعك يبدأ من هنا»' },
  { key: 'home.door.partners.6', photo: 3, fit: 'top', what: 'phone + site + stores «مشروعك أصبح رقمياً»' },
  { key: 'home.door.partners.7', photo: 8, fit: 'wide', what: 'handshake in the Venue «لقاء واحد قد يغيّر المسار»' },
  { key: 'home.door.partners.8', photo: 9, fit: 'wide', what: 'Riyadh view «بوابتك إلى السوق السعودي»' },
];

async function fitted(step) {
  const input = await readFile(join(source, `${step.photo}.webp`));
  if (step.fit === 'wide') {
    const backdrop = await sharp(input).resize(W, H, { fit: 'cover' }).blur(28).modulate({ brightness: 0.55 }).toBuffer();
    const front = await sharp(input).resize({ width: W }).toBuffer();
    const { height } = await sharp(front).metadata();
    return sharp(backdrop).composite([{ input: front, top: Math.round((H - height) / 2), left: 0 }]).webp({ quality: 86 }).toBuffer();
  }
  const position = step.fit === 'top' ? 'north' : 'centre';
  return sharp(input).resize(W, H, { fit: 'cover', position }).webp({ quality: 86 }).toBuffer();
}

async function upload(name, bytes) {
  const ticket = await call('/api/admin/uploads', { method: 'POST', body: JSON.stringify({ filename: name, contentType: 'image/webp', size: bytes.length }) });
  let request;
  if (ticket.upload.method === 'POST') {
    const form = new FormData();
    for (const [field, value] of Object.entries(ticket.upload.fields)) form.append(field, value);
    form.append('file', new Blob([bytes], { type: 'image/webp' }), name);
    request = { method: 'POST', body: form };
  } else {
    request = { method: 'PUT', headers: ticket.upload.headers, body: bytes };
  }
  const put = await fetch(ticket.upload.url, { ...request, signal: AbortSignal.timeout(60000) });
  if (!put.ok) throw new Error(`upload of ${name}: ${put.status}`);
  return ticket.url;
}

const { slots } = await call('/api/admin/content/images');
const byKey = new Map(slots.map((slot) => [slot.key, slot]));
for (const step of PLAN.filter((one) => !only || one.photo === only)) {
  const slot = byKey.get(step.key);
  if (!slot) throw new Error(`${step.key}: no such slot on this server`);
  const name = `partners-${step.photo}${lang === 'en' ? '-en' : ''}.webp`;
  const bytes = await fitted(step);
  await sharp(bytes).toFile(new URL(name, out).pathname.replace(/^\/([A-Z]:)/, '$1'));
  console.log(`${apply ? '' : '[dry run] '}${step.key} ← ${name} (${step.fit}) — ${step.what}; was ${(lang === 'en' ? slot.urlEn : slot.url) ?? 'empty'}`);
  if (!apply) continue;
  const url = await upload(name, bytes);
  await call('/api/admin/content/image', { method: 'PUT', body: JSON.stringify({ key: step.key, url, lang }) });
}
const main = byKey.get('home.door.partners');
if (lang === 'en' && main?.url && !main.urlEn) {
  console.log(`${apply ? '' : '[dry run] '}home.door.partners (en) ← its own picture`);
  if (apply) await call('/api/admin/content/image', { method: 'PUT', body: JSON.stringify({ key: main.key, url: main.url, lang: 'en' }) });
}
if (apply) console.log('done');
