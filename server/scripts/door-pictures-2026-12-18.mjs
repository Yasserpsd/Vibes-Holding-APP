// Owner, 2026-12-18 («في صور كتير مش حلوة خالص ضايفها لبنك المشاريع و لشركاء النجاح شوف بنفسك وظبط واختار الأنسب»):
// Claude looked at every home-tile picture and this script applies the verdict on one server.
//
//   node scripts/door-pictures-2026-12-18.mjs [prod]            → dry run: prints what it would do
//   node scripts/door-pictures-2026-12-18.mjs [prod] --apply    → does it
//
// Set aside (slot emptied; the file itself stays on the server, its address is kept in door-pictures/set-aside.json
// so it can be put back from the dashboard): garbled Arabic on the phone screen, an English placeholder, a phone cut
// off by the frame, a hazy picture. Two bank pictures whose only fault was garbled filter-chip words come back with
// those words removed (door-pictures/*-clean.webp, made locally with sharp). A slot is touched only if it still
// holds the exact picture judged here, so anything the owner changed since is left alone.
import { readFile, writeFile } from 'node:fs/promises';

import { adminCall, API, API_PROD } from './admin-session.mjs';

const args = process.argv.slice(2);
const api = args.includes('prod') ? API_PROD : API;
const apply = args.includes('--apply');
const call = (pathname, options) => adminCall(pathname, options, api);
const here = new URL('./door-pictures/', import.meta.url);
const media = (name) => `https://api.vibesholdingsa.com/media/posts/2026/12/${name}.webp`;

const PLAN = [
  { key: 'home.door.bank.3', was: media('ead20149-266c-40b5-b1ae-28b18fbb7d7f'), reason: 'coffee roaster: garbled Arabic filter chips and description, English «Sector chip» placeholder' },
  { key: 'home.door.bank.4', was: media('8b56ce75-d6fb-47f5-ad08-ca89bed9d3c3'), reason: 'charging station: the phone is cut off by the frame, garbled filter chip' },
  { key: 'home.door.bank.5', was: media('074342d7-11ab-4f10-8e47-56de4e220e59'), reason: 'factory: garbled filter-chip words (replaced by the clean copy)', now: 'bank-factory-clean.webp' },
  { key: 'home.door.bank.7', was: media('60d6ee38-c05d-493f-af4c-710190bbadcf'), reason: 'AI centre: garbled filter-chip words, «Sector مشروع» tag (replaced by the clean copy)', now: 'bank-ai-clean.webp' },
  { key: 'home.door.partners.2', was: media('d1a96774-d7c5-4e25-b121-0d0e6d8bcd9c'), reason: 'hazy neon frame, unreadable garbled phone screen, orange instead of the club gold' },
];

async function upload(file) {
  const bytes = await readFile(new URL(file, here));
  const ticket = await call('/api/admin/uploads', { method: 'POST', body: JSON.stringify({ filename: file, contentType: 'image/webp', size: bytes.length }) });
  let request;
  if (ticket.upload.method === 'POST') {
    const form = new FormData();
    for (const [name, value] of Object.entries(ticket.upload.fields)) form.append(name, value);
    form.append('file', new Blob([bytes], { type: 'image/webp' }), file);
    request = { method: 'POST', body: form };
  } else {
    request = { method: 'PUT', headers: ticket.upload.headers, body: bytes };
  }
  const put = await fetch(ticket.upload.url, { ...request, signal: AbortSignal.timeout(60000) });
  if (!put.ok) throw new Error(`upload of ${file}: ${put.status}`);
  return ticket.url;
}

const { slots } = await call('/api/admin/content/images');
const byKey = new Map(slots.map((slot) => [slot.key, slot]));
const record = [];
for (const step of PLAN) {
  const slot = byKey.get(step.key);
  if (!slot) throw new Error(`${step.key}: no such slot on this server (deploy the 2026-12-18 tile code first)`);
  if (slot.url !== step.was) {
    console.log(`skip ${step.key}: it holds ${slot.url ?? 'nothing'}, not the picture judged on 2026-12-18`);
    continue;
  }
  console.log(`${apply ? '' : '[dry run] '}${step.now ? `replace with ${step.now}` : 'set aside'}: ${step.key} — ${step.reason}`);
  if (!apply) continue;
  const url = step.now ? await upload(step.now) : null;
  await call('/api/admin/content/image', { method: 'PUT', body: JSON.stringify({ key: step.key, url, lang: 'ar' }) });
  record.push({ key: step.key, setAside: step.was, reason: step.reason, server: api === API_PROD ? 'production' : 'test', at: new Date().toISOString(), now: url });
}
if (apply && record.length) {
  const file = new URL('set-aside.json', here);
  const before = JSON.parse(await readFile(file, 'utf8').catch(() => '[]'));
  await writeFile(file, `${JSON.stringify([...before, ...record], null, 2)}\n`);
  console.log(`done: ${record.length} slot(s); addresses kept in scripts/door-pictures/set-aside.json`);
}
