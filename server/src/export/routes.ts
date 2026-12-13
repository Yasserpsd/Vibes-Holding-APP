import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import type { ExportService } from './service.js';

export type ExportRoutesOptions = { service: ExportService; auth: AuthService };

// The members page's own filters (dashboard/routes.ts `accountsSchema`), so the file is the selection on the screen.
const viewSchema = z.object({
  q: z.string().trim().max(120).default(''),
  state: z.enum(['all', 'registered', 'unpaid', 'member', 'honorary', 'expired', 'unpaid_expired', 'admin', 'publisher', 'lead']).default('all'),
  persona: z.enum(['all', 'neutral', 'entrepreneur', 'investor', 'partners']).default('all'),
  ends: z.enum(['all', '7', '30']).default('all'),
  wa: z.enum(['all', 'yes', 'no']).default('all'),
  photo: z.enum(['all', 'own']).default('all'),
});

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * M361 «تصدير إلى Excel»: one workbook of everything the dashboard lists about people, read at the moment of the
 * tap. Admins only (a moderator is refused), never cached, and the tap is written to the server's log.
 */
export const exportRoutes: FastifyPluginAsync<ExportRoutesOptions> = async (app, { service, auth }) => {
  const requireAdmin = dashboardGuard(auth);

  app.get(
    '/api/admin/export.xlsx',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const view = parse(viewSchema, request.query, reply);
      if (!view) return;
      const result = await service.workbook(admin, view);
      request.log.info({ by: admin.me.id, whole: result.whole, sheets: result.sheets.length, accounts: result.sheets[0]?.rows ?? 0, bytes: result.buffer.length }, 'dashboard data exported to Excel');
      return reply
        .header('cache-control', 'no-store')
        .header('content-type', XLSX)
        .header('content-disposition', `attachment; filename="${result.fileName}"`)
        .header('x-content-type-options', 'nosniff')
        .send(result.buffer);
    }),
  );
};
