import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import type { Me } from './auth/service.js';
import { loadConfig } from './config.js';
import { appImages, imageSlots, saveImage } from './content/images.js';
import { DIRECTORY_DAILY_REQUESTS, DIRECTORY_KEY, DirectoryService, fold } from './directory/service.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import type { Mail, Mailer } from './mail/mailer.js';
import { DAY_MS } from './riyadh.js';
import { MemoryKV } from './store.js';

// M295 (owner, 2026-11-29: «سرية تامة… محدش يقدر يوصل للتاني غير برغبته»): the members directory, the introduction
// request and the QR card. These tests are the proof of the rule: EVERY answer a directory route gives is kept with
// who asked for it, and `sealed()` reads them all — nobody's phone or e-mail is in an answer given to someone else,
// except what passes by an acceptance, to the one member accepted (or accepting), after it. M295b (owner, 2026-11-30:
// «الرقم يتبعت تلقائي»): at an acceptance each side receives the other's WhatsApp number with no tick; the e-mail only
// when its owner ticked it. Before an acceptance, and on a decline, no number is in any answer.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'team@example.com', PUBLIC_URL: 'https://api.example.test' });

type PushMessage = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: PushMessage[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(input) === 'https://exp.host/--/api/v2/push/send') {
    const messages = JSON.parse(String(init?.body)) as PushMessage[];
    pushed.push(...messages);
    return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
  }
  return json({});
};

class CaptureMailer implements Mailer {
  readonly configured = true;
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<boolean> {
    this.sent.push(mail);
    return true;
  }
}

const kv = new MemoryKV();
/** The mock hub makes every verified account an admin; here only the team's own account is one. */
class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  private readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    // The hub's own wipe is not what is tested here (m216 does): it answers done, and the server's part runs.
    if (op === 'admin_delete') return { ok: true, already: false, email: '', lang: 'ar' } as unknown as HubResponse;
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    // Every number here is proven on WhatsApp, except «l3»'s: his is the account whose number must not pass.
    const proven = contact?.email.startsWith('m295.l3') ? 0 : 1;
    if (contact && !contact.email.startsWith('m295.admin@')) return { ...response, contact: { ...contact, is_admin: 0, role: 'member', phone_verified: proven } };
    if (contact) return { ...response, contact: { ...contact, phone_verified: proven } };
    const account = (response as unknown as { account?: { email?: string; role?: string } }).account;
    if (op === 'admin_member' && account && !String(account.email ?? '').startsWith('m295.admin@')) return { ...response, account: { ...account, role: 'member' } } as unknown as HubResponse;
    return response;
  }
}
const hub = new LeveledHub();
const mailer = new CaptureMailer();
let built: BuiltApp;
let app: BuiltApp['app'];

type Person = { key: string; token: string; me: Me; phone: string; email: string; device: string };
const people: Person[] = [];
const who = (key: string): Person => {
  const found = people.find((person) => person.key === key);
  assert.ok(found, `account ${key}`);
  return found;
};

let caller = 0;
const raw = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>, token?: string, lang?: string) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.95.0.${(caller += 1) % 250}`, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(lang ? { 'x-app-lang': lang } : {}) } });

/** Every directory answer, with who it was given to. */
const answers: { viewer: string; url: string; body: string; cache: string }[] = [];
async function as(viewer: string | null, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>, lang?: string) {
  const response = await raw(method, url, payload, viewer ? who(viewer).token : undefined, lang);
  answers.push({ viewer: viewer ?? 'guest', url: `${method} ${url}`, body: response.body, cache: String(response.headers['cache-control'] ?? '') });
  return response;
}

type Allowed = [viewer: string, owner: string, what: 'phone' | 'email'];
/** What passed by the first acceptance («a» accepted «b»; «a» had ticked his e-mail, «b» ticked nothing). */
const FIRST: Allowed[] = [['a', 'b', 'phone'], ['b', 'a', 'phone'], ['b', 'a', 'email']];
/** …and by the second («l4» accepted «c»; neither ticked the e-mail). */
const SECOND: Allowed[] = [...FIRST, ['c', 'l4', 'phone'], ['l4', 'c', 'phone']];
/** …and by the third («l2» accepted «l3», whose own number is unproven and passes to nobody). */
const THIRD: Allowed[] = [...SECOND, ['l3', 'l2', 'phone']];
/** …and by the fourth («b» accepted «c», who had declined the request of «b» in silence and then asked himself). */
const FOURTH: Allowed[] = [...THIRD, ['b', 'c', 'phone'], ['c', 'b', 'phone']];
/** The rule itself, over every answer so far. `allowed` = the details that passed by an acceptance. */
function sealed(allowed: Allowed[] = []): void {
  for (const answer of answers) {
    assert.equal(answer.cache, 'no-store', `${answer.url}: Cache-Control`);
    assert.ok(!/wa\.me|api\.whatsapp|whatsapp:\/\/|mailto:|tel:/i.test(answer.body), `${answer.url} → ${answer.viewer}: a contact link`);
    assert.ok(!answer.body.includes('contactId'), `${answer.url} → ${answer.viewer}: a contact id field`);
    for (const person of people) {
      if (person.key === answer.viewer) continue;
      const may = (what: 'phone' | 'email') => allowed.some(([viewer, owner, kind]) => viewer === answer.viewer && owner === person.key && kind === what);
      // The number without its leading zero: found whether it is written local, with 966 or with +966.
      if (!may('phone')) assert.ok(!answer.body.includes(person.phone.slice(1)), `${answer.url} → ${answer.viewer}: the phone of ${person.key}`);
      if (!may('email')) assert.ok(!answer.body.toLowerCase().includes(person.email), `${answer.url} → ${answer.viewer}: the e-mail of ${person.key}`);
    }
  }
}

async function signUp(key: string, name: string, email: string, phone: string, jobTitle: string, persona = 'investor'): Promise<Person> {
  const registered = await raw('POST', '/api/auth/register', { name, country: 'sa', phone, email, password: 'secret123', persona, jobTitle });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await raw('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const person: Person = { key, token: verified.json().token as string, me: verified.json().me as Me, phone, email, device: `ExponentPushToken[m295-device-${key}]` };
  const device = await raw('POST', '/api/push/tokens', { token: person.device, platform: 'android' }, person.token);
  assert.equal(device.statusCode, 200, device.body);
  people.push(person);
  return person;
}

const join = (key: string, headline: string, over: Record<string, unknown> = {}) => as(key, 'PUT', '/api/directory/me', { headline, interests: [], ...over });
type Card = { id: string; name: string; persona: string; personaLabel: string; jobTitle: string; headline: string; interests: { key: string; label: string }[] };
const listFor = async (key: string | null, query = ''): Promise<Card[]> => {
  const response = await as(key, 'GET', `/api/directory${query}`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json().members as Card[];
};
const cardIdOf = async (key: string): Promise<string> => ((await as(key, 'GET', '/api/directory/me')).json().card as { id: string }).id;
const tokenOf = async (key: string): Promise<string> => ((await as(key, 'GET', '/api/directory/me')).json().card as { url: string }).url.split('/c/')[1] as string;
/** M308: a request as it is sent — it waits for the team and reaches nobody yet. */
const askOnly = async (from: string, to: string, over: Record<string, unknown> = {}) => as(from, 'POST', '/api/directory/requests', { to: await cardIdOf(to), ...over });
type AdminRequest = { id: string; fromName: string; toName: string; state: string; review: string; reviewedBy: string | null; reviewedAt: string | null; decidedAt: string | null; pledgedAt: string | null };
/** The dashboard's own list. Read with `raw`: it is the team's answer (it names accounts), not a member's. */
const adminRequests = async (): Promise<AdminRequest[]> => (await raw('GET', '/api/admin/directory', undefined, who('admin').token)).json().requests as AdminRequest[];
const review = (id: string, action: 'approve' | 'reject') => raw('POST', `/api/admin/directory/requests/${id}/${action}`, {}, who('admin').token);
/** M308: the team lets through every request that waits for it. */
const approveWaiting = async (): Promise<void> => {
  for (const row of (await adminRequests()).filter((entry) => entry.review === 'waiting')) assert.equal((await review(row.id, 'approve')).statusCode, 200, row.id);
};
/**
 * The M295 tests below are about what happens between the two members, so their requests pass the team's gate at
 * once: sent, then approved in the dashboard. The gate itself is tested at the end of the file (M308).
 */
const ask = async (from: string, to: string, over: Record<string, unknown> = {}) => {
  const sent = await askOnly(from, to, over);
  if (sent.statusCode === 201) await approveWaiting();
  return sent;
};
type Line = { id: string; state: string; member: { id: string | null; name: string }; note: string; decidedAt: string | null; contact: { whatsapp?: string; email?: string } | null; viaManagement: boolean };
const requestsFor = async (key: string): Promise<{ incoming: Line[]; outgoing: Line[] }> => (await as(key, 'GET', '/api/directory/requests')).json() as { incoming: Line[]; outgoing: Line[] };
const pushesTo = (key: string) => pushed.filter((message) => message.to === who(key).device);
const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const teamMails = () => mailer.sent.filter((mail) => mail.subject.includes('قبول طلب تواصل'));
/** M295b: the team's mail for a request that was sent — one per request. */
const requestMails = () => mailer.sent.filter((mail) => mail.subject.includes('طلب تواصل جديد'));
/** No mail to the team, of either kind, holds anybody's phone or e-mail. */
const mailsSealed = () => {
  for (const mail of [...teamMails(), ...requestMails()]) for (const person of people) assert.ok(!`${mail.subject}${mail.text}${mail.html}`.includes(person.phone.slice(1)) && !`${mail.subject}${mail.text}${mail.html}`.toLowerCase().includes(person.email), `${mail.subject}: a detail of ${person.key}`);
};

before(async () => {
  built = await buildApp({ config, kv, hub, mailer, fetchImpl: fetchStub });
  app = built.app;
  // The mock hub's first account is the admin; «+member@» makes an account an active member.
  await signUp('admin', 'ناصر العلي', 'm295.admin@gmail.com', '0558329510', 'مدير النادي');
  await signUp('a', 'سلمان الدوسري', 'm295.a+member@gmail.com', '0558329511', 'مدير استثمار');
  await signUp('b', 'خالد الشمري', 'm295.b+member@gmail.com', '0558329512', 'مؤسس شركة تقنية', 'entrepreneur');
  await signUp('c', 'فهد المطيري', 'm295.c+member@gmail.com', '0558329513', 'مستشار مالي');
  await signUp('l1', 'ماجد الحربي', 'm295.l1+member@gmail.com', '0558329514', 'مطور عقاري');
  await signUp('l2', 'تركي العنزي', 'm295.l2+member@gmail.com', '0558329515', 'مدير مصنع');
  await signUp('l3', 'بندر الزهراني', 'm295.l3+member@gmail.com', '0558329516', 'مستثمر ملائكي');
  await signUp('l4', 'ياسر الغامدي', 'm295.l4+member@gmail.com', '0558329517', 'رائد أعمال');
  await signUp('n', 'هاني السبيعي', 'm295.n@gmail.com', '0558329518', 'محاسب');
  assert.equal(who('a').me.membership.status, 'active');
  assert.equal(who('n').me.membership.status, 'unactivated');
});

after(async () => {
  await app.close();
});

test('m295: a card holds only what he published (M314: opening the directory lists him by default)', async () => {
  // No admin opened the dashboard in this app, so the hub's registry is unknown and nobody else opened it yet.
  assert.deepEqual(await listFor('b'), []);
  // M314: opening his own page gives him his card — shown, name and category, no line, a working QR.
  const mine = (await as('a', 'GET', '/api/directory/me')).json();
  assert.deepEqual([mine.eligible, mine.listed, mine.visible, mine.profile], [true, true, true, { headline: '', interests: [], share: { email: false } }]);
  assert.match(mine.card.url, /\/c\/[a-f0-9]{32}$/);
  assert.deepEqual((await listFor('b')).map((card) => [card.name, card.jobTitle, card.headline]), [['سلمان الدوسري', '', '']]);

  // He joins with one line and two interests; the e-mail tick is off unless he ticks it.
  const joined = await join('a', 'أبحث عن شركاء في مشاريع التقنية المالية', { interests: ['invest', 'tech', 'not-a-key'] });
  assert.equal(joined.statusCode, 200, joined.body);
  assert.deepEqual(joined.json().profile, { headline: 'أبحث عن شركاء في مشاريع التقنية المالية', interests: ['invest', 'tech'], share: { email: false } });

  const cards = await listFor('b');
  assert.equal(cards.length, 1);
  const card = cards[0] as Card;
  assert.deepEqual(Object.keys(card).sort(), ['country', 'flag', 'headline', 'id', 'interests', 'jobTitle', 'name', 'persona', 'personaLabel', 'photo', 'vip']);
  // M308: the card in the directory is the name and the category. His job, his line and his interests are kept for
  // the member he is introduced to, and reach nobody before that.
  assert.deepEqual([card.name, card.persona, card.personaLabel, card.jobTitle, card.headline, card.interests], ['سلمان الدوسري', 'investor', 'مستثمر', '', '', []]);
  assert.ok(!JSON.stringify(cards).includes('مدير استثمار') && !JSON.stringify(cards).includes('التقنية المالية'));
  // The card's id is random: not the hub contact id, not the membership number.
  assert.match(card.id, /^[0-9a-f-]{36}$/);
  assert.notEqual(card.id, String(who('a').me.id));
  assert.ok(!JSON.stringify(cards).includes(who('a').me.cardNumber));

  // He is not in his own list (M314: «b», who opened it first, is); the English app reads the category in English.
  assert.deepEqual((await listFor('a')).map((card) => card.name), ['خالد الشمري']);
  const english = (await as('b', 'GET', '/api/directory', undefined, 'en')).json().members[0] as Card;
  assert.deepEqual([english.name, english.personaLabel, english.interests, english.headline], ['سلمان الدوسري', 'Investor', [], '']);

  // The one card page, and what it says of the two of them: nothing yet.
  const page = await as('b', 'GET', `/api/directory/members/${card.id}`);
  assert.equal(page.statusCode, 200, page.body);
  assert.deepEqual([page.json().relation, page.json().contact, page.json().card.name], ['none', null, 'سلمان الدوسري']);
  assert.deepEqual([page.json().card.jobTitle, page.json().card.headline, page.json().card.interests], ['', '', []]);
  sealed();
});

test('m295: a guest and an account without a membership get a locked answer with no member in it', async () => {
  const id = await cardIdOf('a');
  const token = await tokenOf('a');
  for (const viewer of [null, 'n'] as const) {
    const reason = viewer ? 'membership' : 'guest';
    const list = await as(viewer, 'GET', '/api/directory?q=سلمان');
    // M329: plus the fixed library faces the locked page blurs (m329.directory-preview.test.ts reads them).
    assert.deepEqual(list.json(), { locked: true, reason, members: [], preview: list.json().preview });
    assert.ok(!list.body.includes('سلمان'));
    // A real card id, a real QR token and a wrong one all read the same: the lock, and nothing else.
    for (const url of [`/api/directory/members/${id}`, `/api/directory/card/${token}`, `/api/directory/card/${'0'.repeat(32)}`]) {
      const answer = await as(viewer, 'GET', url);
      assert.deepEqual(answer.json(), { locked: true, reason }, url);
      assert.ok(!answer.body.includes('سلمان'));
    }
    // M314c: not even the introductions list (names, contacts, counts) without the membership.
    if (viewer) assert.deepEqual((await as(viewer, 'GET', '/api/directory/requests')).json(), { locked: true, reason, incoming: [], outgoing: [] });
    const asked = await as(viewer, 'POST', '/api/directory/requests', { to: id });
    assert.equal(asked.statusCode, viewer ? 403 : 401, asked.body);
  }
  // No membership, no listing either.
  const refused = await join('n', 'محاسب قانوني أبحث عن عملاء');
  assert.equal(refused.statusCode, 403, refused.body);
  assert.equal((await as('n', 'GET', '/api/directory/me')).json().eligible, false);
  assert.equal((await as(null, 'GET', '/api/directory/me')).statusCode, 401);
  assert.equal((await as(null, 'GET', '/api/directory/requests')).statusCode, 401);
  sealed();
});

test('m295: the search reads names and categories only, never a field the card does not show', async () => {
  await join('c', 'مستشار مالي للشركات الناشئة', { interests: ['startups'], share: { email: true } });
  await join('l1', 'أطوّر مشاريع سكنية في الرياض', { interests: ['realestate'] });
  await join('l2', 'مصنع أغذية يبحث عن موزعين', { interests: ['industry'] });
  await join('l3', 'أستثمر في المراحل المبكرة', { interests: ['startups', 'invest'] });
  await join('l4', 'أبني منصة تجارة إلكترونية', { interests: ['trade'] });
  const names = async (query: string) => (await listFor('b', query)).map((card) => card.name).sort();
  assert.equal((await listFor('b')).length, 6);
  const everyone = ['بندر الزهراني', 'تركي العنزي', 'سلمان الدوسري', 'فهد المطيري', 'ماجد الحربي', 'ياسر الغامدي'];
  // A name, written with either alef; a category, in Arabic or in English.
  assert.deepEqual(await names(`?q=${encodeURIComponent('سلمان')}`), ['سلمان الدوسري']);
  assert.deepEqual(await names(`?q=${encodeURIComponent('الغامدى')}`), ['ياسر الغامدي']);
  assert.deepEqual(await names(`?q=${encodeURIComponent('مستثمر')}`), everyone);
  assert.deepEqual(await names('?q=investor'), everyone);
  assert.deepEqual([await names('?persona=investor'), await names('?persona=entrepreneur')], [everyone, []]);
  assert.deepEqual(await names(`?q=${encodeURIComponent('لا أحد بهذا الاسم')}`), []);
  // M308: a job, a word of his line and an interest are not on the card, so they find nobody and sift nothing —
  // a hit would tell what the card keeps for an introduction.
  assert.deepEqual(await names(`?q=${encodeURIComponent('عقاري')}`), []);
  assert.deepEqual(await names(`?q=${encodeURIComponent('اغذيه')}`), []);
  assert.deepEqual(await names(`?q=${encodeURIComponent('موزعين')}`), []);
  assert.deepEqual(await names('?interest=startups'), everyone);
  assert.equal(fold('أَغْذِيَة'), 'اغذيه');
  // A phone or an e-mail finds nobody: they are not part of a card.
  assert.deepEqual(await names(`?q=${who('a').phone}`), []);
  assert.deepEqual(await names(`?q=${who('a').phone.slice(1)}`), []);
  assert.deepEqual(await names(`?q=${encodeURIComponent(who('c').email)}`), []);
  assert.deepEqual(await names('?q=gmail'), []);
  sealed();
});

test('m295: a request tells the member in the app; the numbers pass both ways at the acceptance and never before, the e-mail only when ticked', async () => {
  // «a» ticks his e-mail; «b» sends with a note and ticks nothing. Nobody ticks a number: there is no such tick.
  await join('a', 'أبحث عن شركاء في مشاريع التقنية المالية', { interests: ['invest', 'tech'], share: { email: true } });
  assert.deepEqual([(await as('a', 'GET', '/api/directory/me')).json().numberPasses, (await as('a', 'GET', '/api/directory/me')).json().profile.share], [true, { email: true }]);
  const sent = await ask('b', 'a', { note: 'التقينا في لقاء الأعضاء الأخير' });
  assert.equal(sent.statusCode, 201, sent.body);
  await settle();
  assert.equal(pushesTo('a').length, 1);
  assert.deepEqual([pushesTo('a')[0]?.title, pushesTo('a')[0]?.data.screen], ['طلب تواصل جديد', '/directory/requests']);
  assert.ok(pushesTo('a')[0]?.body.includes('خالد الشمري'));
  assert.ok(!JSON.stringify(pushesTo('a')).includes(who('b').phone.slice(1)));
  // M295b: the team is mailed for this request at once — who asked and whom, the note, the time; no contact detail.
  assert.deepEqual([requestMails().length, teamMails().length], [1, 0]);
  const asked = requestMails()[0] as Mail;
  assert.ok(asked.to.includes('team@example.com'));
  for (const part of ['خالد الشمري', 'سلمان الدوسري', who('b').me.cardNumber, who('a').me.cardNumber, 'مؤسس شركة تقنية', 'مدير استثمار', 'التقينا في لقاء الأعضاء الأخير', 'وقت الطلب:']) assert.ok(asked.text?.includes(part), part);
  mailsSealed();

  // Waiting: each side reads the other's name and the note, and no detail at all.
  const waitingA = (await requestsFor('a')).incoming;
  assert.equal(waitingA.length, 1);
  assert.deepEqual([waitingA[0]?.state, waitingA[0]?.member.name, waitingA[0]?.note, waitingA[0]?.contact], ['pending', 'خالد الشمري', 'التقينا في لقاء الأعضاء الأخير', null]);
  const waitingB = (await requestsFor('b')).outgoing;
  assert.deepEqual([waitingB[0]?.state, waitingB[0]?.member.name, waitingB[0]?.contact, waitingB[0]?.decidedAt], ['pending', 'سلمان الدوسري', null, null]);
  const cardBefore = (await as('b', 'GET', `/api/directory/members/${await cardIdOf('a')}`)).json();
  // M308: waiting, the card the ASKER reads is still the name and the category.
  assert.deepEqual([cardBefore.relation, cardBefore.card.jobTitle, cardBefore.card.headline, cardBefore.card.interests], ['sent', '', '', []]);
  // M321: the member who was asked reads who is asking before he decides — the requester's job in his list and the
  // whole card (job, line, interests) when he opens it — and still no contact before the acceptance.
  assert.equal((waitingA[0] as unknown as { member: { jobTitle: string; personaLabel: string } }).member.jobTitle, 'مؤسس شركة تقنية');
  const askerCard = (await as('a', 'GET', `/api/directory/members/${await cardIdOf('b')}`)).json();
  assert.deepEqual([askerCard.relation, askerCard.card.jobTitle, askerCard.contact], ['incoming', 'مؤسس شركة تقنية', null]);
  assert.ok(!JSON.stringify(askerCard).includes(who('b').phone.slice(1)));
  assert.equal((waitingA[0] as unknown as { member: { jobTitle: string; personaLabel: string } }).member.personaLabel, 'رائد أعمال');
  assert.equal((await as('a', 'GET', '/api/directory')).json().me.incoming, 1);
  // The requester's number is kept with the request already — and in no answer to «a» before the acceptance.
  assert.ok(JSON.stringify(await kv.get(DIRECTORY_KEY)).includes(who('b').phone.slice(1)));
  sealed();

  // Only the member it was sent to can answer it.
  const id = waitingA[0]?.id as string;
  assert.equal((await as('c', 'POST', `/api/directory/requests/${id}/accept`)).statusCode, 404);
  assert.equal((await as('b', 'POST', `/api/directory/requests/${id}/accept`)).statusCode, 404);

  const accepted = await as('a', 'POST', `/api/directory/requests/${id}/accept`);
  assert.equal(accepted.statusCode, 200, accepted.body);
  await settle();
  // With no tick at all, «a» now reads the number of «b» (and not his e-mail: «b» did not tick it); «b» reads the
  // number of «a», and his e-mail because «a» ticked it.
  const doneA = (await requestsFor('a')).incoming[0] as Line;
  assert.deepEqual([doneA.state, doneA.viaManagement], ['accepted', false]);
  assert.deepEqual(Object.keys(doneA.contact ?? {}), ['whatsapp']);
  assert.ok(doneA.contact?.whatsapp?.endsWith(who('b').phone.slice(1)));
  const doneB = (await requestsFor('b')).outgoing[0] as Line;
  assert.deepEqual([doneB.state, doneB.viaManagement, Object.keys(doneB.contact ?? {}), doneB.contact?.email], ['accepted', false, ['whatsapp', 'email'], who('a').email]);
  assert.ok(doneB.contact?.whatsapp?.endsWith(who('a').phone.slice(1)));
  // M308: with the acceptance the whole card opens to the two of them — the job, his own line, his interests — and
  // to nobody else.
  const cardAfter = (await as('b', 'GET', `/api/directory/members/${await cardIdOf('a')}`)).json();
  assert.deepEqual([cardAfter.relation, cardAfter.card.jobTitle, cardAfter.card.headline, cardAfter.card.interests.map((interest: { key: string }) => interest.key)], ['accepted', 'مدير استثمار', 'أبحث عن شركاء في مشاريع التقنية المالية', ['invest', 'tech']]);
  assert.deepEqual([(doneA as unknown as { member: { jobTitle: string } }).member.jobTitle, (doneB as unknown as { member: { jobTitle: string } }).member.jobTitle], ['مؤسس شركة تقنية', 'مدير استثمار']);
  const stranger = (await as('c', 'GET', `/api/directory/members/${await cardIdOf('a')}`)).json();
  assert.deepEqual([stranger.relation, stranger.card.jobTitle, stranger.card.headline, stranger.card.interests], ['none', '', '', []]);
  assert.ok(!JSON.stringify(await listFor('b')).includes('مدير استثمار'));

  // The requester is told in the app; the management is mailed with names and membership numbers, no detail.
  assert.equal(pushesTo('b').length, 1);
  assert.equal(pushesTo('b')[0]?.title, 'قُبل طلب التواصل');
  assert.equal(teamMails().length, 1);
  const mail = teamMails()[0] as Mail;
  assert.ok(mail.text?.includes('خالد الشمري') && mail.text.includes('سلمان الدوسري') && mail.text.includes(who('a').me.cardNumber));
  for (const person of [who('a'), who('b')]) assert.ok(!`${mail.text}${mail.html}`.includes(person.phone.slice(1)) && !`${mail.text}${mail.html}`.includes(person.email));

  // A second press changes nothing and tells nobody again.
  assert.equal((await as('a', 'POST', `/api/directory/requests/${id}/decline`)).statusCode, 200);
  await settle();
  assert.equal((await requestsFor('b')).outgoing[0]?.state, 'accepted');
  assert.deepEqual([pushesTo('b').length, teamMails().length], [1, 1]);
  // The acceptance mail followed the request mail; answering wrote no second request mail.
  assert.equal(requestMails().length, 1);
  mailsSealed();
  // Everyone else still reads neither of them; each detail passed to exactly one account.
  await listFor('c');
  await listFor('l1', `?q=${encodeURIComponent('سلمان')}`);
  sealed(FIRST);
});

test('m295: a decline is silent to the requester and blocks a repeat', async () => {
  const before_ = { pushes: pushesTo('b').length, mails: teamMails().length };
  const asks = requestMails().length;
  // «c» ticked his e-mail and «b» ticks his too — a decline passes neither number and neither e-mail. (The e-mail of
  // «b» is in no other request, so the store shows it kept, then wiped.)
  assert.ok(!JSON.stringify(await kv.get(DIRECTORY_KEY)).includes(who('b').email));
  assert.equal((await ask('b', 'c', { note: 'أرغب في استشارة مالية', share: { email: true } })).statusCode, 201);
  assert.ok(JSON.stringify(await kv.get(DIRECTORY_KEY)).includes(who('b').email));
  const kept = (state: unknown) => (state as { requests: { toName: string; fromContact: Record<string, string> }[] }).requests.find((entry) => entry.toName === 'فهد المطيري')?.fromContact;
  assert.deepEqual(Object.keys(kept(await kv.get(DIRECTORY_KEY)) ?? {}), ['whatsapp', 'email']);
  assert.equal(requestMails().length, asks + 1);
  const again = await ask('b', 'c');
  assert.equal(again.statusCode, 409, again.body);
  const waitingSentence = again.json().error.message as string;
  const id = (await requestsFor('c')).incoming[0]?.id as string;
  const picture = async () => {
    const line = (await requestsFor('b')).outgoing.find((entry) => entry.member.name === 'فهد المطيري') as Line;
    const page = (await as('b', 'GET', `/api/directory/members/${await cardIdOf('c')}`)).json();
    return JSON.stringify([line, page.relation, page.contact, page.requestId]);
  };
  const waiting = await picture();

  assert.equal((await as('c', 'POST', `/api/directory/requests/${id}/decline`)).statusCode, 200);
  await settle();
  // The requester's two screens read exactly as they did while he was waiting: no word, no date, no notice, no mail.
  assert.equal(await picture(), waiting);
  assert.deepEqual({ pushes: pushesTo('b').length, mails: teamMails().length }, before_);
  // A repeat is refused with the very sentence a waiting request gets.
  const repeat = await ask('b', 'c', { note: 'محاولة ثانية' });
  assert.equal(repeat.statusCode, 409, repeat.body);
  assert.equal(repeat.json().error.message, waitingSentence);
  // Neither the decline nor the two refused repeats mailed the team: still the one mail of the request itself.
  assert.equal(requestMails().length, asks + 1);
  // It left the decliner's list, what the requester had offered is wiped, and an acceptance afterwards opens nothing.
  assert.deepEqual((await requestsFor('c')).incoming, []);
  assert.ok(!JSON.stringify(await kv.get(DIRECTORY_KEY)).includes(who('b').email));
  assert.deepEqual(kept(await kv.get(DIRECTORY_KEY)), {});
  assert.equal((await as('c', 'POST', `/api/directory/requests/${id}/accept`)).statusCode, 200);
  assert.equal(await picture(), waiting);
  // The decliner himself may still ask the other way.
  await join('b', 'أبني حلول دفع للمتاجر', { interests: ['tech'] });
  assert.equal((await ask('c', 'b')).statusCode, 201);
  assert.equal((await ask('b', 'c')).statusCode, 409);
  assert.equal(requestMails().length, asks + 2);
  assert.ok(requestMails().at(-1)?.subject.includes('فهد المطيري ← خالد الشمري'));
  mailsSealed();
  sealed(FIRST);
});

test('m295: the daily limit of requests, and a new day', async () => {
  assert.equal(DIRECTORY_DAILY_REQUESTS, 5);
  // «b» sent two today (to «a» and to «c»): three more pass, the sixth is refused.
  const asks = requestMails().length;
  for (const key of ['l1', 'l2', 'l3']) assert.equal((await ask('b', key)).statusCode, 201, key);
  assert.equal(requestMails().length, asks + 3);
  assert.deepEqual((await as('b', 'GET', '/api/directory/me')).json().daily, { limit: 5, left: 0 });
  const sixth = await ask('b', 'l4');
  assert.equal(sixth.statusCode, 429, sixth.body);
  assert.equal(sixth.json().error.code, 'daily_limit');
  const english = await as('b', 'POST', '/api/directory/requests', { to: await cardIdOf('l4') }, 'en');
  assert.equal(english.json().error.message, 'You have reached the daily limit of 5 contact requests. You can send new ones tomorrow.');
  assert.equal((await requestsFor('l4')).incoming.length, 0);
  // The two refused sends (Arabic and English) mailed nobody.
  assert.equal(requestMails().length, asks + 3);
  // The limit is each member's own, and tomorrow his count starts again (the service's own clock, one day on).
  assert.equal((await ask('c', 'l4')).statusCode, 201);
  const service = new DirectoryService({ kv, publicUrl: config.PUBLIC_URL });
  await service.ask(who('b').me, { to: await cardIdOf('l4'), note: '', share: { email: false } }, Date.now() + DAY_MS);
  await approveWaiting();
  assert.equal((await requestsFor('l4')).incoming.length, 2);
  sealed(FIRST);
});

test('m295: deleting the card removes the member at once, from every answer (M314: and keeps him hidden)', async () => {
  const id = await cardIdOf('l1');
  const token = await tokenOf('l1');
  const find = async () => (await listFor('b', `?q=${encodeURIComponent('ماجد')}`)).length;
  assert.equal(await find(), 1);
  assert.equal((await as('c', 'GET', `/api/directory/card/${token}`)).statusCode, 200);
  assert.ok((await requestsFor('b')).outgoing.some((line) => line.member.name === 'ماجد الحربي'));

  const left = await as('l1', 'DELETE', '/api/directory/me');
  // M314: every member is listed by default, so the record stays — wiped and HIDDEN — or he would come back by himself.
  assert.deepEqual([left.statusCode, left.json().listed, left.json().visible, left.json().profile], [200, true, false, { headline: '', interests: [], share: { email: false } }]);
  // The very next answers: not in the list, not in the search, no card page, the QR opens nothing, no request to him…
  assert.equal(await find(), 0);
  assert.ok(!(await listFor('c')).some((card) => card.id === id));
  assert.equal((await as('b', 'GET', `/api/directory/members/${id}`)).statusCode, 404);
  assert.equal((await as('c', 'GET', `/api/directory/card/${token}`)).statusCode, 404);
  const asks = requestMails().length;
  assert.equal((await as('c', 'POST', '/api/directory/requests', { to: id })).statusCode, 404);
  assert.equal(requestMails().length, asks);
  assert.ok(!(await requestsFor('b')).outgoing.some((line) => line.member.name === 'ماجد الحربي'));
  for (const answer of answers.slice(answers.findIndex((entry) => entry.url === 'DELETE /api/directory/me' && entry.viewer === 'l1') + 1)) {
    if (answer.viewer !== 'l1') assert.ok(!answer.body.includes('ماجد الحربي'), `${answer.url} → ${answer.viewer}`);
  }
  // …and nothing of what he published is kept: the line and the interests are wiped, the record is switched off.
  const stored = (await kv.get<{ profiles: { name: string; headline: string; interests: string[]; paused?: boolean }[] }>(DIRECTORY_KEY))?.profiles ?? [];
  assert.ok(!stored.some((profile) => profile.headline.includes('مشاريع سكنية')));
  assert.deepEqual(stored.filter((profile) => profile.name === 'ماجد الحربي').map((profile) => [profile.headline, profile.interests, profile.paused]), [['', [], true]]);
  // Saving a new line keeps him hidden; the switch brings him back under a new QR, and the old one stays dead.
  assert.equal((await join('l1', 'عدت إلى الدليل')).json().visible, false);
  assert.equal(await find(), 0);
  assert.equal((await as('l1', 'PUT', '/api/directory/me/visible', { visible: true })).statusCode, 200);
  assert.equal(await find(), 1);
  assert.notEqual(await tokenOf('l1'), token);
  assert.equal((await as('c', 'GET', `/api/directory/card/${token}`)).statusCode, 404);
  sealed(FIRST);
});

test('m295: the QR carries an opaque token; a revoked one opens nothing', async () => {
  const mine = (await as('l2', 'GET', '/api/directory/me')).json().card as { id: string; url: string; qr: string };
  const token = mine.url.split('/c/')[1] as string;
  // Random hex on this server's own address: no contact id, no name, no number in it.
  assert.match(mine.url, /^https:\/\/api\.example\.test\/c\/[a-f0-9]{32}$/);
  assert.ok(mine.qr.startsWith('data:image/png;base64,'));
  assert.notEqual(token, mine.id.replace(/-/g, ''));

  // The page a phone's camera opens: it hands the token to the app and names nobody.
  const page = await raw('GET', `/c/${token}`);
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.ok(page.body.includes(`investorsclub-preview://directory/card/${token}`));
  assert.ok(!page.body.includes('تركي') && !page.body.includes(who('l2').phone.slice(1)) && !page.body.includes(who('l2').email));
  assert.equal((await raw('GET', '/c/not-a-token')).statusCode, 404);
  assert.equal((await raw('GET', `/c/${token}"><script>`)).statusCode, 404);

  // In the app: a member sees the card with the request button's state; the holder is told it is his own.
  const opened = await as('c', 'GET', `/api/directory/card/${token}`);
  assert.deepEqual([opened.statusCode, opened.json().self, opened.json().card.name, opened.json().relation], [200, false, 'تركي العنزي', 'none']);
  assert.deepEqual((await as('l2', 'GET', `/api/directory/card/${token}`)).json(), { locked: false, self: true });
  assert.equal((await as('c', 'POST', '/api/directory/requests', { to: opened.json().card.id })).statusCode, 201);
  // M308: while the request waits for the team the holder's view of the requester's card says nothing of it.
  assert.equal((await as('l2', 'GET', `/api/directory/members/${await cardIdOf('c')}`)).json().relation, 'none');
  await approveWaiting();
  // The holder opens the requester's card while the request waits: he reads that it is there, and no contact of it.
  const waitingCard =(await as('l2', 'GET', `/api/directory/members/${await cardIdOf('c')}`)).json();
  assert.deepEqual([waitingCard.relation, waitingCard.contact, waitingCard.viaManagement], ['incoming', null, false]);

  // He draws a new QR: the old token opens nothing, the new one opens his card.
  const renewed = await as('l2', 'POST', '/api/directory/me/token');
  const fresh = (renewed.json().card as { url: string }).url.split('/c/')[1] as string;
  assert.notEqual(fresh, token);
  assert.equal((await as('c', 'GET', `/api/directory/card/${token}`)).statusCode, 404);
  assert.equal((await as('c', 'GET', `/api/directory/card/${fresh}`)).statusCode, 200);
  assert.equal((await as('c', 'GET', `/api/directory/card/${'f'.repeat(32)}`)).statusCode, 404);
  // M314b: an account without a membership is listed by default too, so it has a card and a QR to renew.
  assert.equal((await as('n', 'POST', '/api/directory/me/token')).statusCode, 200);
  sealed(FIRST);
});

test('m295: with no tick at all the two numbers pass at the acceptance; an account without a proven number is introduced by the management', async () => {
  // «c» asked «l4» two tests ago and neither ticked the e-mail. Until now neither number was in an answer to the other
  // (every `sealed` since then ran without them).
  const id = (await requestsFor('l4')).incoming.find((line) => line.member.name === 'فهد المطيري')?.id as string;
  const mails = teamMails().length;
  assert.equal((await as('l4', 'POST', `/api/directory/requests/${id}/accept`)).statusCode, 200);
  await settle();
  const mine = (await requestsFor('c')).outgoing.find((line) => line.member.name === 'ياسر الغامدي') as Line;
  assert.deepEqual([mine.state, mine.viaManagement, Object.keys(mine.contact ?? {})], ['accepted', false, ['whatsapp']]);
  assert.ok(mine.contact?.whatsapp?.endsWith(who('l4').phone.slice(1)));
  const theirs = (await requestsFor('l4')).incoming.find((line) => line.id === id) as Line;
  assert.deepEqual([theirs.viaManagement, Object.keys(theirs.contact ?? {})], [false, ['whatsapp']]);
  assert.ok(theirs.contact?.whatsapp?.endsWith(who('c').phone.slice(1)));
  // The team is mailed all the same, and the mail still carries no number.
  assert.equal(teamMails().length, mails + 1);
  assert.ok(teamMails().at(-1)?.text?.includes('وصل كل طرف رقم الآخر على واتساب تلقائيًا'));
  for (const person of [who('c'), who('l4')]) assert.ok(!`${teamMails().at(-1)?.text}${teamMails().at(-1)?.html}`.includes(person.phone.slice(1)));
  sealed(SECOND);

  // «l3» holds a number that was never proven on WhatsApp: it may be somebody else's, so it passes to nobody.
  assert.deepEqual([(await as('l3', 'GET', '/api/directory/me')).json().numberPasses, (await as('l2', 'GET', '/api/directory/me')).json().numberPasses], [false, true]);
  const asks = requestMails().length;
  assert.equal((await ask('l3', 'l2')).statusCode, 201);
  assert.equal(requestMails().length, asks + 1);
  assert.ok(!JSON.stringify(await kv.get(DIRECTORY_KEY)).includes(who('l3').phone.slice(1)));
  sealed(SECOND);
  const other = (await requestsFor('l2')).incoming.find((line) => line.member.name === 'بندر الزهراني')?.id as string;
  assert.equal((await as('l2', 'POST', `/api/directory/requests/${other}/accept`)).statusCode, 200);
  await settle();
  // «l2» reads that the team makes the introduction; «l3» reads the number of «l2».
  const forL2 = (await requestsFor('l2')).incoming.find((line) => line.id === other) as Line;
  assert.deepEqual([forL2.state, forL2.contact, forL2.viaManagement], ['accepted', {}, true]);
  const forL3 = (await requestsFor('l3')).outgoing.find((line) => line.member.name === 'تركي العنزي') as Line;
  assert.deepEqual([forL3.viaManagement, Object.keys(forL3.contact ?? {})], [false, ['whatsapp']]);
  assert.ok(teamMails().at(-1)?.text?.includes('يتولى فريق النادي التعريف بينهما'));
  assert.ok(!JSON.stringify(await kv.get(DIRECTORY_KEY)).includes(who('l3').phone.slice(1)));
  // Every request that was sent through the app so far mailed the team once (nine), and three were accepted.
  assert.deepEqual([requestMails().length, teamMails().length], [9, 3]);
  mailsSealed();

  const admin = who('admin').token;
  const board = (await raw('GET', '/api/admin/directory', undefined, admin)).json() as { members: { contactId: number; name: string; visible: boolean }[]; requests: { id: string; state: string; fromName: string; toName: string; fromShared: string[]; toShared: string[]; introducedAt: string | null }[] };
  const row = board.requests.find((entry) => entry.id === id);
  assert.deepEqual([row?.state, row?.fromName, row?.toName, row?.fromShared, row?.toShared, row?.introducedAt], ['accepted', 'فهد المطيري', 'ياسر الغامدي', ['whatsapp'], ['whatsapp'], null]);
  const managed = board.requests.find((entry) => entry.id === other);
  assert.deepEqual([managed?.fromShared, managed?.toShared], [[], ['whatsapp']]);
  // The dashboard names which detail passed, never the detail; the declined request shows its true state there.
  const first = board.requests.find((entry) => entry.fromName === 'خالد الشمري' && entry.toName === 'سلمان الدوسري');
  assert.deepEqual([first?.fromShared, first?.toShared], [['whatsapp'], ['whatsapp', 'email']]);
  assert.equal(board.requests.find((entry) => entry.fromName === 'خالد الشمري' && entry.toName === 'فهد المطيري')?.state, 'declined');
  for (const person of people) assert.ok(!JSON.stringify(board).includes(person.phone.slice(1)) && !JSON.stringify(board).includes(person.email), person.key);
  const marked = await raw('POST', `/api/admin/directory/requests/${other}/introduced`, undefined, admin);
  assert.equal(marked.statusCode, 200, marked.body);
  assert.ok((marked.json().requests as { id: string; introducedAt: string | null; introducedBy: string | null }[]).find((entry) => entry.id === other)?.introducedBy);
  // A member's session opens none of it.
  assert.equal((await raw('GET', '/api/admin/directory', undefined, who('b').token)).statusCode, 403);
  assert.equal((await raw('POST', `/api/admin/directory/members/${who('a').me.id}/hidden`, { hidden: true }, who('b').token)).statusCode, 403);
  assert.equal((await raw('GET', '/api/admin/directory')).statusCode, 401);
  sealed(THIRD);
});

test('m295: an introduction accepted the other way is what the card tells, beside an own request declined in silence', async () => {
  // «b» asked «c» and was declined in silence, then «c» asked «b» (the decline test above). «b» accepts.
  const id = (await requestsFor('b')).incoming.find((entry) => entry.member.name === 'فهد المطيري' && entry.state === 'pending')?.id as string;
  assert.ok(id, 'the request of «c» waits for «b»');
  const before_ = (await as('b', 'GET', `/api/directory/members/${await cardIdOf('c')}`)).json();
  assert.deepEqual([before_.relation, before_.contact], ['sent', null]);
  assert.equal((await as('b', 'POST', `/api/directory/requests/${id}/accept`)).statusCode, 200);
  await settle();
  const page = (await as('b', 'GET', `/api/directory/members/${await cardIdOf('c')}`)).json();
  assert.deepEqual([page.relation, page.requestId, page.contact?.whatsapp], ['accepted', id, `966${who('c').phone.slice(1)}`]);
  // His own declined request still reads as waiting in his list: the decline stays silent.
  const mine = (await requestsFor('b')).outgoing.find((entry) => entry.member.name === 'فهد المطيري');
  assert.deepEqual([mine?.state, mine?.contact], ['pending', null]);
  // The other side reads the same introduction on the card of «b».
  const theirs = (await as('c', 'GET', `/api/directory/members/${await cardIdOf('b')}`)).json();
  assert.deepEqual([theirs.relation, theirs.contact?.whatsapp], ['accepted', `966${who('b').phone.slice(1)}`]);
  sealed(FOURTH);
});

test('m295: the team hides a member, and a lapsed membership or a deleted account takes the card down', async () => {
  const admin = who('admin').token;
  const id = await cardIdOf('l3');
  const token = await tokenOf('l3');
  const seen = async () => (await listFor('c')).some((card) => card.id === id);
  assert.equal(await seen(), true);
  const hidden = await raw('POST', `/api/admin/directory/members/${who('l3').me.id}/hidden`, { hidden: true }, admin);
  assert.equal(hidden.statusCode, 200, hidden.body);
  assert.equal((hidden.json().members as { contactId: number; hidden: boolean; visible: boolean; hiddenBy: string }[]).find((row) => row.contactId === who('l3').me.id)?.hiddenBy, 'ناصر العلي');
  assert.equal(await seen(), false);
  assert.equal((await as('c', 'GET', `/api/directory/members/${id}`)).statusCode, 404);
  assert.equal((await as('c', 'GET', `/api/directory/card/${token}`)).statusCode, 404);
  assert.equal((await as('c', 'POST', '/api/directory/requests', { to: id })).statusCode, 404);
  // He is told, and leaving then joining again does not undo the team's decision.
  assert.deepEqual([(await as('l3', 'GET', '/api/directory/me')).json().hidden, (await as('l3', 'GET', '/api/directory/me')).json().listed], [true, true]);
  await as('l3', 'DELETE', '/api/directory/me');
  await join('l3', 'أستثمر في المراحل المبكرة');
  await as('l3', 'PUT', '/api/directory/me/visible', { visible: true });
  assert.equal((await listFor('c')).some((card) => card.name === 'بندر الزهراني'), false);
  await raw('POST', `/api/admin/directory/members/${who('l3').me.id}/hidden`, { hidden: false }, admin);
  assert.equal((await listFor('c')).some((card) => card.name === 'بندر الزهراني'), true);
  assert.equal((await raw('POST', '/api/admin/directory/members/99999999/hidden', { hidden: true }, admin)).statusCode, 404);

  // A membership that ended: the card is not shown (the service's own clock, past every end date).
  const service = new DirectoryService({ kv, publicUrl: config.PUBLIC_URL });
  assert.ok((await service.browse(who('c').me, {}, 'ar')).length >= 4);
  assert.deepEqual(await service.browse(who('c').me, {}, 'ar', Date.now() + 800 * DAY_MS), []);
  assert.equal(await service.cardByToken(who('c').me, await tokenOf('l2'), 'ar', Date.now() + 800 * DAY_MS), null);
  // The member's own next visit follows his account: an ended membership takes his card down for everyone.
  await service.sync({ ...who('l2').me, membership: { ...who('l2').me.membership, status: 'expired', daysLeft: null } });
  assert.equal((await listFor('c')).some((card) => card.name === 'تركي العنزي'), false);
  await service.sync(who('l2').me);
  assert.equal((await listFor('c')).some((card) => card.name === 'تركي العنزي'), true);

  // A deleted account: its card, its mark and every request it took part in are gone.
  await service.forgetContact(who('a').me.id);
  const state = JSON.stringify(await kv.get(DIRECTORY_KEY));
  assert.ok(!state.includes('سلمان الدوسري') && !state.includes(who('a').email));
  assert.equal((await listFor('c')).some((card) => card.name === 'سلمان الدوسري'), false);
  assert.ok(!(await requestsFor('b')).outgoing.some((line) => line.member.name === 'سلمان الدوسري'));
  // The same through the dashboard's own «حذف الحساب»: the directory forgets the account with that one action.
  assert.ok(JSON.stringify(await kv.get(DIRECTORY_KEY)).includes('ياسر الغامدي'));
  const removed = await raw('POST', `/api/admin/accounts/${who('l4').me.id}/delete`, { note: 'طلب العضو حذف حسابه', confirm: true }, admin);
  assert.equal(removed.statusCode, 200, removed.body);
  assert.ok(!JSON.stringify(await kv.get(DIRECTORY_KEY)).includes('ياسر الغامدي'));
  assert.equal((await listFor('c')).some((card) => card.name === 'ياسر الغامدي'), false);
  assert.ok(!(await requestsFor('c')).outgoing.some((line) => line.member.name === 'ياسر الغامدي'));
  sealed(FOURTH);
});

// ───────────────────────────── M308 (owner, 2026-11-30) ─────────────────────────────
// «خليها تظهر عندي في داشبورد برده بحيث اقدر ارفض او اقبل طلب التواصل ده»: the team is a gate BEFORE the listed member.
// «ظهور في قائمة الأعضاء وإخفاء… يقدر يخفي بروفايله ميظهرش ابدا»: the member's own switch, which keeps his card's text.
/** What passed by the first M308 acceptance («p1» accepted «p2» once the team let the request through). */
const FIFTH: Allowed[] = [...FOURTH, ['p1', 'p2', 'phone'], ['p2', 'p1', 'phone']];
/** …by the crossing requests («p3» accepted «p4») and by the one answered from a hidden card («p2» accepted «p3»). */
const SIXTH: Allowed[] = [...FIFTH, ['p3', 'p4', 'phone'], ['p4', 'p3', 'phone']];
const SEVENTH: Allowed[] = [...SIXTH, ['p2', 'p3', 'phone'], ['p3', 'p2', 'phone']];
const rowOf = async (from: string, to: string): Promise<AdminRequest> => {
  const row = (await adminRequests()).find((entry) => entry.fromName === who(from).me.name && entry.toName === who(to).me.name);
  assert.ok(row, `the dashboard row ${from} → ${to}`);
  return row;
};
type Stored = { requests: Record<string, unknown>[]; profiles: { contactId: number; paused?: boolean; headline: string }[] };
const storedState = async (): Promise<Stored> => (await kv.get(DIRECTORY_KEY)) as Stored;

test('m308: a request waits for the team — approved, it reaches the member with his notification; rejected, it is closed in silence', async () => {
  await signUp('p1', 'عادل القحطاني', 'm295.p1+member@gmail.com', '0558329521', 'مدير صندوق');
  await signUp('p2', 'سعود البقمي', 'm295.p2+member@gmail.com', '0558329522', 'مؤسس منصة لوجستية', 'entrepreneur');
  await signUp('p3', 'راشد الخالدي', 'm295.p3+member@gmail.com', '0558329523', 'مستثمر عقاري');
  await signUp('p4', 'نواف الرشيدي', 'm295.p4+member@gmail.com', '0558329524', 'مدير تطوير أعمال');
  await join('p1', 'أستثمر في الشركات الناشئة في مرحلة البذرة');
  await join('p2', 'أبحث عن شركاء توزيع في الخليج', { interests: ['tech'] });
  await join('p3', 'أبحث عن فرص في التطوير العقاري');
  await join('p4', 'أبني شراكات للشركات المتوسطة');
  const asks = requestMails().length;
  const accepts = teamMails().length;

  // Sent: the team is mailed and asked to decide; the listed member is told nothing and sees nothing.
  assert.equal((await askOnly('p2', 'p1', { note: 'أودّ عرض منصتنا عليك' })).statusCode, 201);
  await settle();
  // M352: a build older than the business-only notice sends no pledge — the request is taken, with no pledge time.
  assert.equal((await adminRequests()).find((row) => row.fromName === 'سعود البقمي')?.pledgedAt, null);
  assert.equal(pushesTo('p1').length, 0);
  assert.equal(requestMails().length, asks + 1);
  const mail = requestMails().at(-1) as Mail;
  assert.ok(mail.subject.includes('طلب تواصل جديد بانتظار قراركم') && mail.subject.includes('سعود البقمي ← عادل القحطاني'), mail.subject);
  for (const part of ['الطلب بانتظار قراركم، ولم يصل العضو بعد', 'عند رفضكم يُغلق الطلب دون إشعار أيٍّ منهما', 'أودّ عرض منصتنا عليك']) assert.ok(mail.text?.includes(part), part);
  assert.deepEqual((await requestsFor('p1')).incoming, []);
  assert.deepEqual([(await as('p1', 'GET', '/api/directory')).json().me.incoming, (await as('p1', 'GET', '/api/directory/me')).json().incoming], [0, 0]);
  assert.equal((await as('p1', 'GET', `/api/directory/members/${await cardIdOf('p2')}`)).json().relation, 'none');
  // The requester reads a request that waits, as he always did.
  assert.deepEqual([(await requestsFor('p2')).outgoing[0]?.state, (await as('p2', 'GET', `/api/directory/members/${await cardIdOf('p1')}`)).json().relation], ['pending', 'sent']);
  const row = await rowOf('p2', 'p1');
  assert.deepEqual([row.review, row.state, row.reviewedBy], ['waiting', 'pending', null]);
  // The member cannot answer what has not reached him, and the gate is the team's alone.
  assert.equal((await as('p1', 'POST', `/api/directory/requests/${row.id}/accept`)).statusCode, 404);
  assert.ok([401, 403].includes((await raw('POST', `/api/admin/directory/requests/${row.id}/approve`, {}, who('p2').token)).statusCode));
  assert.equal((await rowOf('p2', 'p1')).review, 'waiting');

  // Approved: now it is his — the notification, the count, the line, the card.
  assert.equal((await review(row.id, 'approve')).statusCode, 200);
  await settle();
  assert.deepEqual([pushesTo('p1').length, pushesTo('p1')[0]?.title, pushesTo('p1')[0]?.data.screen], [1, 'طلب تواصل جديد', '/directory/requests']);
  assert.ok(pushesTo('p1')[0]?.body.includes('سعود البقمي'));
  const approved = await rowOf('p2', 'p1');
  assert.deepEqual([approved.review, approved.state, approved.reviewedBy, Boolean(approved.reviewedAt)], ['approved', 'pending', 'ناصر العلي', true]);
  assert.deepEqual((await requestsFor('p1')).incoming.map((line) => [line.state, line.member.name, line.contact]), [['pending', 'سعود البقمي', null]]);
  assert.equal((await as('p1', 'GET', '/api/directory')).json().me.incoming, 1);
  assert.equal((await as('p1', 'GET', `/api/directory/members/${await cardIdOf('p2')}`)).json().relation, 'incoming');
  // A decision is taken once; an unknown request is not found.
  assert.deepEqual([(await review(row.id, 'approve')).statusCode, (await review(row.id, 'reject')).statusCode], [409, 409]);
  assert.equal((await review('00000000-0000-4000-8000-000000000000', 'approve')).statusCode, 404);
  await settle();
  assert.equal(pushesTo('p1').length, 1);
  // The member still decides himself: his acceptance passes the numbers, as before.
  assert.equal((await as('p1', 'POST', `/api/directory/requests/${row.id}/accept`)).statusCode, 200);
  await settle();
  assert.ok((await requestsFor('p2')).outgoing[0]?.contact?.whatsapp?.endsWith(who('p1').phone.slice(1)));
  assert.deepEqual([pushesTo('p2').length, teamMails().length], [1, accepts + 1]);

  // Rejected: «p3» ticked his e-mail; his request never reaches «p1» and nobody is told anything.
  assert.equal((await askOnly('p3', 'p1', { note: 'عرض استثماري', share: { email: true }, pledge: true })).statusCode, 201);
  // M352: the pledge he tapped on the notice is kept with its time, for the team to read in the dashboard.
  assert.match((await adminRequests()).find((row) => row.fromName === 'راشد الخالدي')?.pledgedAt ?? '', /^\d{4}-\d{2}-\d{2}T/);
  const waitingSentence = (await askOnly('p3', 'p1')).json().error.message as string;
  const picture = async () => {
    const line = (await requestsFor('p3')).outgoing.find((entry) => entry.member.name === 'عادل القحطاني') as Line;
    const page = (await as('p3', 'GET', `/api/directory/members/${await cardIdOf('p1')}`)).json();
    return JSON.stringify([line, page.relation, page.contact, page.requestId]);
  };
  const waiting = await picture();
  const refused = await rowOf('p3', 'p1');
  const kept = async () => (await storedState()).requests.find((entry) => entry.id === refused.id)?.fromContact as Record<string, string> | undefined;
  assert.deepEqual(Object.keys((await kept()) ?? {}), ['whatsapp', 'email']);
  assert.equal((await review(refused.id, 'reject')).statusCode, 200);
  await settle();
  const closed = await rowOf('p3', 'p1');
  assert.deepEqual([closed.review, closed.state, closed.reviewedBy, Boolean(closed.decidedAt)], ['rejected', 'declined', 'ناصر العلي', true]);
  // What was kept of the requester is wiped; his two screens read exactly as while he waited.
  assert.deepEqual(await kept(), {});
  assert.equal(await picture(), waiting);
  assert.deepEqual([pushesTo('p1').length, pushesTo('p3').length, teamMails().length, requestMails().length], [1, 0, accepts + 1, asks + 2]);
  assert.ok(!(await requestsFor('p1')).incoming.some((line) => line.member.name === 'راشد الخالدي'));
  assert.equal((await as('p1', 'GET', '/api/directory')).json().me.incoming, 0);
  assert.equal((await as('p1', 'POST', `/api/directory/requests/${refused.id}/accept`)).statusCode, 404);
  assert.deepEqual([(await review(refused.id, 'approve')).statusCode, await picture()], [409, waiting]);
  // A repeat gets the sentence of a waiting request, and the rejected one still counts in his day.
  const repeat = await askOnly('p3', 'p1', { note: 'محاولة ثانية' });
  assert.deepEqual([repeat.statusCode, repeat.json().error.message], [409, waitingSentence]);
  assert.deepEqual((await as('p3', 'GET', '/api/directory/me')).json().daily, { limit: 5, left: 4 });
  mailsSealed();
  sealed(FIFTH);
});

test('m308: two requests that cross while they wait, a member who is gone before the approval, and a request older than the gate', async () => {
  // «p4» asks «p3»; «p3», who cannot know it, asks «p4»: both are taken and both wait for the team.
  assert.equal((await askOnly('p4', 'p3')).statusCode, 201);
  assert.equal((await askOnly('p3', 'p4')).statusCode, 201);
  assert.deepEqual([(await rowOf('p4', 'p3')).review, (await rowOf('p3', 'p4')).review], ['waiting', 'waiting']);
  await approveWaiting();
  assert.deepEqual([(await requestsFor('p3')).incoming.map((line) => line.member.name), (await requestsFor('p4')).incoming.map((line) => line.member.name)], [['نواف الرشيدي'], ['راشد الخالدي']]);
  // One acceptance is enough: both cards read «accepted» with the other's number.
  assert.equal((await as('p3', 'POST', `/api/directory/requests/${(await rowOf('p4', 'p3')).id}/accept`)).statusCode, 200);
  const cardOfP4 = (await as('p3', 'GET', `/api/directory/members/${await cardIdOf('p4')}`)).json();
  const cardOfP3 = (await as('p4', 'GET', `/api/directory/members/${await cardIdOf('p3')}`)).json();
  assert.deepEqual([cardOfP4.relation, cardOfP3.relation], ['accepted', 'accepted']);
  assert.ok(cardOfP4.contact.whatsapp.endsWith(who('p4').phone.slice(1)) && cardOfP3.contact.whatsapp.endsWith(who('p3').phone.slice(1)));

  // «p1» asks «p4», who hides his card before the team decides: the approval is refused in words, the reject closes it.
  assert.equal((await askOnly('p1', 'p4')).statusCode, 201);
  assert.equal((await as('p4', 'PUT', '/api/directory/me/visible', { visible: false })).statusCode, 200);
  const late = await rowOf('p1', 'p4');
  const refusedApproval = await review(late.id, 'approve');
  assert.deepEqual([refusedApproval.statusCode, refusedApproval.json().error.code], [409, 'card_unavailable']);
  assert.ok((refusedApproval.json().error.message as string).includes('لم يعد ظاهرًا'));
  assert.equal((await rowOf('p1', 'p4')).review, 'waiting');
  await settle();
  assert.equal(pushesTo('p4').filter((message) => message.title === 'طلب تواصل جديد').length, 1);
  assert.equal((await review(late.id, 'reject')).statusCode, 200);
  assert.equal((await as('p4', 'PUT', '/api/directory/me/visible', { visible: true })).statusCode, 200);
  assert.ok(!(await requestsFor('p4')).incoming.some((line) => line.member.name === 'عادل القحطاني'));

  // A request stored before the gate carries no `review`: it had reached its member, so it stays his to answer.
  const state = await storedState();
  const old: Record<string, unknown> & { id: string } = { ...(state.requests.find((entry) => entry.id === late.id) as Record<string, unknown>), id: '11111111-1111-4111-8111-111111111111', fromId: who('p4').me.id, toId: who('p1').me.id, fromName: 'نواف الرشيدي', toName: 'عادل القحطاني', state: 'pending', decidedAt: null, note: 'طلب قديم' };
  delete old.review;
  delete old.reviewedAt;
  delete old.reviewedBy;
  await kv.set(DIRECTORY_KEY, { ...state, requests: [...state.requests, old] });
  assert.ok((await requestsFor('p1')).incoming.some((line) => line.note === 'طلب قديم' && line.state === 'pending'));
  assert.deepEqual([(await rowOf('p4', 'p1')).review, (await review(old.id, 'reject')).statusCode], ['approved', 409]);
  assert.equal((await as('p1', 'POST', `/api/directory/requests/${old.id}/decline`)).statusCode, 200);
  sealed(SIXTH);
});

test('m308: the member hides his own card — nobody sees it or can ask him, its text is kept, and one tap brings it back', async () => {
  const id = await cardIdOf('p2');
  const token = await tokenOf('p2');
  // A request that reached him before he hid stays his to answer.
  assert.equal((await ask('p3', 'p2')).statusCode, 201);
  const seen = async () => (await listFor('p1')).some((card) => card.id === id);
  assert.equal(await seen(), true);
  assert.deepEqual([(await as('p2', 'GET', '/api/directory/me')).json().visible, (await as('p2', 'GET', '/api/directory')).json().me.visible], [true, true]);

  const hidden = await as('p2', 'PUT', '/api/directory/me/visible', { visible: false });
  assert.equal(hidden.statusCode, 200, hidden.body);
  // His own page: the card is still his, with its text, and it says it is hidden.
  assert.deepEqual([hidden.json().listed, hidden.json().visible, hidden.json().hidden, hidden.json().profile.headline, hidden.json().profile.interests, hidden.json().card.id], [true, false, false, 'أبحث عن شركاء توزيع في الخليج', ['tech'], id]);
  assert.deepEqual([(await as('p2', 'GET', '/api/directory')).json().me.listed, (await as('p2', 'GET', '/api/directory')).json().me.visible], [true, false]);
  // Everyone else: not in the list, not in a search, no card by its id or by its QR, and no request can be sent.
  assert.equal(await seen(), false);
  assert.deepEqual(await listFor('p1', `?q=${encodeURIComponent('سعود')}`), []);
  assert.equal((await as('p4', 'GET', `/api/directory/members/${id}`)).statusCode, 404);
  assert.equal((await as('p4', 'GET', `/api/directory/card/${token}`)).statusCode, 404);
  const blocked = await as('p4', 'POST', '/api/directory/requests', { to: id });
  assert.deepEqual([blocked.statusCode, blocked.json().error.code], [404, 'card_unavailable']);
  assert.equal((await rowOf('p3', 'p2')).review, 'approved');
  const adminRow = ((await raw('GET', '/api/admin/directory', undefined, who('admin').token)).json().members as { contactId: number; paused: boolean; visible: boolean; hidden: boolean }[]).find((entry) => entry.contactId === who('p2').me.id);
  assert.deepEqual([adminRow?.paused, adminRow?.visible, adminRow?.hidden], [true, false, false]);
  // Hidden, he still answers what had reached him, and edits his text without coming back into the list.
  assert.equal((await as('p2', 'POST', `/api/directory/requests/${(await rowOf('p3', 'p2')).id}/accept`)).statusCode, 200);
  assert.ok((await requestsFor('p3')).outgoing.find((line) => line.member.name === 'سعود البقمي')?.contact?.whatsapp?.endsWith(who('p2').phone.slice(1)));
  assert.deepEqual([(await join('p2', 'أبحث عن شركاء توزيع في الخليج ومصر', { interests: ['tech'] })).json().visible, await seen()], [false, false]);

  // Shown again: the same card, the same QR, the text he left.
  const back = await as('p2', 'PUT', '/api/directory/me/visible', { visible: true });
  assert.deepEqual([back.statusCode, back.json().visible, back.json().card.id, back.json().card.url.split('/c/')[1], back.json().profile.headline], [200, true, id, token, 'أبحث عن شركاء توزيع في الخليج ومصر']);
  assert.equal(await seen(), true);
  assert.equal((await as('p4', 'GET', `/api/directory/card/${token}`)).statusCode, 200);
  assert.equal((await storedState()).profiles.find((entry) => entry.contactId === who('p2').me.id)?.paused, undefined);

  // M314b: an account without a membership is listed by default too, so the switch is his as well. Deleting the card
  // is the other act (M314: it stays hidden, and saving a new line does not show it — the switch does).
  assert.equal((await as('n', 'PUT', '/api/directory/me/visible', { visible: false })).json().visible, false);
  assert.equal((await as('n', 'PUT', '/api/directory/me/visible', { visible: true })).json().visible, true);
  assert.deepEqual([(await as('n', 'DELETE', '/api/directory/me')).json().listed, (await as('n', 'GET', '/api/directory/me')).json().visible], [true, false]);
  assert.equal((await as('p2', 'PUT', '/api/directory/me/visible', {})).statusCode, 400);
  await as('p2', 'PUT', '/api/directory/me/visible', { visible: false });
  await as('p2', 'DELETE', '/api/directory/me');
  assert.deepEqual([(await as('p2', 'GET', '/api/directory/me')).json().listed, (await as('p2', 'GET', '/api/directory/me')).json().visible], [true, false]);
  assert.deepEqual([(await join('p2', 'عدت إلى الدليل')).json().visible, (await listFor('p1')).some((card) => card.name === 'سعود البقمي')], [false, false]);
  assert.equal((await as('p2', 'PUT', '/api/directory/me/visible', { visible: true })).json().visible, true);
  assert.equal((await listFor('p1')).some((card) => card.name === 'سعود البقمي'), true);
  sealed(SEVENTH);
});

test('m308: the two home tiles are photo slots, served with the screen banners and absent while empty', async () => {
  const slots = await imageSlots(kv);
  assert.deepEqual(slots.filter((slot) => slot.key.startsWith('home.tile.')).map((slot) => [slot.key, slot.bilingual, slot.url]), [['home.tile.founder', false, null], ['home.tile.directory', false, null]]);
  assert.deepEqual(Object.keys((await raw('GET', '/api/images')).json().images).filter((key) => key.startsWith('home.tile.')), []);
  assert.ok(await saveImage(kv, 'home.tile.founder', 'https://cdn.example.test/founder.jpg'));
  assert.equal((await appImages(kv, 'ar')).images['home.tile.founder'], 'https://cdn.example.test/founder.jpg');
  assert.deepEqual([(await appImages(kv, 'en')).images['home.tile.founder'], (await appImages(kv, 'en')).images['home.tile.directory']], ['https://cdn.example.test/founder.jpg', undefined]);
  assert.equal(await saveImage(kv, 'home.tile.other', 'https://cdn.example.test/x.jpg'), null);
});
