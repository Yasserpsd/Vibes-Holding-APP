import assert from 'node:assert/strict';
import { test } from 'node:test';

import Fastify from 'fastify';

import { appleAppSiteAssociation, assetLinks, deepLinkRoutes } from '../legal/deeplink.js';
import { MemoryKV } from '../store.js';
import { WhatsappClient, type WaTemplate } from './client.js';
import { WhatsappService } from './service.js';
import { defaultScreen } from './templates.js';

const silentLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
const BUTTON_URL = 'https://api.vibesholdingsa.com/go/{{1}}';

type Sent = { name: string; button: string | null };

/** Meta with the plain notice approved in ar + en and its linked twin approved in Arabic only. */
function build(twin: Record<string, string> = { ar: 'APPROVED' }): { service: WhatsappService; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const text = String(url);
    if (text.includes('/message_templates')) {
      const name = new URL(text).searchParams.get('name') ?? '';
      const states: Record<string, string> = name === 'club_inbox_notice' ? { ar: 'APPROVED', en: 'APPROVED' } : name === 'club_inbox_notice_go' ? twin : name === 'club_receipt' ? { ar: 'APPROVED' } : {};
      const data: WaTemplate[] = Object.entries(states).map(([language, status]) => ({
        name,
        language,
        status,
        category: 'MARKETING',
        components: [{ type: 'BODY', text: 'مرحبًا {{1}}، لديك إشعار.' }, ...(name.endsWith('_go') ? [{ type: 'BUTTONS', buttons: [{ type: 'URL', text: 'افتح في التطبيق', url: BUTTON_URL }] }] : [])],
      }));
      return new Response(JSON.stringify({ data }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { template: { name: string; components?: { type: string; parameters?: { text: string }[] }[] } };
    const button = body.template.components?.find((component) => component.type === 'button')?.parameters?.[0]?.text ?? null;
    sent.push({ name: body.template.name, button });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.m312-${sent.length}` }] }), { status: 200 });
  }) as typeof fetch;
  const client = new WhatsappClient({ token: 'EAAB-test-token-not-real-0312', phoneId: '111', wabaId: '222', fetchImpl });
  return { service: new WhatsappService({ kv: new MemoryKV(), log: silentLog, client, enabled: true }), sent };
}

test('M312: every message has the screen of its push', () => {
  assert.equal(defaultScreen('admin_message', 'post:abc123:77'), 'posts/abc123');
  assert.equal(defaultScreen('admin_message', null), 'inbox');
  assert.equal(defaultScreen('admin_message', 'post:1:2:u3', 'club_verify_number'), 'phone-confirm');
  assert.equal(defaultScreen('membership', null), 'membership');
  assert.equal(defaultScreen('code', null), null);
  assert.equal(defaultScreen('invoice', null), null);
});

test('M312: the linked twin carries the message screen; the plain notice goes out where the twin is not approved', async () => {
  const { service, sent } = build();
  await service.sendNotice('admin_message', { phone: '966500000001', lang: 'ar', name: 'Ahmed', ref: 'post:p1:5' });
  await service.sendNotice('admin_message', { phone: '966500000002', lang: 'en', name: 'Ahmed', ref: 'post:p1:6' });
  assert.deepEqual(sent, [
    { name: 'club_inbox_notice_go', button: 'posts/p1' },
    { name: 'club_inbox_notice', button: null },
  ]);
});

test("M312: the dashboard's chosen screen replaces the message itself", async () => {
  const { service, sent } = build();
  service.postLink = async (postId) => (postId === 'p2' ? 'persona' : null);
  await service.sendNotice('admin_message', { phone: '966500000003', lang: 'ar', name: 'Ahmed', ref: 'post:p2:5' });
  assert.equal(sent[0]?.button, 'persona');
});

test('M312: no twin at all = the old template unchanged', async () => {
  const { service, sent } = build({});
  await service.sendReceipt({ phone: '966500000004', lang: 'ar', amount: 10, service: 'x', invoiceNo: 1 });
  assert.deepEqual(sent, [{ name: 'club_receipt', button: null }]);
});

test('M312: AASA, assetlinks and /go answer; /go sends a phone to its store', async () => {
  const aasa = appleAppSiteAssociation() as { applinks: { details: { appID: string; paths: string[] }[] } };
  assert.ok(aasa.applinks.details.some((detail) => detail.appID === '2A6QQ55CX3.com.vcmem.investorsclub' && detail.paths.includes('/go/*')));
  const links = assetLinks('com.vcmem.investorsclub.preview=AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99,evil.app=AA') as { target: { package_name: string; sha256_cert_fingerprints: string[] } }[];
  assert.deepEqual(links.map((entry) => entry.target.package_name), ['com.vcmem.investorsclub', 'com.vcmem.investorsclub.preview']);
  assert.ok((links[0]?.target.sha256_cert_fingerprints.length ?? 0) >= 2);

  const app = Fastify();
  await app.register(deepLinkRoutes);
  try {
    const file = await app.inject({ method: 'GET', url: '/.well-known/apple-app-site-association' });
    assert.equal(file.statusCode, 200);
    assert.match(String(file.headers['content-type']), /application\/json/);
    const android = await app.inject({ method: 'GET', url: '/.well-known/assetlinks.json' });
    assert.equal(android.statusCode, 200);
    const iphone = await app.inject({ method: 'GET', url: '/go/posts/12', headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' } });
    assert.equal(iphone.statusCode, 302);
    assert.match(String(iphone.headers.location), /apps\.apple\.com/);
    const phone = await app.inject({ method: 'GET', url: '/go/persona', headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 15; SM-S918B)' } });
    assert.match(String(phone.headers.location), /play\.google\.com/);
    const desk = await app.inject({ method: 'GET', url: '/go/news', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0)' } });
    assert.equal(desk.statusCode, 200);
    assert.match(desk.body, /App Store/);
  } finally {
    await app.close();
  }
});

// 2026-12-03: club_welcome_go has a body without variables; the sender then left the button's value out and Meta
// refused every welcome with #131008 «Button at index 0 of type Url requires a parameter».
test('a linked template whose body has no variables still sends its button value', async () => {
  const bodies: { template: { components?: { type: string; sub_type?: string; index?: string; parameters?: { text: string }[] }[] } }[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')));
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.welcome' }] }), { status: 200 });
  }) as typeof fetch;
  const client = new WhatsappClient({ token: 'EAAB-test-token-not-real-0312', phoneId: '111', wabaId: '222', fetchImpl });
  await client.sendTemplate({ to: '966551234567', template: 'club_welcome_go', language: 'en', bodyParams: [], codeButton: 'inbox' });
  assert.deepEqual(bodies[0]?.template.components, [{ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'inbox' }] }]);
  // A plain template without variables still sends no components at all.
  await client.sendTemplate({ to: '966551234567', template: 'club_welcome', language: 'en', bodyParams: [] });
  assert.equal(bodies[1]?.template.components, undefined);
});
