import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { Mail, Mailer } from './mail/mailer.js';
import { MemoryKV } from './store.js';

// M288 (owner, 2026-11-29: «واتس اب اجباري اي شخص مش مسجل حسابه وموثقه في واتس اب لا يستطيع يستخدم حسابه… وخلي اي عميل
// يوثق حسابه يوصلني ايميل… للعملاء اللي كانت مسجلة من قبل»): the account is told its number is mandatory, the
// management hears of an older account the moment it proves it, and the code itself is that proof.
const base = { LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PHONE_CODE_MODE: 'on', NOTIFY_EMAIL: 'team@example.com', WHATSAPP_TOKEN: 'test-token-value-000000', WHATSAPP_PHONE_ID: '11111', WHATSAPP_WABA_ID: '22222' };
const BUNDLE = 'name,phone,persona,jobTitle,contactEmail,phoneCode,waCodes,phoneFirst';

class CaptureMailer implements Mailer {
  readonly configured = true;
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<boolean> {
    this.sent.push(mail);
    return true;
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
const hub = new MockHubClient();
const mailer = new CaptureMailer();
let built: BuiltApp;
let caller = 0;
const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, options: { target?: BuiltApp; token?: string; gate?: string; ip?: string } = {}) =>
  (options.target ?? built).app.inject({
    method,
    url,
    payload,
    remoteAddress: options.ip ?? `10.88.${Math.floor((caller += 1) / 250)}.${caller % 250}`,
    headers: { 'x-app-gate': options.gate ?? BUNDLE, 'x-app-platform': 'ios', ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) },
  });

let seq = 0;
const nextPhone = () => `05528${String(10000 + (seq += 1))}`;
const lastCode = () => wa.codes[wa.codes.length - 1] ?? '';
const provenMails = () => mailer.sent.filter((mail) => mail.subject.includes('وثّق حسابه'));
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** An account from the long form, signed in with its number still unproven. */
async function unproven() {
  const phone = nextPhone();
  const account = { name: 'صالح الغامدي', country: 'sa', phone, email: `m288.${seq}@gmail.com`, password: 'secret123', persona: 'investor', jobTitle: 'مدير تطوير أعمال' };
  const registered = await call('POST', '/api/auth/register', account, { gate: 'name,phone' });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE }, { gate: 'name,phone' });
  assert.equal(verified.statusCode, 200, verified.body);
  return { ...account, token: verified.json().token as string };
}

before(async () => {
  built = await buildApp({ config: loadConfig(base), kv, hub, mailer, fetchImpl });
});

after(async () => {
  await built.app.close();
});

test('m288: an unproven account is told the number is mandatory; the switch takes the cover away', async () => {
  const account = await unproven();
  const me = (await call('GET', '/api/me', undefined, { token: account.token })).json().me;
  assert.equal(me.phoneRequired, true);
  assert.equal(me.phoneMandatory, true);
  const soft = await buildApp({ config: loadConfig({ ...base, PHONE_PROOF_MANDATORY: 'off' }), kv, hub, mailer, fetchImpl });
  try {
    const gentle = (await call('GET', '/api/me', undefined, { token: account.token, target: soft })).json().me;
    assert.equal(gentle.phoneRequired, true);
    assert.equal(gentle.phoneMandatory, false);
  } finally {
    await soft.app.close();
  }
});

test('m288: proving the number inside the app opens the account and mails the management once', async () => {
  const account = await unproven();
  const before = provenMails().length;
  const step = await call('POST', '/api/me/phone/confirm', {}, { token: account.token });
  assert.equal(step.statusCode, 200, step.body);
  const done = await call('POST', '/api/me/phone/verify', { stepToken: step.json().stepToken, code: lastCode() }, { token: account.token });
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().me.phoneMandatory, false);
  assert.equal(done.json().me.phoneVerified, true);
  await settle();
  const mails = provenMails().slice(before);
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0]?.to, ['team@example.com']);
  assert.match(mails[0]?.text ?? '', new RegExp(account.phone.slice(1)));
});

test('m288: the code sign-in proves an unproven number by default, and the management is told', async () => {
  const account = await unproven();
  const before = provenMails().length;
  const started = await call('POST', '/api/auth/quick/start', { phone: account.phone, country: 'sa' });
  assert.equal(started.json().kind, 'signin', started.body);
  const done = await call('POST', '/api/auth/code-login/verify', { stepToken: started.json().stepToken, code: lastCode() });
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().me.phoneVerified, true);
  assert.equal(done.json().me.phoneMandatory, false);
  await settle();
  assert.equal(provenMails().length, before + 1);
});

test('m288: a new sign-up is born proven and sends no such mail', async () => {
  const before = provenMails().length;
  const phone = nextPhone();
  const started = await call('POST', '/api/auth/quick/start', { phone, country: 'sa' });
  assert.equal(started.json().kind, 'signup', started.body);
  const proven = await call('POST', '/api/auth/phone-proof/confirm', { stepToken: started.json().stepToken, code: lastCode() });
  const done = await call('POST', '/api/auth/register', { name: 'سالم القحطاني', country: 'sa', phone, persona: 'neutral', personaDefaulted: true, jobTitle: 'مدير مشاريع', phoneProof: proven.json().proof });
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().me.phoneMandatory, false);
  await settle();
  assert.equal(provenMails().length, before);
});

test('m288: asking for a reset code does not spend the budget of typing it', async () => {
  const ip = '10.99.0.7';
  for (let round = 0; round < 8; round += 1) await call('POST', '/api/auth/reset/request', { login: 'nobody288@gmail.com' }, { ip });
  assert.equal((await call('POST', '/api/auth/reset/request', { login: 'nobody288@gmail.com' }, { ip })).statusCode, 429);
  const typed = await call('POST', '/api/auth/reset/confirm', { login: 'nobody288@gmail.com', code: '1234', password: 'secret123' }, { ip });
  assert.notEqual(typed.statusCode, 429, typed.body);
});

test('m288 strict: the server holds an unproven account on every signed-in route until the code', async () => {
  const account = await unproven();
  const strict = await buildApp({ config: loadConfig({ ...base, PHONE_PROOF_MANDATORY: 'strict' }), kv, hub, mailer, fetchImpl });
  try {
    const held = await call('GET', '/api/me/requests', undefined, { token: account.token, target: strict });
    assert.deepEqual([held.statusCode, held.json().error.code], [403, 'phone_required']);
    // Its own record, and the code that opens it, stay reachable.
    assert.equal((await call('GET', '/api/me', undefined, { token: account.token, target: strict })).statusCode, 200);
    // A bundle that cannot draw the code is not held here (the forced update deals with it).
    assert.notEqual((await call('GET', '/api/me/requests', undefined, { token: account.token, target: strict, gate: 'name,phone' })).statusCode, 403);
    const step = await call('POST', '/api/me/phone/confirm', {}, { token: account.token, target: strict });
    assert.equal(step.statusCode, 200, step.body);
    const done = await call('POST', '/api/me/phone/verify', { stepToken: step.json().stepToken, code: lastCode() }, { token: account.token, target: strict });
    assert.equal(done.statusCode, 200, done.body);
    assert.notEqual((await call('GET', '/api/me/requests', undefined, { token: account.token, target: strict })).statusCode, 403);
    // `on` (the default) never refuses on the server: the cover is the app's.
    const other = await unproven();
    assert.notEqual((await call('GET', '/api/me/requests', undefined, { token: other.token })).statusCode, 403);
  } finally {
    await strict.app.close();
  }
});
