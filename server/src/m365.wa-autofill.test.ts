import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import Fastify from 'fastify';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { MockHubClient } from './hub/mock.js';
import { MemoryKV } from './store.js';
import { AUTOFILL_TEMPLATES, autofillSignal, readAutofillHeader, registerAutofillSignal, type WaAutofillMode } from './whatsapp/autofill.js';
import { WhatsappClient } from './whatsapp/client.js';
import { WhatsappService } from './whatsapp/service.js';

// M365-1: on Android the WhatsApp sign-in code fills itself. The server's part is small and must be exact: the
// autofill template goes out ONLY when the switch is on, the app said it did WhatsApp's handshake, and Meta approved
// that template in the member's language — in every other case the copy-code template goes out as it always did.
const CODE = '4821';
const HASH = 'K8a/AINcGX7';

type Sent = { to: string; template: { name: string; language: { code: string }; components: { type: string; sub_type?: string; index?: string; parameters: { type: string; text: string }[] }[] } };
type Listed = Record<string, { language: string; status: string }[]>;

/** Meta as the service sees it: the templates it holds by name, and every message it was asked to send. */
function meta(listed: Listed) {
  const sent: Sent[] = [];
  const asked: string[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const text = String(url);
    if (text.includes('message_templates')) {
      const name = new URL(text).searchParams.get('name') ?? '';
      asked.push(name);
      return new Response(JSON.stringify({ data: (listed[name] ?? []).map((row) => ({ name, ...row, category: 'AUTHENTICATION', components: [{ type: 'BODY', text: '{{1}}' }] })) }), { status: 200 });
    }
    if (text.includes('/messages')) {
      sent.push(JSON.parse(String(init?.body)) as Sent);
      return new Response(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  return { sent, asked, fetchImpl };
}

const BOTH = { language: 'ar', status: 'APPROVED' };
const ALL: Listed = { club_login_code: [BOTH, { language: 'en', status: 'APPROVED' }], club_login_code_autofill: [BOTH, { language: 'en', status: 'APPROVED' }], club_login_code_zero_tap: [BOTH] };

function service(mode: WaAutofillMode | undefined, listed: Listed = ALL) {
  const fake = meta(listed);
  const logs: unknown[][] = [];
  const log = { info: (...args: unknown[]) => logs.push(args), warn: (...args: unknown[]) => logs.push(args), error: (...args: unknown[]) => logs.push(args) };
  const client = new WhatsappClient({ token: 'test-token-value-000000', phoneId: '111', wabaId: '222', fetchImpl: fake.fetchImpl });
  return { ...fake, logs, service: new WhatsappService({ kv: new MemoryKV(), log: log as never, client, enabled: true, ...(mode ? { codeAutofill: mode } : {}) }) };
}

const nameOf = (message: Sent | undefined) => message?.template.name;

test('m365-1: the header is `1` or up to three 11-character hashes; anything else is no handshake', () => {
  assert.deepEqual(readAutofillHeader('1'), { hashes: [] });
  assert.deepEqual(readAutofillHeader(HASH), { hashes: [HASH] });
  assert.deepEqual(readAutofillHeader(`${HASH}, abcdefghi+/`), { hashes: [HASH, 'abcdefghi+/'] });
  for (const bad of [undefined, '', ' ', '0', 'true', 'short', `${HASH}x`, `${HASH},`, `${HASH},${HASH},${HASH},${HASH}`, ['1'], 'a'.repeat(200)]) assert.equal(readAutofillHeader(bad), null, String(bad));
});

test('m365-1: switch off (the default) — a handshake changes nothing, and Meta is never asked about the new template', async () => {
  for (const mode of [undefined, 'off'] as const) {
    const { service: wa, sent, asked } = service(mode);
    assert.equal(wa.codeAutofill, 'off');
    assert.equal((await wa.sendCode({ phone: '0551234567', lang: 'ar', code: CODE, autofill: { hashes: [HASH] } })).channel, 'whatsapp');
    assert.equal(nameOf(sent[0]), 'club_login_code');
    assert.deepEqual(asked, ['club_login_code']);
  }
});

test('m365-1: one_tap — the autofill template only after a handshake, with the very same payload', async () => {
  const { service: wa, sent } = service('one_tap');
  assert.equal(wa.codeAutofill, 'one_tap');
  await wa.sendCode({ phone: '0551234567', lang: 'ar', code: CODE, autofill: { hashes: [HASH] } });
  await wa.sendCode({ phone: '0551234567', lang: 'ar', code: CODE });
  await wa.sendCode({ phone: '0551234567', lang: 'ar', code: CODE, autofill: null });
  await wa.sendCode({ phone: '0551234567', lang: 'en', code: CODE, autofill: { hashes: [] } });
  assert.deepEqual(sent.map(nameOf), [AUTOFILL_TEMPLATES.one_tap, 'club_login_code', 'club_login_code', AUTOFILL_TEMPLATES.one_tap]);
  assert.equal(sent[3]?.template.language.code, 'en');
  // Meta's send call is the same for copy-code, one-tap and zero-tap: the code in the body and in button 0.
  assert.deepEqual(sent[0]?.template.components, sent[1]?.template.components);
  assert.deepEqual(sent[0]?.template.components, [
    { type: 'body', parameters: [{ type: 'text', text: CODE }] },
    { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: CODE }] },
  ]);
});

test('m365-1: a template Meta has not approved (or not in this language) leaves the copy-code one', async () => {
  const pending = service('one_tap', { ...ALL, club_login_code_autofill: [{ language: 'ar', status: 'PENDING' }] });
  await pending.service.sendCode({ phone: '0551234567', lang: 'ar', code: CODE, autofill: { hashes: [HASH] } });
  const missing = service('one_tap', { club_login_code: ALL.club_login_code! });
  await missing.service.sendCode({ phone: '0551234567', lang: 'ar', code: CODE, autofill: { hashes: [HASH] } });
  const arabicOnly = service('one_tap', { ...ALL, club_login_code_autofill: [BOTH] });
  await arabicOnly.service.sendCode({ phone: '0551234567', lang: 'en', code: CODE, autofill: { hashes: [HASH] } });
  assert.deepEqual([nameOf(pending.sent[0]), nameOf(missing.sent[0]), nameOf(arabicOnly.sent[0])], ['club_login_code', 'club_login_code', 'club_login_code']);
  assert.equal(arabicOnly.sent[0]?.template.language.code, 'en');
});

test('m365-1: zero_tap — its own template, then the one-tap one, then copy-code', async () => {
  const full = service('zero_tap');
  await full.service.sendCode({ phone: '0551234567', lang: 'ar', code: CODE, autofill: { hashes: [HASH] } });
  // The zero-tap template exists in Arabic only here: English falls to one-tap.
  await full.service.sendCode({ phone: '0551234567', lang: 'en', code: CODE, autofill: { hashes: [HASH] } });
  await full.service.sendCode({ phone: '0551234567', lang: 'ar', code: CODE });
  const none = service('zero_tap', { club_login_code: ALL.club_login_code! });
  await none.service.sendCode({ phone: '0551234567', lang: 'ar', code: CODE, autofill: { hashes: [HASH] } });
  assert.deepEqual([...full.sent.map(nameOf), nameOf(none.sent[0])], [AUTOFILL_TEMPLATES.zero_tap, AUTOFILL_TEMPLATES.one_tap, 'club_login_code', 'club_login_code']);
});

test('m365-1: a signature hash is noted once — switch off included, so the template can be filed from real installs — the code never', async () => {
  for (const mode of [undefined, 'one_tap'] as const) {
    const { service: wa, logs } = service(mode);
    for (let i = 0; i < 3; i += 1) await wa.sendCode({ phone: '0551234567', lang: 'ar', code: CODE, autofill: { hashes: [HASH] } });
    await wa.sendCode({ phone: '0551234567', lang: 'ar', code: CODE, autofill: { hashes: [] } });
    const text = JSON.stringify(logs);
    assert.equal(text.split(HASH).length - 1, 1);
    assert.equal(text.includes(CODE), false);
    const state = await wa.autofillState();
    assert.deepEqual([state.mode, state.templates, state.hashes.map((row) => row.hash)], [mode ?? 'off', ['club_login_code_autofill', 'club_login_code_zero_tap'], [HASH]]);
    assert.equal(JSON.stringify(state).includes(CODE), false);
  }
});

test('m365-1: the signal lives for its own request only — after the body is parsed, through awaits, and not for a GET', async () => {
  const app = Fastify();
  registerAutofillSignal(app);
  const later = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
  const answer = async () => {
    await later();
    return { signal: autofillSignal() };
  };
  app.post('/code', answer);
  app.get('/code', answer);
  try {
    const [withIt, without, bad, get] = await Promise.all([
      app.inject({ method: 'POST', url: '/code', payload: { a: 1 }, headers: { 'x-wa-autofill': HASH } }),
      app.inject({ method: 'POST', url: '/code', payload: { a: 1 } }),
      app.inject({ method: 'POST', url: '/code', payload: { a: 1 }, headers: { 'x-wa-autofill': 'yes please' } }),
      app.inject({ method: 'GET', url: '/code', headers: { 'x-wa-autofill': HASH } }),
    ]);
    assert.deepEqual([withIt.json().signal, without.json().signal, bad.json().signal, get.json().signal], [{ hashes: [HASH] }, null, null, null]);
    assert.equal(autofillSignal(), null);
  } finally {
    await app.close();
  }
});

test('m365-1: the whole road — the gate\'s request with the header gets the autofill template, the same request without it does not', async () => {
  const base = { LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PHONE_CODE_MODE: 'on', CODE_LOGIN_UNPROVEN: 'off', WHATSAPP_TOKEN: 'test-token-value-000000', WHATSAPP_PHONE_ID: '11111', WHATSAPP_WABA_ID: '22222' };
  const gate = 'name,phone,persona,jobTitle,contactEmail,phoneCode,waCodes,phoneFirst,waReply';
  let caller = 0;
  for (const [flag, expected] of [
    [undefined, ['club_login_code', 'club_login_code', 'club_login_code']],
    ['one_tap', [AUTOFILL_TEMPLATES.one_tap, 'club_login_code', AUTOFILL_TEMPLATES.one_tap]],
  ] as const) {
    const fake = meta(ALL);
    const kv = new MemoryKV();
    const built = await buildApp({ config: loadConfig({ ...base, ...(flag ? { WA_CODE_AUTOFILL: flag } : {}) }), kv, hub: new MockHubClient(), fetchImpl: fake.fetchImpl });
    const post = (url: string, payload: Record<string, unknown>, autofill?: string) =>
      built.app.inject({ method: 'POST', url, payload, remoteAddress: `10.65.0.${(caller += 1)}`, headers: { 'x-app-gate': gate, 'x-app-platform': 'android', ...(autofill ? { 'x-wa-autofill': autofill } : {}) } });
    try {
      assert.equal((await built.app.inject({ method: 'GET', url: '/api/auth/config' })).json().waAutofill, flag ?? 'off');
      // A new number at the gate (Android, after the handshake), then another one from a phone that did none.
      const first = await post('/api/auth/quick/start', { phone: '0553650001', country: 'sa' }, HASH);
      assert.equal(first.statusCode, 200, first.body);
      const second = await post('/api/auth/quick/start', { phone: '0553650002', country: 'sa' });
      assert.equal(second.statusCode, 200, second.body);
      // «إعادة الإرسال» does its own handshake, so its request carries the header again. The 60-second gap is the
      // store's own rule; the step is aged in place of waiting for it.
      const stepKey = `phone-code:${createHash('sha256').update(String(second.json().stepToken)).digest('hex')}`;
      const step = await kv.get<{ lastSentAt: string }>(stepKey);
      assert.ok(step, 'the step is stored under its token');
      await kv.set(stepKey, { ...step, lastSentAt: new Date(Date.now() - 120_000).toISOString() });
      const resent = await post('/api/auth/phone/resend', { stepToken: second.json().stepToken, via: 'whatsapp' }, '1');
      assert.equal(resent.statusCode, 200, resent.body);
      assert.deepEqual(fake.sent.map(nameOf), expected);
      // The code the app would hand back signs nothing in by itself: it is checked like a typed one.
      const code = fake.sent[0]?.template.components[0]?.parameters[0]?.text ?? '';
      const proven = await post('/api/auth/phone-proof/confirm', { stepToken: first.json().stepToken, code });
      assert.equal(proven.statusCode, 200, proven.body);
    } finally {
      await built.app.close();
    }
  }
});
