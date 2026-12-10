import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { localMedia, postMediaUrls, type Post } from './posts/service.js';
import { MemoryKV } from './store.js';

// M351 (owner, 2026-12-10: «خليني ديما في داشبورد انا اختار النسخة العربي والانجليزي… ارفع صورة عربي وصورة انجليزي…
// وفيديو عربي وفيديو انجليزي وفهمني اني لو سبته فاضي هيتم استخدام نفس الفيديو العربي»): a post's cover, square picture
// and video each have an optional English twin. The English app (`x-app-lang: en`) reads the English one where there
// is one and the Arabic otherwise — in the SAME keys, so every released bundle works unchanged.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });

let built: BuiltApp;
let admin = '';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const send = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>, token?: string) => built.app.inject({ method, url, payload, headers: bearer(token) });

type Video = { url: string; poster: string | null } | null;
type Shown = { id: string; cover: string | null; square: string | null; images: string[]; youtubeId: string | null; video: Video };
type Stored = Shown & { enMedia?: { cover: string | null; square: string | null; youtubeId: string | null; video: Video } | null };

const read = async (id: string, lang?: 'ar' | 'en') =>
  (await built.app.inject({ method: 'GET', url: `/api/posts/${id}`, headers: lang ? { 'x-app-lang': lang } : {} })).json().post as Shown;
const stored = async (id: string) => ((await built.app.inject({ method: 'GET', url: '/api/admin/posts', headers: bearer(admin) })).json().posts as Stored[]).find((post) => post.id === id);

const cover = 'https://example.com/cover-ar.jpg';
const square = 'https://example.com/square-ar.jpg';
const inside = ['https://example.com/a.jpg', 'https://example.com/b.jpg'];
const coverEn = 'https://example.com/cover-en.jpg';
const squareEn = 'https://example.com/square-en.jpg';
const AR_VIDEO = '4xFJ5ha5ys0';
const EN_VIDEO = 'dQw4w9WgXcQ';
const base = { title: 'فرصة شراكة', status: 'published', kind: 'post', cover, square, images: inside, video: `https://youtu.be/${AR_VIDEO}` };

before(async () => {
  built = await buildApp({ config, kv: new MemoryKV(), hub: new MockHubClient(), fetchImpl: (async () => new Response('{}')) as typeof fetch });
  const registered = await send('POST', '/api/auth/register', { name: 'ناصر العلي', country: 'sa', phone: '0558527351', email: 'm351.posts@gmail.com', password: 'secret123', persona: 'investor', bio: 'حساب لاختبار النسخة الإنجليزية من الصور والفيديو.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  admin = verified.json().token as string;
});

after(async () => {
  await built.app.close();
});

test('M351: a post without English media reads the same in both languages — exactly as before', async () => {
  const created = await send('POST', '/api/admin/posts', base, admin);
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().post.id as string;
  const arabic = await read(id);
  const english = await read(id, 'en');
  for (const shown of [arabic, english]) {
    assert.deepEqual([shown.cover, shown.square, shown.youtubeId, shown.video], [cover, square, AR_VIDEO, null]);
    assert.deepEqual(shown.images, [cover, ...inside]);
  }
  assert.equal((await stored(id))?.enMedia ?? null, null);
});

test('M351: the English app reads the English cover, square and video; the Arabic app and a bundle with no language header read the Arabic ones', async () => {
  const created = await send('POST', '/api/admin/posts', { ...base, englishMedia: { cover: coverEn, square: squareEn, video: `https://www.youtube.com/watch?v=${EN_VIDEO}` } }, admin);
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().post.id as string;
  assert.deepEqual((await stored(id))?.enMedia, { cover: coverEn, square: squareEn, youtubeId: EN_VIDEO, video: null });

  const english = await read(id, 'en');
  assert.deepEqual([english.cover, english.square, english.youtubeId], [coverEn, squareEn, EN_VIDEO]);
  // What an older English bundle reads: the cover is the first image — the English one.
  assert.deepEqual(english.images, [coverEn, ...inside]);

  for (const shown of [await read(id), await read(id, 'ar')]) {
    assert.deepEqual([shown.cover, shown.square, shown.youtubeId], [cover, square, AR_VIDEO]);
    assert.deepEqual(shown.images, [cover, ...inside]);
  }

  // The list and the search carry the same choice.
  const listed = ((await built.app.inject({ method: 'GET', url: '/api/posts?limit=20', headers: { 'x-app-lang': 'en' } })).json().posts as Shown[]).find((post) => post.id === id);
  assert.deepEqual([listed?.cover, listed?.square], [coverEn, squareEn]);
  const arabicList = ((await built.app.inject({ method: 'GET', url: '/api/posts?limit=20' })).json().posts as Shown[]).find((post) => post.id === id);
  assert.deepEqual([arabicList?.cover, arabicList?.square], [cover, square]);
});

test('M351: each English part falls back by itself to the Arabic one', async () => {
  // Only an English video: the pictures stay the Arabic ones.
  const onlyVideo = (await send('POST', '/api/admin/posts', { ...base, englishMedia: { video: EN_VIDEO } }, admin)).json().post.id as string;
  const first = await read(onlyVideo, 'en');
  assert.deepEqual([first.cover, first.square, first.youtubeId], [cover, square, EN_VIDEO]);

  // Only an English square: the cover and the video stay the Arabic ones.
  const onlySquare = (await send('POST', '/api/admin/posts', { ...base, englishMedia: { square: squareEn } }, admin)).json().post.id as string;
  const second = await read(onlySquare, 'en');
  assert.deepEqual([second.cover, second.square, second.youtubeId], [cover, squareEn, AR_VIDEO]);

  // An English cover with no English square: the tile crops the English cover — the Arabic-lettered square is not
  // put on an English post.
  const onlyCover = (await send('POST', '/api/admin/posts', { ...base, englishMedia: { cover: coverEn } }, admin)).json().post.id as string;
  const third = await read(onlyCover, 'en');
  assert.deepEqual([third.cover, third.square, third.youtubeId], [coverEn, null, AR_VIDEO]);
  assert.equal((await read(onlyCover)).square, square);
});

test('M351: one English video replaces the Arabic video as a whole (link and file)', () => {
  const file = { url: 'https://example.com/ar.mp4', poster: 'https://example.com/ar-poster.jpg' };
  const fileEn = { url: 'https://example.com/en.mp4', poster: null };
  const post = { cover, square, youtubeId: AR_VIDEO, video: file, enMedia: { cover: null, square: null, youtubeId: null, video: fileEn } } satisfies Pick<Post, 'cover' | 'square' | 'youtubeId' | 'video' | 'enMedia'>;
  // The English reader gets the English file alone — not the Arabic YouTube video beside it.
  assert.deepEqual(localMedia(post, 'en'), { cover, square, youtubeId: null, video: fileEn });
  assert.deepEqual(localMedia(post, 'ar'), { cover, square, youtubeId: AR_VIDEO, video: file });
  // No English video at all: both Arabic ones.
  assert.deepEqual(localMedia({ ...post, enMedia: { cover: coverEn, square: null, youtubeId: null, video: null } }, 'en'), { cover: coverEn, square: null, youtubeId: AR_VIDEO, video: file });
  assert.deepEqual(localMedia({ ...post, enMedia: null }, 'en'), { cover, square, youtubeId: AR_VIDEO, video: file });
});

test('M351: an edit that says nothing about the English media keeps them; null or empty parts remove them', async () => {
  const media = { cover: coverEn, square: squareEn, video: EN_VIDEO };
  const id = (await send('POST', '/api/admin/posts', { ...base, englishMedia: media }, admin)).json().post.id as string;

  // A dashboard tab opened before M351 sends no `englishMedia` key.
  const silent = await send('PUT', `/api/admin/posts/${id}`, { ...base, title: 'فرصة شراكة (معدّلة)' }, admin);
  assert.equal(silent.statusCode, 200, silent.body);
  assert.deepEqual((await stored(id))?.enMedia, { cover: coverEn, square: squareEn, youtubeId: EN_VIDEO, video: null });
  assert.equal((await read(id, 'en')).cover, coverEn);

  // One part emptied: only that part goes back to the Arabic.
  const partial = await send('PUT', `/api/admin/posts/${id}`, { ...base, englishMedia: { ...media, cover: null } }, admin);
  assert.equal(partial.statusCode, 200, partial.body);
  const afterPartial = await read(id, 'en');
  assert.deepEqual([afterPartial.cover, afterPartial.square, afterPartial.youtubeId], [cover, squareEn, EN_VIDEO]);

  // Everything emptied: nothing is stored, and the English reader sees the Arabic media.
  const emptied = await send('PUT', `/api/admin/posts/${id}`, { ...base, englishMedia: { cover: null, square: null, video: '', videoFile: null } }, admin);
  assert.equal(emptied.statusCode, 200, emptied.body);
  assert.equal((await stored(id))?.enMedia ?? null, null);
  const afterEmpty = await read(id, 'en');
  assert.deepEqual([afterEmpty.cover, afterEmpty.square, afterEmpty.youtubeId], [cover, square, AR_VIDEO]);

  const back = await send('PUT', `/api/admin/posts/${id}`, { ...base, englishMedia: media }, admin);
  assert.equal(back.statusCode, 200, back.body);
  const removed = await send('PUT', `/api/admin/posts/${id}`, { ...base, englishMedia: null }, admin);
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal((await stored(id))?.enMedia ?? null, null);
});

test('M351: an English video link that is not YouTube is refused with a sentence, and nothing is saved', async () => {
  const refused = await send('POST', '/api/admin/posts', { ...base, englishMedia: { video: 'https://example.com/video' } }, admin);
  assert.equal(refused.statusCode, 400, refused.body);
  assert.match(refused.json().error.message as string, /الفيديو الإنجليزي/);
  const badLink = await send('POST', '/api/admin/posts', { ...base, englishMedia: { cover: 'not a link' } }, admin);
  assert.equal(badLink.statusCode, 400, badLink.body);
});

test('M351: the English files belong to the post — the unused-files sweep keeps them', () => {
  const post = { cover, square, images: inside, video: null, enMedia: { cover: coverEn, square: squareEn, youtubeId: EN_VIDEO, video: { url: 'https://example.com/en.mp4', poster: 'https://example.com/en-poster.jpg' } } } satisfies Pick<Post, 'cover' | 'square' | 'images' | 'video' | 'enMedia'>;
  assert.deepEqual(postMediaUrls(post), [cover, square, ...inside, coverEn, squareEn, 'https://example.com/en.mp4', 'https://example.com/en-poster.jpg']);
  assert.deepEqual(postMediaUrls({ ...post, enMedia: null }), [cover, square, ...inside]);
});

test('M351: a popup shows the English cover to an English reader', async () => {
  const created = await send('POST', '/api/admin/posts', { title: 'عرض العضوية', status: 'published', kind: 'popup', cover, images: [], englishMedia: { cover: coverEn } }, admin);
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().post.id as string;
  const popups = async (lang?: string) => ((await built.app.inject({ method: 'GET', url: '/api/popups', headers: lang ? { 'x-app-lang': lang } : {} })).json().popups as { id: string; image: string | null }[]).find((popup) => popup.id === id);
  assert.equal((await popups('en'))?.image, coverEn);
  assert.equal((await popups())?.image, cover);
});
