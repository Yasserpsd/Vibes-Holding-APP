import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import type { FastifyBaseLogger } from 'fastify';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import { PushService } from './push/service.js';
import { DEFAULT_VISITOR_MESSAGES, VisitorPush } from './push/visitors.js';
import { MemoryKV } from './store.js';

// M326: a visitor (the app is open, no account) can hear from the club — through a registry of his own, a dashboard
// message, and three automatic reminders that never start on old devices, never repeat and never leave at night.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });

type Sent = { to: string; title: string; body: string; data: Record<string, string> };
let pushed: Sent[] = [];
let dead = new Set<string>();
const fetchStub: typeof fetch = async (input, init) => {
  if (String(input) !== 'https://exp.host/--/api/v2/push/send') throw new Error(`unexpected fetch: ${String(input)}`);
  const messages = JSON.parse(String(init?.body)) as Sent[];
  pushed.push(...messages);
  return new Response(JSON.stringify({ data: messages.map((message) => (dead.has(message.to) ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok', id: 'ticket' })) }), { status: 200 });
};

/** The mock hub makes every verified account an admin; the accounts named here are plain members. */
class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  readonly members = new Set<number>();
  private readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    if (contact && this.members.has(contact.id)) return { ...response, contact: { ...contact, is_admin: 0, role: 'member' } };
    return response;
  }
}

const hub = new LeveledHub();
const kv = new MemoryKV();
let built: BuiltApp;
let app: BuiltApp['app'];
let adminToken = '';
let member = { token: '', id: 0 };
const VISITOR = 'ExponentPushToken[m326visitor01]';
const ENGLISH = 'ExponentPushToken[m326english01]';
const JOINER = 'ExponentPushToken[m326joiner001]';
const MEMBER_PHONE = 'ExponentPushToken[m326member001]';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>, token?: string, lang?: string) =>
  app.inject({ method, url, payload, headers: { ...bearer(token), ...(lang ? { 'x-app-lang': lang } : {}) } });

async function signUp(name: string, email: string, phone: string): Promise<{ token: string; id: number }> {
  const registered = await send('POST', '/api/auth/register', { name, country: 'sa', phone, email, password: 'secret123', persona: 'investor', bio: 'حساب لاختبار إشعارات الزوار.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

const overview = async () => (await get('/api/admin/push/visitors', adminToken)).json() as { visitors: number; joined: number; byPlatform: { android: number; ios: number }; settings: { enabled: boolean; messages: { title: string }[] }; stats: { sent: number[]; manual: number } };
const reached = () => [...new Set(pushed.map((message) => message.to))].sort();

before(async () => {
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub });
  app = built.app;
  adminToken = (await signUp('ناصر العلي', 'm326.admin@gmail.com', '0558532601')).token;
  member = await signUp('خالد الحربي', 'm326.member@gmail.com', '0558532602');
  hub.members.add(member.id);
  await get('/api/me?fresh=1', member.token);
});

after(async () => {
  await app.close();
});

test('a visitor registers his device without an account, and the dashboard counts him', async () => {
  assert.equal((await send('POST', '/api/push/visitors', { token: VISITOR, platform: 'ios' })).statusCode, 200);
  assert.equal((await send('POST', '/api/push/visitors', { token: ENGLISH, platform: 'android' }, undefined, 'en')).statusCode, 200);
  // The same device at its next launch is the same visitor.
  assert.equal((await send('POST', '/api/push/visitors', { token: VISITOR, platform: 'ios' })).statusCode, 200);
  assert.equal((await send('POST', '/api/push/visitors', { token: 'not-a-token-at-all', platform: 'ios' })).statusCode, 400);

  const seen = await overview();
  assert.equal(seen.visitors, 2);
  assert.deepEqual(seen.byPlatform, { android: 1, ios: 1 });
  assert.equal(seen.joined, 0);
  assert.equal(seen.settings.enabled, true);
  assert.equal(seen.settings.messages.length, 3);

  assert.equal((await get('/api/admin/push/visitors')).statusCode, 401);
  assert.equal((await get('/api/admin/push/visitors', member.token)).statusCode, 403, 'the registry is the management\'s');
});

test('a visitor hears nothing the club sends to its accounts, and an account hears nothing sent to visitors', async () => {
  assert.equal((await send('POST', '/api/push/tokens', { token: MEMBER_PHONE, platform: 'ios' }, member.token)).statusCode, 200);
  pushed = [];
  await built.push.broadcast({ title: 'للأعضاء', body: 'رسالة للحسابات.', data: { type: 'post', screen: '/posts/1' } });
  assert.deepEqual(reached(), [MEMBER_PHONE]);

  pushed = [];
  const answer = await send('POST', '/api/admin/push/visitors/send', { title: 'أهلًا بك', body: 'أكمل تسجيلك.', titleEn: 'Welcome', bodyEn: 'Complete your sign-up.' }, adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  assert.equal(answer.json().sent, 2);
  assert.deepEqual(reached(), [ENGLISH, VISITOR].sort());
  assert.equal(pushed.find((message) => message.to === VISITOR)?.title, 'أهلًا بك');
  assert.equal(pushed.find((message) => message.to === ENGLISH)?.title, 'Welcome', 'an English app hears the English wording');
  assert.equal(pushed[0]?.data.screen, '/welcome', 'a tap opens the gate');
  assert.equal((await overview()).stats.manual, 2);
  assert.equal((await send('POST', '/api/admin/push/visitors/send', { title: 'x', body: 'y' }, member.token)).statusCode, 403);
});

test('a visitor who signs in leaves the visitors for good, even after he signs out', async () => {
  assert.equal((await send('POST', '/api/push/visitors', { token: JOINER, platform: 'android' })).statusCode, 200);
  assert.equal((await overview()).visitors, 3);
  // He makes an account: the app registers the same device under it.
  assert.equal((await send('POST', '/api/push/tokens', { token: JOINER, platform: 'android' }, member.token)).statusCode, 200);
  let seen = await overview();
  assert.equal(seen.visitors, 2);
  assert.equal(seen.joined, 1);
  // He signs out; the app, a guest again, registers the device as a visitor's.
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/push/tokens', payload: { token: JOINER }, headers: bearer(member.token) })).statusCode, 200);
  assert.equal((await send('POST', '/api/push/visitors', { token: JOINER, platform: 'android' })).statusCode, 200);
  seen = await overview();
  assert.equal(seen.visitors, 2, 'an account holder is never «a visitor who did not register»');

  pushed = [];
  await send('POST', '/api/admin/push/visitors/send', { title: 'تذكير', body: 'نص.' }, adminToken);
  assert.ok(!reached().includes(JOINER));
});

test('a device whose app was removed leaves the registry', async () => {
  dead = new Set([ENGLISH]);
  await send('POST', '/api/admin/push/visitors/send', { title: 'تذكير', body: 'نص.' }, adminToken);
  dead = new Set();
  assert.equal((await overview()).visitors, 1);
});

test('the dashboard edits the reminder wording and switches it off', async () => {
  const messages = DEFAULT_VISITOR_MESSAGES.map((message, index) => (index === 0 ? { ...message, title: 'عنوان جديد' } : message));
  const saved = await send('PUT', '/api/admin/push/visitors', { enabled: false, messages }, adminToken);
  assert.equal(saved.statusCode, 200, saved.body);
  const seen = await overview();
  assert.equal(seen.settings.enabled, false);
  assert.equal(seen.settings.messages[0]?.title, 'عنوان جديد');
  assert.equal((await send('PUT', '/api/admin/push/visitors', { enabled: true, messages: messages.slice(0, 2) }, adminToken)).statusCode, 400, 'three steps, three wordings');
});

// ---- The automatic reminder, with a clock of its own ----
const HOUR = 3_600_000;
// 2026-12-05 12:00 Riyadh (09:00 UTC): daytime.
const NOON = Date.parse('2026-12-05T09:00:00.000Z');
const log = { info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as FastifyBaseLogger;

function rig(start: number) {
  const clock = { now: start };
  const store = new MemoryKV();
  const push = new PushService({ kv: store, log, fetchImpl: fetchStub });
  const flags = { on: true };
  const service = new VisitorPush({ kv: store, log, push, enabled: () => flags.on, now: () => clock.now });
  return { clock, store, push, service, flags };
}
const token = (name: string) => `ExponentPushToken[m326-${name}]`;

test('three reminders in a device\'s life — a day, three days, seven days — then silence', async () => {
  const { clock, service } = rig(NOON);
  await service.register({ token: token('auto-1'), platform: 'ios' }, 'ar');

  pushed = [];
  clock.now = NOON + 23 * HOUR;
  assert.deepEqual(await service.run(), { sent: 0, dropped: 0 }, 'nothing before a day has passed');

  clock.now = NOON + 24 * HOUR;
  assert.deepEqual(await service.run(), { sent: 1, dropped: 0 });
  assert.equal(pushed[0]?.title, DEFAULT_VISITOR_MESSAGES[0]?.title);
  assert.deepEqual(await service.run(), { sent: 0, dropped: 0 }, 'the same step never leaves twice');

  clock.now = NOON + 72 * HOUR;
  assert.equal((await service.run()).sent, 1);
  assert.equal(pushed[1]?.title, DEFAULT_VISITOR_MESSAGES[1]?.title);

  clock.now = NOON + 168 * HOUR;
  assert.equal((await service.run()).sent, 1);
  assert.equal(pushed[2]?.title, DEFAULT_VISITOR_MESSAGES[2]?.title);

  clock.now = NOON + 400 * HOUR;
  assert.deepEqual(await service.run(), { sent: 0, dropped: 0 });
  assert.equal(pushed.length, 3, 'three messages in all');
  assert.deepEqual((await service.overview()).stats.sent, [1, 1, 1]);
});

test('nothing leaves at night; the reminder waits for the morning', async () => {
  // Saved at 23:30 Riyadh: its first step falls at 23:30 the next day.
  const night = Date.parse('2026-12-05T20:30:00.000Z');
  const { clock, service } = rig(night);
  await service.register({ token: token('night-1'), platform: 'android' }, 'ar');
  pushed = [];
  clock.now = night + 24 * HOUR;
  assert.deepEqual(await service.run(), { sent: 0, dropped: 0 });
  // 08:59 Riyadh: still quiet. 09:10: it leaves.
  clock.now = Date.parse('2026-12-07T05:59:00.000Z');
  assert.equal((await service.run()).sent, 0);
  clock.now = Date.parse('2026-12-07T06:10:00.000Z');
  assert.equal((await service.run()).sent, 1);
});

test('a first pass over old devices sends nothing late (the switch comes on after two weeks)', async () => {
  const { clock, service, flags } = rig(NOON);
  flags.on = false;
  for (let index = 0; index < 5; index += 1) await service.register({ token: token(`old-${index}`), platform: 'ios' }, 'ar');
  clock.now = NOON + 14 * 24 * HOUR;
  assert.deepEqual(await service.run(), { sent: 0, dropped: 0 }, 'off is off');

  flags.on = true;
  pushed = [];
  for (let pass = 0; pass < 4; pass += 1) await service.run();
  assert.equal(pushed.length, 0, 'every step of every old device was dropped, none sent late');
});

test('a device an account took meanwhile hears no reminder, and a claimed one is skipped', async () => {
  const { clock, service, push } = rig(NOON);
  await service.register({ token: token('taken-1'), platform: 'ios' }, 'ar');
  await service.register({ token: token('claimed-1'), platform: 'ios' }, 'ar');
  await push.register(7, { token: token('taken-1'), platform: 'ios' });
  await service.claim(token('claimed-1'));
  pushed = [];
  clock.now = NOON + 24 * HOUR;
  assert.equal((await service.run()).sent, 0);
  assert.equal(pushed.length, 0);
});

test('the dashboard switch stops the automatic reminder', async () => {
  const { clock, service } = rig(NOON);
  await service.register({ token: token('switch-1'), platform: 'ios' }, 'en');
  await service.saveSettings({ enabled: false, messages: DEFAULT_VISITOR_MESSAGES });
  pushed = [];
  clock.now = NOON + 24 * HOUR;
  assert.equal((await service.run()).sent, 0);
  await service.saveSettings({ enabled: true, messages: DEFAULT_VISITOR_MESSAGES });
  assert.equal((await service.run()).sent, 1);
  assert.equal(pushed[0]?.title, DEFAULT_VISITOR_MESSAGES[0]?.titleEn, 'an English app hears English');
});
