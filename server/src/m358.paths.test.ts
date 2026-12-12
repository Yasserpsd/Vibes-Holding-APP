import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FORMS_CONTENT_KEY, FORMS_SEED, PATH_FIELDS, SUCCESS_PARTNERS_PATHS_NOTICE, ensureFormsSeed, getFormsContent, type FormsContent } from './forms/content.js';
import { MemoryKV } from './store.js';

const partners = (block: FormsContent | null) => block?.forms.find((entry) => entry.key === 'success-partners');

test('m358: the seed ends with the two paths, both required to tap, under a heading and a notice', () => {
  const form = partners(FORMS_SEED);
  assert.match(form?.pathsTitle ?? '', /آلية تقييم وعرض مشاريع رواد الأعمال/);
  assert.match(form?.pathsNotice ?? '', /^تنويه:/);
  const last = form?.fields.slice(-2) ?? [];
  assert.deepEqual(last.map((field) => field.key), ['pathEvents', 'pathBank']);
  assert.deepEqual(last.map((field) => [field.type, field.required]), [['agree', true], ['agree', true]]);
  // The first line of each label is the path's title: an older app shows it all as one tick box.
  assert.match(last[0]?.label.split('\n')[0] ?? '', /^المسار الأول:/);
  assert.match(last[1]?.label.split('\n')[0] ?? '', /^المسار الثاني:/);
  assert.match(last[0]?.label ?? '', /بين 8 و10 من أصل 10/);
});

test('m358: a stored v15 block gains the paths at the end, once, and keeps what the owner wrote', async () => {
  const kv = new MemoryKV();
  const stored: FormsContent = {
    ...FORMS_SEED,
    version: 15,
    forms: FORMS_SEED.forms.map((entry) => {
      if (entry.key !== 'success-partners') return entry;
      const { pathsTitle: _title, pathsNotice: _notice, ...rest } = entry;
      return { ...rest, title: 'عنوان كتبه المالك', fields: entry.fields.filter((field) => !PATH_FIELDS.some((path) => path.key === field.key)) };
    }),
  };
  await kv.set(FORMS_CONTENT_KEY, stored);
  assert.equal(await ensureFormsSeed(kv), true);
  const form = partners(await kv.get<FormsContent>(FORMS_CONTENT_KEY));
  assert.equal(form?.title, 'عنوان كتبه المالك');
  assert.equal(form?.pathsNotice, SUCCESS_PARTNERS_PATHS_NOTICE);
  const keys = form?.fields.map((field) => field.key) ?? [];
  assert.deepEqual(keys.slice(-2), ['pathEvents', 'pathBank']);
  assert.equal(keys.filter((key) => key.startsWith('path')).length, 2);

  // A notice the owner emptied and a path he reworded survive the next seed.
  const edited = (await kv.get<FormsContent>(FORMS_CONTENT_KEY)) as FormsContent;
  await kv.set(FORMS_CONTENT_KEY, {
    ...edited,
    version: 15,
    forms: edited.forms.map((entry) =>
      entry.key === 'success-partners' ? { ...entry, pathsNotice: '', fields: entry.fields.map((field) => (field.key === 'pathBank' ? { ...field, label: 'نص المالك' } : field)) } : entry,
    ),
  });
  await ensureFormsSeed(kv);
  const kept = partners(await kv.get<FormsContent>(FORMS_CONTENT_KEY));
  assert.equal(kept?.pathsNotice, '');
  assert.equal(kept?.fields.find((field) => field.key === 'pathBank')?.label, 'نص المالك');
});

test('m358: the English app reads the heading, the notice and both paths in English', async () => {
  const kv = new MemoryKV();
  await ensureFormsSeed(kv);
  const form = partners(await getFormsContent(kv, 'en'));
  assert.match(form?.pathsTitle ?? '', /Evaluation and Presentation/);
  assert.match(form?.pathsNotice ?? '', /^Notice:/);
  assert.match(form?.fields.find((field) => field.key === 'pathEvents')?.label ?? '', /^Path One: .*\n.*8–10 out of 10/);
  assert.match(form?.fields.find((field) => field.key === 'pathBank')?.label ?? '', /^Path Two: Listing in the Projects Bank\n/);
});
