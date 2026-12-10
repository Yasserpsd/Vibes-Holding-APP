import assert from 'node:assert/strict';
import { before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { postMediaUrls } from './posts/service.js';
import { MemoryKV } from './store.js';

// M349 (owner, 2026-12-10: «اعملهم زي مربعات كده جنب بعض… وفي داشبورد اعملي خانة… صورة مربعة»): a post carries an
// optional square picture for the app's list tile. It is a key of its own: the cover and `images` reach the app
// exactly as before, so a bundle that knows nothing about it is untouched.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });

let app: BuiltApp['app'];
let adminToken = '';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const send = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>, token?: string) => app.inject({ method, url, payload, headers: bearer(token) });

type Shown = { id: string; cover: string | null; square: string | null; images: string[] };

const cover = 'https://example.com/wide-cover.jpg';
const square = 'https://example.com/square.jpg';
const inside = ['https://example.com/a.jpg', 'https://example.com/b.jpg'];

before(async () => {
  app = (await buildApp({ config, kv: new MemoryKV(), hub: new MockHubClient(), fetchImpl: (async () => new Response('{}')) as typeof fetch })).app;
  const registered = await send('POST', '/api/auth/register', { name: 'ناصر العلي', country: 'sa', phone: '0558527849', email: 'm349.admin@gmail.com', password: 'secret123', persona: 'investor', bio: 'حساب لاختبار الصورة المربعة.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  adminToken = verified.json().token as string;
});

test('M349: the square picture is saved apart, and the cover and images reach the app as before', async () => {
  const created = await send('POST', '/api/admin/posts', { title: 'فرصة شراكة', status: 'published', kind: 'post', cover, square, images: inside }, adminToken);
  assert.equal(created.statusCode, 201, created.body);
  const saved = created.json().post as Shown;
  assert.equal(saved.square, square);
  assert.equal(saved.cover, cover);
  assert.deepEqual(saved.images, inside);

  const shown = (await app.inject({ method: 'GET', url: `/api/posts/${saved.id}` })).json().post as Shown;
  assert.equal(shown.square, square);
  assert.equal(shown.cover, cover);
  // What an older bundle reads: the cover first, then the content pictures — the square is nowhere among them.
  assert.deepEqual(shown.images, [cover, ...inside]);

  const listed = ((await app.inject({ method: 'GET', url: '/api/posts?limit=10' })).json().posts as Shown[]).find((post) => post.id === saved.id);
  assert.equal(listed?.square, square);
  assert.deepEqual(listed?.images, [cover, ...inside]);
});

test('M349: a post without a square picture says so, and the app keeps its cover', async () => {
  const created = await send('POST', '/api/admin/posts', { title: 'ثلاثون يومًا من الإنجاز', status: 'published', kind: 'post', cover, images: [] }, adminToken);
  assert.equal(created.statusCode, 201, created.body);
  const shown = (await app.inject({ method: 'GET', url: `/api/posts/${created.json().post.id}` })).json().post as Shown;
  assert.equal(shown.square, null);
  assert.equal(shown.cover, cover);
  assert.deepEqual(shown.images, [cover]);
});

test('M349: the dashboard replaces and removes the square picture; an edit that says nothing about it keeps it', async () => {
  const created = await send('POST', '/api/admin/posts', { title: 'لقاء الأعضاء', status: 'published', kind: 'post', cover, square, images: inside }, adminToken);
  const id = created.json().post.id as string;
  const other = 'https://example.com/square-2.jpg';

  const replaced = await send('PUT', `/api/admin/posts/${id}`, { title: 'لقاء الأعضاء', status: 'published', kind: 'post', cover, square: other, images: inside }, adminToken);
  assert.equal(replaced.statusCode, 200, replaced.body);
  assert.equal(((await app.inject({ method: 'GET', url: `/api/posts/${id}` })).json().post as Shown).square, other);

  // A dashboard tab opened before M349 sends no `square` key: the picture stays.
  const silent = await send('PUT', `/api/admin/posts/${id}`, { title: 'لقاء الأعضاء (معدّل)', status: 'published', kind: 'post', cover, images: inside }, adminToken);
  assert.equal(silent.statusCode, 200, silent.body);
  assert.equal(((await app.inject({ method: 'GET', url: `/api/posts/${id}` })).json().post as Shown).square, other);

  const removed = await send('PUT', `/api/admin/posts/${id}`, { title: 'لقاء الأعضاء', status: 'published', kind: 'post', cover, square: null, images: inside }, adminToken);
  assert.equal(removed.statusCode, 200, removed.body);
  const after = (await app.inject({ method: 'GET', url: `/api/posts/${id}` })).json().post as Shown;
  assert.equal(after.square, null);
  // Removing the square touches nothing else.
  assert.equal(after.cover, cover);
  assert.deepEqual(after.images, [cover, ...inside]);
});

test('M349: a square picture that is not a link is refused', async () => {
  const refused = await send('POST', '/api/admin/posts', { title: 'صورة غير صالحة', status: 'draft', kind: 'post', square: 'not-a-link', images: [] }, adminToken);
  assert.equal(refused.statusCode, 400, refused.body);
});

test('M349: the square picture counts as the post\'s media, so the orphan sweep keeps its file', () => {
  const urls = postMediaUrls({ cover, square, images: inside, video: null });
  assert.deepEqual(urls, [cover, square, ...inside]);
  // A post stored before M349 has no key at all.
  assert.deepEqual(postMediaUrls({ cover, images: inside, video: null }), [cover, ...inside]);
});
