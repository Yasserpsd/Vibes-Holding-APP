import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import Fastify from 'fastify';

import type { AuthService } from './auth/service.js';
import { BunnyStream } from './media/bunny.js';
import { STREAM_COVERS_KEY, StreamCoverStore, coverTag } from './media/covers.js';
import { mediaRoutes } from './media/routes.js';
import { MediaService } from './media/service.js';
import { DiskMediaStore } from './media/store.js';
import { MemoryKV } from './store.js';

const ORIGIN = 'https://api.example.test';
const AR = '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b';
const EN = '4f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6c';
const COVER = `${ORIGIN}/media/posts/2026/12/1b2c3d4e-0000-4000-8000-000000000001.jpg`;

let dir = '';
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'm364-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

function service(): MediaService {
  return new MediaService({
    store: new DiskMediaStore(dir, ORIGIN),
    origins: [ORIGIN],
    maxImageBytes: 10 * 1024 * 1024,
    maxVideoBytes: 200 * 1024 * 1024,
    stream: new BunnyStream({ libraryId: '1', apiKey: 'k', cdnHost: 'vz-test.b-cdn.net', fetch: async () => new Response('', { status: 404 }) }),
    enabled: true,
    referenced: async () => new Set(),
    sweepEnabled: false,
    log: Fastify().log,
  });
}

test('a film with a cover: its poster link leads to the cover, the film keeps playing from Bunny', async () => {
  const kv = new MemoryKV();
  const covers = new StreamCoverStore(kv, 0);
  const media = service();
  media.useCovers(async (id) => (await covers.get(id))?.url ?? null);
  const app = Fastify();
  await app.register(mediaRoutes, { service: media, auth: {} as AuthService, covers });

  const before = await app.inject({ method: 'GET', url: `/media/stream/${AR}/thumbnail.jpg` });
  assert.match(String(before.headers.location), /vz-test\.b-cdn\.net/);

  const cover = await covers.set(AR, COVER, new Date('2026-12-15T10:00:00Z'));
  const tag = coverTag(cover);
  for (const url of [`/media/stream/${AR}/thumbnail.jpg`, `/media/stream/${AR}/${tag}/thumbnail.jpg`]) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, `${COVER}?w=960`);
  }
  const film = await app.inject({ method: 'GET', url: `/media/stream/${AR}/${tag}/playlist.m3u8` });
  assert.equal(film.statusCode, 302);
  assert.match(String(film.headers.location), /vz-test\.b-cdn\.net\/.*playlist\.m3u8/);
  // The English twin has no cover: Bunny's frame stays.
  assert.match(String((await app.inject({ method: 'GET', url: `/media/stream/${EN}/thumbnail.jpg` })).headers.location), /vz-test\.b-cdn\.net/);
  // A tag that is not a cover tag is not a route.
  assert.equal((await app.inject({ method: 'GET', url: `/media/stream/${AR}/../playlist.m3u8x` })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: `/media/stream/${AR}/zz/playlist.m3u8` })).statusCode, 404);

  await covers.remove(AR);
  assert.match(String((await app.inject({ method: 'GET', url: `/media/stream/${AR}/thumbnail.jpg` })).headers.location), /vz-test\.b-cdn\.net/);
  assert.deepEqual(await kv.get(STREAM_COVERS_KEY), {});
});

test('the home response tags only the films that have a cover, so a phone fetches the new poster', async () => {
  const kv = new MemoryKV();
  const covers = new StreamCoverStore(kv, 0);
  const cover = await covers.set(AR, COVER, new Date('2026-12-15T10:00:00Z'));
  const home = {
    title: 'نص',
    personas: {
      neutral: { videoUrl: `${ORIGIN}/media/stream/${AR}/playlist.m3u8` },
      investor: { videoUrl: `${ORIGIN}/media/stream/${EN}/playlist.m3u8` },
      entrepreneur: { videoUrl: 'https://www.youtube.com/watch?v=abc' },
    },
    order: ['a', 'b'],
    count: 3,
  };
  const tagged = await covers.tagLinks(home);
  assert.equal(tagged.personas.neutral.videoUrl, `${ORIGIN}/media/stream/${AR}/${coverTag(cover)}/playlist.m3u8`);
  assert.equal(tagged.personas.investor.videoUrl, home.personas.investor.videoUrl);
  assert.equal(tagged.personas.entrepreneur.videoUrl, home.personas.entrepreneur.videoUrl);
  assert.deepEqual(tagged.order, ['a', 'b']);
  assert.equal(tagged.count, 3);
  // The app's own poster rule (HomeTopVideo) on the tagged film link lands on the tagged poster route.
  const poster = tagged.personas.neutral.videoUrl.replace(/\/playlist\.m3u8(\?.*)?$/u, '/thumbnail.jpg');
  assert.equal(poster, `${ORIGIN}/media/stream/${AR}/${coverTag(cover)}/thumbnail.jpg`);
  // A new cover = a new tag.
  const next = await covers.set(AR, COVER, new Date('2026-12-16T10:00:00Z'));
  assert.notEqual(coverTag(next), coverTag(cover));
});
