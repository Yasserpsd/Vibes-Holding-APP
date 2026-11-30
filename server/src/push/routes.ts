import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { firstName } from '../companion/tips.js';
import { isActiveMember } from '../content/services.js';
import { langOf } from '../lang.js';
import type { PushService } from './service.js';

export type PushRoutesOptions = { service: PushService; auth: AuthService };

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

/** Device tokens of signed-in members; the admin endpoints show the registry and send a test message. */
export const pushRoutes: FastifyPluginAsync<PushRoutesOptions> = async (app, { service, auth }) => {
  const requireSession = sessionGuard(auth);
  const requireAdmin = dashboardGuard(auth);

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
      return { ok: true, ...result };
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
