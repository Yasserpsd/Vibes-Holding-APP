import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RequestError } from './auth/guard.js';
import type { Me } from './auth/service.js';
import { APP_FIELDS, ARTICLES_FILE_FIELD, CR_FILE_FIELD, FORMS_CONTENT_KEY, FORMS_SEED, NONE_ANSWER, ensureFormsSeed, getFormsContent, isNoneAnswer, type FormFieldDef, type FormsContent } from './forms/content.js';
import { FormsService } from './forms/service.js';
import type { Notifier } from './mail/notify.js';
import { MemoryKV } from './store.js';

// M360 (owner, 2026-12-13, after a call with a programme client): شركاء النجاح takes the register AND the articles,
// the website as a link or «لا يوجد», and asks whether the venture has an app — with one, each store is a link or
// «لا يوجد» and the «build me an app» tick leaves the form.

const partners = (block: FormsContent | null) => block?.forms.find((entry) => entry.key === 'success-partners');
const fieldOf = (block: FormsContent | null, key: string): FormFieldDef | undefined => partners(block)?.fields.find((field) => field.key === key);

test('m360: the seed asks for both papers, the website and the app, in the form’s own order', () => {
  const keys = partners(FORMS_SEED)?.fields.map((field) => field.key) ?? [];
  const at = (key: string) => keys.indexOf(key);
  assert.deepEqual(keys.slice(at('deckFile'), at('wantApp') + 1), ['deckFile', 'crFile', 'articlesFile', 'website', 'wantWebsite', 'hasApp', 'androidLink', 'iosLink', 'wantApp']);
  assert.match(CR_FILE_FIELD.label, /^السجل التجاري:/);
  assert.deepEqual([ARTICLES_FILE_FIELD.type, ARTICLES_FILE_FIELD.required], ['file', true]);
  assert.match(ARTICLES_FILE_FIELD.label, /^عقد التأسيس:/);

  const website = fieldOf(FORMS_SEED, 'website');
  assert.deepEqual([website?.required, website?.orNone], [true, true]);
  assert.doesNotMatch(website?.label ?? '', /اختياري/);
  assert.deepEqual(fieldOf(FORMS_SEED, 'wantWebsite')?.showIf, { key: 'website', none: true });

  const hasApp = fieldOf(FORMS_SEED, 'hasApp');
  assert.deepEqual([hasApp?.type, hasApp?.required, hasApp?.options], ['select', true, ['نعم', 'لا']]);
  for (const key of ['androidLink', 'iosLink']) {
    const link = fieldOf(FORMS_SEED, key);
    // `required` stays false: an app that does not know `showIf` must not block a venture with no app.
    assert.deepEqual([link?.required, link?.requiredIfShown, link?.orNone, link?.showIf], [false, true, true, { key: 'hasApp', option: 0 }], key);
    assert.match(link?.placeholder ?? '', /لا يوجد/);
  }
  assert.deepEqual(fieldOf(FORMS_SEED, 'wantApp')?.showIf, { key: 'hasApp', option: 1 });
});

/** The block as v16 stored it: one «register or articles» attachment, an optional website, no app question. */
function storedV16(): FormsContent {
  const added = new Set([ARTICLES_FILE_FIELD.key, ...APP_FIELDS.map((field) => field.key)]);
  return {
    ...FORMS_SEED,
    version: 16,
    forms: FORMS_SEED.forms.map((entry) => {
      if (entry.key !== 'success-partners') return entry;
      const fields = entry.fields
        .filter((field) => !added.has(field.key))
        .map((field): FormFieldDef => {
          if (field.key === 'crFile') return { ...field, label: 'السجل التجاري أو عقد التأسيس: ملف PDF أو صورة' };
          if (field.key === 'website') return { key: 'website', label: 'الموقع الإلكتروني لشركتك أو مشروعك (اختياري)', type: 'text', required: false, latin: true };
          if (field.key === 'wantWebsite' || field.key === 'wantApp') {
            const { showIf: _rule, ...rest } = field;
            return rest;
          }
          return field;
        });
      return { ...entry, title: 'عنوان كتبه المالك', fields };
    }),
  };
}

test('m360: a stored v16 block gains the new fields once, and keeps what the owner wrote', async () => {
  const kv = new MemoryKV();
  await kv.set(FORMS_CONTENT_KEY, storedV16());
  assert.equal(await ensureFormsSeed(kv), true);
  const after = await kv.get<FormsContent>(FORMS_CONTENT_KEY);
  assert.equal(after?.version, FORMS_SEED.version);
  assert.equal(partners(after)?.title, 'عنوان كتبه المالك');
  assert.deepEqual(
    partners(after)?.fields.map((field) => field.key),
    partners(FORMS_SEED)?.fields.map((field) => field.key),
  );
  assert.equal(fieldOf(after, 'crFile')?.label, CR_FILE_FIELD.label);
  assert.deepEqual([fieldOf(after, 'website')?.required, fieldOf(after, 'website')?.orNone, fieldOf(after, 'website')?.label], [true, true, 'الموقع الإلكتروني لشركتك أو مشروعك']);
  assert.match(fieldOf(after, 'website')?.placeholder ?? '', /لا يوجد/);
  assert.deepEqual(fieldOf(after, 'wantWebsite')?.showIf, { key: 'website', none: true });
  assert.deepEqual(fieldOf(after, 'wantApp')?.showIf, { key: 'hasApp', option: 1 });

  // A register label the owner rewrote is his: only M354's own wording loses «أو عقد التأسيس».
  const edited = storedV16();
  await kv.set(FORMS_CONTENT_KEY, {
    ...edited,
    forms: edited.forms.map((entry) => (entry.key === 'success-partners' ? { ...entry, fields: entry.fields.map((field) => (field.key === 'crFile' ? { ...field, label: 'نص المالك' } : field)) } : entry)),
  });
  await ensureFormsSeed(kv);
  const kept = await kv.get<FormsContent>(FORMS_CONTENT_KEY);
  assert.equal(fieldOf(kept, 'crFile')?.label, 'نص المالك');
  assert.equal(partners(kept)?.fields.filter((field) => field.key === 'articlesFile').length, 1);
  // The patch runs once: the same block is left alone at the next boot.
  assert.equal(await ensureFormsSeed(kv), false);
});

test('m360: the English app reads the new questions in English', async () => {
  const kv = new MemoryKV();
  await ensureFormsSeed(kv);
  const english = await getFormsContent(kv, 'en');
  assert.deepEqual(fieldOf(english, 'hasApp')?.options, ['Yes', 'No']);
  for (const key of ['crFile', 'articlesFile', 'website', 'hasApp', 'androidLink', 'iosLink']) assert.doesNotMatch(fieldOf(english, key)?.label ?? 'ع', /[؀-ۿ]/, key);
  assert.match(fieldOf(english, 'androidLink')?.placeholder ?? '', /None/);
});

test('m360: «لا يوجد» is read in both languages and as the member may type it', () => {
  for (const word of ['لا يوجد', ' لايوجد ', '«لا يوجد»', 'None', 'none.', 'N/A', 'لا']) assert.equal(isNoneAnswer(word), true, word);
  for (const word of ['', 'example.com', 'نعم', 'لا يوجد موقع حاليًا']) assert.equal(isNoneAnswer(word), false, word);
});

const ANSWERS: Record<string, string> = {
  firstName: 'سالم',
  lastName: 'العتيبي',
  country: 'السعودية',
  city: 'الرياض',
  whatsapp: '+966500000001',
  email: 'salem@example.com',
  company: 'شركة تجربة',
  stage: 'بدأت بتحقيق دخل',
  sector: 'التجارة والتجزئة',
  summary: 'منصة تجارة متخصصة تبحث عن شركاء.',
  website: 'https://example.com',
  hasApp: 'لا',
  ownership: '1',
  nda: '1',
  pathEvents: '1',
  pathBank: '1',
};

let nextId = 100;
/** A fresh account per request: the form takes one request at a time (M338). */
const someone = (): Me => ({ id: (nextId += 1), name: 'سالم العتيبي', phone: '+966500000001', email: 'salem@example.com', personaLabel: '', membership: { status: 'none' } }) as unknown as Me;

async function rig() {
  const kv = new MemoryKV();
  await ensureFormsSeed(kv);
  // No attachment store: the three files are not asked for, the typed answers are.
  const service = new FormsService({ kv, notifier: { formSubmitted: () => undefined } as unknown as Notifier });
  const send = (answers: Record<string, string>, lang: 'ar' | 'en' = 'ar') => service.submit('success-partners', { ...ANSWERS, ...answers }, someone(), new Date(), lang);
  const refusedField = async (answers: Record<string, string>): Promise<string> => {
    try {
      await send(answers);
    } catch (cause) {
      if (cause instanceof RequestError && cause.code === 'invalid_field') return (cause.details as { field: string }).field;
      throw cause;
    }
    return '';
  };
  return { send, refusedField };
}

const valueOf = (submission: { answers: { key: string; value: string }[] }, key: string) => submission.answers.find((answer) => answer.key === key)?.value;

test('m360: the website is a link or «لا يوجد», and the «build me a website» tick lives only after «لا يوجد»', async () => {
  const { send, refusedField } = await rig();
  assert.equal(await refusedField({ website: '' }), 'website');
  assert.equal(await refusedField({ website: 'موقعنا قيد الإنشاء' }), 'website');

  // A venture with a website: the tick an older app still shows is not kept.
  const withSite = await send({ website: 'example.com', wantWebsite: '1' });
  assert.deepEqual([valueOf(withSite, 'website'), valueOf(withSite, 'wantWebsite')], ['example.com', 'لا']);

  const none = await send({ website: 'None', wantWebsite: '1' });
  assert.deepEqual([valueOf(none, 'website'), valueOf(none, 'wantWebsite')], [NONE_ANSWER, 'نعم']);
});

test('m360: the app question is required, and a venture with an app gives each store a link or «لا يوجد»', async () => {
  const { send, refusedField } = await rig();
  assert.equal(await refusedField({ hasApp: '' }), 'hasApp');
  assert.equal(await refusedField({ hasApp: 'ربما' }), 'hasApp');
  // «نعم» with nothing for the stores: the first one is asked for, then the second.
  assert.equal(await refusedField({ hasApp: 'نعم' }), 'androidLink');
  assert.equal(await refusedField({ hasApp: 'نعم', androidLink: 'https://play.google.com/store/apps/details?id=com.example.app' }), 'iosLink');
  assert.equal(await refusedField({ hasApp: 'نعم', androidLink: 'تطبيقنا', iosLink: 'لا يوجد' }), 'androidLink');

  // With an app, «build me an app» leaves the form: a tick sent anyway is recorded «لا».
  const withApp = await send({ hasApp: 'نعم', androidLink: 'https://play.google.com/store/apps/details?id=com.example.app', iosLink: 'لا يوجد', wantApp: '1' });
  assert.deepEqual(
    [valueOf(withApp, 'hasApp'), valueOf(withApp, 'androidLink'), valueOf(withApp, 'iosLink'), valueOf(withApp, 'wantApp')],
    ['نعم', 'https://play.google.com/store/apps/details?id=com.example.app', NONE_ANSWER, 'لا'],
  );

  // The English app sends the English choice; the rule is the same.
  assert.equal(await refusedField({ hasApp: 'Yes' }), 'androidLink');
  const english = await send({ hasApp: 'Yes', androidLink: 'none', iosLink: 'apps.apple.com/app/id123' }, 'en');
  assert.deepEqual([valueOf(english, 'androidLink'), valueOf(english, 'iosLink')], [NONE_ANSWER, 'apps.apple.com/app/id123']);
});

test('m360: a venture without an app is asked for no store link, and may ask the programme for one', async () => {
  const { send } = await rig();
  // An older app shows the two link fields to everyone: whatever was typed there is not kept.
  const noApp = await send({ hasApp: 'لا', androidLink: 'كلام', iosLink: '', wantApp: '1' });
  assert.deepEqual([valueOf(noApp, 'hasApp'), valueOf(noApp, 'androidLink'), valueOf(noApp, 'iosLink'), valueOf(noApp, 'wantApp')], ['لا', '', '', 'نعم']);
});
