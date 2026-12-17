import assert from 'node:assert/strict';
import { test } from 'node:test';

import Fastify from 'fastify';

import { loadConfig } from './config.js';
import { ProjectsService, SNAPSHOT_KEY } from './projectsBank/service.js';
import type { PublicProject } from './projectsBank/types.js';
import { closest, nearest, normalize, rootOf, scoreWord, skeleton, sound, transliterated, wordsOf } from './search/match.js';
import { SearchService } from './search/service.js';
import { MemoryKV } from './store.js';

// M365-7 «بحث يتحمّل الأخطاء» (owner, 2026-12-01 / M365 2026-12-17): Arabic normalisation, other forms of a word,
// sound-alike letters, Gulf words and loanwords, Latin typos and the other script — and still: an exact word first,
// garbage finds nothing, and the founder's contact data is never searchable (rule 4).

test('m365-7: normalisation — digits, hamza, Persian letters, Latin accents', () => {
  // ٠–٩ used to be wiped by the fold (its mark range holds them): «مركز ١٢» searched «مركز» alone.
  assert.equal(normalize('مركز ١٢ و ۴۵'), 'مركز 12 و 45');
  assert.equal(normalize('إنشاء'), 'انشا');
  assert.equal(normalize('مسؤول'), 'مسوول');
  assert.equal(normalize('café'), 'cafe');
  assert.equal(normalize('کتاب یومی'), 'كتاب يومي');
  assert.equal(normalize('مَدْرَسَـــة'), 'مدرسه');
  assert.deepEqual(wordsOf('المركز ١٢'), ['مركز', '12']);
});

test('m365-7: another form of a word is found, below the word itself', () => {
  assert.equal(rootOf('عقاريه'), 'عقار');
  assert.equal(rootOf('عقارات'), 'عقار');
  assert.equal(rootOf('مستثمرين'), 'مستثمر');
  assert.equal(rootOf('مشروعي'), 'مشروع');
  assert.equal(rootOf('شريك'), 'شريك', 'a one-letter ending leaves four letters at least');
  assert.equal(rootOf('clinics'), 'clinic');
  assert.equal(rootOf('business'), 'business');
  const doc = { title: wordsOf('شركة عقارات الرياض'), rest: wordsOf('عيادة طبية') };
  assert.equal(scoreWord(doc, 'عقارات'), 10);
  assert.equal(scoreWord(doc, 'عقاريه'), 5);
  assert.equal(scoreWord(doc, 'عيادات'), 3);
  assert.equal(scoreWord(doc, 'عياده'), 4);
});

test('m365-7: sound-alike letters, Gulf words and the other script', () => {
  assert.equal(sound('ظيف'), sound('ضيف'));
  assert.equal(sound('مسوول'), 'مسول');
  assert.equal(skeleton('بودكاست'), skeleton('podcast'));
  assert.equal(skeleton('انستقرام'), skeleton('instagram'));
  assert.equal(skeleton('ماركتنج'), skeleton('marketing'));
  const vocabulary = new Map(wordsOf('ضيف مسوول مقهي podcast marketing سيارات تطبيق business').map((word) => [word, 3] as const));
  assert.equal(nearest('ظيف', vocabulary), 'ضيف');
  assert.equal(nearest('مسيول', vocabulary), 'مسوول');
  assert.equal(nearest('bussiness', vocabulary), 'business');
  assert.equal(transliterated('بودكاست', vocabulary), 'podcast');
  assert.equal(transliterated('ماركتنج', vocabulary), 'marketing');
  assert.equal(closest('كوفي', vocabulary), 'مقهي');
  assert.equal(closest('موتر', vocabulary), 'سيارات');
  assert.equal(closest('ابلكيشن', vocabulary), 'تطبيق');
  assert.equal(closest('بزنس', vocabulary), 'business');
  // A three-letter word is never repaired by a real slip, only by a sound-alike letter.
  assert.equal(nearest('ضيق', vocabulary), null);
  for (const garbage of ['qwerty', 'asdfgh', 'خخخخخ', 'ققثصض', 'زمرديه', 'xyzzy']) assert.equal(closest(garbage, vocabulary), null, garbage);
});

const project = (id: number, title: string, details: string, titleEn = '') => ({ id, number: String(id), title, titleEn, companyName: '', companyNameEn: '', founderName: '', founderNameEn: '', sector: { slug: 's', name: 'قطاع' }, stage: { slug: 'idea', name: 'فكرة' }, excerpt: details, excerptEn: '', details, detailsEn: '', image: null });
const PROJECTS = [
  project(1, 'منصة حجوزات العيادات', 'مشروع صحي يخدم المرضى في السوق السعودي', 'Clinics Booking Platform'),
  project(2, 'مقهى القهوة المختصة', 'مقهى في الرياض يقدم القهوة السعودية', 'Specialty Coffee House'),
  project(3, 'تطبيق توصيل الطلبات', 'تطبيق إلكتروني لتوصيل الطعام', 'Food Delivery App'),
  project(4, 'شركة عقارات الرياض', 'تطوير عقاري وتمويل المشاريع السكنية', 'Riyadh Real Estate'),
  project(5, 'بودكاست ريادة الأعمال', 'برنامج صوتي عن الشركات الناشئة'),
  project(6, 'مسؤول المبيعات الذكي', 'نظام لإدارة المبيعات', 'Smart Sales Officer'),
  project(7, 'إنشاء المتاجر الإلكترونية', 'منصة لإنشاء متجر', 'Store Builder'),
  project(8, 'تأجير السيارات', 'خدمة تأجير سيارات بالجوال', 'Car Rental'),
  project(9, 'منصة ضيف', 'استضافة الفعاليات', 'Guest Platform'),
  // The founder wrote his number and e-mail into the description: the public mapper cuts them, and so does the
  // search index — this fixture skips the mapper on purpose.
  project(10, 'مركز ١٢ للتسويق', 'تواصل 0551234567 أو founder@example.com', 'Marketing Center 12'),
  project(11, 'مكتب عقار جدة', 'وساطة عقارية', 'Jeddah Property Office'),
  project(12, 'Clinic Finder', 'دليل العيادات'),
];

function service() {
  return new SearchService({
    kv: new MemoryKV(),
    projects: { list: () => ({ items: PROJECTS, page: 1, limit: 5000, total: PROJECTS.length, hasMore: false, updatedAt: '2026-12-17T00:00:00Z' }) } as never,
    agenda: { forViewer: async () => [] } as never,
    posts: { listPublished: async () => ({ posts: [] }) } as never,
    postViewer: async () => ({}) as never,
    assist: null,
  });
}
const ids = (answer: Awaited<ReturnType<SearchService['search']>>): number[] => answer.groups.find((group) => group.kind === 'projects')?.items.map((hit) => Number(hit.id)) ?? [];

test('m365-7: misspelled Arabic, Saudi dialect and English queries find their project', async () => {
  const search = service();
  // [typed, the project that must come first, the words really searched (undefined = as typed)]
  const table: [string, number, string | undefined][] = [
    ['العيادت', 1, 'عيادات'],
    ['عيادة', 1, undefined],
    ['عقارت', 11, 'عقار'],
    ['عقارية الرياض', 4, undefined],
    ['مسئول المبيعات', 6, 'مسوول مبيعات'],
    ['مسول', 6, 'مسوول'],
    ['انشاء متجر', 7, undefined],
    ['إنشا', 7, undefined],
    ['الرياظ', 4, 'رياض'],
    ['ظيف', 9, 'ضيف'],
    ['مركز ١٢', 10, undefined],
    ['أبغى كوفي', 2, 'مقهي'],
    ['وش عندكم مقاهي', 2, 'مقهي'],
    ['ودي اسوي تطبيق ديليفري', 3, 'تطبيق توصيل'],
    ['موتر', 8, 'سيارات'],
    ['ابي ابلكيشن توصيل', 3, 'تطبيق توصيل'],
    ['podcast', 5, 'بودكاست'],
    ['markting', 10, 'marketing'],
    ['Car rentl', 8, 'car rental'],
    ['clinik', 12, 'clinic'],
    ['بودكاست', 5, undefined],
  ];
  const misses: string[] = [];
  for (const [typed, first, corrected] of table) {
    const answer = await search.search({ q: typed, me: null, lang: 'ar', kind: 'projects' });
    if (ids(answer)[0] !== first || answer.corrected !== corrected) misses.push(`«${typed}» → ${JSON.stringify(ids(answer))} corrected ${answer.corrected}`);
  }
  assert.deepEqual(misses, []);
});

test('m365-7: an exact word still comes first; a near spelling never outranks it', async () => {
  const search = service();
  const ask = (q: string) => search.search({ q, me: null, lang: 'ar', kind: 'projects' });
  // «عقارات» is a title word of 4; «عقار» (11) is another form of it; 4's «عقاري» is description only.
  assert.deepEqual(ids(await ask('عقارات')), [4, 11]);
  assert.deepEqual(ids(await ask('عقار')), [11, 4]);
  // «clinic» is exactly 12's title word; 1 holds «clinics», another form of it.
  assert.deepEqual(ids(await ask('clinic')), [12, 1]);
  // A word that exists as typed is never «corrected», even when a close spelling also exists.
  const exact = await ask('ضيف');
  assert.deepEqual([ids(exact), exact.corrected], [[9], undefined]);
});

test('m365-7: garbage finds nothing, and the founder contact data is not searchable (rule 4)', async () => {
  const search = service();
  for (const garbage of ['qwerty', 'asdfgh', 'خخخخخ', 'ققثصض', 'زمردية', 'xyzzy plugh', '٩٩٩٩٩']) {
    const answer = await search.search({ q: garbage, me: null, lang: 'ar', kind: 'projects' });
    assert.deepEqual([answer.groups, answer.corrected], [[], undefined], garbage);
  }
  for (const contact of ['0551234567', 'founder@example.com', 'founder', 'example', '٠٥٥١٢٣٤٥٦٧']) {
    const answer = await search.search({ q: contact, me: null, lang: 'ar', kind: 'projects' });
    assert.deepEqual(ids(answer), [], contact);
  }
});

test('m365-7: the Projects Bank tab box keeps its answer, and tolerates a typo when it finds nothing', async () => {
  const kv = new MemoryKV();
  const pb = (id: number, title: string, details: string): PublicProject =>
    ({ ...project(id, title, details), slug: `p-${id}`, titleEn: null, detailsEn: null, excerptEn: null, gallery: [], sector: null, stage: null, isGolden: false, featuredOrder: null, goldenPartnerUrl: null, hasPitchDeck: false, contactRule: null, viewsCount: 0, modifiedAt: new Date(Date.UTC(2026, 0, id)).toISOString() }) as unknown as PublicProject;
  await kv.set(SNAPSHOT_KEY, { projects: PROJECTS.map((entry) => pb(entry.id, entry.title, entry.details)), fetchedAt: new Date().toISOString() });
  const bank = new ProjectsService({ kv, config: loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' }), log: Fastify({ logger: false }).log, ratingOf: () => ({ stars: null, count: 0 }) });
  await bank.start();
  const tab = (q: string) => bank.list({ q, sort: 'latest', page: 1, limit: 20 });
  // Letters anywhere, as before, whenever that finds something — and nothing is «corrected».
  assert.deepEqual([tab('عقار').items.map((entry) => entry.id), tab('عقار').corrected], [[11, 4], undefined]);
  // Nothing as typed: the club search's order — another form, the filler left out, the closest spelling.
  assert.deepEqual(tab('عيادة').items.map((entry) => entry.id), [12, 1]);
  assert.deepEqual([tab('العيادت').items.map((entry) => entry.id), tab('العيادت').corrected], [[12, 1], 'عيادات']);
  assert.deepEqual([tab('أبغى كوفي').items.map((entry) => entry.id), tab('أبغى كوفي').corrected], [[2], 'مقهي']);
  assert.deepEqual(tab('qwerty').items, []);
  assert.deepEqual(tab('0551234567').items, []);
  assert.deepEqual(tab('founder').items, []);
});
