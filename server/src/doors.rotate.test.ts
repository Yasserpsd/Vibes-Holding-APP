import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appImages, doorViewer, imageSlots, saveImage } from './content/images.js';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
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

// Owner, 2026-12-18 («عايز الصور تتغير كل مرة»): one viewer never sees the same tile twice in a row, whoever else asks.
test('doors: each viewer turns through the pictures on their own', async () => {
  const kv = new MemoryKV();
  for (const [slot, url] of [['home.door.partners', 'p1'], ['home.door.partners.2', 'p2'], ['home.door.partners.3', 'p3']] as const) {
    assert.ok(await saveImage(kv, slot, `https://x.test/${url}.jpg`));
  }
  const me = doorViewer('Bearer member-a', '10.0.0.1', 'phone');
  const other = doorViewer(undefined, '10.0.0.2', 'phone');
  assert.notEqual(me, other);
  assert.equal(doorViewer('Bearer member-a', '10.0.0.9', 'other'), me, 'a signed-in member is the same viewer anywhere');
  const mine: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    mine.push((await appImages(kv, 'ar', me)).images['home.door.partners'] ?? '');
    // Other phones asking in between do not move this viewer's turn.
    await appImages(kv, 'ar', other);
    await appImages(kv, 'ar');
  }
  for (let i = 1; i < mine.length; i += 1) assert.notEqual(mine[i], mine[i - 1], 'never the same picture twice in a row');
  assert.equal(new Set(mine.slice(0, 3)).size, 3, 'three openings show all three pictures');
});

test('doors: GET /api/images turns per phone and is never cached', async () => {
  const kv = new MemoryKV();
  for (const [slot, url] of [['home.door.bank', 'b1'], ['home.door.bank.2', 'b2']] as const) assert.ok(await saveImage(kv, slot, `https://x.test/${url}.jpg`));
  const { app } = await buildApp({ config: loadConfig({ LOG_LEVEL: 'silent' }), kv });
  const ask = () => app.inject({ method: 'GET', url: '/api/images', headers: { 'user-agent': 'phone-a' } });
  const first = await ask();
  assert.equal(first.headers['cache-control'], 'no-store');
  await app.inject({ method: 'GET', url: '/api/images', headers: { 'user-agent': 'phone-b' } });
  const second = await ask();
  assert.notEqual(second.json().images['home.door.bank'], first.json().images['home.door.bank']);
  await app.close();
});

// Owner, 2026-12-18 (the bank tile sat on one picture on his iPhone): 2.0.1+ gets every picture of each tile and
// cross-fades through them while the home is open; `images` keeps the one picture 1.x / 2.0.0 read.
test('doors: the whole list of each tile rides in `doors`, in slot order, beside the one picture', async () => {
  const kv = new MemoryKV();
  for (const [slot, url] of [['home.door.bank', 'b1'], ['home.door.bank.3', 'b3'], ['home.door.bank.7', 'b7'], ['home.door.investor-bank', 'w1']] as const) {
    assert.ok(await saveImage(kv, slot, `https://x.test/${url}.jpg`));
  }
  const me = doorViewer('Bearer member-b', '10.0.0.1', 'phone');
  const answer = await appImages(kv, 'ar', me);
  assert.deepEqual(answer.doors, { 'home.door.bank': ['https://x.test/b1.jpg', 'https://x.test/b3.jpg', 'https://x.test/b7.jpg'] });
  assert.ok(answer.doors['home.door.bank']?.includes(answer.images['home.door.bank'] ?? ''), 'the single picture is one of the list');
  assert.equal(answer.images['home.door.investor-bank'], 'https://x.test/w1.jpg', 'the wide picture stays single');
  // English: only pictures with an English twin; none yet = the slot's own picture.
  assert.deepEqual((await appImages(kv, 'en', me)).doors, { 'home.door.bank': ['https://x.test/b1.jpg'] });
  assert.ok(await saveImage(kv, 'home.door.bank.3', 'https://x.test/b3-en.jpg', 'en'));
  assert.deepEqual((await appImages(kv, 'en', me)).doors, { 'home.door.bank': ['https://x.test/b3-en.jpg'] });
  // Nothing filled: no list at all.
  assert.deepEqual((await appImages(new MemoryKV(), 'ar')).doors, {});
});
