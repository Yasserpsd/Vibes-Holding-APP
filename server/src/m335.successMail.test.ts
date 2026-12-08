import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';

import type { FastifyBaseLogger } from 'fastify';

import type { Mailer } from './mail/mailer.js';
import { Notifier } from './mail/notify.js';

type Sent = { to: string[]; subject: string; text: string; html?: string };

function notifier(): { notifier: Notifier; sent: Sent[] } {
  const sent: Sent[] = [];
  const mailer = { configured: true, send: async (mail: Sent) => (sent.push(mail), true) } as unknown as Mailer;
  const log = { info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as FastifyBaseLogger;
  return { notifier: new Notifier({ mailer, recipients: ['team@example.com'], log, appEnv: 'production' }), sent };
}

const FILE = 'https://api.example.com/forms/files/abc.pdf';
const answers = [
  { key: 'firstName', label: 'الاسم الأول', value: 'نواف' },
  { key: 'lastName', label: 'الاسم الأخير', value: 'السبيعي' },
  { key: 'country', label: 'الدولة', value: 'السعودية' },
  { key: 'city', label: 'المدينة', value: 'الرياض' },
  { key: 'company', label: 'اسم الشركة', value: 'شركة <الأفق>' },
  { key: 'sector', label: 'القطاع', value: 'التعليم والتدريب' },
  { key: 'stage', label: 'ما المرحلة التي تصف مشروعك؟', value: 'بدأت بتحقيق دخل' },
  { key: 'summary', label: 'وصف موجز', value: 'منصة تدريب للشركات.' },
  { key: 'deckFile', label: 'ملف Pitch Deck', value: FILE },
  { key: 'wantApp', label: 'أرغب في تصميم تطبيق لمشروعي…', value: '1' },
];
const base = { formTitle: 'التسجيل في شركاء النجاح', name: 'نواف السبيعي', phone: '0556688249', email: 'n@example.com', personaLabel: 'رائد أعمال', contactId: 7, answers, id: 'r1' };

test('M335: a Success Partners registration gets its own ordered mail', async () => {
  const { notifier: notify, sent } = notifier();
  notify.formSubmitted({ ...base, formKey: 'success-partners' });
  await new Promise((resolve) => setImmediate(resolve));
  const mail = sent[0];
  assert.ok(mail);
  assert.equal(mail.subject.endsWith('شريك نجاح جديد: شركة <الأفق> — نواف السبيعي'), true);
  const html = mail.html ?? '';
  if (process.env.M335_DUMP) writeFileSync(process.env.M335_DUMP, html);
  assert.match(html, /صاحب المشروع/);
  assert.match(html, /المشروع/);
  assert.match(html, /شركة &lt;الأفق&gt;/);
  assert.match(html, new RegExp(`href="${FILE}"`));
  assert.match(html, /dashboard\.vibesholdingsa\.com\/#success/);
  assert.match(html, /تطبيق على Google Play/);
  // The first/last name, the file link and the ticked box are not repeated as raw answers.
  assert.doesNotMatch(html, /إجابات أخرى/);
  assert.match(mail.text, /فتح ملف العرض: https:\/\/api\.example\.com/);
});

test('M335: the other forms keep the generic mail', async () => {
  const { notifier: notify, sent } = notifier();
  notify.formSubmitted({ ...base, formKey: 'workshop', formTitle: 'الورشة' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(sent[0]?.subject ?? '', /تسجيل جديد: الورشة/);
});
