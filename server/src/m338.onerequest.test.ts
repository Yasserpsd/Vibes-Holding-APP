import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp, type BuiltApp } from './app.js';
import { loadConfig } from './config.js';
import { ensureFormsSeed, FORMS_CONTENT_KEY, FORMS_SEED, type FormsContent } from './forms/content.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { MemoryKV } from './store.js';

// M338 (owner, 2026-12-08: a member sent «شخصية ومسيرة» more than 12 times; «ميقدرش يقدم تاني غير لما يوصل رد من
// الإدارة», and the same for شركاء النجاح): one request at a time. The profile half is in m11.profiles.test.ts.
const base = { LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0', NOTIFY_EMAIL: 'team@example.com' };

const kv = new MemoryKV();
let built: BuiltApp;
let caller = 0;
const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, token?: string) =>
  built.app.inject({ method, url, payload, remoteAddress: `10.93.0.${(caller += 1) % 250}`, headers: token ? { authorization: `Bearer ${token}` } : {} });

async function account() {
  const body = { name: 'فهد القحطاني', country: 'sa', phone: '0552913388', email: 'm338@gmail.com', password: 'secret123', persona: 'entrepreneur', jobTitle: 'مؤسس شركة' };
  const registered = await call('POST', '/api/auth/register', body);
  assert.equal(registered.statusCode, 200, registered.body);
  const verified = await call('POST', '/api/auth/verify', { pendingToken: registered.json().pendingToken, code: MOCK_CODE });
  assert.equal(verified.statusCode, 200, verified.body);
  return verified.json().token as string;
}

before(async () => {
  built = await buildApp({ config: loadConfig(base), kv, hub: new MockHubClient() });
});

after(async () => {
  await built.app.close();
});

test('m338: the شركاء النجاح form takes one request at a time and reopens after the reply', async () => {
  const form = (await call('GET', '/api/forms/success-partners')).json().form;
  assert.equal(form.once, true);
  assert.equal(form.reopen, true);
});

test('m338: a stored block gains the rule and keeps everything the owner changed', async () => {
  const store = new MemoryKV();
  const stored: FormsContent = {
    ...FORMS_SEED,
    version: 12,
    forms: FORMS_SEED.forms.map((entry) => (entry.key === 'success-partners' ? { ...entry, once: false, reopen: undefined, title: 'عنوان كتبه المالك' } : entry.key === 'workshop' ? { ...entry, open: false } : entry)),
  };
  await store.set(FORMS_CONTENT_KEY, stored);
  assert.equal(await ensureFormsSeed(store), true);
  const now = await store.get<FormsContent>(FORMS_CONTENT_KEY);
  const partners = now?.forms.find((entry) => entry.key === 'success-partners');
  assert.deepEqual([now?.version, partners?.once, partners?.reopen, partners?.title], [FORMS_SEED.version, true, true, 'عنوان كتبه المالك']);
  // No other form is touched: the workshop stays once-only without reopening, and stays closed as the owner left it.
  const workshop = now?.forms.find((entry) => entry.key === 'workshop');
  assert.deepEqual([workshop?.once, workshop?.reopen, workshop?.open], [true, undefined, false]);
  assert.equal(await ensureFormsSeed(store), false);
});

test('m338: a closed request of a form that reopens leaves «mine», so the store builds show the form again', async () => {
  const token = await account();
  const mineOf = async () => ((await call('GET', '/api/forms/mine', undefined, token)).json().submissions as { formKey: string; open: boolean }[]).map((entry) => [entry.formKey, entry.open]);
  const sent = await call('POST', '/api/forms/founder-meeting', { answers: { method: 'عن بُعد عبر الإنترنت' } }, token);
  assert.equal(sent.statusCode, 201, sent.body);
  assert.deepEqual(await mineOf(), [['founder-meeting', true]]);
  // Under review still holds the form shut.
  const id = sent.json().submission.id as string;
  assert.equal((await call('POST', `/api/admin/forms/${id}/status`, { status: 'in_progress' }, token)).statusCode, 200);
  assert.deepEqual(await mineOf(), [['founder-meeting', true]]);
  assert.equal((await call('POST', '/api/forms/founder-meeting', { answers: { method: 'عن بُعد عبر الإنترنت' } }, token)).statusCode, 409);
  // The management answered: the entry is gone from the answer and the next request is taken.
  assert.equal((await call('POST', `/api/admin/forms/${id}/status`, { status: 'rejected' }, token)).statusCode, 200);
  assert.deepEqual(await mineOf(), []);
  assert.equal((await call('POST', '/api/forms/founder-meeting', { answers: { method: 'عن بُعد عبر الإنترنت' } }, token)).statusCode, 201);
  assert.deepEqual(await mineOf(), [['founder-meeting', true]]);
});
