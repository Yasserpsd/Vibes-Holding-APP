import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { ANALYTICS_ALIASES_KEY, analyticsDayKey, type AnalyticsDayDoc } from './analytics/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { LogMailer } from './mail/mailer.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M323 (owner, 2026-12-02: 1,030 active people against 908 installs): a person is one visitor, whether the app
// reported his screens before he signed in (his device) or after (his account) — on the same day and on older days.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });
const kv = new MemoryKV();
let built: BuiltApp;
let app: BuiltApp['app'];
let token = '';
let contactId = 0;

const PHONE = 'device-phone-0001';
const TABLET = 'device-tablet-0002';
const STRANGER = 'device-guest-0003';

const report = (device: string, bearer?: string) =>
  app.inject({ method: 'POST', url: '/api/analytics/screens', payload: { device, screens: ['home'] }, headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });

before(async () => {
  built = await buildApp({ config, kv, hub: new MockHubClient(), mailer: new LogMailer() });
  app = built.app;
  const registered = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { name: 'عضو نادي المستثمرين', country: 'sa', phone: '0557733001', email: 'm323+member@gmail.com', password: 'secret123', persona: 'neutral', bio: 'حساب اختبار لعدّ النشطين في M323.' },
  });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE } });
  assert.equal(verified.statusCode, 200, verified.body);
  token = verified.json().token as string;
  contactId = verified.json().me.id as number;
});

after(async () => {
  await app.close();
});

test('a person who signs in is one visitor, not his device and his account', async () => {
  // The gate's screens before the sign-in, then the same phone signed in.
  assert.equal((await report(PHONE)).statusCode, 200);
  assert.equal((await report(PHONE, token)).statusCode, 200);
  const { active, days } = await built.analytics.overview(30);
  assert.equal(active.today, 1);
  assert.equal(active.month, 1);
  assert.equal(active.monthAccounts, 1);
  assert.equal(active.monthGuests, 0);
  assert.equal(days[days.length - 1]?.visitors, 1);
});

test('a device that never signed in stays a guest; a second device of the account adds nobody', async () => {
  await report(STRANGER);
  await report(TABLET, token);
  const { active } = await built.analytics.overview(30);
  assert.equal(active.month, 2);
  assert.equal(active.monthAccounts, 1);
  assert.equal(active.monthGuests, 1);
});

test('older days are corrected once the account opens the app again', async () => {
  // Ten days ago the tablet was a guest and the account was counted beside it: two keys for one person.
  const past = riyadhDay(Date.now() - 10 * DAY_MS);
  await kv.set(analyticsDayKey(past), { screens: { home: 4 }, events: {}, visitors: [`d:${TABLET}`, `c:${contactId}`, 'd:device-other-0009'] } satisfies AnalyticsDayDoc);
  const { active, days } = await built.analytics.overview(30);
  assert.equal(days.find((day) => day.day === past)?.visitors, 2);
  // The account, today's stranger and the other old device.
  assert.equal(active.month, 3);
  assert.equal(active.monthAccounts, 1);
});

test('the links are kept in the store and say nothing but device → account', async () => {
  const stored = await kv.get<{ map: Record<string, string> }>(ANALYTICS_ALIASES_KEY);
  assert.deepEqual(stored?.map, { [`d:${PHONE}`]: `c:${contactId}`, [`d:${TABLET}`]: `c:${contactId}` });
});
