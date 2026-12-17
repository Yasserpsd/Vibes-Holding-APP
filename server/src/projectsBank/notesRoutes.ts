import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { guard, parse, sessionGuard } from '../auth/guard.js';
import { RateLimiter } from '../auth/rateLimit.js';
import type { AuthService } from '../auth/service.js';
import { MAX_NOTE_CHARS, NoteLimitError, type ProjectNotesService } from './notes.js';

/**
 * M365-16 «ملاحظاتي»: the member's private note on a project. Every route reads the account from the session only —
 * there is no way to name another member — and answers `no-store` (rule 8). The note text is never logged.
 *
 * GET    /api/projects/notes      → { ids }            the projects this account wrote a note on (the list marker)
 * GET    /api/projects/:id/note   → { note | null }
 * PUT    /api/projects/:id/note   { text } → { note }  an empty text removes the note (autosave sends what is typed)
 * DELETE /api/projects/:id/note   → { note: null }
 */
export type ProjectNotesRoutesOptions = { notes: ProjectNotesService; auth: AuthService; projectExists: (id: number) => boolean };

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });
const bodySchema = z.object({ text: z.string().max(MAX_NOTE_CHARS, `النص أطول من المسموح، الحد الأقصى للأحرف: ${MAX_NOTE_CHARS}`) });

export const projectNotesRoutes: FastifyPluginAsync<ProjectNotesRoutesOptions> = async (app, { notes, auth, projectExists }) => {
  const requireSession = sessionGuard(auth);
  const limiter = new RateLimiter();

  app.get(
    '/api/projects/notes',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      void reply.header('cache-control', 'no-store');
      return { ids: await notes.ids(current.session.contactId) };
    }),
  );

  app.get(
    '/api/projects/:id/note',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      void reply.header('cache-control', 'no-store');
      const params = parse(idParamSchema, request.params, reply);
      if (!params) return;
      return { note: await notes.get(current.session.contactId, params.id) };
    }),
  );

  const save = (clear: boolean) =>
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      void reply.header('cache-control', 'no-store');
      const params = parse(idParamSchema, request.params, reply);
      if (!params) return;
      const body = clear ? { text: '' } : parse(bodySchema, request.body, reply);
      if (!body) return;
      // Autosave writes every pause in the typing: generous, but a loop cannot flood the store.
      if (!limiter.hit(`note:${current.session.contactId}`, 240, 15 * 60_000)) {
        return reply.code(429).send({ error: { code: 'rate', message: 'طلبات كثيرة في وقت قصير، حاول بعد قليل' } });
      }
      if (!clear && !projectExists(params.id)) return reply.code(404).send({ error: { code: 'not_found', message: 'المشروع غير موجود' } });
      try {
        return { note: await notes.set(current.session.contactId, params.id, body.text) };
      } catch (error) {
        if (error instanceof NoteLimitError) return reply.code(409).send({ error: { code: 'notes_full', message: 'وصلت إلى الحد الأعلى لعدد الملاحظات، احذف ملاحظة قديمة أولًا' } });
        throw error;
      }
    });
  app.put('/api/projects/:id/note', save(false));
  app.delete('/api/projects/:id/note', save(true));
};
