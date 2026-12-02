// M319: the investor category reads «مستثمر» with «أبحث عن فرص شراكة» under it (owner, 2026-12-02: the line stops at
// «فرص شراكة», no «في بنك المشاريع»). The builds already out carry the longer line; this saves the right wording as
// the dashboard's «نصوص التطبيق» does, so those builds read it at their next start — no app update.
//
//   node scripts/m319-investor-wording.mjs [prod] [--dry-run]
import { adminCall, API, API_PROD } from './admin-session.mjs';

const args = process.argv.slice(2);
const api = args.includes('prod') ? API_PROD : API;
const dryRun = args.includes('--dry-run');

const WORDING = {
  'persona.pick.investorHint': { ar: 'أبحث عن فرص شراكة', en: 'Seeking partnership opportunities' },
  'persona.investor': { ar: 'مستثمر — أبحث عن فرص شراكة', en: 'Investor — seeking partnership opportunities' },
};

let saved = 0;
for (const [key, texts] of Object.entries(WORDING)) {
  for (const [lang, value] of Object.entries(texts)) {
    if (dryRun) {
      console.log(`would save ${key} (${lang}) = ${value}`);
      continue;
    }
    await adminCall('/api/admin/strings', { method: 'PUT', body: JSON.stringify({ lang, key, value }) }, api);
    saved += 1;
    console.log(`saved ${key} (${lang})`);
  }
}
if (!dryRun) {
  // Read back what the app itself is answered.
  for (const lang of ['ar', 'en']) {
    const answer = await (await fetch(`${api}/api/strings`, { headers: { 'x-app-lang': lang } })).json();
    const missing = Object.entries(WORDING).filter(([key, texts]) => answer.strings?.[key] !== texts[lang]).map(([key]) => key);
    console.log(`${lang}: ${missing.length ? `NOT read back: ${missing.join(', ')}` : 'all read back'}`);
  }
}
console.log(dryRun ? 'dry run: nothing was sent' : `done: ${saved} texts saved on ${api === API_PROD ? 'PRODUCTION' : 'the test server'}`);
