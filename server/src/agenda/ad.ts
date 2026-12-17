import type { FastifyPluginAsync } from 'fastify';

import { guard } from '../auth/guard.js';

/**
 * The daily workshop ad popup (M177) is CANCELLED (owner, 2026-12-17, on a screenshot of it: «لأ ألغي دي» — asked which
 * part: «نافذة الإعلان نفسها»). Released binaries (up to 1.5.0) still ask this route at every open and raise the popup
 * when it carries an ad, so the route stays and always answers the «no workshop today» form they already handle:
 * `{ ad: null }`. Nothing is generated or written any more; the copy stored under `agenda:workshopAd` is left as it is.
 * The workshop itself is untouched: it stays in the agenda with its booking, its calendar button and its Hijri date.
 */
export const workshopAdRoutes: FastifyPluginAsync = async (app) => {
  app.get(
    '/api/workshop-ad',
    guard(async (_request, reply) => {
      reply.header('cache-control', 'public, max-age=600');
      return { ad: null };
    }),
  );
};
