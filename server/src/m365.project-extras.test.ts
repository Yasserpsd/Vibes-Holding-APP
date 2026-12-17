import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { PRIVATE_FIELDS } from './projectsBank/mapper.js';
import { MAX_NOTE_CHARS, MAX_NOTES, NoteLimitError, NOTES_KEY_PREFIX, ProjectNotesService } from './projectsBank/notes.js';
import { isPreviewBot } from './projectsBank/shareLanding.js';
import { MemoryKV } from './store.js';

// M365-11 «مشاركة مشروع»: /go/project/<id> — phones go to their store, link-preview robots and desktops get the club
// page whose title / og tags carry the project's public name and sector ONLY (CLAUDE.md rule 4).
// M365-16 «ملاحظاتي»: a private note per member per project — no-store, never readable by another member, gone with
// the account. The feed is a fixture served to the server's own fetch.
const FEED_URL = 'https://feed.m365x.test/pb/v1/projects';
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PB_FEED_URL: FEED_URL, PB_FEED_KEY: 'm365-feed-key-not-a-real-one' });

/** One marker per field rule 4 strips (mapper `PRIVATE_FIELDS`), plus what the shared page must not show either. */
const SECRET: Record<(typeof PRIVATE_FIELDS)[number], string> = {
  whatsapp: '966500365111',
  email: 'founder365@secret-mail.test',
  website: 'https://secret-site-365.test/home',
  pitch_deck: 'https://secret-site-365.test/secret-deck-365.pdf',
};
const NOT_SHARED = ['شركة الأسرار المحدودة', 'Secrets Holding Co', 'وصف سري لا يظهر في المشاركة', 'gallery-365-secret.jpg', 'cover-365-secret.jpg'];
const SHARED = 9365;
const DIRTY = 9366;
const OTHER = 9367;
const raw = (id: number, title: string, over: Record<string, unknown> = {}) => ({
  id,
  title,
  title_en: 'Clinic Booking Platform',
  content: `<p>${NOT_SHARED[2]}: مشروع يقدّم خدمة واضحة لعملائه في السوق السعودي.</p>`,
  sector: 'الصحة والتكنولوجيا الحيوية',
  project_stage: 'فكرة',
  company_name: NOT_SHARED[0],
  company_name_en: NOT_SHARED[1],
  image: `https://cdn.secret-site-365.test/${NOT_SHARED[4]}`,
  project_gallery: [`https://cdn.secret-site-365.test/${NOT_SHARED[3]}`],
  golden: false,
  has_pitch_deck: true,
  ...Object.fromEntries(PRIVATE_FIELDS.map((field) => [field, SECRET[field]])),
  modified: '2026-12-01T10:00:00',
  ...over,
});
const feed = [raw(SHARED, 'منصة حجوزات العيادات'), raw(DIRTY, 'متجر الورد founder365@secret-mail.test 0500365111'), raw(OTHER, 'مزرعة الخضار', { sector: 'الزراعة' })];

const realFetch = globalThis.fetch;
const kv = new MemoryKV();
const hub = new MockHubClient();
let built: BuiltApp;
let app: BuiltApp['app'];
let caller = 0;

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const WHATSAPP = 'WhatsApp/2.24.25.78 A';

function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, options: { token?: string; payload?: Record<string, unknown>; ua?: string; lang?: string } = {}) {
  caller += 1;
  return app.inject({
    method,
    url,
    ...(options.payload ? { payload: options.payload } : {}),
    remoteAddress: `10.36.5.${(caller % 250) + 1}`,
    headers: { ...(options.token ? { authorization: `Bearer ${options.token}` } : {}), ...(options.ua ? { 'user-agent': options.ua } : {}), 'x-app-lang': options.lang ?? 'ar' },
  });
}

let phone = 8365100;
async function signUp(tag: string, member = true): Promise<{ token: string; id: number }> {
  phone += 1;
  const registered = await call('POST', '/api/auth/register', { payload: { name: 'سلطان العتيبي', country: 'sa', phone: `055${phone}`, email: `m365x.${tag}@gmail.com`, password: 'secret123', persona: 'investor', bio: 'حساب اختبار ملاحظات المشاريع.' } });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE } });
  assert.equal(verified.statusCode, 200, verified.body);
  const id = verified.json().me.id as number;
  const token = verified.json().token as string;
  // The mock makes every verified account an admin: a plain member is set back by hand (memory admin-delete-m216).
  if (member) {
    const contact = (hub as unknown as { state: { contacts: Map<number, { role: string }> } }).state.contacts.get(id);
    if (contact) contact.role = 'member';
    await call('GET', '/api/me?fresh=1', { token });
  }
  return { token, id };
}

before(async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(FEED_URL)) return new Response(JSON.stringify({ projects: feed }), { status: 200, headers: { 'content-type': 'application/json' } });
    return realFetch(input, init);
  }) as typeof fetch;
  built = await buildApp({ config, kv, hub });
  app = built.app;
  await built.projects.refresh();
  assert.ok(built.projects.get(SHARED), 'the fixture feed is loaded');
});

after(async () => {
  await app.close();
  globalThis.fetch = realFetch;
});

test('M365-11: a phone without the app goes to its store; robots and desktops get the club page', async () => {
  const iphone = await call('GET', `/go/project/${SHARED}`, { ua: IPHONE });
  assert.equal(iphone.statusCode, 302);
  assert.match(String(iphone.headers.location), /^https:\/\/apps\.apple\.com\//);
  const android = await call('GET', `/go/project/${SHARED}`, { ua: ANDROID });
  assert.equal(android.statusCode, 302);
  assert.match(String(android.headers.location), /^https:\/\/play\.google\.com\//);
  for (const ua of [WHATSAPP, DESKTOP, 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', 'TelegramBot (like TwitterBot)']) {
    const page = await call('GET', `/go/project/${SHARED}`, { ua });
    assert.equal(page.statusCode, 200, ua);
    assert.match(String(page.headers['content-type']), /text\/html/);
    assert.equal(page.headers['cache-control'], 'no-store', 'the answer depends on the User-Agent');
    assert.match(page.body, /<meta property="og:title" content="منصة حجوزات العيادات · Clinic Booking Platform — Investors Club">/);
    assert.match(page.body, /الصحة والتكنولوجيا الحيوية/);
    assert.match(page.body, /badge|App Store/);
  }
  // A robot on a phone (WhatsApp's own fetcher says «A» / «i», never a store) is still served the page.
  assert.ok(isPreviewBot('WhatsApp/2.24.25.78 i') && !isPreviewBot(IPHONE));
});

test('M365-11: the shared page and its preview carry none of the fields rule 4 strips, nor any other project detail', async () => {
  for (const id of [SHARED, DIRTY]) {
    const page = await call('GET', `/go/project/${id}`, { ua: WHATSAPP });
    assert.equal(page.statusCode, 200);
    for (const field of PRIVATE_FIELDS) assert.ok(!page.body.includes(SECRET[field]), `${field} must not leave (project ${id})`);
    assert.ok(!page.body.includes('secret-site-365') && !page.body.includes('0500365111') && !page.body.includes('secret-mail'), `no contact trace (project ${id})`);
    for (const marker of NOT_SHARED) assert.ok(!page.body.includes(marker), `«${marker}» stays in the app (project ${id})`);
    assert.ok(!page.body.includes('/img/pb/'), 'no project photo');
  }
  // A title that embeds a contact keeps its words, never the contact.
  const dirty = await call('GET', `/go/project/${DIRTY}`, { ua: DESKTOP });
  assert.match(dirty.body, /متجر الورد/);
  // An unknown project is the club's generic page, not an error.
  const unknown = await call('GET', '/go/project/123456789', { ua: WHATSAPP });
  assert.equal(unknown.statusCode, 200);
  assert.match(unknown.body, /Investors Club/);
  assert.ok(!unknown.body.includes('منصة حجوزات العيادات'));
});

test('M365-16: notes are private — signed-in only, no-store, member A never reads or changes B’s note', async () => {
  for (const [method, url] of [['GET', '/api/projects/notes'], ['GET', `/api/projects/${SHARED}/note`], ['PUT', `/api/projects/${SHARED}/note`], ['DELETE', `/api/projects/${SHARED}/note`]] as const) {
    const refused = await call(method, url, method === 'PUT' ? { payload: { text: 'ضيف' } } : {});
    assert.equal(refused.statusCode, 401, `${method} ${url}`);
  }
  const a = await signUp('a');
  const b = await signUp('b');
  const empty = await call('GET', `/api/projects/${SHARED}/note`, { token: a.token });
  assert.equal(empty.statusCode, 200, empty.body);
  assert.deepEqual(empty.json(), { note: null });

  const saved = await call('PUT', `/api/projects/${SHARED}/note`, { token: a.token, payload: { text: '  سرّ العضو أ: أتواصل مع المؤسس بعد الربع الأول.  \r\n\r\n\r\n\r\nسطر ثانٍ' } });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.headers['cache-control'], 'no-store', 'rule 8');
  assert.equal(saved.json().note.text, 'سرّ العضو أ: أتواصل مع المؤسس بعد الربع الأول.\n\nسطر ثانٍ');
  await call('PUT', `/api/projects/${OTHER}/note`, { token: b.token, payload: { text: 'ملاحظة العضو ب' } });

  const mine = await call('GET', `/api/projects/${SHARED}/note`, { token: a.token });
  assert.equal(mine.headers['cache-control'], 'no-store');
  assert.match(mine.json().note.text, /سرّ العضو أ/);
  assert.deepEqual((await call('GET', '/api/projects/notes', { token: a.token })).json(), { ids: [SHARED] });
  // B sees nothing of A's — not the note, not the marker.
  assert.deepEqual((await call('GET', `/api/projects/${SHARED}/note`, { token: b.token })).json(), { note: null });
  assert.deepEqual((await call('GET', '/api/projects/notes', { token: b.token })).json(), { ids: [OTHER] });
  // B's delete on the same project touches only B's (absent) note.
  await call('DELETE', `/api/projects/${SHARED}/note`, { token: b.token });
  assert.match((await call('GET', `/api/projects/${SHARED}/note`, { token: a.token })).json().note.text, /سرّ العضو أ/);
  // A's note appears in no project answer, list or brief.
  for (const url of [`/api/projects/${SHARED}`, '/api/projects?limit=50', '/api/projects?following=1', `/api/projects/${SHARED}/access`, '/api/me']) {
    const other = await call('GET', url, { token: a.token });
    assert.ok(!other.body.includes('سرّ العضو أ'), url);
  }
  // Limits: a note longer than the cap is refused; an unknown project is refused; an empty text removes the note.
  const long = await call('PUT', `/api/projects/${SHARED}/note`, { token: a.token, payload: { text: 'ن'.repeat(MAX_NOTE_CHARS + 1) } });
  assert.equal(long.statusCode, 400);
  const longEn = await call('PUT', `/api/projects/${SHARED}/note`, { token: a.token, payload: { text: 'x'.repeat(MAX_NOTE_CHARS + 1) }, lang: 'en' });
  assert.match(longEn.json().error.message, /too long/);
  assert.equal((await call('PUT', '/api/projects/123456789/note', { token: a.token, payload: { text: 'لا يوجد' } })).statusCode, 404);
  const cleared = await call('PUT', `/api/projects/${OTHER}/note`, { token: b.token, payload: { text: '   ' } });
  assert.deepEqual(cleared.json(), { note: null });
  assert.deepEqual((await call('GET', '/api/projects/notes', { token: b.token })).json(), { ids: [] });
  assert.equal(await kv.get(`${NOTES_KEY_PREFIX}${b.id}`), null, 'an emptied notebook leaves no document behind');
});

test('M365-16: a deleted account loses its notes; another member keeps theirs', async () => {
  const admin = await signUp('admin', false);
  const leaving = await signUp('leaving');
  const staying = await signUp('staying');
  await call('PUT', `/api/projects/${SHARED}/note`, { token: leaving.token, payload: { text: 'ملاحظة ستُحذف مع الحساب' } });
  await call('PUT', `/api/projects/${SHARED}/note`, { token: staying.token, payload: { text: 'ملاحظة باقية' } });
  assert.ok(await kv.get(`${NOTES_KEY_PREFIX}${leaving.id}`));

  const removed = await call('POST', `/api/admin/accounts/${leaving.id}/delete`, { token: admin.token, payload: { note: 'مخالفة شروط الاستخدام', confirm: true } });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal(await kv.get(`${NOTES_KEY_PREFIX}${leaving.id}`), null, 'the notes went with the account');
  assert.ok(!(await kv.dump()).some((row) => JSON.stringify(row.value).includes('ملاحظة ستُحذف مع الحساب')), 'no copy anywhere in the store');
  assert.match((await call('GET', `/api/projects/${SHARED}/note`, { token: staying.token })).json().note.text, /ملاحظة باقية/);
});

test('M365-16: the service caps the number of notes and forgets one member only', async () => {
  const service = new ProjectNotesService(new MemoryKV());
  await service.set(1, 10, 'أ');
  await service.set(2, 10, 'ب');
  await service.forgetContact(1);
  assert.equal(await service.get(1, 10), null);
  assert.equal((await service.get(2, 10))?.text, 'ب');
  for (let id = 1; id <= MAX_NOTES; id++) await service.set(3, id, `ملاحظة ${id}`);
  await assert.rejects(service.set(3, MAX_NOTES + 1, 'زيادة'), NoteLimitError);
  assert.equal((await service.set(3, 1, 'تعديل ملاحظة قائمة'))?.text, 'تعديل ملاحظة قائمة', 'editing an existing note is always allowed');
});
