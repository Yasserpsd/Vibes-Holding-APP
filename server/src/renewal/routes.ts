import type { FastifyPluginAsync } from 'fastify';

import { guard, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { langOf } from '../lang.js';
import type { RenewalService } from './service.js';
import { membershipStart } from './year.js';

export type RenewalRoutesOptions = { service: RenewalService; auth: AuthService };

/**
 * M299: the member's own view of «قبل التجديد» — whether the recap is offered now, the reminders that still stand
 * (the inbox trace), and the recap itself. Both need a session and answer about that session's account only.
 */
export const renewalRoutes: FastifyPluginAsync<RenewalRoutesOptions> = async (app, { service, auth }) => {
  const requireSession = sessionGuard(auth);

  app.get(
    '/api/renewal',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      // M305: the day the membership began is asked from the hub only for an account the daily sweep has not met.
      return service.overview(await auth.me(current.session), langOf(request), Date.now(), async () => membershipStart(await auth.contact(current.session)));
    }),
  );

  // M305 «عامك مع النادي»: the member's year and the text he may share, in his language.
  app.get(
    '/api/renewal/year',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      return service.year(current.session, await auth.contact(current.session), langOf(request));
    }),
  );

  app.get(
    '/api/renewal/recap',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      return service.recap(current.session, await auth.contact(current.session));
    }),
  );
};
