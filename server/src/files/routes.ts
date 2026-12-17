import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { guard, parse, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { getFormsContent } from '../forms/content.js';
import { DiskMediaStore } from '../media/store.js';
import type { KV } from '../store.js';
import { kindForLabel, LIBRARY_MESSAGES, libraryUpdateSchema, libraryUploadSchema, type MemberFiles } from './library.js';

export type MemberFilesRoutesOptions = { files: MemberFiles; auth: AuthService; kv: KV };

const attachSchema = z.object({ form: z.string().trim().min(1).max(80) });
const importSchema = z.object({ form: z.string().trim().min(1).max(80), field: z.string().trim().min(1).max(80), url: z.string().trim().min(1).max(600), filename: z.string().trim().max(300).default('') });
const idOf = (request: { params: unknown }) => String((request.params as { id?: string }).id ?? '');

/**
 * M365-17 «ملفاتي»: the member's own documents. Every route but the open link needs his session and answers only
 * about his own files (`Cache-Control: no-store`, rule 8). There is no dashboard route: the management sees a
 * document only as the attachment of a request it already sees.
 */
export const memberFilesRoutes: FastifyPluginAsync<MemberFilesRoutesOptions> = async (app, { files, auth, kv }) => {
  const requireSession = sessionGuard(auth);

  app.addHook('onSend', async (request, reply) => {
    if (request.url.startsWith('/api/me/files') || request.url.startsWith('/api/files/open/')) reply.header('cache-control', 'no-store');
  });

  app.get(
    '/api/me/files',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      return { files: await files.list(current.session.contactId) };
    }),
  );

  app.post(
    '/api/me/files/upload',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(libraryUploadSchema, request.body, reply);
      if (!input) return;
      return reply.code(201).send(await files.startUpload(current.session.contactId, input));
    }),
  );

  app.post(
    '/api/me/files/:id/confirm',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      return { file: await files.confirm(current.session.contactId, idOf(request)) };
    }),
  );

  app.patch(
    '/api/me/files/:id',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(libraryUpdateSchema, request.body, reply);
      if (!input) return;
      return { file: await files.update(current.session.contactId, idOf(request), input) };
    }),
  );

  app.delete(
    '/api/me/files/:id',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      await files.remove(current.session.contactId, idOf(request));
      return { ok: true };
    }),
  );

  app.post(
    '/api/me/files/:id/link',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      return await files.openLink(current.session.contactId, idOf(request));
    }),
  );

  // One tap in a form: the form must really carry a file field (the same rule as a direct upload, M193).
  app.post(
    '/api/me/files/:id/attach',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(attachSchema, request.body, reply);
      if (!input) return;
      const form = (await getFormsContent(kv, 'ar')).forms.find((entry) => entry.key === input.form);
      if (!form?.fields.some((field) => field.type === 'file')) return reply.code(404).send({ error: { code: 'not_found', message: 'هذا النموذج لا يقبل ملفات' } });
      return reply.code(201).send(await files.attach(current.session.contactId, idOf(request)));
    }),
  );

  // Owner (2026-12-17): a file the member just uploaded in a form is kept in his library by itself — the app tells
  // the server right after the upload, so the document is there even if the form is never sent. The shelf is read
  // from the field's label. Nothing kept (a full library, the store off) is not an error: `file` is null.
  app.post(
    '/api/me/files/import',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(importSchema, request.body, reply);
      if (!input) return;
      const form = (await getFormsContent(kv, 'ar')).forms.find((entry) => entry.key === input.form);
      const field = form?.fields.find((entry) => entry.key === input.field && entry.type === 'file');
      if (!field) return reply.code(404).send({ error: { code: 'not_found', message: 'هذا النموذج لا يقبل ملفات' } });
      const kept = await files.importFormFile(current.session.contactId, input.url, { filename: input.filename, kind: kindForLabel(field.label) });
      return { file: kept?.file ?? null, added: kept?.added ?? false };
    }),
  );

  // The signed link is the permission (10 minutes); a bucket answers with a short presigned redirect.
  app.get('/api/files/open/:token', async (request, reply) => {
    const token = String((request.params as { token?: string }).token ?? '');
    const found = await files.resolve(token);
    if (!found) return reply.code(404).send({ error: { code: 'not_found', message: LIBRARY_MESSAGES.linkExpired } });
    const location = await files.store.locate(found.key);
    if (!location) return reply.code(404).send({ error: { code: 'not_found', message: LIBRARY_MESSAGES.notFound } });
    if ('redirect' in location) return reply.redirect(location.redirect, 302);
    if (!(files.store instanceof DiskMediaStore)) return reply.code(404).send({ error: { code: 'not_found', message: LIBRARY_MESSAGES.notFound } });
    return reply
      .header('content-type', found.contentType)
      .header('content-length', location.size)
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(found.filename)}`)
      .header('x-content-type-options', 'nosniff')
      .send(files.store.open(location.path));
  });
};
