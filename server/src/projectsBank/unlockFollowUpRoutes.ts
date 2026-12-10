import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { langOf } from '../lang.js';
import { FOLLOWUP_ANSWERS, type UnlockFollowUpService } from './unlockFollowUp.js';

export type UnlockFollowUpRoutesOptions = { service: UnlockFollowUpService; auth: AuthService };

const idParams = z.object({ id: z.coerce.number().int().positive() });
const answerBody = z.object({ answer: z.enum(FOLLOWUP_ANSWERS) });

/**
 * M344 «هل تواصلت مع صاحب المشروع؟»: the member's open questions and his tap, and the dashboard's totals. New routes
 * only — nothing an installed build already calls is changed. The answers carry project ids and public titles;
 * never a founder's contact or a deck (rule 4), and never another member's answer.
 */
export const unlockFollowUpRoutes: FastifyPluginAsync<UnlockFollowUpRoutesOptions> = async (app, { service, auth }) => {
  const requireSession = sessionGuard(auth);
  const requireAdmin = dashboardGuard(auth);

  await service.start();

  app.get(
    '/api/projects/followups',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      void reply.header('cache-control', 'no-store');
      return { items: await service.pending(current.session.contactId, langOf(request)) };
    }),
  );

  app.post(
    '/api/projects/:id/followup',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idParams, request.params, reply);
      if (!params) return;
      const body = parse(answerBody, request.body, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      return { ok: true, answer: await service.answer(current.session.contactId, params.id, body.answer) };
    }),
  );

  app.get(
    '/api/admin/projects/followup',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return service.report();
    }),
  );
};
