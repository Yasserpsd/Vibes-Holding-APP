import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { langOf } from '../lang.js';
import type { ChecklistService } from './checklist.js';
import { journeyConfigSchema, STEP_ROUTES, type JourneyConfigStore } from './config.js';
import { NOTE_MAX, type SatisfactionService } from './satisfaction.js';

export type JourneyRoutesOptions = { auth: AuthService; config: JourneyConfigStore; checklist: ChecklistService; satisfaction: SatisfactionService };

const subject = z.string().trim().min(3).max(160);
const answerSchema = z.object({ subject, score: z.number().int().min(1).max(5), note: z.string().trim().max(NOTE_MAX).optional() });
const dismissSchema = z.object({ subject });

/**
 * The advisor routes whose success means «he sent the advisor a message»: counted here, the advisor's own
 * files stay untouched.
 */
const ADVISOR_SENDS = new Set(['POST /api/advisor/message', 'POST /api/advisor/file']);

/**
 * Registered on the ROOT app (a hook added inside a route plugin only sees that plugin's own routes): after the advisor
 * answered a send with success, the sender's «جرّب المستشار» step is noted. Never delays or changes the advisor's answer.
 */
export function noteAdvisorSends(app: FastifyInstance, auth: AuthService, checklist: ChecklistService): void {
  app.addHook('onResponse', async (request, reply) => {
    if (reply.statusCode >= 400 || !ADVISOR_SENDS.has(`${request.method} ${request.routeOptions.url ?? ''}`)) return;
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) return;
    try {
      const session = await auth.authenticate(token);
      if (session) await checklist.advisorUsed(session.contactId);
    } catch (error) {
      request.log.warn({ err: error }, 'journey: advisor step not noted');
    }
  });
}

/**
 * M341 «تجربة العضو»: the home's steps card and the one-tap satisfaction question. New routes only — nothing an
 * installed build already calls is changed. Every answer here is the member's own; the results are the dashboard's.
 */
export const journeyRoutes: FastifyPluginAsync<JourneyRoutesOptions> = async (app, { auth, config, checklist, satisfaction }) => {
  const requireSession = sessionGuard(auth);
  const requireAdmin = dashboardGuard(auth);

  await satisfaction.start();

  app.get(
    '/api/journey/checklist',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const me = await auth.me(current.session);
      return { checklist: await checklist.view(me, current.session, langOf(request)) };
    }),
  );

  app.post(
    '/api/journey/checklist/dismiss',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      await checklist.dismiss(await auth.me(current.session));
      return { ok: true };
    }),
  );

  app.get(
    '/api/journey/satisfaction',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      return satisfaction.pending(await auth.me(current.session), langOf(request));
    }),
  );

  app.post(
    '/api/journey/satisfaction/answer',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const body = parse(answerSchema, request.body, reply);
      if (!body) return;
      return { answer: await satisfaction.answer(await auth.me(current.session), body.subject, body.score, body.note, langOf(request)) };
    }),
  );

  app.post(
    '/api/journey/satisfaction/dismiss',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const body = parse(dismissSchema, request.body, reply);
      if (!body) return;
      await satisfaction.dismiss(await auth.me(current.session), body.subject);
      return { ok: true };
    }),
  );

  // ── The dashboard ───────────────────────────────────────────────────────────

  app.get(
    '/api/admin/journey',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return { config: await config.load(), routes: STEP_ROUTES, checklist: await checklist.stats(), satisfaction: await satisfaction.report() };
    }),
  );

  app.put(
    '/api/admin/journey/config',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const body = parse(journeyConfigSchema, request.body, reply);
      if (!body) return;
      return { config: await config.save(body) };
    }),
  );
};
