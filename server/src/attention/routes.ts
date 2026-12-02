import type { FastifyPluginAsync } from 'fastify';

import { dashboardGuard, guard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import type { AttentionService } from './service.js';

export type AttentionRoutesOptions = { service: AttentionService; auth: AuthService };

/** M322: the counters beside the dashboard's sections. Dashboard accounts only; the answer is counts, no member is named. */
export const attentionRoutes: FastifyPluginAsync<AttentionRoutesOptions> = async (app, { service, auth }) => {
  const requireAdmin = dashboardGuard(auth);

  app.get(
    '/api/admin/attention',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return service.counts();
    }),
  );
};
