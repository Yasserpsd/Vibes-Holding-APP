import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { MockHubClient } from '../hub/mock.js';
import { MemoryKV } from '../store.js';

const kv = new MemoryKV();
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock' });
let app: Awaited<ReturnType<typeof buildApp>>['app'];

before(async () => {
  const built = await buildApp({ config, kv, hub: new MockHubClient() });
  app = built.app;
});

after(async () => {
  await app.close();
});

test('legal pages are public Arabic HTML and declare the first-party analytics', async () => {
  for (const path of ['/legal/privacy', '/legal/terms', '/legal/account-deletion']) {
    const res = await app.inject({ method: 'GET', url: path });
    assert.equal(res.statusCode, 200, path);
    assert.match(String(res.headers['content-type']), /text\/html/);
    assert.ok(res.body.includes('dir="rtl"'), path);
    assert.ok(res.body.includes('نادي المستثمرين'), path);
  }
  const privacy = await app.inject({ method: 'GET', url: '/legal/privacy' });
  // M33 analytics must be declared (M8), in Arabic and in the English summary.
  assert.ok(privacy.body.includes('معرّف جهاز عشوائي'));
  assert.ok(privacy.body.includes('random device identifier'));
  // The AppsFlyer ads measurement and the ad networks are declared, never denied.
  assert.ok(privacy.body.includes('AppsFlyer'));
  assert.ok(privacy.body.includes('قياس الإعلانات'));
  assert.ok(privacy.body.includes('Snapchat, TikTok and Apple Ads'));
  assert.ok(!privacy.body.includes('no third-party analytics SDK'));
  assert.ok(!privacy.body.includes('ولا نشاركها لأغراض إعلانية'));
  const terms = await app.inject({ method: 'GET', url: '/legal/terms' });
  assert.ok(terms.body.includes('ضمانًا لعوائد'));
  // M320: the owner's financial obligation paragraph, in both languages of the combined page.
  assert.ok(terms.body.includes('الذمة المالية') && terms.body.includes('وتبقى هذه الحصة في ذمتك'));
  assert.ok(terms.body.includes('Financial Obligation') && terms.body.includes('at least 10%'));
});

test('the store settings fall back to the server-hosted legal pages', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/membership/store' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.ok(String(body.termsUrl).endsWith('/legal/terms'));
  assert.ok(String(body.privacyUrl).endsWith('/legal/privacy'));
});

test('deletion requests validate the e-mail, honeypot and rate limit', async () => {
  const form = (payload: string) =>
    app.inject({ method: 'POST', url: '/legal/account-deletion', payload, headers: { 'content-type': 'application/x-www-form-urlencoded' } });

  const invalid = await form('email=not-an-email');
  assert.equal(invalid.statusCode, 400);
  assert.ok(invalid.body.includes('بريدًا إلكترونيًا صحيحًا'));

  // Honeypot filled: fake success, no counter movement.
  const bot = await form('email=bot%40example.com&website=spam');
  assert.equal(bot.statusCode, 200);

  for (let i = 0; i < 5; i += 1) {
    const ok = await form(`email=member${i}%40example.com&name=%D8%B9%D8%B6%D9%88&note=please`);
    assert.equal(ok.statusCode, 200);
    assert.ok(ok.body.includes('استلمنا طلبك'));
  }
  const limited = await form('email=member9%40example.com');
  assert.equal(limited.statusCode, 429);
});

test('M239: an explicit language renders one language only, the bare URL stays combined', async () => {
  const combined = await app.inject({ method: 'GET', url: '/legal/terms' });
  assert.ok(combined.body.includes('dir="rtl"') && combined.body.includes('Terms of Use'));
  const en = await app.inject({ method: 'GET', url: '/legal/terms?lang=en' });
  assert.ok(en.body.includes('<html lang="en" dir="ltr">'));
  assert.ok(!/[؀-ۿ]/.test(en.body), 'no Arabic letters in the English page');
  const viaHeader = await app.inject({ method: 'GET', url: '/legal/privacy', headers: { 'x-app-lang': 'en' } });
  assert.ok(viaHeader.body.includes('<html lang="en" dir="ltr">') && !/[؀-ۿ]/.test(viaHeader.body));
  assert.ok(viaHeader.body.includes('/legal/account-deletion?lang=en'));
  const ar = await app.inject({ method: 'GET', url: '/legal/privacy?lang=ar' });
  assert.ok(ar.body.includes('dir="rtl"') && !ar.body.includes('Privacy Policy'));
  const del = await app.inject({ method: 'GET', url: '/legal/account-deletion?lang=en' });
  assert.ok(del.body.includes('lang="en"') && !/[؀-ۿ]/.test(del.body));
  const bad = await app.inject({
    method: 'POST',
    url: '/legal/account-deletion?lang=en',
    payload: 'email=nope',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(bad.statusCode, 400);
  assert.ok(bad.body.includes('valid e-mail') && !/[؀-ۿ]/.test(bad.body));
});
