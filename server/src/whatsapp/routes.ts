import { createHmac, timingSafeEqual } from 'node:crypto';

import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { cleanEmail } from '../hub/phone.js';
import type { WaResult, WhatsappService } from './service.js';

/** One body for the hub's `whatsapp.send` event and the dashboard's test send. */
export const sendSchema = z
  .object({
    kind: z.enum(['welcome', 'receipt', 'code']),
    phone: z.string().trim().min(5).max(30),
    lang: z.enum(['ar', 'en']).default('ar'),
    name: z.string().trim().max(120).optional(),
    amount: z.coerce.number().min(0).max(10_000_000).optional(),
    service: z.string().trim().max(200).optional(),
    code: z.string().regex(/^\d{4,8}$/).optional(),
    invoiceNo: z.union([z.string().trim().min(1).max(40), z.number().int().positive()]).optional(),
    // M242: cleaned like every other address.
    email: z.string().max(400).transform(cleanEmail).pipe(z.string().email().max(200)).optional(),
    /** The caller's own id for this message (payment id…): a repeated call with the same one sends nothing new. */
    ref: z.string().trim().min(1).max(80).optional(),
  })
  .refine((body) => body.kind !== 'code' || body.code !== undefined, { message: 'رمز التحقق مطلوب' })
  .refine((body) => body.kind !== 'receipt' || (body.amount !== undefined && body.service && body.invoiceNo !== undefined), { message: 'الإيصال يحتاج amount و service و invoiceNo' });

export type SendBody = z.infer<typeof sendSchema>;

const probeSchema = z.object({
  phone: z.string().trim().min(5).max(30),
  template: z.string().trim().regex(/^[a-z0-9_]{1,80}$/, 'اسم القالب غير صحيح'),
  language: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'رمز اللغة غير صحيح').default('ar'),
  params: z.array(z.string().trim().min(1).max(200)).max(5).default([]),
  confirm: z.literal(true, { error: 'أكّد التكلفة بـ confirm: true' }),
});

const VARIABLES = /\{\{\s*(\d+)\s*\}\}/g;
const variablesOf = (text: string): number => Math.max(0, ...[...text.matchAll(VARIABLES)].map((match) => Number(match[1])));

/** M204: one new template for Meta's review. Only the club's own names, and a sample for every variable. */
export const templateSchema = z
  .object({
    name: z.string().trim().regex(/^club_[a-z0-9_]{1,60}$/, 'اسم القالب يبدأ بـ club_'),
    language: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'رمز اللغة غير صحيح'),
    category: z.enum(['UTILITY', 'MARKETING']).default('UTILITY'),
    /** M287: a fixed text header; Meta allows 60 characters, and the sender fills no header variable. */
    header: z.string().trim().min(1).max(60).refine((text) => variablesOf(text) === 0, 'العنوان بدون متغيرات').optional(),
    body: z.string().trim().min(10).max(1024),
    bodyExamples: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
    footer: z.string().trim().min(1).max(60).optional(),
    urlButton: z
      .object({
        text: z.string().trim().min(1).max(25),
        url: z.string().trim().url().max(2000).startsWith('https://'),
        example: z.string().trim().url().max(2000).optional(),
      })
      .optional(),
    confirm: z.literal(true, { error: 'أكّد الإرسال إلى Meta بـ confirm: true' }),
  })
  .refine((body) => variablesOf(body.body) === body.bodyExamples.length, { message: 'لكل متغير في النص مثال واحد بالترتيب' })
  .refine((body) => !body.urlButton || (variablesOf(body.urlButton.url) > 0) === (body.urlButton.example !== undefined), { message: 'رابط الزر المتغير يحتاج مثالًا كاملًا' });

export function runSend(service: WhatsappService, body: SendBody): Promise<WaResult> {
  if (body.kind === 'code') return service.sendCode({ phone: body.phone, lang: body.lang, code: body.code ?? '' });
  const common = { phone: body.phone, lang: body.lang, email: body.email, ref: body.ref };
  return body.kind === 'welcome'
    ? service.sendWelcome({ ...common, name: body.name })
    : service.sendReceipt({ ...common, amount: body.amount ?? 0, service: body.service ?? '', invoiceNo: body.invoiceNo ?? '' });
}

export type WhatsappWebhookOptions = { service: WhatsappService; verifyToken?: string; appSecret?: string };

const same = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Meta's callback URL (WhatsApp → Configuration): the GET handshake and the POST with delivery states.
 * Always answers 200 so Meta never disables the subscription over our hiccup; with WHATSAPP_APP_SECRET set, a body whose
 * X-Hub-Signature-256 does not match is ignored.
 */
export const whatsappWebhookRoutes: FastifyPluginAsync<WhatsappWebhookOptions> = async (app, { service, verifyToken, appSecret }) => {
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 512 * 1024 }, (_request, body, done) => done(null, body));

  app.get('/api/whatsapp/webhook', async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    if (verifyToken && query['hub.mode'] === 'subscribe' && typeof query['hub.verify_token'] === 'string' && same(query['hub.verify_token'], verifyToken)) {
      return reply.code(200).type('text/plain').send(query['hub.challenge'] ?? '');
    }
    return reply.code(403).send({ error: { code: 'forbidden', message: 'verify token mismatch' } });
  });

  app.post('/api/whatsapp/webhook', async (request, reply) => {
    const raw = typeof request.body === 'string' ? request.body : '';
    if (appSecret) {
      const given = String(request.headers['x-hub-signature-256'] ?? '');
      const expected = `sha256=${createHmac('sha256', appSecret).update(raw).digest('hex')}`;
      if (!same(given, expected)) {
        request.log.warn('whatsapp webhook ignored: bad signature');
        return reply.code(200).send({ ok: true, ignored: true });
      }
    }
    let json: unknown = null;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
    const counts = await service.ingestWebhook(json);
    return reply.code(200).send({ ok: true, ...counts });
  });
};

export type WhatsappAdminOptions = { service: WhatsappService; auth: AuthService };

/** Dashboard side: what Meta says about our templates, the last messages, and the first real test send. */
export const whatsappAdminRoutes: FastifyPluginAsync<WhatsappAdminOptions> = async (app, { service, auth }) => {
  const requireAdmin = dashboardGuard(auth);

  app.get(
    '/api/admin/whatsapp',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      let templates: Awaited<ReturnType<WhatsappService['templateOverview']>> = [];
      let templatesError: string | null = null;
      if (service.enabled) {
        try {
          templates = await service.templateOverview();
        } catch (error) {
          templatesError = error instanceof Error ? error.message : 'error';
        }
      }
      // M365-1: `autofill` = the Android code-autofill switch and the app signature hashes real installs have sent.
      return { enabled: service.enabled, templates, templatesError, recent: await service.recent(20), autofill: await service.autofillState() };
    }),
  );

  // M347: the notice at the top of the dashboard — is Meta refusing the club's messages for an unpaid balance right
  // now, or did sending just come back. Dates and a count; no number, no error text of Meta's.
  app.get(
    '/api/admin/whatsapp/balance',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return service.enabled ? service.balanceState() : { state: 'ok' as const, since: null, lastRefusedAt: null, refused: 0, recoveredAt: null };
    }),
  );

  // One named template to one number; `confirm: true` because Meta bills every template message.
  app.post(
    '/api/admin/whatsapp/probe',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const body = parse(probeSchema, request.body, reply);
      if (!body) return;
      return service.sendProbe(body);
    }),
  );

  // M204: files a template with Meta for review; no message leaves. `confirm: true` because it reaches Meta at once.
  app.post(
    '/api/admin/whatsapp/templates',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const body = parse(templateSchema, request.body, reply);
      if (!body) return;
      const { confirm: _confirm, ...template } = body;
      return service.createTemplate(template);
    }),
  );

  app.post(
    '/api/admin/whatsapp/test',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const body = parse(sendSchema, request.body, reply);
      if (!body) return;
      return runSend(service, body);
    }),
  );
};
