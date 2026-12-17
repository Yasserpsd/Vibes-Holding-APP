import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appImages, imageSlots, saveImage } from './content/images.js';
import { MemoryKV } from './store.js';

// M365-10: the first-open tour's four pictures are dashboard slots with an English twin each, served with the
// screen banners (public `GET /api/images`, readable before sign-in), absent while empty.
test('m365-10: the tour pictures are bilingual slots, served by key in each language, absent while empty', async () => {
  const kv = new MemoryKV();
  const slots = (await imageSlots(kv)).filter((slot) => slot.key.startsWith('tour.'));
  assert.deepEqual(
    slots.map((slot) => [slot.key, slot.bilingual, slot.url]),
    [
      ['tour.1', true, null],
      ['tour.2', true, null],
      ['tour.3', true, null],
      ['tour.4', true, null],
    ],
  );
  assert.deepEqual(Object.keys((await appImages(kv, 'ar')).images).filter((key) => key.startsWith('tour.')), []);

  assert.ok(await saveImage(kv, 'tour.2', 'https://cdn.example.test/tour-2.jpg'));
  assert.ok(await saveImage(kv, 'tour.2', 'https://cdn.example.test/tour-2-en.jpg', 'en'));
  assert.ok(await saveImage(kv, 'tour.3', 'https://cdn.example.test/tour-3.jpg'));
  const arabic = (await appImages(kv, 'ar')).images;
  const english = (await appImages(kv, 'en')).images;
  assert.deepEqual([arabic['tour.2'], arabic['tour.3'], arabic['tour.1']], ['https://cdn.example.test/tour-2.jpg', 'https://cdn.example.test/tour-3.jpg', undefined]);
  // The English app reads the twin where there is one, and the slot's own picture where there is not.
  assert.deepEqual([english['tour.2'], english['tour.3']], ['https://cdn.example.test/tour-2-en.jpg', 'https://cdn.example.test/tour-3.jpg']);
  assert.equal(await saveImage(kv, 'tour.5', 'https://cdn.example.test/x.jpg'), null);
});
