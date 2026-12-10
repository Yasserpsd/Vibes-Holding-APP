import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M310 (owner, 2026-12-01: «اختار المستثمرين مثلا والمحايدين او اختار المحايدين و رواد الأعمال و العضوية الشرفية»):
// one message for several groups at once, «العضوية الشرفية» among them; honorary members still hear nothing else.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', WHATSAPP_TOKEN: 'test-token-not-a-real-one-310', WHATSAPP_PHONE_ID: '100310', WHATSAPP_WABA_ID: '200310' });

const whatsappTo: string[] = [];
const pushedTo: string[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  const url = String(input);
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url === 'https://exp.host/--/api/v2/push/send') {
    const messages = JSON.parse(String(init?.body)) as { to: string; data: { type: string } }[];
    pushedTo.push(...messages.filter((message) => message.data.type === 'post').map((message) => message.to));
    return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
  }
  if (!url.startsWith('https://graph.facebook.com/')) return json({});
  if (url.includes('/message_templates')) {
    const name = new URL(url).searchParams.get('name') ?? '';
    if (/^club_(account_inbox|inbox_alert)/.test(name)) return json({ data: [] }); // M334: not filed with Meta in this test
    return json({ data: ['ar', 'en'].map((language) => ({ name, language, status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: name === 'club_membership_active' ? '{{1}} {{2}}' : '{{1}}' }] })) });
  }
  const message = JSON.parse(String(init?.body ?? '{}')) as { to: string; template: { name: string } };
  if (message.template.name === 'club_inbox_notice') whatsappTo.push(message.to);
  return json({ messages: [{ id: `wamid.${whatsappTo.length}` }] });
};

const hub = new MockHubClient();
let app: Awaited<ReturnType<typeof buildApp>>['app'];
let adminToken = '';
let caller = 0;
type User = { token: string; id: number; phone: string };
const users = {} as Record<'honorary' | 'investor' | 'entrepreneur' | 'neutral', User>;

const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, token?: string) => {
  caller += 1;
  return app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.31.0.${(caller % 250) + 1}`, headers: token ? { authorization: `Bearer ${token}` } : {} });
};

let phone = 8531000;
async function signUp(email: string, name: string, persona: string, admin = false): Promise<User> {
  phone += 1;
  const registered = await call('POST', '/api/auth/register', { name, country: 'sa', phone: `055${phone}`, email, password: 'secret123', persona, bio: 'حساب لاختبار رسائل عدة فئات.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const user = { token: verified.json().token as string, id: verified.json().me.id as number, phone: `96655${phone}` };
  if (!admin) {
    // The mock makes every verified account an admin: a plain member is set back by hand.
    (hub as unknown as { contacts: Map<number, { role: string }> }).contacts.get(user.id)!.role = 'member';
    await call('GET', '/api/me?fresh=1', undefined, user.token);
  }
  assert.equal((await call('POST', '/api/push/tokens', { token: `ExponentPushToken[m310-device-of-${user.id}]`, platform: 'ios' }, user.token)).statusCode, 200);
  return user;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
const device = (user: User) => `ExponentPushToken[m310-device-of-${user.id}]`;

before(async () => {
  // M347: a first publish at night keeps its WhatsApp notice for 08:00. This file is about the day, whenever it runs.
  mock.timers.enable({ apis: ['Date'], now: Date.parse(`${riyadhDay(Date.now())}T12:00:00+03:00`) });
  const built = await buildApp({ config, kv: new MemoryKV(), hub, fetchImpl: fetchStub });
  app = built.app;
  adminToken = (await signUp('m310.admin@gmail.com', 'ناصر العلي', 'investor', true)).token;
  users.honorary = await signUp('m310.honorary@gmail.com', 'فهد الدوسري', 'investor');
  users.investor = await signUp('m310.investor@gmail.com', 'سالم القحطاني', 'investor');
  users.entrepreneur = await signUp('m310.entrepreneur@gmail.com', 'خالد الحربي', 'entrepreneur');
  users.neutral = await signUp('m310.neutral@gmail.com', 'ماجد العمري', 'neutral');
  const granted = await call('POST', `/api/admin/accounts/${users.honorary.id}/honorary`, { on: true, note: 'شريك رسمي في عقد التأسيس', confirm: true }, adminToken);
  assert.equal(granted.statusCode, 200, granted.body);
  await settle();
});

after(async () => {
  await app.close();
  mock.timers.reset();
});

async function send(audience: Record<string, unknown>) {
  whatsappTo.length = 0;
  pushedTo.length = 0;
  const created = await call('POST', '/api/admin/posts', { title: 'رسالة الفئات', body: 'نص الرسالة.', status: 'published', audience }, adminToken);
  assert.equal(created.statusCode, 201, created.body);
  await settle();
  const id = created.json().post.id as string;
  const seen = async (token?: string) => ((await call('GET', '/api/posts?limit=50', undefined, token)).json().posts as { id: string; audience: string }[]).find((post) => post.id === id);
  return { id, seen };
}

test('neutral + entrepreneurs + honorary: exactly those three read it, hear it and get it on WhatsApp', async () => {
  const audience = { type: 'groups', groups: ['neutral', 'entrepreneur', 'honorary'] };
  const reach = await call('POST', '/api/admin/posts/reach', { audience }, adminToken);
  assert.deepEqual({ members: reach.json().members, devices: reach.json().devices }, { members: 3, devices: 3 }, reach.body);

  const { seen } = await send(audience);
  // The installed app reads it like a category message.
  assert.equal((await seen(users.honorary.token))?.audience, 'persona');
  assert.ok(await seen(users.entrepreneur.token));
  assert.ok(await seen(users.neutral.token));
  assert.equal(await seen(users.investor.token), undefined);
  assert.equal(await seen(adminToken), undefined);
  assert.equal(await seen(), undefined);

  assert.deepEqual([...pushedTo].sort(), [device(users.honorary), device(users.entrepreneur), device(users.neutral)].sort());
  assert.deepEqual([...whatsappTo].sort(), [users.honorary.phone, users.entrepreneur.phone, users.neutral.phone].sort());
});

test('investors + neutral leave the honorary investor out (M232 isolation stays)', async () => {
  const audience = { type: 'groups', groups: ['investor', 'neutral'] };
  assert.equal((await call('POST', '/api/admin/posts/reach', { audience }, adminToken)).json().members, 3);
  const { seen } = await send(audience);
  assert.ok(await seen(users.investor.token));
  assert.ok(await seen(users.neutral.token));
  assert.equal(await seen(users.honorary.token), undefined);
  assert.equal(await seen(users.entrepreneur.token), undefined);
  assert.ok(!pushedTo.includes(device(users.honorary)));
  assert.ok(!whatsappTo.includes(users.honorary.phone));
});

test('honorary alone reaches only the honorary members; a message for everyone still skips them', async () => {
  const only = await send({ type: 'groups', groups: ['honorary'] });
  assert.ok(await only.seen(users.honorary.token));
  assert.equal(await only.seen(users.investor.token), undefined);
  assert.deepEqual(pushedTo, [device(users.honorary)]);
  assert.deepEqual(whatsappTo, [users.honorary.phone]);

  const everyone = await send({ type: 'all' });
  assert.equal(await everyone.seen(users.honorary.token), undefined);
  assert.ok(await everyone.seen(users.investor.token));
  assert.ok(!pushedTo.includes(device(users.honorary)));
});

test('an empty or repeated list of groups is refused', async () => {
  for (const groups of [[], ['neutral', 'neutral'], ['vip']]) {
    const refused = await call('POST', '/api/admin/posts', { title: 'رسالة', body: '', status: 'draft', audience: { type: 'groups', groups } }, adminToken);
    assert.equal(refused.statusCode, 400, refused.body);
  }
});
