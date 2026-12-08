import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import type { AdminProjectInput, ProjectsAdminService } from './admin.js';

/**
 * M340 — the dashboard's «بنك المشاريع»: every project of the site, edit, trash, restore, delete for good, and the
 * management's wording of the adviser's brief. Admin level only (never a moderator): the answers of one project carry
 * the founder's contact data. `/api/admin/*` is never stored (rule 8).
 */
export type ProjectsAdminRoutesOptions = { service: ProjectsAdminService; auth: AuthService };

const idParams = z.object({ id: z.coerce.number().int().positive() });
const flagQuery = z.enum(['1', '0']).optional();
const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  sector: z.string().trim().max(200).optional(),
  stage: z.string().trim().max(200).optional(),
  state: z.enum(['all', 'publish', 'hidden', 'trash']).default('publish'),
  golden: flagQuery,
  sort: z.enum(['recent', 'number', 'views']).default('recent'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const line = (max: number) => z.string().trim().max(max, 'النص أطول من المسموح');
const area = (max: number) => z.string().max(max, 'النص أطول من المسموح');
/** A 4 MB picture is about 5.6 million base64 characters; the plugin checks the real bytes and type. */
const IMAGE_MAX_CHARS = 5_700_000;
const updateBody = z
  .object({
    title: line(200).min(1, 'اسم المشروع مطلوب'),
    titleEn: line(200),
    excerpt: area(2000),
    excerptEn: area(2000),
    details: area(20_000),
    detailsEn: area(20_000),
    company: line(200),
    companyEn: line(200),
    founderName: line(200),
    founderNameEn: line(200),
    number: z.string().trim().regex(/^\d{0,9}$/, 'رقم المشروع أرقام فقط'),
    sectors: z.array(z.string().trim().min(1).max(200)).max(10),
    stages: z.array(z.string().trim().min(1).max(200)).max(3),
    golden: z.boolean(),
    featuredOrder: z.number().int().min(1).max(9999),
    goldenPartnerUrl: line(500),
    whatsapp: line(40),
    email: line(190),
    website: line(500),
    published: z.boolean(),
    gallery: z.array(z.number().int().positive()).max(80),
    removePitch: z.boolean(),
    removeThumbnail: z.boolean(),
    image: z.string().min(100, 'تعذّرت قراءة الصورة').max(IMAGE_MAX_CHARS, 'حجم الصورة أكبر من 4 ميجابايت'),
  })
  .partial()
  .strict();

const briefText = z.string().trim().min(10, 'النص قصير جدًا').max(600, 'النص أطول من 600 حرف');
const briefLines = z.array(z.string().trim().min(3, 'سطر قصير جدًا').max(300, 'السطر أطول من 300 حرف')).min(1).max(8, 'ثمانية أسطر على الأكثر');
const briefBody = z
  .object({
    lang: z.enum(['ar', 'en']),
    summary: briefText.nullable().optional(),
    strengths: briefLines.nullable().optional(),
    risks: briefLines.nullable().optional(),
  })
  .strict();

export const projectsAdminRoutes: FastifyPluginAsync<ProjectsAdminRoutesOptions> = async (app, { service, auth }) => {
  const requireAdmin = dashboardGuard(auth);
  const actorOf = (admin: { me: { name: string; email: string } }): string => admin.me.name || admin.me.email;

  app.get(
    '/api/admin/projects',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(listQuery, request.query, reply);
      if (!query) return;
      const { golden, ...rest } = query;
      return service.list({ ...rest, ...(golden ? { golden: golden === '1' } : {}) });
    }),
  );

  app.get(
    '/api/admin/projects/:id',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idParams, request.params, reply);
      if (!params) return;
      return service.get(params.id);
    }),
  );

  app.put(
    '/api/admin/projects/:id',
    { bodyLimit: IMAGE_MAX_CHARS + 200_000 },
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idParams, request.params, reply);
      if (!params) return;
      const body = parse(updateBody, request.body, reply);
      if (!body) return;
      // Only what the dashboard sent changes on the site.
      const input = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)) as AdminProjectInput;
      return service.update(params.id, input, actorOf(admin));
    }),
  );

  app.post(
    '/api/admin/projects/:id/trash',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idParams, request.params, reply);
      if (!params) return;
      return { ok: true, ...(await service.trash(params.id, actorOf(admin))) };
    }),
  );

  app.post(
    '/api/admin/projects/:id/restore',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idParams, request.params, reply);
      if (!params) return;
      return { ok: true, ...(await service.restore(params.id, actorOf(admin))) };
    }),
  );

  // For good: the site refuses unless the project is already in its trash.
  app.delete(
    '/api/admin/projects/:id',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idParams, request.params, reply);
      if (!params) return;
      return { ok: true, ...(await service.remove(params.id, actorOf(admin))) };
    }),
  );

  app.get(
    '/api/admin/projects/:id/brief',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idParams, request.params, reply);
      if (!params) return;
      return service.brief(params.id);
    }),
  );

  app.put(
    '/api/admin/projects/:id/brief',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idParams, request.params, reply);
      if (!params) return;
      const body = parse(briefBody, request.body, reply);
      if (!body) return;
      const { lang, ...input } = body;
      return service.saveBrief(params.id, lang, input, actorOf(admin));
    }),
  );
};
