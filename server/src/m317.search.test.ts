import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SearchAssist } from './search/assist.js';
import { nearest, score, scoreWord, slips, stem, telling, wordsOf } from './search/match.js';
import { SearchService } from './search/service.js';
import { MemoryKV } from './store.js';

// M317 «بحث أقوى» (owner, 2026-12-01: «بكتب كلام بيطلع حاجات انا مش عايزها خالص… لو كتبت كلمة غلط المستشار يشوف اقرب كلمة
// ويقدر يحدد بالظبط انا بدور علي ايه»; 2026-12-02 «نفذ» on the two steps): words instead of fragments, a ranking,
// the closest spelling of a word found nowhere, and the advisor's model as the last resort of an empty search.

const silentLog = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, fatal() {}, child() { return silentLog; } } as unknown as import('fastify').FastifyBaseLogger;

test('m317: a text is its words — the article is dropped, a fragment in the middle of a word is no hit', () => {
  assert.equal(stem('المشاريع'), 'مشاريع');
  assert.equal(stem('والمشاريع'), 'مشاريع');
  assert.equal(stem('للمستثمرين'), 'مستثمرين');
  assert.equal(stem('الي'), 'الي');
  assert.deepEqual(wordsOf('منصة حجوزات العيادات!', 'Clinics Booking'), ['منصه', 'حجوزات', 'عيادات', 'clinics', 'booking']);

  const doc = { title: wordsOf('شركة لوجستيات الشمال'), rest: wordsOf('مشروع يقدّم خدمة واضحة لعملائه في السوق السعودي وإدارة الأعمال') };
  // «مال» sits inside «الشمال» and «الأعمال»: the old search found both, this one finds neither.
  assert.equal(scoreWord(doc, 'مال'), 0);
  assert.equal(scoreWord(doc, 'شمال'), 10);
  assert.equal(scoreWord(doc, 'لوجست'), 6);
  assert.equal(scoreWord(doc, 'سعودي'), 4);
  assert.equal(scoreWord(doc, 'خدم'), 2);
  // A title hit outweighs a description hit; every word of the typed query must be found.
  assert.ok(score(doc, ['شمال']) > score(doc, ['سعودي']));
  assert.equal(score(doc, ['شمال', 'زراعه']), 0);
  assert.equal(score(doc, ['شمال', 'زراعه'], 'any'), 10);
});

test('m317: a mistyped word finds the closest word the texts hold — never a wild guess', () => {
  assert.equal(slips('عيادات', 'عيادت', 2), 1);
  assert.equal(slips('لوجيستات', 'لوجستيات', 2), 2);
  // A swapped pair is one slip.
  assert.equal(slips('مزرعه', 'مرزعه', 2), 1);
  const vocabulary = new Map([['عيادات', 3], ['لوجستيات', 21], ['مزرعه', 3], ['خضار', 3], ['عقار', 1], ['عقارات', 5]]);
  assert.equal(nearest('عيادت', vocabulary), 'عيادات');
  assert.equal(nearest('لوجيستات', vocabulary), 'لوجستيات');
  assert.equal(nearest('مرزعه', vocabulary), 'مزرعه');
  // Among equally close words the one the typed word begins with wins: its search finds the longer forms too.
  assert.equal(nearest('عقارت', vocabulary), 'عقار');
  // Too short to guess, and too far to be the same word.
  assert.equal(nearest('عقر', vocabulary), null);
  assert.equal(nearest('سيارات', vocabulary), null);
});

const project = (id: number, title: string, details: string, sector = 'التقنية') => ({ id, number: String(id), title, titleEn: '', companyName: '', companyNameEn: '', founderName: '', founderNameEn: '', sector: { slug: 's', name: sector }, stage: { slug: 'idea', name: 'فكرة' }, excerpt: details, excerptEn: '', details, detailsEn: '', image: null });
const PROJECTS = [
  project(1, 'منصة حجوزات العيادات', 'مشروع صحي يخدم المرضى في السوق السعودي', 'الصحة'),
  project(2, 'مزرعة الخضار العضوية', 'مشروع زراعي يورّد إلى العيادات الغذائية والمطاعم', 'الزراعة'),
  project(3, 'شركة لوجستيات الشمال', 'نقل وتخزين وإدارة الأعمال اللوجستية', 'النقل'),
];

function service(assist?: { keywords(q: string, who: string): Promise<string[]> } | null, projects = PROJECTS) {
  return new SearchService({
    kv: new MemoryKV(),
    projects: { list: () => ({ items: projects, page: 1, limit: 5000, total: projects.length, hasMore: false, updatedAt: '2026-12-01T00:00:00Z' }) } as never,
    agenda: { forViewer: async () => [] } as never,
    posts: { listPublished: async () => ({ posts: [] }) } as never,
    postViewer: async () => ({}) as never,
    assist: assist ?? null,
  });
}
const projectTitles = (answer: Awaited<ReturnType<SearchService['search']>>): string[] => answer.groups.find((group) => group.kind === 'projects')?.items.map((hit) => hit.title) ?? [];

test('m317: the search ranks a title first, repairs a spelling and says so, and finds no fragment', async () => {
  const search = service();
  const ask = (q: string) => search.search({ q, me: null, lang: 'ar', kind: 'projects' });

  // «العيادات» is in the title of one project and only in the description of another: the title leads.
  assert.deepEqual(projectTitles(await ask('العيادات')), ['منصة حجوزات العيادات', 'مزرعة الخضار العضوية']);
  // The beginning of a word is enough while typing.
  assert.deepEqual(projectTitles(await ask('لوجست')), ['شركة لوجستيات الشمال']);
  // The old search answered «مال» with «الشمال» and «الأعمال».
  assert.deepEqual(projectTitles(await ask('مال')), []);

  const typo = await ask('حجوزات العيادت');
  assert.deepEqual(projectTitles(typo), ['منصة حجوزات العيادات']);
  assert.equal(typo.corrected, 'حجوزات عيادات');
  const swapped = await ask('مرزعة الخضار');
  assert.deepEqual([projectTitles(swapped), swapped.corrected], [['مزرعة الخضار العضوية'], 'مزرعه خضار']);
  // Seen on the live data: «عايز اعمل بودكاست» repaired «عايز» into «عايد». The words typed around the subject are
  // left out, never repaired; a query made of such a word alone is still searched («علي» is a name too).
  assert.deepEqual(telling(wordsOf('عايز اعمل منصة للعيادات')), ['منصه', 'عيادات']);
  assert.deepEqual(telling(wordsOf('علي')), ['علي']);
  // Most searches are Saudi (owner, 2026-12-02): the Saudi and Gulf ways of asking are left out the same way.
  assert.deepEqual(telling(wordsOf('أبغى أسوّي بودكاست')), ['بودكاست']);
  assert.deepEqual(telling(wordsOf('وش عندكم ورش عمل')), ['ورش', 'عمل']);
  assert.deepEqual(telling(wordsOf('وين أحصل قاعة اجتماعات')), ['قاعه', 'اجتماعات']);
  assert.deepEqual(telling(wordsOf('ودّي أشوف مشاريع العقار')), ['مشاريع', 'عقار']);
  const dialect = await ask('عايز اعمل منصة في العيادات');
  assert.deepEqual([projectTitles(dialect), dialect.corrected], [['منصة حجوزات العيادات'], undefined]);
  // One word right and one mistyped: both are searched, the mistyped one as repaired.
  const mixed = await ask('الخضار العيادت');
  assert.deepEqual([projectTitles(mixed), mixed.corrected], [['مزرعة الخضار العضوية'], 'خضار عيادات']);
  // A word with nothing close is never dropped to force an answer.
  assert.deepEqual(projectTitles(await ask('العيادات زمردية')), []);
  // A right spelling is never «corrected».
  assert.equal((await ask('مزرعة')).corrected, undefined);
});

test('m317: only an empty search asks the advisor, and his words are searched over the same texts', async () => {
  const asked: string[] = [];
  const search = service({
    keywords: async (q) => {
      asked.push(q);
      return q.includes('دكتور') ? ['العيادات', 'صحي', 'طبيب'] : [];
    },
  });
  const ask = (q: string) => search.search({ q, me: null, lang: 'ar', kind: 'projects', who: 'search:c7' });

  assert.deepEqual(projectTitles(await ask('العيادات')), ['منصة حجوزات العيادات', 'مزرعة الخضار العضوية']);
  assert.deepEqual(asked, [], 'a search that found something asks nobody');

  // «عايز احجز عند دكتور»: none of these words is in any text, and none is close to one.
  const helped = await ask('عايز احجز عند دكتور');
  assert.equal(helped.assisted, true);
  // «العيادات» in a title and «صحي» in its description: that project is the answer; the farm that only mentions
  // clinics is far from it and is left out — the advisor's words give a few close hits, never a long list.
  assert.deepEqual(projectTitles(helped), ['منصة حجوزات العيادات']);
  assert.deepEqual(asked, ['عايز احجز عند دكتور']);
  // Seen on the live data: «محتاج فلوس لمشروعي» → words like «مشروع», which most of the bank mentions → a hundred
  // projects. A word that common weighs nothing: alone it brings no list, and beside a telling word only that word counts.
  const bank = [...Array.from({ length: 60 }, (_unused, index) => project(100 + index, `شركة رقم ${index + 1}`, 'مشروع قائم يخدم عملاءه في المنطقة')), project(900, 'مصنع بطاريات السيارات', 'مشروع صناعي للتخزين')];
  const vague = service({ keywords: async () => ['مشروع'] }, bank);
  assert.deepEqual((await vague.search({ q: 'محتاج حاجة كده', me: null, lang: 'ar', kind: 'projects' })).groups, []);
  const telling = service({ keywords: async () => ['مشروع', 'بطاريات'] }, bank);
  assert.deepEqual(projectTitles(await telling.search({ q: 'عايز حاجة للعربيات', me: null, lang: 'ar', kind: 'projects' })), ['مصنع بطاريات السيارات']);
  // No words from the advisor: an honest empty answer.
  const nothing = await ask('كلام لا علاقة له بشيء');
  assert.deepEqual([nothing.groups.length, nothing.assisted], [0, undefined]);
});

test('m317: the advisor is asked once per query, within the caps, and a failure is silent', async () => {
  const kv = new MemoryKV();
  let calls = 0;
  let answer: (q: string) => Response = () => new Response(JSON.stringify({ choices: [{ message: { content: 'Here: ["عيادات", "طبيب", 7, "x", "صحة"]' } }] }), { status: 200 });
  const fetchImpl = (async (_url: unknown, init?: { body?: unknown }) => {
    calls += 1;
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { content: string }[] };
    return answer(body.messages[1]?.content ?? '');
  }) as unknown as typeof fetch;
  const assist = new SearchAssist({ apiKey: 'sk-test-key-that-is-not-a-real-one', model: 'test-model', kv, log: silentLog, fetchImpl, dailyCap: 3 });

  assert.deepEqual(await assist.keywords('عايز دكتور', 'a'), ['عيادات', 'طبيب', 'صحة']);
  // The same query — whatever its spacing or diacritics — is answered from memory.
  assert.deepEqual(await assist.keywords('عايز  دكتور', 'b'), ['عيادات', 'طبيب', 'صحة']);
  assert.equal(calls, 1);
  // Too short to be worth a call.
  assert.deepEqual(await assist.keywords('دك', 'a'), []);
  assert.equal(calls, 1);

  // A failure answers nothing and is not remembered: a later search may ask again.
  answer = () => new Response('nope', { status: 500 });
  assert.deepEqual(await assist.keywords('سؤال آخر تمامًا', 'a'), []);
  answer = () => new Response(JSON.stringify({ choices: [{ message: { content: '["استثمار"]' } }] }), { status: 200 });
  assert.deepEqual(await assist.keywords('سؤال آخر تمامًا', 'a'), ['استثمار']);
  assert.equal(calls, 3);
  // The day's ceiling (3 here) is reached: no further call until tomorrow.
  assert.deepEqual(await assist.keywords('سؤال ثالث جديد', 'a'), []);
  assert.equal(calls, 3);
  assert.deepEqual(await assist.keywords('سؤال ثالث جديد', 'a', Date.now() + 26 * 3_600_000), ['استثمار']);
  assert.equal(calls, 4);
});

test('m317: one account cannot spend the club\'s calls', async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ choices: [{ message: { content: '["كلمة"]' } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const assist = new SearchAssist({ apiKey: 'sk-test-key-that-is-not-a-real-one', model: 'test-model', kv: new MemoryKV(), log: silentLog, fetchImpl });
  for (let index = 0; index < 16; index += 1) await assist.keywords(`استعلام مختلف رقم ${index}`, 'search:c9');
  assert.equal(calls, 12);
  await assist.keywords('استعلام من حساب آخر', 'search:c10');
  assert.equal(calls, 13);
});
