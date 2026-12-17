import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse, sentOnly, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { langOf } from '../lang.js';
import type { MediaService } from '../media/service.js';
import type { SyncService } from '../sync/service.js';
import { CONTRACT_KINDS, type ContractTemplate, type ContractsService } from './service.js';

export type ContractsRoutesOptions = { service: ContractsService; auth: AuthService; media: MediaService; sync?: SyncService };

const line = (max: number) => z.string().trim().max(max);
const fileUrl = z.string('ارفع ملف النموذج بصيغة PDF').trim().url('ارفع ملف النموذج بصيغة PDF').max(2000);

const templateSchema = z.object({
  title: z.string('اكتب اسم النموذج بالعربية').trim().min(2, 'اكتب اسم النموذج بالعربية').max(120),
  titleEn: line(120).optional(),
  description: line(400).optional(),
  descriptionEn: line(400).optional(),
  kind: z.enum(CONTRACT_KINDS).optional(),
  fileUrl,
  fileUrlEn: fileUrl.nullable().optional(),
  order: z.number().int().min(0).max(9999).optional(),
  visible: z.boolean().optional(),
});

const settingsSchema = z.object({ note: line(600).optional(), noteEn: line(600).optional() });
const idSchema = z.object({ id: z.string().uuid() });

const NOT_FOUND = { error: { code: 'not_found', message: 'النموذج غير موجود' } };
const FILE_MISSING = { error: { code: 'not_found', message: 'الملف غير موجود' } };

/** M365-18 «نماذج العقود»: the dashboard's control of the library, and the signed-in account's list and download. */
export const contractsRoutes: FastifyPluginAsync<ContractsRoutesOptions> = async (app, { service, auth, media, sync }) => {
  const requireAdmin = dashboardGuard(auth);
  const requireSession = sessionGuard(auth);
  const bump = () => sync?.bump('content').catch(() => undefined);

  /** The dashboard's row: the public link refuses these files, so it gets short-lived links to look at them. */
  const forDashboard = async (template: ContractTemplate) => ({
    ...template,
    fileLink: await media.memberFileUrl(template.fileUrl),
    fileLinkEn: template.fileUrlEn ? await media.memberFileUrl(template.fileUrlEn) : null,
  });

  app.get(
    '/api/contracts',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      reply.header('cache-control', 'no-store');
      return service.library(langOf(request));
    }),
  );

  app.get(
    '/api/contracts/:id/file',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      reply.header('cache-control', 'no-store');
      const file = await service.memberFile(params.id, langOf(request));
      if (!file) return reply.code(404).send(NOT_FOUND);
      const url = await media.memberFileUrl(file.fileUrl);
      if (!url) return reply.code(404).send(FILE_MISSING);
      return { title: file.title, url };
    }),
  );

  app.get(
    '/api/admin/contracts',
    guard(async (request, reply) => {
      if (!(await requireAdmin(request, reply))) return;
      const templates = await Promise.all((await service.list()).map(forDashboard));
      return { templates, settings: await service.settings() };
    }),
  );

  app.post(
    '/api/admin/contracts',
    guard(async (request, reply) => {
      if (!(await requireAdmin(request, reply))) return;
      const input = parse(templateSchema, request.body, reply);
      if (!input) return;
      await media.check(input.fileUrl, 'document');
      if (input.fileUrlEn) await media.check(input.fileUrlEn, 'document');
      const template = await service.create(input);
      await bump();
      return reply.code(201).send({ template: await forDashboard(template) });
    }),
  );

  app.put(
    '/api/admin/contracts/settings',
    guard(async (request, reply) => {
      if (!(await requireAdmin(request, reply))) return;
      const input = parse(settingsSchema, request.body, reply);
      if (!input) return;
      const settings = await service.saveSettings(sentOnly(input, request.body));
      await bump();
      return { settings };
    }),
  );

  app.put(
    '/api/admin/contracts/:id',
    guard(async (request, reply) => {
      if (!(await requireAdmin(request, reply))) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const input = parse(templateSchema.partial(), request.body, reply);
      if (!input) return;
      const patch = sentOnly(input, request.body);
      const current = await service.get(params.id);
      if (!current) return reply.code(404).send(NOT_FOUND);
      // Only a file that changed is verified: a row keeps being editable if the server's public address moves.
      if (patch.fileUrl && patch.fileUrl !== current.fileUrl) await media.check(patch.fileUrl, 'document');
      if (patch.fileUrlEn && patch.fileUrlEn !== current.fileUrlEn) await media.check(patch.fileUrlEn, 'document');
      const template = await service.update(params.id, patch);
      if (!template) return reply.code(404).send(NOT_FOUND);
      await bump();
      return { template: await forDashboard(template) };
    }),
  );

  app.delete(
    '/api/admin/contracts/:id',
    guard(async (request, reply) => {
      if (!(await requireAdmin(request, reply))) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      // The files stay where they are; the nightly media sweep removes what no document names any more.
      if (!(await service.remove(params.id))) return reply.code(404).send(NOT_FOUND);
      await bump();
      return { ok: true };
    }),
  );
};
