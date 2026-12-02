// M321: the member who receives a contact request reads the requester's whole card before he decides (server,
// directory/service.ts). Four sentences that told the asker otherwise are corrected; this saves them — read from the
// app's own strings, one source — as «نصوص التطبيق» overrides so the 1.4.0 builds already out say the truth.
// RUN IT BEFORE the server with the new catalog is deployed: a text equal to the server's own is not kept as an edit.
//
//   node scripts/m321-request-card-wording.mjs [prod] [--dry-run]
import { readFileSync } from 'node:fs';
import { adminCall, API, API_PROD } from './admin-session.mjs';

const args = process.argv.slice(2);
const api = args.includes('prod') ? API_PROD : API;
const dryRun = args.includes('--dry-run');
const KEYS = ['directory.me.preview', 'directory.ask.numberNote', 'directory.ask.numberMissing', 'directory.visible.explain'];

for (const lang of ['ar', 'en']) {
  const strings = JSON.parse(readFileSync(new URL(`../../app/src/i18n/strings/${lang}.json`, import.meta.url), 'utf8'));
  for (const key of KEYS) {
    if (dryRun) console.log(`would save ${key} (${lang}), ${strings[key].length} characters`);
    else await adminCall('/api/admin/strings', { method: 'PUT', body: JSON.stringify({ lang, key, value: strings[key] }) }, api);
  }
  if (dryRun) continue;
  // Read back what the app itself is answered.
  const answer = await (await fetch(`${api}/api/strings`, { headers: { 'x-app-lang': lang } })).json();
  const missing = KEYS.filter((key) => answer.strings?.[key] !== strings[key]);
  console.log(`${lang}: ${missing.length ? `NOT read back: ${missing.join(', ')}` : 'all four saved and read back'}`);
}
console.log(dryRun ? 'dry run: nothing was sent' : `done on ${api === API_PROD ? 'PRODUCTION' : 'the test server'}`);
