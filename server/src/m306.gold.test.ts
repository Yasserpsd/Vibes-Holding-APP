import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { errorInEnglish } from './errorEnglish.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { DISCLAIMER, DISCLAIMER_EN } from './markets/alerts.js';
import { goldMessage, type GoldAlert, type GoldRule } from './markets/gold.js';
import type { MarketQuote } from './markets/service.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M306 «تنبيه سعر الذهب للمهتمين»: an account turns on ONE rule of its own for gold (a percentage move against the
// previous close, or a level crossed) and hears one app notification when it comes true. The price feed is a fixture
// served to the server's own fetch (the Yahoo Finance read of markets/service.ts), Expo is a stub, and time is the
// `now` handed to the tick — nothing here sleeps. Every test takes its own day, later than the test before it: the
// markets cache never reads backwards. A rule is saved through the route in the contract tests and through the
// service (with the test's own clock) where the price of that moment matters. While no rule is on the tick reads
// nothing at all, so the first reading after a test's rules are saved is a first reading: it only records.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', GOLD_ALERTS: '1', MARKET_ALERTS: '1' });

/** What the feed says right now. */
const gold = { price: 4000, prev: 4000, at: Date.now(), down: true };

type Pushed = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: Pushed[] = [];
const stub: typeof fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url === 'https://exp.host/--/api/v2/push/send') {
    const messages = JSON.parse(String(init?.body)) as Pushed[];
    pushed.push(...messages);
    return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
  }
  if (url.startsWith('https://query1.finance.yahoo.com/v7/finance/spark')) {
    if (gold.down) return new Response('down', { status: 503 });
    return json({ spark: { result: [{ symbol: 'GC=F', response: [{ meta: { regularMarketPrice: gold.price, previousClose: gold.prev, regularMarketTime: Math.floor(gold.at / 1000) } }] }] } });
  }
  if (url.startsWith('https://query1.finance.yahoo.com/')) return new Response('none', { status: 404 });
  return json({});
};

const kv = new MemoryKV();
let built: BuiltApp;
let app: BuiltApp['app'];

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
async function call(method: 'GET' | 'POST' | 'PUT', url: string, token?: string, payload?: Record<string, unknown>, lang = 'ar', remoteAddress = '127.0.0.1') {
  return app.inject({ method, url, remoteAddress, ...(payload ? { payload } : {}), headers: { ...bearer(token), 'x-app-lang': lang } });
}

type Account = { token: string; id: number; device: string };
let serial = 0;
async function signUp(name: string, lang = 'ar'): Promise<Account> {
  serial += 1;
  // Each sign-up comes from its own address: the register limit is per address, and this file opens many accounts.
  const tag = `account${serial}`;
  const registered = await call('POST', '/api/auth/register', undefined, { name, country: 'sa', phone: `05583306${String(serial).padStart(2, '0')}`, email: `m306.${tag}@gmail.com`, password: 'secret123', persona: 'investor', bio: 'حساب اختبار تنبيه سعر الذهب.' }, 'ar', `10.30.6.${serial}`);
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', undefined, { pendingToken: registered.json().pendingToken, code: MOCK_CODE }, 'ar', `10.30.6.${serial}`);
  assert.equal(verified.statusCode, 200, verified.body);
  const account = { token: verified.json().token as string, id: verified.json().me.id as number, device: `ExponentPushToken[m306-${tag}]` };
  const device = await call('POST', '/api/push/tokens', account.token, { token: account.device, platform: 'android' }, lang);
  assert.equal(device.statusCode, 200, device.body);
  return account;
}

/** A Riyadh wall-clock moment some days ahead. */
const at = (days: number, time: string) => Date.parse(`${riyadhDay(Date.now() + days * DAY_MS)}T${time}:00+03:00`);
const MIN = 60_000;

/** The feed shows `price` (traded a minute ago) and the minute tick runs at `now`. */
async function reading(now: number, price: number, prev = gold.prev) {
  Object.assign(gold, { price, prev, at: now - MIN, down: false });
  const from = pushed.length;
  const count = await built.goldAlerts.tick(now);
  return { count, sent: pushed.slice(from) };
}
/** The member saves his rule at `now`, with the feed as it stands. */
const save = (account: Account, rule: Partial<GoldRule> & { on: boolean }, now: number) => built.goldAlerts.save(account.id, rule, now);
const off = (account: Account) => call('PUT', '/api/markets/gold-alert', account.token, { on: false });
const to = (account: Account, list: Pushed[]) => list.filter((message) => message.to === account.device);

before(async () => {
  built = await buildApp({ config, kv, hub: new MockHubClient(), fetchImpl: stub });
  app = built.app;
});

after(async () => {
  await app.close();
});

test('off by default: nobody has a rule until he turns one on, and a guest has none to read', async () => {
  const member = await signUp('سالم القحطاني');
  const guest = await call('GET', '/api/markets/gold-alert');
  assert.equal(guest.statusCode, 401);
  const mine = await call('GET', '/api/markets/gold-alert', member.token);
  assert.equal(mine.statusCode, 200, mine.body);
  assert.equal(mine.headers['cache-control'], 'no-store');
  assert.deepEqual(mine.json().rule, { on: false, mode: 'percent', percent: 2, level: null, unit: 'ounce', lastSentAt: null });
  assert.equal(mine.json().silenced, false);
  assert.deepEqual(mine.json().hours, { from: 8, to: 22 });
  assert.deepEqual(await built.goldAlerts.counts(), { on: 0, percent: 0, level: 0 });
  // A level rule needs its price; the refusal has its English twin.
  const empty = await call('PUT', '/api/markets/gold-alert', member.token, { on: true, mode: 'level' });
  assert.equal(empty.statusCode, 400, empty.body);
  assert.equal(empty.json().error.message, 'اكتب السعر الذي تريد التنبيه عنده');
  assert.equal(errorInEnglish('invalid', empty.json().error.message), 'Enter the price you want to be alerted at.');
  const wild = await call('PUT', '/api/markets/gold-alert', member.token, { on: true, mode: 'percent', percent: 90 });
  assert.equal(wild.statusCode, 400, wild.body);
  assert.deepEqual(await built.goldAlerts.counts(), { on: 0, percent: 0, level: 0 });
});

test('first run sends nothing: a rule saved before any price was read only records the first reading', async () => {
  const mover = await signUp('ناصر العلي');
  const leveler = await signUp('فهد الدوسري');
  // The feed is down: the rules are saved with no price to start from.
  const first = await call('PUT', '/api/markets/gold-alert', mover.token, { on: true, mode: 'percent', percent: 2 });
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().rule.on, true);
  const second = await call('PUT', '/api/markets/gold-alert', leveler.token, { on: true, mode: 'level', level: 3900, unit: 'ounce' });
  assert.equal(second.statusCode, 200, second.body);
  assert.deepEqual(await built.goldAlerts.counts(), { on: 2, percent: 1, level: 1 });
  // The first price the server ever reads is already 5% up and far above the level: nothing is announced.
  const t = at(1, '10:00');
  assert.equal((await reading(t, 4200, 4000)).count, 0);
  assert.equal((await reading(t + 2 * MIN, 4205)).count, 0);
  assert.equal((await reading(t + 4 * MIN, 4210)).count, 0);
  assert.equal(pushed.length, 0);
  await off(mover);
  await off(leveler);
});

test('a percentage move fires once, the day holds one alert, and a new day starts fresh', async () => {
  const member = await signUp('خالد المطيري');
  const bystander = await signUp('ماجد الشهري');
  const t = at(2, '10:00');
  assert.equal((await reading(t, 4000, 4000)).count, 0);
  await save(member, { on: true, mode: 'percent', percent: 2 }, t + MIN);
  assert.equal((await reading(t + 2 * MIN, 4070)).count, 0, '1.8% is under his 2%');
  const hit = await reading(t + 5 * MIN, 4100);
  assert.equal(hit.count, 1);
  assert.equal(to(member, hit.sent).length, 1);
  assert.equal(to(bystander, hit.sent).length, 0, 'an account with no rule hears nothing');
  const message = to(member, hit.sent)[0]!;
  assert.equal(message.title, 'الذهب ارتفع 2.5% عن الإغلاق السابق');
  assert.match(message.body, /سعر الأونصة 4,100 دولار/);
  assert.match(message.body, /جرام عيار 24 بسعر 494\.32 ريال/);
  assert.match(message.body, /حسب قراءة الساعة 10:04 بتوقيت الرياض/);
  assert.ok(message.body.includes(DISCLAIMER));
  assert.equal(message.data.screen, '/markets');
  assert.equal(message.data.type, 'gold-alert');
  // Still over, a little higher: told once.
  assert.equal((await reading(t + 10 * MIN, 4120)).count, 0);
  // Back under and over again the same day: the day's one alert is used.
  assert.equal((await reading(t + 20 * MIN, 4010)).count, 0);
  assert.equal((await reading(t + 30 * MIN, 4110)).count, 0);
  const view = await call('GET', '/api/markets/gold-alert', member.token);
  assert.ok(view.json().rule.lastSentAt);
  // The next day: a new previous close, a new move (down this time), a new alert.
  const next = at(3, '10:00');
  assert.equal((await reading(next, 4110, 4110)).count, 0, 'the first reading after the night only records');
  const down = await reading(next + 5 * MIN, 4010);
  assert.equal(to(member, down.sent).length, 1);
  assert.equal(to(member, down.sent)[0]!.title, 'الذهب انخفض 2.4% عن الإغلاق السابق');
  await off(member);
});

test('a crossed level alerts once and re-arms only after the price has come back across it', async () => {
  const member = await signUp('تركي العنزي');
  const english = await signUp('Omar Haddad', 'en');
  const t = at(4, '09:00');
  assert.equal((await reading(t, 4000, 4000)).count, 0);
  await save(member, { on: true, mode: 'level', level: 4050, unit: 'ounce' }, t + MIN);
  // The 24-karat gram in riyals: 4000 dollars an ounce is 482.26 riyals a gram, so 480 is below the price.
  await save(english, { on: true, mode: 'level', level: 480, unit: 'gram' }, t + MIN);
  assert.equal((await reading(t + 3 * MIN, 4040)).count, 0);
  const up = await reading(t + 6 * MIN, 4060);
  assert.equal(up.count, 1);
  assert.equal(to(member, up.sent)[0]!.title, 'الذهب تجاوز 4,050 دولار للأونصة');
  assert.match(to(member, up.sent)[0]!.body, /سعر الأونصة 4,060 دولار بارتفاع 1\.5% عن الإغلاق السابق/);
  assert.equal((await reading(t + 9 * MIN, 4080)).count, 0, 'still above: said once');
  // The whole next day above the level: nothing, it never came back.
  const second = at(5, '09:00');
  assert.equal((await reading(second, 4080, 4080)).count, 0);
  assert.equal((await reading(second + 5 * MIN, 4090)).count, 0);
  assert.equal((await reading(second + 50 * MIN, 4075)).count, 0);
  // It comes back under the level (nothing to say), then crosses again: the second alert.
  const third = at(6, '09:00');
  assert.equal((await reading(third, 4075, 4075)).count, 0);
  assert.equal((await reading(third + 5 * MIN, 4030)).count, 0, 'coming back is not an alert');
  const again = await reading(third + 10 * MIN, 4055);
  assert.equal(to(member, again.sent).length, 1);
  // The gram rule, downward, on an English device.
  const fall = await reading(third + 20 * MIN, 3970);
  assert.equal(to(english, fall.sent).length, 1);
  assert.equal(to(english, fall.sent)[0]!.title, '24K gold gram fell below 480 SAR');
  assert.match(to(english, fall.sent)[0]!.body, /^Ounce: 3,970 USD, down 2\.6% from the previous close\. 24K gram: 478\.64 SAR\. Reading of 09:19 Riyadh time \(Yahoo Finance\)\./);
  assert.ok(to(english, fall.sent)[0]!.body.includes(DISCLAIMER_EN));
  assert.equal(to(member, fall.sent).length, 0, 'his level was crossed back: no alert for coming back');
  await off(member);
  await off(english);
});

test('the night hold: nothing between 22:00 and 08:00; at 08:00 only what still stands is told', async () => {
  const small = await signUp('سعود الحربي');
  const big = await signUp('بندر الزهراني');
  const leveler = await signUp('راشد الغامدي');
  const start = at(7, '21:40');
  assert.equal((await reading(start, 4000, 4000)).count, 0);
  await save(small, { on: true, mode: 'percent', percent: 1 }, start + MIN);
  await save(big, { on: true, mode: 'percent', percent: 3 }, start + MIN);
  await save(leveler, { on: true, mode: 'level', level: 4030, unit: 'ounce' }, start + MIN);
  // Nobody had a rule on, so nothing was being read: this is the first live reading, and it only records.
  assert.equal((await reading(start + 2 * MIN, 4000)).count, 0);
  // 22:20 → 07:40, every forty minutes: up 3.3% until 02:00, then 1.5% for the rest of the night.
  const faded = at(8, '02:00');
  const morning = at(8, '08:00');
  let steps = 0;
  for (let t = start + 40 * MIN; t < morning; t += 40 * MIN) {
    const night = await reading(t, t < faded ? 4130 : 4060);
    assert.equal(night.count, 0, `nothing at night (${new Date(t).toISOString()})`);
    steps += 1;
  }
  assert.equal(steps, 15);
  const dawn = await reading(morning + MIN, 4060);
  assert.equal(to(small, dawn.sent).length, 1, 'the 1% move still stands at 08:00');
  assert.equal(to(small, dawn.sent)[0]!.title, 'الذهب ارتفع 1.5% عن الإغلاق السابق');
  assert.equal(to(leveler, dawn.sent).length, 1, 'the level is still crossed at 08:00');
  assert.equal(to(big, dawn.sent).length, 0, 'the 3% move faded in the night: not told');
  // The last minute of the window, then its end.
  const late = await signUp('عادل السبيعي');
  await save(late, { on: true, mode: 'level', level: 4100, unit: 'ounce' }, morning + 2 * MIN);
  const evening = at(8, '21:50');
  assert.equal((await reading(evening, 4060)).count, 0, 'a reading after hours without one only records');
  assert.equal((await reading(at(8, '22:01'), 4120)).count, 0, '22:01 is night');
  for (const account of [small, big, leveler, late]) await off(account);
});

test('never a burst after an outage: the first reading back only records', async () => {
  const mover = await signUp('يوسف البلوي');
  const leveler = await signUp('حمد العتيبي');
  const t = at(9, '10:00');
  assert.equal((await reading(t, 4000, 4000)).count, 0);
  await save(mover, { on: true, mode: 'percent', percent: 2 }, t + MIN);
  await save(leveler, { on: true, mode: 'level', level: 4050, unit: 'ounce' }, t + MIN);
  assert.equal((await reading(t + 5 * MIN, 4005)).count, 0);
  // Three hours with no reading at all; gold moved 3% meanwhile.
  const back = t + 185 * MIN;
  const first = await reading(back, 4120);
  assert.equal(first.count, 0, 'the first reading back sends nothing');
  const next = await reading(back + MIN, 4121);
  assert.equal(to(mover, next.sent).length, 0, 'a move that happened in the dark is not announced as new');
  assert.equal(to(leveler, next.sent).length, 1, 'his level is still crossed: told once, on the reading after');
  assert.equal((await reading(back + 2 * MIN, 4122)).count, 0);
  // A closed market (the last trade is older than 30 minutes) moves nothing.
  Object.assign(gold, { price: 3900, at: back + 3 * MIN });
  assert.equal(await built.goldAlerts.tick(back + 40 * MIN), 0);
  await off(mover);
  await off(leveler);
});

test('one gold alert a day for a member, the club-wide alert included, and a silenced kind stays silent', async () => {
  const mover = await signUp('زياد الرشيدي');
  const leveler = await signUp('وليد الحازمي');
  const bystander = await signUp('مازن القرني');
  const quiet = await signUp('هاني الشمراني');
  const t = at(10, '10:00');
  assert.equal((await reading(t, 4000, 4000)).count, 0);
  await save(mover, { on: true, mode: 'percent', percent: 2 }, t + MIN);
  await save(leveler, { on: true, mode: 'level', level: 4130, unit: 'ounce' }, t + MIN);
  await save(quiet, { on: true, mode: 'percent', percent: 2 }, t + MIN);
  assert.equal((await reading(t + 2 * MIN, 4000)).count, 0);
  // He turned «رسائل المستشار» off: the app is told, and the alert never reaches his phone.
  const prefs = await call('PUT', '/api/push/prefs', quiet.token, { kinds: { advisor: false } });
  assert.equal(prefs.statusCode, 200, prefs.body);
  assert.equal((await call('GET', '/api/markets/gold-alert', quiet.token)).json().silenced, true);
  const own = await reading(t + 5 * MIN, 4090);
  assert.equal(to(mover, own.sent).length, 1);
  assert.equal(to(quiet, own.sent).length, 0);
  // Gold reaches the club-wide threshold (3%): everyone hears it once — except the member his own rule already told.
  Object.assign(gold, { price: 4140, at: t + 9 * MIN });
  const from = pushed.length;
  assert.equal(await built.marketAlerts.tick(t + 10 * MIN), 1);
  const club = pushed.slice(from);
  assert.equal(to(bystander, club).length, 1);
  assert.equal(to(leveler, club).length, 1);
  assert.equal(to(mover, club).length, 0, 'already told about gold today by his own rule');
  // His level (4130) is crossed too, but the club-wide alert was his gold alert of the day: it waits for tomorrow.
  assert.equal((await reading(t + 12 * MIN, 4141)).count, 0);
  const next = at(11, '08:01');
  assert.equal((await reading(next, 4141, 4140)).count, 0, 'the first reading of the morning records');
  const told = await reading(next + MIN, 4142);
  assert.equal(to(leveler, told.sent).length, 1);
  assert.equal(to(mover, told.sent).length, 0);
  // A deleted account leaves no rule.
  await built.goldAlerts.forgetContact(leveler.id);
  assert.deepEqual((await call('GET', '/api/markets/gold-alert', leveler.token)).json().rule, { on: false, mode: 'percent', percent: 2, level: null, unit: 'ounce', lastSentAt: null });
  for (const account of [mover, quiet]) await off(account);
  assert.deepEqual(await built.goldAlerts.counts(), { on: 0, percent: 0, level: 0 });
});

test('the wording states the fact only: no advice word, no forecast, and the disclaimer every time', () => {
  const quote = (changePct: number): MarketQuote => ({ key: 'gold', group: 'metals', label: 'الذهب', labelEn: 'Gold', unit: 'دولار/أونصة', unitEn: 'USD/oz', price: 4123.4, changePct, gramSar: 497.14, at: '2026-12-01T11:05:00.000Z' });
  const alerts: GoldAlert[] = [
    { mode: 'percent', quote: quote(2.1) },
    { mode: 'percent', quote: quote(-3.4) },
    { mode: 'level', quote: quote(0.8), level: 4100, unit: 'ounce', direction: 'above' },
    { mode: 'level', quote: quote(-0.8), level: 4150, unit: 'ounce', direction: 'below' },
    { mode: 'level', quote: quote(0), level: 495, unit: 'gram', direction: 'above' },
    { mode: 'level', quote: quote(-1.2), level: 500, unit: 'gram', direction: 'below' },
  ];
  const adviceAr = /اشتر|(^|\s)بِ?ع(\s|$)|بيعوا|ننصح|نوصي|توصية|ينبغي|يُفضّل|نتوقع|متوقع|يُتوقع|سيرتفع|سينخفض|سيصل|فرصة|أرباح|ربح|عائد|مضمون/;
  const adviceEn = /\b(buy|sell|should|recommend\w*|advice|advise|will|expect\w*|forecast\w*|predict\w*|target|opportunity|profit\w*|returns?|guarantee\w*)\b/i;
  for (const alert of alerts) {
    const arabic = goldMessage(alert, 'ar');
    const english = goldMessage(alert, 'en');
    assert.ok(arabic.body.endsWith(`${DISCLAIMER}.`), arabic.body);
    assert.ok(english.body.endsWith(`${DISCLAIMER_EN}.`), english.body);
    // The disclaimer itself says «ليست توصية» / "not investment advice": it is read apart from the rest.
    const restAr = `${arabic.title} ${arabic.body.replace(DISCLAIMER, '')}`;
    const restEn = `${english.title} ${english.body.replace(DISCLAIMER_EN, '')}`;
    assert.doesNotMatch(restAr, adviceAr, restAr);
    assert.doesNotMatch(restEn, adviceEn, restEn);
    // The price, the time of the reading and the source are always there.
    assert.match(arabic.body, /4,123\.4 دولار/);
    assert.match(arabic.body, /الساعة 14:05 بتوقيت الرياض/);
    assert.match(english.body, /4,123\.4 USD/);
    assert.match(english.body, /14:05 Riyadh time \(Yahoo Finance\)/);
    assert.equal(arabic.data?.screen, '/markets');
    // CLAUDE.md: never «مجاني», never a hyphen-minus between two numbers.
    assert.doesNotMatch(`${restAr} ${restEn}`, /مجان|\d-\d|\bfree\b/i);
  }
  assert.equal(goldMessage(alerts[4]!, 'ar').title, 'جرام الذهب عيار 24 تجاوز 495 ريال');
  assert.match(goldMessage(alerts[4]!, 'ar').body, /دولار بلا تغيّر عن الإغلاق السابق/);
  assert.equal(goldMessage(alerts[3]!, 'en').title, 'Gold fell below 4,150 USD per ounce');
});
