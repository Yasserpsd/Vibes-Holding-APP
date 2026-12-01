// M312: reads every live WhatsApp template (name, language, category, status, body) from the production dashboard API
// and writes the `<name>_go` twins (same body + «افتح في التطبيق» URL button) to scripts/m312-wa-templates.json.
// Usage (inside server/): node scripts/m312-read-templates.mjs   — files nothing; create-wa-templates.mjs does that.
import { writeFile } from 'node:fs/promises';

import { adminCall, API_PROD } from './admin-session.mjs';

const SKIP = new Set(['club_login_code', 'club_invoice', 'club_account_deleted', 'club_affiliate_link', 'club_admin_message', 'club_account_notice']);
const BUTTON = { ar: 'افتح في التطبيق', en: 'Open in the app' };
const BASE = 'https://api.vibesholdingsa.com/go/';

const overview = await adminCall('/api/admin/whatsapp', {}, API_PROD);
const rows = overview.templates ?? [];
console.log(`${rows.length} live rows`);
const out = [];
const seen = new Set();
for (const row of rows) {
  const lang = row.language.startsWith('en') ? 'en' : 'ar';
  const key = `${row.name}|${row.language}`;
  if (SKIP.has(row.name) || row.name.endsWith('_go') || seen.has(key) || row.status !== 'APPROVED') {
    console.log(`skip ${row.name} [${row.language}] ${row.status}`);
    continue;
  }
  seen.add(key);
  const count = new Set([...row.body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => m[1])).size;
  const examples = Array.from({ length: count }, (_, i) => (i === 0 ? (lang === 'en' ? 'Ahmed' : 'أحمد') : (lang === 'en' ? 'Sample' : 'مثال')));
  out.push({ name: `${row.name}_go`, language: row.language, category: row.category ?? 'UTILITY', body: row.body, bodyExamples: examples, urlButton: { text: BUTTON[lang], url: `${BASE}{{1}}`, example: `${BASE}inbox` } });
}
await writeFile(new URL('./m312-wa-templates.json', import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
console.log(`wrote ${out.length} twins`);
