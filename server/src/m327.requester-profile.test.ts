import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Me } from './auth/service.js';
import { countryName, DIRECTORY_KEY, DirectoryService, type RegistryMember } from './directory/service.js';
import { MemoryKV } from './store.js';

// M327 (owner, 2026-12-02: «لو حد بعتلي طلب تواصل اقدر ادخل اشوف كل بياناته معادا واتس اب فقط يكون واقف علي قبول مني»):
// the member who received a request reads the requester's whole profile; the number (and every other way to reach
// him) leaves the server only with the acceptance.
const PHONE = '+966551234567';
const account = (id: number, name: string, extra: Partial<Me> = {}): Me =>
  ({
    id,
    name,
    persona: 'investor',
    jobTitle: 'مدير استثمار',
    phone: `+96655000000${id}`,
    email: `m${id}@example.com`,
    contactEmail: '',
    emailRelay: false,
    phoneVerified: true,
    cardNumber: `I${id}`,
    company: '',
    city: '',
    bio: '',
    memberType: '',
    website: '',
    social: '',
    membership: { status: 'active', kind: 'annual', daysLeft: 200, endDate: null },
    ...extra,
  }) as unknown as Me;
const row = (contactId: number, name: string, country = 'sa'): RegistryMember => ({ contactId, name, persona: 'investor', jobTitle: 'مدير استثمار', honorary: false, member: true, staff: false, realName: true, paid: true, country, since: '2026-11-10T00:00:00Z' });

const asker = account(2, 'خالد الشمري', {
  phone: PHONE,
  company: 'شركة الأفق للتقنية',
  city: 'الرياض',
  memberType: 'company',
  bio: `مؤسس ومستثمر منذ 2015 - 2024. للتواصل ${PHONE} أو ٠٥٥١٢٣٤٥٦٧ أو khalid@ofoq.example`,
  website: 'https://ofoq.example',
  social: 'https://wa.me/966551234567',
});
const asked = account(1, 'سلمان الدوسري');
const stranger = account(3, 'فهد المطيري');

type Stored = { requests: { id: string; state: string; fromAbout?: unknown; fromContact: unknown }[] };

async function setup() {
  const kv = new MemoryKV();
  const service = new DirectoryService({ kv, publicUrl: 'https://x', registry: async () => [row(1, 'سلمان الدوسري'), row(2, 'خالد الشمري', 'kw'), row(3, 'فهد المطيري')] });
  const pid = async (viewer: Me, name: string) => (await service.browse(viewer, {}, 'ar')).find((card) => card.name === name)!.id;
  const requests = async () => (await kv.get<Stored>(DIRECTORY_KEY))!.requests;
  return { kv, service, pid, requests };
}

test('m327: the member who was asked reads the requester’s whole profile — and no way to reach him before the acceptance', async () => {
  const { service, pid, requests } = await setup();
  await service.ask(asker, { to: await pid(asker, 'سلمان الدوسري'), note: 'التقينا في لقاء الأعضاء', share: { email: true } });
  const id = (await requests())[0]!.id;
  const card = await pid(asked, 'خالد الشمري');

  // Still with the team: the card reads as if nobody asked — no profile.
  const waiting = (await service.cardById(asked, card, 'ar'))!;
  assert.deepEqual([waiting.relation, waiting.about, waiting.contact], ['none', null, null]);

  assert.equal(await service.review(id, true, 'admin'), true);
  const view = (await service.cardById(asked, card, 'ar'))!;
  assert.deepEqual([view.relation, view.requestId, view.contact], ['incoming', id, null]);
  assert.deepEqual([view.card.name, view.card.jobTitle, view.card.country], ['خالد الشمري', 'مدير استثمار', 'kw']);
  assert.deepEqual(
    [view.about?.company, view.about?.city, view.about?.memberType, view.about?.website, view.about?.countryName, view.about?.note],
    ['شركة الأفق للتقنية', 'الرياض', 'company', 'https://ofoq.example', 'الكويت', 'التقينا في لقاء الأعضاء'],
  );
  // The link that is a WhatsApp chat is not sent at all, and the bio comes with its number and address cut out.
  assert.equal(view.about?.social, '');
  assert.equal(view.about?.bio, 'مؤسس ومستثمر منذ 2015 - 2024. للتواصل … أو … أو …');
  const sent = JSON.stringify(view);
  for (const piece of ['551234567', '٥٥١٢٣٤٥٦٧', 'wa.me', 'whatsapp', 'khalid@', asker.email]) assert.ok(!sent.includes(piece), `before the acceptance the answer holds «${piece}»`);
  // The list of requests says nothing more either.
  const line = (await service.requestsOf(asked, 'ar')).incoming[0]!;
  assert.deepEqual([line.state, line.contact], ['pending', null]);
  assert.ok(!JSON.stringify(line).includes('551234567'));

  // In English the country is named in English.
  assert.equal((await service.cardById(asked, card, 'en'))!.about?.countryName, 'Kuwait');

  // Nobody else reads it: a third member, and the requester on the card of the member he asked.
  assert.equal((await service.cardById(stranger, card, 'ar'))!.about, null);
  assert.equal((await service.cardById(asker, await pid(asker, 'سلمان الدوسري'), 'ar'))!.about, null);
});

test('m327: the acceptance opens the number and the profile as he wrote it', async () => {
  const { service, pid, requests } = await setup();
  await service.ask(asker, { to: await pid(asker, 'سلمان الدوسري'), note: '', share: { email: true } });
  const id = (await requests())[0]!.id;
  await service.review(id, true, 'admin');
  assert.equal(await service.decide(asked, id, true), true);

  const view = (await service.cardById(asked, await pid(asked, 'خالد الشمري'), 'ar'))!;
  assert.deepEqual([view.relation, view.contact], ['accepted', { whatsapp: PHONE.slice(1), email: asker.email }]);
  assert.equal(view.about?.social, 'https://wa.me/966551234567');
  assert.ok(view.about?.bio.includes(PHONE));
  // The requester reads the other member's card and contact, never a profile copied from himself.
  const back = (await service.cardById(asker, await pid(asker, 'سلمان الدوسري'), 'ar'))!;
  assert.deepEqual([back.relation, back.about, back.contact?.whatsapp], ['accepted', null, asked.phone.slice(1)]);
});

test('m327: a decline and a rejection wipe what was kept of the requester; an older request opens with what it has', async () => {
  const { kv, service, pid, requests } = await setup();
  await service.ask(asker, { to: await pid(asker, 'سلمان الدوسري'), note: '', share: { email: false } });
  await service.ask(asker, { to: await pid(asker, 'فهد المطيري'), note: '', share: { email: false } });
  const [first, second] = await requests();
  assert.ok(first!.fromAbout && second!.fromAbout);
  await service.review(first!.id, true, 'admin');
  await service.decide(asked, first!.id, false);
  await service.review(second!.id, false, 'admin');
  for (const entry of await requests()) assert.deepEqual([entry.state, entry.fromAbout, entry.fromContact], ['declined', undefined, {}]);
  assert.ok(!JSON.stringify(await requests()).includes('الأفق'));

  // A request stored before M327 carries no copy: the profile opens with the country and the note, the rest empty.
  const old = account(3, 'فهد المطيري');
  await service.ask(old, { to: await pid(old, 'سلمان الدوسري'), note: 'مرحبًا', share: { email: false } });
  const state = (await kv.get<Stored>(DIRECTORY_KEY))!;
  const kept = state.requests.at(-1)!;
  delete kept.fromAbout;
  await kv.set(DIRECTORY_KEY, state);
  await service.review(kept.id, true, 'admin');
  const view = (await service.cardById(asked, await pid(asked, 'فهد المطيري'), 'ar'))!;
  assert.deepEqual(view.about, { company: '', city: '', bio: '', memberType: '', website: '', social: '', countryName: 'المملكة العربية السعودية', note: 'مرحبًا', askedAt: view.about!.askedAt });
});

test('m327: a country code that names nothing reads empty', () => {
  assert.deepEqual([countryName('', 'ar'), countryName(undefined, 'en'), countryName('zz', 'ar'), countryName('qq', 'ar'), countryName('sa', 'en')], ['', '', '', '', 'Saudi Arabia']);
});
