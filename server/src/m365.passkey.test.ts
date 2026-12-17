import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { androidOrigin } from './auth/passkeys.js';
import { SoftAuthenticator } from './auth/softAuthenticator.js';
import { totpCode } from './auth/totp.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { androidFingerprints, appleAppSiteAssociation, assetLinks } from './legal/deeplink.js';
import type { Mail, Mailer } from './mail/mailer.js';
import { MemoryKV } from './store.js';

// M365-2 (owner, 2026-12-17: «دخول ببصمة الوجه / البصمة بدل كود واتساب على كل جهاز جديد»): passkeys. The phone is a
// software authenticator (auth/softAuthenticator.ts); the hub is the mock, which mirrors plugin 2.36.0's four ops.
const RP = 'api-test.vibesholdingsa.com';
const ORIGIN = `https://${RP}`;
const base = { LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', PHONE_CODE_MODE: 'on', WHATSAPP_TOKEN: 'test-token-value-000000', WHATSAPP_PHONE_ID: '11111', WHATSAPP_WABA_ID: '22222', PUBLIC_URL: ORIGIN };
const on = { ...base, PASSKEY_LOGIN: 'on' };
const BUNDLE = 'name,phone,persona,contactEmail,phoneCode';

const mailer = { configured: true, send: async (_mail: Mail) => true } as unknown as Mailer;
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
let built: BuiltApp;
let caller = 0;
type Target = { app: BuiltApp['app'] };
const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: Record<string, unknown>, token?: string, target: Target = built, platform = 'ios') =>
  target.app.inject({ method, url, ...(payload ? { payload } : {}), remoteAddress: `10.65.${Math.floor((caller += 1) / 250)}.${(caller % 250) + 1}`, headers: { 'x-app-gate': BUNDLE, 'x-app-platform': platform, ...(token ? { authorization: `Bearer ${token}` } : {}) } });

let seq = 0;
/** A registered member with a session, as a WhatsApp-code or password sign-in leaves him. */
async function member(): Promise<{ token: string; id: number; name: string }> {
  seq += 1;
  const account = { name: 'صالح الغامدي', country: 'sa', phone: `05365${String(10000 + seq)}`, email: `m365.${seq}@gmail.com`, password: 'secret123', persona: 'investor', jobTitle: 'مدير تطوير أعمال' };
  const registered = await call('POST', '/api/auth/register', account);
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  wa.codes.length = 0;
  return { token: verified.json().token as string, id: verified.json().me.id as number, name: account.name };
}

/** «فعّل الدخول ببصمة الوجه» on one phone: options, the phone's answer, the stored passkey. */
async function enable(token: string, phone = new SoftAuthenticator(RP), origin = ORIGIN, platform = 'ios') {
  const options = await call('POST', '/api/me/passkeys/options', undefined, token, built, platform);
  assert.equal(options.statusCode, 200, options.body);
  const stored = await call('POST', '/api/me/passkeys', { stepToken: options.json().stepToken, label: 'iPhone 17 Pro Max', response: phone.create(options.json().options, { origin }) }, token, built, platform);
  return { phone, options: options.json(), stored };
}

/** A sign-in with the passkey and nothing else. */
async function signIn(phone: SoftAuthenticator, extra: { origin?: string; userVerified?: boolean; counter?: number; platform?: string } = {}) {
  const options = await call('POST', '/api/auth/passkey/options', undefined, undefined, built, extra.platform ?? 'ios');
  assert.equal(options.statusCode, 200, options.body);
  const response = phone.get(options.json().options, { origin: extra.origin ?? ORIGIN, ...(extra.userVerified === false ? { userVerified: false } : {}), ...(extra.counter !== undefined ? { counter: extra.counter } : {}) });
  const answer = await call('POST', '/api/auth/passkey/verify', { stepToken: options.json().stepToken, response }, undefined, built, extra.platform ?? 'ios');
  return { options: options.json(), response, answer };
}

before(async () => {
  built = await buildApp({ config: loadConfig(on), kv, hub, mailer, fetchImpl });
});

after(async () => {
  await built.app.close();
});

test('M365-2: off by default — the app is told nothing is there and every route answers 404', async () => {
  const off = await buildApp({ config: loadConfig(base), kv, hub, mailer, fetchImpl });
  try {
    const config = (await call('GET', '/api/auth/config', undefined, undefined, off)).json();
    assert.equal(config.passkey, false);
    // What a sign-in needs today is all still there.
    assert.deepEqual([config.codeLogin, config.quickEntry], [true, true]);
    const someone = await member();
    for (const [method, url, token] of [
      ['POST', '/api/auth/passkey/options', undefined],
      ['GET', '/api/me/passkeys', someone.token],
      ['POST', '/api/me/passkeys/options', someone.token],
      ['DELETE', '/api/me/passkeys/all', someone.token],
    ] as const) {
      const refused = await call(method, url, undefined, token, off);
      assert.deepEqual([refused.statusCode, refused.json().error.code], [404, 'passkey_off'], `${method} ${url}`);
    }
  } finally {
    await off.app.close();
  }
});

test('M365-2: switched on over a hub older than 2.36.0, it stays off', async () => {
  hub.passkeyOps = false;
  const old = await buildApp({ config: loadConfig(on), kv, hub, mailer, fetchImpl });
  try {
    assert.equal((await call('GET', '/api/auth/config', undefined, undefined, old)).json().passkey, false);
    const refused = await call('POST', '/api/auth/passkey/options', undefined, undefined, old);
    assert.deepEqual([refused.statusCode, refused.json().error.code], [404, 'passkey_off']);
  } finally {
    hub.passkeyOps = true;
    await old.app.close();
  }
});

test('M365-2: the association files name the apps for passkeys (served whatever the switch says)', async () => {
  const aasa = appleAppSiteAssociation() as { webcredentials: { apps: string[] }; applinks: { details: unknown[] } };
  assert.deepEqual(aasa.webcredentials.apps, ['2A6QQ55CX3.com.vcmem.investorsclub', '2A6QQ55CX3.com.vcmem.investorsclub.preview']);
  assert.equal(aasa.applinks.details.length, 2, 'M312 links untouched');
  const preview = 'com.vcmem.investorsclub.preview=AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
  const links = assetLinks(preview) as { relation: string[]; target: { package_name: string } }[];
  assert.equal(links.length, 2);
  for (const entry of links) assert.deepEqual(entry.relation, ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'], entry.target.package_name);
  // Play App Signing (current + previous), the post-quantum key, the upload key, and the test server's extra.
  assert.equal(androidFingerprints(preview).length, 5);
  assert.match(androidOrigin('15:F0:47:24:F9:0A:B2:91:31:D5:A9:52:A2:FB:35:B9:FD:DF:A2:A5:C2:6C:C6:69:BD:F4:91:71:C1:18:48:90'), /^android:apk-key-hash:[A-Za-z0-9_-]{43}$/);
  const served = await built.app.inject({ method: 'GET', url: '/.well-known/apple-app-site-association' });
  assert.equal(served.json().webcredentials.apps.length, 2);
});

test('M365-2: a member switches it on, signs out, and comes back with his face — no number, no code', async () => {
  assert.equal((await call('GET', '/api/auth/config')).json().passkey, true);
  const me = await member();
  const { phone, options, stored } = await enable(me.token);
  // What the phone is asked for: this host, the phone's own keychain, always behind the face.
  assert.equal(options.options.rp.id, RP);
  assert.equal(options.options.rp.name, 'Investors Club');
  assert.deepEqual(options.options.authenticatorSelection, { authenticatorAttachment: 'platform', residentKey: 'required', requireResidentKey: true, userVerification: 'required' });
  assert.equal(options.options.user.displayName, me.name);
  assert.equal(Buffer.from(options.options.user.id, 'base64url').toString(), `club-${me.id}`);
  assert.equal(options.options.attestation, 'none');
  assert.equal(stored.statusCode, 201, stored.body);
  assert.equal(stored.headers['cache-control'], 'no-store');
  const list = stored.json().passkeys as Record<string, unknown>[];
  assert.equal(list.length, 1);
  assert.deepEqual([list[0]?.credentialId, list[0]?.platform, list[0]?.label, list[0]?.synced, list[0]?.lastUsedAt], [phone.id, 'ios', 'iPhone 17 Pro Max', true, null]);
  assert.ok(!JSON.stringify(list).includes('public'), 'the public key never comes back');
  assert.deepEqual(Object.keys(list[0] ?? {}).sort(), ['createdAt', 'credentialId', 'id', 'label', 'lastUsedAt', 'platform', 'synced']);

  assert.equal((await call('POST', '/api/auth/logout', {}, me.token)).statusCode, 200);
  assert.equal((await call('GET', '/api/me', undefined, me.token)).statusCode, 401);

  const { options: asked, answer } = await signIn(phone, { counter: 1 });
  assert.deepEqual([asked.options.rpId, asked.options.userVerification, asked.options.allowCredentials?.length ?? 0], [RP, 'required', 0]);
  assert.equal(answer.statusCode, 200, answer.body);
  assert.equal(answer.headers['cache-control'], 'no-store');
  const signed = answer.json();
  assert.deepEqual([signed.pending, typeof signed.token, signed.me.id], [false, 'string', me.id]);
  assert.equal(wa.codes.length, 0, 'no WhatsApp code was sent');
  // The session is an ordinary one: the account answers, the device is listed, the passkey shows its use.
  assert.equal((await call('GET', '/api/me', undefined, signed.token)).json().me.id, me.id);
  const devices = (await call('GET', '/api/me/sessions', undefined, signed.token)).json().sessions as { current: boolean; platform: string | null; ip: string | null }[];
  assert.equal(devices.filter((device) => device.current).length, 1);
  assert.ok(devices.find((device) => device.current)?.ip, 'the sign-in was recorded with its address (M264)');
  const after = (await call('GET', '/api/me/passkeys', undefined, signed.token)).json().passkeys as { lastUsedAt: string | null }[];
  assert.ok(after[0]?.lastUsedAt);
});

test('M365-2: a challenge is answered once, and an answer fits its own challenge only', async () => {
  const me = await member();
  const { phone, stored } = await enable(me.token);
  assert.equal(stored.statusCode, 201, stored.body);
  const first = await signIn(phone, { counter: 1 });
  assert.equal(first.answer.statusCode, 200, first.answer.body);
  // The same step again: gone.
  const again = await call('POST', '/api/auth/passkey/verify', { stepToken: first.options.stepToken, response: first.response });
  assert.deepEqual([again.statusCode, again.json().error.code], [410, 'passkey_expired']);
  // The captured answer on a fresh step: the challenge is another one.
  const fresh = await call('POST', '/api/auth/passkey/options');
  const replay = await call('POST', '/api/auth/passkey/verify', { stepToken: fresh.json().stepToken, response: first.response });
  assert.deepEqual([replay.statusCode, replay.json().error.code], [400, 'passkey_failed']);
  // A registration step is not a sign-in step.
  const registration = await call('POST', '/api/me/passkeys/options', undefined, me.token);
  const crossed = await call('POST', '/api/auth/passkey/verify', { stepToken: registration.json().stepToken, response: phone.get(registration.json().options, { origin: ORIGIN, counter: 2 }) });
  assert.deepEqual([crossed.statusCode, crossed.json().error.code], [410, 'passkey_expired']);
  // A counter that does not grow is a cloned key.
  assert.equal((await signIn(phone, { counter: 5 })).answer.statusCode, 200);
  const cloned = await signIn(phone, { counter: 5 });
  assert.deepEqual([cloned.answer.statusCode, cloned.answer.json().error.code], [400, 'passkey_failed']);
});

test('M365-2: what is refused — another origin, a face that was not asked, a key nobody stored', async () => {
  const me = await member();
  const { phone, stored } = await enable(me.token);
  assert.equal(stored.statusCode, 201, stored.body);

  const elsewhere = await signIn(phone, { origin: 'https://evil.example', counter: 1 });
  assert.deepEqual([elsewhere.answer.statusCode, elsewhere.answer.json().error.code], [400, 'passkey_failed']);
  const otherApp = await signIn(phone, { origin: androidOrigin('00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF'), counter: 1 });
  assert.deepEqual([otherApp.answer.statusCode, otherApp.answer.json().error.code], [400, 'passkey_failed']);
  const noFace = await signIn(phone, { userVerified: false, counter: 1 });
  assert.deepEqual([noFace.answer.statusCode, noFace.answer.json().error.code], [400, 'passkey_failed']);
  const stranger = await signIn(new SoftAuthenticator(RP), { counter: 1 });
  assert.deepEqual([stranger.answer.statusCode, stranger.answer.json().error.code], [404, 'passkey_unknown']);
  const otherHost = await signIn(Object.assign(new SoftAuthenticator('evil.example'), {}), { counter: 1 });
  assert.equal(otherHost.answer.statusCode, 404);
  // None of it left a session behind, and the right phone still signs in.
  const good = await signIn(phone, { counter: 1 });
  assert.equal(good.answer.statusCode, 200, good.answer.body);
  assert.equal(good.answer.json().me.id, me.id);

  // Registration is as strict: the wrong origin, no face, a step of another session.
  const badOrigin = await enable(me.token, new SoftAuthenticator(RP), 'https://evil.example');
  assert.deepEqual([badOrigin.stored.statusCode, badOrigin.stored.json().error.code], [400, 'passkey_failed']);
  const options = await call('POST', '/api/me/passkeys/options', undefined, me.token);
  const lazy = await call('POST', '/api/me/passkeys', { stepToken: options.json().stepToken, response: new SoftAuthenticator(RP).create(options.json().options, { origin: ORIGIN, userVerified: false }) }, me.token);
  assert.deepEqual([lazy.statusCode, lazy.json().error.code], [400, 'passkey_failed']);
  const other = await member();
  const mine = await call('POST', '/api/me/passkeys/options', undefined, me.token);
  const stolen = await call('POST', '/api/me/passkeys', { stepToken: mine.json().stepToken, response: new SoftAuthenticator(RP).create(mine.json().options, { origin: ORIGIN }) }, other.token);
  assert.deepEqual([stolen.statusCode, stolen.json().error.code], [410, 'passkey_expired']);
  assert.equal((await call('GET', '/api/me/passkeys', undefined, other.token)).json().passkeys.length, 0);
  assert.equal((await call('GET', '/api/me/passkeys', undefined, me.token)).json().passkeys.length, 1);
  // No session, no list.
  assert.equal((await call('GET', '/api/me/passkeys')).statusCode, 401);
  assert.equal((await call('POST', '/api/me/passkeys/options')).statusCode, 401);
});

test('M365-2: Android names its signing key as the origin — the store keys pass, on Android only as iOS does', async () => {
  const me = await member();
  const playKey = androidFingerprints('')[0] ?? '';
  const { phone, stored } = await enable(me.token, new SoftAuthenticator(RP), androidOrigin(playKey), 'android');
  assert.equal(stored.statusCode, 201, stored.body);
  assert.equal(stored.json().passkeys[0].platform, 'android');
  const previous = androidFingerprints('')[2] ?? '';
  const signed = await signIn(phone, { origin: androidOrigin(previous), counter: 1, platform: 'android' });
  assert.equal(signed.answer.statusCode, 200, signed.answer.body);
  assert.equal(signed.answer.json().me.id, me.id);
});

test('M365-2: the member lists his devices and switches one off; a removed passkey no longer signs in', async () => {
  const me = await member();
  const iphone = await enable(me.token);
  const ipad = await enable(me.token);
  assert.equal(ipad.stored.json().passkeys.length, 2);
  // What the phone's keychain is told on a removal: the site and the account's handle (never the contact's data).
  assert.equal(ipad.stored.json().rpId, RP);
  assert.equal(Buffer.from(ipad.stored.json().userId, 'base64url').toString(), `club-${me.id}`);
  // The second «تفعيل» was told about the first key, so the same keychain is never asked twice.
  assert.deepEqual(ipad.options.options.excludeCredentials.map((item: { id: string }) => item.id), [iphone.phone.id]);
  const list = ipad.stored.json().passkeys as { id: number; credentialId: string }[];
  const first = list.find((row) => row.credentialId === iphone.phone.id);
  // Another member cannot remove it.
  const other = await member();
  const foreign = await call('DELETE', `/api/me/passkeys/${first?.id}`, undefined, other.token);
  assert.equal(foreign.statusCode, 200);
  assert.equal((await call('GET', '/api/me/passkeys', undefined, me.token)).json().passkeys.length, 2);
  const removed = await call('DELETE', `/api/me/passkeys/${first?.id}`, undefined, me.token);
  assert.deepEqual([removed.statusCode, removed.json().passkeys.length, removed.json().passkeys[0].credentialId], [200, 1, ipad.phone.id]);
  const gone = await signIn(iphone.phone, { counter: 1 });
  assert.deepEqual([gone.answer.statusCode, gone.answer.json().error.code], [404, 'passkey_unknown']);
  assert.equal((await signIn(ipad.phone, { counter: 1 })).answer.statusCode, 200);
  const all = await call('DELETE', '/api/me/passkeys/all', undefined, me.token);
  assert.deepEqual([all.statusCode, all.json().passkeys.length], [200, 0]);
  assert.equal((await signIn(ipad.phone, { counter: 2 })).answer.statusCode, 404);
  assert.equal((await call('DELETE', '/api/me/passkeys/not-a-number', undefined, me.token)).statusCode, 400);
});

test('M365-2: an account deleted from the dashboard (M216) loses its passkeys and its sessions', async () => {
  const admin = await member();
  const target = await member();
  const contacts = (hub as unknown as { state: { contacts: Map<number, { role: string }> } }).state.contacts;
  const row = contacts.get(target.id);
  if (row) row.role = 'member';
  const { phone, stored } = await enable(target.token);
  assert.equal(stored.statusCode, 201, stored.body);
  const back = await signIn(phone, { counter: 1 });
  assert.equal(back.answer.statusCode, 200, back.answer.body);
  const deleted = await call('POST', `/api/admin/accounts/${target.id}/delete`, { note: 'مخالفة شروط الاستخدام', confirm: true }, admin.token);
  assert.equal(deleted.statusCode, 200, deleted.body);
  assert.equal((await call('GET', '/api/me', undefined, back.answer.json().token)).statusCode, 401, 'the passkey session ended with the others');
  const after = await signIn(phone, { counter: 2 });
  assert.deepEqual([after.answer.statusCode, after.answer.json().error.code], [404, 'passkey_unknown']);
});

test('M365-2: the sign-in routes are rate-limited by address', async () => {
  const hit = () => built.app.inject({ method: 'POST', url: '/api/auth/passkey/verify', payload: { stepToken: 'x'.repeat(40), response: {} }, remoteAddress: '10.99.0.1', headers: { 'x-app-platform': 'ios' } });
  const codes: number[] = [];
  for (let n = 0; n < 21; n += 1) codes.push((await hit()).statusCode);
  assert.deepEqual([codes.slice(0, 20).every((code) => code === 400), codes[20]], [true, 429]);
});

test('M365-2: a passkey stands in for the WhatsApp code of a new sign-in, in `strict` too (M203)', async () => {
  const strict = await buildApp({ config: loadConfig({ ...on, PHONE_CODE_MODE: 'strict' }), kv, hub, mailer, fetchImpl });
  try {
    const me = await member();
    const { phone } = await enable(me.token);
    await call('POST', '/api/auth/logout', {}, me.token);
    wa.codes.length = 0;
    // The password alone is not enough on a new sign-in: the WhatsApp code is asked and sent.
    const byPassword = await call('POST', '/api/auth/login', { login: `m365.${seq}@gmail.com`, password: 'secret123' }, undefined, strict);
    assert.equal(byPassword.statusCode, 200, byPassword.body);
    assert.equal(byPassword.json().phoneStep, true);
    assert.equal(byPassword.json().token, undefined);
    assert.equal(wa.codes.length, 1);
    // The face alone is: a session at once, no step, and not one more message leaves.
    const options = await call('POST', '/api/auth/passkey/options', undefined, undefined, strict);
    const answer = await call('POST', '/api/auth/passkey/verify', { stepToken: options.json().stepToken, response: phone.get(options.json().options, { origin: ORIGIN }) }, undefined, strict);
    assert.equal(answer.statusCode, 200, answer.body);
    assert.equal(answer.json().phoneStep, undefined);
    assert.equal(typeof answer.json().token, 'string');
    assert.equal(answer.json().me.id, me.id);
    assert.equal(wa.codes.length, 1);
    // That session is a full one: nothing is left to confirm before the account answers.
    assert.equal((await call('GET', '/api/me', undefined, answer.json().token, strict)).statusCode, 200);
  } finally {
    await strict.app.close();
  }
});

test('M365-2: with «حماية إضافية» on, the face is enough — the password and the WhatsApp code still stop at the authenticator', async () => {
  const me = await member();
  const { phone } = await enable(me.token);
  // The member switches the authenticator on.
  const setup = await call('POST', '/api/me/totp/setup', {}, me.token);
  assert.equal(setup.statusCode, 200, setup.body);
  const confirmed = await call('POST', '/api/me/totp/confirm', { setupToken: setup.json().setupToken, code: totpCode(setup.json().secret as string) }, me.token);
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  await call('POST', '/api/auth/logout', {}, me.token);

  // By password: no session, the authenticator step.
  const byPassword = await call('POST', '/api/auth/login', { login: `m365.${seq}@gmail.com`, password: 'secret123' });
  assert.equal(byPassword.statusCode, 200, byPassword.body);
  assert.equal(byPassword.json().totp, true, 'the password still waits for the authenticator code');
  assert.equal(byPassword.json().token, undefined);

  // By WhatsApp code: the same.
  wa.codes.length = 0;
  const started = await call('POST', '/api/auth/code-login/start', { phone: `05365${String(10000 + seq)}`, country: 'sa' });
  assert.equal(started.statusCode, 200, started.body);
  const byCode = await call('POST', '/api/auth/code-login/verify', { stepToken: started.json().stepToken, code: wa.codes[0] });
  assert.equal(byCode.statusCode, 200, byCode.body);
  assert.equal(byCode.json().totp, true, 'the WhatsApp code still waits for the authenticator code');
  assert.equal(byCode.json().token, undefined);

  // By face: a session at once, no authenticator step.
  const { answer } = await signIn(phone);
  assert.equal(answer.statusCode, 200, answer.body);
  assert.equal(answer.json().totp, undefined);
  assert.equal(typeof answer.json().token, 'string');
  assert.equal(answer.json().me.id, me.id);
  assert.equal((await call('GET', '/api/me', undefined, answer.json().token)).statusCode, 200);
  // The protection itself is untouched: still on for this account.
  assert.equal((await call('GET', '/api/me/totp', undefined, answer.json().token)).json().enabled, true);
});
