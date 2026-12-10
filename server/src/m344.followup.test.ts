import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { ASK_AFTER_MS, OPEN_FOR_MS, UNLOCK_FOLLOWUP_KEY, UnlockFollowUpService } from './projectsBank/unlockFollowUp.js';
import type { PublicProject } from './projectsBank/types.js';
import { DAY_MS, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M344 «هل تواصلت مع صاحب المشروع؟»: a week after a member unlocks a project FROM THE APP he is asked once — a card
// in the app and one notification — and the dashboard reads the totals. Only unlocks made from the day the feature
// went live are asked about, one question a day per member, nothing at night (Riyadh). The feed is a fixture served
// to the server's own fetch; Expo is a stub; time is the `now` handed to the tick — nothing here sleeps.
const FEED_URL = 'https://feed.m344.test/pb/v1/projects';
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PB_FEED_URL: FEED_URL, PB_FEED_KEY: 'm344-feed-key-not-a-real-one' });

// What must never ride on a question, its notification or the dashboard's totals: the founder's contact and the deck.
const SECRETS = ['966500003441', 'founder344@secret-mail.test', 'secret-site-344.test', 'secret-deck-344.pdf'];
type Raw = Record<string, unknown>;
const raw = (id: number, title: string): Raw => ({
  id,
  title,
  content: `<p>${title}: مشروع يقدّم خدمة واضحة لعملائه في السوق السعودي، وله نموذج عمل موصوف.</p>`,
  sector: 'التقنية',
  project_stage: 'فكرة',
  golden: false,
  has_pitch_deck: true,
  whatsapp: SECRETS[0],
  email: SECRETS[1],
  website: `https://${SECRETS[2]}/home`,
  pitch_deck: `https://${SECRETS[2]}/${SECRETS[3]}`,
  modified: '2026-11-01T10:00:00',
});
const CLINICS = 3441;
const FARM = 3442;
const HOMES = 3443;
const OLD = 3444;
const GONE = 3445;
const feed = new Map<number, Raw>([
  [CLINICS, raw(CLINICS, 'منصة حجوزات العيادات')],
  [FARM, raw(FARM, 'مزرعة الخضار العضوية')],
  [HOMES, raw(HOMES, 'مساكن الواحة')],
  [OLD, raw(OLD, 'متجر القهوة المختصة')],
  [GONE, raw(GONE, 'تطبيق توصيل الطرود')],
]);

type Pushed = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: Pushed[] = [];
const pushStub: typeof fetch = async (input, init) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(input) !== 'https://exp.host/--/api/v2/push/send') return json({});
  const messages = JSON.parse(String(init?.body)) as Pushed[];
  pushed.push(...messages);
  return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
};
const realFetch = globalThis.fetch;

const kv = new MemoryKV();
const hub = new MockHubClient();
let built: BuiltApp;
let app: BuiltApp['app'];
/** Every answer of the follow-up routes, checked for the markers at the end. */
const answers: string[] = [];

let caller = 0;
async function call(method: 'GET' | 'POST', url: string, token?: string, payload?: Record<string, unknown>, lang = 'ar') {
  caller += 1;
  const response = await app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.44.0.${(caller % 250) + 1}`, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-app-lang': lang } });
  if (url.includes('followup')) answers.push(response.body);
  return response;
}

type Account = { token: string; id: number; device: string };
let serial = 0;
async function signUp(name: string, paid: boolean, lang = 'ar'): Promise<Account> {
  serial += 1;
  const registered = await call('POST', '/api/auth/register', undefined, { name, country: 'sa', phone: `05583441${String(serial).padStart(2, '0')}`, email: `m344.a${serial}@gmail.com`, password: 'secret123', persona: 'investor', bio: 'حساب اختبار متابعة ما بعد الفتح.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', undefined, { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const account = { token: verified.json().token as string, id: verified.json().me.id as number, device: `ExponentPushToken[m344-account-${serial}]` };
  // The mock makes every new account an admin; only the first one of this file stays one.
  if (serial > 1) (hub as unknown as { contacts: Map<number, { role: string }> }).contacts.get(account.id)!.role = 'member';
  if (paid) await hub.call('activate_member', { contact_id: account.id, days: 365, reference: `GPA.344.${account.id}`, product: 'club_membership_annual', store: 'PLAY_STORE' });
  assert.equal((await call('GET', '/api/me?fresh=1', account.token)).statusCode, 200);
  assert.equal((await call('POST', '/api/push/tokens', account.token, { token: account.device, platform: 'android' }, lang)).statusCode, 200);
  return account;
}

/** A Riyadh wall-clock moment some days ahead. */
const at = (days: number, time: string) => Date.parse(`${riyadhDay(Date.now() + days * DAY_MS)}T${time}:00+03:00`);
const to = (account: Account, from = 0) => pushed.slice(from).filter((message) => message.to === account.device);
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
async function unlock(who: Account, id: number) {
  const opened = await call('POST', `/api/projects/${id}/unlock`, who.token, {});
  assert.equal(opened.statusCode, 200, opened.body);
  await settle();
  return opened.json() as { already: boolean };
}
type Item = { projectId: number; title: string; askedAt: string };
const pending = async (who: Account, lang = 'ar'): Promise<Item[]> => {
  const answer = await call('GET', '/api/projects/followups', who.token, undefined, lang);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json().items as Item[];
};
const tap = (who: Account | null, id: number, answer: string) => call('POST', `/api/projects/${id}/followup`, who?.token, { answer });
const run = async (now: number) => {
  const result = await built.unlockFollowUp.run(now);
  assert.ok(result, 'the follow-up run finished');
  return result;
};

let admin: Account;
let member: Account;
let english: Account;
let other: Account;

before(async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(FEED_URL)) return new Response(JSON.stringify({ projects: [...feed.values()] }), { status: 200, headers: { 'content-type': 'application/json' } });
    return realFetch(input, init);
  }) as typeof fetch;
  built = await buildApp({ config, kv, hub, fetchImpl: pushStub });
  app = built.app;
  await built.projects.refresh();
  admin = await signUp('ناصر العلي', false);
  member = await signUp('سالم القحطاني', true);
  english = await signUp('Omar Haddad', true, 'en');
  other = await signUp('فهد الدوسري', true);
});

after(async () => {
  await app.close();
  globalThis.fetch = realFetch;
});

test('m344: nothing is asked before a week, nothing at night; then ONE card and ONE notification open the project', async () => {
  assert.equal((await call('GET', '/api/projects/followups')).statusCode, 401);
  assert.deepEqual(await pending(member), []);
  assert.equal((await unlock(member, CLINICS)).already, false);
  // Opening the same project again is no second unlock and no second question.
  assert.equal((await unlock(member, CLINICS)).already, true);
  const stored = (await kv.get<{ liveAt: string; records: { contactId: number; projectId: number; askedAt: string | null }[] }>(UNLOCK_FOLLOWUP_KEY))!;
  assert.deepEqual(stored.records.map((record) => [record.contactId, record.projectId, record.askedAt]), [[member.id, CLINICS, null]]);
  assert.ok(stored.liveAt);

  const from = pushed.length;
  // Six days later, mid-morning: too early.
  assert.deepEqual(await run(at(6, '10:00')), { held: false, asked: 0, dropped: 0 });
  assert.deepEqual(await pending(member), []);
  // A week and a bit later but at night in Riyadh: the question waits, card and notification together.
  assert.deepEqual(await run(at(8, '23:30')), { held: true, asked: 0, dropped: 0 });
  assert.deepEqual(await run(at(9, '03:00')), { held: true, asked: 0, dropped: 0 });
  assert.equal(to(member, from).length, 0);
  // Morning: asked once.
  const morning = at(9, '09:00');
  assert.deepEqual(await run(morning), { held: false, asked: 1, dropped: 0 });
  const sent = to(member, from);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.title, 'هل تواصلت مع صاحب المشروع؟');
  assert.ok(sent[0]!.body.includes('منصة حجوزات العيادات'));
  assert.deepEqual([sent[0]!.data.type, sent[0]!.data.reason, sent[0]!.data.projectId, sent[0]!.data.screen], ['project', 'unlock-followup', String(CLINICS), `/project/${CLINICS}`]);
  // Later ticks never ask again.
  assert.deepEqual(await run(at(9, '12:00')), { held: false, asked: 0, dropped: 0 });
  assert.deepEqual(await run(at(10, '12:00')), { held: false, asked: 0, dropped: 0 });
  assert.equal(to(member, from).length, 1);
  // Nobody else heard anything, and nobody else has a card.
  assert.equal(pushed.length - from, 1);
  assert.deepEqual(await pending(other), []);

  // The card is his. (The service is asked with the tick's own clock: the route reads the real one, a week early.)
  const mine = await built.unlockFollowUp.pending(member.id, 'ar', morning + 60_000);
  assert.deepEqual(mine.map((item) => [item.projectId, item.title]), [[CLINICS, 'منصة حجوزات العيادات']]);
  assert.deepEqual((await pending(member)).map((item) => item.projectId), [CLINICS]);
});

test('m344: one tap answers for good; a guest, another member and a wrong word are refused', async () => {
  assert.equal((await tap(null, CLINICS, 'yes')).statusCode, 401);
  assert.equal((await tap(member, CLINICS, 'maybe')).statusCode, 400);
  // Another member has no question about this project, and one who never unlocked it learns nothing from asking.
  const stranger = await tap(other, CLINICS, 'yes');
  assert.equal(stranger.statusCode, 404);
  assert.equal((await tap(member, FARM, 'yes')).statusCode, 404, 'no question about a project he did not unlock');

  const yes = await tap(member, CLINICS, 'yes');
  assert.equal(yes.statusCode, 200, yes.body);
  assert.deepEqual(yes.json(), { ok: true, answer: 'yes' });
  assert.deepEqual(await pending(member), []);
  // A second tap changes nothing and reads the first answer back.
  assert.deepEqual((await tap(member, CLINICS, 'no')).json(), { ok: true, answer: 'yes' });
  const report = await built.unlockFollowUp.report();
  assert.deepEqual([report.unlocks, report.asked, report.yes, report.notYet, report.no, report.waiting, report.unanswered], [1, 1, 1, 0, 0, 0, 0]);
});

test('m344: two unlocks of one day are asked on two days; an English app reads English', async () => {
  await unlock(english, FARM);
  await unlock(english, HOMES);
  const from = pushed.length;
  const first = at(20, '11:00');
  assert.deepEqual(await run(first), { held: false, asked: 1, dropped: 0 });
  assert.deepEqual(await run(at(20, '15:00')), { held: false, asked: 0, dropped: 0 }, 'one question a day per member');
  assert.deepEqual(await run(at(21, '11:00')), { held: false, asked: 1, dropped: 0 });
  const sent = to(english, from);
  assert.deepEqual(sent.map((message) => message.data.projectId), [String(FARM), String(HOMES)]);
  for (const message of sent) {
    assert.equal(message.title, 'Did you reach the project owner?');
    assert.ok(!/[؀-ۿ]/.test(message.title + message.body.split('\n').slice(1).join(' ')), 'the English sentence carries no Arabic');
  }
  assert.equal(pushed.length - from, 2);
  assert.equal((await tap(english, FARM, 'not_yet')).json().answer, 'not_yet');
  assert.equal((await tap(english, HOMES, 'no')).json().answer, 'no');
});

test('m344: an unlock made before the feature is never asked about; a project that left the bank is dropped quietly', async () => {
  // The Projects Bank knows this unlock, the server holds no note of it — what an unlock made before the deploy is.
  await unlock(other, OLD);
  const doc = (await kv.get<{ liveAt: string; records: { contactId: number; projectId: number }[] }>(UNLOCK_FOLLOWUP_KEY))!;
  await kv.set(UNLOCK_FOLLOWUP_KEY, { ...doc, records: doc.records.filter((record) => !(record.contactId === other.id && record.projectId === OLD)) });
  // He opens it again (already his): still no note.
  assert.equal((await unlock(other, OLD)).already, true);
  await unlock(other, GONE);
  feed.delete(GONE);
  await built.projects.refresh();
  const from = pushed.length;
  assert.deepEqual(await run(at(40, '10:00')), { held: false, asked: 0, dropped: 1 });
  assert.deepEqual(await run(at(41, '10:00')), { held: false, asked: 0, dropped: 0 });
  assert.equal(pushed.length, from);
  assert.deepEqual(await built.unlockFollowUp.pending(other.id, 'ar', at(41, '10:00')), []);
  assert.equal((await tap(other, OLD, 'yes')).statusCode, 404);
});

test('m344: the dashboard reads totals and the count per project — admins only, no account named, no founder data', async () => {
  assert.equal((await call('GET', '/api/admin/projects/followup')).statusCode, 401);
  assert.equal((await call('GET', '/api/admin/projects/followup', member.token)).statusCode, 403);
  const answer = await call('GET', '/api/admin/projects/followup', admin.token);
  assert.equal(answer.statusCode, 200, answer.body);
  const report = answer.json() as { liveAt: string; unlocks: number; asked: number; yes: number; notYet: number; no: number; waiting: number; unanswered: number; projects: { projectId: number; title: string; asked: number; yes: number; notYet: number; no: number }[] };
  // CLINICS yes, FARM not yet, HOMES no; GONE was noted and never asked; OLD was never noted.
  assert.deepEqual([report.unlocks, report.asked, report.yes, report.notYet, report.no, report.waiting, report.unanswered], [4, 3, 1, 1, 1, 0, 0]);
  assert.deepEqual(report.projects.map((row) => [row.projectId, row.asked, row.yes, row.notYet, row.no]), [[CLINICS, 1, 1, 0, 0], [FARM, 1, 0, 1, 0], [HOMES, 1, 0, 0, 1]]);
  assert.equal(report.projects[0]!.title, 'منصة حجوزات العيادات');
  assert.ok(!/contactId|"name"|phone/.test(answer.body), 'the totals name no account');
  // The project list of the dashboard still answers under its own path (the new static path did not shadow it).
  assert.notEqual((await call('GET', `/api/admin/projects/${CLINICS}/brief`, admin.token)).statusCode, 404);
});

test('m344: a card closes unanswered after its time; a deleted account leaves its answer in the totals and nothing else', async () => {
  const stub: PublicProject[] = [{ id: 7, title: 'مشروع الاختبار' } as PublicProject];
  const sent: number[] = [];
  const service = new UnlockFollowUpService({
    kv: new MemoryKV(),
    log: { info() {}, warn() {}, error() {} } as never,
    projects: { all: () => stub, get: (id) => stub.find((project) => project.id === id) ?? null },
    push: { sendTo: async (contactId) => (sent.push(contactId), { sent: 1, failed: 0, dropped: 0 }) },
  });
  const start = at(0, '10:00');
  await service.noteUnlock(1, 7, start);
  await service.noteUnlock(2, 7, start);
  await service.noteUnlock(2, 7, start + 1000);
  const asked = start + ASK_AFTER_MS + 60_000;
  assert.deepEqual(await service.run(asked), { held: false, asked: 2, dropped: 0 });
  assert.deepEqual(sent, [1, 2]);
  assert.equal(await service.answer(1, 7, 'yes', asked + 1000), 'yes');
  // Member 2 never answers: the card is there for its time, then gone, and a late tap is refused.
  assert.equal((await service.pending(2, 'ar', asked + OPEN_FOR_MS - 1000)).length, 1);
  assert.deepEqual(await service.pending(2, 'ar', asked + OPEN_FOR_MS + 1000), []);
  await assert.rejects(service.answer(2, 7, 'yes', asked + OPEN_FOR_MS + 1000), /لا يوجد سؤال مفتوح/);
  const closed = await service.report(asked + OPEN_FOR_MS + 1000);
  assert.deepEqual([closed.asked, closed.yes, closed.waiting, closed.unanswered], [2, 1, 0, 1]);

  await service.forgetContact(1);
  await service.forgetContact(2);
  assert.deepEqual(await service.pending(1, 'ar', asked + 2000), []);
  const kept = await service.report(asked + 2000);
  assert.deepEqual([kept.unlocks, kept.asked, kept.yes], [1, 1, 1], 'the yes still counts, the open question of the other account is gone');
  await assert.rejects(service.answer(1, 7, 'no', asked + 3000), /لا يوجد سؤال مفتوح/);
});

test('m344: no question, notification or total carries the founder contact or the deck', () => {
  const everything = [...answers, ...pushed.map((message) => JSON.stringify(message))].join('\n');
  for (const secret of SECRETS) assert.ok(!everything.includes(secret), `leaked: ${secret}`);
});
