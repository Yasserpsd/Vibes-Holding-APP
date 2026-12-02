import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M325 (owner, 2026-12-02: «عايز ألغي الذهب خالص متخليش اي اشعارات تخص الذهب توصل في التطبيق اقفلها تماما من سيرفر»):
// a server that sets nothing sends no gold push of any kind — neither the club-wide alert with its calm daily line
// (MARKET_ALERTS) nor a member's own rule (GOLD_ALERTS). The feed is a fixture and Expo is a stub, as in m306.

const gold = { price: 4000, prev: 4000, at: Date.now() };
const pushed: { to: string; title: string }[] = [];
const stub: typeof fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url === 'https://exp.host/--/api/v2/push/send') {
    const messages = JSON.parse(String(init?.body)) as { to: string; title: string }[];
    pushed.push(...messages);
    return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
  }
  if (url.startsWith('https://query1.finance.yahoo.com/v7/finance/spark')) {
    return json({ spark: { result: [{ symbol: 'GC=F', response: [{ meta: { regularMarketPrice: gold.price, previousClose: gold.prev, regularMarketTime: Math.floor(gold.at / 1000) } }] }] } });
  }
  if (url.startsWith('https://query1.finance.yahoo.com/')) return new Response('none', { status: 404 });
  return json({});
};

// Nothing about gold is set here: this is the server as Railway runs it.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });
let built: BuiltApp;
let app: BuiltApp['app'];

const MIN = 60_000;
const at = (days: number, time: string) => Date.parse(`${riyadhDay(Date.now() + days * DAY_MS)}T${time}:00+03:00`);

before(async () => {
  built = await buildApp({ config, kv: new MemoryKV(), hub: new MockHubClient(), fetchImpl: stub });
  app = built.app;
});

after(async () => {
  await app.close();
});

test('both gold switches are off unless a server turns them on', () => {
  assert.equal(config.MARKET_ALERTS, '0');
  assert.equal(config.GOLD_ALERTS, '0');
  const on = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', MARKET_ALERTS: '1', GOLD_ALERTS: '1' });
  assert.equal(on.MARKET_ALERTS, '1');
  assert.equal(on.GOLD_ALERTS, '1');
});

test('gold jumps 5%: a member with his own rule on and a device hears nothing, from either sender', async () => {
  const headers = { 'x-app-lang': 'ar' };
  const registered = await app.inject({ method: 'POST', url: '/api/auth/register', headers, payload: { name: 'سالم القحطاني', country: 'sa', phone: '0558332501', email: 'm325.member@gmail.com', password: 'secret123', persona: 'investor', bio: 'حساب اختبار إيقاف تنبيهات الذهب.' } });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await app.inject({ method: 'POST', url: '/api/auth/verify', headers, payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE } });
  assert.equal(verified.statusCode, 200, verified.body);
  const token = verified.json().token as string;
  const id = verified.json().me.id as number;
  const auth = { ...headers, authorization: `Bearer ${token}` };
  const device = await app.inject({ method: 'POST', url: '/api/push/tokens', headers: auth, payload: { token: 'ExponentPushToken[m325-member]', platform: 'android' } });
  assert.equal(device.statusCode, 200, device.body);

  // His saved rule stays his (the current store build still shows the card); it only never fires.
  const first = at(2, '11:00');
  Object.assign(gold, { price: 4000, prev: 4000, at: first - MIN });
  const saved = await built.goldAlerts.save(id, { on: true, mode: 'percent', percent: 1 }, first);
  assert.equal(saved.on, true);

  const from = pushed.length;
  // Two readings (the first one after an outage only records in m306), then the club-wide pass.
  assert.equal(await built.goldAlerts.tick(first + MIN), 0);
  Object.assign(gold, { price: 4200, prev: 4000, at: first + 4 * MIN });
  assert.equal(await built.goldAlerts.tick(first + 5 * MIN), 0);
  assert.equal(await built.marketAlerts.tick(first + 6 * MIN), 0);
  // The calm daily line had its hour too (17:00 Riyadh by default).
  Object.assign(gold, { price: 4200, prev: 4000, at: at(2, '17:29') });
  assert.equal(await built.marketAlerts.tick(at(2, '17:30')), 0);
  assert.equal(await built.goldAlerts.tick(at(2, '17:31')), 0);
  assert.deepEqual(pushed.slice(from), []);
  assert.equal((await built.marketAlerts.status(at(2, '17:32'))).enabled, false);
});
