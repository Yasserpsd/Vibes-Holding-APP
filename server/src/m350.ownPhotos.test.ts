import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import sharp from 'sharp';

import { buildApp } from './app.js';
import { AVATARS_KEY, AvatarService } from './avatars/service.js';
import { loadConfig } from './config.js';
import { facetCounts } from './dashboard/service.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubAccount } from './hub/types.js';
import type { MediaStore } from './media/store.js';
import { MemoryKV } from './store.js';

// M350 (owner, 2026-12-10: «خلي الصور بتاعة الأعضاء المرفوعة اقدر اشوف من داشبورد يعني اعرف مين من داشبورد اللي رافع
// صورته وأشوفها»): the server says who uploaded a photo of his OWN (never the club's face he wears by default) and
// when — exactly when it is known, an honest upper limit for an older upload, never a guessed date — and the members
// list filters and counts them.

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
const picture = () => sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 120, g: 90, b: 40 } } }).jpeg().toBuffer();
const OLD_FILE = '0b0b0b0b-1111-4222-8333-444444444444.webp';
const day = (iso: string) => Date.parse(iso);

test('M350: an upload is dated; the date survives what the team does to the pick and leaves with the photo', async () => {
  const kv = new MemoryKV();
  const avatars = new AvatarService({ kv, store: memoryStore(), publicUrl: URL_BASE });
  assert.equal((await avatars.ownPhotos()).size, 0);

  await avatars.upload(7, await picture(), day('2026-12-10T09:00:00.000Z'));
  const first = (await avatars.ownPhotos()).get(7);
  assert.ok(first?.url.startsWith(`${URL_BASE}/avatars/photo/`), first?.url);
  assert.equal(first?.at, '2026-12-10T09:00:00.000Z');
  assert.equal(first?.notAfter, null);

  // The team corrects the account's kind a day later: the photo's date does not move.
  await avatars.setKind(7, true, day('2026-12-11T09:00:00.000Z'));
  assert.equal((await avatars.ownPhotos()).get(7)?.at, '2026-12-10T09:00:00.000Z');

  // A new photo is a new date.
  await avatars.upload(7, await picture(), day('2026-12-12T09:00:00.000Z'));
  assert.equal((await avatars.ownPhotos()).get(7)?.at, '2026-12-12T09:00:00.000Z');

  // The sheet: his own photo with its date; an account without one shows the club's face and no «own».
  const sheet = await avatars.sheet(7, '0551234567', 'سارة العلي');
  assert.equal(sheet.source, 'photo');
  assert.equal(sheet.own?.at, '2026-12-12T09:00:00.000Z');
  const other = await avatars.sheet(8, '0551234568', 'فهد الدوسري');
  assert.equal(other.own, null);
  assert.equal(other.source, 'auto');
  assert.ok(other.url.startsWith(`${URL_BASE}/avatars/`) && !other.url.includes('/photo/'), other.url);

  // A picked library face is not an upload.
  await avatars.choose(8, (await avatars.mine(8, '0551234568', 'فهد الدوسري')).library[0]!.id, 'فهد الدوسري');
  assert.deepEqual([...(await avatars.ownPhotos()).keys()], [7]);

  // The photo is taken down: nothing is left of it, its date included.
  assert.equal(await avatars.removePhoto(7), true);
  assert.equal((await avatars.ownPhotos()).size, 0);
  const kept = (await kv.get<{ picks: Record<string, Record<string, unknown>> }>(AVATARS_KEY))?.picks['7'];
  assert.ok(kept && !('photo' in kept) && !('photoAt' in kept), JSON.stringify(kept));
});

test('M350: an upload from before the date was kept is dated only as far as it is known', async () => {
  const kv = new MemoryKV();
  await kv.set(AVATARS_KEY, {
    picks: {
      // Nothing else was ever written on this pick: `at` is the upload itself.
      '21': { photo: OLD_FILE, at: '2026-12-02T10:00:00.000Z' },
      // The team set this account's kind at some point: `at` may be that moment, so it is only an upper limit.
      '22': { photo: OLD_FILE.replace('0b0b', '0c0c'), woman: false, at: '2026-12-05T10:00:00.000Z' },
      '23': { avatar: 'gulf-01', at: '2026-12-03T10:00:00.000Z' },
    },
  });
  const avatars = new AvatarService({ kv, store: memoryStore(), publicUrl: URL_BASE });
  const own = await avatars.ownPhotos();
  assert.deepEqual([...own.keys()].sort(), [21, 22]);
  assert.deepEqual({ at: own.get(21)?.at, notAfter: own.get(21)?.notAfter }, { at: '2026-12-02T10:00:00.000Z', notAfter: null });
  assert.deepEqual({ at: own.get(22)?.at, notAfter: own.get(22)?.notAfter }, { at: null, notAfter: '2026-12-05T10:00:00.000Z' });

  // The exact date of the first is written down before the team's change would have blurred it.
  await avatars.setKind(21, true, day('2026-12-20T10:00:00.000Z'));
  assert.equal((await avatars.ownPhotos()).get(21)?.at, '2026-12-02T10:00:00.000Z');
  // The second stays an upper limit — a later one, still true.
  await avatars.setKind(22, true, day('2026-12-21T10:00:00.000Z'));
  assert.deepEqual({ at: (await avatars.ownPhotos()).get(22)?.at, notAfter: (await avatars.ownPhotos()).get(22)?.notAfter }, { at: null, notAfter: '2026-12-21T10:00:00.000Z' });
});

test('M350: the photo chip is counted under the other rows, and only when the caller says who uploaded', () => {
  const account = (id: number, extra: Partial<HubAccount>): HubAccount => ({ id, name: `عضو ${id}`, email: '', phone: '', state: 'unpaid', role: 'member', persona: 'neutral', ...extra }) as HubAccount;
  const accounts = [account(1, {}), account(2, { persona: 'investor' }), account(3, { state: 'member' }), account(4, { state: 'pending' }), account(5, { state: 'lead' })];
  const view = { state: 'all', persona: 'all', wa: 'all', ends: 'all' };
  const own = new Set([1, 3, 4, 5, 99]);
  // A sign-up still typing its code and a visitor are no accounts of the list; an id the hub does not know counts nowhere.
  assert.deepEqual(facetCounts(accounts, view, own).photo, { own: 2 });
  assert.deepEqual(facetCounts(accounts, { ...view, persona: 'investor' }, own).photo, { own: 0 });
  assert.deepEqual(facetCounts(accounts, { ...view, state: 'member' }, own).photo, { own: 1 });
  // The chip held: every other chip's number is counted among the uploaders only.
  const held = facetCounts(accounts, { ...view, photo: 'own' }, own);
  assert.equal(held.total, 2);
  assert.equal(held.state.member, 1);
  assert.equal(held.persona.investor, 0);
  assert.deepEqual(held.photo, { own: 2 });
  // The M342 answer is unchanged for a caller that knows nothing about photos.
  assert.equal('photo' in facetCounts(accounts, view), false);
});

// ---------- the dashboard's routes, end to end ----------

const uploads = mkdtempSync(join(tmpdir(), 'm350-'));
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', UPLOADS_DIR: uploads });
const hub = new MockHubClient();
const contacts = (hub as unknown as { contacts: Map<number, { role: string }> }).contacts;
let app: Awaited<ReturnType<typeof buildApp>>['app'];
let adminToken = '';
let caller = 0;
type User = { token: string; id: number };
const users = {} as Record<'uploader' | 'plain' | 'picker', User>;

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>, token?: string) => {
  caller += 1;
  return app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.50.1.${(caller % 250) + 1}`, headers: token ? { authorization: `Bearer ${token}` } : {} });
};

let phone = 8535000;
async function signUp(email: string, name: string, admin = false): Promise<User> {
  phone += 1;
  const registered = await call('POST', '/api/auth/register', { name, country: 'sa', phone: `055${phone}`, email, password: 'secret123', persona: 'neutral', bio: 'حساب لاختبار صور الأعضاء في لوحة التحكم.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const user = { token: verified.json().token as string, id: verified.json().me.id as number };
  if (!admin) {
    contacts.get(user.id)!.role = 'member';
    await call('GET', '/api/me?fresh=1', undefined, user.token);
  }
  return user;
}

type Row = { id: number; ownPhoto: { url: string; at: string | null; notAfter: string | null } | null };
const list = async (query: string): Promise<{ total: number; items: Row[] }> => {
  const answer = await call('GET', `/api/admin/accounts?per_page=100${query}`, undefined, adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json() as { total: number; items: Row[] };
};
const facets = async (query: string): Promise<{ total: number; photo?: { own: number } }> => {
  const answer = await call('GET', `/api/admin/accounts/facets${query}`, undefined, adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json() as { total: number; photo?: { own: number } };
};

before(async () => {
  const built = await buildApp({ config, kv: new MemoryKV(), hub });
  app = built.app;
  adminToken = (await signUp('m350.admin@gmail.com', 'ناصر العلي', true)).token;
  users.uploader = await signUp('m350.uploader@gmail.com', 'سالم القحطاني');
  users.plain = await signUp('m350.plain@gmail.com', 'فهد الدوسري');
  users.picker = await signUp('m350.picker@gmail.com', 'خالد الحربي');
});

after(async () => {
  await app.close();
  rmSync(uploads, { recursive: true, force: true });
});

test('M350: before anyone uploads, nobody is under «رفعوا صورتهم» and every row says so', async () => {
  assert.equal((await facets('')).photo?.own, 0);
  const own = await list('&photo=own');
  assert.equal(own.total, 0);
  const all = await list('');
  assert.ok(all.items.length >= 4);
  assert.ok(all.items.every((item) => item.ownPhoto === null), JSON.stringify(all.items.map((item) => item.ownPhoto)));
});

test('M350: a member uploads his photo in the app — the dashboard filters him, counts him and shows the photo with its date', async () => {
  const started = Date.now();
  const sent = await call('POST', '/api/me/picture/photo', { contentType: 'image/jpeg', data: (await picture()).toString('base64') }, users.uploader.token);
  assert.equal(sent.statusCode, 201, sent.body);
  // The app's own answer is what every bundle already reads: nothing was added to it or taken from it.
  assert.deepEqual(Object.keys(sent.json() as object).sort(), ['avatar', 'country', 'flag', 'library', 'source', 'url', 'woman']);
  assert.equal(sent.json().source, 'photo');
  // Another member picks a face of the club's library: that is not a photo of his own.
  const face = ((await call('GET', '/api/me/picture', undefined, users.picker.token)).json() as { library: { id: string }[] }).library[0]!.id;
  assert.equal((await call('PUT', '/api/me/picture', { avatar: face }, users.picker.token)).statusCode, 200);

  const own = await list('&photo=own');
  assert.equal(own.total, 1);
  assert.deepEqual(own.items.map((item) => item.id), [users.uploader.id]);
  const photo = own.items[0]!.ownPhoto!;
  assert.equal(photo.url, sent.json().url);
  assert.equal(photo.notAfter, null);
  assert.ok(photo.at && Date.parse(photo.at) >= started - 1000 && Date.parse(photo.at) <= Date.now() + 1000, String(photo.at));
  // The photo itself is served.
  const file = await call('GET', new URL(photo.url).pathname);
  assert.equal(file.statusCode, 200);
  assert.equal(file.headers['content-type'], 'image/webp');

  // The whole list still shows everyone, the photo only beside its owner.
  const all = await list('');
  assert.deepEqual(all.items.filter((item) => item.ownPhoto).map((item) => item.id), [users.uploader.id]);

  // The chip's number is the list's, also under another row's choice.
  assert.equal((await facets('')).photo?.own, 1);
  assert.equal((await facets('?photo=own')).total, 1);
  assert.equal((await facets('?state=member')).photo?.own, 0);
  assert.equal((await list('&photo=own&state=member')).total, 0);
  assert.equal((await facets('?persona=neutral')).photo?.own, (await list('&photo=own&persona=neutral')).total);

  // A word the filter does not know is refused, never read as «everyone».
  assert.equal((await call('GET', '/api/admin/accounts?photo=mine', undefined, adminToken)).statusCode, 400);
  // The list is the team's only.
  assert.equal((await call('GET', '/api/admin/accounts?photo=own', undefined, users.plain.token)).statusCode, 403);
});

test('M350: the member sheet carries the photo large with its date; an account without one shows the club\'s face', async () => {
  type Sheet = { picture: { url: string; source: string; own: { url: string; at: string | null; notAfter: string | null } | null } | null };
  const mine = (await call('GET', `/api/admin/accounts/${users.uploader.id}`, undefined, adminToken)).json() as Sheet;
  assert.equal(mine.picture?.source, 'photo');
  assert.equal(mine.picture?.own?.url, mine.picture?.url);
  assert.ok(mine.picture?.own?.at);
  const plain = (await call('GET', `/api/admin/accounts/${users.plain.id}`, undefined, adminToken)).json() as Sheet;
  assert.equal(plain.picture?.own, null);
  assert.equal(plain.picture?.source, 'auto');
  assert.ok(plain.picture?.url);
  const picker = (await call('GET', `/api/admin/accounts/${users.picker.id}`, undefined, adminToken)).json() as Sheet;
  assert.equal(picker.picture?.own, null);
  assert.equal(picker.picture?.source, 'library');
});

test('M350: a photo the team takes down, or the member removes, leaves the filter at once', async () => {
  assert.equal((await call('DELETE', `/api/admin/members/${users.uploader.id}/picture`, undefined, adminToken)).json().removed, true);
  assert.equal((await list('&photo=own')).total, 0);
  assert.equal((await facets('')).photo?.own, 0);
  const sheet = (await call('GET', `/api/admin/accounts/${users.uploader.id}`, undefined, adminToken)).json() as { picture: { own: unknown; source: string } };
  assert.equal(sheet.picture.own, null);
  assert.notEqual(sheet.picture.source, 'photo');
});
