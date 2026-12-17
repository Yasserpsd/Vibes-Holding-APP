// M290: the pre-build smoke check. Drives the debug app on the Android emulator through the five things a store
// build must never break: cold start, quick sign-up, staying signed in, a management message opened from a cold
// start, and the failed-screen buttons. How to start everything it needs: docs/PROJECT_BRIEF.md, «M290».
// Steps 6 and 7 came with M291 and M292; steps 8–10 (2026-11-30) are the member screens: the directory and an
// introduction, the waiting list / own cancel / guest ticket, and the membership recap.
//
//   npm run smoke               the check (emulator up, debug APK installed, Metro on 8081, the API below running)
//   npm run smoke -- --server   the local mock API on port 3009 for it (the `server-mock` launch entry plus a WhatsApp
//                               stand-in: the gate's number field needs WhatsApp, and its 4-digit code is random)
//   npm run smoke -- --dump     prints what is on the emulator's screen right now (to see why a step failed)
//
// No packages: adb + `uiautomator dump` read the screen. Nothing here touches a live system.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const CODES_FILE = process.env.SMOKE_CODES_FILE || path.join(tmpdir(), 'investors-club-smoke-codes.log');

// ---- Loaded INSIDE the mock API (node --import): WhatsApp answers from here and every code lands in a file. ----
function installWhatsappStandIn() {
  const real = globalThis.fetch;
  const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const template = (language) => ({ name: 'club_login_code', language, status: 'APPROVED', category: 'AUTHENTICATION', components: [{ type: 'BODY', text: '{{1}}' }] });
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes('graph.facebook.com')) return real(input, init);
    if (url.includes('message_templates')) return reply({ data: [template('ar'), template('en')] });
    // M343: SMOKE_WA_NUMBER=1 gives the club a number, so the code screen offers «أرسل لنا رسالة واتساب» (off by default).
    if (process.env.SMOKE_WA_NUMBER === '1' && url.includes('fields=display_phone_number')) return reply({ display_phone_number: '+966 50 000 0000' });
    if (url.includes('/messages')) {
      try {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const text = body.template?.components?.find((part) => String(part.type).toLowerCase() === 'body')?.parameters?.[0]?.text ?? '';
        appendFileSync(CODES_FILE, `${JSON.stringify({ at: Date.now(), to: String(body.to ?? ''), template: body.template?.name ?? '', text: String(text) })}\n`);
      } catch {
        // A body this stand-in cannot read is still answered: the API must not fail on it.
      }
      return reply({ messages: [{ id: `wamid.smoke.${Date.now()}` }] });
    }
    return reply({});
  };
}

const IS_MAIN = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === SELF;

// ---- The local API for the check ----
async function runServer() {
  const root = path.resolve(path.dirname(SELF), '..', '..');
  writeFileSync(CODES_FILE, '');
  const child = spawn(process.execPath, ['--env-file=server/.env.mock.local', 'server/node_modules/tsx/dist/cli.mjs', 'server/src/index.ts'], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(SELF).href}`.trim(),
      SMOKE_WA_STANDIN: '1',
      SMOKE_CODES_FILE: CODES_FILE,
      PHONE_CODE_MODE: 'on',
      // Not a key: any 20 characters switch the WhatsApp road on, and the stand-in above answers instead of Meta.
      WHATSAPP_TOKEN: 'smoke-check-stand-in-not-a-key',
      AUTO_PUSH: '1',
      ADMIN_TOTP: '0',
    },
  });
  return await new Promise((resolve) => child.on('exit', (status) => resolve(status ?? 1)));
}

// ---- adb ----
function settings() {
  const sdk = process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');
  const guess = path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
  return {
    adb: process.env.ADB || (existsSync(guess) ? guess : 'adb'),
    pkg: process.env.SMOKE_PACKAGE || 'com.vcmem.investorsclub.preview',
    scheme: process.env.SMOKE_SCHEME || 'investorsclub-preview',
    api: (process.env.SMOKE_API || 'http://localhost:3009').replace(/\/$/, ''),
  };
}
const cfg = IS_MAIN ? settings() : null;

function adb(...args) {
  const done = spawnSync(cfg.adb, args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 32 * 1024 * 1024 });
  return `${done.stdout ?? ''}${done.stderr ?? ''}`;
}
const shell = (...args) => adb('shell', ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Direction marks the app puts around numbers and paragraphs are not part of the wording.
const clean = (text) => String(text).replace(/[‎‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
const unxml = (text) =>
  text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** The screen as uiautomator sees it; null while it cannot be read (an animation that never rests). */
function readScreen() {
  shell('rm', '-f', '/sdcard/smoke-ui.xml');
  shell('uiautomator', 'dump', '/sdcard/smoke-ui.xml');
  const xml = adb('exec-out', 'cat', '/sdcard/smoke-ui.xml');
  if (!xml.includes('<hierarchy')) return null;
  const nodes = [];
  for (const [tag] of xml.matchAll(/<node [^>]*>/g)) {
    const attr = (name) => unxml(tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? '');
    const box = attr('bounds').match(/\d+/g)?.map(Number) ?? [0, 0, 0, 0];
    nodes.push({ text: clean(attr('text')), desc: clean(attr('content-desc')), cls: attr('class'), pkg: attr('package'), focused: attr('focused') === 'true', w: box[2] - box[0], h: box[3] - box[1], x: Math.round((box[0] + box[2]) / 2), y: Math.round((box[1] + box[3]) / 2), top: box[1] });
  }
  return nodes;
}
const wordsOf = (nodes, pkg) => [...new Set(nodes.filter((node) => !pkg || node.pkg === pkg).flatMap((node) => [node.text, node.desc]).filter(Boolean))];
const shown = (nodes, pkg) => wordsOf(nodes, pkg).join(' | ').slice(0, 420);
const has = (nodes, wording, pkg) => wordsOf(nodes, pkg).some((word) => word.includes(clean(wording)));
const find = (nodes, wording, pkg) => nodes.find((node) => (!pkg || node.pkg === pkg) && (node.text.includes(clean(wording)) || node.desc.includes(clean(wording))));
const tap = (node) => shell('input', 'tap', String(node.x), String(node.y));
/**
 * The wording as DRAWN text with a real size. A button's accessibility label is in the tree even when its visible
 * label has collapsed to nothing (the «lone arrow» of M288), so `has` alone would pass that bug.
 */
const written = (nodes, wording, pkg) => nodes.find((node) => node.pkg === pkg && node.text === clean(wording) && node.w >= 60 && node.h >= 20);

class StepFailed extends Error {}

// A screen that means the app broke: the app's own CrashScreen (its wording is fixed inside the component), the
// development red box, or Android's «stopped» dialog.
const CRASH_WORDS = ['إعادة تشغيل التطبيق', 'Restart the app', 'Render Error', 'Uncaught Error', 'keeps stopping', 'has stopped', "isn't responding"];
function crashOn(nodes) {
  return CRASH_WORDS.find((word) => has(nodes, word)) ?? null;
}

/** Filled by the check from the app's own wording: { title, close }. */
const POPUPS = [];
const closedPopups = [];

/** Waits for `test(nodes)` to give something; a crash screen ends the step at once. */
async function waitFor(what, test, seconds = 40) {
  const until = Date.now() + seconds * 1000;
  let last = null;
  while (Date.now() < until) {
    const nodes = readScreen();
    if (nodes) {
      last = nodes;
      const crash = crashOn(nodes);
      if (crash) throw new StepFailed(`crash screen («${crash}»): ${shown(nodes)}`);
      // A popup every new member meets (the intro film) is closed the way he closes it, and the wait goes on.
      const popup = POPUPS.find((item) => has(nodes, item.title) && find(nodes, item.close));
      if (popup) {
        tap(find(nodes, popup.close));
        if (!closedPopups.includes(popup.title)) closedPopups.push(popup.title);
        await sleep(1200);
        continue;
      }
      const found = test(nodes);
      if (found) return { nodes, found };
    }
    await sleep(1200);
  }
  throw new StepFailed(`${what} did not appear in ${seconds}s. On screen: ${last ? shown(last) : '(the screen could not be read)'}`);
}

function showScreen() {
  const nodes = readScreen();
  console.log(nodes ? nodes.filter((node) => node.text || node.desc).map((node) => `${node.pkg.split('.').pop()} ${node.cls.split('.').pop()} (${node.x},${node.y})${node.focused ? ' [focus]' : ''} ${node.text || `desc: ${node.desc}`}`).join('\n') : 'The screen could not be read.');
  return nodes ? 0 : 1;
}

// ---- typing ----
const typeLatin = (text) => shell('input', 'text', text.replace(/ /g, '%s'));

/** Windows clipboard, as text (base64 both ways, so Arabic survives the console). */
function hostClipboard(value) {
  if (process.platform !== 'win32') return null;
  const script = value === undefined ? '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string](Get-Clipboard -Raw)))' : `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(value, 'utf8').toString('base64')}')))`;
  const done = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 20_000 });
  if (done.status !== 0) return null;
  return value === undefined ? Buffer.from(done.stdout.trim(), 'base64').toString('utf8') : value;
}

/**
 * `adb shell input text` cannot type Arabic. The emulator shares the PC's clipboard, so the name is put there and
 * pasted; when the field does not show it, a Latin name is typed instead and the step says so.
 */
async function typeName(arabic, latin, notes) {
  const field = () => readScreen()?.find((node) => node.cls.endsWith('EditText') && node.focused);
  if (hostClipboard(arabic) !== null) {
    await sleep(1500);
    shell('input', 'keyevent', '279');
    await sleep(900);
    if (field()?.text === clean(arabic)) return arabic;
  }
  const typed = field()?.text ?? '';
  if (typed) shell('input', 'keyevent', '123', ...Array(typed.length + 2).fill('67'));
  typeLatin(latin);
  await sleep(700);
  notes.push(`Arabic paste failed, typed «${latin}»`);
  return latin;
}

// ---- the API ----
async function api(method, route, body, token) {
  const response = await fetch(`${cfg.api}${route}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-app-gate': 'name,phone', 'x-app-platform': 'android', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new StepFailed(`${method} ${route} → ${response.status} ${json?.error?.code ?? ''} ${json?.error?.message ?? ''}`.trim());
  return json;
}

/** A dashboard session on the mock: its hub makes an account registered through the API an admin once verified. */
async function adminToken(stamp, testCode) {
  const account = { name: 'صالح الغامدي', country: 'sa', phone: `05528${stamp}`, email: `smoke.${stamp}@gmail.com`, password: `Smoke-${stamp}-${Math.random().toString(36).slice(2, 10)}`, persona: 'investor', jobTitle: 'مدير تطوير أعمال' };
  const registered = await api('POST', '/api/auth/register', account);
  await api('POST', '/api/auth/verify', { pendingToken: registered.pendingToken, code: testCode });
  const signed = await api('POST', '/api/admin/auth/login', { login: account.email, password: account.password });
  if (!signed.token) throw new StepFailed(`the dashboard sign-in asked for one more step (${Object.keys(signed).join(', ')}): start the API with «npm run smoke -- --server»`);
  return signed.token;
}

function whatsappCode(phone, since) {
  if (!existsSync(CODES_FILE)) return null;
  const rows = readFileSync(CODES_FILE, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return rows.reverse().find((row) => row.at >= since && row.to.endsWith(phone.replace(/^0/, '')) && /^\d{4}$/.test(row.text))?.text ?? null;
}

// ---- the check ----
async function runCheck() {
  const started = Date.now();
  const ar = JSON.parse(readFileSync(path.resolve(path.dirname(SELF), '..', 'src', 'i18n', 'strings', 'ar.json'), 'utf8'));
  const en = JSON.parse(readFileSync(path.resolve(path.dirname(SELF), '..', 'src', 'i18n', 'strings', 'en.json'), 'utf8'));
  const { pkg } = cfg;
  const stamp = String(Date.now()).slice(-5);
  const phone = `05527${stamp}`;
  const NOT_FOUND = ['المنشور غير موجود', ar['errors.code.not_found'], ar['notFound.message']];
  const state = { postId: '', title: `رسالة فحص ما قبل البناء ${stamp}`, token: '', events: [] };
  const results = [];
  const passed = new Set();
  POPUPS.push({ title: ar['home.intro.title'], close: ar['home.intro.later'] });
  // The home's notice of a coming event: any event the API holds (step 9 makes two) raises it for a member.
  POPUPS.push({ title: ar['workshopAd.badge'], close: ar['workshopAd.later'] });

  const coldStart = () => {
    shell('am', 'force-stop', pkg);
    shell('am', 'start', '-n', `${pkg}/.MainActivity`);
  };
  const link = (route) => shell('am', 'start', '-a', 'android.intent.action.VIEW', '-d', `${cfg.scheme}://${route}`, pkg);
  const home = (nodes) => has(nodes, ar['tabs.home'], pkg) && has(nodes, ar['tabs.account'], pkg) && !has(nodes, ar['quick.submit'], pkg);

  /** `SMOKE_STEPS=1,2,8`: only these steps run, to work on one step. Such a run is never a pass (exit code 1). */
  const only = (process.env.SMOKE_STEPS ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  /** `needs`: the numbers of the steps this one stands on; it is NOT RUN unless each of them passed. */
  const step = async (name, run, needs = []) => {
    const number = name.split(' ')[0];
    if (only.length && !only.includes(number)) {
      results.push({ name, verdict: 'SKIPPED' });
      console.log(`SKIPPED  ${name} — not in SMOKE_STEPS`);
      return;
    }
    const missing = needs.find((need) => !passed.has(need));
    if (missing) {
      results.push({ name, verdict: 'NOT RUN' });
      console.log(`NOT RUN  ${name} — step ${missing} did not pass`);
      return;
    }
    try {
      const found = await run();
      passed.add(number);
      results.push({ name, verdict: 'PASS' });
      console.log(`PASS     ${name} — ${found}`);
    } catch (error) {
      if (!(error instanceof StepFailed)) throw error;
      results.push({ name, verdict: 'FAIL' });
      console.log(`FAIL     ${name} — ${error.message}`);
    }
  };
  /** Scrolls the page up to `swipes` times until `test(nodes)` gives something (a list draws only what is in view). */
  const scrollTo = async (what, test, swipes = 8) => {
    let last = [];
    for (let turn = 0; turn <= swipes; turn += 1) {
      const { nodes } = await waitFor('a readable screen', (seen) => seen, 20);
      last = nodes;
      const found = test(nodes);
      if (found) return { nodes, found };
      shell('input', 'swipe', '540', '1500', '540', '800', '350');
      await sleep(900);
    }
    throw new StepFailed(`${what} was not found after ${swipes} swipes. On screen: ${shown(last, pkg)}`);
  };
  const size = (node) => `${node.w}×${node.h}px`;

  // Before anything: is the stage set?
  if (!adb('devices').includes('\tdevice')) return fail('No emulator answers adb. Start it first (docs/PROJECT_BRIEF.md, «M290»).');
  if (!shell('pm', 'list', 'packages', pkg).includes(pkg)) return fail(`The debug app ${pkg} is not installed on the emulator.`);
  if (!shell('dumpsys', 'package', pkg).includes('DEBUGGABLE')) return fail(`${pkg} on the emulator is not a debug build: it would not load this code from Metro.`);
  const config = await fetch(`${cfg.api}/api/auth/config`).then((response) => response.json()).catch(() => null);
  if (!config) return fail(`The local API does not answer on ${cfg.api}. Start it: npm run smoke -- --server`);
  if (config.hubMode !== 'mock') return fail(`${cfg.api} is not the mock API (hubMode ${config.hubMode}). The check never runs against a real hub.`);
  if (!config.quickEntry) return fail('The API was not started for the check (no number field on the gate). Start it: npm run smoke -- --server');
  if (!(await fetch('http://localhost:8081/status').then((response) => response.text()).catch(() => '')).includes('running')) return fail('Metro does not answer on port 8081.');
  adb('reverse', 'tcp:8081', 'tcp:8081');
  const clipboardBefore = hostClipboard();

  await step('1 cold start', async () => {
    shell('pm', 'clear', pkg);
    // The system's «Allow notifications?» prompt would sit over the screens being read.
    shell('pm', 'grant', pkg, 'android.permission.POST_NOTIFICATIONS');
    shell('am', 'start', '-n', `${pkg}/.MainActivity`);
    // M365-10: a cleared app is a brand-new install, so the first-open tour lies over the gate (the gate's own words are
    // in the tree under it: the tour is looked for first). One «التالي» proves the pages turn, then «تخطي».
    const tourWord = (nodes, key) => written(nodes, ar[key], pkg) ?? written(nodes, en[key], pkg);
    const gate = (nodes) => (tourWord(nodes, 'tour.skip') ? 'tour' : has(nodes, ar['quick.submit'], pkg) ? 'ar' : has(nodes, en['quick.submit'], pkg) ? 'en' : has(nodes, ar['welcome.signIn'], pkg) || has(nodes, en['welcome.signIn'], pkg) ? 'buttons' : home(nodes) ? 'home' : null);
    let { nodes, found } = await waitFor('the tour, the gate or the home', gate, 300);
    let tour = 'no tour';
    if (found === 'tour') {
      tap(tourWord(nodes, 'tour.next') ?? fail2('the tour has no «التالي» button'));
      await waitFor('the tour\'s second screen', (seen) => tourWord(seen, 'tour.partnerships.title'), 20);
      ({ nodes } = await waitFor('«تخطي» on the second screen', (seen) => (tourWord(seen, 'tour.skip') ? seen : null), 10));
      tap(tourWord(nodes, 'tour.skip'));
      ({ nodes, found } = await waitFor('the gate after «تخطي»', (seen) => (tourWord(seen, 'tour.skip') ? null : gate(seen)), 30));
      tour = 'tour turned a page and skipped';
    }
    if (found === 'en') {
      // A cleared app follows the emulator's language; members read Arabic, so the check does too.
      tap(find(nodes, en['welcome.language'], pkg) ?? fail2('the language link is not on the English gate'));
      const dialog = await waitFor('the language choice', (seen) => seen.find((node) => node.pkg === pkg && node.text === ar['lang.arabic']), 15);
      tap(dialog.found);
      ({ nodes, found } = await waitFor('the Arabic gate after the restart', (seen) => (gate(seen) === 'ar' ? 'ar' : null), 90));
    }
    if (found !== 'ar') throw new StepFailed(`the gate has no number field (${found}): ${shown(nodes, pkg)}`);
    return `${tour}; gate on screen, no crash screen: ${shown(nodes, pkg)}`;
  });

  await step('2 quick sign-up', async () => {
    const notes = [];
    const gate = readScreen() ?? [];
    tap(gate.find((node) => node.pkg === pkg && node.cls.endsWith('EditText')) ?? fail2(`no number field: ${shown(gate, pkg)}`));
    await sleep(1500);
    // The keyboard's own first-run card eats what is typed under it.
    const tutorial = find(readScreen() ?? [], 'Cancel');
    if (tutorial) tap(tutorial);
    const asked = Date.now();
    typeLatin(phone);
    await sleep(600);
    shell('input', 'keyevent', '66');
    const until = Date.now() + 25_000;
    let code = null;
    while (!code && Date.now() < until) {
      await sleep(800);
      code = whatsappCode(phone, asked);
    }
    if (!code) throw new StepFailed(`no code was sent for ${phone}. On screen: ${shown(readScreen() ?? [], pkg)}`);
    // The countdown on the code screen keeps uiautomator from reading it most of the time: the form after it is the proof.
    const codeScreen = readScreen();
    notes.push(codeScreen && has(codeScreen, ar['phoneCode.title'], pkg) ? 'code screen read' : 'code screen not readable (its countdown), judged by the form after it');
    const form = (nodes) => find(nodes, ar['persona.investor'], pkg);
    typeLatin(code);
    let chip = await waitFor('the short form', form, 20).catch(() => null);
    if (!chip) {
      const field = (readScreen() ?? []).find((node) => node.pkg === pkg && node.cls.endsWith('EditText'));
      if (field) tap(field);
      await sleep(800);
      typeLatin(code);
      chip = await waitFor('the short form after the code', form, 25);
    }
    await sleep(1800);
    tap(form(readScreen() ?? chip.nodes) ?? chip.found);
    await sleep(700);
    let fields = (readScreen() ?? []).filter((node) => node.pkg === pkg && node.cls.endsWith('EditText')).sort((a, b) => a.top - b.top);
    if (fields.length < 3) throw new StepFailed(`the short form shows ${fields.length} fields, not three: ${shown(readScreen() ?? [], pkg)}`);
    if (!fields[0].focused) tap(fields[0]);
    await sleep(700);
    const typed = [await typeName('سالم', 'Salem', notes)];
    shell('input', 'keyevent', '66');
    await sleep(700);
    typed.push(await typeName('القحطاني', 'Alqahtani', notes));
    shell('input', 'keyevent', '66');
    await sleep(700);
    typed.push(await typeName('مدير مشاريع', 'Project Manager', notes));
    fields = (readScreen() ?? []).filter((node) => node.pkg === pkg && node.cls.endsWith('EditText')).sort((a, b) => a.top - b.top);
    const filled = fields.map((node) => node.text).join(' / ');
    shell('input', 'keyevent', '66');
    const landed = await waitFor('the membership page', (nodes) => !has(nodes, ar['quick.finish.submit'], pkg) && !has(nodes, ar['quick.submit'], pkg) && has(nodes, ar['nav.membership'], pkg), 45);
    return `number ${phone}, code ${code}, form «${filled || typed.join(' / ')}» → membership page: ${shown(landed.nodes, pkg)}${notes.length ? ` [${notes.join('; ')}]` : ''}`;
  }, ['1']);

  await step('3 cold start, still signed in', async () => {
    coldStart();
    const { nodes } = await waitFor('the home', (seen) => home(seen), 120);
    // M291: the home's door to «لقاء مع المؤسس» sits under the membership cards.
    const card = await scrollTo(`the home card «${ar['founder.title']}»`, (seen) => written(seen, ar['founder.title'], pkg), 10);
    // M329 (owner, 2026-12-03): the home is the same for everyone — this account has no membership yet and still
    // sees «دليل الأعضاء» beside the founder's tile (M308 hid it). What the tile opens for it is the locked page.
    if (!has(card.nodes, ar['directory.title'], pkg)) throw new StepFailed(`a non-member's home shows no «${ar['directory.title']}» tile beside «${ar['founder.title']}»: ${shown(card.nodes, pkg)}`);
    // …and what that tile opens for it: the locked page. Its notice and its subscribe button are DRAWN; nothing of
    // the member's page is in the tree (the search, «بطاقتي», a card) — the blurred part is hidden from it and the
    // server sent no member; the button opens the app's own subscribe popup, and the page stays under it.
    link('directory');
    const lockedPage = await waitFor(`the locked «${ar['directory.title']}» page with its notice`, (seen) => written(seen, ar['directory.locked.notice'], pkg), 90);
    for (const key of ['directory.search', 'directory.myCard', 'directory.requests.title', 'directory.filter.all']) {
      if (has(lockedPage.nodes, ar[key], pkg)) throw new StepFailed(`the locked directory shows «${ar[key]}» to a non-member: ${shown(lockedPage.nodes, pkg)}`);
    }
    const subscribe = written(lockedPage.nodes, ar['gate.subscribe'], pkg);
    if (!subscribe) throw new StepFailed(`the locked directory draws no «${ar['gate.subscribe']}» button: ${shown(lockedPage.nodes, pkg)}`);
    tap(subscribe);
    const popup = await waitFor(`the subscribe popup «${ar['gate.popupTitle']}»`, (seen) => written(seen, ar['gate.popupTitle'], pkg), 30);
    const later = find(popup.nodes, ar['gate.later'], pkg);
    if (later) tap(later);
    return `home on screen, no gate: ${shown(nodes, pkg).slice(0, 200)} … and after scrolling the card «${ar['founder.title']}» ${size(card.found)}, with «${ar['directory.title']}» beside it for this non-member; its page is locked — the notice ${size(lockedPage.found)}, «${ar['gate.subscribe']}» ${size(subscribe)} → the subscribe popup`;
  }, ['2']);

  await step('4 management message from a cold start', async () => {
    state.token = await adminToken(stamp, config.testCode);
    const publish = async () => {
      const made = await api('POST', '/api/admin/posts', { title: state.title, body: 'رسالة من فحص ما قبل البناء، موجهة إلى فئة المستثمرين.', status: 'published', audience: { type: 'persona', persona: 'investor' } }, state.token);
      state.postId = made.post.id;
    };
    const opened = async (via) => {
      const { nodes } = await waitFor(`the message «${state.title}»`, (seen) => has(seen, state.title, pkg), 90);
      const missing = NOT_FOUND.find((word) => word && has(nodes, word, pkg));
      if (missing) throw new StepFailed(`«${missing}» is on screen beside the title: ${shown(nodes, pkg)}`);
      return `${via}: title on screen, no «المنشور غير موجود»: ${shown(nodes, pkg)}`;
    };

    // The real road first: a notification that reaches the emulator, tapped while the app is not running.
    let why = '';
    const until = Date.now() + 25_000;
    let devices = 0;
    while (!devices && Date.now() < until) {
      devices = (await api('GET', '/api/admin/push/tokens', null, state.token)).total ?? 0;
      if (!devices) await sleep(2500);
    }
    if (!devices) why = 'the emulator registered no push token';
    else {
      shell('input', 'keyevent', '3');
      await sleep(1500);
      await publish();
      const arrives = Date.now() + 45_000;
      let arrived = false;
      while (!arrived && Date.now() < arrives) {
        await sleep(3000);
        arrived = shell('dumpsys', 'notification', '--noredact').includes(state.title);
      }
      if (!arrived) why = 'the notification never reached the emulator';
      else {
        // `am kill` ends the background process and leaves the notification; force-stop would remove it.
        shell('am', 'kill', pkg);
        await sleep(1500);
        if (shell('pidof', pkg).trim()) why = 'Android would not end the background app without clearing its notification';
        else {
          shell('cmd', 'statusbar', 'expand-notifications');
          await sleep(2000);
          const row = find(readScreen() ?? [], state.title);
          if (!row) {
            shell('cmd', 'statusbar', 'collapse');
            why = 'the notification was not found in the shade';
          } else {
            tap(row);
            return await opened('REAL notification tap on a stopped app');
          }
        }
      }
    }
    if (!state.postId) await publish();
    shell('am', 'force-stop', pkg);
    link(`posts/${state.postId}`);
    return `${await opened('DEEP LINK on a stopped app')} — NOTIFICATION TAP NOT COVERED (${why})`;
  }, ['3']);

  // The failed screen needs only a running app, so it is tried even after an earlier failure.
  await step(
    '5 failed screen',
    async () => {
      const labels = [ar['common.retry'], ar['posts.openInbox']];
      const both = (nodes) => (labels.every((label) => written(nodes, label, pkg)) ? labels.map((label) => `«${label}» ${written(nodes, label, pkg).w}×${written(nodes, label, pkg).h}px`).join(', ') : null);
      link('posts/does-not-exist');
      const odd = await waitFor(`«${labels[0]}» and «${labels[1]}» as drawn text`, both, 60);
      // The owner's screenshot was a message the server answers «غير موجود» for: an address of the right shape.
      link(`posts/${randomUUID()}`);
      const gone = await waitFor(`«${NOT_FOUND[0]}» with both buttons`, (nodes) => (has(nodes, NOT_FOUND[0], pkg) ? both(nodes) : null), 60);
      return `both buttons are written out (${odd.found}); on a missing message too: ${shown(gone.nodes, pkg)}`;
    },
    [],
  );

  // M291: «لقاء مع المؤسس» — one tap on a way to meet IS the request. Stands on the account of step 2 alone.
  await step(
    '6 meeting with the founder',
    async () => {
      // The page's words are the server's (the `founder-meeting` form): what the API says is what must be drawn.
      const { form } = await api('GET', '/api/forms/founder-meeting');
      const lead = form.intro.split('\n')[0].trim();
      const ways = form.fields.find((field) => field.key === 'method')?.options ?? [];
      if (ways.length !== 2) throw new StepFailed(`the form offers ${ways.length} ways to meet, not two`);
      const noWays = (nodes) => !ways.some((way) => has(nodes, way, pkg));
      link('founder');
      const top = await waitFor(`«${form.title}» and «${lead}» as drawn text`, (nodes) => (written(nodes, form.title, pkg) && written(nodes, lead, pkg) ? `«${form.title}» ${size(written(nodes, form.title, pkg))}, «${lead}» ${size(written(nodes, lead, pkg))}` : null), 60);
      const drawn = (nodes) => (ways.every((way) => written(nodes, way, pkg)) ? ways.map((way) => `«${way}» ${size(written(nodes, way, pkg))}`).join(', ') : null);
      const buttons = await scrollTo(`both buttons («${ways.join('» / «')}») as drawn text`, drawn, 5);
      tap(written(buttons.nodes, ways[1], pkg));
      const thanks = form.successText.split('.')[0];
      await waitFor(`«${thanks}» without the two buttons`, (nodes) => has(nodes, thanks, pkg) && noWays(nodes), 40);
      // The request as the management sees it.
      state.token ||= await adminToken(stamp, config.testCode);
      const requests = (await api('GET', '/api/admin/forms', null, state.token)).submissions.filter((entry) => entry.formKey === 'founder-meeting');
      const row = requests.find((entry) => String(entry.phone).replace(/\D/g, '').endsWith(phone.replace(/^0/, '')) && JSON.stringify(entry.answers).includes(ways[1]));
      if (!row) throw new StepFailed(`the dashboard lists no founder-meeting request of ${phone} with «${ways[1]}»: ${JSON.stringify(requests.map((entry) => [entry.name, entry.phone, entry.answers])).slice(0, 300)}`);
      // A second visit, from a stopped app.
      shell('am', 'force-stop', pkg);
      link('founder');
      await waitFor(`«${lead}» after the restart`, (nodes) => written(nodes, lead, pkg), 120);
      const again = await scrollTo(`«${ar['founder.waiting']}» without the two buttons`, (nodes) => has(nodes, ar['founder.waiting'], pkg) && noWays(nodes), 6);
      return `page drawn (${top.found}; ${buttons.found}); tap «${ways[1]}» → «${thanks}», no buttons; dashboard row of ${row.name} ${row.phone}: ${JSON.stringify(row.answers)}; after a restart: ${shown(again.nodes, pkg).slice(0, 260)}`;
    },
    ['2'],
  );

  // M292: a video plays inside its own page, never on the «المشاهدة» screen (route /watch).
  await step(
    '7 videos play in their page',
    async () => {
      const { form } = await api('GET', '/api/forms/founder-meeting');
      if (!form.video) throw new StepFailed('the founder form carries no video');
      const lead = form.intro.split('\n')[0].trim();
      // «Played» is judged by Android itself: a sound player of this app in the state `started`.
      const uid = shell('dumpsys', 'package', pkg).match(/\b(?:appId|userId|uid)=(\d+)/)?.[1] ?? '';
      const sound = () => new RegExp(`u/pid:${uid}/\\d+[^\\n]*state:started`).test(shell('dumpsys', 'audio'));
      // The emulator plays through the PC's speakers: the check is silent and puts the volume back.
      const volume = shell('cmd', 'media_session', 'volume', '--stream', '3', '--get').match(/volume is (\d+)/)?.[1];
      shell('cmd', 'media_session', 'volume', '--stream', '3', '--set', '0');

      /** Taps the video box (its accessibility label is `label`) and says what then stands in its place. */
      const playIn = async (where, label, stayed) => {
        const box = (nodes) => nodes.find((node) => node.pkg === pkg && node.desc === clean(label) && node.w >= 500 && node.h >= 250);
        const thumbnail = await scrollTo(`the video box of ${where}`, box, 5);
        // The sound of a video started earlier must be over, or it would be taken for this one.
        for (let wait = 0; wait < 15 && sound(); wait += 1) await sleep(1000);
        if (sound()) throw new StepFailed(`${where}: a sound of the app was still playing before the tap, so «played» could not be judged`);
        tap(thumbnail.found);
        let verdict = '';
        let seen = null;
        const until = Date.now() + 45_000;
        while (Date.now() < until) {
          await sleep(1500);
          if (!verdict && sound()) verdict = 'PLAYED (a sound player of the app started)';
          const nodes = readScreen();
          if (!nodes) continue;
          seen = nodes;
          const crash = crashOn(nodes);
          if (crash) throw new StepFailed(`${where}: crash screen («${crash}»): ${shown(nodes)}`);
          if (!stayed(nodes)) throw new StepFailed(`${where}: the tap left the page${has(nodes, ar['nav.watch'], pkg) ? ` for the «${ar['nav.watch']}» screen` : ''}: ${shown(nodes, pkg)}`);
          if (!verdict && has(nodes, ar['watch.failed'], pkg)) verdict = `ERROR BOX IN PLACE («${ar['watch.failed']}»)`;
          if (verdict) break;
        }
        if (!seen) throw new StepFailed(`${where}: the screen could not be read after the tap${verdict ? ` (${verdict})` : ''}`);
        const player = seen.some((node) => node.pkg === pkg && node.cls === 'android.webkit.WebView');
        if (!player && box(seen)) throw new StepFailed(`${where}: the thumbnail is still there, no player took its place: ${shown(seen, pkg)}`);
        return `${verdict || 'A PLAYER IN PLACE, playing not confirmed (no sound in 45s)'}, the page stayed${player ? ', a web player sits in the box' : ''}`;
      };

      try {
        shell('am', 'force-stop', pkg);
        link('founder');
        await waitFor(`«${lead}»`, (nodes) => written(nodes, lead, pkg), 120);
        const onFounder = await playIn('the founder page', form.title, (nodes) => Boolean(written(nodes, lead, pkg)));

        state.token ||= await adminToken(stamp, config.testCode);
        const title = `رسالة فيديو لفحص ما قبل البناء ${stamp}`;
        const made = await api('POST', '/api/admin/posts', { title, body: 'رسالة تحمل فيديو، من فحص ما قبل البناء.', video: `https://www.youtube.com/watch?v=${form.video}`, status: 'published', audience: { type: 'persona', persona: 'investor' } }, state.token);
        if (!made.post.youtubeId) throw new StepFailed(`the published message carries no YouTube video: ${JSON.stringify(made.post).slice(0, 200)}`);
        link(`posts/${made.post.id}`);
        const inPost = (nodes) => has(nodes, ar['nav.post'], pkg) && has(nodes, title, pkg);
        await waitFor(`the message «${title}»`, inPost, 90);
        const onPost = await playIn(`the message «${title}»`, title, inPost);
        return `founder page: ${onFounder}, «${lead}» still drawn · message «${title}»: ${onPost}, its title still drawn under «${ar['nav.post']}»`;
      } finally {
        if (volume) shell('cmd', 'media_session', 'volume', '--stream', '3', '--set', volume);
      }
    },
    ['2'],
  );

  // ---- Steps 8–10 (2026-11-30): the member screens of M294, M295, M299, M301 and M305. They stand on the account of
  // step 2, to which the check gives a membership through the dashboard API, and on ONE helper member it registers
  // itself. A run therefore makes four accounts; the API takes six sign-ups per 15 minutes, so a second run right
  // after the first needs the API restarted. ----
  const hideKeyboard = async () => {
    if (!shell('dumpsys', 'input_method').includes('mInputShown=true')) return;
    shell('input', 'keyevent', '4');
    await sleep(900);
  };
  const fieldsOn = (nodes) => nodes.filter((node) => node.pkg === pkg && node.cls.endsWith('EditText')).sort((a, b) => a.top - b.top);
  /** Scrolls to the node `test` gives, then lifts it clear of the tab bar and the development banner before a tap. */
  const reach = async (what, test, swipes = 8) => {
    let hit = await scrollTo(what, test, swipes);
    if (hit.found.y > 1950) {
      shell('input', 'swipe', '540', '1500', '540', '1050', '350');
      await sleep(900);
      hit = await waitFor(what, test, 20);
    }
    return hit;
  };
  const digits = phone.replace(/^0/, '');
  const endsWithNumber = (value) => String(value ?? '').replace(/\D/g, '').endsWith(digits);

  /** One time per run: a 20-day membership for the account of step 2 (inside the recap's last 30 days) and the helper member. */
  const memberStage = () =>
    (state.stage ||= (async () => {
      state.token ||= await adminToken(stamp, config.testCode);
      const listed = await api('GET', `/api/admin/accounts?q=${phone}`, null, state.token);
      const mine = (listed.items ?? []).find((item) => endsWithNumber(item.phone));
      if (!mine) throw new StepFailed(`the dashboard lists no account with the number ${phone}`);
      await api('POST', `/api/admin/accounts/${mine.id}/grant`, { action: 'activate', days: 20, confirm: true }, state.token);
      const helper = { name: 'خالد العتيبي', country: 'sa', phone: `05529${stamp}`, email: `smoke.b.${stamp}@gmail.com`, password: `Smoke-${stamp}-${Math.random().toString(36).slice(2, 10)}`, persona: 'investor', jobTitle: 'مستثمر في التقنية المالية' };
      const registered = await api('POST', '/api/auth/register', helper);
      const signed = await api('POST', '/api/auth/verify', { pendingToken: registered.pendingToken, code: config.testCode });
      await api('POST', `/api/admin/accounts/${signed.me.id}/grant`, { action: 'activate', days: 365, confirm: true }, state.token);
      // M295b: a number passes at an acceptance only once it is proven on WhatsApp, so the helper proves his.
      const asked = Date.now();
      const proof = await api('POST', '/api/me/phone/confirm', {}, signed.token);
      let code = null;
      for (let turn = 0; turn < 25 && !code; turn += 1) {
        await sleep(600);
        code = whatsappCode(helper.phone, asked);
      }
      if (!code) throw new StepFailed(`no WhatsApp code was sent to the helper member ${helper.phone}`);
      await api('POST', '/api/me/phone/verify', { stepToken: proof.stepToken, code }, signed.token);
      const card = await api('PUT', '/api/directory/me', { headline: 'أبحث عن شراكات في التقنية المالية والمدفوعات', interests: [], share: { email: false } }, signed.token);
      if (!card.listed || !card.numberPasses) throw new StepFailed(`the helper's card was not listed with a passing number: ${JSON.stringify({ listed: card.listed, numberPasses: card.numberPasses })}`);
      // The app still holds the account as it was before the membership: a cold start reads it again.
      coldStart();
      await waitFor('the home after the membership was given', (nodes) => home(nodes), 120);
      return { helper: { ...helper, token: signed.token, cardToken: String(card.card?.url ?? '').split('/c/')[1] ?? '' } };
    })());

  // M295 + M295b: «بطاقتي» → the list → a card → «طلب تعارف» → the accept dialog → both sides → the QR link.
  // M308: the member's home draws the directory tile; every request waits for the team, and the check approves
  // each one through the dashboard API before its member can see it. A card is the name and the category until
  // the introduction is accepted: the other member's job must not be drawn before it and must be drawn after.
  await step(
    '8 members directory and introduction',
    async () => {
      const { helper } = await memberStage();
      const D = (key) => ar[`directory.${key}`];
      const notes = [];
      /** The dashboard's row of a request that waits for the team's decision. */
      const teamRow = async (what, test) => {
        const row = ((await api('GET', '/api/admin/directory', null, state.token)).requests ?? []).find((entry) => entry.review === 'waiting' && test(entry));
        if (!row) throw new StepFailed(`the dashboard lists no request waiting for the team: ${what}`);
        return row;
      };
      // The member's home: the two picture tiles side by side, «دليل الأعضاء» beside «لقاء مع المؤسس».
      const tile = await scrollTo(`the home tile «${D('title')}» beside «${ar['founder.title']}»`, (nodes) => (written(nodes, ar['founder.title'], pkg) ? written(nodes, D('title'), pkg) : null), 10);
      link('directory/me');
      // M308: the page opens on the show / hide switch and its explanation; the form sits under them.
      await waitFor(`«${D('me.title')}» with its switch «${D('visible.title')}»`, (nodes) => written(nodes, D('visible.title'), pkg), 90);
      const form = await reach(`the form of «${D('me.title')}»`, (nodes) => (has(nodes, D('me.headline'), pkg) ? fieldsOn(nodes)[0] : null), 12);
      tap(form.found);
      await sleep(1500);
      const line = await typeName('أبحث عن فرص شراكة في المشاريع الناشئة', 'Looking for new partnerships', notes);
      await hideKeyboard();
      // The sentence about the number must be in sight above the button, never behind a tap (M295b).
      const save = await reach(`«${D('me.numberNote')}» above «${D('me.save')}»`, (nodes) => (written(nodes, D('me.numberNote'), pkg) ? written(nodes, D('me.update'), pkg) || written(nodes, D('me.save'), pkg) : null), 12);
      const note = written(save.nodes, D('me.numberNote'), pkg);
      tap(save.found);
      await sleep(3000);
      link('directory/me');
      // M315: the page is longer (the notice, the picture row) and keeps its place after a save: back to its top first.
      for (let swipe = 0; swipe < 6; swipe += 1) shell('input', 'swipe', '540', '700', '540', '1900', '250');
      await sleep(1200);
      const qr = await reach(`the saved card with its QR («${D('qr.label')}»)`, (nodes) => nodes.find((node) => node.pkg === pkg && node.desc === clean(D('qr.label')) && node.w >= 300 && node.h >= 300), 12);

      link('directory');
      // M315: the list is a picture grid under the notice, so the name may sit below the first screen.
      const row = await reach(`«${helper.name}» in the list`, (nodes) => written(nodes, helper.name, pkg), 12);
      tap(row.found);
      const ask = await waitFor(`his card with «${D('ask.numberNote')}» and «${D('card.ask')}»`, (nodes) => (written(nodes, D('ask.numberNote'), pkg) && written(nodes, helper.name, pkg) ? written(nodes, D('card.ask'), pkg) : null), 40);
      // M308: before an accepted introduction the card is the name and the category — never the job.
      if (has(ask.nodes, helper.jobTitle, pkg)) throw new StepFailed(`the card of «${helper.name}» shows his job «${helper.jobTitle}» before any introduction: ${shown(ask.nodes, pkg)}`);
      tap(ask.found);
      // M352: the business-only pledge stands between the tap and the request; its one button sends it.
      const pledge = await waitFor(`«${D('pledge.title')}» with «${D('pledge.confirm')}»`, (nodes) => (has(nodes, D('pledge.title'), pkg) ? written(nodes, D('pledge.confirm'), pkg) : null), 20);
      tap(pledge.found);
      await waitFor(`«${D('ask.done')}»`, (nodes) => has(nodes, D('ask.done'), pkg), 30);

      // M308: the request waits for the team. Until the dashboard approves it the listed member has nothing.
      const early = (await api('GET', '/api/directory/requests', null, helper.token)).incoming;
      if (early.length) throw new StepFailed(`the request reached the other member before the team approved it: ${JSON.stringify(early).slice(0, 200)}`);
      const first = await teamRow(`the one sent from the app to «${helper.name}»`, (entry) => entry.toName === helper.name);
      await api('POST', `/api/admin/directory/requests/${first.id}/approve`, {}, state.token);

      // The helper declines without a word and then asks himself: the declined request must still read «بانتظار الرد».
      const sent = (await api('GET', '/api/directory/requests', null, helper.token)).incoming.find((request) => request.state === 'pending');
      if (!sent) throw new StepFailed('the request sent from the app did not reach the other member');
      await api('POST', `/api/directory/requests/${sent.id}/decline`, {}, helper.token);
      const word = `طلب فحص ${stamp}`;
      await api('POST', '/api/directory/requests', { to: sent.member.id, note: word, share: { email: false } }, helper.token);
      link('directory/requests');
      const waiting = (nodes) => nodes.filter((node) => node.pkg === pkg && node.text === clean(D('requests.pending'))).length;
      // M308: while the helper's request waits for the team, this member's page shows nothing of it.
      await waitFor(`«${D('requests.title')}» with the own request alone, before the team approves «${word}»`, (nodes) => waiting(nodes) >= 1 && !has(nodes, word, pkg) && !written(nodes, D('requests.accept'), pkg), 60);
      const opened = Date.now();
      const second = await teamRow(`the one «${helper.name}» sent with «${word}»`, (entry) => entry.fromName === helper.name && entry.note === word);
      await api('POST', `/api/admin/directory/requests/${second.id}/approve`, {}, state.token);
      // The page keeps its copy for 15 seconds: it is opened again once that copy is old.
      await sleep(Math.max(0, 16_500 - (Date.now() - opened)));
      link('directory/requests');
      const inbox = await waitFor(`his request «${word}» with «${D('requests.accept')}», and the declined one still «${D('requests.pending')}»`, (nodes) => (has(nodes, word, pkg) && waiting(nodes) >= 2 ? written(nodes, D('requests.accept'), pkg) : null), 60);
      tap(inbox.found);
      const passes = D('requests.acceptPasses').replace('{name}', helper.name).replace('{what}', D('share.yourWhatsapp'));
      // M352: the accept dialog also carries the business-only notice (its first sentence is enough to find it).
      const notice = D('requests.acceptNotice').split('\n')[0];
      const dialog = await waitFor(`the dialog «${D('requests.acceptTitle')}» saying «${passes}» and «${notice}»`, (nodes) => (has(nodes, D('requests.acceptTitle'), pkg) && has(nodes, passes, pkg) && has(nodes, notice, pkg) ? nodes.find((node) => node.pkg === pkg && node.cls.endsWith('TextView') && node.text === clean(D('requests.accept'))) : null), 30);
      tap(dialog.found);
      const after = await waitFor(`«${D('requests.accepted')}» with «${D('requests.whatsapp')}»`, (nodes) => (has(nodes, D('requests.accepted'), pkg) && waiting(nodes) >= 1 ? written(nodes, D('requests.whatsapp'), pkg) : null), 40);
      // The other side as the server tells it to the helper: accepted, this account's number, and no e-mail (nobody ticked it).
      const his = (await api('GET', '/api/directory/requests', null, helper.token)).outgoing.find((request) => request.state === 'accepted');
      if (!his || !endsWithNumber(his.contact?.whatsapp)) throw new StepFailed(`the helper was not given this account's number after the acceptance: ${JSON.stringify(his?.contact ?? null)}`);
      if (his.contact.email) throw new StepFailed('an e-mail passed though nobody ticked it');

      link(`directory/card/${helper.cardToken}`);
      // M327: he asked this account and it accepted, so his card is now the page «ملف صاحب الطلب» — his name, his job
      // and «تم القبول» on the hero, and lower on the page «تم قبول التواصل بينكما.» above «مراسلة على واتساب».
      await waitFor(`his page «${D('profile.title')}» by its QR link with «${D('requests.accepted')}» and his job «${helper.jobTitle}»`, (nodes) => (has(nodes, D('profile.title'), pkg) && has(nodes, helper.name, pkg) && has(nodes, helper.jobTitle, pkg) ? written(nodes, D('requests.accepted'), pkg) : null), 40);
      await reach(`«${D('card.accepted')}» above «${D('requests.whatsapp')}» on his page`, (nodes) => (has(nodes, D('card.accepted'), pkg) ? written(nodes, D('requests.whatsapp'), pkg) : null), 12);
      return `home tile «${D('title')}» ${size(tile.found)} · «بطاقتي»: line «${line}», «${D('me.numberNote')}» ${size(note)} in sight above «${D('me.save')}», saved → QR ${size(qr.found)} · list → «${helper.name}» → «${D('card.ask')}» → «${D('ask.done')}» · team gate: nothing reached the member until the dashboard approved, both ways · silent decline: still «${D('requests.pending')}» · dialog «${passes}» → «${D('requests.accepted')}» + «${D('requests.whatsapp')}» ${size(after.found)}; the helper received ${his.contact.whatsapp} and no e-mail · name and category only before the introduction, the job «${helper.jobTitle}» after it · QR link → «${D('profile.title')}» with «${D('card.accepted')}» and «${D('requests.whatsapp')}»${notes.length ? ` [${notes.join('; ')}]` : ''}`;
    },
    ['2'],
  );

  // M294 + M301: a full event's waiting list, the member's own cancel of a no-fee seat, a guest and the guest's ticket.
  await step(
    '9 waiting list, own cancel, guest ticket',
    async () => {
      const { helper } = await memberStage();
      const A = (key) => ar[`agenda.${key}`];
      const notes = [];
      const day = (ahead) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
      const make = async (title, seats, ahead) => {
        const { event } = await api('POST', '/api/admin/agenda', { title: `${title} ${stamp}`, blurb: 'فعالية من فحص ما قبل البناء.', date: day(ahead), time: '19:00', endTime: '21:00', place: 'مقر النادي بالرياض', mode: 'hq', feeSar: 0, seats, open: true }, state.token);
        state.events.push(event.id);
        return event;
      };
      const sheet = async (id) => api('GET', `/api/admin/agenda/${id}/registrations`, null, state.token);
      const full = await make('ملتقى فحص قائمة الانتظار', 1, 6);
      const open = await make('لقاء فحص دعوة الضيف', 0, 8);
      await api('POST', `/api/agenda/${full.id}/register`, { attendance: 'hq' }, helper.token);

      link(`agenda/${full.id}`);
      const join = await waitFor(`«${A('full')}» with «${A('joinWaitlist')}»`, (nodes) => (has(nodes, full.title, pkg) && has(nodes, A('full'), pkg) ? written(nodes, A('joinWaitlist'), pkg) : null), 90);
      tap(join.found);
      const place = A('waiting').replace('{place}', '1');
      await waitFor(`«${place}» with «${A('leaveWaitlist')}»`, (nodes) => has(nodes, place, pkg) && written(nodes, A('leaveWaitlist'), pkg), 40);
      const line = (await sheet(full.id)).waitlist ?? [];
      if (!line.some((entry) => endsWithNumber(entry.phone))) throw new StepFailed(`the dashboard's waiting list of the full event does not hold ${phone}: ${JSON.stringify(line).slice(0, 200)}`);

      link(`agenda/${open.id}`);
      const booked = (nodes) => (has(nodes, A('confirmed'), pkg) && written(nodes, A('guestInvite'), pkg) ? written(nodes, A('cancelBooking'), pkg) : null);
      const book = async () => {
        const button = await waitFor(`«${A('confirmAttendance')}» on «${open.title}»`, (nodes) => (has(nodes, open.title, pkg) ? written(nodes, A('confirmAttendance'), pkg) : null), 90);
        tap(button.found);
        return await waitFor(`«${A('confirmed')}» with «${A('guestInvite')}» and «${A('cancelBooking')}»`, booked, 40);
      };
      const seat = await book();
      // His own cancel of a seat he paid nothing for: Android's own dialog, then the sentence and the booking button again.
      tap(seat.found);
      const sure = await waitFor(`the question «${A('cancelConfirm')}»`, (nodes) => (has(nodes, A('cancelConfirm')) ? nodes.find((node) => node.cls.endsWith('Button') && node.text === clean(A('cancelBooking'))) : null), 30);
      tap(sure.found);
      await waitFor(`«${A('cancelDone')}»`, (nodes) => has(nodes, A('cancelDone'), pkg) && written(nodes, A('confirmAttendance'), pkg), 40);
      const gone = (await sheet(open.id)).cancelled ?? [];
      if (!gone.some((entry) => endsWithNumber(entry.phone) && entry.cancelledBy === 'member')) throw new StepFailed(`the dashboard does not list the member's own cancel: ${JSON.stringify(gone).slice(0, 200)}`);

      // Booked again, then a guest: the request, the team's approval through the dashboard API, the guest's ticket.
      const again = await book();
      tap(written(again.nodes, A('guestInvite'), pkg));
      // M365-12: «أضف إلى التقويم» sits above the guest form now, so its send button can be below the fold — the two fields
      // are the form; the button is reached by scrolling further down.
      const form = await waitFor('the guest form', (nodes) => (fieldsOn(nodes).length >= 2 ? fieldsOn(nodes)[0] : null), 30);
      tap(form.found);
      await sleep(1500);
      const guest = await typeName('ماجد الحربي', 'Majed Alharbi', notes);
      await hideKeyboard();
      const mobile = await waitFor('the guest mobile field', (nodes) => fieldsOn(nodes)[1], 20);
      tap(mobile.found);
      await sleep(1200);
      typeLatin('0556677889');
      await sleep(700);
      await hideKeyboard();
      const send = await reach(`«${A('guestSend')}»`, (nodes) => written(nodes, A('guestSend'), pkg), 4);
      tap(send.found);
      const pending = A('guestPending').replace('{name}', guest);
      await waitFor(`«${pending}»`, (nodes) => has(nodes, pending, pkg), 40);
      const asked = ((await sheet(open.id)).guests ?? []).find((entry) => endsWithNumber(entry.hostPhone) && entry.state === 'pending');
      if (!asked) throw new StepFailed('the dashboard lists no pending guest request of this account');
      await api('POST', `/api/admin/agenda/${open.id}/guests/${asked.id}/decision`, { approve: true }, state.token);
      // The page keeps its copy for some seconds: it is opened again until it tells the approval.
      const approved = A('guestApproved').replace('{name}', guest);
      let ticket = null;
      for (let turn = 0; turn < 8 && !ticket; turn += 1) {
        link(`agenda/${open.id}`);
        ticket = await waitFor(`«${approved}» with «${A('guestTicket')}»`, (nodes) => (has(nodes, approved, pkg) ? written(nodes, A('guestTicket'), pkg) : null), 9).catch((error) => {
          if (!(error instanceof StepFailed) || error.message.includes('crash screen')) throw error;
          return null;
        });
      }
      if (!ticket) throw new StepFailed(`«${approved}» did not appear on the event page within 70s of the approval. On screen: ${shown(readScreen() ?? [], pkg)}`);
      tap(ticket.found);
      const code = await waitFor(`the guest's ticket («${ar['ticket.guestKind']}», «${guest}», its barcode)`, (nodes) => (has(nodes, ar['ticket.guestKind'], pkg) && has(nodes, guest, pkg) && has(nodes, ar['ticket.guestOf'], pkg) ? nodes.find((node) => node.pkg === pkg && node.desc === clean(ar['ticket.qr']) && node.w >= 300) : null), 40);
      return `full event → «${A('joinWaitlist')}» → «${place}», on the dashboard's list too · «${open.title}»: «${A('confirmed')}» → «${A('cancelBooking')}» → «${A('cancelDone')}» (dashboard: cancelled by the member) → booked again → guest «${guest}» → «${pending}» → approved through the dashboard API → «${approved}» → «${ar['ticket.guestKind']}» with its barcode ${size(code.found)}${notes.length ? ` [${notes.join('; ')}]` : ''}`;
    },
    ['2'],
  );

  // M299 + M305: «حصاد عضويتك» inside the last 30 days, the year page's own sentence for a young membership, the door on the membership page.
  await step(
    '10 membership recap',
    async () => {
      const { helper } = await memberStage();
      const R = (key) => ar[`membership.recap.${key}`];
      link('recap');
      const ends = R('endsOn').split('{date}')[0].trim();
      const top = await waitFor(`«${R('title')}» with «${R('lead')}» and «${ends} …»`, (nodes) => (written(nodes, R('lead'), pkg) ? nodes.find((node) => node.pkg === pkg && node.text.startsWith(ends) && node.w >= 60) : null), 90);
      // Each line is a number beside its words; a zero is never drawn, so an account with nothing reads the empty sentence.
      const told = (nodes) =>
        ['meetups', 'hqVisits', 'hqHours', 'partnerships', 'projects', 'services', 'days'].flatMap((key) => {
          const words = written(nodes, R(`line.${key}`), pkg);
          const number = words ? nodes.find((node) => node.pkg === pkg && /^[\d,]+$/.test(node.text) && Math.abs(node.y - words.y) < 60) : null;
          return number ? [`${number.text} ${words.text}`] : [];
        });
      const lines = told(top.nodes);
      if (!lines.length && !has(top.nodes, R('empty'), pkg)) throw new StepFailed(`the recap shows neither a number nor «${R('empty')}»: ${shown(top.nodes, pkg)}`);
      // Step 9 left ONE confirmed seat (booked, cancelled, booked again): the recap must count exactly that.
      const seats = `1 ${clean(R('line.meetups'))}`;
      if (passed.has('9') && !lines.includes(seats)) throw new StepFailed(`the recap does not tell «${seats}» after step 9's confirmed seat: ${lines.join(' · ') || R('empty')}`);
      const renew = await scrollTo(`«${R('renew')}» under the recap`, (nodes) => written(nodes, R('renew'), pkg), 5);

      link('recap?view=year');
      const young = ar['membership.year.unavailable'];
      await waitFor(`«${young}»`, (nodes) => written(nodes, young, pkg), 60);

      link('membership');
      const left = ar['membership.daysLeft'].split('{days}')[0].trim();
      const page = await waitFor(`the membership page with «${left} …» and the door «${R('title')}»`, (nodes) => (has(nodes, R('door'), pkg) ? nodes.find((node) => node.pkg === pkg && node.text.startsWith(left)) : null), 90);
      // The renewal card needs the store's own key and offer: the mock API serves no key, so what it serves is told, not judged.
      const store = await api('GET', '/api/membership/store', null, helper.token).catch(() => null);
      return `recap: «${top.found.text}», ${lines.length ? lines.join(' · ') : `«${R('empty')}»`}, «${R('renew')}» ${size(renew.found)} · year page for a 20-day membership: «${young}» · membership page: «${page.found.text}» with the door «${R('door')}» · RENEWAL CARD NOT COVERED (${store?.apiKeys?.android ? 'the store itself does not answer on the emulator' : 'this API serves no store key, so the app draws no store card for an active member'})`;
    },
    ['2'],
  );

  // Step 9's two events leave with the run, whatever happened: left in the API they would raise the home's event
  // notice over the next run's screens, and step 10 has read its recap by now.
  for (const id of state.events) await api('DELETE', `/api/admin/agenda/${id}`, {}, state.token).catch(() => null);
  if (clipboardBefore) hostClipboard(clipboardBefore);
  if (closedPopups.length) console.log(`NOTE     popups closed on the way: ${closedPopups.map((title) => `«${title}»`).join(', ')}`);
  const skipped = results.filter((result) => result.verdict === 'SKIPPED').length;
  const failed = results.filter((result) => result.verdict !== 'PASS').length;
  console.log(`${skipped && failed === skipped ? 'PARTIAL RUN, NOT A PASS (SMOKE_STEPS)' : failed ? 'SMOKE CHECK FAILED' : 'SMOKE CHECK PASSED'} — ${results.map((result) => `${result.name.split(' ')[0]}:${result.verdict}`).join('  ')} — ${Math.round((Date.now() - started) / 1000)}s`);
  return failed ? 1 : 0;
}

function fail(message) {
  console.log(`FAIL     setup — ${message}`);
  return 1;
}
function fail2(message) {
  throw new StepFailed(message);
}

// Last, so everything above exists: this file is either the check itself or the stand-in loaded inside the API.
if (!IS_MAIN) {
  if (process.env.SMOKE_WA_STANDIN === '1') installWhatsappStandIn();
} else {
  const mode = process.argv[2];
  process.exit(mode === '--server' ? await runServer() : mode === '--dump' ? showScreen() : await runCheck());
}
