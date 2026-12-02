// M320: the owner's «الذمة المالية / Financial Obligation» paragraph is ADDED under the directory's «تنويه هام»
// (owner, 2026-12-02: «اضيف دي علي التنويه الموجود… مش ألغي الموجود»). The 1.4.0 builds already out draw the
// notice from `directory.notice.disclaimer`; this saves the longer text (read from the app's own strings, so
// there is one source) as the dashboard's «نصوص التطبيق» does — no app update.
//
//   node scripts/m320-directory-obligation.mjs [prod] [--dry-run]
import { readFileSync } from 'node:fs';
import { adminCall, API, API_PROD } from './admin-session.mjs';

const args = process.argv.slice(2);
const api = args.includes('prod') ? API_PROD : API;
const dryRun = args.includes('--dry-run');
const KEY = 'directory.notice.disclaimer';

for (const lang of ['ar', 'en']) {
  const value = JSON.parse(readFileSync(new URL(`../../app/src/i18n/strings/${lang}.json`, import.meta.url), 'utf8'))[KEY];
  if (dryRun) {
    console.log(`would save ${KEY} (${lang}), ${value.length} characters`);
    continue;
  }
  await adminCall('/api/admin/strings', { method: 'PUT', body: JSON.stringify({ lang, key: KEY, value }) }, api);
  // Read back what the app itself is answered.
  const answer = await (await fetch(`${api}/api/strings`, { headers: { 'x-app-lang': lang } })).json();
  console.log(`${lang}: ${answer.strings?.[KEY] === value ? 'saved and read back' : 'NOT read back'} (${value.length} characters)`);
}
console.log(dryRun ? 'dry run: nothing was sent' : `done on ${api === API_PROD ? 'PRODUCTION' : 'the test server'}`);
