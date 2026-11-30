import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M303 «المستشار ينفّذ بضغطة»: from the chat the member books an event seat, joins the waiting line of a full event,
// cancels his own booking and reads his membership status. The model is a stub here (nothing leaves the process):
// it only names an intent and a turn-local ref it read in the prompt; the server decides what is offered, makes the
// buttons, and a tap runs once through the agenda service itself.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', OPENAI_API_KEY: 'test-key-that-never-leaves-this-process' });

const MODEL_URL = 'https://api.openai.com/v1/chat/completions';
type ModelScript = (prompt: string) => Record<string, unknown>;
let script: ModelScript = () => ({});
const prompts: { system: string; user: string; format: string }[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(input) !== MODEL_URL) return json({});
  const body = JSON.parse(String(init?.body)) as { messages: { content: string }[]; response_format: unknown };
  const user = body.messages[1]?.content ?? '';
  prompts.push({ system: body.messages[0]?.content ?? '', user, format: JSON.stringify(body.response_format) });
  const answer = { intent: 'none', screen: '', serviceKey: '', answers: [], hq: { kind: '', hours: '', date: '', time: '', purpose: '', note: '' }, event: '', attendance: '', reply: '', ...script(user) };
  return json({ choices: [{ message: { content: JSON.stringify(answer) } }] });
};

/** The ref the model reads beside a title in THIS turn's prompt — the only handle on an event it ever gets. */
const refIn = (prompt: string, title: string): string => new RegExp(`(E\\d+) = "${title}"`).exec(prompt)?.[1] ?? '';
const naming = (intent: 'event_book' | 'event_cancel', title: string, extra: Record<string, unknown> = {}): ModelScript => (prompt) => ({ intent, event: refIn(prompt, title), ...extra });

const kv = new MemoryKV();
const hub = new MockHubClient();
let built: BuiltApp;
let app: BuiltApp['app'];

const bearer = (token?: string, lang?: 'en') => ({ ...(token ? { authorization: `Bearer ${token}` } : {}), ...(lang ? { 'x-app-lang': lang } : {}) });
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
/** Every call comes from its own address: the limiters count per address, and this file opens many accounts. */
let caller = 0;
const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown> | undefined, token?: string, lang?: 'en') =>
  app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.33.${Math.floor((caller += 1) / 250)}.${(caller % 250) + 1}`, headers: bearer(token, lang) });
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

type Account = { token: string; id: number };
const NAMES = ['ناصر العلي', 'سالم القحطاني', 'فهد الدوسري', 'خالد المطيري', 'ماجد الشهري', 'تركي الحربي', 'بندر الزهراني', 'سعود الغامدي', 'نايف العتيبي'];
let serial = 0;
/** A verified account; `member` makes it an active annual member (the mock hub's «+member@» rule). */
async function account(member = false): Promise<Account> {
  serial += 1;
  const name = NAMES[(serial - 1) % NAMES.length] ?? 'ناصر العلي';
  const registered = await send('POST', '/api/auth/register', { name, country: 'sa', phone: `05573031${String(serial).padStart(2, '0')}`, email: `m303.a${serial}${member ? '+member' : ''}@gmail.com`, password: 'secret123', persona: 'investor', bio: 'حساب اختبار أزرار المستشار.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

const day = (days: number) => riyadhDay(Date.now() + days * DAY_MS);
let admin: Account;
let titles = 0;
/**
 * An open event with no fee, under a title of its own (the stub model finds its ref by that title). Each new one is
 * sooner than the ones before it, so it is always among the soonest events the model is shown.
 */
async function event(over: Record<string, unknown> = {}): Promise<{ id: string; title: string }> {
  titles += 1;
  const title = `ملتقى الأعضاء رقم ${titles}`;
  const created = await send('POST', '/api/admin/agenda', { title, date: day(40 - titles), time: '19:00', mode: 'hq', feeSar: 0, open: true, ...over }, admin.token);
  assert.equal(created.statusCode, 201, created.body);
  return { id: created.json().event.id as string, title };
}

type Seen = { full: boolean; waitlist: { place: number; state: string } | null; mine: { attendance: string; paid: boolean } | null; cancellable: boolean };
const seen = async (id: string, who?: Account): Promise<Seen> => (await get(`/api/agenda/${id}`, who?.token)).json().event as Seen;
const rowsOf = async (id: string) => (await get(`/api/admin/agenda/${id}/registrations`, admin.token)).json().registrations as { contactId: number; paid: boolean }[];
const timeline = async (who: Account) => ((await get('/api/me/requests', who.token)).json().requests as { kind: string; status: string }[]).filter((row) => row.kind === 'agenda');
const bookOnPage = (id: string, who: Account, attendance: 'hq' | 'online' = 'hq') => send('POST', `/api/agenda/${id}/register`, { attendance }, who.token);

type Button = { kind: string; id?: string; label: string; tone?: string; eventId?: string };
type Offered = { reply: string | null; action: { type: string; card?: { title: string; lines: string[] } | null; buttons?: Button[]; options?: string[] } | null };
type Outcome = { ok: boolean; code: string; reply: string; action: Offered['action'] };
/** Every word the chat showed in this file: the last test reads it all for a price or a way out of the app. */
const shown: string[] = [];
const keep = <T extends Offered>(answer: T): T => {
  shown.push(answer.reply ?? '', ...(answer.action?.buttons ?? []).map((button) => button.label), ...(answer.action?.options ?? []), answer.action?.card?.title ?? '', ...(answer.action?.card?.lines ?? []));
  return answer;
};
/** One chat line as this app build sends it (`acts`), with the model answering what the script says. */
async function ask(who: Account, text: string, model: ModelScript, lang?: 'en'): Promise<Offered> {
  script = model;
  const answer = await send('POST', '/api/advisor/intent', { text, acts: true }, who.token, lang);
  assert.equal(answer.statusCode, 200, answer.body);
  return keep(answer.json() as Offered);
}
async function tap(who: Account, id: string, lang?: 'en'): Promise<Outcome> {
  const answer = await send('POST', '/api/advisor/act', { id }, who.token, lang);
  assert.equal(answer.statusCode, 200, answer.body);
  return keep(answer.json() as Outcome);
}
const runs = (answer: Offered): Button[] => (answer.action?.buttons ?? []).filter((button) => button.kind === 'run');
const kinds = (answer: Offered): string[] => (answer.action?.buttons ?? []).map((button) => button.kind);
const idOf = (button: Button | undefined): string => {
  assert.ok(button?.id, 'a button that runs carries its id');
  return button.id;
};

before(async () => {
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub });
  app = built.app;
  admin = await account();
});

after(async () => {
  await app.close();
});

test('m303: «احجز مقعدي» — the button names the event, nothing runs before the tap, the tap books through the agenda and works once', async () => {
  const meetup = await event();
  const who = await account(true);

  // The model also tries to speak a price and a link: its words never reach the member.
  const offered = await ask(who, 'احجز لي مقعدًا في ملتقى الأعضاء', naming('event_book', meetup.title, { reply: 'السعر 275 ريال، ادفع من https://pay.example.com/x' }));
  assert.equal(offered.action?.type, 'act');
  assert.deepEqual(kinds(offered), ['run', 'event']);
  const button = runs(offered)[0];
  assert.equal(button?.label, `احجز مقعدي حضوريًا في «${meetup.title}»`);
  assert.equal(offered.action?.buttons?.[1]?.eventId, meetup.id);
  assert.ok(offered.reply?.includes(meetup.title) && offered.reply.includes('اضغط الزر للتأكيد'));
  assert.ok(!offered.reply?.includes('275') && !offered.reply?.includes('http'));
  // The model saw a ref and a title, never the event's id.
  const prompt = prompts.at(-1);
  assert.ok(prompt?.user.includes(`= "${meetup.title}"`) && !prompt.user.includes(meetup.id));
  assert.ok(prompt?.format.includes('event_book'));
  // Offered is not done.
  assert.equal((await seen(meetup.id, who)).mine, null);
  assert.deepEqual(await rowsOf(meetup.id), []);

  const done = await tap(who, idOf(button));
  assert.deepEqual([done.ok, done.code], [true, 'booked']);
  assert.ok(done.reply.includes('تم تأكيد حجز مقعدك') && done.reply.includes(meetup.title));
  assert.deepEqual(kinds(done), ['event']);
  // The event page and «طلباتي» show it at once.
  assert.deepEqual((await seen(meetup.id, who)).mine, { attendance: 'hq', paid: true });
  assert.equal((await timeline(who)).length, 1);

  // The same tap again: refused, and still one booking.
  const again = await tap(who, idOf(button));
  assert.deepEqual([again.ok, again.code, again.action], [false, 'stale_action', null]);
  assert.equal((await rowsOf(meetup.id)).length, 1);

  // Asked again once booked: no button that runs, only the way to the page.
  const booked = await ask(who, 'احجز لي فيه', naming('event_book', meetup.title));
  assert.deepEqual(kinds(booked), ['event']);
  assert.ok(booked.reply?.includes('حجزك فيها مؤكد'));
});

test('m303: in person or online as he says; a new chat line ends the buttons of the line before it; English reads English', async () => {
  const workshop = await event({ mode: 'both' });
  const who = await account(true);

  const both = await ask(who, 'احجز لي في الورشة', naming('event_book', workshop.title));
  assert.deepEqual(runs(both).map((button) => button.label), [`احجز مقعدي حضوريًا في «${workshop.title}»`, `احجز حضوري أونلاين في «${workshop.title}»`]);

  const online = await ask(who, 'Book me online', naming('event_book', workshop.title, { attendance: 'online' }), 'en');
  assert.equal(runs(online).length, 1);
  assert.ok(runs(online)[0]?.label.startsWith('Book my online attendance'));
  assert.ok(online.reply && !/[؀-ۿ]/.test(online.reply.replace(workshop.title, '')));

  // The first line's buttons ended when the second line was sent.
  const stale = await tap(who, idOf(runs(both)[0]));
  assert.deepEqual([stale.ok, stale.code], [false, 'stale_action']);
  assert.equal((await seen(workshop.id, who)).mine, null);

  const done = await tap(who, idOf(runs(online)[0]), 'en');
  assert.deepEqual([done.ok, done.code], [true, 'booked']);
  assert.ok(done.reply.startsWith('Your online attendance'));
  assert.deepEqual((await seen(workshop.id, who)).mine, { attendance: 'online', paid: true });

  // An in-person-only event asked for online: the button says what will really happen.
  const hall = await event();
  const other = await account(true);
  const hq = await ask(other, 'احجز لي أونلاين', naming('event_book', hall.title, { attendance: 'online' }));
  assert.deepEqual(runs(hq).map((button) => button.label), [`احجز مقعدي حضوريًا في «${hall.title}»`]);
  assert.ok(hq.reply?.includes('هذه الفعالية حضورية فقط'));
});

test('m303: «ألغِ حجزي» — his own unpaid booking is cancelled by the tap; a paid one goes to the team with «راسل الإدارة»', async () => {
  const meetup = await event();
  const who = await account(true);
  assert.equal((await bookOnPage(meetup.id, who)).statusCode, 201);

  const offered = await ask(who, 'ألغِ حجزي في الملتقى', naming('event_cancel', meetup.title));
  assert.deepEqual(kinds(offered), ['run', 'event']);
  assert.deepEqual([runs(offered)[0]?.label, runs(offered)[0]?.tone], [`ألغِ حجزي في «${meetup.title}»`, 'stop']);
  assert.ok(prompts.at(-1)?.user.includes('booked by the member'));
  assert.equal((await seen(meetup.id, who)).mine?.paid, true);

  const done = await tap(who, idOf(runs(offered)[0]));
  assert.deepEqual([done.ok, done.code], [true, 'cancelled']);
  assert.deepEqual(kinds(done), ['requests']);
  assert.equal((await seen(meetup.id, who)).mine, null);
  assert.deepEqual((await timeline(who)).map((row) => row.status), ['cancelled']);
  const again = await tap(who, idOf(runs(offered)[0]));
  assert.deepEqual([again.ok, again.code], [false, 'stale_action']);

  // Nothing left to cancel.
  const none = await ask(who, 'ألغِ حجزي', () => ({ intent: 'event_cancel' }));
  assert.deepEqual(kinds(none), ['requests']);
  assert.ok(none.reply?.includes('لا يوجد لك حجز مؤكد'));

  // A seat that was paid for: the chat offers no cancel, only the way to the management.
  const paidEvent = await event({ feeSar: 275 });
  const payer = await account();
  const started = await bookOnPage(paidEvent.id, payer);
  assert.equal(started.statusCode, 201, started.body);
  assert.equal((await send('POST', `/pay/mock/${(started.json().payment as { id: string }).id}/complete`, { result: 'success' })).statusCode, 303);
  await built.payments.status();
  for (let i = 0; i < 40 && !(await seen(paidEvent.id, payer)).mine?.paid; i += 1) await settle(25);
  const refused = await ask(payer, 'ألغِ حجزي', naming('event_cancel', paidEvent.title));
  assert.deepEqual(kinds(refused), ['contact']);
  assert.ok(refused.reply?.includes('هذا الحجز مدفوع، ويُلغى عن طريق إدارة النادي'));
  assert.equal((await seen(paidEvent.id, payer)).mine?.paid, true);
  const english = await ask(payer, 'Cancel my booking', naming('event_cancel', paidEvent.title), 'en');
  assert.ok(english.reply?.includes('cancelled through the club management'));
  assert.equal(english.action?.buttons?.[0]?.label, 'Message the management');
});

test('m303: an account reaches only its own bookings, and someone else’s button does nothing in its hands', async () => {
  const meetup = await event();
  const [owner, other] = [await account(true), await account(true)];
  assert.equal((await bookOnPage(meetup.id, owner)).statusCode, 201);

  // The model names the owner's event for the other member: there is nothing of his to cancel there.
  const wrong = await ask(other, 'ألغِ حجز زميلي', naming('event_cancel', meetup.title));
  assert.deepEqual(runs(wrong), []);
  assert.ok(wrong.reply?.includes('لا يوجد لك حجز مؤكد'));
  assert.ok(!prompts.at(-1)?.user.includes('booked by the member'));

  // The owner's own button, tapped from the other account: refused, nothing cancelled, and the button is not burned.
  const mine = await ask(owner, 'ألغِ حجزي', naming('event_cancel', meetup.title));
  const stolen = await tap(other, idOf(runs(mine)[0]));
  assert.deepEqual([stolen.ok, stolen.code], [false, 'stale_action']);
  assert.equal((await seen(meetup.id, owner)).mine?.paid, true);
  const done = await tap(owner, idOf(runs(mine)[0]));
  assert.deepEqual([done.ok, done.code], [true, 'cancelled']);
});

test('m303: only what the server offered in this turn runs — a made-up ref, a real event id, a closed event and a made-up button id', async () => {
  const [first, second] = [await event(), await event()];
  const closed = await event({ open: false });
  const who = await account(true);

  // A ref that is not in the list: with several open events the member is asked which, and nothing can run.
  const unknown = await ask(who, 'احجز لي', () => ({ intent: 'event_book', event: 'E99' }));
  assert.equal(unknown.action?.type, 'quick_replies');
  assert.ok(unknown.action?.options?.length && unknown.action.options.every((option) => option.startsWith('احجز مقعدي في «')));
  assert.ok(unknown.action.options.includes(`احجز مقعدي في «${second.title}»`));
  // The event's real id in the model's mouth is not a ref either.
  const byId = await ask(who, 'احجز لي', () => ({ intent: 'event_book', event: second.id }));
  assert.equal(byId.action?.type, 'quick_replies');
  // A closed event is never listed for the model, so it can never be named.
  assert.ok(!prompts.at(-1)?.user.includes(closed.title));
  const shut = await ask(who, 'احجز لي في المغلقة', naming('event_book', closed.title));
  assert.equal(shut.action?.type, 'quick_replies');
  assert.ok(!shut.action?.options?.some((option) => option.includes(closed.title)));
  assert.deepEqual([await rowsOf(first.id), await rowsOf(second.id), await rowsOf(closed.id)], [[], [], []]);

  // A button id nobody was given.
  const made = await tap(who, randomUUID());
  assert.deepEqual([made.ok, made.code, made.action], [false, 'stale_action', null]);
  assert.equal((await send('POST', '/api/advisor/act', { id: `agenda:${first.id}` }, who.token)).statusCode, 400);
  assert.equal((await send('POST', '/api/advisor/act', { id: randomUUID(), kind: 'event_book', eventId: first.id }, who.token)).json().ok, false);

  // An app build that does not draw the buttons never hears the three intents, even when the model answers one.
  script = () => ({ intent: 'event_book', event: 'E1' });
  const older = await send('POST', '/api/advisor/intent', { text: 'احجز لي في الملتقى' }, who.token);
  assert.deepEqual(older.json(), { action: null, reply: null });
  assert.ok(!prompts.at(-1)?.user.includes('Club events') && !prompts.at(-1)?.format.includes('event_book'));
});

test('m303: an event with a fee for this viewer is never booked from the chat — at the offer, and again at the tap', async () => {
  const paidEvent = await event({ feeSar: 275, memberFeeSar: 0 });
  const [guestOfClub, member] = [await account(), await account(true)];

  // No membership: the fee is his, so the button only opens the event page.
  const offered = await ask(guestOfClub, 'احجز لي مقعدًا', naming('event_book', paidEvent.title));
  assert.deepEqual(kinds(offered), ['event']);
  assert.ok(offered.reply?.includes('يُستكمل حجزها من صفحتها'));
  assert.deepEqual(await rowsOf(paidEvent.id), []);
  // The model was never told a fee.
  assert.ok(!prompts.at(-1)?.user.includes('275') && !prompts.at(-1)?.system.includes('275'));

  // Inside the membership it costs him nothing: he gets the button. Then the team puts a member fee on it before he taps.
  const inside = await ask(member, 'احجز لي مقعدًا', naming('event_book', paidEvent.title));
  assert.equal(runs(inside).length, 1);
  assert.equal((await send('PUT', `/api/admin/agenda/${paidEvent.id}`, { memberFeeSar: 120 }, admin.token)).statusCode, 200);
  const refused = await tap(member, idOf(runs(inside)[0]));
  assert.deepEqual([refused.ok, refused.code], [false, 'paid_event']);
  assert.deepEqual(kinds(refused), ['event']);
  // No booking and no checkout were started.
  assert.deepEqual(await rowsOf(paidEvent.id), []);
  assert.equal((await seen(paidEvent.id, member)).mine, null);
});

test('m303: a guest is sent to sign in — no intent, no tap, and a member’s button stays his', async () => {
  const meetup = await event();
  const who = await account(true);
  script = naming('event_book', meetup.title);
  assert.equal((await send('POST', '/api/advisor/intent', { text: 'احجز لي', acts: true }, undefined)).statusCode, 401);
  assert.equal((await send('POST', '/api/advisor/act', { id: randomUUID() }, undefined)).statusCode, 401);

  const offered = await ask(who, 'احجز لي', naming('event_book', meetup.title));
  assert.equal((await send('POST', '/api/advisor/act', { id: idOf(runs(offered)[0]) }, undefined)).statusCode, 401);
  assert.deepEqual(await rowsOf(meetup.id), []);
  assert.equal((await tap(who, idOf(runs(offered)[0]))).ok, true);
});

test('m303: a full event offers the waiting list, and a seat lost between the offer and the tap turns into that offer', async () => {
  const full = await event({ seats: 1 });
  const [holder, waiter] = [await account(true), await account(true)];
  assert.equal((await bookOnPage(full.id, holder)).statusCode, 201);

  const offered = await ask(waiter, 'احجز لي مقعدًا', naming('event_book', full.title));
  assert.deepEqual(runs(offered).map((button) => button.label), [`انضم إلى قائمة الانتظار في «${full.title}»`]);
  assert.ok(offered.reply?.includes('اكتملت المقاعد الحضورية'));
  assert.equal((await seen(full.id, waiter)).waitlist, null);
  const joined = await tap(waiter, idOf(runs(offered)[0]));
  assert.deepEqual([joined.ok, joined.code], [true, 'waiting']);
  assert.ok(joined.reply.includes('ترتيبك 1'));
  assert.equal((await seen(full.id, waiter)).waitlist?.place, 1);
  assert.deepEqual((await timeline(waiter)).map((row) => row.status), ['pending']);
  // Asked again while waiting: his place, and no second join.
  const waiting = await ask(waiter, 'احجز لي مقعدًا', naming('event_book', full.title));
  assert.deepEqual(runs(waiting), []);
  assert.ok(waiting.reply?.includes('ترتيبك 1'));

  // The last seat is free at the offer and gone at the tap: the agenda refuses, and the chat offers the line instead.
  const racing = await event({ seats: 1 });
  const [late, quick] = [await account(true), await account(true)];
  const free = await ask(late, 'احجز لي مقعدًا', naming('event_book', racing.title));
  assert.equal(runs(free)[0]?.label, `احجز مقعدي حضوريًا في «${racing.title}»`);
  assert.equal((await bookOnPage(racing.id, quick)).statusCode, 201);
  const lost = await tap(late, idOf(runs(free)[0]));
  assert.deepEqual([lost.ok, lost.code], [false, 'full']);
  assert.equal((await seen(racing.id, late)).mine, null);
  assert.deepEqual(runs(lost).map((button) => button.label), [`انضم إلى قائمة الانتظار في «${racing.title}»`]);
  assert.equal((await tap(late, idOf(runs(lost)[0]))).code, 'waiting');
  assert.equal((await seen(racing.id, late)).waitlist?.place, 1);
});

test('m303: «حالة عضويتي» — a small card with his own state and the way to the membership screen, nothing to pay', async () => {
  const [member, plain] = [await account(true), await account()];
  const active = await ask(member, 'ما حالة عضويتي؟', () => ({ intent: 'membership_status', reply: 'جدّد الآن بـ 3500 ريال' }));
  assert.equal(active.action?.type, 'act');
  assert.deepEqual(kinds(active), ['membership']);
  assert.equal(active.action?.card?.title, 'حالة عضويتي');
  assert.equal(active.action?.card?.lines[0], 'الحالة: فعّالة');
  assert.ok(active.action?.card?.lines.some((line) => line.startsWith('تنتهي في ') || line.startsWith('الأيام المتبقية: ')));
  assert.ok(!active.reply?.includes('3500'));

  const none = await ask(plain, 'هل عضويتي فعّالة؟', () => ({ intent: 'membership_status' }));
  assert.deepEqual(none.action?.card?.lines, ['الحالة: غير مفعّلة']);
  assert.deepEqual(kinds(none), ['membership']);

  const english = await ask(member, 'Is my membership active?', () => ({ intent: 'membership_status' }), 'en');
  assert.equal(english.action?.card?.lines[0], 'Status: Active');
  assert.equal(english.action?.buttons?.[0]?.label, 'Membership page');
});

test('m303: nothing the chat showed in this file carries a price or a way out of the app', () => {
  assert.ok(shown.length > 60);
  for (const text of shown) {
    assert.ok(!/https?:|www\.|\.com\b|ريال|ر\.س|SAR|﷼|\$|€|275|120|3500|ادفع|pay now/i.test(text), text);
  }
  // And the model was never handed a fee or an event id to repeat.
  for (const prompt of prompts) assert.ok(!/feeSar|275|[0-9a-f]{8}-[0-9a-f]{4}-/.test(prompt.user), prompt.user);
});
