import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';

import Fastify from 'fastify';

import type { AuthService } from './auth/service.js';
import { contractsRoutes } from './contracts/routes.js';
import { CONTRACTS_KEY, ContractsService } from './contracts/service.js';
import { mediaRoutes } from './media/routes.js';
import { MediaService } from './media/service.js';
import { DiskMediaStore } from './media/store.js';
import { MemoryKV } from './store.js';

// M365-18 «نماذج العقود».
const ORIGIN = 'https://api.example.test';
const keyOf = (n: number, extension = 'pdf') => `posts/2026/12/1b2c3d4e-0000-4000-8000-00000000000${n}.${extension}`;
const linkOf = (n: number, extension = 'pdf') => `${ORIGIN}/media/${keyOf(n, extension)}`;

let dir = '';
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'm365c-'));
  for (const key of [keyOf(1), keyOf(2), keyOf(3), keyOf(4, 'jpg'), keyOf(5)]) {
    const path = join(dir, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '%PDF-1.4 test');
  }
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

const PEOPLE: Record<string, { isAdmin: boolean; isModerator: boolean }> = {
  admin: { isAdmin: true, isModerator: false },
  moderator: { isAdmin: false, isModerator: true },
  member: { isAdmin: false, isModerator: false },
};

/** Only what the two session guards ask of the auth service. */
const auth = {
  authenticate: async (token: string) => (PEOPLE[token] ? { token } : null),
  phoneLocked: async () => false,
  me: async (session: { token: string }) => PEOPLE[session.token],
} as unknown as AuthService;

async function build() {
  const kv = new MemoryKV();
  const media = new MediaService({
    store: new DiskMediaStore(dir, ORIGIN),
    origins: [ORIGIN],
    maxImageBytes: 1024 * 1024,
    maxVideoBytes: 1024 * 1024,
    maxDocumentBytes: 1024 * 1024,
    enabled: true,
    referenced: async () => new Set(),
    sweepEnabled: false,
    log: Fastify().log,
  });
  const service = new ContractsService(kv);
  // A file another part of the server already holds back stays held back.
  media.keepPrivate(async () => false, async (key) => key === keyOf(5));
  media.alsoPrivate((key) => service.holdsFile(key));
  const app = Fastify();
  await app.register(mediaRoutes, { service: media, auth });
  await app.register(contractsRoutes, { service, auth, media });
  const call = async (who: string | null, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, lang?: 'en') => {
    const response = await app.inject({
      method,
      url,
      headers: { ...(who ? { authorization: `Bearer ${who}` } : {}), ...(lang ? { 'x-app-lang': lang } : {}) },
      ...(payload ? { payload } : {}),
    });
    const body = response.headers['content-type']?.toString().includes('json') ? response.json() : null;
    return { status: response.statusCode, headers: response.headers, body };
  };
  return { kv, media, service, call };
}

test('the library ships empty, with no notice line, and only a signed-in account reads it', async () => {
  const { kv, call } = await build();
  assert.equal((await call(null, 'GET', '/api/contracts')).status, 401);
  const empty = await call('member', 'GET', '/api/contracts');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { note: '', items: [] });
  assert.equal(empty.headers['cache-control'], 'no-store');
  assert.equal(await kv.get(CONTRACTS_KEY), null);
});

test('create, edit one field, reorder and delete from the dashboard; nobody else may', async () => {
  const { call } = await build();
  const first = { title: 'النموذج الأول', description: 'وصف', kind: 'nda', fileUrl: linkOf(1), fileUrlEn: linkOf(2) };
  for (const who of ['member', 'moderator']) {
    assert.equal((await call(who, 'POST', '/api/admin/contracts', first)).status, 403);
    assert.equal((await call(who, 'GET', '/api/admin/contracts')).status, 403);
  }
  const created = await call('admin', 'POST', '/api/admin/contracts', first);
  assert.equal(created.status, 201);
  const { id } = created.body.template;
  assert.equal(created.body.template.visible, true);
  assert.equal((await call('admin', 'POST', '/api/admin/contracts', { title: 'النموذج الثاني', fileUrl: linkOf(3) })).status, 201);

  // One field sent: everything else stays.
  const edited = await call('admin', 'PUT', `/api/admin/contracts/${id}`, { titleEn: 'First form' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.template.titleEn, 'First form');
  assert.equal(edited.body.template.description, 'وصف');
  assert.equal(edited.body.template.kind, 'nda');
  assert.equal(edited.body.template.fileUrlEn, linkOf(2));
  assert.equal(edited.body.template.visible, true);

  await call('admin', 'PUT', `/api/admin/contracts/${id}`, { order: 9 });
  assert.deepEqual((await call('member', 'GET', '/api/contracts')).body.items.map((item: { title: string }) => item.title), ['النموذج الثاني', 'النموذج الأول']);

  assert.equal((await call('member', 'DELETE', `/api/admin/contracts/${id}`)).status, 403);
  assert.equal((await call('admin', 'DELETE', `/api/admin/contracts/${id}`)).status, 200);
  assert.equal((await call('admin', 'DELETE', `/api/admin/contracts/${id}`)).status, 404);
  assert.equal((await call('admin', 'GET', '/api/admin/contracts')).body.templates.length, 1);
});

test('a template needs a name and a real PDF of ours', async () => {
  const { call } = await build();
  for (const body of [{ fileUrl: linkOf(1) }, { title: 'اسم' }, { title: 'اسم', fileUrl: linkOf(4, 'jpg') }, { title: 'اسم', fileUrl: linkOf(9) }, { title: 'اسم', fileUrl: 'https://elsewhere.test/a.pdf' }]) {
    assert.equal((await call('admin', 'POST', '/api/admin/contracts', body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual((await call('admin', 'GET', '/api/admin/contracts')).body.templates, []);
});

test('the English app gets the English twin, and the Arabic wherever a twin is missing', async () => {
  const { call } = await build();
  const full = (await call('admin', 'POST', '/api/admin/contracts', { title: 'النموذج الأول', titleEn: 'First form', description: 'وصف', descriptionEn: 'About', fileUrl: linkOf(1), fileUrlEn: linkOf(2) })).body.template.id;
  const arabicOnly = (await call('admin', 'POST', '/api/admin/contracts', { title: 'النموذج الثاني', description: 'وصف ثان', fileUrl: linkOf(3) })).body.template.id;
  await call('admin', 'PUT', '/api/admin/contracts/settings', { note: 'سطر المالك' });

  const english = (await call('member', 'GET', '/api/contracts', undefined, 'en')).body;
  assert.equal(english.note, 'سطر المالك');
  assert.deepEqual(english.items.map((item: { title: string; description: string }) => [item.title, item.description]), [['First form', 'About'], ['النموذج الثاني', 'وصف ثان']]);
  assert.ok(!JSON.stringify(english).includes('/media/'), 'the list carries no file link');

  const file = async (id: string, lang?: 'en') => (await call('member', 'GET', `/api/contracts/${id}/file`, undefined, lang)).body.url as string;
  assert.equal(await file(full), linkOf(1));
  assert.equal(await file(full, 'en'), linkOf(2));
  assert.equal(await file(arabicOnly, 'en'), linkOf(3));

  await call('admin', 'PUT', '/api/admin/contracts/settings', { noteEn: 'The owner’s line' });
  assert.equal((await call('member', 'GET', '/api/contracts', undefined, 'en')).body.note, 'The owner’s line');
  assert.equal((await call('member', 'GET', '/api/contracts')).body.note, 'سطر المالك');
});

test('a hidden template is neither listed nor downloadable, and no file leaves by the public link', async () => {
  const { call } = await build();
  const id = (await call('admin', 'POST', '/api/admin/contracts', { title: 'النموذج', fileUrl: linkOf(1), fileUrlEn: linkOf(2) })).body.template.id;
  assert.equal((await call(null, 'GET', `/api/contracts/${id}/file`)).status, 401);
  assert.equal((await call('member', 'GET', `/api/contracts/${id}/file`)).status, 200);
  for (const n of [1, 2, 5]) assert.equal((await call(null, 'GET', `/media/${keyOf(n)}`)).status, 404);
  assert.equal((await call(null, 'GET', `/media/${keyOf(3)}`)).status, 200);

  await call('admin', 'PUT', `/api/admin/contracts/${id}`, { visible: false });
  assert.deepEqual((await call('member', 'GET', '/api/contracts')).body.items, []);
  assert.equal((await call('member', 'GET', `/api/contracts/${id}/file`)).status, 404);
  assert.equal((await call(null, 'GET', `/media/${keyOf(1)}`)).status, 404);
  assert.equal((await call('admin', 'GET', '/api/admin/contracts')).body.templates.length, 1);
});
