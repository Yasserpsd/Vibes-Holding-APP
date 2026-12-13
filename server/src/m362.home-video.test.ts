import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { ensureHomeSeed, HOME_CONTENT_KEY, HOME_SEED, HOME_VIDEO_PERSONAS, type HomeContent } from './content/home.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { MemoryKV } from './store.js';

/** M362: the film at the top of each persona's home, edited from the dashboard with its English twin. */

const kv = new MemoryKV();
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });
let app: Awaited<ReturnType<typeof buildApp>>['app'];
let token = '';
const AR = 'https://vz-test.b-cdn.net/aaaa-bbbb/playlist.m3u8';
const EN = 'https://vz-test.b-cdn.net/cccc-dddd/playlist.m3u8';

before(async () => {
  app = (await buildApp({ config, kv, hub: new MockHubClient() })).app;
  const registered = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'يوسف الدوسري', country: 'sa', phone: '0558318762', email: 'm362.admin@gmail.com', password: 'secret123', persona: 'entrepreneur', jobTitle: 'مؤسس شركة' } });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE } });
  token = verified.json().token as string;
});

after(async () => {
  await app.close();
});

const home = async (lang?: string) => (await app.inject({ method: 'GET', url: '/api/home', headers: lang ? { 'x-app-lang': lang } : {} })).json() as HomeContent;
const save = (path: string, value: string | null, lang?: 'en') =>
  app.inject({ method: 'PUT', url: '/api/admin/content/value', payload: { block: 'home', path, value, ...(lang ? { lang } : {}) }, headers: { authorization: `Bearer ${token}` } });

test('every persona with a home film starts empty, and the dashboard lists the three as url values', async () => {
  const block = await home();
  for (const persona of HOME_VIDEO_PERSONAS) assert.equal(block.personas?.[persona]?.videoUrl, '', persona);
  const items = (await app.inject({ method: 'GET', url: '/api/admin/content/values', headers: { authorization: `Bearer ${token}` } })).json().items as { block: string; path: string; kind: string }[];
  for (const persona of HOME_VIDEO_PERSONAS) {
    const item = items.find((entry) => entry.block === 'home' && entry.path === `personas.${persona}.videoUrl`);
    assert.equal(item?.kind, 'url', persona);
  }
});

test('the Arabic film and its English twin reach their own app; removing them brings the pictures back', async () => {
  assert.equal((await save('personas.entrepreneur.videoUrl', AR)).statusCode, 200);
  assert.equal((await home()).personas?.entrepreneur?.videoUrl, AR);
  assert.equal((await home('en')).personas?.entrepreneur?.videoUrl, AR, 'no English twin yet = the Arabic film');
  assert.equal((await save('personas.entrepreneur.videoUrl', EN, 'en')).statusCode, 200);
  assert.equal((await home('en')).personas?.entrepreneur?.videoUrl, EN);
  assert.equal((await home()).personas?.entrepreneur?.videoUrl, AR, 'the Arabic app keeps its own');
  assert.equal((await home()).personas?.investor?.videoUrl, '', 'one persona at a time');
  assert.equal((await save('personas.entrepreneur.videoUrl', '', 'en')).statusCode, 200);
  assert.equal((await save('personas.entrepreneur.videoUrl', '')).statusCode, 200);
  assert.equal((await home()).personas?.entrepreneur?.videoUrl, '');
  assert.equal((await home('en')).personas?.entrepreneur?.videoUrl, '');
});

test('a stored block from before M362 gains the three fields in place, keeping the owner values', async () => {
  const old = structuredClone(HOME_SEED) as HomeContent;
  for (const persona of HOME_VIDEO_PERSONAS) delete old.personas?.[persona]?.videoUrl;
  old.hero = { ...old.hero, title: 'عنوان عدّله المالك' };
  const store = new MemoryKV();
  await store.set(HOME_CONTENT_KEY, old);
  assert.equal(await ensureHomeSeed(store), true);
  const patched = (await store.get<HomeContent>(HOME_CONTENT_KEY))!;
  assert.equal(patched.hero.title, 'عنوان عدّله المالك');
  for (const persona of HOME_VIDEO_PERSONAS) assert.equal(patched.personas?.[persona]?.videoUrl, '', persona);
  assert.equal(await ensureHomeSeed(store), false, 'a second start changes nothing');
});
