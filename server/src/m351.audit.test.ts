import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { localPictures } from './agenda/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { MemoryKV } from './store.js';

// M351, the audit part (owner, 2026-12-10: «خليني ديما في داشبورد انا اختار النسخة العربي والانجليزي»): the other
// picture and video fields of the dashboard that took the same pair — an agenda event's two pictures, every slot of
// «صور التطبيق» (the HQ gallery and the opportunity card were read in Arabic only), and a meetup's film.
const base = { LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' };

let built: BuiltApp;
let admin = '';
let caller = 0;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>, token?: string, headers: Record<string, string> = {}) =>
  built.app.inject({ method, url, payload, remoteAddress: `10.95.2.${(caller += 1) % 250}`, headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });

const EN = { 'x-app-lang': 'en' };
const hero = 'https://example.com/hero-ar.jpg';
const card = 'https://example.com/card-ar.jpg';
const heroEn = 'https://example.com/hero-en.jpg';
const cardEn = 'https://example.com/card-en.jpg';
const soon = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);

type Pictures = { id: string; imageUrl: string | null; coverUrl: string | null };
const eventFor = async (id: string, headers: Record<string, string> = {}) => (await call('GET', `/api/agenda/${id}`, undefined, undefined, headers)).json().event as Pictures;
const pair = (event: Pictures) => [event.imageUrl, event.coverUrl];

before(async () => {
  built = await buildApp({ config: loadConfig(base), kv: new MemoryKV(), hub: new MockHubClient() });
  const body = { name: 'ماجد الحربي', country: 'sa', phone: '0552913352', email: 'm351.audit@gmail.com', password: 'secret123', persona: 'entrepreneur', jobTitle: 'مؤسس شركة' };
  const registered = await call('POST', '/api/auth/register', body);
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  admin = verified.json().token as string;
});

after(async () => {
  await built.app.close();
});

test('m351: an agenda event shows its English pictures to the English app, and the Arabic ones to everyone else', async () => {
  const created = await call('POST', '/api/admin/agenda', { title: 'ورشة التمويل', date: soon, mode: 'both', feeSar: 0, open: false, imageUrl: hero, coverUrl: card, imageUrlEn: heroEn, coverUrlEn: cardEn }, admin);
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().event.id as string;
  assert.deepEqual(pair(await eventFor(id, EN)), [heroEn, cardEn]);
  assert.deepEqual(pair(await eventFor(id)), [hero, card]);
  assert.deepEqual(pair(await eventFor(id, { 'x-app-lang': 'ar' })), [hero, card]);
  const listed = ((await call('GET', '/api/agenda', undefined, undefined, EN)).json().events as Pictures[]).find((event) => event.id === id);
  assert.deepEqual(listed && pair(listed), [heroEn, cardEn]);

  // An edit that does not name the English pictures (a dashboard tab opened before this) keeps them.
  const silent = await call('PUT', `/api/admin/agenda/${id}`, { title: 'ورشة التمويل (معدّلة)', imageUrl: hero, coverUrl: card }, admin);
  assert.equal(silent.statusCode, 200, silent.body);
  assert.deepEqual(pair(await eventFor(id, EN)), [heroEn, cardEn]);

  // Emptied: each one goes back to the Arabic by itself.
  assert.equal((await call('PUT', `/api/admin/agenda/${id}`, { coverUrlEn: null }, admin)).statusCode, 200);
  // An English hero with no English card picture: the card is left to the English hero.
  assert.deepEqual(pair(await eventFor(id, EN)), [heroEn, null]);
  assert.equal((await call('PUT', `/api/admin/agenda/${id}`, { imageUrlEn: null }, admin)).statusCode, 200);
  assert.deepEqual(pair(await eventFor(id, EN)), [hero, card]);
  assert.deepEqual(pair(await eventFor(id)), [hero, card]);
});

test('m351: each English event picture falls back by itself', () => {
  assert.deepEqual(localPictures({ imageUrl: hero, coverUrl: card }, 'en'), { imageUrl: hero, coverUrl: card });
  assert.deepEqual(localPictures({ imageUrl: hero, coverUrl: card, coverUrlEn: cardEn }, 'en'), { imageUrl: hero, coverUrl: cardEn });
  assert.deepEqual(localPictures({ imageUrl: hero, coverUrl: card, imageUrlEn: heroEn }, 'en'), { imageUrl: heroEn, coverUrl: null });
  assert.deepEqual(localPictures({ imageUrl: hero, coverUrl: card, imageUrlEn: heroEn, coverUrlEn: cardEn }, 'ar'), { imageUrl: hero, coverUrl: card });
  assert.deepEqual(localPictures({}, 'en'), { imageUrl: null, coverUrl: null });
});

test('m351: every slot of «صور التطبيق» has an English picture — the HQ gallery and the opportunity card too', async () => {
  const save = (key: string, url: string | null, lang?: 'en') => call('PUT', '/api/admin/content/image', { key, url, ...(lang ? { lang } : {}) }, admin);
  const photos = async (headers: Record<string, string> = {}) => (await call('GET', '/api/hq', undefined, undefined, headers)).json().photos as string[];
  const opportunity = async (headers: Record<string, string> = {}) => ((await call('GET', '/api/golden', undefined, undefined, headers)).json().opportunity as { imageUrl: string | null }).imageUrl;

  assert.equal((await save('hq.1', 'https://cdn.example.test/media/hq-1.webp')).statusCode, 200);
  assert.equal((await save('hq.2', 'https://cdn.example.test/media/hq-2.webp')).statusCode, 200);
  assert.equal((await save('golden.opportunity', 'https://cdn.example.test/media/opp.webp')).statusCode, 200);
  // No English picture yet: both languages see the same.
  assert.deepEqual(await photos(EN), await photos());
  assert.equal(await opportunity(EN), 'https://cdn.example.test/media/opp.webp');

  assert.equal((await save('hq.2', 'https://cdn.example.test/media/hq-2-en.webp', 'en')).statusCode, 200);
  assert.equal((await save('golden.opportunity', 'https://cdn.example.test/media/opp-en.webp', 'en')).statusCode, 200);
  assert.deepEqual(await photos(EN), ['https://cdn.example.test/media/hq-1.webp', 'https://cdn.example.test/media/hq-2-en.webp']);
  assert.deepEqual(await photos(), ['https://cdn.example.test/media/hq-1.webp', 'https://cdn.example.test/media/hq-2.webp']);
  assert.equal(await opportunity(EN), 'https://cdn.example.test/media/opp-en.webp');
  assert.equal(await opportunity(), 'https://cdn.example.test/media/opp.webp');

  // The dashboard's catalogue carries both pictures of the slot.
  const slot = ((await call('GET', '/api/admin/content/images', undefined, admin)).json().slots as { key: string; url: string | null; urlEn: string | null }[]).find((entry) => entry.key === 'hq.2');
  assert.deepEqual([slot?.url, slot?.urlEn], ['https://cdn.example.test/media/hq-2.webp', 'https://cdn.example.test/media/hq-2-en.webp']);

  // Removed: the Arabic picture again.
  assert.equal((await save('hq.2', null, 'en')).statusCode, 200);
  assert.deepEqual(await photos(EN), await photos());
});

test('m351: a meetup\'s film has an English version from «القيم والأسعار»', async () => {
  type Meetup = { key: string; videoUrl: string };
  const film = async (headers: Record<string, string> = {}) => ((await call('GET', '/api/meetups', undefined, undefined, headers)).json().meetups as Meetup[]).find((meetup) => meetup.key === 'five-minutes')?.videoUrl;
  const arabic = await film();
  assert.ok(arabic);
  assert.equal(await film(EN), arabic);
  const english = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  const saved = await call('PUT', '/api/admin/content/value', { block: 'meetups', path: 'meetups.five-minutes.videoUrl', value: english, lang: 'en' }, admin);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(await film(EN), english);
  assert.equal(await film(), arabic);
});
