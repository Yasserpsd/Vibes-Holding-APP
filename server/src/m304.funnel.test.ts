import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { analyticsDayKey, FUNNEL_SINCE_KEY, type AnalyticsDayDoc } from './analytics/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { RefusalCounter } from './auth/refusals.js';
import { loadConfig } from './config.js';
import { STUMBLE_ALERT_KEY, STUMBLE_JUMP_POINTS, STUMBLE_MIN_TRIES, type FunnelReport } from './funnel/service.js';
import { MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import type { Mail, Mailer } from './mail/mailer.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M304: the dashboard's funnel card, the morning mail when sign-in stumbles jump, and the taps per home banner.
// The sign-up steps are made through the real routes (quick entry → WhatsApp code → form); past days are written
// through the services with their own `now`, and the alert is driven through `funnel.run(now)`.
const config = loadConfig({
  LOG_LEVEL: 'silent',
  HUB_MODE: 'mock',
  NEWS_REFRESH_MINUTES: '0',
  VIDEOS_REFRESH_MINUTES: '0',
  PHONE_CODE_MODE: 'on',
  NOTIFY_EMAIL: 'team@vcmem.com',
  WHATSAPP_TOKEN: 'test-token-value-000000',
  WHATSAPP_PHONE_ID: '11111',
  WHATSAPP_WABA_ID: '22222',
});
const BUNDLE = 'name,phone,persona,jobTitle,contactEmail,phoneCode,waCodes,phoneFirst';
const HOUR = 3_600_000;

class CaptureMailer implements Mailer {
  readonly configured = true;
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<boolean> {
    this.sent.push(mail);
    return true;
  }
}

/** The mock hub makes every verified account an admin; chosen ids become plain accounts here. */
class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  readonly plain = new Set<number>();
  readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    if (contact && this.plain.has(contact.id)) return { ...response, contact: { ...contact, is_admin: 0, role: 'member' } };
    return response;
  }
}

const wa = { codes: [] as string[] };
const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
  if (String(url).includes('message_templates')) {
    return new Response(JSON.stringify({ data: [{ name: 'club_login_code', language: 'ar', status: 'APPROVED', category: 'AUTHENTICATION', components: [{ type: 'BODY', text: 'رمزك {{1}}' }] }] }), { status: 200 });
  }
  if (String(url).includes('/messages')) {
    const body = JSON.parse(String(init?.body)) as { template: { components: { type: string; parameters: { text: string }[] }[] } };
    wa.codes.push(body.template.components.find((part) => part.type.toLowerCase() === 'body')?.parameters[0]?.text ?? '');
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${wa.codes.length}` }] }), { status: 200 });
  }
  return new Response('{}', { status: 200 });
}) as typeof fetch;

const kv = new MemoryKV();
const hub = new LeveledHub();
const mailer = new CaptureMailer();
let built: BuiltApp;
let caller = 0;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>, token?: string, lang?: string) =>
  built.app.inject({
    method,
    url,
    payload,
    remoteAddress: `10.34.${Math.floor((caller += 1) / 250)}.${caller % 250}`,
    headers: { 'x-app-gate': BUNDLE, 'x-app-platform': 'ios', ...(lang ? { 'x-app-lang': lang } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

let seq = 0;
const nextPhone = () => `05534${String(10000 + (seq += 1))}`;
const lastCode = () => wa.codes[wa.codes.length - 1] ?? '';

const start = async (phone: string) => {
  const started = await call('POST', '/api/auth/quick/start', { phone, country: 'sa' });
  assert.equal(started.statusCode, 200, started.body);
  return started.json() as { kind: string; stepToken: string };
};
const prove = async (stepToken: string) => {
  const proven = await call('POST', '/api/auth/phone-proof/confirm', { stepToken, code: lastCode() });
  assert.equal(proven.statusCode, 200, proven.body);
  return proven.json().proof as string;
};
/** The whole quick sign-up of a new number: gate → WhatsApp code → short form. */
async function signUp(name: string): Promise<{ token: string; id: number; phone: string }> {
  const phone = nextPhone();
  const step = await start(phone);
  assert.equal(step.kind, 'signup');
  const proof = await prove(step.stepToken);
  const done = await call('POST', '/api/auth/register', { name, country: 'sa', phone, persona: 'neutral', personaDefaulted: true, jobTitle: 'مدير مشاريع', phoneProof: proof });
  assert.equal(done.statusCode, 200, done.body);
  return { token: done.json().token as string, id: done.json().me.id as number, phone };
}

const opens = (device: string, screens: string[], token?: string, extra: Record<string, unknown> = {}) => call('POST', '/api/analytics/screens', { device, screens, ...extra }, token);
const funnel = async (days: number, token: string): Promise<FunnelReport> => {
  const response = await call('GET', `/api/admin/funnel?days=${days}`, undefined, token);
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as FunnelReport;
};
const counts = (report: FunnelReport) => Object.fromEntries(report.steps.map((step) => [step.key, step.count]));
const onward = (report: FunnelReport) => Object.fromEntries(report.steps.map((step) => [step.key, step.onward]));
const stumbleMails = () => mailer.sent.filter((mail) => mail.subject.includes('تعثّر الدخول'));
const settle = () => new Promise((resolve) => setImmediate(resolve));

let admin: { token: string; id: number; phone: string };
let plain: { token: string; id: number; phone: string };
let buyer: { token: string; id: number; phone: string };
const today = riyadhDay(Date.now());

before(async () => {
  built = await buildApp({ config, kv, hub, mailer, fetchImpl });
});

after(async () => {
  await built.app.close();
});

test('M304: before any sign-up step is counted the funnel shows nothing — opens alone are not a funnel', async () => {
  for (let index = 1; index <= 8; index += 1) assert.equal((await opens(`guest-device-${index}`, ['welcome'])).statusCode, 200);
  const report = await built.funnel.report(30);
  assert.deepEqual([report.since, report.from, report.clipped], [null, null, false]);
  assert.ok(report.steps.every((step) => step.count === 0 && step.onward === null));
});

test('M304: the funnel counts guests, new numbers, proven codes, accepted forms, the membership page and the store purchase', async () => {
  admin = await signUp('فهد العتيبي');
  plain = await signUp('ماجد الحربي');
  buyer = await signUp('سالم القحطاني');
  hub.plain.add(plain.id);
  hub.plain.add(buyer.id);
  await call('GET', '/api/me?fresh=1', undefined, plain.token);
  await call('GET', '/api/me?fresh=1', undefined, buyer.token);

  // A number that asks for its code twice is one number; one stops at the code, one proves it and leaves the form.
  const stopped = nextPhone();
  await start(stopped);
  await start(stopped);
  const left = await start(nextPhone());
  await prove(left.stepToken);
  // An account that comes back through the same field gets its sign-in code: not a sign-up step.
  assert.equal((await start(buyer.phone)).kind, 'signin');

  // The membership page: a guest, two accounts without a membership (one of them twice) — people, counted once.
  assert.equal((await opens('guest-device-1', ['membership'])).statusCode, 200);
  assert.equal((await opens('phone-of-plain-1', ['(tabs)', 'membership'], plain.token)).statusCode, 200);
  assert.equal((await opens('phone-of-buyer-1', ['membership'], buyer.token)).statusCode, 200);
  assert.equal((await opens('phone-of-buyer-1', ['(tabs)', 'membership'], buyer.token)).statusCode, 200);

  // The purchase is the store's event, never the app's word: a first purchase counts, a renewal and a test ping do not.
  const purchase = (id: string, type: string, contactId: number) =>
    built.membership.handleRevenueCat({ event: { id, type, app_user_id: `vc-${contactId}`, product_id: 'annual', store: 'APP_STORE', environment: 'PRODUCTION', purchased_at_ms: Date.now(), expiration_at_ms: Date.now() + 365 * DAY_MS } });
  assert.equal((await purchase('m304-evt-1', 'INITIAL_PURCHASE', buyer.id)).activation, 'activated');
  await purchase('m304-evt-2', 'RENEWAL', buyer.id);
  await purchase('m304-evt-3', 'TEST', buyer.id);
  // Now a member: his next visit to the membership page is not a funnel step.
  assert.equal((await call('POST', '/api/membership/sync', {}, buyer.token)).statusCode, 200);
  assert.equal((await opens('phone-of-buyer-1', ['(tabs)', 'membership'], buyer.token)).statusCode, 200);

  const report = await funnel(30, admin.token);
  assert.deepEqual(counts(report), { opened: 8, number: 5, proved: 4, form: 3, membership: 3, bought: 1 });
  assert.deepEqual(onward(report), { opened: 62.5, number: 80, proved: 75, form: 100, membership: 33.3, bought: null });
  assert.equal(report.overall, 12.5);
  assert.deepEqual(report.steps.map((step) => [step.counted, step.source]), [['people', 'app'], ['acts', 'server'], ['acts', 'server'], ['acts', 'server'], ['people', 'app'], ['acts', 'store']]);
  // Counting began today: a 30-day card covers today only and says so instead of showing 29 empty days as a drop.
  assert.deepEqual([report.since, report.from, report.to, report.clipped], [today, today, today, true]);

  // What is stored for the day: counters and opaque visitor keys — no number, no name.
  const doc = await kv.get<AnalyticsDayDoc>(analyticsDayKey(today));
  assert.deepEqual(doc?.funnel, { number: 5, proved: 4, form: 3 });
  assert.deepEqual([...(doc?.memberPage ?? [])].sort(), ['d:guest-device-1', `c:${plain.id}`, `c:${buyer.id}`].sort());
  assert.ok(!JSON.stringify(doc).includes(buyer.phone.slice(1)));
});

test('M304: the funnel follows the period, and a step larger than the one before it shows no share', async () => {
  const now = Date.now();
  // Ten days ago: two guests, one new number, and four forms accepted by other doors (more forms than numbers).
  built.analytics.screens(['welcome'], 'd:older-device-1', now - 10 * DAY_MS);
  built.analytics.screens(['welcome'], 'd:older-device-2', now - 10 * DAY_MS);
  built.analytics.screens(['(tabs)'], 'c:999001', now - 10 * DAY_MS);
  built.analytics.funnel('number', now - 10 * DAY_MS);
  for (let index = 0; index < 4; index += 1) built.analytics.funnel('form', now - 10 * DAY_MS);
  // Forty days ago: outside a 30-day card, inside a 90-day one.
  built.analytics.screens(['welcome'], 'd:oldest-device-1', now - 40 * DAY_MS);
  built.analytics.funnel('number', now - 40 * DAY_MS);

  const week = await funnel(7, admin.token);
  assert.deepEqual(counts(week), { opened: 8, number: 5, proved: 4, form: 3, membership: 3, bought: 1 });
  assert.equal(week.clipped, false);

  const month = await funnel(30, admin.token);
  assert.deepEqual(counts(month), { opened: 10, number: 6, proved: 4, form: 7, membership: 3, bought: 1 });
  // Seven forms after four proven codes: no share is drawn for that step (accounts also come through other doors).
  assert.equal(onward(month).proved, null);
  assert.deepEqual([month.clipped, month.from], [false, riyadhDay(now - 29 * DAY_MS)]);

  const quarter = await funnel(90, admin.token);
  assert.deepEqual([counts(quarter).opened, counts(quarter).number], [11, 7]);
  // The start of counting moved back to the oldest counted day, and never forward again.
  assert.equal((await kv.get<{ day: string }>(FUNNEL_SINCE_KEY))?.day, riyadhDay(now - 40 * DAY_MS));
  assert.deepEqual([quarter.since, quarter.clipped], [riyadhDay(now - 40 * DAY_MS), true]);
});

test('M304: the funnel and the banner taps are for dashboard accounts only', async () => {
  for (const url of ['/api/admin/funnel?days=30', '/api/admin/banner-taps?days=30']) {
    assert.equal((await call('GET', url)).statusCode, 401, url);
    assert.equal((await call('GET', url, undefined, plain.token)).statusCode, 403, url);
    assert.equal((await call('GET', url, undefined, admin.token)).statusCode, 200, url);
  }
  assert.equal((await call('GET', '/api/admin/funnel?days=3', undefined, admin.token)).statusCode, 400);
});

test('M304: the morning mail fires on a jump — not without a baseline, not at night, not twice, not on a quiet day', async () => {
  // Riyadh mornings of March 2027, far from the days the tests above wrote on.
  const at = (day: number, hour: number): number => Date.parse(`2027-03-${String(day).padStart(2, '0')}T00:00:00.000Z`) - 3 * HOUR + hour * HOUR;
  let clock = 0;
  const counter = new RefusalCounter(kv, () => clock);
  const write = async (day: number, passed: number, badLogin: number, badCode = 0) => {
    clock = at(day, 15);
    for (let index = 0; index < passed; index += 1) counter.passed('login', 'ios');
    for (let index = 0; index < badLogin; index += 1) counter.refused('login', 'bad_login', 'android');
    for (let index = 0; index < badCode; index += 1) counter.refused('register', 'bad_code', 'ios');
    counter.opened('register', 'ios');
    await counter.settled();
  };
  const mark = async () => (await kv.get<{ day: string }>(STUMBLE_ALERT_KEY))?.day ?? null;

  // The very first counted day is a bad one: there is nothing to compare it with, so nothing is sent.
  await write(1, 10, 30);
  const first = await built.funnel.run(at(2, 9));
  assert.deepEqual([first?.outcome, first?.day, first?.share], ['no_baseline', '2027-03-01', 75]);

  // Six ordinary days (20% refused). A morning after an ordinary day sends nothing.
  for (let day = 2; day <= 7; day += 1) await write(day, 32, 8);
  const steady = await built.funnel.run(at(8, 9));
  assert.deepEqual([steady?.outcome, steady?.share], ['steady', 20]);
  await settle();
  assert.equal(stumbleMails().length, 0);

  // March 8 jumps to 60%. Before the morning nothing is checked (and the day is not used up).
  await write(8, 20, 22, 8);
  assert.equal((await built.funnel.run(at(9, 3)))?.outcome, 'outside_morning');
  assert.equal(await mark(), '2027-03-07');
  const jumped = await built.funnel.run(at(9, 9));
  // The average of the seven days before: (30 + 6 × 8) refused of 280 tries.
  assert.deepEqual([jumped?.outcome, jumped?.day, jumped?.share, jumped?.baseline, jumped?.tries], ['mailed', '2027-03-08', 60, 27.9, 50]);
  assert.ok((jumped?.share ?? 0) - (jumped?.baseline ?? 0) >= STUMBLE_JUMP_POINTS);
  await settle();
  const [mail] = stumbleMails();
  assert.equal(stumbleMails().length, 1);
  assert.deepEqual(mail?.to, ['team@vcmem.com']);
  assert.match(mail?.subject ?? '', /ارتفاع تعثّر الدخول والتسجيل أمس: 60% \(المتوسط 27\.9%\)/);
  assert.match(mail?.text ?? '', /توقفت أمس \(2027-03-08\) 30 محاولة من 50/);
  assert.match(mail?.text ?? '', /تسجيل الدخول: توقفت 22 من 42/);
  assert.match(mail?.text ?? '', /إنشاء حساب جديد: توقفت 8 من 8/);
  // The commonest cause first, as a sentence — never a code.
  const text = mail?.text ?? '';
  assert.ok(text.indexOf('22 × البريد أو الجوال أو كلمة المرور غير صحيحة') > 0 && text.indexOf('22 ×') < text.indexOf('8 × رمز التحقق غير صحيح أو منتهٍ'));
  assert.ok(!/bad_login|bad_code/.test(text));

  // The same morning again, and later that day: one mail.
  assert.equal((await built.funnel.run(at(9, 9) + 10 * 60_000))?.outcome, 'already_checked');
  assert.equal((await built.funnel.run(at(9, 11)))?.outcome, 'already_checked');
  assert.equal((await built.funnel.run(at(9, 14)))?.outcome, 'outside_morning');

  // A quiet day: four failures of five tries is 80%, and still below the minimum number of tries.
  await write(9, 1, 4);
  const quiet = await built.funnel.run(at(10, 8));
  assert.deepEqual([quiet?.outcome, quiet?.tries], ['quiet_day', 5]);
  assert.ok(5 < STUMBLE_MIN_TRIES);
  await settle();
  assert.equal(stumbleMails().length, 1);

  // Two timers in the same instant: one check.
  await write(10, 10, 30);
  const both = await Promise.all([built.funnel.run(at(11, 9)), built.funnel.run(at(11, 9))]);
  assert.deepEqual(both.map((entry) => entry?.outcome).sort(), ['already_checked', 'mailed']);
  await settle();
  assert.equal(stumbleMails().length, 2);
});

test('M304: taps are counted per banner and per period; a replaced or removed banner keeps its count out of sight', async () => {
  const media = (name: string) => `https://cdn.example.test/media/${name}.webp`;
  const put = (payload: Record<string, unknown>) => call('PUT', '/api/admin/content/image', payload, admin.token);
  assert.equal((await put({ key: 'home.slide.membership.1', url: media('seat') })).statusCode, 200);
  assert.equal((await put({ key: 'home.slide.membership.1', url: media('seat-en'), lang: 'en' })).statusCode, 200);
  assert.equal((await put({ key: 'home.slide.meetups.1', url: media('meet') })).statusCode, 200);

  type Slide = { url: string; route: string; id: string };
  const slides = (await call('GET', '/api/images')).json().slides as Slide[];
  const english = (await call('GET', '/api/images', undefined, undefined, 'en')).json().slides as Slide[];
  const seat = slides.find((slide) => slide.route === '/membership');
  const meet = slides.find((slide) => slide.route === '/meetups');
  assert.ok(seat && meet);
  assert.match(seat.id, /^home\.slide\.membership\.1~[a-f0-9]{8}$/);
  // The English picture is the same banner in another language: one id, one count.
  assert.deepEqual(english.map((slide) => [slide.url, slide.id]), [[media('seat-en'), seat.id], [media('meet'), meet.id]]);

  // A guest and a member tap; a batch of taps alone (no screen) is taken, invented ids are dropped.
  assert.equal((await opens('tapping-guest-1', [], undefined, { banners: [seat.id, seat.id, 'home.slide.fake', 'x'.repeat(40)] })).statusCode, 200);
  assert.equal((await opens('phone-of-plain-1', ['(tabs)'], plain.token, { banners: [meet.id] })).statusCode, 200);
  built.analytics.banners([seat.id, 'home.slide.membership.1~zzzzzzzz'], Date.now() - 40 * DAY_MS);

  const taps = async (days: number) => (await call('GET', `/api/admin/banner-taps?days=${days}`, undefined, admin.token)).json() as { taps: Record<string, number>; total: number; from: string; to: string };
  const month = await taps(30);
  assert.deepEqual([month.taps, month.total], [{ 'home.slide.membership.1': 2, 'home.slide.meetups.1': 1 }, 3]);
  assert.deepEqual([month.from, month.to], [riyadhDay(Date.now() - 29 * DAY_MS), today]);
  assert.deepEqual((await taps(90)).taps, { 'home.slide.membership.1': 3, 'home.slide.meetups.1': 1 });

  // Nothing personal: the day keeps a number beside each banner id, and a taps-only batch adds no visitor.
  const doc = await kv.get<AnalyticsDayDoc>(analyticsDayKey(today));
  assert.deepEqual(doc?.banners, { [seat.id]: 2, [meet.id]: 1 });
  assert.ok(!doc?.visitors.includes('d:tapping-guest-1'));

  // A new picture in the slot is a new banner: its count starts at zero, the old one stays stored and unseen.
  assert.equal((await put({ key: 'home.slide.membership.1', url: media('seat-2') })).statusCode, 200);
  assert.equal((await put({ key: 'home.slide.meetups.1', url: null })).statusCode, 200);
  const after = await taps(90);
  assert.deepEqual([after.taps, after.total], [{ 'home.slide.membership.1': 0 }, 0]);
  assert.equal((await kv.get<AnalyticsDayDoc>(analyticsDayKey(today)))?.banners?.[seat.id], 2);
});
