import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Me } from './auth/service.js';
import { DIRECTORY_KEY, DirectoryService, dialable, passableNumber } from './directory/service.js';
import { MemoryKV } from './store.js';

// M309 (owner, 2026-11-30): «اقدر افلتر واشوف المستثمرين بس او رواد الأعمال بس او المحايدين بس… وخلي في اسبقية لللي دافع».
const member = (id: number, name: string, persona: string, kind: 'annual' | 'honorary' | 'partner'): Me =>
  ({ id, name, persona, jobTitle: 'مدير', phone: '', membership: { status: 'active', kind, daysLeft: kind === 'honorary' ? null : 200, endDate: null } }) as unknown as Me;

test('m309: the directory filters by category and lists paid members first', async () => {
  const kv = new MemoryKV();
  const service = new DirectoryService({ kv, publicUrl: 'https://x' });
  const people = [
    member(1, 'عضو شرفي مستثمر', 'investor', 'honorary'),
    member(2, 'مستثمر سنوي', 'investor', 'annual'),
    member(3, 'رائد أعمال شريك', 'entrepreneur', 'partner'),
    member(4, 'رائد أعمال سنوي', 'entrepreneur', 'annual'),
    member(5, 'محايد سنوي', 'neutral', 'annual'),
  ];
  // Joined in this order, so the newest-first rule alone would put the given memberships before the paid ones.
  // M314c: a Success Partners membership no longer writes a card; it is listed by default, and its switch writes the record.
  for (const [index, me] of people.entries()) {
    if (me.membership.kind === 'partner') await service.setVisible(me, true, Date.now() + index * 1000);
    else await service.join(me, { headline: 'سطر', interests: [], share: { email: false } }, Date.now() + index * 1000);
  }
  const viewer = member(9, 'زائر', 'neutral', 'annual');
  const names = async (persona?: string) => (await service.browse(viewer, persona ? { persona } : {}, 'ar')).map((card) => card.name);

  assert.deepEqual(await names(), ['محايد سنوي', 'رائد أعمال سنوي', 'مستثمر سنوي', 'رائد أعمال شريك', 'عضو شرفي مستثمر']);
  assert.deepEqual(await names('investor'), ['مستثمر سنوي', 'عضو شرفي مستثمر']);
  assert.deepEqual(await names('entrepreneur'), ['رائد أعمال سنوي', 'رائد أعمال شريك']);
  assert.deepEqual(await names('neutral'), ['محايد سنوي']);

  // M330: each filter tile shows how many members it opens — the viewer himself is never counted.
  assert.deepEqual(await service.counts(viewer), { all: 5, investor: 2, entrepreneur: 2, neutral: 1 });
  assert.deepEqual(await service.counts(people[4]!), { all: 4, investor: 2, entrepreneur: 2, neutral: 0 });

  // A card stored before M309 has no mark; its member's next visit (sync) writes it.
  const state = (await kv.get<{ profiles: { contactId: number; paid?: boolean }[] }>(DIRECTORY_KEY))!;
  delete state.profiles.find((profile) => profile.contactId === 2)!.paid;
  await kv.set(DIRECTORY_KEY, state);
  assert.equal((await names())[2], 'رائد أعمال شريك');
  await service.sync(people[1]!);
  assert.equal((await names())[2], 'مستثمر سنوي');
});

// M331 (owner, 2026-12-03): a Saudi number kept as 05… opened «+53 7 …» in WhatsApp. What passes is international.
test('m331: the number an acceptance passes is international, also one stored before the fix', () => {
  const saudi = { ...member(1, 'عضو', 'neutral', 'annual'), phone: '0537827771' } as Me;
  assert.equal(passableNumber(saudi), '966537827771');
  assert.equal(passableNumber({ ...saudi, phone: '201001234567' } as Me), '201001234567');
  assert.equal(passableNumber({ ...saudi, phoneVerified: false } as Me), '');
  assert.deepEqual(dialable({ whatsapp: '0537827771', email: 'a@b.co' }), { whatsapp: '966537827771', email: 'a@b.co' });
  assert.deepEqual(dialable({ whatsapp: '+971501234567' }), { whatsapp: '971501234567' });
  assert.deepEqual(dialable({}), {});
  assert.equal(dialable(null), null);
});
