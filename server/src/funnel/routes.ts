import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import type { FunnelService } from './service.js';

export type FunnelRoutesOptions = { service: FunnelService; auth: AuthService };

/** The dashboard's period picker: the «الإحصائيات» page asks for 30, 90 or 180 days. */
const daysSchema = z.object({ days: z.coerce.number().int().min(7).max(180).default(30) });

/**
 * M304: the dashboard's funnel card and the taps beside each home banner. Dashboard accounts only; both answers
 * are counts (no member, number or device is named).
 */
export const funnelRoutes: FastifyPluginAsync<FunnelRoutesOptions> = async (app, { service, auth }) => {
  const requireAdmin = dashboardGuard(auth);

  app.get(
    '/api/admin/funnel',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(daysSchema, request.query, reply);
      if (!query) return;
      return service.report(query.days);
    }),
  );

  app.get(
    '/api/admin/banner-taps',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const query = parse(daysSchema, request.query, reply);
      if (!query) return;
      return service.bannerTaps(query.days);
    }),
  );
};
