import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { INTEREST_TITLE } from './projectsBank/daily.js';
import { RequestError } from './auth/guard.js';
import { errorInEnglish } from './errorEnglish.js';
import { FOLLOW_STATE_KEY, MAX_FOLLOWS, ProjectFollowService } from './projectsBank/follow.js';
import type { PublicProject } from './projectsBank/types.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M298 «متابعة مشروع + تنبيه حسب الاهتمامات»: an account follows a project of the Projects Bank and hears ONE app
// notification when the feed really shows a change; a new project of his interests rides the scheduled 12:00 (every 3 days since M333)
// push. Following unlocks nothing (CLAUDE.md rule 4). The feed is a fixture served to the server's own fetch; Expo is a
// stub; time is the `now` handed to the two ticks (`projectFollow.run`, `dailyProject.run`) — nothing here sleeps.
const FEED_URL = 'https://feed.m298.test/pb/v1/projects';
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PB_FEED_URL: FEED_URL, PB_FEED_KEY: 'm298-feed-key-not-a-real-one' });

// What must never leave for someone who did not unlock: the founder's contact and the deck, each with a marker.
const SECRETS = ['966500002981', 'founder298@secret-mail.test', 'secret-site-298.test', 'secret-deck-298.pdf'];
type Raw = Record<string, unknown>;
const raw = (id: number, title: string, sector: string, over: Raw = {}): Raw => ({
  id,
  title,
  content: `<p>${title}: مشروع يقدّم خدمة واضحة لعملائه في السوق السعودي، وله نموذج عمل موصوف.</p>`,
  sector,
  project_stage: 'فكرة',
  golden: false,
  has_pitch_deck: false,
  whatsapp: SECRETS[0],
  email: SECRETS[1],
  website: `https://${SECRETS[2]}/home`,
  pitch_deck: `https://${SECRETS[2]}/${SECRETS[3]}`,
  modified: '2026-11-01T10:00:00',
  ...over,
});
const CLINICS = 9801;
const FARM = 9802;
const HOMES = 9803;
const NEW_TECH = 9810;
const NEW_HOMES = 9811;
/** The feed as the site serves it right now; a test edits it and calls `sync`. */
const feed = new Map<number, Raw>([
  [CLINICS, raw(CLINICS, 'منصة حجوزات العيادات', 'الصحة والتكنولوجيا الحيوية')],
  [FARM, raw(FARM, 'مزرعة الخضار العضوية', 'الزراعة', { golden: true })],
  [HOMES, raw(HOMES, 'مساكن الواحة', 'العقار والتطوير العمراني')],
]);
const edit = (id: number, over: Raw) => feed.set(id, { ...feed.get(id), ...over });

type Pushed = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: Pushed[] = [];
const pushStub: typeof fetch = async (input, init) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(input) !== 'https://exp.host/--/api/v2/push/send') return json({});
  const messages = JSON.parse(String(init?.body)) as Pushed[];
  pushed.push(...messages);
  return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
};
const realFetch = globalThis.fetch;

const kv = new MemoryKV();
let built: BuiltApp;
let app: BuiltApp['app'];
/** Every answer of this file's requests, checked for the markers at the end. */
const answers: string[] = [];

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token?: string, payload?: Record<string, unknown>, lang = 'ar') {
  const response = await app.inject({ method, url, ...(payload ? { payload } : {}), headers: { ...bearer(token), 'x-app-lang': lang } });
  answers.push(response.body);
  return response;
}

type Account = { token: string; id: number; device: string };
async function signUp(name: string, tag: string, phone: string, lang = 'ar'): Promise<Account> {
  const registered = await call('POST', '/api/auth/register', undefined, { name, country: 'sa', phone, email: `m298.${tag}@gmail.com`, password: 'secret123', persona: 'investor', bio: 'حساب اختبار متابعة المشاريع.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', undefined, { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const account = { token: verified.json().token as string, id: verified.json().me.id as number, device: `ExponentPushToken[m298-${tag}]` };
  const device = await call('POST', '/api/push/tokens', account.token, { token: account.device, platform: 'android' }, lang);
  assert.equal(device.statusCode, 200, device.body);
  return account;
}

/** A Riyadh wall-clock moment some days ahead. Every test takes its own day, later than the test before it. */
const at = (days: number, time: string) => Date.parse(`${riyadhDay(Date.now() + days * DAY_MS)}T${time}:00+03:00`);
/** The site changed → the server reads the feed → the follow tick runs at `now`. */
async function sync(now: number) {
  await built.projects.refresh();
  const result = await built.projectFollow.run(now);
  assert.ok(result, 'the follow run finished');
  return result;
}
const to = (account: Account, from = 0) => pushed.slice(from).filter((message) => message.to === account.device);

let follower: Account;
let bystander: Account;
let english: Account;
let techFan: Account;
let homesFan: Account;

before(async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(FEED_URL)) return new Response(JSON.stringify({ projects: [...feed.values()] }), { status: 200, headers: { 'content-type': 'application/json' } });
    return realFetch(input, init);
  }) as typeof fetch;
  built = await buildApp({ config, kv, hub: new MockHubClient(), fetchImpl: pushStub });
  app = built.app;
  await built.projects.refresh();
  follower = await signUp('سالم القحطاني', 'follower', '0558329811');
  bystander = await signUp('ناصر العلي', 'bystander', '0558329812');
  english = await signUp('Omar Haddad', 'english', '0558329813', 'en');
  techFan = await signUp('خالد المطيري', 'tech', '0558329814');
  homesFan = await signUp('فهد الدوسري', 'homes', '0558329815');
});

after(async () => {
  await app.close();
  globalThis.fetch = realFetch;
});

test('m298: a guest cannot follow; a signed-in account follows, lists and unfollows', async () => {
  for (const [method, url] of [['PUT', `/api/projects/${CLINICS}/follow`], ['DELETE', `/api/projects/${CLINICS}/follow`], ['GET', '/api/projects/following']] as const) {
    const refused = await call(method, url);
    assert.deepEqual([refused.statusCode, refused.json().error.code], [401, 'unauthorized'], `${method} ${url}`);
  }
  assert.equal((await call('GET', '/api/projects?following=1')).json().total, 0, 'a guest has no followed list');

  const first = await call('PUT', `/api/projects/${CLINICS}/follow`, follower.token);
  assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual(first.json(), { ok: true, following: true, ids: [CLINICS] });
  assert.equal(first.headers['cache-control'], 'no-store', 'rule 8');
  await call('PUT', `/api/projects/${HOMES}/follow`, follower.token);
  const twice = await call('PUT', `/api/projects/${HOMES}/follow`, follower.token);
  assert.deepEqual(twice.json().ids, [HOMES, CLINICS], 'following twice keeps one entry, newest first');
  assert.deepEqual((await call('GET', '/api/projects/following', follower.token)).json(), { ids: [HOMES, CLINICS] });

  const mine = await call('GET', '/api/projects?following=1&sort=latest', follower.token);
  assert.deepEqual((mine.json().items as { id: number }[]).map((item) => item.id).sort(), [CLINICS, HOMES]);
  assert.equal((await call('GET', '/api/projects?following=1', bystander.token)).json().total, 0, 'another account follows nothing');
  assert.equal((await call('GET', '/api/projects')).json().total, 3, 'the plain list is untouched');

  const unknown = await call('PUT', '/api/projects/999999/follow', follower.token);
  assert.deepEqual([unknown.statusCode, unknown.json().error.code], [404, 'not_found']);

  const gone = await call('DELETE', `/api/projects/${HOMES}/follow`, follower.token);
  assert.deepEqual(gone.json(), { ok: true, following: false, ids: [CLINICS] });
  assert.deepEqual((await call('DELETE', `/api/projects/${HOMES}/follow`, follower.token)).json().ids, [CLINICS], 'unfollowing twice is harmless');
  await call('PUT', `/api/projects/${CLINICS}/follow`, english.token);
});

test('m298: following unlocks nothing — no founder contact, no deck', async () => {
  const access = await call('GET', `/api/projects/${CLINICS}/access`, follower.token);
  assert.equal(access.statusCode, 200, access.body);
  assert.notEqual(access.json().state, 'unlocked');
  assert.equal(access.json().contact, null);
  const page = await call('GET', `/api/projects/${CLINICS}`, follower.token);
  for (const field of ['whatsapp', 'email', 'website', 'pitch_deck', 'pitchUrl']) assert.equal(field in page.json().project, false, field);
});

test('m298: the first run records the feed and sends nothing, whatever changed before it', async () => {
  edit(CLINICS, { project_stage: 'إطلاق وتشغيل' });
  feed.set(9804, raw(9804, 'تطبيق توصيل الطلبات', 'تقنية المعلومات'));
  const result = await sync(at(1, '10:00'));
  assert.deepEqual(result, { firstRun: true, changed: 0, fresh: 0, alerts: 0, held: false });
  assert.equal(pushed.length, 0);
  // And the project that was already there is not «new» for anyone's interests later.
  assert.deepEqual((await kv.get<{ fresh: unknown[] }>(FOLLOW_STATE_KEY))?.fresh, []);
});

test('m298: a real change → one alert to each follower, in his language, opening the project; the next sync sends none', async () => {
  edit(CLINICS, { project_stage: 'نمو وتوسع' });
  const result = await sync(at(2, '10:00'));
  assert.deepEqual([result.changed, result.alerts, result.held], [1, 2, false]);
  assert.equal(pushed.length, 2, 'the follower and the English follower, nobody else');
  const [arabic] = to(follower);
  assert.ok(arabic);
  assert.equal(arabic.title, 'تحديث في مشروع تتابعه');
  assert.equal(arabic.body, 'منصة حجوزات العيادات\nانتقل إلى مرحلة: نمو وتوسع.');
  assert.deepEqual(arabic.data, { type: 'project', reason: 'follow', projectId: String(CLINICS), screen: `/project/${CLINICS}` });
  const [latin] = to(english);
  assert.ok(latin);
  assert.equal(latin.title, 'An update on a project you follow');
  assert.match(latin.body, /It moved to the stage: Growth and expansion\.$/);
  assert.equal(to(bystander).length, 0);

  const again = await sync(at(2, '10:10'));
  assert.deepEqual([again.changed, again.alerts], [0, 0]);
  assert.equal(pushed.length, 2);
});

test('m298: what is not a real change earns no alert — a small wording fix, the view counter, a project nobody follows', async () => {
  const before_ = pushed.length;
  edit(CLINICS, { content: `${String(feed.get(CLINICS)?.content)}<p>تم.</p>`, views_count: 5000, modified: '2026-11-20T10:00:00' });
  edit(FARM, { project_stage: 'نمو وتوسع' });
  const result = await sync(at(3, '10:00'));
  assert.deepEqual([result.changed, result.alerts], [1, 0], 'the farm changed, but nobody follows it');
  assert.equal(pushed.length, before_);
  // Someone who follows the farm AFTER its change is not told about it.
  await call('PUT', `/api/projects/${FARM}/follow`, bystander.token);
  assert.equal((await sync(at(3, '10:10'))).alerts, 0);
  assert.equal(pushed.length, before_);
  await call('DELETE', `/api/projects/${FARM}/follow`, bystander.token);
});

test('m298: one alert per project per member per day — the day’s second change waits for tomorrow, as one alert', async () => {
  const start = pushed.length;
  edit(CLINICS, { golden: true });
  assert.equal((await sync(at(4, '09:00'))).alerts, 2);
  assert.match(to(follower, start)[0]?.body ?? '', /أصبح من المشاريع الذهبية\.$/);

  edit(CLINICS, { has_pitch_deck: true });
  assert.equal((await sync(at(4, '15:00'))).alerts, 0, 'capped today');
  edit(CLINICS, { title: 'منصة حجوزات العيادات والمستشفيات' });
  assert.equal((await sync(at(4, '21:00'))).alerts, 0, 'still capped');
  assert.equal(pushed.length, start + 2);

  assert.equal((await sync(at(5, '08:30'))).alerts, 2, 'the next day: one alert each for both waiting changes');
  const [merged] = to(follower, start + 2);
  assert.ok(merged);
  assert.equal(merged.body, 'منصة حجوزات العيادات والمستشفيات\nأُضيف عرض تقديمي إلى صفحة المشروع.\nحُدِّث وصف المشروع.');
  assert.equal((await sync(at(5, '08:40'))).alerts, 0);
  assert.equal(pushed.length, start + 4);
});

test('m298: nothing between 22:00 and 08:00 Riyadh — a night change is held and sent once after 08:00', async () => {
  const start = pushed.length;
  edit(CLINICS, { project_stage: 'تحقيق الدخل' });
  for (const time of ['22:00', '23:30']) {
    const night = await sync(at(6, time));
    assert.deepEqual([night.alerts, night.held], [0, true], time);
  }
  for (const time of ['03:00', '07:59']) assert.deepEqual([(await sync(at(7, time))).alerts, pushed.length], [0, start], time);
  const morning = await sync(at(7, '08:00'));
  assert.deepEqual([morning.alerts, morning.held], [2, false]);
  assert.match(to(follower, start)[0]?.body ?? '', /انتقل إلى مرحلة: تحقيق الدخل\.$/);
  assert.equal((await sync(at(7, '08:10'))).alerts, 0);
  assert.equal(pushed.length, start + 2);
});

test('m298: an account that unfollowed hears nothing more', async () => {
  const start = pushed.length;
  await call('DELETE', `/api/projects/${CLINICS}/follow`, english.token);
  edit(CLINICS, { project_stage: 'نمو وتوسع' });
  assert.equal((await sync(at(9, '11:00'))).alerts, 1);
  assert.equal(to(english, start).length, 0);
  assert.equal(to(follower, start).length, 1);
});

test('m298: a new project of a member’s interests rides the scheduled push — one push per device, the project once', async () => {
  for (const [account, key] of [[techFan, 'tech'], [homesFan, 'realestate']] as const) {
    const saved = await call('PUT', '/api/me/interests', account.token, { keys: [key] });
    assert.equal(saved.statusCode, 200, saved.body);
  }
  // The follower's interests would match too, but he already follows the new homes project: he is not told it is new.
  await call('PUT', '/api/me/interests', follower.token, { keys: ['realestate'] });
  feed.set(NEW_TECH, raw(NEW_TECH, 'منصة ذكاء الأعمال', 'تقنية المعلومات'));
  feed.set(NEW_HOMES, raw(NEW_HOMES, 'أبراج الندى', 'العقار والتطوير العمراني'));
  await built.projects.refresh();
  await call('PUT', `/api/projects/${NEW_HOMES}/follow`, follower.token);
  const start = pushed.length;
  const seen = await built.projectFollow.run(at(11, '11:00'));
  assert.deepEqual([seen?.fresh, seen?.alerts], [2, 0], 'entering the bank is not a follow alert');
  assert.equal(pushed.length, start, 'and no push of its own');

  const noon = await built.dailyProject.run(at(11, '12:05'));
  assert.ok(noon, 'the noon push went out');
  const wave = pushed.slice(start);
  assert.equal(wave.length, 5, 'five devices, five pushes: nobody got a second one');
  assert.equal(new Set(wave.map((message) => message.to)).size, 5);
  const [tech] = to(techFan, start);
  assert.deepEqual([tech?.title, tech?.data.projectId, tech?.data.screen, tech?.data.type, tech?.data.reason], [INTEREST_TITLE.ar, String(NEW_TECH), `/project/${NEW_TECH}`, 'project', 'interest']);
  assert.match(tech?.body ?? '', /^منصة ذكاء الأعمال · تقنية المعلومات/);
  assert.equal(to(homesFan, start)[0]?.data.projectId, String(NEW_HOMES));
  // Everyone else got the day's project, as before M298.
  for (const account of [bystander, english, follower]) {
    const [general] = to(account, start);
    assert.equal(general?.data.projectId, String(noon.projectId), 'the day’s pick');
    assert.equal(general?.data.reason, undefined);
    assert.notEqual(general?.title, INTEREST_TITLE.ar);
  }
  assert.equal(await built.dailyProject.run(at(11, '12:15')), null, 'the slot is not sent twice');

  // M333: no evening slot; the next push is 3 days later — the new projects were given once, everyone is back on the pick.
  assert.equal(await built.dailyProject.run(at(11, '20:05')), null, 'no evening push');
  const evening = await built.dailyProject.run(at(14, '12:05'));
  assert.ok(evening);
  const second = pushed.slice(start + 5);
  assert.equal(second.length, 5);
  assert.ok(second.every((message) => message.data.projectId === String(evening.projectId) && message.data.reason === undefined));
});

test('m298: an account follows at most 50 projects, and the refusal reads in both languages', async () => {
  const silentLog = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, fatal() {}, child() { return silentLog; } } as unknown as import('fastify').FastifyBaseLogger;
  const any = { id: 1, title: 'مشروع' } as PublicProject;
  const service = new ProjectFollowService({ kv: new MemoryKV(), log: silentLog, projects: { all: () => [any], get: (id) => ({ ...any, id }) }, push: { sendTo: async () => ({ sent: 0, failed: 0, dropped: 0 }) } });
  for (let id = 1; id <= MAX_FOLLOWS; id += 1) await service.follow(7, id);
  assert.equal((await service.mine(7)).length, 50);
  await assert.rejects(service.follow(7, 51), (error: unknown) => {
    assert.ok(error instanceof RequestError);
    assert.deepEqual([error.code, error.status, error.message], ['follow_limit', 409, 'يمكنك متابعة 50 مشروعًا كحد أقصى. ألغِ متابعة مشروع لتتابع غيره.']);
    assert.equal(errorInEnglish(error.code, error.message), 'You can follow at most 50 projects. Unfollow one to follow another.');
    return true;
  });
  assert.equal((await service.follow(7, 50)).length, 50, 'a project already followed is not a 51st');
  await service.unfollow(7, 1);
  assert.equal((await service.follow(7, 51))[0], 51);
  assert.deepEqual(await service.counts(), Object.fromEntries(Array.from({ length: 50 }, (_, index) => [index + 2, 1])));
  await service.forgetContact(7);
  assert.deepEqual(await service.mine(7), []);
});

test('m298: no alert and no answer carried a founder’s contact or a deck', () => {
  assert.ok(pushed.length > 10 && answers.length > 30, 'there was something to check');
  for (const secret of SECRETS) {
    assert.equal(pushed.some((message) => JSON.stringify(message).includes(secret)), false, `a push carried ${secret}`);
    assert.equal(answers.some((body) => body.includes(secret)), false, `an answer carried ${secret}`);
  }
});
