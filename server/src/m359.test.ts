import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { tipFor } from './companion/tips.js';
import { loadConfig } from './config.js';
import { SERVICES_CONTENT_KEY, SERVICES_SEED, ensureServicesSeed, type ServicesContent } from './content/services.js';
import { adminValues } from './content/values.js';
import { DiscountsService, MEMBERS_NO_CODES_TEXT, monthlyCode } from './discounts/service.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { LogMailer } from './mail/mailer.js';
import { MemoryKV } from './store.js';

// M359 (owner, 2026-12-12): every discount code is for non-members only — the month's 10%, a hand-made code and a
// 100% one alike; an annual member pays his 50% member price and nothing stacks on it. And Pitch Deck has two priced
// choices (one language / Arabic + English).
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PUBLIC_URL: 'http://localhost:3000', NOTIFY_EMAIL: 'admin@vcmem.com' });
const kv = new MemoryKV();
const mailer = new LogMailer();
let built: BuiltApp;
let app: BuiltApp['app'];
let memberToken = '';
let visitorToken = '';

const DEAL = monthlyCode('DEAL').code;
const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers: { ...bearer(token), ...headers } });
const send = (method: 'POST' | 'PATCH', url: string, payload: Record<string, unknown>, token?: string) => app.inject({ method, url, payload, headers: bearer(token) });

async function signUp(email: string, phone: string): Promise<string> {
  const registered = await send('POST', '/api/auth/register', { name: 'حسام العنزي', country: 'sa', phone, email, password: 'secret123', persona: 'investor', bio: 'حسام العنزي يختبر الخصومات وخيارات العرض.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const token = verified.json().token as string;
  const completed = await send('PATCH', '/api/me', { jobTitle: 'مدير', company: 'شركة الاختبار', city: 'الرياض', website: 'https://example.test', social: 'https://x.com/test' }, token);
  assert.equal(completed.statusCode, 200, completed.body);
  return token;
}

const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
const answers = { project: 'مشروع الاختبار', stage: 'فكرة' };
type Paid = { amount: number; memberPrice: boolean; discountCode: string | null; discountPercent: number | null; optionKey: string | null; answers: { key: string; label: string; value: string }[] };
const pay = async (token: string, body: Record<string, unknown>): Promise<Paid> => {
  const started = await send('POST', '/api/payments', { serviceKey: 'pitch-deck', answers, ...body }, token);
  assert.equal(started.statusCode, 200, started.body);
  return started.json().payment as Paid;
};

before(async () => {
  built = await buildApp({ config, kv, hub: new MockHubClient(), mailer });
  app = built.app;
  memberToken = await signUp('m359+member@gmail.com', '0558359001');
  visitorToken = await signUp('m359.visitor@gmail.com', '0558359002');
});

after(async () => {
  await app.close();
});

test('M359: the month\'s code is a non-member\'s only — the service answers a member «no deal» and refuses it on his price', async () => {
  const discounts = new DiscountsService({ kv: new MemoryKV() });
  const now = Date.parse('2026-12-12T09:00:00Z');
  assert.deepEqual(await discounts.activeMonthlyFor(false, now), { code: 'DECDEAL', endsAt: '2026-12-31', percent: 10 });
  assert.equal(await discounts.activeMonthlyFor(true, now), null);
  // A payment of a non-member keeps the code; a member's leaves it out without an error (older bundles still send it).
  assert.equal(await discounts.codeFor('decdeal', false, now), 'decdeal');
  assert.equal(await discounts.codeFor('decdeal', true, now), undefined);
  assert.equal(await discounts.codeFor(undefined, false, now), undefined);
  assert.equal((await discounts.apply('DECDEAL', 5000, now)).amountAfter, 4500);
  await assert.rejects(discounts.apply('DECDEAL', 2500, now, true), (error: { code?: string }) => error.code === 'members_excluded');
  // Owner («امنعها عن الأعضاء»): a code made by hand is refused for a member too, a 100% one included; a non-member uses both.
  await discounts.create({ code: 'HALF50', percent: 50, maxUses: 5, startsAt: '', endsAt: '', enabled: true, note: '' }, now);
  await discounts.create({ code: 'GIFT100', percent: 100, maxUses: 5, startsAt: '', endsAt: '', enabled: true, note: '' }, now);
  const excluded = (error: { code?: string; message?: string }) => error.code === 'members_excluded' && error.message === MEMBERS_NO_CODES_TEXT;
  // A typed code is never dropped in silence: it stays in hand and the member is told why it is refused.
  assert.equal(await discounts.codeFor('GIFT100', true, now), 'GIFT100');
  await assert.rejects(discounts.apply('HALF50', 2500, now, true), excluded);
  await assert.rejects(discounts.apply('GIFT100', 2500, now, true), excluded);
  await assert.rejects(discounts.check('NOSUCHCODE', now, true), excluded, 'a member learns nothing about which codes exist');
  assert.equal((await discounts.apply('HALF50', 5000, now)).amountAfter, 2500);
  assert.equal((await discounts.apply('GIFT100', 5000, now)).amountAfter, 0);

  // The daily tip never tells a member the month's code is on for him; a non-member still hears it.
  const context = { project: null, sector: null, deal: 'DECDEAL', percent: '10' };
  const keys = (member: boolean) => new Set(Array.from({ length: 60 }, (_, day) => tipFor({ persona: 'entrepreneur', member, name: 'سارة', lang: 'ar', seed: 3 }, day, context)?.key));
  assert.ok(!keys(true).has('deal'));
  assert.ok(keys(false).has('deal'));
});

test('M359: priced screens and the charge — a member pays the member price with no 10%, a non-member still gets it', async () => {
  // What every priced screen asks: the badge is there for a guest and a non-member, gone for a member.
  assert.equal((await get('/api/discounts/active')).json().monthly.code, DEAL);
  const visitorDeal = await get('/api/discounts/active', visitorToken);
  assert.deepEqual([visitorDeal.json().monthly.code, visitorDeal.json().monthly.percent], [DEAL, 10]);
  assert.equal(visitorDeal.headers['cache-control'], 'no-store');
  assert.equal((await get('/api/discounts/active', memberToken)).json().monthly, null);

  // The preview of the code: 10% for the non-member, a clear refusal for the member.
  assert.equal((await send('POST', '/api/discounts/check', { code: DEAL, amount: 5000 }, visitorToken)).json().amountAfter, 4500);
  const refused = await send('POST', '/api/discounts/check', { code: DEAL, amount: 2500 }, memberToken);
  assert.equal(refused.statusCode, 409, refused.body);
  assert.equal(refused.json().error.code, 'members_excluded');

  // The charge itself (the app of today sends the month's code with every payment).
  const visitor = await pay(visitorToken, { discountCode: DEAL });
  assert.deepEqual([visitor.amount, visitor.memberPrice, visitor.discountCode, visitor.discountPercent], [4500, false, DEAL, 10]);
  const member = await pay(memberToken, { discountCode: DEAL });
  assert.deepEqual([member.amount, member.memberPrice, member.discountCode, member.discountPercent], [2500, true, null, null]);
  assert.ok(!member.answers.some((answer) => answer.key === 'discount'));

  // The agenda: an event priced 300 / 150 — the member books at 150, the non-member at 300 less 10%.
  const event = await send('POST', '/api/admin/agenda', { title: 'ورشة التقييم', date: soon, mode: 'both', feeSar: 300, memberFeeSar: 150, interests: ['invest'], open: true }, memberToken);
  assert.equal(event.statusCode, 201, event.body);
  const eventId = event.json().event.id as string;
  const memberPreview = await send('POST', `/api/agenda/${eventId}/discount`, { code: DEAL }, memberToken);
  assert.equal(memberPreview.json().error?.code, 'members_excluded', memberPreview.body);
  assert.equal((await send('POST', `/api/agenda/${eventId}/discount`, { code: DEAL }, visitorToken)).json().amountAfter, 270);
  const memberSeat = await send('POST', `/api/agenda/${eventId}/register`, { attendance: 'online', discountCode: DEAL }, memberToken);
  assert.equal(memberSeat.statusCode, 201, memberSeat.body);
  assert.deepEqual([memberSeat.json().payment.amount, memberSeat.json().payment.discountCode], [150, null]);
  const visitorSeat = await send('POST', `/api/agenda/${eventId}/register`, { attendance: 'online', discountCode: DEAL }, visitorToken);
  assert.equal(visitorSeat.statusCode, 201, visitorSeat.body);
  assert.deepEqual([visitorSeat.json().payment.amount, visitorSeat.json().payment.discountCode], [270, DEAL]);
});

test('M359: a hand-made code and a 100% code are refused for an annual member where the amount is charged; a non-member still uses them', async () => {
  for (const [code, percent] of [['M359HALF', 50], ['M359FREE', 100]] as const) {
    const made = await send('POST', '/api/admin/discounts', { code, percent, maxUses: 20, startsAt: '', endsAt: '', enabled: true, note: '' }, memberToken);
    assert.equal(made.statusCode, 201, made.body);
  }
  const refusedWith = (response: { statusCode: number; body: string; json: () => { error?: { code?: string; message?: string } } }) => {
    assert.equal(response.statusCode, 409, response.body);
    assert.deepEqual([response.json().error?.code, response.json().error?.message], ['members_excluded', MEMBERS_NO_CODES_TEXT]);
  };

  // A service payment: the member is refused with the sentence and no payment is created.
  const before = ((await get('/api/payments', memberToken)).json().payments as unknown[]).length;
  refusedWith(await send('POST', '/api/payments', { serviceKey: 'pitch-deck', answers, discountCode: 'M359HALF' }, memberToken));
  refusedWith(await send('POST', '/api/payments', { serviceKey: 'pitch-deck', answers, option: 'two', discountCode: 'm359free' }, memberToken));
  refusedWith(await send('POST', '/api/discounts/check', { code: 'M359FREE', amount: 2500 }, memberToken));
  assert.equal(((await get('/api/payments', memberToken)).json().payments as unknown[]).length, before, 'a refused code starts no payment');
  // …and without a code he pays his member price as always.
  assert.equal((await pay(memberToken, {})).amount, 2500);

  // The non-member: half price with the 50% code, confirmed with nothing to pay by the 100% one.
  const half = await pay(visitorToken, { discountCode: 'M359HALF' });
  assert.deepEqual([half.amount, half.discountCode, half.discountPercent], [2500, 'M359HALF', 50]);
  const gift = await send('POST', '/api/payments', { serviceKey: 'pitch-deck', answers, option: 'two', discountCode: 'M359FREE' }, visitorToken);
  assert.equal(gift.statusCode, 200, gift.body);
  assert.deepEqual([gift.json().payment.amount, gift.json().payment.status, gift.json().payment.provider], [0, 'paid', 'code']);

  // An event with a member fee (400 / 200): the member is refused on the preview and on the booking, and holds no seat by it.
  const event = await send('POST', '/api/admin/agenda', { title: 'ملتقى الشراكات', date: soon, mode: 'both', feeSar: 400, memberFeeSar: 200, interests: ['invest'], open: true }, memberToken);
  assert.equal(event.statusCode, 201, event.body);
  const eventId = event.json().event.id as string;
  refusedWith(await send('POST', `/api/agenda/${eventId}/discount`, { code: 'M359FREE' }, memberToken));
  refusedWith(await send('POST', `/api/agenda/${eventId}/register`, { attendance: 'online', discountCode: 'M359FREE' }, memberToken));
  refusedWith(await send('POST', `/api/agenda/${eventId}/register`, { attendance: 'online', discountCode: 'M359HALF' }, memberToken));
  assert.equal((await get(`/api/agenda/${eventId}`, memberToken)).json().event.mine ?? null, null, 'a refused code books nothing');
  // He books at his member fee without a code; the non-member books with the code as before.
  const seat = await send('POST', `/api/agenda/${eventId}/register`, { attendance: 'online' }, memberToken);
  assert.equal(seat.statusCode, 201, seat.body);
  assert.equal(seat.json().payment.amount, 200);
  const visitorSeat = await send('POST', `/api/agenda/${eventId}/register`, { attendance: 'online', discountCode: 'M359HALF' }, visitorToken);
  assert.equal(visitorSeat.statusCode, 201, visitorSeat.body);
  assert.deepEqual([visitorSeat.json().payment.amount, visitorSeat.json().payment.discountCode], [200, 'M359HALF']);
});

type ShownOption = { key: string; label: string; note: string; amount: number; memberAmount: number | null; price: { amount: number; memberPrice: boolean }; savingsSar: number | null };
const optionsOf = async (token?: string, lang?: 'en') => {
  const page = await get('/api/services/pitch-deck', token, lang ? { 'x-app-lang': lang } : {});
  assert.equal(page.statusCode, 200, page.body);
  const service = page.json().service as { price: { amount: number }; action: { optionsTitle: string; options: ShownOption[] } };
  return { service, title: service.action.optionsTitle, one: service.action.options[0] as ShownOption, two: service.action.options[1] as ShownOption };
};

test('M359: Pitch Deck shows two choices with list and member prices, in Arabic and in English', async () => {
  const guest = await optionsOf();
  assert.equal(guest.title, 'لغة العرض');
  assert.deepEqual([guest.one.key, guest.one.label, guest.one.amount, guest.one.memberAmount, guest.one.price.amount, guest.one.savingsSar], ['one', 'لغة واحدة', 5000, 2500, 5000, 2500]);
  assert.deepEqual([guest.two.key, guest.two.label, guest.two.amount, guest.two.memberAmount, guest.two.price.amount, guest.two.savingsSar], ['two', 'لغتان: العربية والإنجليزية', 12000, 6000, 12000, 6000]);
  assert.ok(guest.two.note.includes('يشمل السعر تدقيقًا لغويًّا احترافيًّا'), guest.two.note);
  // The page's own price stays the first choice: what an app build older than the choices shows and pays.
  assert.equal(guest.service.price.amount, 5000);

  const member = await optionsOf(memberToken);
  assert.deepEqual([member.one.price.amount, member.one.price.memberPrice, member.two.price.amount, member.two.price.memberPrice], [2500, true, 6000, true]);
  assert.equal(member.service.price.amount, 2500);

  const english = await optionsOf(memberToken, 'en');
  assert.equal(english.title, 'Deck language');
  assert.deepEqual([english.one.label, english.two.label], ['One language', 'Two languages: Arabic and English']);
  assert.ok(english.two.note.includes('professional proofreading'), english.two.note);
  assert.deepEqual([english.one.amount, english.one.price.amount, english.two.amount, english.two.price.amount], [5000, 2500, 12000, 6000]);
  assert.ok(!/[؀-ۿ]/u.test(JSON.stringify(english.service.action.options)), 'no Arabic left in the English choices');
});

test('M359: the payment is the chosen choice\'s price, and the request names the choice', async () => {
  // Non-member: one language 5,000, two languages 12,000 (no code sent: the list price as it is).
  assert.deepEqual([(await pay(visitorToken, { option: 'one' })).amount, (await pay(visitorToken, { option: 'two' })).amount], [5000, 12000]);
  // …and with the month's code a non-member's two-language deck is 12,000 less 10%.
  assert.equal((await pay(visitorToken, { option: 'two', discountCode: DEAL })).amount, 10800);

  // Annual member: 2,500 and 6,000, whatever code his bundle sends.
  const single = await pay(memberToken, { option: 'one' });
  assert.deepEqual([single.amount, single.memberPrice, single.optionKey], [2500, true, 'one']);
  const both = await pay(memberToken, { option: 'two', discountCode: DEAL });
  assert.deepEqual([both.amount, both.memberPrice, both.optionKey, both.discountCode], [6000, true, 'two', null]);
  assert.deepEqual(both.answers[0], { key: 'option', label: 'لغة العرض', value: 'لغتان: العربية والإنجليزية' });

  // The management's mail names the choice; so does the dashboard's payments list.
  const mail = mailer.sent.filter((entry) => entry.to.includes('admin@vcmem.com')).at(-1);
  assert.ok(mail?.text.includes('لغة العرض: لغتان: العربية والإنجليزية'), mail?.text);
  const listed = await get('/api/admin/payments', memberToken);
  assert.equal(listed.statusCode, 200, listed.body);
  const rows = listed.json().payments as Paid[];
  assert.ok(rows.some((row) => row.amount === 6000 && row.answers.some((answer) => answer.key === 'option' && answer.value.startsWith('لغتان'))));

  // An app build older than the choices sends none: the first choice, the price its page shows.
  const older = await pay(memberToken, {});
  assert.deepEqual([older.amount, older.optionKey, older.answers[0]?.value], [2500, 'one', 'لغة واحدة']);
  // A choice the service does not have is refused; nothing is charged.
  const unknown = await send('POST', '/api/payments', { serviceKey: 'pitch-deck', answers, option: 'three' }, memberToken);
  assert.equal(unknown.statusCode, 400, unknown.body);
  // A service without choices takes no choice and names none.
  const meetup = await send('POST', '/api/payments', { serviceKey: 'meetup', answers: { topic: 'الشراكات', date: 'أكتوبر' } }, memberToken);
  assert.equal(meetup.statusCode, 200, meetup.body);
  assert.deepEqual([meetup.json().payment.amount, meetup.json().payment.optionKey], [15000, null]);
  assert.equal((await send('POST', '/api/payments', { serviceKey: 'meetup', answers: { topic: 'الشراكات', date: 'أكتوبر' }, option: 'two' }, memberToken)).statusCode, 400);
});

test('M359: the seed patches the choices into a stored block and keeps the owner\'s own prices', async () => {
  const store = new MemoryKV();
  const stored = JSON.parse(JSON.stringify(SERVICES_SEED)) as ServicesContent;
  stored.version = 21;
  for (const service of stored.services) {
    if (service.action.type !== 'paymob') continue;
    if (service.key === 'pitch-deck') {
      // The block as production holds it today: no choices, and a price the owner changed from the dashboard.
      delete service.action.optionsTitle;
      delete service.action.options;
      service.action.amount = 5500;
    } else if (service.key === 'meetup') service.action.memberAmount = 12500;
  }
  await store.set(SERVICES_CONTENT_KEY, stored);
  assert.equal(await ensureServicesSeed(store), true);
  const after = (await store.get<ServicesContent>(SERVICES_CONTENT_KEY)) as ServicesContent;
  assert.equal(after.version, SERVICES_SEED.version);
  const pitch = after.services.find((service) => service.key === 'pitch-deck');
  const meetup = after.services.find((service) => service.key === 'meetup');
  assert.ok(pitch?.action.type === 'paymob' && meetup?.action.type === 'paymob');
  assert.equal(pitch.action.amount, 5500, 'the owner\'s price of the first choice stays');
  assert.deepEqual(pitch.action.options?.map((option) => [option.key, option.amount ?? null, option.memberAmount ?? null]), [['one', null, null], ['two', 12000, 6000]]);
  assert.equal(meetup.action.memberAmount, 12500, 'every other value of the block stays');
  // A second start changes nothing; choices the owner priced himself are never written over.
  assert.equal(await ensureServicesSeed(store), false);
  const priced = JSON.parse(JSON.stringify(after)) as ServicesContent;
  priced.version = 21;
  const own = priced.services.find((service) => service.key === 'pitch-deck');
  assert.ok(own?.action.type === 'paymob' && own.action.options?.[1]);
  own.action.options[1].amount = 14000;
  await store.set(SERVICES_CONTENT_KEY, priced);
  await ensureServicesSeed(store);
  const kept = ((await store.get<ServicesContent>(SERVICES_CONTENT_KEY)) as ServicesContent).services.find((service) => service.key === 'pitch-deck');
  assert.ok(kept?.action.type === 'paymob');
  assert.equal(kept.action.options?.[1]?.amount, 14000);

  // The dashboard's «القيم والأسعار» lists the two-language prices, so the owner edits them without a build.
  const paths = (await adminValues(store)).items.filter((item) => item.block === 'services').map((item) => item.path);
  assert.ok(paths.includes('services.pitch-deck.action.options.two.amount') && paths.includes('services.pitch-deck.action.options.two.memberAmount'), 'the option prices are editable');
});

test('M359: an English member reads the members-only code refusal in English (leak check 2026-12-14)', async () => {
  const { localizeError } = await import('./errorEnglish.js');
  const payload = { error: { code: 'members_excluded', message: MEMBERS_NO_CODES_TEXT } };
  assert.equal(localizeError(payload, 'en').error.message, 'Discount codes are for non-members. Your annual membership already gives you the member price.');
  assert.equal(localizeError(payload, 'ar').error.message, MEMBERS_NO_CODES_TEXT);
});
