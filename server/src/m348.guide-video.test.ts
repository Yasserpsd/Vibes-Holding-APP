import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { AFFILIATE_GUIDE_VIDEO } from './affiliate/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { SERVICES_SEED, withFormVideos } from './content/services.js';
import { ensureFormsSeed, FORMS_CONTENT_KEY, FORMS_SEED, SUCCESS_PARTNERS_VIDEO, type FormsContent } from './forms/content.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { MemoryKV } from './store.js';

// M348 (owner, 2026-12-10: «الي يدخل علي شركاء النجاح خليه يشوف الفيديو ده https://youtu.be/4xFJ5ha5ys0 واللي يدخل علي
// ممثلي نادي المستثمرين خليه يشوف الفيديو ده https://youtu.be/4x4FsQ-itH0 بدل الصورة… وطبعا ده للكل سواء عضو او غير
// عضو»): a guide video in the picture's place on both pages, readable WITHOUT an account, and the owner changes or
// removes each one from the dashboard with a YouTube link.
const base = { LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'team@example.com' };

const kv = new MemoryKV();
let built: BuiltApp;
let admin = '';
let caller = 0;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>, token?: string, headers: Record<string, string> = {}) =>
  built.app.inject({ method, url, payload, remoteAddress: `10.94.8.${(caller += 1) % 250}`, headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });

const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const OTHER = 'dQw4w9WgXcQ';
const FORM_VIDEO = 'forms.success-partners.video';

type ServiceRow = { key: string; videoUrl?: string };
const formVideo = async (key: string, headers: Record<string, string> = {}) => ((await call('GET', `/api/forms/${key}`, undefined, undefined, headers)).json().form as { video?: string }).video;
const serviceVideo = async (key: string) => ((await call('GET', `/api/services/${key}`)).json().service as ServiceRow).videoUrl;
const saveValue = (value: string | null, token = admin) => call('PUT', '/api/admin/content/value', { block: 'forms', path: FORM_VIDEO, value }, token);
const guide = async () => ({ video: ((await call('GET', '/api/affiliate/guide')).json() as { video: string | null }).video });
const saveConfig = (input: Record<string, unknown>) => call('POST', '/api/admin/affiliates/config', input, admin);

before(async () => {
  built = await buildApp({ config: loadConfig(base), kv, hub: new MockHubClient() });
  // The mock hub makes every verified account an admin.
  const body = { name: 'سلطان الدوسري', country: 'sa', phone: '0552913488', email: 'm348@gmail.com', password: 'secret123', persona: 'entrepreneur', jobTitle: 'مؤسس شركة' };
  const registered = await call('POST', '/api/auth/register', body);
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  admin = verified.json().token as string;
});

after(async () => {
  await built.app.close();
});

test('m348: a visitor reads the شركاء النجاح guide video with the form, in both languages', async () => {
  assert.equal(SUCCESS_PARTNERS_VIDEO, '4xFJ5ha5ys0');
  assert.equal(await formVideo('success-partners'), '4xFJ5ha5ys0');
  assert.equal(await formVideo('success-partners', { 'x-app-lang': 'en' }), '4xFJ5ha5ys0');
  // The founder's page keeps its own video; a form without one has none.
  assert.equal(await formVideo('founder-meeting'), 'Cgyc2hzwqok');
  assert.equal(await formVideo('workshop'), undefined);
});

test('m348: the service page a member lands on plays the same video, for a visitor and in the list', async () => {
  assert.equal(await serviceVideo('success-partners'), watch('4xFJ5ha5ys0'));
  const list = (await call('GET', '/api/services')).json().services as ServiceRow[];
  assert.equal(list.find((row) => row.key === 'success-partners')?.videoUrl, watch('4xFJ5ha5ys0'));
  // A service whose form has no video is left alone, and so is one without a form.
  assert.equal(list.find((row) => row.key === 'workshop')?.videoUrl ?? '', '');
  assert.equal(list.find((row) => row.key === 'pitch-deck')?.videoUrl ?? '', '');
});

test('m348: a film the owner gave the service itself is not replaced by the form\'s video', () => {
  const own = watch(OTHER);
  const content = { ...SERVICES_SEED, services: SERVICES_SEED.services.map((service) => (service.key === 'success-partners' ? { ...service, videoUrl: own } : service)) };
  const out = withFormVideos(content, FORMS_SEED.forms);
  assert.equal(out.services.find((service) => service.key === 'success-partners')?.videoUrl, own);
  // No video on the form: the service answers as it is stored.
  const bare = withFormVideos(SERVICES_SEED, FORMS_SEED.forms.map((form) => ({ ...form, video: '' })));
  assert.equal(bare.services.find((service) => service.key === 'success-partners')?.videoUrl, '');
});

test('m348: a stored block gains the video and keeps everything the owner changed', async () => {
  const store = new MemoryKV();
  const stored: FormsContent = {
    ...FORMS_SEED,
    version: 13,
    forms: FORMS_SEED.forms.map((entry) => {
      if (entry.key === 'success-partners') {
        const { video: _video, ...rest } = entry;
        return { ...rest, title: 'عنوان كتبه المالك' };
      }
      return entry.key === 'workshop' ? { ...entry, open: false } : entry;
    }),
  };
  await store.set(FORMS_CONTENT_KEY, stored);
  assert.equal(await ensureFormsSeed(store), true);
  const now = await store.get<FormsContent>(FORMS_CONTENT_KEY);
  const partners = now?.forms.find((entry) => entry.key === 'success-partners');
  assert.deepEqual([now?.version, partners?.video, partners?.title, partners?.once], [FORMS_SEED.version, '4xFJ5ha5ys0', 'عنوان كتبه المالك', true]);
  // No other form is touched: the workshop gets no video and stays closed, the founder keeps his own.
  const workshop = now?.forms.find((entry) => entry.key === 'workshop');
  assert.deepEqual([workshop?.video, workshop?.open], [undefined, false]);
  assert.equal(now?.forms.find((entry) => entry.key === 'founder-meeting')?.video, 'Cgyc2hzwqok');
  assert.equal(await ensureFormsSeed(store), false);
});

test('m348: a stored form that already carries a video field — another one, or removed — is never written over', async () => {
  for (const kept of [OTHER, '']) {
    const store = new MemoryKV();
    await store.set(FORMS_CONTENT_KEY, { ...FORMS_SEED, version: 13, forms: FORMS_SEED.forms.map((entry) => (entry.key === 'success-partners' ? { ...entry, video: kept } : entry)) });
    assert.equal(await ensureFormsSeed(store), true);
    const now = await store.get<FormsContent>(FORMS_CONTENT_KEY);
    assert.deepEqual([now?.version, now?.forms.find((entry) => entry.key === 'success-partners')?.video], [FORMS_SEED.version, kept]);
  }
});

test('m348: the dashboard lists the video as a YouTube link field and stores a pasted link as its id', async () => {
  const listed = ((await call('GET', '/api/admin/content/values', undefined, admin)).json().items as { block: string; path: string; kind: string; value: unknown; seedValue: unknown }[]).filter((item) => item.kind === 'youtube');
  assert.deepEqual(
    listed.map((item) => [item.block, item.path, item.value, item.seedValue]),
    [
      ['forms', FORM_VIDEO, '4xFJ5ha5ys0', '4xFJ5ha5ys0'],
      ['forms', 'forms.founder-meeting.video', 'Cgyc2hzwqok', 'Cgyc2hzwqok'],
    ],
  );
  // Every usual link form, and the bare id.
  for (const pasted of [`https://youtu.be/${OTHER}`, `https://www.youtube.com/watch?v=${OTHER}&t=12s`, `https://youtube.com/shorts/${OTHER}`, `  ${OTHER}  `]) {
    assert.equal((await saveValue(null)).json().value, '4xFJ5ha5ys0');
    const saved = await saveValue(pasted);
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().value, OTHER, pasted);
    assert.ok(saved.json().edit, 'the edit records who and when');
  }
  assert.equal(await formVideo('success-partners'), OTHER);
  assert.equal(await serviceVideo('success-partners'), watch(OTHER));
});

test('m348: a link that is not a YouTube video is refused in Arabic and changes nothing', async () => {
  for (const wrong of ['https://vimeo.com/123456789', 'فيديو البرنامج', 'https://www.youtube.com/@investorsclub']) {
    const refused = await saveValue(wrong);
    assert.equal(refused.statusCode, 400, wrong);
    assert.match(refused.json().error.message as string, /يوتيوب/u);
  }
  assert.equal(await formVideo('success-partners'), OTHER);
  assert.equal((await call('PUT', '/api/admin/content/value', { block: 'forms', path: FORM_VIDEO, value: OTHER })).statusCode, 401);
});

test('m348: an empty field removes the video from both pages, and it can come back', async () => {
  const removed = await saveValue('');
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal(removed.json().value, '');
  assert.equal(await formVideo('success-partners'), '');
  assert.equal((await serviceVideo('success-partners')) ?? '', '');
  // Still listed while empty, so the owner can paste a link again; «رجوع للقيمة الأصلية» brings the owner's first video back.
  const items = (await call('GET', '/api/admin/content/values', undefined, admin)).json().items as { path: string; kind: string; value: unknown }[];
  assert.deepEqual(items.filter((item) => item.path === FORM_VIDEO).map((item) => [item.kind, item.value]), [['youtube', '']]);
  // A newer seed version never brings a removed video back by itself.
  assert.equal(await ensureFormsSeed(kv), false);
  const reset = await saveValue(null);
  assert.equal(reset.json().value, '4xFJ5ha5ys0');
  assert.equal(reset.json().edit, null);
  assert.equal(await serviceVideo('success-partners'), watch('4xFJ5ha5ys0'));
});

test('m348: a visitor reads the ممثلي نادي المستثمرين guide video without an account', async () => {
  assert.equal(AFFILIATE_GUIDE_VIDEO, '4x4FsQ-itH0');
  const answer = await call('GET', '/api/affiliate/guide');
  assert.equal(answer.statusCode, 200, answer.body);
  assert.deepEqual(answer.json(), { video: '4x4FsQ-itH0', film: null, poster: null });
  // The same for the English app, and the page's own data still needs the account.
  assert.deepEqual((await call('GET', '/api/affiliate/guide', undefined, undefined, { 'x-app-lang': 'en' })).json(), { video: '4x4FsQ-itH0', film: null, poster: null });
  assert.equal((await call('GET', '/api/affiliate')).statusCode, 401);
});

test('m348: the dashboard changes the affiliate video with a link, and a save without the field keeps it', async () => {
  const before = (await call('GET', '/api/admin/affiliates', undefined, admin)).json().config as { guideVideo: string; commission: number };
  assert.equal(before.guideVideo, '4x4FsQ-itH0');
  const saved = await saveConfig({ guideVideo: `https://www.youtube.com/watch?v=${OTHER}` });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().config.guideVideo, OTHER);
  assert.deepEqual(await guide(), { video: OTHER });
  // A dashboard page loaded before this release sends the other fields only.
  assert.equal((await saveConfig({ commission: before.commission })).json().config.guideVideo, OTHER);
  assert.deepEqual(await guide(), { video: OTHER });
  // The bare id works too.
  assert.equal((await saveConfig({ guideVideo: '4x4FsQ-itH0' })).json().config.guideVideo, '4x4FsQ-itH0');
});

test('m348: a wrong affiliate link is refused, an empty one removes the video for good', async () => {
  const refused = await saveConfig({ guideVideo: 'https://example.com/video' });
  assert.equal(refused.statusCode, 400, refused.body);
  assert.match(JSON.stringify(refused.json()), /يوتيوب/u);
  assert.deepEqual(await guide(), { video: '4x4FsQ-itH0' });
  assert.equal((await saveConfig({ guideVideo: '' })).json().config.guideVideo, '');
  assert.deepEqual(await guide(), { video: null });
  // Removed stays removed across later saves of other fields (the default does not creep back).
  assert.equal((await saveConfig({ minPayoutPaid: 5 })).json().config.guideVideo, '');
  assert.deepEqual(await guide(), { video: null });
  assert.equal((await call('POST', '/api/admin/affiliates/config', { guideVideo: OTHER })).statusCode, 401);
});

test('m364c: the guide as a club film — new apps get the film and its poster, old apps keep the YouTube id', async () => {
  const AR_FILM = 'https://api.example.test/media/stream/0d93faa3-275f-48ff-be13-67437eb0b9fa/playlist.m3u8';
  const EN_FILM = 'https://api.example.test/media/stream/3916ffc9-d17f-4a7b-959c-8d0f30d388e3/playlist.m3u8';
  assert.equal((await saveConfig({ guideVideo: OTHER })).statusCode, 200);
  assert.equal((await saveConfig({ guideFilm: 'https://www.youtube.com/watch?v=abc' })).statusCode, 400);
  const saved = await saveConfig({ guideFilm: AR_FILM, guideFilmEn: EN_FILM });
  assert.equal(saved.statusCode, 200, saved.body);
  const ar = (await call('GET', '/api/affiliate/guide')).json();
  assert.deepEqual(ar, { video: OTHER, film: AR_FILM, poster: AR_FILM.replace('/playlist.m3u8', '/thumbnail.jpg') });
  const en = (await call('GET', '/api/affiliate/guide', undefined, undefined, { 'x-app-lang': 'en' })).json();
  assert.equal(en.film, EN_FILM);
  // A save of another field keeps the films; an empty field removes one (English then plays the Arabic film).
  assert.equal((await saveConfig({ minPayoutPaid: 4 })).json().config.guideFilm, AR_FILM);
  assert.equal((await saveConfig({ guideFilmEn: '' })).statusCode, 200);
  assert.equal((await call('GET', '/api/affiliate/guide', undefined, undefined, { 'x-app-lang': 'en' })).json().film, AR_FILM);
  assert.equal((await saveConfig({ guideFilm: '' })).statusCode, 200);
  assert.deepEqual((await call('GET', '/api/affiliate/guide')).json(), { video: OTHER, film: null, poster: null });
});
