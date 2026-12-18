import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import sharp from 'sharp';

import { googlePictureUrl, looksLikePhoto, SocialPictures, SOCIAL_PICTURES_KEY } from './avatars/suggest.js';
import { MemberFiles } from './files/library.js';
import type { MediaStore } from './media/store.js';
import { MemoryKV } from './store.js';

// M366 (owner, 2026-12-18: «خليها تقترح عليه اننا نستخدم الصورة ده في حسابه»): the picture a member already has —
// his «الصورة الشخصية» in «ملفاتي», or his Google account's photo — offered with one tap.

function memoryStore(): MediaStore {
  const files = new Map<string, { body: Buffer; contentType: string }>();
  return {
    mode: 'disk',
    durable: true,
    ticket: async () => {
      throw new Error('unused');
    },
    head: async (key) => (files.has(key) ? { size: files.get(key)!.body.length, contentType: files.get(key)!.contentType } : null),
    locate: async () => null,
    read: async (key) => files.get(key) ?? null,
    put: async (key, body, contentType) => void files.set(key, { body, contentType: contentType ?? 'application/octet-stream' }),
    remove: async (key) => void files.delete(key),
    list: async () => [],
    status: () => ({}),
  };
}

/** A «photo»: random pixels (high entropy), as JPEG. */
const photoJpeg = () => sharp(randomBytes(128 * 128 * 3), { raw: { width: 128, height: 128, channels: 3 } }).jpeg().toBuffer();
/** Google's «no picture»: one letter on a flat colour. */
const letterPng = () =>
  sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#1e88e5"/><text x="30" y="66" font-size="50" fill="#fff">M</text></svg>'))
    .png()
    .toBuffer();

function fakeFetch(body: Buffer, calls: string[] = [], type = 'image/jpeg'): typeof fetch {
  return (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(new Uint8Array(body), { status: 200, headers: { 'content-type': type } });
  }) as typeof fetch;
}

test('m366: only an https link on Google\'s picture host is taken, asked for at 512 px', () => {
  assert.equal(googlePictureUrl('https://lh3.googleusercontent.com/a/ACg8ocK_x=s96-c'), 'https://lh3.googleusercontent.com/a/ACg8ocK_x=s512-c');
  assert.equal(googlePictureUrl('https://lh3.googleusercontent.com/a/ACg8ocK_x'), 'https://lh3.googleusercontent.com/a/ACg8ocK_x=s512-c');
  assert.equal(googlePictureUrl('https://lh3.googleusercontent.com/a/x=s96-c?sz=50#y'), 'https://lh3.googleusercontent.com/a/x=s512-c');
  for (const bad of ['http://lh3.googleusercontent.com/a/x', 'https://evil.example/a/x', 'https://googleusercontent.com.evil.example/a', 'https://user:pw@lh3.googleusercontent.com/a', 'https://lh3.googleusercontent.com:8443/a', 'not a link', '', 42, null]) {
    assert.equal(googlePictureUrl(bad), null, String(bad));
  }
});

test('m366: a photo reads as a photo; Google\'s letter on a flat colour does not', async () => {
  assert.equal(await looksLikePhoto(await photoJpeg()), true);
  assert.equal(await looksLikePhoto(await letterPng()), false);
  assert.equal(await looksLikePhoto(Buffer.from('not a picture')), false);
});

test('m366: a Google sign-in remembers a real photo, forgets it when it turns into the letter, and never fetches elsewhere', async () => {
  const kv = new MemoryKV();
  const calls: string[] = [];
  const photo = new SocialPictures({ kv, fetch: fakeFetch(await photoJpeg(), calls) });
  await photo.remember(7, 'https://lh3.googleusercontent.com/a/abc=s96-c');
  assert.equal(await photo.get(7), 'https://lh3.googleusercontent.com/a/abc=s512-c');
  assert.deepEqual(calls, ['https://lh3.googleusercontent.com/a/abc=s512-c']);

  await photo.remember(8, 'https://evil.example/a.jpg');
  assert.equal(calls.length, 1, 'a link off Google\'s host is never fetched');
  assert.equal(await photo.get(8), null);

  const letter = new SocialPictures({ kv, fetch: fakeFetch(await letterPng(), [], 'image/png') });
  await letter.remember(7, 'https://lh3.googleusercontent.com/a/abc=s96-c');
  assert.equal(await letter.get(7), null, 'the letter replaces nothing and the old photo link is dropped');

  // Google down: the sign-in goes on and nothing changes.
  const down = new SocialPictures({ kv, fetch: (async () => { throw new Error('offline'); }) as typeof fetch });
  await photo.remember(9, 'https://lh3.googleusercontent.com/a/def');
  await down.remember(9, 'https://lh3.googleusercontent.com/a/def');
  assert.equal(await down.get(9), 'https://lh3.googleusercontent.com/a/def=s512-c');

  await photo.forgetContact(9);
  assert.equal(await photo.get(9), null);
  assert.ok(!JSON.stringify(await kv.get(SOCIAL_PICTURES_KEY)).includes('"9"'));
});

test('m366: «ملفاتي» offers the newest JPG/PNG of the personal-photo shelf, and only his own', async () => {
  const files = new MemberFiles({ kv: new MemoryKV(), store: memoryStore(), origin: 'https://api.example.test', enabled: true, formLink: (key) => key });
  assert.equal(await files.newestPhoto(1), null);
  const older = await photoJpeg();
  const newer = await photoJpeg();
  await files.importBytes(1, { body: older, contentType: 'image/jpeg', filename: 'a.jpg', kind: 'photo' }, new Date('2026-12-01T00:00:00Z'));
  await files.importBytes(1, { body: newer, contentType: 'image/jpeg', filename: 'b.jpg', kind: 'photo' }, new Date('2026-12-10T00:00:00Z'));
  // A commercial register picture is not his face.
  await files.importBytes(1, { body: await photoJpeg(), contentType: 'image/jpeg', filename: 'cr.jpg', kind: 'cr' }, new Date('2026-12-15T00:00:00Z'));
  const kept = await files.newestPhoto(1);
  assert.equal(kept?.filename, 'b.jpg');
  assert.deepEqual((await files.readBytes(1, kept!.id))?.body, newer);
  assert.equal(await files.newestPhoto(2), null);
  await assert.rejects(() => files.readBytes(2, kept!.id), /not_found|غير/);
});
