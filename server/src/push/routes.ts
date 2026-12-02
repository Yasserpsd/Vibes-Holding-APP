import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { firstName } from '../companion/tips.js';
import { isActiveMember } from '../content/services.js';
import { langOf } from '../lang.js';
import { RateLimiter } from '../auth/rateLimit.js';
import type { PushService } from './service.js';
import { VISITOR_STEP_HOURS, type VisitorPush } from './visitors.js';

export type PushRoutesOptions = { service: PushService; auth: AuthService; /** M326 */ visitors?: VisitorPush };

const registerSchema = z.object({
  token: z.string().min(10).max(200),
  platform: z.enum(['ios', 'android']),
  deviceName: z.string().max(120).optional(),
  appVersion: z.string().max(40).optional(),
});
const unregisterSchema = z.object({ token: z.string().min(10).max(200) });
/** M297: `{ kinds: { management: false } }` — only the switches that moved; a kind this server does not know is ignored. */
const prefsSchema = z.object({ kinds: z.record(z.string().min(1).max(40), z.boolean()).refine((kinds) => Object.keys(kinds).length <= 30) });
const testSchema = z.object({
  contactId: z.coerce.number().int().positive().optional(),
  title: z.string().min(1).max(80).default('إشعار تجريبي'),
  body: z.string().min(1).max(300).default('هذا إشعار تجريبي من تطبيق نادي المستثمرين.'),
});

const visitorTextSchema = z.object({
  title: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(240),
  titleEn: z.string().trim().max(80).default(''),
  bodyEn: z.string().trim().max(240).default(''),
});
const visitorSettingsSchema = z.object({ enabled: z.boolean(), messages: z.array(visitorTextSchema).length(VISITOR_STEP_HOURS.length) });
const visitorSendSchema = visitorTextSchema;

/** Device tokens of signed-in members; the admin endpoints show the registry and send a test message. */
export const pushRoutes: FastifyPluginAsync<PushRoutesOptions> = async (app, { service, auth, visitors }) => {
  const requireSession = sessionGuard(auth);
  const requireAdmin = dashboardGuard(auth);
  const limiter = new RateLimiter();

  app.post(
    '/api/push/tokens',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(registerSchema, request.body, reply);
      if (!input) return;
      // M29: the persona rides on the token so category messages know their devices. The hub being
      // unreachable never blocks the registration; the next app launch fills the persona in.
      const me = await auth.me(current.session).catch(() => null);
      const persona = me?.persona || null;
      // M176: the first name and membership ride on the token for the personal daily tip.
      const profile = me ? { name: firstName(me.name) || null, nameEn: firstName(me.en?.name) || null, member: isActiveMember(me), honorary: me.membership.kind === 'honorary' } : null;
      // M122: the device's app language rides on the token, so member pushes speak it.
      const result = await service.register(current.session.contactId, input, persona, langOf(request), Date.now(), profile);
      // M326: a device an account signed in on is no visitor from now on (never fails the registration).
      await visitors?.claim(input.token.trim()).catch((error: unknown) => request.log.warn({ err: error }, 'visitor device not claimed'));
      return { ok: true, ...result };
    }),
  );

  // M326: a VISITOR's device — no account, no session. Saved only after its owner accepted the app's own question.
  app.post(
    '/api/push/visitors',
    guard(async (request, reply) => {
      if (!visitors) return reply.code(404).send({ error: { code: 'not_found', message: 'غير متاح' } });
      if (!limiter.hit(`visitors:${request.ip}`, 30, 15 * 60_000)) {
        return reply.code(429).send({ error: { code: 'rate', message: 'طلبات كثيرة في وقت قصير' } });
      }
      const input = parse(registerSchema, request.body, reply);
      if (!input) return;
      await visitors.register(input, langOf(request));
      return { ok: true };
    }),
  );

  // M326 «زوار لم يسجّلوا»: how many devices, the automatic reminder's switch and wording, and a message now.
  app.get(
    '/api/admin/push/visitors',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin || !visitors) return;
      void reply.header('cache-control', 'no-store');
      return await visitors.overview();
    }),
  );

  app.put(
    '/api/admin/push/visitors',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin || !visitors) return;
      const input = parse(visitorSettingsSchema, request.body, reply);
      if (!input) return;
      await visitors.saveSettings(input);
      return await visitors.overview();
    }),
  );

  app.post(
    '/api/admin/push/visitors/send',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin || !visitors) return;
      const input = parse(visitorSendSchema, request.body, reply);
      if (!input) return;
      const outcome = await visitors.send(input);
      request.log.info({ by: admin.session.contactId, ...outcome }, 'visitor message sent from the dashboard');
      return { ok: true, ...outcome };
    }),
  );

  app.delete(
    '/api/push/tokens',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(unregisterSchema, request.body, reply);
      if (!input) return;
      await service.unregister(current.session.contactId, input.token);
      return { ok: true };
    }),
  );

  // M297 «إعدادات الإشعارات»: the kinds of notification this ACCOUNT hears. Any signed-in account, member or not.
  app.get(
    '/api/push/prefs',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      void reply.header('cache-control', 'no-store');
      return await service.prefs.view(current.session.contactId);
    }),
  );

  app.put(
    '/api/push/prefs',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(prefsSchema, request.body, reply);
      if (!input) return;
      void reply.header('cache-control', 'no-store');
      return await service.prefs.change(current.session.contactId, input.kinds);
    }),
  );

  app.get(
    '/api/admin/push/tokens',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return await service.summary();
    }),
  );

  app.post(
    '/api/admin/push/test',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const input = parse(testSchema, request.body ?? {}, reply);
      if (!input) return;
      const contactId = input.contactId ?? admin.session.contactId;
      const outcome = await service.send(contactId, { title: input.title, body: input.body, data: { type: 'test', screen: '/membership' } });
      return { ok: true, contactId, ...outcome };
    }),
  );
};
