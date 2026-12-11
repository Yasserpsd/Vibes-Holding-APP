import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse } from '../auth/guard.js';
import { LEGACY_BEFORE_UTC, type LegacyAccounts } from '../auth/legacy.js';
import type { AuthService } from '../auth/service.js';
import type { InterestsService } from '../interests/service.js';
import { PICK_PROJECT, type DashboardService } from './service.js';

export type DashboardRoutesOptions = { service: DashboardService; auth: AuthService; interests?: InterestsService; legacy?: LegacyAccounts };

const q = z.string().trim().max(120).default('');
const paging = { page: z.coerce.number().int().min(1).max(100_000).default(1), per_page: z.coerce.number().int().min(1).max(100).default(25) };
const idSchema = z.object({ id: z.coerce.number().int().positive() });
const homeSchema = z.object({ days: z.coerce.number().int().min(7).max(180).default(30) });
const accountsSchema = z.object({
  q,
  // `registered` = the home's «الحسابات المسجّلة»: every confirmed account. M281: no «بانتظار تأكيد البريد» view any more.
  // M337: `member` = «أعضاء مدفوعون» (paid the annual membership: no honorary, no Success Partners); `honorary` = «العضوية الشرفية».
  state: z.enum(['all', 'registered', 'unpaid', 'member', 'honorary', 'expired', 'unpaid_expired', 'admin', 'publisher', 'lead']).default('all'),
  // M86 (owner): one tap filters the members by their category.
  // M281 (owner, 2026-11-26): no «بدون فئة» — an account without one is «محايد».
  // M275: `partners` = whoever holds the Success Partners membership.
  persona: z.enum(['all', 'neutral', 'entrepreneur', 'investor', 'partners']).default('all'),
  // Memberships ending within 7 / 30 days — the home cards «تنتهي خلال 7 أيام / 30 يومًا» open exactly these.
  ends: z.enum(['all', '7', '30']).default('all'),
  // M210 (owner): WhatsApp-proven number or not (hub 2.28.4+; an older hub ignores it).
  wa: z.enum(['all', 'yes', 'no']).default('all'),
  // M350 (owner, 2026-12-10): «رفعوا صورتهم» — only the accounts whose own photo is up.
  photo: z.enum(['all', 'own']).default('all'),
  // M229: the hub lists by activity; `newest` makes the server sweep it and order by sign-up time.
  sort: z.enum(['activity', 'newest']).default('activity'),
  ...paging,
});
const personasSchema = z.object({ state: z.enum(['member', 'all']).default('all') });
const paymentsSchema = z.object({ q, status: z.enum(['all', 'ok', 'failed']).default('all'), action: z.string().trim().max(40).default(''), ...paging });
const listSchema = z.object({ q, ...paging });
const leadsSchema = z.object({ q, ltype: z.string().trim().max(40).default(''), ...paging });
const threadsSchema = z.object({ q, filter: z.enum(['all', 'waiting', 'human', 'unread']).default('all'), ...paging });
const threadSchema = z.object({ before: z.coerce.number().int().positive().optional() });
const auditSchema = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });
const countryCodeSchema = z.object({ code: z.string().trim().toLowerCase().regex(/^([a-z]{2}|none)$/, 'رمز الدولة غير صحيح') });

// Every write names what it does and carries `confirm: true`: a stray request never changes a membership.
const confirm = z.literal(true, 'أكّد العملية أولًا');
const note = z.string().trim().max(300).default('');
const requestId = z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/).nullish();
const grantSchema = z
  .object({ action: z.enum(['activate', 'extend', 'revoke']), days: z.number().int().min(1, 'عدد الأيام غير صحيح').max(3650, 'عدد الأيام غير صحيح').nullish(), note, confirm, requestId })
  .refine((body) => body.action === 'revoke' || typeof body.days === 'number', 'اكتب عدد الأيام');
const roleSchema = z.object({ role: z.enum(['member', 'publisher']), note, confirm, requestId });
// M283: the dashboard sets a member's category («محايد» chosen by mistake).
const personaSchema = z.strictObject({ persona: z.enum(['neutral', 'entrepreneur', 'investor']), note, confirm, requestId });
// M205 «عضوية شرفية»: on = give, off = take back. No days: it has no duration.
const honorarySchema = z.strictObject({ on: z.boolean(), note, confirm, requestId });
// M353: the club's ban — 30 days, for good, or lifting the running one.
const banSchema = z.strictObject({ kind: z.enum(['days', 'permanent', 'lift']), note, confirm, requestId });
// M271: «عضوية شركاء النجاح» (the 360 days are the hub's, never sent). M275: a grant names its Projects Bank project.
const projectId = z.number('اختر المشروع من القائمة').int().positive('اختر المشروع من القائمة');
const partnerSchema = z
  .strictObject({ on: z.boolean(), projectId: projectId.nullish(), note, confirm, requestId })
  .refine((body) => !body.on || typeof body.projectId === 'number', { message: PICK_PROJECT, path: ['projectId'] });
const partnerProjectSchema = z.strictObject({ projectId, note, confirm, requestId });
// M216 «حذف فوري للحساب»: the reason is required; it stays in the audit log and reaches the management.
const deleteSchema = z.strictObject({ note: z.string().trim().min(3, 'اكتب سبب الحذف').max(300), tellMember: z.boolean().default(false), confirm, requestId });
const pbGrantSchema = z.object({ amount: z.number().int().min(-50).max(50).refine((value) => value !== 0, 'اكتب عدد المشاريع المضافة أو المخصومة'), note, confirm, requestId });
// M204: «تأكيد الرقم يدويًا» for a member the WhatsApp code cannot reach (he wrote to the support line).
const phoneWaiverSchema = z.object({ on: z.boolean(), confirm });
const replySchema = z.object({ text: z.string().trim().min(1, 'اكتب الرد أولًا').max(4000, 'الرد طويل، الحد 4000 حرف'), confirm, requestId });

/** The dashboard's bridge v2 endpoints: all behind `dashboardGuard`, all `no-store` like every /api/ answer. */
export const dashboardRoutes: FastifyPluginAsync<DashboardRoutesOptions> = async (app, { service, auth, interests, legacy }) => {
  const requireAdmin = dashboardGuard(auth);

  app.get(
    '/api/admin/home',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(homeSchema, request.query, reply);
      if (!query) return;
      return service.home(admin, query.days);
    }),
  );

  app.get(
    '/api/admin/accounts',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(accountsSchema, request.query, reply);
      if (!query) return;
      // M347: every account's real app activity in one read (never one per row); a failed read leaves the hub's order.
      const active = await auth.lastActiveAll().catch(() => null);
      // M350: who uploaded a photo of his own — the «رفعوا صورتهم» filter and the small photo on the row.
      const own = await service.ownPhotos();
      const answer = await service.accounts(admin, { q: query.q, state: query.state, page: query.page, perPage: query.per_page, persona: query.persona, ends: query.ends, wa: query.wa, sort: query.sort }, active, query.photo === 'own' ? new Set(own.keys()) : null);
      for (const item of answer.items) Object.assign(item, { ownPhoto: own.get(item.id) ?? null });
      // M116 (owner): the members list shows each account's interests beside the persona filter.
      if (!interests) return answer;
      const labels = await interests.labelsFor(answer.items.map((item) => item.id));
      return { ...answer, items: answer.items.map((item) => ({ ...item, interests: labels[item.id] ?? [] })) };
    }),
  );

  // M342: every chip's number for the selection the owner holds now — one call for the four rows.
  app.get(
    '/api/admin/accounts/facets',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(accountsSchema, request.query, reply);
      if (!query) return;
      // M350: the photo chip is counted with the others.
      return service.facets(admin, { q: query.q, state: query.state, persona: query.persona, ends: query.ends, wa: query.wa, photo: query.photo }, new Set((await service.ownPhotos()).keys()));
    }),
  );

  // M86: «كام مستثمر وكام رائد أعمال وكام محايد» — the counts behind the members screen's category buttons.
  app.get(
    '/api/admin/personas',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(personasSchema, request.query, reply);
      if (!query) return;
      return service.personas(admin, query.state);
    }),
  );

  // M284 «خريطة الأعضاء»: accounts per country (dialing code of the phone) — counts only, no phone leaves.
  app.get(
    '/api/admin/countries',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return service.countries(admin);
    }),
  );

  // M284b: the accounts of one country (two-letter code, or `none` = without a phone).
  app.get(
    '/api/admin/countries/:code',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(countryCodeSchema, request.params, reply);
      if (!params) return;
      const answer = await service.countryAccounts(admin, params.code);
      // M347: the same row as the members list, so the same «آخر نشاط» (one read for every account, never one per row).
      const active = await auth.lastActiveAll().catch(() => null);
      return active ? { ...answer, items: answer.items.map((item) => ({ ...item, lastActiveAt: active.get(item.id) ?? null })) } : answer;
    }),
  );

  app.get(
    '/api/admin/accounts/:id',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const detail = { ...(await service.account(admin, params.id)), phoneWaiver: await auth.phoneWaiverOf(params.id), lastActiveAt: await auth.lastActiveOf(params.id) };
      // M350: the member's picture on his sheet (his own photo with its upload date, or the club's face).
      Object.assign(detail, { picture: await service.pictureOf(params.id, detail.account.phone, detail.account.name) });
      // M116: the member sheet names the member's interests too.
      if (!interests) return detail;
      const labels = await interests.labelsFor([params.id]);
      return { ...detail, interests: labels[params.id] ?? [] };
    }),
  );

  // M204: the accounts from before the WhatsApp sign-up keep signing in as they did (auth/legacy.ts). The list is
  // taken once from the hub's own registry; taking it again only refreshes it with the same date limit.
  app.get(
    '/api/admin/accounts-legacy',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return { legacy: legacy?.info ?? null, before: LEGACY_BEFORE_UTC };
    }),
  );

  app.post(
    '/api/admin/accounts-legacy',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      if (!legacy) return reply.code(404).send({ error: { code: 'off', message: 'غير متاح' } });
      const body = parse(z.object({ confirm }), request.body, reply);
      if (!body) return;
      const found = await service.accountIdsBefore(admin, LEGACY_BEFORE_UTC);
      const saved = await legacy.save(found.ids, LEGACY_BEFORE_UTC, admin.me.name || admin.me.email);
      request.log.info({ count: saved.ids.length, of: found.total }, 'older accounts snapshot taken');
      return { legacy: legacy.info, accounts: found.total };
    }),
  );

  app.post(
    '/api/admin/accounts/:id/phone-waiver',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(phoneWaiverSchema, request.body, reply);
      if (!body) return;
      return { phoneWaiver: await auth.setPhoneWaiver(params.id, admin.me.name || admin.me.email, body.on) };
    }),
  );

  // M286: the store's membership events, named from the hub.
  app.get(
    '/api/admin/membership/purchases',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return service.storePurchases(admin);
    }),
  );

  app.get(
    '/api/admin/hub-payments',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(paymentsSchema, request.query, reply);
      if (!query) return;
      return service.hubPayments(admin, { q: query.q, status: query.status, action: query.action, page: query.page, perPage: query.per_page });
    }),
  );

  app.get(
    '/api/admin/tickets',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(listSchema, request.query, reply);
      if (!query) return;
      return service.tickets(admin, { q: query.q, page: query.page, perPage: query.per_page });
    }),
  );

  app.get(
    '/api/admin/leads',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(leadsSchema, request.query, reply);
      if (!query) return;
      return service.leads(admin, { q: query.q, ltype: query.ltype, page: query.page, perPage: query.per_page });
    }),
  );

  app.get(
    '/api/admin/threads',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(threadsSchema, request.query, reply);
      if (!query) return;
      return service.threads(admin, { q: query.q, filter: query.filter, page: query.page, perPage: query.per_page });
    }),
  );

  app.get(
    '/api/admin/threads/:id',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const query = parse(threadSchema, request.query, reply);
      if (!query) return;
      return service.thread(admin, params.id, query.before ?? null);
    }),
  );

  app.post(
    '/api/admin/threads/:id/reply',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(replySchema, request.body, reply);
      if (!body) return;
      return service.reply(admin, params.id, body.text, body.requestId ?? null);
    }),
  );

  app.get(
    '/api/admin/mail',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return service.mail(admin);
    }),
  );

  app.post(
    '/api/admin/accounts/:id/grant',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(grantSchema, request.body, reply);
      if (!body) return;
      return service.grant(admin, params.id, { action: body.action, days: body.action === 'revoke' ? null : (body.days ?? null), note: body.note, requestId: body.requestId ?? null });
    }),
  );

  app.post(
    '/api/admin/accounts/:id/honorary',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(honorarySchema, request.body, reply);
      if (!body) return;
      return service.honorary(admin, params.id, { on: body.on, note: body.note, requestId: body.requestId ?? null });
    }),
  );

  // M353: admins only (requireAdmin refuses a moderator).
  app.post(
    '/api/admin/accounts/:id/ban',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(banSchema, request.body, reply);
      if (!body) return;
      return service.ban(admin, params.id, { kind: body.kind, note: body.note, requestId: body.requestId ?? null });
    }),
  );

  app.post(
    '/api/admin/accounts/:id/partner',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(partnerSchema, request.body, reply);
      if (!body) return;
      return service.partner(admin, params.id, { on: body.on, projectId: body.on ? (body.projectId ?? null) : null, note: body.note, requestId: body.requestId ?? null });
    }),
  );

  // M275: link or move a running partner's project, and the partners beside the bank's taken and free projects.
  app.post(
    '/api/admin/accounts/:id/partner-project',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(partnerProjectSchema, request.body, reply);
      if (!body) return;
      return service.setPartnerProject(admin, params.id, { projectId: body.projectId, note: body.note, requestId: body.requestId ?? null });
    }),
  );

  app.get(
    '/api/admin/success-partners',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return service.successPartners(admin);
    }),
  );

  app.post(
    '/api/admin/accounts/:id/delete',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(deleteSchema, request.body, reply);
      if (!body) return;
      return service.deleteAccount(admin, params.id, { note: body.note, tellMember: body.tellMember, requestId: body.requestId ?? null });
    }),
  );

  app.post(
    '/api/admin/accounts/:id/persona',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(personaSchema, request.body, reply);
      if (!body) return;
      return service.setPersona(admin, params.id, { persona: body.persona, note: body.note, requestId: body.requestId ?? null });
    }),
  );

  app.post(
    '/api/admin/accounts/:id/role',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(roleSchema, request.body, reply);
      if (!body) return;
      return service.setRole(admin, params.id, { role: body.role, note: body.note, requestId: body.requestId ?? null });
    }),
  );

  app.post(
    '/api/admin/accounts/:id/pb-grant',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const body = parse(pbGrantSchema, request.body, reply);
      if (!body) return;
      return service.pbGrant(admin, params.id, { amount: body.amount, note: body.note, requestId: body.requestId ?? null });
    }),
  );

  app.get(
    '/api/admin/audit',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(auditSchema, request.query, reply);
      if (!query) return;
      // The stored answers serve the idempotent replays only; the listing says who did what, when and how it went.
      return { entries: (await service.audit(query.limit)).map(({ answer: _answer, ...entry }) => entry) };
    }),
  );
};
