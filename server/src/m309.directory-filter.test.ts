import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Me } from './auth/service.js';
import { DIRECTORY_KEY, DirectoryService } from './directory/service.js';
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

  // A card stored before M309 has no mark; its member's next visit (sync) writes it.
  const state = (await kv.get<{ profiles: { contactId: number; paid?: boolean }[] }>(DIRECTORY_KEY))!;
  delete state.profiles.find((profile) => profile.contactId === 2)!.paid;
  await kv.set(DIRECTORY_KEY, state);
  assert.equal((await names())[2], 'رائد أعمال شريك');
  await service.sync(people[1]!);
  assert.equal((await names())[2], 'مستثمر سنوي');
});
