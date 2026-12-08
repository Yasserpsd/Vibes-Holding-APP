// «النسخة الإنجليزية إنجليزي فقط» (owner, 2026-12-08): one repeatable check of everything an English member reads.
//   A. app strings: en.json against ar.json (missing keys, Arabic letters, a value left equal to the Arabic)
//   B. Arabic literals written straight into app/src (outside the string tables)
//   C. every non-admin GET of a RUNNING server asked with `x-app-lang: en`: each JSON string holding an Arabic letter
//   D. the web pages the server hands a member (/pay/return, /go, /app, /legal/*), asked in English
//   E. refusals (`RequestError` / `HubError` / `{ error: { code, message } }`) that have no English line
// Read-only, except one throwaway sign-up on a LOCAL mock server (code 123456) to reach the member-only answers.
// Usage (inside server/):  node --import tsx scripts/english-check.mts [baseUrl] [--session-file=<file holding a bearer>] [--allow-remote]
// The default is the local mock (http://localhost:3009). A remote host is refused without --allow-remote: asking
// production is the owner's word.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorInEnglish } from '../src/errorEnglish.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const args = process.argv.slice(2);
const base = (args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:3009').replace(/\/$/, '');
const sessionFile = args.find((arg) => arg.startsWith('--session-file='))?.slice(15) ?? '';
/** The bearer of a session that already exists (the cached dashboard session). Read from its file; never printed. */
const tokenArg = sessionFile ? readFileSync(sessionFile, 'utf8').trim() : '';
const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(base);
if (!local && !args.includes('--allow-remote')) {
  console.error(`Refused: ${base} is not a local server. Add --allow-remote only on the owner's word.`);
  process.exit(2);
}

const AR = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;
const short = (text: string, max = 90) => text.replace(/\s+/g, ' ').trim().slice(0, max);
let leaks = 0;
const section = (title: string) => console.log(`\n=== ${title} ===`);

// ---------------------------------------------------------------------------------------------------------------
// Agreed exceptions. Everything listed here was shown to the owner; nothing else may hold Arabic.
// ---------------------------------------------------------------------------------------------------------------
/** en.json keys that name the OTHER language in its own script, so an Arabic reader finds the switch. */
const STRING_KEYS_OK = new Set(['account.menu.language', 'lang.arabic', 'welcome.language']);
/** JSON fields that carry the Arabic original beside an English copy, an identifier that is never drawn (slug), or words a search matches against. */
const FIELD_OK = /(^|\.)(\w+Ar|ar|slug|sectorWords|aliases|keywords|match|matchers|original|synonyms)(\[\d+\])?$/;
/** Answers that are Arabic by nature: the Arabic dictionary itself. */
const PATH_OK: [route: RegExp, field: RegExp, why: string][] = [
  [/^\/api\/strings/, /^\.(ar|overrides\.ar)\b/, 'the Arabic dictionary of the app'],
  // Sent for the dashboard or for old builds; the English app draws its own string instead (checked in app/src).
  [/^\/api\/(me|advisor\/(history|poll))$/, /^\.me\.personaLabel$/, 'the app draws persona.* from its own strings (account.tsx)'],
  [/^\/api\/advisor\/history$/, /^\.profile\.(botName|welcome)$/, 'the app draws advisor.title / advisor.welcome in English (hubText)'],
  [/^\/api\/auth\/config$/, /^\.(phonePolicy|emailPolicy)$/, 'not drawn: the app has auth.register.phonePolicy of its own'],
  [/^\/api\/affiliate$/, /^\.heardOptions\[\d+\]$/, 'the list of builds before heardChoices; the app draws heardChoices[].label'],
];
/**
 * On a REAL server the check must write nothing and start nothing. These GETs do more than read (found by reading
 * each handler), so they are asked on the local mock only.
 */
const REMOTE_SKIP: [route: RegExp, why: string][] = [
  [/^\/api\/posts\/:id$/, 'records «opened» for the reader'],
  [/^\/api\/me\/wallet\//, 'creates a wallet link / pass'],
  [/^\/api\/app\/status$/, 'counts the app version of the caller'],
  [/^\/api\/(affiliate|directory|directory\/me)$/, 'syncs the caller\'s own record first'],
  [/^\/api\/directory\//, 'member cards: personal data, and the list they come from is skipped'],
  [/^\/api\/advisor\//, 'opens the caller\'s conversation at the hub'],
  [/^\/api\/projects\/:id\/brief$/, 'builds a brief when none is stored'],
  [/^\/api\/search$/, 'a search is a member action, not a page'],
];
/** Fields that may hold a person's own data: on a real server only the path and the count are printed. */
const PERSONAL = /(name|phone|mobile|email|whats|website|iban|address|contact|bio|company|jobtitle|city|note|answer|value|deck|url|link)[^.]*$/i;
/** Routes the app never calls. */
const ROUTE_SKIP: [route: RegExp, why: string][] = [[/^\/api\/feed$/, 'the hub sites feed: no app screen reads it']];
/**
 * Texts the owner types in the dashboard in Arabic only: the server puts them in English with its translator
 * (englishCache.ts), which a local mock does not have. On a real server Arabic here IS a leak.
 */
const TRANSLATED: [route: RegExp, field: RegExp][] = [
  [/^\/api\/invites$/, /^\.(giftText|shareText)$/],
  [/^\/api\/(people|profiles\/me)$/, /^\.intro$/],
  [/^\/api\/golden\/offer\/:code$/, /^\.blocks\[\d+\]\.text$/],
  [/^\/api\/advisor\/history$/, /^\.profile\.suggestions\[\d+\]$/],
];

// ---------------------------------------------------------------------------------------------------------------
// A. app strings
// ---------------------------------------------------------------------------------------------------------------
section('A. app strings (app/src/i18n/strings)');
const stringsDir = join(ROOT, 'app', 'src', 'i18n', 'strings');
const ar = JSON.parse(readFileSync(join(stringsDir, 'ar.json'), 'utf8')) as Record<string, string>;
const en = JSON.parse(readFileSync(join(stringsDir, 'en.json'), 'utf8')) as Record<string, string>;
const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join(',');
const stringIssues: string[] = [];
for (const key of Object.keys(ar)) {
  const value = en[key];
  if (typeof value !== 'string' || !value.trim()) stringIssues.push(`missing in en.json: ${key}  (ar: ${short(ar[key] ?? '', 60)})`);
  else if (STRING_KEYS_OK.has(key)) continue;
  else if (AR.test(value)) stringIssues.push(`Arabic letters: ${key} = ${short(value)}`);
  else if (value === ar[key] && AR.test(value)) stringIssues.push(`same as Arabic: ${key}`);
  else if (placeholders(value) !== placeholders(ar[key] ?? '')) stringIssues.push(`placeholders differ: ${key}  en{${placeholders(value)}} ar{${placeholders(ar[key] ?? '')}}`);
}
for (const key of Object.keys(en)) if (!(key in ar)) stringIssues.push(`only in en.json: ${key}`);
console.log(`${Object.keys(ar).length} Arabic keys, ${Object.keys(en).length} English keys`);
for (const line of stringIssues) console.log(`  LEAK ${line}`);
if (!stringIssues.length) console.log('  clean');
leaks += stringIssues.length;

// ---------------------------------------------------------------------------------------------------------------
// B. Arabic literals in the app code
// ---------------------------------------------------------------------------------------------------------------
section('B. Arabic literals in app/src (outside the string tables)');
function files(dir: string, keep: (path: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, keep, out);
    else if (keep(path)) out.push(path);
  }
  return out;
}
/** Drop comments so only code is judged (block comments, JSX comments, line comments). */
const uncomment = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
/** Lines that are Arabic on purpose: matching tables and regexes, the Arabic half of an ar/en pair, digit/letter maps. */
const LITERAL_OK = /\.test\(|\.match\(|\.replace\(|RegExp|\/[^/]*[؀-ۿ][^/]*\/[gimsuy]*[,;)\s.]|lang === 'ar'|isArabic|=== 'ar' \?|ar:\s*['"`]|\bar\b\s*[:=]|aliases|keywords|normalize|ARABIC|digits/i;
/** Read by eye on 2026-12-08: Arabic that never reaches an English reader. */
const LITERAL_FILES_OK: [file: RegExp, line: RegExp, why: string][] = [
  [/./, /ريال/, 'the riyal word inside SarText, which draws the riyal sign in both languages'],
  [/components\/CrashScreen\.tsx$/, /./, 'the Arabic half of an ar/en pair (the screen cannot reach the string tables)'],
  [/components\/(Highlight|SectorStrip)\.tsx$|lib\/validation\.ts$|advisor\/RichText\.tsx$/, /./, 'words to match against, never drawn'],
  [/./, /getLang\(\) === 'en' \?|\ben \? /, 'one line that already branches on the language'],
];
const literalHits: string[] = [];
for (const path of files(join(ROOT, 'app', 'src'), (p) => /\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p) && !p.includes(`${sep}i18n${sep}strings${sep}`))) {
  const lines = uncomment(readFileSync(path, 'utf8')).split(/\r?\n/);
  lines.forEach((line, index) => {
    if (!AR.test(line) || LITERAL_OK.test(line)) return;
    const shown = relative(ROOT, path).replaceAll('\\', '/');
    if (LITERAL_FILES_OK.some(([f, l]) => f.test(shown) && l.test(line))) return;
    literalHits.push(`${relative(ROOT, path).replaceAll('\\', '/')}:${index + 1}  ${short(line, 110)}`);
  });
}
for (const line of literalHits) console.log(`  LEAK ${line}`);
if (!literalHits.length) console.log('  clean (matching tables, the riyal word and ar/en pairs are the agreed exceptions)');
leaks += literalHits.length;

// ---------------------------------------------------------------------------------------------------------------
// C. the running server, asked in English
// ---------------------------------------------------------------------------------------------------------------
section(`C. server answers in English (${base})`);
const serverSrc = join(ROOT, 'server', 'src');
const serverFiles = files(serverSrc, (p) => p.endsWith('.ts') && !p.endsWith('.test.ts'));
const routes = new Set<string>();
for (const path of serverFiles) {
  const code = readFileSync(path, 'utf8');
  for (const match of code.matchAll(/\.get(?:<[^(]*>)?\(\s*['"`](\/[^'"`]+)['"`]/g)) routes.add(match[1] as string);
}
const NOT_JSON = /^\/(avatars|flags|img|media|forms\/files|wallet|\.well-known|health|pay\/invoice-stamp|api\/wallet|api\/whatsapp|api\/images|c\/|r\/|pay\/mock)/;
const PAGES = /^\/(go|app|legal|pay\/(return|invoice|link))/;
const jsonRoutes = [...routes].filter((route) => !route.startsWith('/api/admin') && !NOT_JSON.test(route) && !PAGES.test(route)).sort();

let token = tokenArg;
const headers = (): Record<string, string> => ({ 'x-app-lang': 'en', accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) });
async function ask(path: string): Promise<{ status: number; body: unknown; text: string }> {
  if (!local) await new Promise((resolve) => setTimeout(resolve, 300));
  const response = await fetch(`${base}${path}`, { method: 'GET', headers: headers(), signal: AbortSignal.timeout(30_000) });
  const text = await response.text();
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* a page, not JSON */ }
  return { status: response.status, body, text };
}

let serverUp = true;
try { await fetch(`${base}/health`); } catch { serverUp = false; }
if (!serverUp) {
  console.log(`  NOT CHECKED: no server answers at ${base} (start the mock: .claude/launch.json → server-mock)`);
} else {
  if (!token && local) {
    // The mock hub makes every verified sign-up an admin member; the code is the mock's fixed 123456.
    const stamp = Date.now().toString().slice(-7);
    const post = (path: string, payload: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { ...headers(), 'content-type': 'application/json' }, body: JSON.stringify(payload) }).then((r) => r.json() as Promise<Record<string, unknown>>);
    const registered = await post('/api/auth/register', { name: 'Adam Checker', country: 'sa', phone: `055${stamp}`, email: `english.check.${stamp}@gmail.com`, password: `check-${stamp}-pass`, persona: 'investor', jobTitle: 'Investor' });
    const verified = registered.pendingToken ? await post('/api/auth/verify', { pendingToken: registered.pendingToken, code: '123456' }) : registered;
    token = typeof verified.token === 'string' ? verified.token : '';
    console.log(token ? '  signed in on the local mock as a throwaway English member' : `  could not sign in on the mock (${short(JSON.stringify(verified), 120)}): member-only answers are not checked`);
  }

  const english = (value: unknown) => typeof value === 'string' && value.trim() !== '' && !AR.test(value);
  function walk(node: unknown, path: string, out: [string, string][]) {
    if (typeof node === 'string') { if (AR.test(node) && !/^https?:\/\/\S+$/.test(node)) out.push([path, node]); return; }
    if (Array.isArray(node)) { node.forEach((item, i) => walk(item, `${path}[${i}]`, out)); return; }
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(record)) {
      // The Arabic original beside its English copy (label + labelEn), and a stored value beside the label drawn.
      if (typeof value === 'string' && (english(record[`${key}En`]) || (key === 'value' && english(record.label)))) continue;
      walk(value, `${path}.${key}`, out);
    }
  }
  const answers = new Map<string, unknown>();
  const report = (route: string, shown: string, result: { status: number; body: unknown }) => {
    if (result.status === 401 || result.status === 403) { console.log(`  ${shown}  NOT CHECKED (needs a member session: ${result.status})`); return; }
    if (result.body === null) { console.log(`  ${shown}  NOT CHECKED (status ${result.status}, not JSON)`); return; }
    const hits: [string, string][] = [];
    walk(result.body, '', hits);
    const skipped = ROUTE_SKIP.find(([r]) => r.test(route)) ?? (local ? undefined : REMOTE_SKIP.find(([r]) => r.test(route)));
    if (skipped) { console.log(`  ${shown}  skipped: ${skipped[1]}`); return; }
    const kept = hits.filter(([field]) => !FIELD_OK.test(field) && !PATH_OK.some(([r, f]) => r.test(route) && f.test(field)));
    const waits = local ? kept.filter(([field]) => TRANSLATED.some(([r, f]) => r.test(route) && f.test(field))) : [];
    const real = kept.filter((hit) => !waits.includes(hit));
    if (waits.length) console.log(`  ${shown}  ${waits.length} dashboard text(s) wait for the translator (off on a local mock) — check on a real server`);
    const note = result.status >= 400 ? ` (status ${result.status})` : '';
    if (!real.length) { if (!waits.length) console.log(`  ${shown}  clean${note}`); return; }
    const shapes = new Map<string, { count: number; sample: string }>();
    for (const [field, text] of real) {
      const shape = field.replace(/\[\d+\]/g, '[]');
      const entry = shapes.get(shape) ?? { count: 0, sample: text };
      entry.count += 1;
      shapes.set(shape, entry);
    }
    leaks += shapes.size;
    console.log(`  ${shown}  ${real.length} Arabic strings in ${shapes.size} fields${note}`);
    for (const [shape, entry] of shapes) console.log(`     LEAK ${shape} ×${entry.count} = ${!local && PERSONAL.test(shape) ? '(personal field: text not printed)' : short(entry.sample, 80)}`);
  };

  const plain = jsonRoutes.filter((route) => !route.includes(':'));
  for (const route of plain) {
    const refused = local ? undefined : REMOTE_SKIP.find(([r]) => r.test(route));
    if (refused) { console.log(`  ${route}  SKIPPED on a real server: ${refused[1]}`); continue; }
    const path = route === '/api/search' ? '/api/search?q=invest' : route === '/api/hq/slots' ? `/api/hq/slots?date=${new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)}` : route;
    try {
      const result = await ask(path);
      answers.set(route, result.body);
      report(route, path, result);
    } catch (error) { console.log(`  ${path}  ERROR ${short(String((error as Error).message))}`); }
  }

  // Routes with a parameter: the ids come from the lists answered above.
  const list = (route: string, ...keys: string[]): Record<string, unknown>[] => {
    const body = answers.get(route) as Record<string, unknown> | undefined;
    for (const key of keys) if (Array.isArray(body?.[key])) return body[key] as Record<string, unknown>[];
    return [];
  };
  const firstIds = (items: Record<string, unknown>[], field: string, count = 2) => items.map((item) => item[field]).filter((value): value is string | number => typeof value === 'string' || typeof value === 'number').slice(0, count).map(String);
  const formKeys = ['membership-request', 'service-request', 'success-partners', 'founder-meeting', 'workshop', 'project-submit', 'profile', 'partner'];
  const params: Record<string, () => string[]> = {
    '/api/projects/:id': () => firstIds(list('/api/projects', 'projects', 'items'), 'id'),
    '/api/projects/:id/access': () => firstIds(list('/api/projects', 'projects', 'items'), 'id', 1),
    '/api/projects/:id/brief': () => firstIds(list('/api/projects', 'projects', 'items'), 'id', 1),
    '/api/projects/:id/reviews': () => firstIds(list('/api/projects', 'projects', 'items'), 'id', 1),
    '/api/services/:key': () => firstIds(list('/api/services', 'services', 'items'), 'key', 40),
    '/api/forms/:key': () => [...new Set([...firstIds(list('/api/forms/mine', 'forms'), 'key', 40), ...formKeys])],
    '/api/agenda/:id': () => firstIds(list('/api/agenda', 'events', 'items'), 'id'),
    '/api/agenda/:id/recordings': () => firstIds(list('/api/agenda', 'events', 'items'), 'id', 1),
    '/api/posts/:id': () => firstIds(list('/api/posts', 'posts', 'items'), 'id'),
    '/api/videos/:id': () => firstIds(list('/api/videos', 'videos', 'items'), 'id'),
    '/api/people/:id': () => firstIds(list('/api/people', 'people', 'items'), 'id'),
    '/api/news/:id': () => firstIds(list('/api/news/feed', 'items', 'news'), 'id', 1),
    '/api/golden/offer/:code': () => firstIds(list('/api/golden', 'companies', 'items'), 'code', 1),
    '/api/directory/members/:id': () => firstIds(list('/api/directory', 'members', 'items'), 'id', 1),
    '/api/payments/:id': () => firstIds(list('/api/payments', 'payments', 'items'), 'id', 1),
  };
  for (const route of jsonRoutes.filter((entry) => entry.includes(':'))) {
    const refused = local ? undefined : REMOTE_SKIP.find(([r]) => r.test(route));
    if (refused) { console.log(`  ${route}  SKIPPED on a real server: ${refused[1]}`); continue; }
    const values = params[route]?.() ?? [];
    if (!values.length) { console.log(`  ${route}  NOT CHECKED (no item on this server to open)`); continue; }
    for (const value of values) {
      const path = route.replace(/:\w+/, encodeURIComponent(value));
      try {
        const result = await ask(path);
        if (result.status === 404 && route === '/api/forms/:key') continue;
        report(route, path, result);
      } catch (error) { console.log(`  ${path}  ERROR ${short(String((error as Error).message))}`); }
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // D. pages
  // -------------------------------------------------------------------------------------------------------------
  section('D. web pages handed to a member, asked in English');
  /** Opened by a QR or a shared link, before anyone knows the reader's language: both languages on one page. */
  const BILINGUAL = /^\/(go|app|c\/)|^\/pay\/return$/;
  const pages = ['/pay/return?lang=en', '/pay/return', '/go?lang=en', '/go/projects?lang=en', '/app?lang=en', '/c/unknown-card?lang=en', '/legal/privacy?lang=en', '/legal/terms?lang=en', '/legal/account-deletion?lang=en'];
  for (const path of pages) {
    // A real server is asked only for pages that look nothing up but the address itself.
    if (!local && /^\/(go\/|c\/)/.test(path)) { console.log(`  ${path}  SKIPPED on a real server (checked on the mock)`); continue; }
    try {
      const response = await fetch(`${base}${path}`, { headers: { 'x-app-lang': 'en', accept: 'text/html' }, redirect: 'manual' });
      const html = await response.text();
      const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, '\n');
      const lines = [...new Set(text.split('\n').map((line) => line.trim()).filter((line) => AR.test(line)))];
      if (!lines.length) { console.log(`  ${path}  clean (status ${response.status})`); continue; }
      if (BILINGUAL.test(path) && /[A-Za-z]{4,} [A-Za-z]{3,}/.test(text)) { console.log(`  ${path}  two languages on one page, on purpose (${lines.length} Arabic lines beside the English)`); continue; }
      leaks += 1;
      console.log(`  ${path}  ${lines.length} Arabic lines (status ${response.status})`);
      for (const line of lines.slice(0, 6)) console.log(`     LEAK ${short(line, 100)}`);
      if (lines.length > 6) console.log(`     … and ${lines.length - 6} more`);
    } catch (error) { console.log(`  ${path}  ERROR ${short(String((error as Error).message))}`); }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// E. refusals without an English line
// ---------------------------------------------------------------------------------------------------------------
section('E. refusals with no English line (server/src)');
/** Dashboard and machine-to-machine refusals: the dashboard is Arabic, a webhook has no reader. */
const DASHBOARD_FILE = /(^|\/)(dashboard|webhooks|cli|backup|sync)\/|admin|Admin|hub\/mock|^posts\/routes\.ts$|^mail\/recipients\.ts$|^media\/|^projectsBank\/bridge\.ts$/;
const STAFF_CODES = new Set(['agreement_pending', 'guest_cancelled', 'host_not_confirmed', 'hub_not_trusted', 'invalid_hmac', 'member_review', 'member_session_gone', 'no_devices', 'no_event', 'no_project', 'otp_mail_failed', 'otp_mail_off', 'otp_off', 'otp_required', 'totp_required', 'unavailable']);
const refusals: { file: string; line: number; code: string; message: string }[] = [];
const constants = new Map<string, string>();
const sources = serverFiles.map((path) => ({ file: relative(serverSrc, path).replaceAll('\\', '/'), code: readFileSync(path, 'utf8') }));
for (const { code } of sources) for (const match of code.matchAll(/\bconst (\w+)\s*(?::\s*string)?\s*=\s*\n?\s*(['"`])((?:(?!\2).)*[؀-ۿ](?:(?!\2).)*)\2/g)) constants.set(match[1] as string, match[3] as string);
const THROWN = /new (?:RequestError|HubError|\w+Error)\(\s*['"`]([a-z0-9_]+)['"`],\s*(?:(['"`])((?:\\.|(?!\2)[^\\])*)\2|([A-Z][A-Z0-9_]+))/g;
const SENT = /error:\s*\{\s*code:\s*['"`]([a-z0-9_]+)['"`],\s*message:\s*(?:(['"`])((?:\\.|(?!\2)[^\\])*)\2|([A-Z][A-Z0-9_]+))/g;
for (const { file, code } of sources) {
  if (file === 'errorEnglish.ts') continue;
  for (const pattern of [THROWN, SENT]) {
    for (const match of code.matchAll(pattern)) {
      const message = match[3] ?? constants.get(match[4] ?? '') ?? '';
      if (!AR.test(message)) continue;
      refusals.push({ file, line: code.slice(0, match.index).split('\n').length, code: match[1] as string, message });
    }
  }
}
const noEnglish = refusals.filter(({ code, message }) => errorInEnglish(code, message.replace(/\$\{[^}]*\}/g, '3')) === null);
/** One dashboard refusal that shares a member's code: «translate now» without an OpenAI key. */
const STAFF_SENTENCE = /OpenAI/;
const member = noEnglish.filter(({ file, code, message }) => !DASHBOARD_FILE.test(file) && !STAFF_CODES.has(code) && !STAFF_SENTENCE.test(message));
console.log(`${refusals.length} Arabic refusals in the code, ${refusals.length - noEnglish.length} have English, ${noEnglish.length - member.length} are dashboard / machine only (Arabic by design)`);
const byCode = new Map<string, typeof member>();
for (const entry of member) byCode.set(entry.code, [...(byCode.get(entry.code) ?? []), entry]);
for (const [code, entries] of [...byCode].sort()) {
  console.log(`  LEAK code «${code}» — ${entries.length} sentence(s) fall to the app's general English line`);
  for (const entry of entries) console.log(`     ${entry.file}:${entry.line}  ${short(entry.message, 80)}`);
}
if (!member.length) console.log('  clean');
leaks += byCode.size;

console.log(`\n${leaks ? `${leaks} leak group(s) — read the LEAK lines above` : 'ALL ENGLISH'}`);
process.exit(leaks ? 1 : 0);
