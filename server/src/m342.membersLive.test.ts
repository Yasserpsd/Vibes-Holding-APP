import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { facetCounts, VIEW_PERSONAS, VIEW_STATES } from './dashboard/service.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubAccount } from './hub/types.js';
import { riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';
import { countSkips, planNotices } from './whatsapp/audience.js';
import { WhatsappClient } from './whatsapp/client.js';
import { metaCode, refusalOf } from './whatsapp/reasons.js';
import { WhatsappService } from './whatsapp/service.js';
import { BROADCAST_CAP, planAudience, remindAudience, type RemindDeps } from './whatsapp/tell.js';

// M342 (owner, 2026-12-08): the members page counts every chip for the selection held now; before a send the
// dashboard shows whom each channel really reaches — the senders' own plan, counted; after it, why the rest got nothing.

const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', WHATSAPP_TOKEN: 'test-token-not-a-real-one-342', WHATSAPP_PHONE_ID: '100342', WHATSAPP_WABA_ID: '200342' });

/** Every message handed to Meta, accepted or refused; `refuse` holds Meta's answer for a number it turns down. */
const attempts: string[] = [];
const refuse = new Map<string, string>();
const pushedTo: string[] = [];
const fetchStub: typeof fetch = async (input, init) => {
  const url = String(input);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (url === 'https://exp.host/--/api/v2/push/send') {
    const messages = JSON.parse(String(init?.body)) as { to: string; data: { type: string } }[];
    pushedTo.push(...messages.filter((message) => message.data.type === 'post').map((message) => message.to));
    return json({ data: messages.map(() => ({ status: 'ok', id: 'ticket' })) });
  }
  if (!url.startsWith('https://graph.facebook.com/')) return json({});
  if (url.includes('/message_templates')) {
    const name = new URL(url).searchParams.get('name') ?? '';
    if (/^club_(account_inbox|inbox_alert)/.test(name)) return json({ data: [] });
    return json({ data: ['ar', 'en'].map((language) => ({ name, language, status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: '{{1}}' }] })) });
  }
  const message = JSON.parse(String(init?.body ?? '{}')) as { to: string };
  attempts.push(message.to);
  const refusal = refuse.get(message.to);
  if (refusal) return json({ error: { message: refusal, code: 131026 } }, 400);
  return json({ messages: [{ id: `wamid.${attempts.length}` }] });
};

const hub = new MockHubClient();
const contacts = (hub as unknown as { contacts: Map<number, { role: string; phone: string; phoneNorm: string }> }).contacts;
let app: Awaited<ReturnType<typeof buildApp>>['app'];
let adminToken = '';
let caller = 0;
type User = { token: string; id: number; phone: string };
const users = {} as Record<'paid' | 'investor' | 'neutral' | 'noPhone' | 'twin' | 'refused', User>;

const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>, token?: string) => {
  caller += 1;
  return app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.42.1.${(caller % 250) + 1}`, headers: token ? { authorization: `Bearer ${token}` } : {} });
};

let phone = 8534200;
async function signUp(email: string, name: string, persona: 'neutral' | 'investor', admin = false): Promise<User> {
  phone += 1;
  const registered = await call('POST', '/api/auth/register', { name, country: 'sa', phone: `055${phone}`, email, password: 'secret123', persona, bio: 'حساب لاختبار أرقام صفحة الأعضاء.' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  const user = { token: verified.json().token as string, id: verified.json().me.id as number, phone: `96655${phone}` };
  if (!admin) {
    contacts.get(user.id)!.role = 'member';
    await call('GET', '/api/me?fresh=1', undefined, user.token);
  }
  return user;
}

/** The background sends are done when no new message was handed to Meta for a moment. */
async function settled(): Promise<void> {
  for (let quiet = 0, last = -1; quiet < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 60));
    quiet = attempts.length === last ? quiet + 1 : 0;
    last = attempts.length;
  }
}

const NEUTRAL_UNPAID = { type: 'persona', persona: 'neutral', paid: 'unpaid' };
type Channels = {
  audience: number | null;
  inbox: { reach: number | null; opened: number | null };
  whatsapp: { state: string; send: number | null; skipped: { reason: string; count: number }[]; doubtful: number; hold: string | null };
  push: { accounts: number; devices: number; skipped: { reason: string; count: number }[] };
  email: { fallback: number; none: number } | null;
};
const reach = async (audience: Record<string, unknown>): Promise<Channels> => {
  const answer = await call('POST', '/api/admin/posts/reach', { audience }, adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  return answer.json().channels as Channels;
};

before(async () => {
  // M347: a first publish at night keeps its WhatsApp notice for 08:00. This file is about the day, whenever it runs.
  mock.timers.enable({ apis: ['Date'], now: Date.parse(`${riyadhDay(Date.now())}T12:00:00+03:00`) });
  const built = await buildApp({ config, kv: new MemoryKV(), hub, fetchImpl: fetchStub });
  app = built.app;
  adminToken = (await signUp('m342.admin@gmail.com', 'ناصر العلي', 'investor', true)).token;
  users.paid = await signUp('m342.paid@gmail.com', 'سالم القحطاني', 'investor');
  users.investor = await signUp('m342.investor@gmail.com', 'فهد الدوسري', 'investor');
  users.neutral = await signUp('m342.neutral@gmail.com', 'خالد الحربي', 'neutral');
  users.noPhone = await signUp('m342.nophone@gmail.com', 'ماجد العمري', 'neutral');
  users.twin = await signUp('m342.twin@gmail.com', 'سعد الشهري', 'neutral');
  users.refused = await signUp('m342.refused@gmail.com', 'تركي المطيري', 'neutral');
  assert.equal((await call('POST', `/api/admin/accounts/${users.paid.id}/grant`, { action: 'activate', days: 30, note: 'اختبار', confirm: true }, adminToken)).statusCode, 200);
  // One account lost its number, one holds the number of another account, and Meta refuses one number.
  Object.assign(contacts.get(users.noPhone.id)!, { phone: '', phoneNorm: '' });
  Object.assign(contacts.get(users.twin.id)!, { phone: contacts.get(users.neutral.id)!.phone, phoneNorm: contacts.get(users.neutral.id)!.phoneNorm });
  refuse.set(users.refused.phone, '(#131026) Message undeliverable');
  // Two of the neutral accounts hold a device; one of the two turned the management's notifications off.
  for (const user of [users.neutral, users.twin]) assert.equal((await call('POST', '/api/push/tokens', { token: `ExponentPushToken[m342-device-of-${user.id}]`, platform: 'ios' }, user.token)).statusCode, 200);
  assert.equal((await call('PUT', '/api/push/prefs', { kinds: { management: false } }, users.twin.token)).statusCode, 200);
  await settled();
  attempts.length = 0;
});

after(async () => {
  await app.close();
  mock.timers.reset();
});

// ---------- 1. the chips ----------

const account = (id: number, extra: Partial<HubAccount>): HubAccount =>
  ({ id, name: `حساب ${id}`, email: '', phone: '', state: 'unpaid', role: 'member', persona: 'neutral', never_expires: 0, member_left: null, member_end: '', ...extra }) as HubAccount;

test('M342: every chip counts the selection the other rows hold, and the headline is their meeting point', () => {
  const accounts = [
    account(1, { persona: 'neutral', state: 'unpaid', phone_verified: 1 }),
    account(2, { persona: 'neutral', state: 'unpaid', phone_verified: 0 }),
    account(3, { persona: 'neutral', state: 'member', member_left: 5, phone_verified: 1 }),
    account(4, { persona: 'investor', state: 'unpaid', phone_verified: 1 }),
    account(5, { persona: 'investor', state: 'member', honorary: 1, never_expires: 1, phone_verified: 1 }),
    account(6, { persona: 'investor', state: 'member', partner: 1, member_left: 200, phone_verified: 1 }),
    account(7, { persona: 'entrepreneur', state: 'expired', phone_verified: 0 }),
    account(8, { persona: 'neutral', state: 'unpaid', role: 'admin', phone_verified: 1 }),
    account(9, { persona: 'neutral', state: 'pending' }),
    account(10, { persona: '', state: 'lead' }),
  ];
  const open = facetCounts(accounts, { state: 'all', persona: 'all', wa: 'all', ends: 'all' });
  // A sign-up still typing its code is no account; a lead is on no list but its own; an honorary member neither (M361e).
  assert.equal(open.total, 7);
  assert.deepEqual(open.state, { all: 7, registered: 7, member: 1, honorary: 1, unpaid: 4, expired: 1, publisher: 0, admin: 1, lead: 1 });
  assert.deepEqual(open.persona, { all: 7, neutral: 4, entrepreneur: 1, investor: 2, partners: 1 });
  assert.deepEqual(open.wa, { yes: 5, no: 2 });
  // «عضوية شرفية» chosen: the honorary member is there, under his category too.
  assert.equal(facetCounts(accounts, { state: 'honorary', persona: 'investor', wa: 'all', ends: 'all' }).total, 1);
  assert.deepEqual(open.ends, { all: 7, 7: 1, 30: 1 });

  // «محايد» chosen: «لم يدفع» now says how many NEUTRAL accounts did not pay; the category row keeps its own numbers.
  const neutral = facetCounts(accounts, { state: 'all', persona: 'neutral', wa: 'all', ends: 'all' });
  assert.equal(neutral.total, 4);
  assert.equal(neutral.state.unpaid, 3);
  assert.equal(neutral.state.member, 1);
  assert.equal(neutral.state.lead, 0);
  assert.deepEqual(neutral.persona, open.persona);

  // «محايد» + «لم يدفع»: the headline is 3, the category row is counted among the unpaid, WhatsApp among both.
  const both = facetCounts(accounts, { state: 'unpaid', persona: 'neutral', wa: 'all', ends: 'all' });
  assert.equal(both.total, 3);
  assert.deepEqual(both.persona, { all: 4, neutral: 3, entrepreneur: 0, investor: 1, partners: 0 });
  assert.deepEqual(both.wa, { yes: 2, no: 1 });
  assert.equal(facetCounts(accounts, { state: 'unpaid', persona: 'neutral', wa: 'no', ends: 'all' }).total, 1);

  // An older hub says nothing of WhatsApp: no numbers rather than zeros.
  assert.equal(facetCounts([account(1, {})], { state: 'all', persona: 'all', wa: 'all', ends: 'all' }).wa, null);
});

test('M342: a chip shows exactly the number of accounts its list opens with', async () => {
  const total = async (state: string, persona: string): Promise<number> => {
    const answer = await call('GET', `/api/admin/accounts?state=${state}&persona=${persona}&per_page=100`, undefined, adminToken);
    assert.equal(answer.statusCode, 200, answer.body);
    return answer.json().total as number;
  };
  for (const view of [{ state: 'unpaid', persona: 'neutral' }, { state: 'all', persona: 'investor' }, { state: 'member', persona: 'all' }]) {
    const answer = await call('GET', `/api/admin/accounts/facets?state=${view.state}&persona=${view.persona}`, undefined, adminToken);
    assert.equal(answer.statusCode, 200, answer.body);
    const facets = answer.json() as { total: number; state: Record<string, number>; persona: Record<string, number> };
    assert.equal(facets.total, await total(view.state, view.persona), JSON.stringify(view));
    for (const state of VIEW_STATES) assert.equal(facets.state[state], await total(state, view.persona), `${state} under ${view.persona}`);
    for (const persona of VIEW_PERSONAS) assert.equal(facets.persona[persona], await total(view.state, persona), `${persona} under ${view.state}`);
  }
  // The four neutral accounts that did not pay: خالد, the one without a number, the twin, and the one Meta refuses.
  assert.equal((await call('GET', '/api/admin/accounts/facets?state=unpaid&persona=neutral', undefined, adminToken)).json().total, 4);
});

// ---------- 2. the audience before a send ----------

test('M342: the plan names one reason for every account a notice does not leave to', () => {
  const people = [
    { id: 1, phone: '0500000001' },
    { id: 2, phone: '' },
    { id: 3, phone: '12345' },
    { id: 4, phone: '0500000001' },
    { id: 5, phone: '0500000005' },
    { id: 6, phone: '0500000006' },
    { id: 7, phone: '0500000007' },
    { id: 8, phone: '0500000008' },
  ];
  const first = planNotices(people, { dedupe: true, cap: 3 });
  assert.deepEqual(first.send.map((target) => target.phone), ['966500000001', '966500000005', '966500000006']);
  assert.deepEqual(first.skipped.map(({ person, reason }) => [person.id, reason]), [[2, 'no_phone'], [3, 'bad_phone'], [4, 'same_phone'], [7, 'over_cap'], [8, 'over_cap']]);
  // A reminder: 5 opened the message, 6 was told today, and the number of 7 heard another notice today.
  const again = planNotices(people, { dedupe: true, cap: 100, done: new Set([5]), told: { accounts: new Set([6]), phones: new Set(['966500000007']) } });
  assert.deepEqual(again.send.map((target) => target.person.id), [1, 8]);
  assert.deepEqual(countSkips(again.skipped), [{ reason: 'opened', count: 1 }, { reason: 'no_phone', count: 1 }, { reason: 'bad_phone', count: 1 }, { reason: 'told_today', count: 2 }, { reason: 'same_phone', count: 1 }]);
  // Named members are judged one by one: the same number twice is two notices, as they were always sent.
  assert.equal(planNotices(people, { dedupe: false, cap: Number.POSITIVE_INFINITY }).send.length, 6);
  assert.equal(BROADCAST_CAP, 1500);
});

test('M342: the reminder sends to exactly the accounts its plan named', async () => {
  const row = (id: number, phone: string, extra: object = {}) => ({ id, name: 'ماجد العمري', phone, state: 'unpaid', persona: 'neutral', honorary: 0, ...extra });
  const rows = [row(1, '0500000001'), row(2, '0500000002'), row(3, ''), row(4, '0500000002'), row(5, '0500000005'), row(6, '0500000006'), row(7, '0500000007', { honorary: 1 }), row(8, '0500000008', { persona: 'investor' })];
  const told: string[] = [];
  const deps = {
    hub: { mode: 'mock' as const, call: async () => ({ ok: true as const, items: rows, total: rows.length, page: 1, per_page: 100, counts: {} }) },
    push: { langOf: async () => null },
    whatsapp: {
      enabled: true,
      toldToday: async () => ({ accounts: new Set([5]), phones: new Set<string>() }),
      sendNotice: async (_kind: string, input: { phone: string }) => (told.push(input.phone), { channel: 'whatsapp' as const }),
    },
  } as unknown as RemindDeps;
  const input = { uuid: 'admin-uuid', persona: 'neutral', paid: 'unpaid' as const, members: [], done: new Set([6]), ref: 'post:p1', now: Date.parse('2026-12-08T09:00:00Z') };
  const plan = await planAudience(deps, { ...input, mode: 'remind' });
  // Six neutral accounts that did not pay (7 is honorary, 8 an investor): two hear it, four have their reason.
  assert.equal(plan.audience.length, 6);
  assert.deepEqual(countSkips(plan.skipped), [{ reason: 'opened', count: 1 }, { reason: 'no_phone', count: 1 }, { reason: 'told_today', count: 1 }, { reason: 'same_phone', count: 1 }]);
  const out = await remindAudience(deps, input);
  assert.deepEqual(told, plan.send.map((target) => target.raw));
  assert.deepEqual(out, { sent: plan.send.length, skipped: rows.length - plan.send.length });
  // At night the same plan stands, and nothing leaves.
  told.length = 0;
  assert.deepEqual(await remindAudience(deps, { ...input, now: Date.parse('2026-12-08T20:00:00Z') }), { sent: 0, skipped: 0 });
  assert.equal(told.length, 0);
});

let postId = '';

test('M342: the figures shown before a send are the send — every channel, with the reason for each account left out', async () => {
  const shown = await reach(NEUTRAL_UNPAID);
  // Four neutral accounts did not pay (the admin is an investor).
  assert.equal(shown.audience, 4);
  assert.deepEqual(shown.inbox, { reach: 4, opened: null });
  // WhatsApp: خالد and the number Meta will refuse are tried; one account has no number, one shares خالد's.
  assert.equal(shown.whatsapp.state, 'ready');
  assert.equal(shown.whatsapp.send, 2);
  assert.deepEqual(shown.whatsapp.skipped, [{ reason: 'no_phone', count: 1 }, { reason: 'same_phone', count: 1 }]);
  assert.equal(shown.whatsapp.doubtful, 0);
  assert.equal(shown.whatsapp.hold, null);
  // The notification: one device hears it, one account silenced the management's notifications, two hold no device.
  assert.deepEqual(shown.push, { accounts: 1, devices: 1, skipped: [{ reason: 'silenced', count: 1 }, { reason: 'no_device', count: 2 }] });
  // E-mail only stands in for a notice WhatsApp kept holding: both accounts it leaves to hold an address.
  assert.deepEqual(shown.email, { fallback: 2, none: 0 });

  attempts.length = 0;
  pushedTo.length = 0;
  const created = await call('POST', '/api/admin/posts', { title: 'لمن لم يدفع من المحايدين', body: 'نص الرسالة.', status: 'published', audience: NEUTRAL_UNPAID }, adminToken);
  assert.equal(created.statusCode, 201, created.body);
  postId = created.json().post.id as string;
  await settled();
  assert.equal(attempts.length, shown.whatsapp.send);
  assert.deepEqual([...attempts].sort(), [users.neutral.phone, users.refused.phone].sort());
  assert.equal(pushedTo.length, shown.push.devices);
  assert.deepEqual(pushedTo, [`ExponentPushToken[m342-device-of-${users.neutral.id}]`]);

  // M347: the next count knows what Meta answered — the number that is not on WhatsApp is left out and named, not tried again.
  const next = await reach(NEUTRAL_UNPAID);
  assert.equal(next.whatsapp.send, 1);
  assert.deepEqual(next.whatsapp.skipped, [{ reason: 'no_phone', count: 1 }, { reason: 'not_on_whatsapp', count: 1 }, { reason: 'same_phone', count: 1 }]);
  assert.equal(next.whatsapp.doubtful, 0);
});

test('M342: the reminder shows its own figures first, and they are what it sends', async () => {
  const answer = await call('GET', `/api/admin/posts/${postId}/reach`, undefined, adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  const { channels, opened } = answer.json() as { channels: Channels; opened: number };
  assert.equal(opened, 0);
  assert.equal(channels.audience, 4);
  // Today's one management notice per number is spent — a refused try counts too (M269): nobody is told again today.
  assert.equal(channels.whatsapp.send, 0);
  // M347: the number Meta answered «not on WhatsApp» is named as such before the daily limit is looked at.
  assert.deepEqual(channels.whatsapp.skipped, [{ reason: 'no_phone', count: 1 }, { reason: 'not_on_whatsapp', count: 1 }, { reason: 'told_today', count: 2 }]);
  assert.deepEqual(channels.push, { accounts: 1, devices: 1, skipped: [{ reason: 'silenced', count: 1 }, { reason: 'no_device', count: 2 }] });

  attempts.length = 0;
  pushedTo.length = 0;
  const reminded = await call('POST', `/api/admin/posts/${postId}/notify`, undefined, adminToken);
  assert.equal(reminded.statusCode, 200, reminded.body);
  await settled();
  assert.equal(attempts.length, channels.whatsapp.send);
  assert.equal(pushedTo.length, channels.push.devices);

  // Once he opened it, the reminder leaves him alone on every channel.
  assert.equal((await call('GET', `/api/posts/${postId}`, undefined, users.neutral.token)).statusCode, 200);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const after = (await call('GET', `/api/admin/posts/${postId}/reach`, undefined, adminToken)).json() as { channels: Channels; opened: number };
  assert.equal(after.opened, 1);
  assert.deepEqual(after.channels.inbox, { reach: 4, opened: 1 });
  assert.deepEqual(after.channels.push, { accounts: 0, devices: 0, skipped: [{ reason: 'opened', count: 1 }, { reason: 'silenced', count: 1 }, { reason: 'no_device', count: 2 }] });
  assert.equal(after.channels.whatsapp.skipped[0]?.reason, 'opened');
});

// ---------- 3. why it did not arrive ----------

test('M342: Meta\'s answers become reasons the dashboard can word', () => {
  assert.equal(refusalOf('131049 This message was not delivered to maintain healthy ecosystem engagement.'), 'marketing_hold');
  assert.equal(refusalOf('131026 Message undeliverable'), 'not_on_whatsapp');
  assert.equal(refusalOf('(#131042) Business eligibility payment issue'), 'unpaid_balance');
  assert.equal(refusalOf('131050 User has stopped marketing messages from this business'), 'stopped_marketing');
  assert.equal(refusalOf('130472 User\'s number is part of an experiment'), 'meta_experiment');
  assert.equal(refusalOf('(#132015) Template is paused'), 'template');
  assert.equal(refusalOf('(#132000) Number of parameters does not match the expected number of params'), 'template');
  assert.equal(refusalOf('131056 (Business Account, Consumer Account) pair rate limit hit'), 'rate_limit');
  assert.equal(refusalOf('131031 Business Account locked'), 'restricted');
  assert.equal(refusalOf('131000 Something went wrong'), 'meta_down');
  // Anything unknown is still a reason of its own: counted and listed, never dropped.
  assert.equal(refusalOf('999999 A code nobody met yet'), 'other');
  assert.equal(refusalOf('fetch failed'), 'other');
  assert.equal(refusalOf(null), 'other');
  assert.equal(metaCode('(#131042) Business eligibility payment issue'), '131042');
  assert.equal(metaCode('http 500'), null);
});

test('M342: every number that did not get the message carries its reason, and an unpaid balance is said before the next send', async () => {
  const silent = { info() {}, warn() {}, error() {} };
  const clock = { now: Date.parse('2026-12-08T09:00:00Z') };
  let n = 0;
  const fetchImpl = (async (url: string | URL) => {
    const address = new URL(String(url));
    if (address.pathname.endsWith('/message_templates')) return new Response(JSON.stringify({ data: [{ name: address.searchParams.get('name'), language: 'ar', status: 'APPROVED', components: [{ type: 'BODY', text: '{{1}}' }] }] }), { status: 200 });
    n += 1;
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${n}` }] }), { status: 200 });
  }) as typeof fetch;
  const service = new WhatsappService({ kv: new MemoryKV(), log: silent, enabled: true, now: () => clock.now, client: new WhatsappClient({ token: 'x'.repeat(30), phoneId: '100342', wabaId: '200342', log: silent, fetchImpl }) });
  const ids: string[] = [];
  for (const account of [1, 2, 3, 4, 5]) ids.push((await service.sendNotice('admin_message', { phone: `050000000${account}`, lang: 'ar', name: 'ماجد', ref: `post:p1:${account}` })).messageId ?? '');
  const status = (id: string, state: string, error?: { code: number; title: string }) => ({ id, status: state, recipient_id: '9665', ...(error ? { errors: [error] } : {}) });
  await service.ingestWebhook({ entry: [{ changes: [{ value: { statuses: [
    status(ids[0]!, 'delivered'),
    status(ids[1]!, 'failed', { code: 131049, title: 'This message was not delivered to maintain healthy ecosystem engagement.' }),
    status(ids[2]!, 'failed', { code: 131026, title: 'Message undeliverable' }),
    status(ids[3]!, 'failed', { code: 777777, title: 'Something new' }),
  ] } }] }] });
  const delivery = await service.deliveryOf('admin_message', 'post:p1');
  assert.equal(delivery.delivered, 1);
  assert.deepEqual(delivery.rows.map((row) => [row.contactId, row.state, row.reason]).sort(), [[2, 'retrying', 'marketing_hold'], [3, 'failed', 'not_on_whatsapp'], [4, 'failed', 'other'], [5, 'sent', null]]);

  const standing = await service.standing(clock.now);
  assert.deepEqual([...standing.refused].sort(), [['966500000002', 'marketing_hold'], ['966500000003', 'not_on_whatsapp'], ['966500000004', 'other']]);
  assert.equal(standing.hold, null);
  // The newest message of the day was refused for the unpaid balance: every send is refused until it is paid.
  await service.ingestWebhook({ entry: [{ changes: [{ value: { statuses: [status(ids[4]!, 'failed', { code: 131042, title: 'Business eligibility payment issue' })] } }] }] });
  assert.equal((await service.standing(clock.now)).hold, 'unpaid_balance');
  assert.equal((await service.standing(clock.now + 25 * 3_600_000)).hold, null);
});

test('M342: the WhatsApp card of a sent message lists who got nothing by reason, with names and no raw answer of Meta', async () => {
  const answer = await call('GET', `/api/admin/posts/${postId}/opens`, undefined, adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  const whatsapp = answer.json().whatsapp as { failed: number; sent: number; rows: Record<string, unknown>[]; missed: { contactId: number; name: string | null; reason: string }[] };
  const refused = whatsapp.rows.find((row) => row.contactId === users.refused.id);
  assert.equal(refused?.reason, 'not_on_whatsapp');
  assert.equal(refused?.name, 'تركي المطيري');
  assert.equal(refused?.state, 'failed');
  for (const row of whatsapp.rows) assert.equal('error' in row, false, 'Meta\'s own answer stays on the server');
  assert.equal(answer.body.includes('131026'), false);
  // The two accounts WhatsApp was never asked to reach, each with its own reason. Of the two accounts that share a
  // number, the registry's order decides which one carried the notice; the other is the one listed here.
  const carried = whatsapp.rows.concat((answer.json().whatsapp as { reached: Record<string, unknown>[] }).reached).map((row) => row.contactId);
  const [carrier, other] = carried.includes(users.twin.id) ? [users.twin, users.neutral] : [users.neutral, users.twin];
  assert.ok(carried.includes(carrier.id));
  assert.deepEqual(whatsapp.missed.map((row) => [row.contactId, row.reason]).sort(), [[users.noPhone.id, 'no_phone'], [other.id, 'same_phone']].sort());
  assert.equal(whatsapp.missed.find((row) => row.contactId === users.noPhone.id)?.name, 'ماجد العمري');
});

test('M361e: an honorary member is on no list of the members page but «عضوية شرفية», and on no chip but that one', async () => {
  const grant = (on: boolean) => call('POST', `/api/admin/accounts/${users.investor.id}/honorary`, { on, note: 'عضو مجلس إدارة Vibes Ventures', confirm: true }, adminToken);
  assert.equal((await grant(true)).statusCode, 200);
  try {
    const ids = async (query: string): Promise<number[]> => {
      const answer = await call('GET', `/api/admin/accounts?${query}&per_page=100`, undefined, adminToken);
      assert.equal(answer.statusCode, 200, answer.body);
      return (answer.json().items as { id: number }[]).map((item) => item.id);
    };
    for (const query of ['state=all&persona=all', 'state=all&persona=investor', 'state=registered&persona=all', `state=all&persona=all&q=${encodeURIComponent('فهد')}`]) {
      assert.ok(!(await ids(query)).includes(users.investor.id), query);
    }
    assert.ok((await ids('state=honorary&persona=all')).includes(users.investor.id));
    assert.ok((await ids('state=honorary&persona=investor')).includes(users.investor.id));
    const facets = (await call('GET', '/api/admin/accounts/facets?state=all&persona=all', undefined, adminToken)).json() as { total: number; state: Record<string, number> };
    assert.equal(facets.state.honorary, 1);
    assert.equal(facets.total, (await ids('state=all&persona=all')).length);
  } finally {
    assert.equal((await grant(false)).statusCode, 200);
  }
});
