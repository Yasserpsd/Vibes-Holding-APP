import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { AGENDA_EVENTS_KEY, AGENDA_FEEDBACK_KEY, AGENDA_REGISTRATIONS_KEY, type AgendaEvent, type AgendaRegistration } from './agenda/service.js';
import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { CHECKLIST_KEY } from './journey/checklist.js';
import { DEFAULT_JOURNEY, type JourneyConfig } from './journey/config.js';
import { SATISFACTION_KEY } from './journey/satisfaction.js';
import { LogMailer } from './mail/mailer.js';
import { LEDGER_KEY } from './requests/service.js';
import type { LedgerEntry } from './requests/model.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M341 «تجربة العضو» (owner, 2026-12-08): (a) the steps card of a PAID member's home — every step ticked by the
// server from a real fact, never by something the app sends; gone when done, hidden, or after the window. (b) the
// one-tap satisfaction question — one per member per subject, never again after an answer or a dismissal, in the app
// only (no push), the results for the dashboard alone.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', AUTO_PUSH: '1', NOTIFY_EMAIL: 'team@club.test' });

type PushMessage = { to: string; title: string; body: string };
const pushed: PushMessage[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(input) !== 'https://exp.host/--/api/v2/push/send') return json({});
  const messages = JSON.parse(String(init?.body)) as PushMessage[];
  pushed.push(...messages);
  return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
};

const kv = new MemoryKV();
const hub = new MockHubClient();
let built: BuiltApp;
let app: BuiltApp['app'];

const headers = (token?: string, lang?: 'en') => ({ ...(token ? { authorization: `Bearer ${token}` } : {}), ...(lang ? { 'x-app-lang': lang } : {}) });
const get = (url: string, token?: string, lang?: 'en') => app.inject({ method: 'GET', url, headers: headers(token, lang) });
let caller = 0;
const send = (method: 'POST' | 'PUT' | 'PATCH', url: string, payload: Record<string, unknown> | undefined, token?: string, lang?: 'en') =>
  app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.39.${Math.floor((caller += 1) / 250)}.${(caller % 250) + 1}`, headers: headers(token, lang) });

type Account = { token: string; id: number; name: string };
const NAMES = ['ناصر العلي', 'سالم القحطاني', 'فهد الدوسري', 'خالد المطيري', 'ماجد الشهري', 'تركي الحربي', 'بندر الزهراني', 'سعود الغامدي', 'نايف العتيبي', 'راشد السبيعي', 'مشعل العنزي', 'عادل الشمري'];
let serial = 0;
async function account(paid = false): Promise<Account> {
  serial += 1;
  const name = NAMES[(serial - 1) % NAMES.length] ?? 'ناصر العلي';
  const registered = await send('POST', '/api/auth/register', { name, country: 'sa', phone: `05583391${String(serial).padStart(2, '0')}`, email: `m341.a${serial}@gmail.com`, password: 'secret123', persona: 'investor', bio: 'حساب اختبار تجربة العضو.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const who = { token: verified.json().token as string, id: verified.json().me.id as number, name };
  // The mock makes every new account an admin; only the first one of this file stays one.
  if (serial > 1) {
    (hub as unknown as { contacts: Map<number, { role: string }> }).contacts.get(who.id)!.role = 'member';
    assert.equal((await get('/api/me?fresh=1', who.token)).json().me.isAdmin, false);
  }
  if (paid) await pay(who);
  return who;
}
/** An annual membership bought in the store, read at once (the account answer is cached for a minute). */
async function pay(who: Account): Promise<void> {
  await hub.call('activate_member', { contact_id: who.id, days: 365, reference: `GPA.339.${who.id}`, product: 'club_membership_annual', store: 'PLAY_STORE' });
  const me = await get('/api/me?fresh=1', who.token);
  assert.deepEqual([me.json().me.membership.status, me.json().me.membership.kind], ['active', 'annual'], me.body);
}

type Step = { key: string; title: string; hint: string; route: string; done: boolean };
type Card = { title: string; subtitle: string; progress: string; hide: string; done: number; total: number; steps: Step[] } | null;
const card = async (who: Account, lang?: 'en'): Promise<Card> => {
  const answer = await get('/api/journey/checklist', who.token, lang);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json().checklist as Card;
};
const doneKeys = (view: Card): string[] => (view?.steps ?? []).filter((step) => step.done).map((step) => step.key);

type Pending = { enabled: boolean; question: string; noteHint: string; send: string; skip: string; thanks: string; items: { subject: string; kind: string; kindLabel: string; title: string }[] };
const pending = async (who: Account, lang?: 'en'): Promise<Pending> => {
  const answer = await get('/api/journey/satisfaction', who.token, lang);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json() as Pending;
};
const subjects = async (who: Account): Promise<string[]> => (await pending(who)).items.map((item) => item.subject);
const rate = (who: Account, subject: string, score: number, note?: string, lang?: 'en') => send('POST', '/api/journey/satisfaction/answer', { subject, score, ...(note === undefined ? {} : { note }) }, who.token, lang);
const skip = (who: Account, subject: string) => send('POST', '/api/journey/satisfaction/dismiss', { subject }, who.token);

const day = (days: number) => riyadhDay(Date.now() + days * DAY_MS);
let admin: Account;
async function event(title = 'ملتقى الأعضاء الشهري'): Promise<string> {
  const created = await send('POST', '/api/admin/agenda', { title, date: day(6), time: '19:00', mode: 'hq', feeSar: 0, open: true }, admin.token);
  assert.equal(created.statusCode, 201, created.body);
  return created.json().event.id as string;
}
const book = async (id: string, who: Account) => assert.equal((await send('POST', `/api/agenda/${id}/register`, { attendance: 'hq' }, who.token)).statusCode, 201);
/** The event's day becomes `days` from today (a past day = the meetup is over). */
async function moveEvent(id: string, days: number): Promise<void> {
  const stored = (await kv.get<{ events: AgendaEvent[] }>(AGENDA_EVENTS_KEY))?.events ?? [];
  await kv.set(AGENDA_EVENTS_KEY, { events: stored.map((entry) => (entry.id === id ? { ...entry, date: day(days), dates: undefined } : entry)) });
}
/** The feature «went live» this many days ago: what ended since then may be asked about. */
async function liveSince(daysAgo: number): Promise<void> {
  const stored = (await kv.get<{ liveAt: string | null; records: unknown[] }>(SATISFACTION_KEY)) ?? { liveAt: null, records: [] };
  await kv.set(SATISFACTION_KEY, { ...stored, liveAt: new Date(Date.now() - daysAgo * DAY_MS).toISOString() });
}
/** A service request of this member in the ledger, as the app's service page records it. */
async function serviceRequest(who: Account, title: string, ref: string): Promise<string> {
  const id = randomUUID();
  const entries = (await kv.get<{ entries: LedgerEntry[] }>(LEDGER_KEY))?.entries ?? [];
  entries.push({ id, kind: 'service', contactId: who.id, name: who.name, phone: '', email: '', lang: 'ar', title, ref, rows: [], status: 'pending', createdAt: new Date().toISOString(), updatedAt: null, decidedBy: null, adminNote: null });
  await kv.set(LEDGER_KEY, { entries });
  return id;
}
const closeRequest = async (id: string, status = 'done') => assert.equal((await send('POST', `/api/admin/requests/${id}/status`, { status }, admin.token)).statusCode, 200);
const hasArabic = (value: unknown): boolean => /[؀-ۿ]/.test(JSON.stringify(value));

type Report = {
  config: JourneyConfig;
  checklist: { seen: number; open: number; completed: number; dismissed: number; steps: Record<string, number> };
  satisfaction: { total: number; average: number | null; dismissed: number; scores: number[]; groups: { group: string; kind: string; title: string; count: number; average: number; low: number }[]; low: { name: string; contactId: number; score: number; note: string; title: string }[] };
};
const report = async (): Promise<Report> => {
  const answer = await get('/api/admin/journey', admin.token);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json() as Report;
};

before(async () => {
  built = await buildApp({ config, kv, hub, fetchImpl: fetchStub, mailer: new LogMailer() });
  app = built.app;
  admin = await account();
});

after(async () => {
  await app.close();
});

test('m341 checklist: paid members only, every step ticked by the server from a real fact, gone when done', async () => {
  const unpaid = await account();
  assert.equal(await card(unpaid), null, 'a registered account that has not paid never sees the card');
  assert.equal((await get('/api/journey/checklist')).statusCode, 401);

  const member = await account(true);
  const first = await card(member);
  assert.ok(first, 'a paid member with steps left sees the card');
  assert.equal(first.title, 'أكمل تجربتك في النادي');
  assert.deepEqual(first.steps.map((step) => [step.key, step.route, step.done]), [
    ['profile', '/profile-edit', false],
    ['interests', '/news/interests', false],
    ['booking', '/agenda', false],
    ['advisor', '/advisor', false],
  ]);
  assert.deepEqual([first.done, first.total, first.progress], [0, 4, '0 من 4']);

  // Nothing the app sends can tick a step: there is no route for it, and a body on the read is not read.
  assert.equal((await send('POST', '/api/journey/checklist', { done: ['profile', 'interests', 'booking', 'advisor'] }, member.token)).statusCode, 404);
  assert.deepEqual(doneKeys(await card(member)), []);

  // 1) The profile: the six fields the app's completion meter counts.
  const profile = await send('PATCH', '/api/me', { name: member.name, persona: 'investor', jobTitle: 'مدير استثمار', company: 'شركة الاختبار', city: 'الرياض', website: 'https://example.com', bio: 'نبذة قصيرة عن العضو.', social: 'https://x.com/example' }, member.token);
  assert.equal(profile.statusCode, 200, profile.body);
  assert.deepEqual(doneKeys(await card(member)), ['profile']);

  // 2) The interests, saved through their own route.
  assert.equal((await send('PUT', '/api/me/interests', { keys: ['invest', 'tech'] }, member.token)).statusCode, 200);
  assert.deepEqual(doneKeys(await card(member)), ['profile', 'interests']);

  // 3) A booking: a confirmed seat at an event.
  const id = await event();
  await book(id, member);
  const third = await card(member);
  assert.deepEqual(doneKeys(third), ['profile', 'interests', 'booking']);
  assert.equal(third?.progress, '3 من 4');

  // 4) A message to the advisor: the route's own success is the fact.
  const said = await send('POST', '/api/advisor/message', { text: 'ما الفعاليات القادمة في النادي؟' }, member.token);
  assert.equal(said.statusCode, 200, said.body);
  for (let i = 0; i < 40 && (await kv.get<{ byContact: Record<string, { advisorAt?: string }> }>(CHECKLIST_KEY))?.byContact[String(member.id)]?.advisorAt === undefined; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(await card(member), null, 'every step done: the card leaves the home');

  const stats = (await report()).checklist;
  assert.deepEqual([stats.seen, stats.completed, stats.dismissed], [1, 1, 0]);
  assert.deepEqual(stats.steps, { profile: 1, interests: 1, booking: 1, advisor: 1 });
});

test('m341 checklist: interests picked at sign-up or in the gate (kept by the hub) tick the step without a second pick', async () => {
  const member = await account(true);
  assert.ok(!doneKeys(await card(member)).includes('interests'));
  // The completion gate's road: the labels go to the hub, nothing is saved through `/api/me/interests`.
  const gate = await send('PATCH', '/api/me', { interests: ['invest', 'tech'] }, member.token);
  assert.equal(gate.statusCode, 200, gate.body);
  assert.equal((await get('/api/interests', member.token)).json().saved, false, 'the saved prefs stay empty');
  assert.ok(doneKeys(await card(member)).includes('interests'), 'the step is done from the hub fact alone');
});

test('m341 checklist: hidden for good, gone after the window, and an old advisor conversation counts', async () => {
  const hider = await account(true);
  assert.ok(await card(hider));
  assert.equal((await send('POST', '/api/journey/checklist/dismiss', undefined, hider.token)).statusCode, 200);
  assert.equal(await card(hider), null);
  assert.equal(await card(hider), null, 'a hidden card never returns');

  // The window counts from the first time the server saw him as a paid member with the feature on.
  const late = await account(true);
  assert.ok(await card(late));
  const doc = (await kv.get<{ byContact: Record<string, { since: string }> }>(CHECKLIST_KEY)) ?? { byContact: {} };
  const row = doc.byContact[String(late.id)];
  assert.ok(row);
  row.since = new Date(Date.now() - 20 * DAY_MS).toISOString();
  await kv.set(CHECKLIST_KEY, doc);
  assert.ok(await card(late), 'day 20 of 21: still shown');
  row.since = new Date(Date.now() - 22 * DAY_MS).toISOString();
  await kv.set(CHECKLIST_KEY, doc);
  assert.equal(await card(late), null, 'day 22: the card has left');

  // A member who wrote to the advisor BEFORE he paid: his conversation at the hub is the fact.
  const talker = await account();
  assert.equal((await send('POST', '/api/advisor/message', { text: 'كيف أشترك في العضوية السنوية؟' }, talker.token)).statusCode, 200);
  await pay(talker);
  assert.deepEqual(doneKeys(await card(talker)), ['advisor']);

  const stats = (await report()).checklist;
  assert.equal(stats.dismissed, 1);
});

test('m341 checklist: the dashboard edits the words, the order and the switches; English members read English', async () => {
  const member = await account(true);
  const english = await card(member, 'en');
  assert.ok(english);
  assert.equal(english.title, 'Complete your club experience');
  assert.equal(hasArabic(english), false, 'no Arabic word reaches an English-mode member');

  const current = (await report()).config;
  assert.deepEqual(current, DEFAULT_JOURNEY);
  const steps = current.checklist.steps;
  const edited: JourneyConfig = {
    ...current,
    checklist: {
      ...current.checklist,
      title: { ar: 'خطواتك الأولى معنا', en: 'Your first steps with us' },
      steps: [{ ...steps[3]!, title: { ar: 'تحدّث مع المستشار', en: 'Talk to the advisor' } }, steps[0]!, { ...steps[1]!, on: false }, steps[2]!],
    },
  };
  assert.equal((await send('PUT', '/api/admin/journey/config', edited as unknown as Record<string, unknown>, member.token)).statusCode, 403, 'members cannot edit');
  assert.equal((await send('PUT', '/api/admin/journey/config', { checklist: { enabled: false } }, admin.token)).statusCode, 400, 'a partial document is refused, never a reset');
  const saved = await send('PUT', '/api/admin/journey/config', edited as unknown as Record<string, unknown>, admin.token);
  assert.equal(saved.statusCode, 200, saved.body);

  const after = await card(member);
  assert.ok(after);
  assert.equal(after.title, 'خطواتك الأولى معنا');
  assert.deepEqual(after.steps.map((step) => step.key), ['advisor', 'profile', 'booking'], 'the new order, without the step that was switched off');
  assert.equal(after.steps[0]?.title, 'تحدّث مع المستشار');
  assert.equal(after.total, 3);

  const off = await send('PUT', '/api/admin/journey/config', { ...edited, checklist: { ...edited.checklist, enabled: false } } as unknown as Record<string, unknown>, admin.token);
  assert.equal(off.statusCode, 200, off.body);
  assert.equal(await card(member), null, 'switched off from the dashboard');
  assert.equal((await send('PUT', '/api/admin/journey/config', DEFAULT_JOURNEY as unknown as Record<string, unknown>, admin.token)).statusCode, 200);
});

test('m341 satisfaction: one question per meetup, one answer, a 5 offers the store rating, never asked twice', async () => {
  const id = await event('ملتقى المستثمرين');
  const subject = `meetup:${id}`;
  const happy = await account();
  const quiet = await account();
  const outsider = await account();
  await book(id, happy);
  await book(id, quiet);

  assert.deepEqual(await subjects(happy), [], 'the meetup has not happened yet');
  await moveEvent(id, -1);
  assert.deepEqual(await subjects(happy), [], 'a meetup that ended before the feature went live is never asked about');
  await liveSince(3);

  const question = await pending(happy);
  assert.deepEqual(question.items, [{ subject, kind: 'meetup', kindLabel: 'لقاء', title: 'ملتقى المستثمرين' }]);
  assert.equal(question.question, 'كيف كانت تجربتك؟');
  assert.deepEqual(await subjects(outsider), [], 'no booking, no question');
  assert.equal((await rate(outsider, subject, 5)).statusCode, 404, 'nobody answers about a meetup he did not book');
  assert.equal((await rate(happy, subject, 6)).statusCode, 400);
  assert.equal((await rate(happy, subject, 0)).statusCode, 400);

  const pushesBefore = pushed.length;
  const first = await rate(happy, subject, 5);
  assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual(first.json().answer, { score: 5, note: '', thanks: 'شكرًا لك، رأيك يصل إلى الإدارة مباشرة.', storeReview: true });
  assert.deepEqual(await subjects(happy), [], 'answered: the question is gone');

  // A second tap changes nothing; the note is added once, with the tap or right after it.
  const again = await rate(happy, subject, 1);
  assert.deepEqual([again.json().answer.score, again.json().answer.storeReview], [5, false]);
  assert.equal((await rate(happy, subject, 5, 'تنظيم ممتاز')).json().answer.note, 'تنظيم ممتاز');
  assert.equal((await rate(happy, subject, 5, 'كلام آخر')).json().answer.note, 'تنظيم ممتاز');

  // A dismissal is final.
  assert.equal((await skip(quiet, subject)).statusCode, 200);
  assert.deepEqual(await subjects(quiet), []);
  assert.deepEqual([(await rate(quiet, subject, 4)).statusCode, (await rate(quiet, subject, 4)).json().error.code], [409, 'closed']);
  assert.deepEqual(await subjects(quiet), []);

  assert.equal(pushed.length, pushesBefore, 'the question and its answers send no notification');
  const results = (await report()).satisfaction;
  assert.deepEqual([results.total, results.average, results.dismissed], [1, 5, 1]);
  assert.deepEqual(results.groups.map((group) => [group.title, group.kind, group.count, group.average, group.low]), [['ملتقى المستثمرين', 'meetup', 1, 5, 0]]);
  assert.deepEqual(results.low, []);
});

test('m341 satisfaction: a request closed as done is asked about once; low answers reach the dashboard with the name', async () => {
  await liveSince(3);
  const member = await account();
  const other = await account();
  const open = await serviceRequest(member, 'تأسيس الشركات', 'company-setup');
  const refused = await serviceRequest(member, 'الاستشارات القانونية', 'legal');
  await closeRequest(refused, 'rejected');
  assert.deepEqual(await subjects(member), [], 'a request still open, or refused, is not asked about');

  await closeRequest(open);
  const subject = `service:service:${open}`;
  const question = await pending(member);
  assert.deepEqual(question.items, [{ subject, kind: 'service', kindLabel: 'خدمة', title: 'تأسيس الشركات' }]);
  assert.deepEqual(await subjects(other), [], 'another member is never asked about it');
  assert.equal((await rate(other, subject, 1)).statusCode, 404);

  const english = await pending(member, 'en');
  assert.equal(english.items.length, 1);
  assert.equal(hasArabic(english), false, 'no Arabic word reaches an English-mode member');

  const low = await rate(member, subject, 2, 'تأخر الرد على الطلب');
  assert.deepEqual([low.statusCode, low.json().answer.storeReview], [200, false]);
  assert.deepEqual(await subjects(member), []);

  // The same service asked for by a second member: the dashboard averages the two.
  const second = await serviceRequest(other, 'تأسيس الشركات', 'company-setup');
  await closeRequest(second);
  assert.equal((await rate(other, `service:service:${second}`, 5)).statusCode, 200);

  const results = (await report()).satisfaction;
  const group = results.groups.find((entry) => entry.title === 'تأسيس الشركات');
  assert.deepEqual([group?.kind, group?.count, group?.average, group?.low], ['service', 2, 3.5, 1]);
  assert.deepEqual(results.low.map((entry) => [entry.name, entry.contactId, entry.score, entry.note, entry.title]), [[member.name, member.id, 2, 'تأخر الرد على الطلب', 'تأسيس الشركات']]);

  // The results are the management's: a member reads none of it.
  assert.equal((await get('/api/admin/journey', member.token)).statusCode, 403);
  assert.equal(JSON.stringify((await pending(other)).items).includes(member.name), false);
});

test('m341 satisfaction: asked only inside the window, off from the dashboard, and closed together with M301', async () => {
  await liveSince(40);
  const member = await account();
  const stale = await serviceRequest(member, 'دراسة الجدوى', 'feasibility');
  await closeRequest(stale);
  assert.equal((await subjects(member)).length, 1);
  const entries = (await kv.get<{ entries: LedgerEntry[] }>(LEDGER_KEY))?.entries ?? [];
  await kv.set(LEDGER_KEY, { entries: entries.map((entry) => (entry.id === stale ? { ...entry, updatedAt: new Date(Date.now() - 15 * DAY_MS).toISOString() } : entry)) });
  assert.deepEqual(await subjects(member), [], 'closed 15 days ago: the 14 days have passed');
  assert.equal((await rate(member, `service:service:${stale}`, 4)).statusCode, 404);

  // Switched off: nothing is asked.
  const fresh = await serviceRequest(member, 'دراسة الجدوى', 'feasibility-2');
  await closeRequest(fresh);
  assert.equal((await subjects(member)).length, 1);
  assert.equal((await pending(member)).enabled, true);
  const off: JourneyConfig = { ...DEFAULT_JOURNEY, satisfaction: { ...DEFAULT_JOURNEY.satisfaction, enabled: false } };
  assert.equal((await send('PUT', '/api/admin/journey/config', off as unknown as Record<string, unknown>, admin.token)).statusCode, 200);
  assert.deepEqual(await subjects(member), []);
  assert.equal((await pending(member)).enabled, false, 'the app reads this switch: off keeps the M301 question on the event page');
  assert.equal((await send('PUT', '/api/admin/journey/config', DEFAULT_JOURNEY as unknown as Record<string, unknown>, admin.token)).statusCode, 200);

  // M301 (older builds): whoever answered its question about an event is not asked again here…
  const id = await event('لقاء رواد الأعمال');
  const subject = `meetup:${id}`;
  const older = await account();
  const newer = await account();
  await book(id, older);
  await book(id, newer);
  await moveEvent(id, -1);
  assert.deepEqual(await subjects(older), [subject]);
  const stored = (await kv.get<{ registrations: AgendaRegistration[] }>(AGENDA_REGISTRATIONS_KEY))?.registrations ?? [];
  await kv.set(AGENDA_REGISTRATIONS_KEY, { registrations: stored.map((row) => (row.eventId === id ? { ...row, attendedAt: new Date().toISOString(), askedAt: new Date().toISOString() } : row)) });
  const old = await send('POST', `/api/agenda/${id}/feedback`, { happy: true }, older.token);
  assert.equal(old.statusCode, 200, old.body);
  assert.deepEqual(await subjects(older), [], 'answered through M301: closed here too');

  // …and an answer given here closes M301's question for the same member.
  assert.equal((await rate(newer, subject, 2, 'القاعة كانت مزدحمة')).statusCode, 200);
  const answers = (await kv.get<{ answers: { eventId: string; contactId: number; happy: boolean; text: string | null }[] }>(AGENDA_FEEDBACK_KEY))?.answers ?? [];
  assert.deepEqual(answers.filter((answer) => answer.eventId === id && answer.contactId === newer.id).map((answer) => [answer.happy, answer.text]), [[false, 'القاعة كانت مزدحمة']]);
  const seen = await get(`/api/agenda/${id}`, newer.token);
  assert.equal(seen.json().event.feedback, null, 'the older build no longer shows its question');
});
