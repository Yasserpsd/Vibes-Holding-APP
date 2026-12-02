import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, optionalSession, parse } from '../auth/guard.js';
import { RateLimiter } from '../auth/rateLimit.js';
import type { AuthService } from '../auth/service.js';
import type { DashboardService, SectionError } from '../dashboard/service.js';
import { isScreenName, type AnalyticsService } from './service.js';

export type AnalyticsRoutesOptions = { service: AnalyticsService; auth: AuthService; dashboard: DashboardService };

const screensSchema = z.object({
  device: z.string().trim().regex(/^[A-Za-z0-9-]{8,64}$/),
  // M285: an M285 batch may carry only opens (the app came back on the screen already counted).
  screens: z.array(z.string().trim().max(64)).max(80),
  opens: z.number().int().min(0).max(20).optional(),
  // M304: taps on home banners since the last batch, by banner id (apps before M304 send none).
  banners: z.array(z.string().trim().max(64)).max(40).optional(),
});
/** M304: the membership page's route name, as the app reports it. */
const MEMBERSHIP_SCREEN = 'membership';
const daysSchema = z.object({ days: z.coerce.number().int().min(7).max(180).default(30) });

function sectionError(error: unknown): SectionError {
  return { code: 'unavailable', message: error instanceof Error ? error.message : 'تعذّر تحميل هذا الجزء الآن' };
}

/**
 * M33: the app reports opened screens in batches (aggregates only — the day keeps counts and unique
 * visitors, never who opened what); the dashboard reads the days back with the members-by-category
 * and Projects Bank unlock breakdowns beside them.
 */
export const analyticsRoutes: FastifyPluginAsync<AnalyticsRoutesOptions> = async (app, { service, auth, dashboard }) => {
  const requireAdmin = dashboardGuard(auth);
  const whoIs = optionalSession(auth);
  const limiter = new RateLimiter();

  app.post(
    '/api/analytics/screens',
    guard(async (request, reply) => {
      if (!limiter.hit(`screens:${request.ip}`, 240, 15 * 60_000)) {
        return reply.code(429).send({ error: { code: 'rate', message: 'طلبات كثيرة في وقت قصير' } });
      }
      const body = parse(screensSchema, request.body, reply);
      if (!body) return;
      const who = await whoIs(request);
      // M304: banner taps are counted per banner and nothing else — not who tapped.
      if (body.banners?.length) service.banners(body.banners);
      if (body.screens.length === 0 && !body.opens) return { ok: true };
      const visitor = who ? `c:${who.session.contactId}` : `d:${body.device}`;
      // M323: this device belongs to this account — its earlier guest visits stop counting as a second person.
      if (who) service.link(body.device, who.session.contactId);
      service.screens(body.screens.filter(isScreenName), visitor, Date.now(), body.opens ?? 0);
      // M304: the funnel's «opened the membership page» — a guest, or an account whose membership is not active.
      // An account the hub could not be read for is left out rather than guessed.
      if (body.screens.includes(MEMBERSHIP_SCREEN) && (!who || (who.me && who.me.membership.status !== 'active'))) service.memberPage(visitor);
      return { ok: true };
    }),
  );

  app.get(
    '/api/admin/analytics',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(daysSchema, request.query, reply);
      if (!query) return;
      const errors: { personas?: SectionError; pb?: SectionError } = {};
      // M285: the club by category twice — every registered account, and the paying members alone.
      const [usage, personas, accounts, pbDays] = await Promise.all([
        service.overview(query.days),
        dashboard.personas(admin).catch((error: unknown) => {
          errors.personas = sectionError(error);
          return null;
        }),
        dashboard.personas(admin, 'all').catch((error: unknown) => {
          errors.personas = sectionError(error);
          return null;
        }),
        dashboard.pbUnlockDays(query.days).catch((error: unknown) => {
          errors.pb = sectionError(error);
          return null;
        }),
      ]);
      return { days: usage.days, active: usage.active, views: usage.views, opens: usage.opens, personas, accounts, pbDays, errors };
    }),
  );
};
