import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { englishValueKey, VALUES_EN_KEY, withEnglishValues } from './content/valuesEn.js';
import { FORMS_CONTENT_KEY, FORMS_SEED, type FormsContent } from './forms/content.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { MemoryKV } from './store.js';

// M351 (owner, 2026-12-10: «فيديو عربي وفيديو انجليزي وفهمني اني لو سبته فاضي هيتم استخدام نفس الفيديو العربي»): the
// two guide videos of M348 — a form's `video` (شركاء النجاح, the founder's page) and the affiliate programme's — and a
// service's own film each have an optional English twin. The English app (`x-app-lang: en`) plays the English one
// where there is one and the Arabic otherwise; the Arabic app and the stored Arabic value are never touched.
const base = { LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'team@example.com' };

const kv = new MemoryKV();
let built: BuiltApp;
let admin = '';
let caller = 0;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>, token?: string, headers: Record<string, string> = {}) =>
  built.app.inject({ method, url, payload, remoteAddress: `10.95.1.${(caller += 1) % 250}`, headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });

const EN = { 'x-app-lang': 'en' };
const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const AR_FORM = '4xFJ5ha5ys0';
const AR_GUIDE = '4x4FsQ-itH0';
const ENGLISH = 'dQw4w9WgXcQ';
const OTHER = 'jNQXAC9IVRw';
const FORM_VIDEO = 'forms.success-partners.video';

type ValueRow = { block: string; path: string; kind: string; value: string; en?: string };
const formVideo = async (key: string, headers: Record<string, string> = {}) => ((await call('GET', `/api/forms/${key}`, undefined, undefined, headers)).json().form as { video?: string }).video;
const serviceVideo = async (key: string, headers: Record<string, string> = {}) => ((await call('GET', `/api/services/${key}`, undefined, undefined, headers)).json().service as { videoUrl?: string }).videoUrl;
const saveValue = (block: string, path: string, value: string | null, lang?: 'ar' | 'en') => call('PUT', '/api/admin/content/value', { block, path, value, ...(lang ? { lang } : {}) }, admin);
const valueRow = async (block: string, path: string) => ((await call('GET', '/api/admin/content/values', undefined, admin)).json().items as ValueRow[]).find((item) => item.block === block && item.path === path);
const guide = async (headers: Record<string, string> = {}) => ({ video: ((await call('GET', '/api/affiliate/guide', undefined, undefined, headers)).json() as { video: string | null }).video });
const saveConfig = (input: Record<string, unknown>) => call('POST', '/api/admin/affiliates/config', input, admin);

before(async () => {
  built = await buildApp({ config: loadConfig(base), kv, hub: new MockHubClient() });
  // The mock hub makes every verified account an admin.
  const body = { name: 'سلطان الدوسري', country: 'sa', phone: '0552913351', email: 'm351.guides@gmail.com', password: 'secret123', persona: 'entrepreneur', jobTitle: 'مؤسس شركة' };
  const registered = await call('POST', '/api/auth/register', body);
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  admin = verified.json().token as string;
});

after(async () => {
  await built.app.close();
});

test('m351: with no English video the English app plays the Arabic one, and the dashboard lists an empty English field', async () => {
  assert.equal(await formVideo('success-partners', EN), AR_FORM);
  assert.equal(await serviceVideo('success-partners', EN), watch(AR_FORM));
  const row = await valueRow('forms', FORM_VIDEO);
  assert.deepEqual([row?.kind, row?.value, row?.en], ['youtube', AR_FORM, '']);
  // A value that is not a video has no English twin at all.
  const price = ((await call('GET', '/api/admin/content/values', undefined, admin)).json().items as ValueRow[]).find((item) => item.kind === 'number');
  assert.equal(price && 'en' in price, false);
});

test('m351: the form\'s English video reaches the English form page and the service page; Arabic readers keep theirs', async () => {
  const saved = await saveValue('forms', FORM_VIDEO, `https://youtu.be/${ENGLISH}`, 'en');
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual([saved.json().value, saved.json().en], [AR_FORM, ENGLISH]);

  assert.equal(await formVideo('success-partners', EN), ENGLISH);
  assert.equal(await serviceVideo('success-partners', EN), watch(ENGLISH));
  const englishList = (await call('GET', '/api/services', undefined, undefined, EN)).json().services as { key: string; videoUrl?: string }[];
  assert.equal(englishList.find((row) => row.key === 'success-partners')?.videoUrl, watch(ENGLISH));

  // Arabic — and a bundle that sends no language header — is untouched, and so is the stored block.
  assert.equal(await formVideo('success-partners'), AR_FORM);
  assert.equal(await formVideo('success-partners', { 'x-app-lang': 'ar' }), AR_FORM);
  assert.equal(await serviceVideo('success-partners'), watch(AR_FORM));
  assert.equal(((await kv.get<FormsContent>(FORMS_CONTENT_KEY)) ?? FORMS_SEED).forms.find((form) => form.key === 'success-partners')?.video, AR_FORM);
  const row = await valueRow('forms', FORM_VIDEO);
  assert.deepEqual([row?.value, row?.en], [AR_FORM, ENGLISH]);
  // Another form's video has no English twin of its own: it plays its Arabic video in English.
  assert.equal(await formVideo('founder-meeting', EN), 'Cgyc2hzwqok');
});

test('m351: a save of the Arabic video — from a dashboard tab opened before this — leaves the English one alone', async () => {
  const arabic = await saveValue('forms', FORM_VIDEO, watch(OTHER));
  assert.equal(arabic.statusCode, 200, arabic.body);
  assert.equal(await formVideo('success-partners'), OTHER);
  assert.equal(await formVideo('success-partners', EN), ENGLISH);
  // The Arabic one removed: Arabic readers see the picture again, English readers still have their video.
  assert.equal((await saveValue('forms', FORM_VIDEO, '')).statusCode, 200);
  assert.equal(await formVideo('success-partners'), '');
  assert.equal(await formVideo('success-partners', EN), ENGLISH);
  assert.equal((await saveValue('forms', FORM_VIDEO, null)).statusCode, 200);
  assert.equal(await formVideo('success-partners'), AR_FORM);
});

test('m351: an emptied English field goes back to the Arabic video; a link that is not YouTube is refused', async () => {
  const refused = await saveValue('forms', FORM_VIDEO, 'https://example.com/video', 'en');
  assert.equal(refused.statusCode, 400, refused.body);
  assert.match(refused.json().error.message as string, /الفيديو الإنجليزي/);
  assert.equal(await formVideo('success-partners', EN), ENGLISH);

  assert.equal((await saveValue('forms', FORM_VIDEO, '', 'en')).statusCode, 200);
  assert.equal(await formVideo('success-partners', EN), AR_FORM);
  assert.equal((await valueRow('forms', FORM_VIDEO))?.en, '');
  assert.equal(Object.keys((await kv.get<Record<string, string>>(VALUES_EN_KEY)) ?? {}).length, 0);
  // `null` empties it too.
  assert.equal((await saveValue('forms', FORM_VIDEO, ENGLISH, 'en')).statusCode, 200);
  assert.equal((await saveValue('forms', FORM_VIDEO, null, 'en')).statusCode, 200);
  assert.equal(await formVideo('success-partners', EN), AR_FORM);
});

test('m351: a service\'s own film has an English twin too, and it wins over the form\'s video for English readers only', async () => {
  const path = 'services.success-partners.videoUrl';
  assert.equal((await valueRow('services', path))?.en, '');
  assert.equal((await saveValue('services', path, watch(ENGLISH), 'en')).statusCode, 200);
  assert.equal(await serviceVideo('success-partners', EN), watch(ENGLISH));
  // Arabic: the service has no film of its own, so the form's guide video still plays.
  assert.equal(await serviceVideo('success-partners'), watch(AR_FORM));
  assert.equal((await saveValue('services', path, 'not a link', 'en')).statusCode, 400);
  assert.equal((await saveValue('services', path, '', 'en')).statusCode, 200);
  assert.equal(await serviceVideo('success-partners', EN), watch(AR_FORM));
});

test('m351: only a video value takes an English version', async () => {
  const items = (await call('GET', '/api/admin/content/values', undefined, admin)).json().items as ValueRow[];
  const price = items.find((item) => item.kind === 'number');
  assert.ok(price);
  const refused = await saveValue(price.block, price.path, ENGLISH, 'en');
  assert.equal(refused.statusCode, 400, refused.body);
  assert.equal((await saveValue('forms', 'forms.nothing-here.video', ENGLISH, 'en')).statusCode, 400);
  // An entry for a path that is not a video, or that the block no longer has, is never laid over the block.
  const block = { forms: [{ key: 'a', title: 'نموذج', video: 'AAAAAAAAAAA' }] };
  const values = { [englishValueKey('forms', 'forms.a.video')]: 'BBBBBBBBBBB', [englishValueKey('forms', 'forms.a.title')]: 'x', [englishValueKey('forms', 'forms.gone.video')]: 'CCCCCCCCCCC', [englishValueKey('services', 'forms.a.video')]: 'DDDDDDDDDDD' };
  assert.deepEqual(withEnglishValues('forms', block, values), { forms: [{ key: 'a', title: 'نموذج', video: 'BBBBBBBBBBB' }] });
  assert.equal(withEnglishValues('forms', block, {}), block);
});

test('m351: the affiliate programme\'s English guide video — English readers only, kept by a save that does not name it', async () => {
  assert.deepEqual(await guide(EN), { video: AR_GUIDE });
  const before = (await call('GET', '/api/admin/affiliates', undefined, admin)).json().config as { guideVideo: string; guideVideoEn: string; commission: number };
  assert.deepEqual([before.guideVideo, before.guideVideoEn], [AR_GUIDE, '']);

  const saved = await saveConfig({ guideVideoEn: `https://youtu.be/${ENGLISH}` });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().config.guideVideoEn, ENGLISH);
  assert.deepEqual(await guide(EN), { video: ENGLISH });
  assert.deepEqual(await guide(), { video: AR_GUIDE });
  assert.deepEqual(await guide({ 'x-app-lang': 'ar' }), { video: AR_GUIDE });

  // A dashboard tab opened before M351 saves the Arabic video (or anything else) without the English key.
  assert.equal((await saveConfig({ guideVideo: OTHER, commission: before.commission })).json().config.guideVideoEn, ENGLISH);
  assert.deepEqual([await guide(), await guide(EN)], [{ video: OTHER }, { video: ENGLISH }]);
  // The Arabic one removed: the English one still plays for English readers.
  assert.equal((await saveConfig({ guideVideo: '' })).statusCode, 200);
  assert.deepEqual([await guide(), await guide(EN)], [{ video: null }, { video: ENGLISH }]);
  assert.equal((await saveConfig({ guideVideo: AR_GUIDE })).statusCode, 200);

  const refused = await saveConfig({ guideVideoEn: 'https://example.com/video' });
  assert.equal(refused.statusCode, 400, refused.body);
  assert.deepEqual(await guide(EN), { video: ENGLISH });

  // Emptied: back to the Arabic video.
  assert.equal((await saveConfig({ guideVideoEn: '' })).json().config.guideVideoEn, '');
  assert.deepEqual(await guide(EN), { video: AR_GUIDE });
});
