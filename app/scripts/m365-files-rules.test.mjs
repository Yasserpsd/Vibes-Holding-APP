// M365-17 «ملفاتي»: a form's file field fills itself from its own shelf. Run inside app/: node --test scripts/m365-files-rules.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const { fileForField, kindForLabel } = await import('../src/lib/fileShelf.ts');

test('M365-17 a field names its shelf by its label, Arabic and English', () => {
  assert.equal(kindForLabel('السجل التجاري: ملف PDF أو صورة'), 'cr');
  assert.equal(kindForLabel('Commercial registration: PDF or picture'), 'cr');
  assert.equal(kindForLabel('عقد التأسيس: ملف PDF أو صورة'), 'articles');
  assert.equal(kindForLabel('Articles of association: PDF or picture'), 'articles');
  assert.equal(kindForLabel('ملف Pitch Deck أو ملخص الجدوى: PDF أو PowerPoint أو Word أو صورة'), 'deck');
  assert.equal(kindForLabel('الصورة الشخصية'), 'photo');
  assert.equal(kindForLabel('صورة الهوية'), 'other');
  assert.equal(kindForLabel('مرفق'), 'other');
});

test('M365-17 the app and the server read a label the same way', () => {
  const lines = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').split(/\r?\n/).filter((line) => /^\s*if \(\/.*\.test\(text\)\) return '/.test(line)).map((line) => line.trim());
  const app = lines('../src/lib/fileShelf.ts');
  assert.equal(app.length, 4);
  assert.deepEqual(app, lines('../../server/src/files/library.ts'));
});

test('M365-17 a field fills itself with the newest document of its own shelf, and only of its own', () => {
  const files = [
    { id: 'new-cr', kind: 'cr' },
    { id: 'old-cr', kind: 'cr' },
    { id: 'deck', kind: 'deck' },
    { id: 'misc', kind: 'other' },
  ];
  assert.equal(fileForField(files, 'السجل التجاري: ملف PDF أو صورة')?.id, 'new-cr');
  assert.equal(fileForField(files, 'Pitch deck')?.id, 'deck');
  // Nothing on that shelf: the field stays empty.
  assert.equal(fileForField(files, 'عقد التأسيس'), null);
  // A field with no shelf of its own never takes a document by itself — not even from «أخرى».
  assert.equal(fileForField(files, 'مرفق إضافي'), null);
  // The library is still loading.
  assert.equal(fileForField(undefined, 'السجل التجاري'), null);
});

test('M365-17 the form field uses these rules and keeps an upload in the library', () => {
  const field = readFileSync(new URL('../src/components/FormFileField.tsx', import.meta.url), 'utf8');
  assert.match(field, /fileForField\(mine\.data, label\)/);
  assert.match(field, /\.keepUpload\(formKey, fieldKey, link, fileName\)/);
  // It fills itself once, and never after the member chose, replaced or removed a file.
  assert.equal((field.match(/selfFill\.current = false;/g) ?? []).length, 3);
});
