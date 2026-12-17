import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appImages, imageSlots, saveImage } from './content/images.js';
import { MemoryKV } from './store.js';

// Owner, 2026-12-18 («كل مرة صورة جديدة»): the upright tiles turn through their pictures, one per call.
test('doors: the bank tile turns through its pictures; English only through English twins', async () => {
  const kv = new MemoryKV();
  const keys = (await imageSlots(kv)).map((slot) => slot.key);
  assert.ok(keys.includes('home.door.bank.8') && keys.includes('home.door.partners.2'));
  assert.ok(!keys.includes('home.door.investor-bank.2'), 'the wide investor picture stays one');
  assert.ok(await saveImage(kv, 'home.door.bank', 'https://x.test/b1.jpg'));
  assert.ok(await saveImage(kv, 'home.door.bank.2', 'https://x.test/b2.jpg'));
  assert.ok(await saveImage(kv, 'home.door.bank.5', 'https://x.test/b5.jpg'));
  const seen = new Set<string>();
  for (let i = 0; i < 6; i += 1) seen.add((await appImages(kv, 'ar')).images['home.door.bank'] ?? '');
  assert.deepEqual([...seen].sort(), ['https://x.test/b1.jpg', 'https://x.test/b2.jpg', 'https://x.test/b5.jpg']);
  // No English twin anywhere: the slot's own picture, as before.
  for (let i = 0; i < 3; i += 1) assert.equal((await appImages(kv, 'en')).images['home.door.bank'], 'https://x.test/b1.jpg');
  // One twin: the English app shows only that one.
  assert.ok(await saveImage(kv, 'home.door.bank.2', 'https://x.test/b2-en.jpg', 'en'));
  for (let i = 0; i < 3; i += 1) assert.equal((await appImages(kv, 'en')).images['home.door.bank'], 'https://x.test/b2-en.jpg');
});
