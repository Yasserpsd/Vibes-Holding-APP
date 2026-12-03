import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { SEARCH_GROUP_CAP } from './search/service.js';
import { MemoryKV } from './store.js';

// M302 «بحث واحد في التطبيق»: one field over the projects, the meetups and events, the services and the management
// messages. What is proven here: each kind is found; a guest, a non-member and a member each get ONLY what their own
// screens answer them (every hit is looked up in the source route with the same token); nothing unpublished, scheduled,
// popped up or written for someone else appears; no answer carries a founder's contact or a deck; the Arabic folding;
// the caps; the short query. The Projects Bank feed is a fixture served to the server's own fetch.
const FEED_URL = 'https://feed.m302.test/pb/v1/projects';
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PB_FEED_URL: FEED_URL, PB_FEED_KEY: 'm302-feed-key-not-a-real-one' });

// What must never leave for someone who did not unlock: the founder's contact and the deck, each with a marker.
const SECRETS = ['966500003021', 'founder302@secret-mail.test', 'secret-site-302.test', 'secret-deck-302.pdf'];
type Raw = Record<string, unknown>;
const raw = (id: number, title: string, sector: string): Raw => ({
  id,
  title,
  content: `<p>${title}: مشروع يقدّم خدمة واضحة لعملائه في السوق السعودي، وله نموذج عمل موصوف.</p>`,
  sector,
  project_stage: 'فكرة',
  golden: false,
  has_pitch_deck: true,
  whatsapp: SECRETS[0],
  email: SECRETS[1],
  website: `https://${SECRETS[2]}/home`,
  pitch_deck: `https://${SECRETS[2]}/${SECRETS[3]}`,
  modified: '2026-11-01T10:00:00',
});
const CLINICS = 30201;
const FLEET = 7;
const feed: Raw[] = [
  raw(CLINICS, 'منصة حجوزات العيادات', 'الصحة والتكنولوجيا الحيوية'),
  raw(30202, 'مزرعة الخضار العضوية', 'الزراعة'),
  ...Array.from({ length: FLEET }, (_unused, index) => raw(30210 + index, `شركة لوجستيات الشمال ${index + 1}`, 'النقل والخدمات اللوجستية')),
];
const realFetch = globalThis.fetch;

const kv = new MemoryKV();
let built: BuiltApp;
let app: BuiltApp['app'];
/** The results of every search of this file (the echoed query apart), checked for the markers at the end. */
const answers: string[] = [];
const settle = (ms = 3) => new Promise((resolve) => setTimeout(resolve, ms));

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const call = (method: 'GET' | 'POST' | 'PUT', url: string, token?: string, payload?: Record<string, unknown>, lang = 'ar') =>
  app.inject({ method, url, ...(payload ? { payload } : {}), headers: { ...bearer(token), 'x-app-lang': lang } });

type Hit = { type: 'project' | 'event' | 'meetup' | 'service' | 'message'; id: string; title: string; text: string; image: string | null; date: string | null; tag: string | null; past?: boolean; locked?: boolean };
type Group = { kind: 'projects' | 'events' | 'services' | 'messages'; total: number; items: Hit[] };
type Answer = { q: string; short: boolean; groups: Group[] };
async function search(q: string, token?: string, lang = 'ar', kind?: Group['kind']): Promise<Answer> {
  const response = await call('GET', `/api/search?q=${encodeURIComponent(q)}${kind ? `&kind=${kind}` : ''}`, token, undefined, lang);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers['cache-control'], 'no-store');
  answers.push(JSON.stringify((response.json() as Answer).groups));
  return response.json() as Answer;
}
const hitsOf = (answer: Answer, kind: Group['kind']): Hit[] => answer.groups.find((group) => group.kind === kind)?.items ?? [];
const titlesOf = (answer: Answer, kind: Group['kind']): string[] => hitsOf(answer, kind).map((hit) => hit.title);

type Account = { token: string; id: number; status: string };
async function signUp(name: string, email: string, phone: string, persona: 'neutral' | 'entrepreneur' | 'investor'): Promise<Account> {
  const registered = await call('POST', '/api/auth/register', undefined, { name, country: 'sa', phone, email, password: 'secret123', persona, bio: 'حساب اختبار البحث الموحد في التطبيق.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', undefined, { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number, status: verified.json().me.membership.status as string };
}

let admin: Account;
/** An investor with an active membership. */
let member: Account;
/** An entrepreneur who never paid. */
let outsider: Account;

const post = (over: Record<string, unknown>) => ({ title: '', body: '', links: [], images: [], video: null, videoFile: null, status: 'published', pinned: false, kind: 'post', event: null, audience: { type: 'all' }, ...over });
async function publish(over: Record<string, unknown>): Promise<string> {
  const created = await call('POST', '/api/admin/posts', admin.token, post(over));
  assert.equal(created.statusCode, 201, created.body);
  // Two messages never share a publication instant here: «newest first» stays a fact, not a coin toss.
  await settle();
  return created.json().post.id as string;
}
async function event(over: Record<string, unknown>): Promise<string> {
  const created = await call('POST', '/api/admin/agenda', admin.token, { title: 'ملتقى', blurb: '', date: riyadhDay(Date.now() + 6 * DAY_MS), time: '19:00', place: 'مقر النادي بالرياض', mode: 'hq', feeSar: 0, open: true, ...over });
  assert.equal(created.statusCode, 201, created.body);
  return created.json().event.id as string;
}

/** What the source screens answer this viewer: the ids a hit of each type is allowed to carry. */
async function screensOf(token?: string): Promise<Record<Hit['type'], Set<string>>> {
  const [projects, agenda, meetups, services, posts] = await Promise.all([
    call('GET', '/api/projects?limit=50', token),
    call('GET', '/api/agenda', token),
    call('GET', '/api/meetups', token),
    call('GET', '/api/services', token),
    call('GET', '/api/posts?limit=50', token),
  ]);
  for (const answer of [projects, agenda, meetups, services, posts]) assert.equal(answer.statusCode, 200, answer.body);
  return {
    project: new Set((projects.json().items as { id: number }[]).map((item) => String(item.id))),
    event: new Set((agenda.json().events as { id: string }[]).map((item) => item.id)),
    meetup: new Set((meetups.json().meetups as { key: string }[]).map((item) => item.key)),
    service: new Set((services.json().services as { key: string }[]).map((item) => item.key)),
    message: new Set((posts.json().posts as { id: string }[]).map((item) => item.id)),
  };
}

const ids = { event: '', all: '', investors: '', entrepreneurs: '', personal: '', draft: '', scheduled: '', popup: '', folded: '' };

before(async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(FEED_URL)) return new Response(JSON.stringify({ projects: feed }), { status: 200, headers: { 'content-type': 'application/json' } });
    return realFetch(input, init);
  }) as typeof fetch;
  built = await buildApp({ config, kv, hub: new MockHubClient() });
  app = built.app;
  await built.projects.refresh();
  // The mock hub's first account is the admin; «+member@» makes an account an active member.
  admin = await signUp('ناصر العلي', 'm302.admin@gmail.com', '0558330201', 'neutral');
  member = await signUp('سالم القحطاني', 'm302.member+member@gmail.com', '0558330202', 'investor');
  outsider = await signUp('خالد الشمري', 'm302.outsider@gmail.com', '0558330203', 'entrepreneur');
  assert.deepEqual([member.status, outsider.status], ['active', 'unactivated']);

  ids.event = await event({ title: 'ملتقى الاستثمار الجريء', blurb: 'أمسية تجمع المؤسسين والمستثمرين حول رأس المال الجريء.' });
  const english = await call('PUT', `/api/admin/agenda/${ids.event}`, admin.token, { english: { title: 'Venture Capital Evening', blurb: 'An evening for founders and investors.', place: 'Club HQ, Riyadh' } });
  assert.equal(english.statusCode, 200, english.body);

  // Every message carries the word «قافلة», so ONE query shows who reads what.
  ids.all = await publish({ title: 'قافلة النادي إلى جدة', body: 'تنطلق القافلة يوم الخميس، والدعوة للجميع.' });
  ids.investors = await publish({ title: 'قافلة المستثمرين', body: 'جولة خاصة بفئة المستثمرين.', audience: { type: 'persona', persona: 'investor' } });
  ids.entrepreneurs = await publish({ title: 'قافلة رواد الأعمال', body: 'جولة خاصة بفئة رواد الأعمال.', audience: { type: 'persona', persona: 'entrepreneur' } });
  ids.personal = await publish({ title: 'قافلة باسمك', body: 'دعوة شخصية لك وحدك.', audience: { type: 'member', contactId: outsider.id, name: '' } });
  ids.draft = await publish({ title: 'قافلة لم تُعلن بعد', body: 'مسودة لا يراها أحد.', status: 'draft' });
  ids.scheduled = await publish({ title: 'قافلة الشهر القادم', body: 'رسالة مجدولة.', status: 'draft', schedule: { at: `${riyadhDay(Date.now() + 5 * DAY_MS)}T12:00:00+03:00`, push: false, whatsapp: false } });
  ids.popup = await publish({ title: 'قافلة منبثقة', body: 'نافذة تظهر مرة واحدة.', kind: 'popup', popup: { until: '2099-01-01' } });
  ids.folded = await publish({ title: 'الإدارة العامّة تُعلن مَبنى الفعالية', body: 'تفاصيل المبنى الجديد قريبًا.' });
});

after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
});

test('m302: each kind is found and names the screen that opens it', async () => {
  const projects = await search('حجوزات العيادات');
  assert.deepEqual(hitsOf(projects, 'projects').map((hit) => [hit.type, hit.id, hit.title, hit.tag]), [['project', String(CLINICS), 'منصة حجوزات العيادات', 'الصحة والتكنولوجيا الحيوية']]);

  const events = await search('الاستثمار الجريء');
  const found = hitsOf(events, 'events').find((hit) => hit.id === ids.event);
  assert.deepEqual([found?.type, found?.title, found?.date, found?.past], ['event', 'ملتقى الاستثمار الجريء', riyadhDay(Date.now() + 6 * DAY_MS), false]);

  // The club's meetups catalogue rides in the same group, opened by its own page.
  const meetups = await search('5 دقائق');
  assert.ok(hitsOf(meetups, 'events').some((hit) => hit.type === 'meetup' && hit.id === 'five-minutes'), JSON.stringify(meetups));

  const services = await search('حجز الاستديو');
  assert.deepEqual(hitsOf(services, 'services').map((hit) => [hit.type, hit.id]), [['service', 'studio']]);

  const messages = await search('قافلة النادي');
  assert.deepEqual(hitsOf(messages, 'messages').map((hit) => [hit.type, hit.id, hit.title]), [['message', ids.all, 'قافلة النادي إلى جدة']]);
  assert.ok(hitsOf(messages, 'messages')[0]?.date, 'a message carries its publication time');

  // A hit is a handful of display fields, nothing else.
  const allowed = new Set(['type', 'id', 'title', 'text', 'image', 'date', 'tag', 'past', 'locked']);
  for (const answer of [projects, events, meetups, services, messages]) {
    for (const hit of answer.groups.flatMap((group) => group.items)) assert.deepEqual(Object.keys(hit).filter((key) => !allowed.has(key)), []);
  }
});

test('m302: a guest, a non-member and a member each read only their own messages; nothing unpublished appears', async () => {
  const seen = async (token?: string) => new Set(hitsOf(await search('قافلة', token, 'ar', 'messages'), 'messages').map((hit) => hit.id));
  assert.deepEqual(await seen(), new Set([ids.all]));
  assert.deepEqual(await seen(member.token), new Set([ids.all, ids.investors]));
  assert.deepEqual(await seen(outsider.token), new Set([ids.all, ids.entrepreneurs, ids.personal]));
  // The draft, the scheduled message and the popup reach nobody — not even the admin's own search.
  const adminSees = await seen(admin.token);
  for (const hidden of [ids.draft, ids.scheduled, ids.popup, ids.investors, ids.entrepreneurs, ids.personal]) assert.equal(adminSees.has(hidden), false);

  // The same service, locked for whoever has no active membership — as the services screen shows it.
  const lockOf = async (token?: string) => hitsOf(await search('مسرح النادي', token), 'services').find((hit) => hit.id === 'theater')?.locked;
  assert.deepEqual([await lockOf(), await lockOf(outsider.token), await lockOf(member.token)], [true, true, false]);
});

test('m302: every hit of every viewer is something his own screens answer him', async () => {
  for (const token of [undefined, outsider.token, member.token]) {
    const screens = await screensOf(token);
    for (const q of ['قافلة', 'ملتقى', 'النادي', 'شركة', 'خدمة', 'المستثمرين']) {
      const answer = await search(q, token);
      for (const hit of answer.groups.flatMap((group) => group.items)) assert.ok(screens[hit.type].has(hit.id), `${hit.type} ${hit.id} «${hit.title}» is not on this viewer's screens (query «${q}»)`);
    }
  }
});

test('m302: Arabic folding and both languages', async () => {
  // Hamza on the alef, ta marbuta, alef maqsura, shadda and the other marks: all read as written without them.
  for (const q of ['الاداره العامه', 'الأدارة العامة', 'مبني الفعاليه', 'تعلن مبنى']) {
    assert.deepEqual(titlesOf(await search(q), 'messages'), ['الإدارة العامّة تُعلن مَبنى الفعالية'], q);
  }
  assert.deepEqual(titlesOf(await search('مزرعه العضويه'), 'projects'), ['مزرعة الخضار العضوية']);

  // The English of an event is searched from the Arabic app, and the answer stays in the app's language.
  const fromArabic = await search('VENTURE capital');
  assert.deepEqual(hitsOf(fromArabic, 'events').map((hit) => [hit.id, hit.title]), [[ids.event, 'ملتقى الاستثمار الجريء']]);
  const fromEnglish = await search('الاستثمار الجريء', undefined, 'en');
  assert.deepEqual(hitsOf(fromEnglish, 'events').map((hit) => [hit.id, hit.title]), [[ids.event, 'Venture Capital Evening']]);
  // The same for a service: an English query in the Arabic app, an Arabic one in the English app.
  assert.deepEqual(hitsOf(await search('studio booking'), 'services').map((hit) => [hit.id, hit.title]), [['studio', 'بودكاست الملتقى: حجز الاستديو']]);
  assert.deepEqual(hitsOf(await search('حجز الاستديو', undefined, 'en'), 'services').map((hit) => [hit.id, hit.title]), [['studio', 'Al-Moltaqa podcast: studio booking']]);

  // Every word must be found: one stray word and the message is gone.
  assert.deepEqual(titlesOf(await search('قافلة جدة'), 'messages'), ['قافلة النادي إلى جدة']);
  assert.deepEqual(titlesOf(await search('قافلة الدمام'), 'messages'), []);
});

test('m302: a few hits per group, the whole list for one kind', async () => {
  const mixed = await search('لوجستيات');
  const group = mixed.groups.find((entry) => entry.kind === 'projects');
  assert.deepEqual([group?.total, group?.items.length], [FLEET, SEARCH_GROUP_CAP]);

  const one = await search('لوجستيات', undefined, 'ar', 'projects');
  assert.deepEqual(one.groups.map((entry) => [entry.kind, entry.total, entry.items.length]), [['projects', FLEET, FLEET]]);

  // Asking for one kind answers that kind only; a group with nothing is left out.
  const messagesOnly = await search('النادي', undefined, 'ar', 'messages');
  assert.deepEqual(messagesOnly.groups.map((entry) => entry.kind), ['messages']);
  assert.deepEqual((await search('قافلة')).groups.map((entry) => entry.kind), ['messages']);

  // Six more messages: five are sent, the count says six, the newest leads, and a title match leads a body match.
  for (let index = 1; index <= 6; index += 1) await publish({ title: `نشرة الأسبوع ${index}`, body: 'ملخص أخبار النادي.' });
  await publish({ title: 'تنبيه', body: 'تصدر نشرة الأسبوع القادم مساء الأحد.' });
  const letters = (await search('نشرة الأسبوع')).groups.find((entry) => entry.kind === 'messages');
  assert.deepEqual([letters?.total, letters?.items.length, letters?.items[0]?.title], [7, SEARCH_GROUP_CAP, 'نشرة الأسبوع 6']);
  const whole = hitsOf(await search('نشرة الأسبوع', undefined, 'ar', 'messages'), 'messages');
  assert.deepEqual([whole.length, whole.at(-1)?.title], [7, 'تنبيه']);
});

test('m302: a query under two letters answers nothing, and so does one of signs only', async () => {
  for (const q of ['', ' ', 'م', ' م ', 'a']) assert.deepEqual(await search(q), { q: q.trim(), short: true, groups: [] }, `«${q}»`);
  // Signs fold to nothing in the Projects Bank's own search: they must not answer the whole bank.
  assert.deepEqual((await search('!!')).groups, []);
  assert.deepEqual((await search('؟ ؟')).groups, []);
  // An unknown kind is refused; a very long query is cut, not refused.
  assert.equal((await call('GET', '/api/search?q=test&kind=members')).statusCode, 400);
  assert.equal((await search('ا'.repeat(150))).q.length, 80);
});

test('m302: no answer carries a founder contact or a deck, and neither can be searched for', async () => {
  for (const secret of SECRETS) assert.deepEqual((await search(secret, member.token)).groups, [], secret);
  const everything = await search('شركة', member.token, 'ar', 'projects');
  assert.equal(hitsOf(everything, 'projects').length, FLEET);
  for (const body of answers) for (const secret of SECRETS) assert.equal(body.includes(secret), false, `a search answer carries ${secret}`);
  // A project hit has no field for any of them either.
  const projectHits = JSON.stringify([everything, await search('حجوزات', member.token), await search('لوجستيات', outsider.token)].flatMap((answer) => hitsOf(answer, 'projects')));
  assert.equal(/pitch|deck|whatsapp|founder|email|website/i.test(projectHits), false);
});

test('m302: the search is rate-limited, per account when signed in', async () => {
  let refused: { statusCode: number; body: string } | null = null;
  for (let index = 0; index < 125 && !refused; index += 1) {
    const response = await call('GET', '/api/search?q=%D9%82%D8%A7%D9%81%D9%84%D8%A9', undefined, undefined, 'en');
    if (response.statusCode !== 200) refused = response;
  }
  assert.equal(refused?.statusCode, 429);
  assert.equal((JSON.parse(refused?.body ?? '{}') as { error: { message: string } }).error.message, 'Too many requests in a short time. Try again shortly.');
  // The guests' address is spent; a signed-in account still searches.
  assert.equal((await call('GET', '/api/search?q=%D9%82%D8%A7%D9%81%D9%84%D8%A9', member.token)).statusCode, 200);
});
