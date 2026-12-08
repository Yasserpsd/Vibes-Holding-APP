import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { audienceSchema, canSee, fitsPaid, type PostAudience, type PostViewer } from './posts/service.js';
import { MemoryKV } from './store.js';
import { accountInAudience } from './whatsapp/tell.js';

// M342 (owner, 2026-12-08: the number he sees is exactly the number that is sent to): «لم يدفع» in its two halves —
// «لم يدفع أبدًا» (`never`) and «انتهت عضويتهم» (`expired`) — on the members page and as message audiences; the two
// together are `unpaid`, which keeps meaning what every stored message meant by it.

const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });
const hub = new MockHubClient();
const contacts = (hub as unknown as { contacts: Map<number, { role: string }> }).contacts;
let app: Awaited<ReturnType<typeof buildApp>>['app'];
let adminToken = '';
let caller = 0;
type User = { token: string; id: number };
const users = {} as Record<'paid' | 'never' | 'neverToo' | 'expired', User>;

const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, token?: string) => {
  caller += 1;
  return app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.43.1.${(caller % 250) + 1}`, headers: token ? { authorization: `Bearer ${token}` } : {} });
};

let phone = 8634200;
async function signUp(email: string, name: string, admin = false): Promise<User> {
  phone += 1;
  const registered = await call('POST', '/api/auth/register', { name, country: 'sa', phone: `055${phone}`, email, password: 'secret123', persona: 'neutral', bio: 'حساب لاختبار جمهور من لم يدفع.' });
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

const reach = async (audience: PostAudience): Promise<number> => {
  const answer = await call('POST', '/api/admin/posts/reach', { audience }, adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json().members as number;
};
const listTotal = async (query: string): Promise<{ total: number; ids: number[] }> => {
  const answer = await call('GET', `/api/admin/accounts?${query}`, undefined, adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  return { total: answer.json().total as number, ids: (answer.json().items as { id: number }[]).map((item) => item.id).sort((a, b) => a - b) };
};

before(async () => {
  const built = await buildApp({ config, kv: new MemoryKV(), hub });
  app = built.app;
  adminToken = (await signUp('m342b.admin@gmail.com', 'ناصر العلي', true)).token;
  users.paid = await signUp('m342b.paid+member@gmail.com', 'سالم القحطاني');
  users.never = await signUp('m342b.never@gmail.com', 'خالد الحربي');
  users.neverToo = await signUp('m342b.nevertoo@gmail.com', 'ماجد العمري');
  users.expired = await signUp('m342b.old+expired@gmail.com', 'فهد الدوسري');
});

after(async () => {
  await app.close();
});

test('M342: an account is in «لم يدفع أبدًا» or in «انتهت عضويتهم», never in both, and `unpaid` is the two together', () => {
  const account = (state: string, extra: Record<string, unknown> = {}) => ({ state, persona: 'neutral', honorary: 0, partner: 0, ...extra });
  const fits = (state: string, extra?: Record<string, unknown>) => (['paid', 'unpaid', 'never', 'expired'] as const).filter((paid) => accountInAudience(account(state, extra), null, paid));
  assert.deepEqual(fits('member'), ['paid']);
  assert.deepEqual(fits('unpaid'), ['unpaid', 'never']);
  assert.deepEqual(fits('expired'), ['unpaid', 'expired']);
  // A Success Partner is in no payment audience (M337); an honorary member is given his membership (M310) and reached only by name of his group.
  assert.deepEqual(fits('member', { partner: 1 }), []);
  assert.equal(accountInAudience(account('member', { honorary: 1 }), null, 'never'), false);
  assert.equal(accountInAudience(account('lead'), null, 'never'), false);

  // The reader of a message, judged from his own account: an unknown «انتهت» fits neither half, and still fits `unpaid`.
  assert.equal(fitsPaid('never', { paid: false, expired: false }), true);
  assert.equal(fitsPaid('expired', { paid: false, expired: false }), false);
  assert.equal(fitsPaid('expired', { paid: false, expired: true }), true);
  assert.equal(fitsPaid('never', { paid: false, expired: true }), false);
  assert.equal(fitsPaid('never', { paid: false }), false);
  assert.equal(fitsPaid('expired', { paid: false, expired: null }), false);
  assert.equal(fitsPaid('unpaid', { paid: false }), true);
  assert.equal(fitsPaid('never', { paid: true, expired: false }), false);

  const viewer = (extra: Partial<NonNullable<PostViewer>>): PostViewer => ({ contactId: 7, persona: 'neutral', ...extra });
  const post = (paid: 'paid' | 'unpaid' | 'never' | 'expired') => ({ audience: { type: 'persona', persona: 'neutral', paid } as PostAudience });
  assert.deepEqual((['paid', 'unpaid', 'never', 'expired'] as const).filter((paid) => canSee(post(paid), viewer({ paid: false, expired: true }))), ['unpaid', 'expired']);
  assert.deepEqual((['paid', 'unpaid', 'never', 'expired'] as const).filter((paid) => canSee(post(paid), viewer({ paid: false, expired: false }))), ['unpaid', 'never']);
  assert.deepEqual((['paid', 'unpaid', 'never', 'expired'] as const).filter((paid) => canSee(post(paid), viewer({ paid: true, expired: false }))), ['paid']);

  // What was stored before is read as before; the two new values are accepted beside it.
  for (const paid of ['paid', 'unpaid', 'never', 'expired']) assert.equal(audienceSchema.safeParse({ type: 'paid', paid }).success, true, paid);
  assert.equal(audienceSchema.safeParse({ type: 'paid', paid: 'lapsed' }).success, false);
});

test('M342: each chip of the members page counts the people its message audience sends to', async () => {
  const facets = (await call('GET', '/api/admin/accounts/facets', undefined, adminToken)).json() as { state: Record<string, number> };
  // The admin's own account never paid either: it is on the chip and in the audience alike.
  assert.equal(facets.state.unpaid, 3);
  assert.equal(facets.state.expired, 1);
  assert.equal(await reach({ type: 'paid', paid: 'never' }), facets.state.unpaid);
  assert.equal(await reach({ type: 'paid', paid: 'expired' }), facets.state.expired);
  assert.equal(await reach({ type: 'paid', paid: 'unpaid' }), facets.state.unpaid! + facets.state.expired!);
  assert.equal(await reach({ type: 'persona', persona: 'neutral', paid: 'expired' }), 1);
  assert.equal(await reach({ type: 'groups', groups: ['neutral', 'investor'], paid: 'never' }), 3);

  // The two chips held together: one list, its headline and its chips' numbers agree with the audience `unpaid`.
  const both = await listTotal('state=unpaid_expired');
  assert.equal(both.total, 4);
  assert.deepEqual(both.ids, [(await listTotal('state=unpaid')).ids, (await listTotal('state=expired')).ids].flat().sort((a, b) => a - b));
  const held = (await call('GET', '/api/admin/accounts/facets?state=unpaid_expired&persona=neutral', undefined, adminToken)).json() as { total: number; state: Record<string, number>; persona: Record<string, number> };
  assert.equal(held.total, 4);
  assert.deepEqual([held.state.unpaid, held.state.expired], [3, 1]);
  assert.deepEqual([held.persona.all, held.persona.neutral, held.persona.investor], [4, 4, 0]);
});

test('M342: a message for «انتهت عضويتهم» is read by the member whose membership ended, not by one who never paid', async () => {
  const publish = async (title: string, paid: 'never' | 'expired' | 'unpaid') => {
    const created = await call('POST', '/api/admin/posts', { title, body: 'نص الرسالة.', status: 'published', audience: { type: 'paid', paid } }, adminToken);
    assert.equal(created.statusCode, 201, created.body);
  };
  await publish('لمن انتهت عضويتهم', 'expired');
  await publish('لمن لم يدفع أبدًا', 'never');
  await publish('لكل من لم يدفع', 'unpaid');
  const titles = async (user: User): Promise<string[]> => {
    const feed = await call('GET', '/api/posts', undefined, user.token);
    assert.equal(feed.statusCode, 200, feed.body);
    return ((feed.json().posts ?? feed.json().items) as { title: string }[]).map((post) => post.title).sort();
  };
  assert.deepEqual(await titles(users.expired), ['لكل من لم يدفع', 'لمن انتهت عضويتهم'].sort());
  assert.deepEqual(await titles(users.never), ['لكل من لم يدفع', 'لمن لم يدفع أبدًا'].sort());
  assert.deepEqual(await titles(users.paid), []);
});
