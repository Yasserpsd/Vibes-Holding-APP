import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import Fastify from 'fastify';

import { buildApp, type BuiltApp } from './app.js';
import { RequestError } from './auth/guard.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import { LogMailer } from './mail/mailer.js';
import { BRIEF_EDITS_INDEX, BriefService, briefEditKey, briefKey, storedBrief } from './projectsBank/brief.js';
import { LivePbBridge, OffPbBridge } from './projectsBank/bridge.js';
import { SNAPSHOT_KEY } from './projectsBank/service.js';
import type { PublicProject } from './projectsBank/types.js';
import { MemoryKV } from './store.js';

// M340 «بنك المشاريع» in the dashboard: every project listed, edited, trashed, restored and deleted through the
// Projects Bank bridge (plugin 39.10), and the management's wording of the adviser's brief that survives a regeneration.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'admin@vcmem.com' });

/** The mock hub makes every verified account an admin; chosen ids become plain members here. */
class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  readonly members = new Set<number>();
  private readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    if (contact && this.members.has(contact.id)) return { ...response, contact: { ...contact, is_admin: 0, role: 'member' } };
    return response;
  }
}

function project(id: number, title: string, extra: Partial<PublicProject> = {}): PublicProject {
  return {
    id,
    number: String(100 + id),
    slug: `p-${id}`,
    title,
    titleEn: null,
    companyName: `شركة ${id}`,
    companyNameEn: null,
    founderName: null,
    founderNameEn: null,
    excerpt: 'منصة تربط المطاعم بالمورّدين وتدير الطلبات اليومية.',
    excerptEn: null,
    details: 'منصة تربط المطاعم بالمورّدين وتدير الطلبات اليومية وتتابع التوريد.',
    detailsEn: null,
    image: null,
    gallery: [],
    sector: { slug: 'food', name: 'الغذاء والمشروبات' },
    stage: { slug: 'launch', name: 'الإطلاق' },
    isGolden: false,
    featuredOrder: null,
    goldenPartnerUrl: null,
    hasPitchDeck: true,
    contactRule: null,
    viewsCount: id * 10,
    modifiedAt: `2026-01-0${id}T00:00:00.000Z`,
    ...extra,
  };
}

const hub = new LeveledHub();
const kv = new MemoryKV();
let built: BuiltApp;
let app: BuiltApp['app'];
let adminToken = '';
let memberToken = '';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload: Record<string, unknown> | undefined, token?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), headers: bearer(token) });

async function signUp(email: string, phone: string): Promise<{ token: string; id: number }> {
  const registered = await send('POST', '/api/auth/register', { name: 'حساب إدارة', country: 'sa', phone, email, password: 'secret123', persona: 'investor', bio: 'حساب اختبار بنك المشاريع.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

before(async () => {
  await kv.set(SNAPSHOT_KEY, {
    projects: [project(1, 'سفرة للتوريد'), project(2, 'منصة عقار', { sector: { slug: 'realestate', name: 'العقار' }, stage: { slug: 'idea', name: 'الفكرة' }, isGolden: true }), project(3, 'مطبخ سحابي')],
    fetchedAt: new Date().toISOString(),
  });
  built = await buildApp({ config, kv, hub, mailer: new LogMailer() });
  app = built.app;
  await built.projects.start();
  adminToken = (await signUp('m339.admin@gmail.com', '0558619971')).token;
  const member = await signUp('m339.member@gmail.com', '0558619972');
  memberToken = member.token;
  hub.members.add(member.id);
  await get('/api/me?fresh=1', memberToken);
});

after(async () => {
  await app.close();
});

test('the section is for the Admin level only, and its answers are never stored', async () => {
  const calls: [('GET' | 'PUT' | 'POST' | 'DELETE'), string, Record<string, unknown> | undefined][] = [
    ['GET', '/api/admin/projects', undefined],
    ['GET', '/api/admin/projects/1', undefined],
    ['PUT', '/api/admin/projects/1', { title: 'اسم آخر' }],
    ['POST', '/api/admin/projects/1/trash', undefined],
    ['POST', '/api/admin/projects/1/restore', undefined],
    ['DELETE', '/api/admin/projects/1', undefined],
    ['GET', '/api/admin/projects/1/brief', undefined],
    ['PUT', '/api/admin/projects/1/brief', { lang: 'ar', strengths: ['نقطة قوة مكتوبة'] }],
  ];
  for (const [method, url, payload] of calls) {
    const anonymous = method === 'GET' ? await get(url) : await send(method, url, payload);
    assert.equal(anonymous.statusCode, 401, `${method} ${url}`);
    const member = method === 'GET' ? await get(url, memberToken) : await send(method, url, payload, memberToken);
    assert.equal(member.statusCode, 403, `${method} ${url}`);
  }
  assert.equal((await get('/api/admin/projects/1')).headers['cache-control'], 'no-store');
  assert.equal((await get('/api/admin/projects', adminToken)).headers['cache-control'], 'no-store');
  // Nothing was changed by the refused calls.
  assert.equal((await get('/api/admin/projects/1', adminToken)).json().project.title, 'سفرة للتوريد');
});

test('every project is listed with search, sector, stage, golden and state filters; the list carries no founder contact', async () => {
  const all = await get('/api/admin/projects', adminToken);
  assert.equal(all.statusCode, 200, all.body);
  const page = all.json();
  assert.deepEqual([page.total, page.counts, page.items.map((row: { id: number }) => row.id)], [3, { publish: 3, hidden: 0, trash: 0 }, [3, 2, 1]]);
  assert.deepEqual(page.items[0], { id: 3, state: 'publish', number: '103', title: 'مطبخ سحابي', titleEn: '', company: 'شركة 3', sectors: [{ slug: 'food', name: 'الغذاء والمشروبات' }], stages: [{ slug: 'launch', name: 'الإطلاق' }], golden: false, featuredOrder: 0, hasPitch: true, views: 30, image: null, url: 'https://example.com/projects/3', modifiedAt: '2026-01-03T00:00:00.000Z', inApp: true, briefEdited: false });
  assert.deepEqual(page.sectors.map((term: { slug: string; count: number }) => [term.slug, term.count]), [['food', 2], ['realestate', 1]]);
  assert.ok(!/whatsapp|founder\d|@example\.com|pitch\//.test(all.body), 'no contact data in the list');

  const ids = async (query: string): Promise<number[]> => (await get(`/api/admin/projects?${query}`, adminToken)).json().items.map((row: { id: number }) => row.id);
  assert.deepEqual(await ids('q=عقار'), [2]);
  assert.deepEqual(await ids('q=102'), [2]);
  assert.deepEqual(await ids('q=%D8%B4%D8%B1%D9%83%D9%87 3'), [3], 'the company name, typed without the dots of ة');
  assert.deepEqual(await ids('sector=food'), [3, 1]);
  assert.deepEqual(await ids('stage=idea'), [2]);
  assert.deepEqual(await ids('golden=1'), [2]);
  assert.deepEqual(await ids('sort=views&limit=2'), [3, 2]);
  assert.deepEqual(await ids('sort=number&page=2&limit=2'), [1]);
  assert.deepEqual(await ids('state=trash'), []);
  assert.equal((await get('/api/admin/projects?state=nope', adminToken)).statusCode, 400);
});

test('one project is read with the founder contact for the Admin, and that contact never reaches an app route (rule 4)', async () => {
  const one = (await get('/api/admin/projects/1', adminToken)).json();
  assert.deepEqual([one.project.email, one.project.website, one.project.pitch.name, one.project.founderName], ['founder1@example.com', 'https://example.com/projects/1', 'pitch-1.pdf', 'مؤسس المشروع 1']);
  assert.match(one.project.whatsapp, /^\+9665\d{8}$/);
  assert.equal((await get('/api/admin/projects/99', adminToken)).statusCode, 404);
  for (const url of ['/api/projects/1', '/api/projects', '/api/projects/1/brief']) {
    const body = (await get(url, memberToken)).body;
    assert.ok(!/founder1@example\.com|\+9665\d{8}|pitch-1\.pdf/.test(body), url);
  }
});

test('an edit changes only what was sent, and the site’s refusals come back as they are', async () => {
  const saved = await send('PUT', '/api/admin/projects/1', { title: '  سفرة — منصة التوريد ', number: '555', golden: true, sectors: ['realestate'], whatsapp: '+966500000001', email: '' }, adminToken);
  assert.equal(saved.statusCode, 200, saved.body);
  const { project: after, notice } = saved.json();
  assert.deepEqual([after.title, after.number, after.golden, after.featuredOrder, after.sectors, after.whatsapp, after.email, notice], ['سفرة — منصة التوريد', '555', true, 10, [{ slug: 'realestate', name: 'العقار' }], '+966500000001', '', null]);
  assert.deepEqual([after.company, after.website, after.stages[0].slug, after.state], ['شركة 1', 'https://example.com/projects/1', 'launch', 'publish'], 'what was not sent stays');
  assert.equal((await get('/api/admin/projects?q=555', adminToken)).json().items[0].id, 1, 'the list shows the edit at once');

  const refused: [Record<string, unknown>, number, string][] = [
    [{ title: '   ' }, 400, 'invalid'],
    [{}, 400, 'bad_request'],
    [{ titel: 'خطأ في اسم الحقل' }, 400, 'invalid'],
    [{ number: '12a' }, 400, 'invalid'],
    [{ number: '102' }, 409, 'number_taken'],
    [{ email: 'not-an-email' }, 400, 'bad_email'],
    [{ sectors: ['no-such-sector'] }, 400, 'bad_sector'],
    [{ gallery: [424242] }, 400, 'bad_gallery'],
  ];
  for (const [payload, status, code] of refused) {
    const answer = await send('PUT', '/api/admin/projects/1', payload, adminToken);
    assert.deepEqual([answer.statusCode, answer.json().error.code], [status, code], JSON.stringify(payload));
    assert.match(answer.json().error.message, /[؀-ۿ]/, 'an Arabic sentence for the dashboard');
  }
  assert.equal((await get('/api/admin/projects/1', adminToken)).json().project.number, '555');

  const hidden = await send('PUT', '/api/admin/projects/3', { published: false, removePitch: true }, adminToken);
  assert.deepEqual([hidden.json().project.state, hidden.json().project.pitch, hidden.json().project.hasPitch], ['hidden', null, false]);
  assert.deepEqual((await get('/api/admin/projects?state=hidden', adminToken)).json().items.map((row: { id: number }) => row.id), [3]);
  assert.deepEqual((await get('/api/admin/projects', adminToken)).json().counts, { publish: 2, hidden: 1, trash: 0 });
  assert.equal((await send('PUT', '/api/admin/projects/3', { published: true }, adminToken)).json().project.state, 'publish');

  const picture = `data:image/png;base64,${'iVBORw0KGgo'.padEnd(200, 'A')}`;
  const withPicture = await send('PUT', '/api/admin/projects/3', { image: picture }, adminToken);
  assert.equal(withPicture.json().project.thumbnail.url, picture);
});

test('delete: the trash first, restore from it, and for good only from the trash', async () => {
  assert.deepEqual([(await send('DELETE', '/api/admin/projects/2', undefined, adminToken)).statusCode, (await send('DELETE', '/api/admin/projects/2', undefined, adminToken)).json().error.code], [409, 'not_in_trash']);
  assert.deepEqual((await send('POST', '/api/admin/projects/2/trash', undefined, adminToken)).json(), { ok: true, state: 'trash' });
  assert.deepEqual((await get('/api/admin/projects?state=trash', adminToken)).json().items.map((row: { id: number }) => row.id), [2]);
  assert.deepEqual((await get('/api/admin/projects', adminToken)).json().counts, { publish: 2, hidden: 0, trash: 1 });
  assert.deepEqual([(await send('PUT', '/api/admin/projects/2', { title: 'تعديل في المحذوفات' }, adminToken)).statusCode, (await send('PUT', '/api/admin/projects/2', { title: 'تعديل في المحذوفات' }, adminToken)).json().error.code], [409, 'in_trash']);
  assert.deepEqual((await send('POST', '/api/admin/projects/2/restore', undefined, adminToken)).json(), { ok: true, state: 'publish', notice: null });
  assert.deepEqual((await get('/api/admin/projects', adminToken)).json().counts, { publish: 3, hidden: 0, trash: 0 });

  await send('PUT', '/api/admin/projects/2/brief', { lang: 'ar', risks: ['خطر كتبته الإدارة لهذا المشروع'] }, adminToken);
  assert.deepEqual((await kv.get<{ ids: number[] }>(BRIEF_EDITS_INDEX))?.ids, [2]);
  await send('POST', '/api/admin/projects/2/trash', undefined, adminToken);
  assert.deepEqual((await send('DELETE', '/api/admin/projects/2', undefined, adminToken)).json(), { ok: true, deleted: true });
  assert.equal((await get('/api/admin/projects/2', adminToken)).statusCode, 404);
  assert.deepEqual((await get('/api/admin/projects', adminToken)).json().counts, { publish: 2, hidden: 0, trash: 0 });
  assert.deepEqual([await kv.get(briefEditKey(2)), await kv.get(briefKey(2)), (await kv.get<{ ids: number[] }>(BRIEF_EDITS_INDEX))?.ids], [null, null, []], 'its brief and edit went with it');
  assert.equal((await send('POST', '/api/admin/projects/2/restore', undefined, adminToken)).statusCode, 404);
});

test('the management’s strengths and risks reach the app, per language, and each part goes back to automatic on its own', async () => {
  const before = (await get('/api/admin/projects/1/brief', adminToken)).json();
  assert.equal(before.available, true);
  assert.deepEqual([before.ar.edit, before.en.edit, before.ar.shown, before.ar.auto.strengths.length > 0], [null, null, before.ar.auto, true]);

  const strengths = ['فريق مؤسس بخبرة عشر سنوات في التوريد', 'عقود موقعة مع ثلاث سلاسل مطاعم'];
  const saved = await send('PUT', '/api/admin/projects/1/brief', { lang: 'ar', strengths, risks: ['اعتماد كبير على مورّد واحد'] }, adminToken);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual([saved.json().ar.shown.strengths, saved.json().ar.shown.risks, saved.json().ar.shown.summary, saved.json().ar.auto, saved.json().en.edit], [strengths, ['اعتماد كبير على مورّد واحد'], before.ar.auto.summary, before.ar.auto, null]);
  assert.match(saved.json().ar.edit.by, /حساب إدارة/);

  const inApp = (await get('/api/projects/1/brief', memberToken)).json();
  assert.deepEqual([inApp.strengths, inApp.risks, inApp.summary], [strengths, ['اعتماد كبير على مورّد واحد'], before.ar.auto.summary]);
  const english = await app.inject({ method: 'GET', url: '/api/projects/1/brief', headers: { ...bearer(memberToken), 'accept-language': 'en', 'x-app-lang': 'en' } });
  assert.notDeepEqual(english.json().strengths, strengths, 'the English brief keeps its own wording');
  assert.deepEqual((await storedBrief(kv, 1))?.strengths, strengths, 'the adviser’s context reads the edited brief too');
  assert.equal((await get('/api/admin/projects?q=555', adminToken)).json().items[0].briefEdited, true);

  // One part back to automatic, another edited: the rest is untouched.
  const next = (await send('PUT', '/api/admin/projects/1/brief', { lang: 'ar', risks: null, summary: 'منصة توريد للمطاعم تجمع الطلبات اليومية في مكان واحد.' }, adminToken)).json();
  assert.deepEqual([next.ar.shown.strengths, next.ar.shown.risks, next.ar.shown.summary], [strengths, before.ar.auto.risks, 'منصة توريد للمطاعم تجمع الطلبات اليومية في مكان واحد.']);

  // The app's rules hold for typed text: no contact data (rule 4), no promised returns; wording fixed.
  for (const [payload, pattern] of [
    [{ lang: 'ar', strengths: ['للتواصل واتساب 0551234567 مباشرة'] }, /بيانات تواصل/],
    [{ lang: 'ar', summary: 'عائد مضمون على رأس المال خلال سنة واحدة فقط.' }, /وعد/],
    [{ lang: 'ar', strengths: ['قصير'.slice(0, 2)] }, /قصير/],
    [{ lang: 'fr', strengths: ['une ligne en français'] }, /./],
  ] as const) {
    const answer = await send('PUT', '/api/admin/projects/1/brief', payload, adminToken);
    assert.equal(answer.statusCode, 400, JSON.stringify(payload));
    assert.match(answer.json().error.message, pattern);
  }
  const worded = (await send('PUT', '/api/admin/projects/1/brief', { lang: 'ar', strengths: ['اشتراك مجاني للمطاعم في أول 3-6 أشهر'] }, adminToken)).json();
  assert.deepEqual(worded.ar.shown.strengths, ['اشتراك بدون رسوم للمطاعم في أول 3–6 أشهر']);

  const cleared = (await send('PUT', '/api/admin/projects/1/brief', { lang: 'ar', summary: null, strengths: null, risks: null }, adminToken)).json();
  assert.deepEqual([cleared.ar.edit, cleared.ar.shown], [null, before.ar.auto]);
  assert.deepEqual((await kv.get<{ ids: number[] }>(BRIEF_EDITS_INDEX))?.ids, []);
  assert.equal((await get('/api/admin/projects/424242/brief', adminToken)).json().available, false);
  assert.equal((await send('PUT', '/api/admin/projects/424242/brief', { lang: 'ar', strengths: ['نقطة قوة مكتوبة'] }, adminToken)).statusCode, 409);
});

test('an edited brief survives a regeneration: new project text, a lost cache, and the English twin', async () => {
  const store = new MemoryKV();
  const log = Fastify({ logger: false }).log;
  const service = new BriefService({ kv: store, log, model: 'none' });
  const first = project(7, 'سفرة للتوريد');
  const auto = await service.brief(first, [first]);
  const edit = await service.saveEdit(7, 'ar', { strengths: ['نقطة قوة كتبتها الإدارة'], risks: ['خطر كتبته الإدارة'] }, 'المدير');
  assert.deepEqual([edit?.strengths, edit?.by], [['نقطة قوة كتبتها الإدارة'], 'المدير']);

  // The founder rewrote the description (the next feed sync): a new hash, a new automatic brief, the same edit over it.
  const rewritten = { ...first, excerpt: 'وصف جديد تمامًا كتبه المؤسس بعد التعديل الأخير للمشروع.', details: 'وصف جديد تمامًا كتبه المؤسس بعد التعديل الأخير للمشروع، مع تفاصيل أخرى.' };
  const again = await service.brief(rewritten, [rewritten]);
  assert.notEqual(again.summary, auto.summary, 'the automatic part did regenerate');
  assert.deepEqual([again.strengths, again.risks], [['نقطة قوة كتبتها الإدارة'], ['خطر كتبته الإدارة']]);
  // The generated brief is stored WITHOUT the edit, so going back to automatic gives the adviser's own text.
  assert.notDeepEqual((await service.auto(rewritten, [rewritten])).strengths, again.strengths);
  // The cache is lost (a new brief VERSION, a wiped key): the edit is kept apart and still applies.
  await store.delete(briefKey(7));
  assert.deepEqual((await service.brief(rewritten, [rewritten])).strengths, ['نقطة قوة كتبتها الإدارة']);
  assert.notDeepEqual((await service.brief(rewritten, [rewritten], Date.now(), 'en')).strengths, ['نقطة قوة كتبتها الإدارة'], 'English has its own edit');
  await service.saveEdit(7, 'en', { strengths: ['A strength the management wrote'] }, 'admin');
  assert.deepEqual((await service.brief(rewritten, [rewritten], Date.now(), 'en')).strengths, ['A strength the management wrote']);
  assert.deepEqual(await service.editedIds(), [7]);
  await service.saveEdit(7, 'ar', { strengths: null, risks: null }, 'المدير');
  assert.deepEqual(await service.editedIds(), [7], 'the English edit still marks the project');
  await service.forget(7);
  assert.deepEqual([await service.editedIds(), await store.get(briefEditKey(7, 'en'))], [[], null]);
});

test('the live bridge: the project ops, a plugin before 39.10, and no founder data in the logs', async () => {
  const lines: string[] = [];
  const spy = Fastify({ logger: { level: 'trace', stream: { write: (text: string) => void lines.push(text) } } }).log;
  const KEY = 'test-pb-bridge-key-0000000000001';
  const row = { id: 11, status: 'publish', number: 7, title: 'مشروع', title_en: '', company_name: '', sectors: [{ slug: 'food', name: 'الغذاء' }], stages: [], golden: 1, featured_order: '3', has_pitch: true, views: '12', image: '', url: 'https://pb.example.com/projects/a', created: '2026-01-01T00:00:00+00:00', modified: '2026-01-02T00:00:00+00:00' };
  const full = { ...row, excerpt: '', excerpt_en: '', details: 'تفاصيل', details_en: '', company_name_en: '', founder_name: 'مؤسس', founder_name_en: '', golden_partner_url: '', whatsapp: '+966555123456', email: 'founder@delivery.example.com', website: 'https://delivery.example.com', pitch: { id: 5, url: 'https://delivery.example.com/deck.pdf', name: 'deck.pdf' }, thumbnail: null, gallery: [{ id: 9, url: 'https://pb.example.com/g.jpg' }] };
  const answers: Record<string, { status: number; body: unknown }> = {
    projects: { status: 200, body: { ok: true, items: [row], counts: { publish: 1, hidden: '0', trash: 2 }, sectors: [{ slug: 'food', name: 'الغذاء', count: 1 }], stages: [] } },
    project_get: { status: 200, body: { ok: true, project: full, sectors: [], stages: [] } },
    project_update: { status: 200, body: { ok: true, project: { ...full, status: 'draft' }, gate: 'عضوية المؤسس منتهية' } },
    project_trash: { status: 200, body: { ok: true, status: 'trash', already: false } },
    project_restore: { status: 200, body: { ok: true, status: 'publish', already: false } },
    project_delete: { status: 200, body: { ok: true, deleted: true, files: 2 } },
  };
  const requests: { url: string; key: string | null; body: Record<string, unknown> }[] = [];
  const bridgeWith = (table: Record<string, { status: number; body: unknown }>) =>
    new LivePbBridge({
      url: 'https://pb.example.com/wp-json/pb/v1/bridge',
      key: KEY,
      log: spy,
      fetchImpl: async (input, init) => {
        const url = String(input);
        requests.push({ url, key: new Headers(init?.headers).get('x-pb-bridge-key'), body: JSON.parse(String(init?.body)) });
        const answer = table[url.slice(url.lastIndexOf('/') + 1)] ?? { status: 404, body: { code: 'unknown_op', message: 'عملية غير معروفة', data: { status: 404 } } };
        return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), { status: answer.status });
      },
    });
  const bridge = bridgeWith(answers);
  const list = await bridge.projects('all');
  assert.deepEqual([list.items[0]?.number, list.items[0]?.golden, list.items[0]?.featured_order, list.items[0]?.views, list.counts], ['7', true, 3, 12, { publish: 1, hidden: 0, trash: 2 }]);
  assert.equal((await bridge.projectGet(11)).project.email, 'founder@delivery.example.com');
  assert.deepEqual(await bridge.projectUpdate(11, { title: 'اسم', golden: false }, 'المدير').then((saved) => [saved.project.status, saved.gate]), ['draft', 'عضوية المؤسس منتهية']);
  assert.deepEqual(await bridge.projectTrash(11, 'المدير'), { status: 'trash', already: false });
  assert.deepEqual(await bridge.projectRestore(11, 'المدير'), { status: 'publish', already: false });
  assert.deepEqual(await bridge.projectDelete(11, 'المدير'), { deleted: true, files: 2 });
  assert.deepEqual(requests.map((request) => request.url.slice(request.url.lastIndexOf('/') + 1)), ['projects', 'project_get', 'project_update', 'project_trash', 'project_restore', 'project_delete']);
  assert.ok(requests.every((request) => request.key === KEY && !request.url.includes(KEY)));
  assert.deepEqual([requests[0]?.body, requests[2]?.body, requests[5]?.body], [{ status: 'all' }, { pid: 11, fields: { title: 'اسم', golden: false }, actor: 'المدير' }, { pid: 11, actor: 'المدير' }]);

  // The owner has not uploaded 39.10 yet: the old plugin knows the bridge but not these ops.
  const old = bridgeWith({});
  for (const run of [old.projects('all'), old.projectGet(1), old.projectUpdate(1, { title: 'x' }, ''), old.projectTrash(1, ''), old.projectRestore(1, ''), old.projectDelete(1, '')]) {
    await assert.rejects(run, (error: unknown) => error instanceof RequestError && error.code === 'pb_not_supported' && error.status === 501 && /39\.10/.test(error.message));
  }
  await assert.rejects(new OffPbBridge().projects(), (error: unknown) => error instanceof RequestError && error.code === 'pb_not_configured');

  // Rule 4: a broken answer of project_get is refused and only its shape is logged.
  lines.length = 0;
  const cut = JSON.stringify({ ok: true, project: full, sectors: [], stages: [] }).slice(0, -30);
  await assert.rejects(bridgeWith({ project_get: { status: 200, body: cut } }).projectGet(11), (error: unknown) => error instanceof RequestError && error.code === 'pb_error');
  await assert.rejects(bridgeWith({ project_get: { status: 200, body: { ok: true, project: { ...full, id: 'x' } } } }).projectGet(11), (error: unknown) => error instanceof RequestError && error.code === 'pb_error');
  assert.equal(lines.length, 2);
  for (const leak of ['966555123456', 'founder@', 'delivery.example.com', 'deck.pdf']) assert.ok(!lines.join('\n').includes(leak), leak);
});
