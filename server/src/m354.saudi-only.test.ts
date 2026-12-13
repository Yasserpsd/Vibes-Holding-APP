import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CR_FILE_FIELD, FORMS_CONTENT_KEY, FORMS_SEED, SUCCESS_PARTNERS_SCOPE, ensureFormsSeed, getFormsContent, type FormsContent } from './forms/content.js';
import { MemoryKV } from './store.js';

const partners = (block: FormsContent | null) => block?.forms.find((entry) => entry.key === 'success-partners');

test('m354: the seed says «inside Saudi Arabia only» twice and asks for the register after the pitch file', () => {
  const form = partners(FORMS_SEED);
  assert.match(form?.scopeNotice ?? '', /داخل المملكة العربية السعودية/);
  assert.match(form?.abroadNotice ?? '', /رقم جوالك من خارج المملكة/);
  const keys = form?.fields.map((field) => field.key) ?? [];
  assert.equal(keys.indexOf('crFile'), keys.indexOf('deckFile') + 1);
  assert.deepEqual([CR_FILE_FIELD.type, CR_FILE_FIELD.required], ['file', true]);
  // M360: the register alone — the articles of association got a field of their own (m360.companyData.test.ts).
  assert.match(CR_FILE_FIELD.label, /^السجل التجاري:/);
});

test('m354: a stored v14 block gains the notices and the field, and keeps what the owner wrote', async () => {
  const kv = new MemoryKV();
  const stored: FormsContent = {
    ...FORMS_SEED,
    version: 14,
    forms: FORMS_SEED.forms.map((entry) => {
      if (entry.key !== 'success-partners') return entry;
      const { scopeNotice: _scope, abroadNotice: _abroad, ...rest } = entry;
      return { ...rest, title: 'عنوان كتبه المالك', fields: entry.fields.filter((field) => field.key !== 'crFile') };
    }),
  };
  await kv.set(FORMS_CONTENT_KEY, stored);
  assert.equal(await ensureFormsSeed(kv), true);
  const form = partners(await kv.get<FormsContent>(FORMS_CONTENT_KEY));
  assert.equal(form?.title, 'عنوان كتبه المالك');
  assert.equal(form?.scopeNotice, SUCCESS_PARTNERS_SCOPE);
  const keys = form?.fields.map((field) => field.key) ?? [];
  assert.equal(keys.indexOf('crFile'), keys.indexOf('deckFile') + 1);
  assert.equal(keys.filter((key) => key === 'crFile').length, 1);

  // A notice the owner emptied, and a field he made optional, survive the next seed.
  const edited = await kv.get<FormsContent>(FORMS_CONTENT_KEY);
  await kv.set(FORMS_CONTENT_KEY, {
    ...(edited as FormsContent),
    version: 14,
    forms: (edited as FormsContent).forms.map((entry) =>
      entry.key === 'success-partners' ? { ...entry, abroadNotice: '', fields: entry.fields.map((field) => (field.key === 'crFile' ? { ...field, required: false } : field)) } : entry,
    ),
  });
  await ensureFormsSeed(kv);
  const kept = partners(await kv.get<FormsContent>(FORMS_CONTENT_KEY));
  assert.equal(kept?.abroadNotice, '');
  assert.equal(kept?.fields.find((field) => field.key === 'crFile')?.required, false);
});

test('m354: the English app reads both notices and the field in English', async () => {
  const kv = new MemoryKV();
  await ensureFormsSeed(kv);
  const form = partners(await getFormsContent(kv, 'en'));
  assert.match(form?.scopeNotice ?? '', /inside the Kingdom of Saudi Arabia/);
  assert.match(form?.abroadNotice ?? '', /mobile number/);
  assert.match(form?.fields.find((field) => field.key === 'crFile')?.label ?? '', /^Commercial registration:/);
});
