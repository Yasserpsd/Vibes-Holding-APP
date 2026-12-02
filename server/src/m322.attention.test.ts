import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { ATTENTION_DIGEST_KEY, AttentionService } from './attention/service.js';
import { loadConfig } from './config.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { HubBody, HubClient, HubOp, HubResponse } from './hub/types.js';
import type { Mail, Mailer } from './mail/mailer.js';
import { riyadhDayStart, riyadhDay } from './riyadh.js';
import { MemoryKV } from './store.js';

// M322 (owner, 2026-12-02): the counters beside the dashboard's sections (what nobody of the team touched yet),
// the morning mail that names them once a day, and the mail for a category-change request.
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'team@vcmem.com' });
const HOUR = 3_600_000;

class CaptureMailer implements Mailer {
  readonly configured = true;
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<boolean> {
    this.sent.push(mail);
    return true;
  }
}

class LeveledHub implements HubClient {
  readonly mode = 'mock' as const;
  readonly members = new Set<number>();
  private readonly inner = new MockHubClient();
  async call(op: HubOp, body: HubBody): Promise<HubResponse> {
    const response = await this.inner.call(op, body);
    const contact = response.contact;
    if (contact && this.members.has(contact.id)) return { ...response, contact: { ...contact, is_admin: 0, role: 'member' } };
    return response;
  }
}

const hub = new LeveledHub();
const mailer = new CaptureMailer();
let built: BuiltApp;
let app: BuiltApp['app'];
let memberToken = '';
let adminToken = '';

const bearer = (token?: string) => (token ? { authorization: `Bearer ${token}` } : {});
const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>, token?: string) => app.inject({ method, url, payload, headers: bearer(token) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let nextPhone = 7732200;
async function signUp(email: string): Promise<{ token: string; id: number }> {
  const registered = await send('POST', '/api/auth/register', {
    name: 'عضو نادي المستثمرين',
    country: 'sa',
    phone: `055${(nextPhone += 1)}`,
    email,
    password: 'secret123',
    persona: 'neutral',
    bio: 'حساب اختبار لعدّادات لوحة الإدارة في M322.',
  });
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await send('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return { token: verified.json().token as string, id: verified.json().me.id as number };
}

before(async () => {
  built = await buildApp({ config, kv: new MemoryKV(), hub, mailer });
  app = built.app;
  const member = await signUp('m322+member@gmail.com');
  memberToken = member.token;
  hub.members.add(member.id);
  await get('/api/me?fresh=1', memberToken);
  adminToken = (await signUp('m322.admin@gmail.com')).token;
});

after(async () => {
  await app.close();
});

test('the counters are the dashboard’s alone and start at zero', async () => {
  assert.equal((await get('/api/admin/attention')).statusCode, 401);
  assert.equal((await get('/api/admin/attention', memberToken)).statusCode, 403);
  const answer = await get('/api/admin/attention', adminToken);
  assert.equal(answer.statusCode, 200, answer.body);
  const body = answer.json() as { counts: Record<string, number>; total: number };
  for (const key of ['contacts', 'success', 'forms', 'requests', 'inbox', 'cards', 'hq', 'agenda', 'people', 'personas', 'workshops', 'affiliates', 'invites']) {
    assert.equal(body.counts[key], 0, key);
  }
  assert.equal(body.total, 0);
});

test('a member message raises «رسائل الأعضاء» until the team answers', async () => {
  const written = await send('POST', '/api/contact', { text: 'أرغب في معرفة تفاصيل خدمة مومنتوم.' }, memberToken);
  assert.equal(written.statusCode, 201, written.body);
  const counted = await built.attention.counts(Date.now(), true);
  assert.equal(counted.counts.inbox, 1);
  assert.equal(counted.total, 1);
});

test('one reading serves every open dashboard tab for a few seconds', async () => {
  let calls = 0;
  const service = new AttentionService({
    kv: new MemoryKV(),
    log: app.log,
    digest: () => undefined,
    sources: [
      { key: 'forms', label: 'نماذج التسجيل', count: async () => ((calls += 1), 3) },
      { key: 'cards', label: 'طلبات الكروت', count: async () => Promise.reject(new Error('store down')) },
    ],
  });
  const now = Date.now();
  const first = await service.counts(now);
  await service.counts(now + 5_000);
  assert.equal(calls, 1);
  // A store that fails reads as zero and hides nothing else.
  assert.deepEqual(first.counts, { forms: 3, cards: 0 });
  assert.equal(first.total, 3);
  await service.counts(now + 60_000);
  assert.equal(calls, 2);
});

test('the morning mail: once a day, in the morning, only when something waits', async () => {
  const kv = new MemoryKV();
  const mails: { rows: { label: string; count: number }[]; total: number }[] = [];
  let waiting = 2;
  const service = new AttentionService({
    kv,
    log: app.log,
    digest: (rows, total) => mails.push({ rows, total }),
    sources: [
      { key: 'contacts', label: 'طلبات التواصل', count: async () => waiting },
      { key: 'forms', label: 'نماذج التسجيل', count: async () => 0 },
    ],
  });
  const dayStart = riyadhDayStart(riyadhDay(Date.now()));
  assert.equal(await service.run(dayStart + 3 * HOUR), 'outside_morning');
  assert.equal(await service.run(dayStart + 20 * HOUR), 'outside_morning');
  assert.equal(await service.run(dayStart + 9 * HOUR + 60_000), 'sent');
  assert.deepEqual(mails, [{ rows: [{ label: 'طلبات التواصل', count: 2 }], total: 2 }]);
  assert.equal(await service.run(dayStart + 10 * HOUR), 'already_sent');
  assert.equal((await kv.get<{ day: string }>(ATTENTION_DIGEST_KEY))?.day, riyadhDay(dayStart + 9 * HOUR));
  // The next morning nothing waits: no mail, and none later that day either.
  waiting = 0;
  assert.equal(await service.run(dayStart + 33 * HOUR + 60_000), 'nothing_waits');
  waiting = 4;
  assert.equal(await service.run(dayStart + 34 * HOUR), 'already_sent');
  assert.equal(mails.length, 1);
});

test('the morning mail reaches the team with the section names and counts', async () => {
  mailer.sent.length = 0;
  built.notifier.attentionDigest([{ label: 'طلبات التواصل', count: 2 }, { label: 'شركاء النجاح', count: 1 }], 3);
  await settle();
  const mail = mailer.sent.find((entry) => entry.subject.includes('بانتظاركم في لوحة الإدارة'));
  assert.ok(mail, 'the digest mail');
  assert.deepEqual(mail.to, ['team@vcmem.com']);
  assert.match(mail.subject, /3 بانتظاركم/u);
  assert.match(mail.text, /طلبات التواصل: 2/u);
  assert.match(mail.text, /شركاء النجاح: 1/u);
});
