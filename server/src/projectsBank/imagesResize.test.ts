import assert from 'node:assert/strict';
import { test } from 'node:test';

import sharp from 'sharp';

import { PbImageProxy } from './images.js';

// Owner, 2026-12-10 («نفذ تصغير صور بنك المشاريع»): the Projects Bank pictures leave resized as WebP, like the
// club's own pictures; anything that cannot be resized still leaves as the site sent it.

const cover = async (): Promise<Buffer> =>
  sharp({ create: { width: 768, height: 768, channels: 3, background: { r: 120, g: 120, b: 120 }, noise: { type: 'gaussian', mean: 128, sigma: 40 } } })
    .png()
    .toBuffer();

/** A site that answers every URL with the same bytes, counting the requests. */
const site = (body: Buffer, type: string) => {
  const state = { calls: 0 };
  const fetchImpl = (async () => {
    state.calls += 1;
    return new Response(new Uint8Array(body), { status: 200, headers: { 'content-type': type } });
  }) as unknown as typeof fetch;
  return { state, fetchImpl };
};

test('a cover leaves as WebP at the asked width, smaller than the original, never enlarged', async () => {
  const original = await cover();
  const { state, fetchImpl } = site(original, 'image/png');
  const proxy = await PbImageProxy.withResize(fetchImpl);

  const small = await proxy.sized('https://site.test/a.png', 480);
  assert.ok(small);
  assert.equal(small.type, 'image/webp');
  assert.equal((await sharp(small.buffer).metadata()).width, 480);
  assert.ok(small.buffer.byteLength < original.byteLength / 2, `${small.buffer.byteLength} of ${original.byteLength}`);

  // The default width (960) is above the site's 768 px: re-encoded, not stretched.
  const full = await proxy.sized('https://site.test/a.png', 960);
  assert.ok(full);
  assert.equal(full.type, 'image/webp');
  assert.equal((await sharp(full.buffer).metadata()).width, 768);
  assert.ok(full.buffer.byteLength < original.byteLength);

  // One fetch from the site serves every width, and a width is encoded once.
  const again = await proxy.sized('https://site.test/a.png', 480);
  assert.equal(again?.buffer, small.buffer);
  assert.equal(state.calls, 1);
});

test('the warm-up prepares the default width, so the first member waits on nothing', async () => {
  const { state, fetchImpl } = site(await cover(), 'image/png');
  let encodes = 0;
  const proxy = new PbImageProxy(fetchImpl, async (buffer, width) => {
    encodes += 1;
    return sharp(buffer).resize({ width, withoutEnlargement: true }).webp().toBuffer();
  });
  await proxy.warm(['https://site.test/a.png', 'https://site.test/b.png'], 960);
  assert.equal(state.calls, 2);
  assert.equal(encodes, 2);
  assert.equal((await proxy.sized('https://site.test/a.png', 960))?.type, 'image/webp');
  assert.equal(encodes, 2, 'served from what the warm-up made');
  // A second warm-up inside the fresh window touches neither the site nor the encoder.
  await proxy.warm(['https://site.test/a.png', 'https://site.test/b.png'], 960);
  assert.equal(state.calls, 2);
  assert.equal(encodes, 2);
});

test('what cannot be resized leaves as the site sent it', async () => {
  const original = await cover();

  // No sharp on the machine: the old behaviour.
  const plain = new PbImageProxy(site(original, 'image/png').fetchImpl);
  const untouched = await plain.sized('https://site.test/a.png', 480);
  assert.equal(untouched?.type, 'image/png');
  assert.equal(untouched?.buffer.byteLength, original.byteLength);

  // An animation is never flattened to its first frame.
  const gif = await PbImageProxy.withResize(site(original, 'image/gif').fetchImpl);
  assert.equal((await gif.sized('https://site.test/a.gif', 480))?.type, 'image/gif');

  // Bytes the encoder refuses.
  const broken = await PbImageProxy.withResize(site(Buffer.from('not a picture at all'), 'image/jpeg').fetchImpl);
  const kept = await broken.sized('https://site.test/a.jpg', 480);
  assert.equal(kept?.type, 'image/jpeg');
  assert.equal(kept?.buffer.toString(), 'not a picture at all');

  // A resize that comes out heavier than the original is dropped.
  const heavier = new PbImageProxy(site(original, 'image/webp').fetchImpl, async (buffer) => Buffer.concat([buffer, buffer]));
  assert.equal((await heavier.sized('https://site.test/a.webp', 480))?.buffer.byteLength, original.byteLength);

  // The site is down: nothing to serve, as before.
  const down = await PbImageProxy.withResize((async () => new Response('', { status: 502 })) as unknown as typeof fetch);
  assert.equal(await down.sized('https://site.test/a.png', 480), null);
});
