import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { FastifyBaseLogger } from 'fastify';

import { errorInEnglish } from './errorEnglish.js';
import type { Mailer } from './mail/mailer.js';
import { Notifier } from './mail/notify.js';
import { returnPage } from './payments/pages.js';
import { PROFILE_GATE_MESSAGE } from './profiles/gate.js';

// English-only sweep (owner, 2026-12-08: «في نسخة انجليزي كل شئ انجليزي مفيش ولا كلمة عربي»): what the check
// script (scripts/english-check.mts) found — three representative mails, the payment-not-found page and the
// refusals that had no English line.
const ARABIC = /[؀-ۿ]/;

type Sent = { to: string[]; subject: string; text: string; html?: string };

function notifier(): { notifier: Notifier; sent: Sent[] } {
  const sent: Sent[] = [];
  const mailer = { configured: true, send: async (mail: Sent) => (sent.push(mail), true) } as unknown as Mailer;
  const log = { info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as FastifyBaseLogger;
  return { notifier: new Notifier({ mailer, recipients: ['team@example.com'], log, appEnv: 'production' }), sent };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('english-only: the three representative mails follow the language of his app', async () => {
  const { notifier: mail, sent } = notifier();
  const en = { name: 'Adam Reed', email: 'adam@example.com', lang: 'en' as const };
  mail.affiliatePayoutDecided({ name: en.name, amount: 1200, status: 'paid', adminNote: null, iban: 'SA0000000000000000000000' }, en.email, 'en');
  mail.affiliatePayoutDecided({ name: en.name, amount: 1200, status: 'rejected', adminNote: null, iban: 'SA0000000000000000000000' }, en.email, 'en');
  mail.affiliateBonus(en, { n: 2, target: 10, bonus: 1500 });
  mail.affiliateCycleRenewed(en, { n: 3, endAt: '2027-03-01T00:00:00.000Z', target: 10, bonus: 1500 });
  await tick();
  assert.equal(sent.length, 4);
  for (const one of sent) {
    assert.deepEqual(one.to, ['adam@example.com']);
    // Subject, plain text and the royal HTML frame: no Arabic letter anywhere.
    assert.doesNotMatch([one.subject, one.text, one.html ?? ''].join(' '), ARABIC, one.subject);
    assert.doesNotMatch(`${one.subject} ${one.text}`, /\bfree\b|e-mail|guarantee/i);
  }
  assert.match(sent[0]?.subject ?? '', /earnings were transferred/);
  assert.match(sent[1]?.text ?? '', /did not approve/);
  assert.match(sent[2]?.text ?? '', /10 paying members/);
  assert.match(sent[3]?.text ?? '', /2027-03-01/);
});

test('english-only: an Arabic representative still gets his mails in Arabic', async () => {
  const { notifier: mail, sent } = notifier();
  const ar = { name: 'سالم العتيبي', email: 'salem@example.com' };
  mail.affiliatePayoutDecided({ name: ar.name, amount: 900, status: 'paid', adminNote: null, iban: 'SA0000000000000000000000' }, ar.email);
  mail.affiliateBonus(ar, { n: 1, target: 10, bonus: 1500 });
  mail.affiliateCycleRenewed({ ...ar, lang: 'ar' }, { n: 2, endAt: '2027-03-01T00:00:00.000Z', target: 10, bonus: 0 });
  await tick();
  assert.equal(sent.length, 3);
  for (const one of sent) assert.match(one.subject, ARABIC);
});

test('english-only: a payment that is not found answers in English, or in both languages when the language is unknown', () => {
  const missing = { payment: null, verified: false, gatewaySuccess: null };
  const english = returnPage(missing, 'investorsclub', 'en');
  assert.doesNotMatch(english, ARABIC);
  assert.match(english, /We could not find this payment/);
  assert.match(english, /investorsclub:\/\/payments/);
  const unknown = returnPage(missing, 'investorsclub');
  assert.match(unknown, /لم نعثر على عملية الدفع/);
  assert.match(unknown, /We could not find this payment/);
  assert.match(unknown, /Back to the app/);
});

test('english-only: the refusals a member can meet have an English line', () => {
  const refusals: [code: string, arabic: string][] = [
    ['invalid_avatar', 'هذه الصورة غير متاحة، اختر صورة أخرى'],
    ['invalid_avatar', 'هذه الصورة غير متاحة لحسابك، اختر صورة من الصور المعروضة'],
    ['invalid_image', 'تعذّرت قراءة الصورة. اختر صورة بصيغة JPG أو PNG'],
    ['link_expired', 'انتهت صلاحية الرابط، افتح بطاقة العضوية في التطبيق وأعد المحاولة'],
    ['phone_required', 'وثّق رقمك على واتساب لمتابعة استخدام حسابك'],
    ['profile_incomplete', PROFILE_GATE_MESSAGE],
    ['off', 'غير متاح'],
    ['hub_config', 'إعداد الربط بالنادي غير صحيح، أبلغ الإدارة'],
    ['rate_limited', 'حاول بعد قليل'],
  ];
  for (const [code, arabic] of refusals) {
    const english = errorInEnglish(code, arabic);
    assert.ok(english && !ARABIC.test(english), `${code}: ${arabic}`);
  }
});

test('english-only: a reviewer name and comment reach the English app in English, and stay as written when the translator gives nothing', async () => {
  const { englishReviews } = await import('./ratings/routes.js');
  const reviews = [
    { id: 'r1', name: 'سالم العتيبي', photoUrl: '', stars: 5, comment: 'مشروع واعد', at: '2026-12-01T00:00:00.000Z', mine: false },
    { id: 'r2', name: 'Adam Reed', photoUrl: '', stars: 4, comment: '', at: '2026-12-02T00:00:00.000Z', mine: false },
  ];
  const helper = {
    names: async (list: string[]) => list.map((name) => (ARABIC.test(name) ? 'Salem Al-Otaibi' : name)),
    texts: async (list: string[]) => list.map((text) => (ARABIC.test(text) ? 'A promising project' : text)),
  };
  const english = await englishReviews(reviews, helper, 'en');
  assert.deepEqual(
    english.map((review) => [review.name, review.comment]),
    [
      ['Salem Al-Otaibi', 'A promising project'],
      ['Adam Reed', ''],
    ],
  );
  assert.equal(english[0]?.stars, 5);
  // The Arabic app, and a server without the translator, read the review as it was written.
  assert.deepEqual(await englishReviews(reviews, helper, 'ar'), reviews);
  assert.deepEqual(await englishReviews(reviews, undefined, 'en'), reviews);
  const down = { names: () => Promise.reject(new Error('down')), texts: () => Promise.reject(new Error('down')) };
  assert.deepEqual(await englishReviews(reviews, down, 'en'), reviews);
});
