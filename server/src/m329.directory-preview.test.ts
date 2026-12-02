import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { AVATAR_ID, previewFaces } from './avatars/library.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import { MemoryKV } from './store.js';

// M329 (owner, 2026-12-03: «دليل الأعضاء يظهر لغير المشترك زي ما العضو شايفه… بس ما يفتحلوش الأعضاء: يشوف الصفحة كلها
// مطموسة… وتحتها ان الخدمة للأعضاء أصحاب العضوية السنوية فقط»): the home now gives every visitor the door, so the proof
// that the door opens on NOTHING is here. A blur on the phone protects nobody: an account without the annual
// membership — and a guest — is sent no member at all, and the faces its locked page blurs are a fixed pick of the
// picture library, the same whoever is in the directory.
const PUBLIC_URL = 'https://api.example.test';
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'team@example.com', PUBLIC_URL });

/** The mock hub makes every verified account an admin; here only the team's own account is one. */
class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  private readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    if (contact && !contact.email.startsWith('m329.admin@')) return { ...response, contact: { ...contact, is_admin: 0, role: 'member', phone_verified: 1 } };
    return response;
  }
}

let built: BuiltApp;
let app: BuiltApp['app'];
type Person = { token: string; id: number; name: string; phone: string; email: string; membership: string };
const people = new Map<string, Person>();
const who = (key: string): Person => people.get(key)!;

let caller = 0;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>, token?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.29.0.${(caller += 1) % 250}`, headers: token ? { authorization: `Bearer ${token}` } : {} });
const as = (key: string | null, method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) => call(method, url, payload, key ? who(key).token : undefined);

async function signUp(key: string, name: string, email: string, phone: string): Promise<void> {
  const registered = await call('POST', '/api/auth/register', { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', jobTitle: 'مدير استثمار' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const me = verified.json().me as { id: number; membership: { status: string } };
  people.set(key, { token: verified.json().token as string, id: me.id, name, phone, email, membership: me.membership.status });
}

/** The three members of the directory; «+member@» makes an account an active annual member in the mock hub. */
const MEMBERS: [key: string, name: string][] = [['a', 'سلمان الدوسري'], ['b', 'خالد الشمري'], ['c', 'فهد المطيري']];
/** Whatever of a member an answer could give him away by: his name (whole or by word), his number, his e-mail, his card. */
async function traces(): Promise<string[]> {
  const found: string[] = [];
  for (const [key, name] of MEMBERS) {
    const mine = (await as(key, 'GET', '/api/directory/me')).json() as { card: { id: string; url: string } };
    found.push(...name.split(' '), who(key).phone.slice(1), who(key).email, mine.card.id, mine.card.url.split('/c/')[1]!);
  }
  return found;
}
const PREVIEW = previewFaces().map((id) => `${PUBLIC_URL}/avatars/thumb/${id}.webp`);

before(async () => {
  built = await buildApp({ config, kv: new MemoryKV(), hub: new LeveledHub() });
  app = built.app;
  await signUp('admin', 'ناصر العلي', 'm329.admin@gmail.com', '0558329610');
  await signUp('n', 'هاني السبيعي', 'm329.n@gmail.com', '0558329614');
});

after(async () => {
  await app.close();
});

test('m329: the locked page’s faces are a fixed pick of the picture library — the same with an empty directory and a full one', async () => {
  assert.equal(who('n').membership, 'unactivated');
  // The pick itself: eight library faces, no two the same, each one a file the server really serves.
  assert.equal(PREVIEW.length, 8);
  assert.equal(new Set(PREVIEW).size, 8);
  for (const id of previewFaces()) assert.match(id, AVATAR_ID);
  for (const url of PREVIEW) {
    const picture = await call('GET', url.slice(PUBLIC_URL.length));
    assert.deepEqual([picture.statusCode, picture.headers['content-type']], [200, 'image/webp'], url);
  }

  // Nobody is in the directory yet: this is the whole locked answer.
  const empty = { guest: (await as(null, 'GET', '/api/directory')).body, account: (await as('n', 'GET', '/api/directory')).body };
  assert.deepEqual(JSON.parse(empty.guest), { locked: true, reason: 'guest', members: [], preview: { faces: PREVIEW } });
  assert.deepEqual(JSON.parse(empty.account), { locked: true, reason: 'membership', members: [], preview: { faces: PREVIEW } });

  // Three members come in; one of them puts his own photo and a line on his card.
  let phone = 8329620;
  for (const [key, name] of MEMBERS) await signUp(key, name, `m329.${key}+member@gmail.com`, `055${(phone += 1)}`);
  for (const [key] of MEMBERS) assert.equal(who(key).membership, 'active');
  // Opening his own page gives a member his card (M314); the hub's registry is not read in this app.
  for (const [key] of MEMBERS) assert.equal((await as(key, 'GET', '/api/directory/me')).json().listed, true);
  const joined = await as('a', 'PUT', '/api/directory/me', { headline: 'أبحث عن شركاء في مشاريع التقنية المالية', interests: ['invest'] });
  assert.equal(joined.statusCode, 200, joined.body);
  const picked = await as('b', 'PUT', '/api/me/picture', { avatar: 'western-03' });
  assert.equal(picked.statusCode, 200, picked.body);

  // A member reads the others, as before — and no preview: that is the locked page's alone.
  const open = (await as('a', 'GET', '/api/directory')).json() as { locked: boolean; members: { name: string; photo: string }[]; preview?: unknown };
  assert.equal(open.locked, false);
  assert.deepEqual(open.members.map((card) => card.name).sort(), ['خالد الشمري', 'فهد المطيري'].sort());
  assert.equal(open.preview, undefined);
  assert.ok(open.members.some((card) => card.photo.endsWith('/avatars/western-03.webp')));

  // The locked answer did not move by a byte: it does not know the directory filled, nor who is in it, nor what they wear.
  const full = { guest: (await as(null, 'GET', '/api/directory')).body, account: (await as('n', 'GET', '/api/directory')).body };
  assert.deepEqual(full, empty);
  for (const query of ['?q=سلمان', '?persona=investor', '?q=خالد&persona=investor']) {
    assert.equal((await as('n', 'GET', `/api/directory${encodeURI(query)}`)).body, empty.account, query);
    assert.equal((await as(null, 'GET', `/api/directory${encodeURI(query)}`)).body, empty.guest, query);
  }
  assert.ok(!full.account.includes('western-03') && !full.account.includes('/avatars/photo/') && !full.account.includes('/flags/'));
});

test('m329: without the annual membership no route gives a member away — no name, no picture, no card, no way to ask', async () => {
  const hidden = await traces();
  const cardOfA = ((await as('a', 'GET', '/api/directory/me')).json() as { card: { id: string; url: string } }).card;
  const token = cardOfA.url.split('/c/')[1]!;

  for (const viewer of [null, 'n'] as const) {
    const reason = viewer ? 'membership' : 'guest';
    const bodies: [string, string][] = [];
    for (const url of ['/api/directory', `/api/directory?q=${encodeURIComponent('سلمان')}`, `/api/directory/members/${cardOfA.id}`, `/api/directory/card/${token}`]) {
      const answer = await as(viewer, 'GET', url);
      assert.equal(answer.statusCode, 200, url);
      assert.equal(answer.headers['cache-control'], 'no-store', url);
      assert.equal(answer.json().locked, true, url);
      assert.equal(answer.json().reason, reason, url);
      bodies.push([url, answer.body]);
    }
    // The card page and the scanned QR say the lock and nothing else; only the list carries the stand-in faces.
    assert.deepEqual(JSON.parse(bodies[2]![1]), { locked: true, reason });
    assert.deepEqual(JSON.parse(bodies[3]![1]), { locked: true, reason });
    if (viewer) {
      const requests = await as(viewer, 'GET', '/api/directory/requests');
      assert.deepEqual(requests.json(), { locked: true, reason, incoming: [], outgoing: [] });
      bodies.push(['/api/directory/requests', requests.body]);
    }
    for (const [url, body] of bodies) for (const piece of hidden) assert.ok(!body.includes(piece), `${url} → ${viewer ?? 'guest'}: «${piece}»`);

    // And the door does not open by asking: a request needs the membership (a session first, for a guest).
    const asked = await as(viewer, 'POST', '/api/directory/requests', { to: cardOfA.id });
    assert.equal(asked.statusCode, viewer ? 403 : 401, asked.body);
    for (const piece of hidden) assert.ok(!asked.body.includes(piece), `the refusal → ${viewer ?? 'guest'}: «${piece}»`);
  }

  // His own page tells the non-member he is not eligible, and counts nothing for him.
  const mine = (await as('n', 'GET', '/api/directory/me')).json() as { eligible: boolean; incoming: number };
  assert.deepEqual([mine.eligible, mine.incoming], [false, 0]);
});
