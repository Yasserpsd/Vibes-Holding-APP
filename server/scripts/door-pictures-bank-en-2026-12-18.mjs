// Owner, 2026-12-18 («اعملها»): the four Projects Bank tile pictures with the phone's wording in English, uploaded to
// the English twin of the slot that holds the Arabic one. `home.door.bank` already had its English picture.
//   node --use-system-ca scripts/door-pictures-bank-en-2026-12-18.mjs            → dry run on production
//   node --use-system-ca scripts/door-pictures-bank-en-2026-12-18.mjs --apply    → uploads
import { readFile } from 'node:fs/promises';

import { adminCall, API_PROD } from './admin-session.mjs';

const apply = process.argv.includes('--apply');
const call = (pathname, options) => adminCall(pathname, options, API_PROD);
const { slots } = await call('/api/admin/content/images');
for (const number of [2, 5, 6, 7]) {
  const key = `home.door.bank.${number}`;
  const slot = slots.find((one) => one.key === key);
  if (!slot?.url) throw new Error(`${key}: no Arabic picture there, its English twin would stand alone`);
  const name = `bank-${number}-en.webp`;
  const bytes = await readFile(new URL(`./door-pictures/${name}`, import.meta.url));
  console.log(`${apply ? '' : '[dry run] '}${key} (en) ← ${name}; was ${slot.urlEn ?? 'empty'}`);
  if (!apply) continue;
  const ticket = await call('/api/admin/uploads', { method: 'POST', body: JSON.stringify({ filename: name, contentType: 'image/webp', size: bytes.length }) });
  let request = { method: 'PUT', headers: ticket.upload.headers, body: bytes };
  if (ticket.upload.method === 'POST') {
    const form = new FormData();
    for (const [field, value] of Object.entries(ticket.upload.fields)) form.append(field, value);
    form.append('file', new Blob([bytes], { type: 'image/webp' }), name);
    request = { method: 'POST', body: form };
  }
  const put = await fetch(ticket.upload.url, { ...request, signal: AbortSignal.timeout(60000) });
  if (!put.ok) throw new Error(`upload of ${name}: ${put.status}`);
  await call('/api/admin/content/image', { method: 'PUT', body: JSON.stringify({ key, url: ticket.url, lang: 'en' }) });
}
if (apply) console.log('done');
