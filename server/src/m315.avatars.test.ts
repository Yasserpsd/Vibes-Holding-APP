import assert from 'node:assert/strict';
import { test } from 'node:test';

import sharp from 'sharp';

import type { Me } from './auth/service.js';
import { autoAvatar, avatarLibrary, countryOfPhone, groupsOfCountry, libraryFor, readFlag, readLibraryAvatar } from './avatars/library.js';
import { AvatarService } from './avatars/service.js';
import { DirectoryService, type RegistryMember } from './directory/service.js';
import type { MediaStore } from './media/store.js';
import { MemoryKV } from './store.js';

// M315 (owner, 2026-12-01: «لازم كل اكونت ليه صورة… النظام اوتوماتيك يعرف العضو منين ويختارله صوره مناسبة حسب الدولة»,
// «اي عضو دافع يكون مميز جدا ومكتوب عليه VIP», «علم الدولة تحت كده في الصوره»): every card carries a picture, the
// country of its member and the VIP mark of an annual membership.

function memoryStore(): MediaStore & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    mode: 'disk',
    durable: true,
    ticket: async () => {
      throw new Error('unused');
    },
    head: async (key) => (files.has(key) ? { size: files.get(key)!.length, contentType: 'image/webp' } : null),
    locate: async () => null,
    read: async (key) => (files.has(key) ? { body: files.get(key)!, contentType: 'image/webp' } : null),
    put: async (key, body) => void files.set(key, body),
    remove: async (key) => void files.delete(key),
    list: async () => [],
    status: () => ({}),
  };
}

const URL_BASE = 'https://api.example.test';

test('m315: the library is cut, tagged and readable; a country reads from the number as the hub keeps it', () => {
  const library = avatarLibrary();
  assert.ok(library.length >= 100, 'the library holds the owner\'s faces');
  assert.equal(new Set(library.map((item) => item.id)).size, library.length);
  for (const item of library.slice(0, 3)) {
    assert.ok((readLibraryAvatar(item.id)?.length ?? 0) > 1000);
    assert.ok((readLibraryAvatar(item.id, true)?.length ?? 0) > 300);
  }
  assert.equal(readLibraryAvatar('../manifest'), null);
  assert.equal(readLibraryAvatar('gulf-99'), null);
  // The round flag pins: a real picture per country.
  for (const code of ['sa', 'ae', 'eg', 'in', 'gb']) assert.ok((readFlag(code)?.length ?? 0) > 300, code);
  assert.equal(readFlag('zz'), null);
  assert.equal(readFlag('../sa'), null);

  assert.equal(countryOfPhone('0512345678'), 'sa');
  assert.equal(countryOfPhone('966512345678'), 'sa');
  assert.equal(countryOfPhone('201001234567'), 'eg');
  assert.equal(countryOfPhone('00963935016974'), 'sy');
  assert.equal(countryOfPhone('+971501234567'), 'ae');
  assert.equal(countryOfPhone('213656630405'), 'dz');
  assert.equal(countryOfPhone(''), '');

  assert.deepEqual(groupsOfCountry('sa'), ['gulf']);
  assert.deepEqual(groupsOfCountry('eg'), ['arab']);
  assert.deepEqual(groupsOfCountry('in'), ['southasia']);
  assert.deepEqual(groupsOfCountry('de'), ['western']);
  // No number on the account: the club's home.
  assert.deepEqual(groupsOfCountry(''), ['gulf']);
});

test('m315: an account wears a face of its country by itself — always the same one — and the picker leads with its own', () => {
  for (const [country, group] of [['sa', 'gulf'], ['eg', 'arab'], ['pk', 'southasia'], ['cn', 'eastasia'], ['ng', 'africa'], ['gb', 'western']] as const) {
    for (const id of [1, 7, 42, 5150]) {
      const face = autoAvatar(id, country);
      assert.ok(face.startsWith(`${group}-`), `${country} → ${face}`);
      assert.equal(autoAvatar(id, country), face);
    }
  }
  // Many Saudi accounts do not all wear one face.
  assert.ok(new Set(Array.from({ length: 60 }, (_, id) => autoAvatar(id + 1, 'sa'))).size > 15);
  assert.ok(libraryFor('eg')[0]?.id.startsWith('arab-'));
  // A man's picker holds the men's faces only.
  assert.equal(libraryFor('eg').length, avatarLibrary().filter((item) => !item.woman).length);
});

test('m315: his own photo wins, then the face he picked, then his country\'s; removing each falls back to the next', async () => {
  const store = memoryStore();
  const avatars = new AvatarService({ kv: new MemoryKV(), store, publicUrl: URL_BASE });
  const auto = await avatars.mine(9, '0512345678', 'ناصر العتيبي');
  assert.equal(auto.source, 'auto');
  assert.equal(auto.country, 'sa');
  assert.equal(auto.flag, `${URL_BASE}/flags/sa.webp`);
  assert.ok(auto.url.startsWith(`${URL_BASE}/avatars/gulf-`));
  assert.ok(auto.library[0]?.thumb.includes('/avatars/thumb/'));

  await assert.rejects(() => avatars.choose(9, 'nobody-01', 'ناصر العتيبي'));
  await avatars.choose(9, 'western-03', 'ناصر العتيبي');
  assert.deepEqual([(await avatars.mine(9, '0512345678', 'ناصر العتيبي')).source, (await avatars.mine(9, '0512345678', 'ناصر العتيبي')).avatar], ['library', 'western-03']);

  await assert.rejects(() => avatars.upload(9, Buffer.from('not a picture')));
  const picture = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#335577' } }).jpeg().toBuffer();
  await avatars.upload(9, picture);
  const mine = await avatars.mine(9, '0512345678', 'ناصر العتيبي');
  assert.equal(mine.source, 'photo');
  const file = mine.url.split('/avatars/photo/')[1] as string;
  const stored = await avatars.readPhoto(file);
  const meta = await sharp(stored as Buffer).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 512, 512]);
  assert.equal(await avatars.readPhoto('../../etc/passwd'), null);
  assert.deepEqual([...(await avatars.uploaded())], [9]);

  // A second upload replaces the first file.
  await avatars.upload(9, picture);
  assert.equal(store.files.size, 1);
  assert.equal(await avatars.readPhoto(file), null);

  // The team (or he) takes the photo down: the face he picked shows again; picking '' returns his country's face.
  assert.equal(await avatars.removePhoto(9), true);
  assert.equal(store.files.size, 0);
  assert.equal((await avatars.mine(9, '0512345678', 'ناصر العتيبي')).avatar, 'western-03');
  await avatars.choose(9, '', 'ناصر العتيبي');
  assert.equal((await avatars.mine(9, '0512345678', 'ناصر العتيبي')).source, 'auto');
  assert.equal(await avatars.removePhoto(9), false);
});

test('m315: a directory card carries the picture, the country and VIP for a paying member only', async () => {
  const kv = new MemoryKV();
  const avatars = new AvatarService({ kv, store: memoryStore(), publicUrl: URL_BASE });
  const row = (contactId: number, name: string, extra: Partial<RegistryMember>): RegistryMember => ({ contactId, name, persona: 'investor', jobTitle: '', honorary: false, member: true, staff: false, realName: true, paid: true, since: '2026-11-20T00:00:00Z', country: 'sa', ...extra });
  const rows = [row(1, 'سلمان الدوسري', {}), row(2, 'كريم منصور', { paid: false, member: false, country: 'eg' }), row(3, 'فهد المطيري', { country: '' })];
  const directory = new DirectoryService({ kv, publicUrl: URL_BASE, registry: async () => rows, pictures: avatars });
  const viewer = { id: 50, name: 'ناصر العتيبي', persona: 'investor', jobTitle: '', phone: '0555555555', email: 'v@example.com', cardNumber: 'I50', membership: { status: 'active', kind: 'annual', daysLeft: 100, endDate: null } } as unknown as Me;

  await avatars.choose(3, 'gulf-05', 'فهد المطيري');
  const cards = await directory.browse(viewer, {}, 'ar');
  const by = (name: string) => cards.find((card) => card.name === name)!;
  assert.deepEqual([by('سلمان الدوسري').vip, by('سلمان الدوسري').country, by('سلمان الدوسري').flag], [true, 'sa', `${URL_BASE}/flags/sa.webp`]);
  assert.equal(by('فهد المطيري').flag, '');
  assert.ok(by('سلمان الدوسري').photo.includes('/avatars/gulf-'));
  assert.deepEqual([by('كريم منصور').vip, by('كريم منصور').country], [false, 'eg']);
  assert.ok(by('كريم منصور').photo.includes('/avatars/arab-'));
  assert.equal(by('فهد المطيري').photo, `${URL_BASE}/avatars/gulf-05.webp`);
  // Nobody is without a picture, and paying members still lead the list.
  assert.ok(cards.every((card) => card.photo));
  assert.equal(cards.at(-1)?.name, 'كريم منصور');

  const admin = await directory.adminList();
  assert.deepEqual(admin.members.map((member) => member.ownPhoto), [false, false, false]);
  assert.ok(admin.members.every((member) => member.photo));
});

test('m315: a woman\'s first name gets a woman\'s face of her country by default; an unclear name keeps a man\'s', async () => {
  const { looksFemale } = await import('./avatars/names.js');
  for (const name of ['نورة القحطاني', 'رزان خياط', 'تهاني العوفي', 'أسيل حلواني', 'فاطمه الزهراني', 'Sarah Ahmed', 'MARIAM ALI']) assert.equal(looksFemale(name), true, name);
  for (const name of ['سلمان الدوسري', 'نور الهدى', 'جهاد محمد', 'علاء حسن', 'Mohammed Ali', '', 'س']) assert.equal(looksFemale(name), false, name);

  const library = avatarLibrary();
  assert.ok(library.filter((item) => item.woman).length >= 25);
  for (const id of [1, 7, 42, 5150]) {
    assert.ok(autoAvatar(id, 'sa', true).startsWith('w-gulf-'));
    assert.ok(autoAvatar(id, 'in', true).startsWith('w-southasia-'));
    assert.ok(autoAvatar(id, 'cn', true).startsWith('w-eastasia-'));
    // No women's sheet for this region: a businesswoman's suit, never a man's face.
    assert.ok(autoAvatar(id, 'gb', true).startsWith('w-arab-'));
    assert.ok(autoAvatar(id, 'eg', true).startsWith('w-arab-'));
    assert.ok(!autoAvatar(id, 'sa').startsWith('w-'));
  }
  assert.ok(readLibraryAvatar('w-gulf-01'));
  // Owner: «ما ينفع رجل يختار افتار ست او ست تختار افتار رجل» — each picker holds its own kind only; the niqab faces
  // are among the women's, offered but never given by default.
  assert.ok(libraryFor('sa', true).every((item) => item.woman === true));
  assert.ok(libraryFor('sa').every((item) => item.woman !== true));
  assert.ok(libraryFor('sa', true).filter((item) => item.group === 'niqab').length >= 10);
  for (const id of [1, 7, 42, 5150, 9001]) assert.ok(!autoAvatar(id, 'sa', true).startsWith('w-niqab-'));

  const avatars = new AvatarService({ kv: new MemoryKV(), store: memoryStore(), publicUrl: URL_BASE });
  const pictures = await avatars.many([{ contactId: 3, country: 'sa', name: 'نورة القحطاني' }, { contactId: 4, country: 'sa', name: 'خالد الشمري' }]);
  assert.ok(pictures.get(3)?.includes('/avatars/w-gulf-'));
  assert.ok(pictures.get(4)?.includes('/avatars/gulf-'));
  // She picks among the women's faces (a niqab one too); a man's face is refused, and a man is refused a woman's.
  await avatars.choose(3, 'w-niqab-02', 'نورة القحطاني');
  const hers = await avatars.mine(3, '0512345678', 'نورة القحطاني');
  assert.deepEqual([hers.avatar, hers.woman, hers.library.every((item) => item.id.startsWith('w-'))], ['w-niqab-02', true, true]);
  await assert.rejects(() => avatars.choose(3, 'gulf-05', 'نورة القحطاني'), /غير متاحة لحسابك/);
  await assert.rejects(() => avatars.choose(4, 'w-gulf-01', 'خالد الشمري'), /غير متاحة لحسابك/);
  const his = await avatars.mine(4, '0512345678', 'خالد الشمري');
  assert.deepEqual([his.woman, his.library.some((item) => item.id.startsWith('w-'))], [false, false]);

  // A first name the list reads wrongly: the team sets the kind, the picker and the default follow, and a face of
  // the other kind picked before stops showing.
  await avatars.choose(4, 'gulf-05', 'خالد الشمري');
  await avatars.setKind(4, true);
  const corrected = await avatars.mine(4, '0512345678', 'خالد الشمري');
  assert.deepEqual([corrected.woman, corrected.source, corrected.avatar.startsWith('w-gulf-')], [true, 'auto', true]);
  assert.deepEqual([...(await avatars.women([{ contactId: 3, name: 'نورة القحطاني' }, { contactId: 4, name: 'خالد الشمري' }, { contactId: 5, name: 'سعد الحربي' }]))].sort(), [3, 4]);
  await avatars.setKind(4, false);
  assert.equal((await avatars.mine(4, '0512345678', 'خالد الشمري')).woman, false);
});
