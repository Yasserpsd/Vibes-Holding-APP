import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryKV } from './store.js';
import { planNotices } from './whatsapp/audience.js';
import { WhatsappClient } from './whatsapp/client.js';
import { normalizePhone } from './whatsapp/phone.js';
import { BALANCE_KEY, NOT_ON_WHATSAPP_KEY, WhatsappService, type BalanceAlert } from './whatsapp/service.js';

// M347 (owner, 2026-12-10): (1) the management learns at once when Meta refuses the club's messages for an unpaid
// balance (131042) — one alert per six hours, «عاد الإرسال» after a later delivery; (2) a number Meta answered «not on
// WhatsApp» (131026) is remembered 30 days and left out of notices and reminders, never of a sign-in code.

const silentLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
const HOUR = 3_600_000;
/** 2026-12-10 12:00 in Riyadh. */
const NOON = Date.parse('2026-12-10T09:00:00Z');

function build(kv = new MemoryKV()) {
  const clock = { now: NOON };
  /** What Meta answers: `balance` refuses every message (131042); a number in `gone` is not on WhatsApp (131026). */
  const meta = { balance: false, plain: false, gone: new Set<string>() };
  const sent: { to: string; template: string }[] = [];
  const mails: BalanceAlert[] = [];
  const pushes: BalanceAlert[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const text = String(url);
    if (text.includes('/message_templates')) {
      const name = new URL(text).searchParams.get('name') ?? 'club_login_code';
      const code = name === 'club_login_code';
      const components = code ? [{ type: 'BODY', text: '{{1}}' }] : [{ type: 'HEADER', format: 'TEXT', text: 'نادي المستثمرين' }, { type: 'BODY', text: 'مرحبًا {{1}}، رسالة.' }];
      return new Response(JSON.stringify({ data: [{ name, language: 'ar', status: 'APPROVED', category: code ? 'AUTHENTICATION' : 'UTILITY', components }] }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { to: string; template: { name: string } };
    sent.push({ to: body.to, template: body.template.name });
    if (meta.balance) return new Response(JSON.stringify({ error: { message: `${meta.plain ? '' : '(#131042) '}Business eligibility payment issue`, code: 131042 } }), { status: 400 });
    if (meta.gone.has(body.to)) return new Response(JSON.stringify({ error: { message: '(#131026) Message undeliverable', code: 131026 } }), { status: 400 });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.m347-${sent.length}` }] }), { status: 200 });
  }) as typeof fetch;
  const make = () =>
    new WhatsappService({
      kv,
      log: silentLog,
      client: new WhatsappClient({ token: 'EAAB-test-token-not-real-0347', phoneId: '111', wabaId: '222', fetchImpl }),
      enabled: true,
      now: () => clock.now,
      balanceAlert: { mail: (alert) => void mails.push(alert), push: async (alert) => void pushes.push(alert) },
    });
  return { service: make(), make, clock, meta, sent, mails, pushes, kv };
}

const report = (id: string, status: string, error?: { code: number; title: string }) => ({ entry: [{ changes: [{ value: { statuses: [{ id, status, recipient_id: '966558347001', ...(error ? { errors: [error] } : {}) }] } }] }] });
/** Alerts leave without being waited for: one turn of the loop lets them land. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('M347: an unpaid-balance refusal tells the management at once, then at most once per six hours', async () => {
  const { service, clock, meta, mails, pushes } = build();
  assert.equal((await service.balanceState()).state, 'ok');
  meta.balance = true;
  const refused = await service.sendCode({ phone: '0558347001', lang: 'ar', code: '48215937' });
  assert.equal(refused.channel, 'none');
  await settle();
  assert.deepEqual([mails.length, pushes.length], [1, 1], 'mail and app notification, by day, on the first refusal');
  assert.equal(mails[0]?.refused, 1);

  for (let i = 0; i < 5; i += 1) {
    clock.now += 10 * 60_000;
    await service.sendCode({ phone: `055834701${i}`, lang: 'ar', code: '48215937' });
  }
  await settle();
  assert.deepEqual([mails.length, pushes.length], [1, 1], 'five more refusals inside the hour add no alert');
  const state = await service.balanceState();
  assert.deepEqual([state.state, state.refused], ['refused', 6]);
  assert.equal(state.since, new Date(NOON).toISOString());

  clock.now = NOON + 6 * HOUR + 60_000;
  await service.sendCode({ phone: '0558347020', lang: 'ar', code: '48215937' });
  await settle();
  assert.deepEqual([mails.length, pushes.length], [2, 2], 'still refused six hours later: one more alert');
  assert.equal(mails[1]?.refused, 7);
  assert.equal(mails[1]?.since, new Date(NOON).toISOString(), 'the same incident since its first refusal');
});

test('M347: a refusal whose wording carries no number is still read by the code Meta sent with it', async () => {
  const { service, meta, mails } = build();
  meta.balance = true;
  meta.plain = true;
  await service.sendCode({ phone: '0558347001', lang: 'ar', code: '48215937' });
  await settle();
  assert.equal(mails.length, 1);
  assert.equal((await service.balanceState()).state, 'refused');
});

test('M347: «عاد الإرسال» only when a message sent AFTER the last refusal is delivered; the state survives a restart', async () => {
  const { service, make, clock, meta, sent, mails } = build();
  // Accepted before the trouble; its delivery report comes late.
  const early = await service.sendCode({ phone: '0558347001', lang: 'ar', code: '48215937' });
  assert.equal(early.channel, 'whatsapp');
  clock.now += 5 * 60_000;
  meta.balance = true;
  await service.sendCode({ phone: '0558347002', lang: 'ar', code: '48215937' });
  clock.now += 5 * 60_000;
  await service.ingestWebhook(report(`wamid.m347-1`, 'delivered'));
  assert.equal((await service.balanceState()).state, 'refused', 'an older message arriving proves nothing');

  // A new process reads the same store.
  const restarted = make();
  assert.equal((await restarted.balanceState()).state, 'refused');

  meta.balance = false;
  clock.now += 30 * 60_000;
  const later = await restarted.sendCode({ phone: '0558347003', lang: 'ar', code: '48215937' });
  assert.equal(later.channel, 'whatsapp');
  assert.equal((await restarted.balanceState()).state, 'refused', 'accepted is not delivered yet');
  clock.now += 60_000;
  await restarted.ingestWebhook(report(`wamid.m347-${sent.length}`, 'delivered'));
  const back = await restarted.balanceState();
  assert.equal(back.state, 'recovered');
  assert.equal(back.recoveredAt, new Date(clock.now).toISOString());
  clock.now += 25 * HOUR;
  assert.equal((await restarted.balanceState()).state, 'ok', 'the green notice leaves after a day');

  // A refusal after the recovery is a new incident, and alerts again once the six hours passed.
  meta.balance = true;
  await restarted.sendCode({ phone: '0558347004', lang: 'ar', code: '48215937' });
  await settle();
  const again = await restarted.balanceState();
  assert.deepEqual([again.state, again.refused, mails.length], ['refused', 1, 2]);
});

test('M347: a refusal that arrives in the delivery report alerts too; a report about an old message does not', async () => {
  const { service, clock, mails, sent } = build();
  await service.sendCode({ phone: '0558347001', lang: 'ar', code: '48215937' });
  clock.now += 60_000;
  await service.ingestWebhook(report(`wamid.m347-${sent.length}`, 'failed', { code: 131042, title: 'Business eligibility payment issue' }));
  await settle();
  assert.equal(mails.length, 1);
  assert.equal((await service.balanceState()).state, 'refused');

  const old = build();
  await old.service.sendCode({ phone: '0558347001', lang: 'ar', code: '48215937' });
  old.clock.now += 30 * HOUR;
  await old.service.ingestWebhook(report('wamid.m347-1', 'failed', { code: 131042, title: 'Business eligibility payment issue' }));
  await settle();
  assert.equal(old.mails.length, 0);
  assert.equal((await old.service.balanceState()).state, 'ok');
});

test('M347: at night the mail leaves at once and the app notification waits for the morning, once', async () => {
  const { service, clock, meta, mails, pushes } = build();
  clock.now = Date.parse('2026-12-10T20:30:00Z'); // 23:30 Riyadh
  meta.balance = true;
  await service.sendCode({ phone: '0558347001', lang: 'ar', code: '48215937' });
  await settle();
  assert.deepEqual([mails.length, pushes.length], [1, 0]);
  assert.equal(await service.balanceTick(), false, 'still night');
  clock.now = Date.parse('2026-12-11T05:10:00Z'); // 08:10 Riyadh
  assert.equal(await service.balanceTick(), true);
  assert.equal(pushes.length, 1);
  assert.equal(await service.balanceTick(), false, 'once');
  assert.equal(pushes.length, 1);

  // Sending came back during the night: nobody is woken by an alert that is over.
  const calm = build();
  calm.clock.now = Date.parse('2026-12-10T20:30:00Z');
  calm.meta.balance = true;
  await calm.service.sendCode({ phone: '0558347001', lang: 'ar', code: '48215937' });
  calm.meta.balance = false;
  calm.clock.now += 10 * 60_000;
  await calm.service.sendCode({ phone: '0558347002', lang: 'ar', code: '48215937' });
  await calm.service.ingestWebhook(report(`wamid.m347-${calm.sent.length}`, 'delivered'));
  calm.clock.now = Date.parse('2026-12-11T05:10:00Z');
  assert.equal(await calm.service.balanceTick(), false);
  assert.equal(calm.pushes.length, 0);
});

test('M347: the incident keeps dates and a count only — no number, no code of a member', async () => {
  const { service, meta, kv } = build();
  meta.balance = true;
  await service.sendCode({ phone: '0558347001', lang: 'ar', code: '48215937' });
  const stored = JSON.stringify(await kv.get(BALANCE_KEY));
  assert.ok(!stored.includes('558347001') && !stored.includes('48215937'), stored);
  assert.deepEqual(Object.keys(await service.balanceState()).sort(), ['lastRefusedAt', 'recoveredAt', 'refused', 'since', 'state']);
});

test('M347: a number Meta answered «not on WhatsApp» is left out of notices and reminders for 30 days, never of a code', async () => {
  const { service, clock, meta, sent, kv } = build();
  const gone = normalizePhone('0558347050') ?? '';
  meta.gone.add(gone);
  const first = await service.sendNotice('admin_message', { phone: '0558347050', lang: 'ar', name: 'سلطان العتيبي', ref: 'm347:first' });
  assert.equal(first.channel, 'none');
  assert.equal(sent.length, 1, 'the first notice is tried: nobody knew yet');
  assert.equal((await service.notOnWhatsapp())(gone), true);
  assert.ok(!JSON.stringify(await kv.get(NOT_ON_WHATSAPP_KEY)).includes('558347050'), 'the ledger holds no readable number');

  clock.now += 24 * HOUR;
  const second = await service.sendNotice('admin_message', { phone: '0558347050', lang: 'ar', name: 'سلطان العتيبي', ref: 'm347:second' });
  assert.deepEqual([second.channel, second.error], ['none', 'not_on_whatsapp']);
  const reminder = await service.sendMembershipReminder({ phone: '0558347050', lang: 'ar', name: 'سلطان العتيبي' });
  assert.deepEqual([reminder.channel, reminder.error], ['none', 'not_on_whatsapp']);
  assert.equal(sent.length, 1, 'Meta is not asked again for a notice or a reminder');
  // Another number is untouched.
  assert.equal((await service.sendNotice('admin_message', { phone: '0558347051', lang: 'ar', name: 'سلطان العتيبي', ref: 'm347:other' })).channel, 'whatsapp');
  assert.equal(sent.length, 2);

  // The reach count names him «بلا واتساب» and does not hide him.
  const plan = planNotices([{ id: 1, phone: '0558347050' }, { id: 2, phone: '0558347051' }, { id: 3, phone: '' }], { dedupe: true, cap: 100, unreachable: await service.notOnWhatsapp() });
  assert.deepEqual(plan.send.map((target) => target.person.id), [2]);
  assert.deepEqual(plan.skipped.map((entry) => [entry.person.id, entry.reason]), [[1, 'not_on_whatsapp'], [3, 'no_phone']]);

  // A sign-in code is always tried.
  const code = await service.sendCode({ phone: '0558347050', lang: 'ar', code: '48215937' });
  assert.equal(code.channel, 'none');
  assert.deepEqual(sent.at(-1), { to: gone, template: 'club_login_code' });

  // The number joins WhatsApp: its code is delivered, and the mark is gone.
  meta.gone.clear();
  clock.now += HOUR;
  assert.equal((await service.sendCode({ phone: '0558347050', lang: 'ar', code: '48215937' })).channel, 'whatsapp');
  assert.equal((await service.notOnWhatsapp())(gone), true, 'accepted is not delivered');
  await service.ingestWebhook(report(`wamid.m347-${sent.length}`, 'delivered'));
  assert.equal((await service.notOnWhatsapp())(gone), false);
  assert.equal((await service.sendNotice('admin_message', { phone: '0558347050', lang: 'ar', name: 'سلطان العتيبي', ref: 'm347:third' })).channel, 'whatsapp');
});

test('M347: the mark is learnt from a delivery report too, and forgotten after 30 days', async () => {
  const { service, clock, sent } = build();
  const phone = normalizePhone('0558347060') ?? '';
  assert.equal((await service.sendNotice('admin_message', { phone: '0558347060', lang: 'ar', name: 'سلطان العتيبي', ref: 'm347:report' })).channel, 'whatsapp');
  await service.ingestWebhook(report(`wamid.m347-${sent.length}`, 'failed', { code: 131026, title: 'Message undeliverable' }));
  assert.equal((await service.notOnWhatsapp())(phone), true);
  clock.now += 29 * 24 * HOUR;
  assert.equal((await service.notOnWhatsapp())(phone), true);
  clock.now += 2 * 24 * HOUR;
  assert.equal((await service.notOnWhatsapp())(phone), false);
  assert.equal((await service.sendNotice('admin_message', { phone: '0558347060', lang: 'ar', name: 'سلطان العتيبي', ref: 'm347:after' })).channel, 'whatsapp');
});
