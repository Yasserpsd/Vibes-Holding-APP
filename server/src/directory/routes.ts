import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, optionalSession, parse, sessionGuard } from '../auth/guard.js';
import type { AuthService, Me } from '../auth/service.js';
import { langOf } from '../lang.js';
import { cardPage } from './page.js';
import { HEADLINE_MAX, isCardToken, NOTE_MAX, type DirectoryService } from './service.js';

export type DirectoryRoutesOptions = { service: DirectoryService; auth: AuthService; appScheme: string };

// M295b: the e-mail is the only tick left; the WhatsApp number passes at an acceptance without one.
const shareSchema = z.object({ email: z.boolean().default(false) }).default({ email: false });
const joinSchema = z.object({
  headline: z.string().trim().min(3, 'اكتب نبذة قصيرة تظهر في بطاقتك').max(HEADLINE_MAX),
  interests: z.array(z.string().trim().max(40)).max(10).default([]),
  share: shareSchema,
});
// M352: `pledge` = the app showed the business-only notice and he tapped its pledge. Optional: a build older than
// the notice sends none, and its request is still taken (kept without a pledge time).
const askSchema = z.object({ to: z.string().uuid(), note: z.string().trim().max(NOTE_MAX).default(''), share: shareSchema, pledge: z.boolean().optional() });
const browseSchema = z.object({ q: z.string().trim().max(80).optional(), interest: z.string().trim().max(40).optional(), persona: z.string().trim().max(40).optional() });
const idSchema = z.object({ id: z.string().uuid() });
const tokenSchema = z.object({ token: z.string().trim().max(64) });
const contactSchema = z.object({ contactId: z.coerce.number().int().positive() });
const hideSchema = z.object({ hidden: z.boolean() });
const visibleSchema = z.object({ visible: z.boolean() });

const UNAVAILABLE = { error: { code: 'card_unavailable', message: 'هذه البطاقة غير متاحة في دليل الأعضاء' } };
const NOT_FOUND = { error: { code: 'not_found', message: 'الطلب غير موجود' } };

/**
 * M295: the members directory, the introduction request and the QR card. Every route sits under `/api/`, so it is
 * answered `Cache-Control: no-store` (rule 8). A guest and an account without an active membership get the SAME
 * locked answer from every reading route: no member, no name, and no hint whether a card or a QR token exists.
 */
export const directoryRoutes: FastifyPluginAsync<DirectoryRoutesOptions> = async (app, { service, auth, appScheme }) => {
  const requireSession = sessionGuard(auth);
  const maybeSession = optionalSession(auth);
  const requireAdmin = dashboardGuard(auth);

  /**
   * Who is reading. A guest stays a guest (never a 401 here); a signed-in account whose number is still unproven
   * under the M288 `strict` lock is refused like on every other route. `false` = the refusal was sent.
   */
  const reader = async (request: FastifyRequest, reply: FastifyReply): Promise<Me | null | false> => {
    const current = await maybeSession(request);
    if (current && (await auth.phoneLocked(current.session, request.headers['x-app-gate']))) {
      void reply.code(403).send({ error: { code: 'phone_required', message: 'وثّق رقمك على واتساب لمتابعة استخدام حسابك' } });
      return false;
    }
    return current?.me ?? null;
  };

  /** The door of the reading routes: the member himself, or the locked answer already sent. */
  const locked = (me: { membership: { status: string } } | null | undefined) => ({ locked: true as const, reason: me ? ('membership' as const) : ('guest' as const) });

  app.get(
    '/api/directory',
    guard(async (request, reply) => {
      const me = await reader(request, reply);
      if (me === false) return;
      // M329: the locked page draws blurred stand-ins — library faces, the same for everyone, never a member's.
      if (!service.canBrowse(me)) return { ...locked(me), members: [], preview: service.lockedPreview() };
      const filters = browseSchema.safeParse(request.query);
      await service.sync(me);
      const lang = langOf(request);
      const mine = await service.mine(me, lang, Date.now(), false);
      // M330: the counts are for the member who reads the list only — the locked answer above carries none (M314c).
      return { locked: false, members: await service.browse(me, filters.success ? filters.data : {}, lang), counts: await service.counts(me), me: { listed: mine.listed, visible: mine.visible, hidden: mine.hidden, incoming: mine.incoming, daily: mine.daily } };
    }),
  );

  // M344 «أعضاء يستحقون التعارف»: a few cards of the directory for the week. The same door as the list itself — a
  // guest and an account without the annual (or honorary) membership get the locked answer, with no member in it.
  app.get(
    '/api/directory/suggestions',
    guard(async (request, reply) => {
      const me = await reader(request, reply);
      if (me === false) return;
      if (!service.canBrowse(me)) return { ...locked(me), members: [] };
      return { locked: false, ...(await service.suggestions(me, langOf(request))) };
    }),
  );

  app.get(
    '/api/directory/me',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const me = await auth.me(current.session);
      await service.sync(me);
      return service.mine(me, langOf(request));
    }),
  );

  // He chooses to appear, or edits what appears.
  app.put(
    '/api/directory/me',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(joinSchema, request.body, reply);
      if (!input) return;
      const me = await auth.me(current.session, true);
      await service.join(me, input);
      return service.mine(me, langOf(request));
    }),
  );

  // M308: his own show / hide switch. The card's text stays; hidden, it is in no answer and nobody can ask him.
  app.put(
    '/api/directory/me/visible',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(visibleSchema, request.body, reply);
      if (!input) return;
      const me = await auth.me(current.session);
      // M314b: every registered account is listed by default, so the switch is his whatever his membership (opening
      // the directory and writing a line stay the members' door). An account listed nowhere has no switch: 404.
      if (!(await service.setVisible(me, input.visible))) return reply.code(404).send(UNAVAILABLE);
      await service.sync(me);
      return service.mine(me, langOf(request));
    }),
  );

  // He deletes his card: gone from every answer with this call (M314: kept hidden, so he does not come back by default).
  app.delete(
    '/api/directory/me',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const me = await auth.me(current.session);
      await service.leave(me);
      return service.mine(me, langOf(request));
    }),
  );

  // A new QR: the old one opens nothing.
  app.post(
    '/api/directory/me/token',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      if (!(await service.rotateToken(current.session.contactId))) return reply.code(404).send(UNAVAILABLE);
      return service.mine(await auth.me(current.session), langOf(request));
    }),
  );

  app.get(
    '/api/directory/members/:id',
    guard(async (request, reply) => {
      const me = await reader(request, reply);
      if (me === false) return;
      if (!service.canBrowse(me)) {
        // M332: an account that was asked reads the card of whoever asked it; every other card stays locked.
        const asked = me ? idSchema.safeParse(request.params) : null;
        const card = me && asked?.success ? await service.cardOfRequester(me, asked.data.id, langOf(request)) : null;
        return card ? { locked: false, ...card } : locked(me);
      }
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const view = await service.cardById(me, params.id, langOf(request));
      if (!view) return reply.code(404).send(UNAVAILABLE);
      return { locked: false, ...view };
    }),
  );

  // What a scanned QR opens inside the app.
  app.get(
    '/api/directory/card/:token',
    guard(async (request, reply) => {
      const me = await reader(request, reply);
      if (me === false) return;
      if (!service.canBrowse(me)) return locked(me);
      const params = parse(tokenSchema, request.params, reply);
      if (!params) return;
      const view = await service.cardByToken(me, params.token, langOf(request));
      if (!view) return reply.code(404).send(UNAVAILABLE);
      if (view === 'self') return { locked: false, self: true };
      return { locked: false, self: false, ...view };
    }),
  );

  app.get(
    '/api/directory/requests',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const me = await auth.me(current.session);
      // M314c («ولا يشوف ولا اي شئ»): without the annual (or honorary) membership, nothing of the directory and
      // nothing he sent while he had one. M332: what an annual member sent HIM is his to read and answer.
      if (!service.canBrowse(me)) return { ...locked(me), ...(await service.requestsOf(me, langOf(request))) };
      return service.requestsOf(me, langOf(request));
    }),
  );

  app.post(
    '/api/directory/requests',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(askSchema, request.body, reply);
      if (!input) return;
      await service.ask(await auth.me(current.session, true), input);
      return reply.code(201).send({ ok: true });
    }),
  );

  for (const action of ['accept', 'decline'] as const) {
    app.post(
      `/api/directory/requests/:id/${action}`,
      guard(async (request, reply) => {
        const current = await requireSession(request, reply);
        if (!current) return;
        const params = parse(idSchema, request.params, reply);
        if (!params) return;
        const me = await auth.me(current.session, action === 'accept');
        if (!(await service.decide(me, params.id, action === 'accept'))) return reply.code(404).send(NOT_FOUND);
        return service.requestsOf(me, langOf(request));
      }),
    );
  }

  app.get(
    '/api/admin/directory',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return service.adminList();
    }),
  );

  app.post(
    '/api/admin/directory/members/:contactId/hidden',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(contactSchema, request.params, reply);
      if (!params) return;
      const body = parse(hideSchema, request.body, reply);
      if (!body) return;
      if (!(await service.setHidden(params.contactId, body.hidden, admin.me.name || admin.me.email))) return reply.code(404).send({ error: { code: 'not_found', message: 'هذا العضو غير موجود في الدليل' } });
      return service.adminList();
    }),
  );

  // M308: the team's gate. Approved → the request reaches the listed member; rejected → closed in silence.
  for (const action of ['approve', 'reject'] as const) {
    app.post(
      `/api/admin/directory/requests/:id/${action}`,
      guard(async (request, reply) => {
        const admin = await requireAdmin(request, reply);
        if (!admin) return;
        const params = parse(idSchema, request.params, reply);
        if (!params) return;
        const done = await service.review(params.id, action === 'approve', admin.me.name || admin.me.email);
        if (done === null) return reply.code(404).send(NOT_FOUND);
        if (!done) return reply.code(409).send({ error: { code: 'already_decided', message: 'سبق البتّ في هذا الطلب' } });
        return service.adminList();
      }),
    );
  }

  app.post(
    '/api/admin/directory/requests/:id/introduced',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      if (!(await service.markIntroduced(params.id, admin.me.name || admin.me.email))) return reply.code(404).send(NOT_FOUND);
      return service.adminList();
    }),
  );

  // The address the QR carries. It looks nothing up and names nobody: one fixed page that hands the token to the app.
  app.get('/c/:token', (request, reply) => {
    const token = String((request.params as { token?: string }).token ?? '');
    void reply.header('cache-control', 'no-store').header('content-type', 'text/html; charset=utf-8');
    if (!isCardToken(token)) return reply.code(404).send(cardPage(null, appScheme, String(request.headers['user-agent'] ?? '')));
    return reply.send(cardPage(token, appScheme, String(request.headers['user-agent'] ?? '')));
  });
};
