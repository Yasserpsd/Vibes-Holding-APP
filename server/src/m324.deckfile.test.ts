import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ensureFormsSeed, FORMS_CONTENT_KEY, FORMS_SEED, type FormsContent } from './forms/content.js';
import { MemoryKV } from './store.js';

// M324 (owner, 2026-12-02: «خلّي رفع ملف العرض إجباري في نموذج شركاء النجاح»): production holds a STORED forms block
// (the owner edits it from the dashboard), so the change must reach that block without writing over his edits.

/** The block as production held it before M324: v11, the pitch file optional, the form open to guests. */
function storedV11(): FormsContent {
  const forms = structuredClone(FORMS_SEED.forms).map((form) => {
    if (form.key !== 'success-partners') return form;
    return {
      ...form,
      access: 'everyone' as const,
      // An edit of the owner's that must survive.
      intro: 'نص عدّله المالك من لوحة الإدارة.',
      fields: form.fields.map((field) => (field.key === 'deckFile' ? { ...field, required: false, label: 'ملف العرض التقديمي (اختياري): PDF فقط' } : field)),
    };
  });
  // Another edit of the owner's: the workshop closed.
  return { forms: forms.map((form) => (form.key === 'workshop' ? { ...form, open: false } : form)), version: 11, updatedAt: '2026-11-29T00:00:00.000Z' };
}

test('the seed itself: the pitch file is required and the form needs the account', () => {
  const form = FORMS_SEED.forms.find((entry) => entry.key === 'success-partners');
  const field = form?.fields.find((entry) => entry.key === 'deckFile');
  assert.equal(form?.access, 'signedIn');
  assert.equal(field?.required, true);
  assert.equal(field?.type, 'file');
  assert.doesNotMatch(field?.label ?? '', /اختياري/);
});

test('a stored v11 block is patched, and the owner’s own edits stay', async () => {
  const kv = new MemoryKV();
  await kv.set(FORMS_CONTENT_KEY, storedV11());
  assert.equal(await ensureFormsSeed(kv), true);
  const after = await kv.get<FormsContent>(FORMS_CONTENT_KEY);
  assert.equal(after?.version, FORMS_SEED.version);
  const form = after?.forms.find((entry) => entry.key === 'success-partners');
  const field = form?.fields.find((entry) => entry.key === 'deckFile');
  assert.equal(form?.access, 'signedIn');
  assert.equal(field?.required, true);
  // His wording is kept; only the word «(اختياري)» leaves it.
  assert.equal(field?.label, 'ملف العرض التقديمي: PDF فقط');
  assert.equal(form?.intro, 'نص عدّله المالك من لوحة الإدارة.');
  assert.equal(after?.forms.find((entry) => entry.key === 'workshop')?.open, false);
  // M324 left the website line alone; M360 (v17) made it a required link-or-«لا يوجد» and took «(اختياري)» off it.
  const website = form?.fields.find((entry) => entry.key === 'website');
  assert.equal(website?.required, true);
  assert.doesNotMatch(website?.label ?? '', /اختياري/);
  assert.equal(after?.forms.length, FORMS_SEED.forms.length);
});

test('the patch runs once: a later edit of the owner’s is not undone at the next boot', async () => {
  const kv = new MemoryKV();
  await kv.set(FORMS_CONTENT_KEY, storedV11());
  await ensureFormsSeed(kv);
  const edited = (await kv.get<FormsContent>(FORMS_CONTENT_KEY))!;
  // The owner makes the file optional again from the dashboard.
  const loosened: FormsContent = {
    ...edited,
    forms: edited.forms.map((form) => (form.key === 'success-partners' ? { ...form, fields: form.fields.map((field) => (field.key === 'deckFile' ? { ...field, required: false } : field)) } : form)),
  };
  await kv.set(FORMS_CONTENT_KEY, loosened);
  assert.equal(await ensureFormsSeed(kv), false);
  const kept = await kv.get<FormsContent>(FORMS_CONTENT_KEY);
  assert.equal(kept?.forms.find((entry) => entry.key === 'success-partners')?.fields.find((entry) => entry.key === 'deckFile')?.required, false);
});
