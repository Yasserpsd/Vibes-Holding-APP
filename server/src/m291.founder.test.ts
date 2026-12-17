import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { ensureFormsSeed, FORMS_CONTENT_KEY, FORMS_SEED, type FormsContent } from './forms/content.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import type { Mail, Mailer } from './mail/mailer.js';
import { MemoryKV } from './store.js';

// M291 (owner, 2026-11-29: «طلب التواصل مع المؤسس… ويبقي فقط يدوس علي بوتون لان بالفعل عندي كل بياناته», «لكل الناس اي
// حد عنده حساب في التطبيق»): the founder's meeting is one tap — the account supplies everything but how to meet.
const base = { LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'team@example.com' };

class CaptureMailer implements Mailer {
  readonly configured = true;
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<boolean> {
    this.sent.push(mail);
    return true;
  }
}

const kv = new MemoryKV();
const hub = new MockHubClient();
const mailer = new CaptureMailer();
let built: BuiltApp;
let caller = 0;
const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, token?: string) =>
  built.app.inject({ method, url, payload, remoteAddress: `10.91.0.${(caller += 1) % 250}`, headers: token ? { authorization: `Bearer ${token}` } : {} });

async function account() {
  const body = { name: 'ماجد العتيبي', country: 'sa', phone: '0552912345', email: 'm291@gmail.com', password: 'secret123', persona: 'investor', jobTitle: 'مدير استثمار' };
  const registered = await call('POST', '/api/auth/register', body);
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return verified.json().token as string;
}

before(async () => {
  built = await buildApp({ config: loadConfig(base), kv, hub, mailer });
});

after(async () => {
  await built.app.close();
});

test('m291: the founder page reads its words, its video and its two ways to meet, in both languages', async () => {
  const form = (await call('GET', '/api/forms/founder-meeting')).json().form;
  assert.equal(form.title, 'لقاء مع المؤسس');
  assert.equal(form.video, 'Cgyc2hzwqok');
  assert.equal(form.access, 'signedIn');
  assert.deepEqual(form.fields.map((field: { key: string }) => field.key), ['method']);
  assert.equal(form.fields[0].options.length, 2);
  const english = (await call('GET', '/api/forms/founder-meeting?lang=en')).json().form;
  assert.equal(english.title, 'Meet the founder');
  assert.deepEqual(english.fields[0].options, ['In person at the club venue in Riyadh', 'Online']);
});

test('m291: one tap sends the request with the account behind it; a second one waits for the first', async () => {
  const guest = await call('POST', '/api/forms/founder-meeting', { answers: { method: 'عن بُعد عبر الإنترنت' } });
  assert.equal(guest.statusCode, 401);
  const token = await account();
  const sent = await call('POST', '/api/forms/founder-meeting', { answers: { method: 'عن بُعد عبر الإنترنت' } }, token);
  assert.equal(sent.statusCode, 201, sent.body);
  assert.equal(sent.json().submission.open, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const mail = mailer.sent.find((entry) => entry.subject.includes('لقاء مع المؤسس') && entry.to.includes('team@example.com'));
  assert.ok(mail, 'the management is mailed');
  assert.match(mail.text ?? '', /ماجد العتيبي/);
  assert.match(mail.text ?? '', /عن بُعد عبر الإنترنت/);
  // The English app sends the choice it shows.
  const again = await call('POST', '/api/forms/founder-meeting', { answers: { method: 'Online' } }, token);
  assert.deepEqual([again.statusCode, again.json().error.code], [409, 'already_registered']);
  const mine = (await call('GET', '/api/forms/mine', undefined, token)).json().submissions;
  assert.deepEqual(mine.map((entry: { formKey: string; open: boolean }) => [entry.formKey, entry.open]), [['founder-meeting', true]]);
  // Once the management closes it, the next request is taken.
  // The mock hub makes every sign-up an admin, so the same session closes the request from the dashboard's route.
  const closed = await call('POST', '/api/admin/forms/' + sent.json().submission.id + '/status', { status: 'done' }, token);
  assert.equal(closed.statusCode, 200, closed.body);
  const next = await call('POST', '/api/forms/founder-meeting', { answers: { method: 'حضوريًّا في مقر النادي بالرياض' } }, token);
  assert.equal(next.statusCode, 201, next.body);
});

test('m291: a stored forms block keeps what the owner changed and only gains the new form', async () => {
  const store = new MemoryKV();
  const stored: FormsContent = { ...FORMS_SEED, version: 10, forms: FORMS_SEED.forms.filter((form) => form.key !== 'founder-meeting').map((form) => (form.key === 'workshop' ? { ...form, open: false } : form)) };
  await store.set(FORMS_CONTENT_KEY, stored);
  assert.equal(await ensureFormsSeed(store), true);
  const now = await store.get<FormsContent>(FORMS_CONTENT_KEY);
  assert.equal(now?.version, FORMS_SEED.version);
  assert.equal(now?.forms.find((form) => form.key === 'workshop')?.open, false);
  assert.ok(now?.forms.some((form) => form.key === 'founder-meeting'));
  assert.equal(await ensureFormsSeed(store), false);
});
