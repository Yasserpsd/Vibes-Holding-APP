import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { MAX_WINDOWS, OFFER_SLOTS, type MeetService } from './service.js';

export type MeetRoutesOptions = { service: MeetService; auth: AuthService };

const clock = z.string().regex(/^\d{2}:\d{2}$/);
const availabilitySchema = z.object({
  timezone: z.string().trim().min(1).max(64),
  windows: z.array(z.object({ days: z.array(z.number().int().min(0).max(6)).min(1).max(7), from: clock, to: clock })).max(MAX_WINDOWS),
});
const idSchema = z.object({ id: z.string().uuid() });
const instant = z.string().datetime({ offset: true });
const offerSchema = z.object({ slots: z.array(instant).length(OFFER_SLOTS) });
const pickSchema = z.object({ slot: instant });
const readSchema = z.object({ tz: z.string().trim().max(64).optional() });

/**
 * M365-19 «أوقات تواجدي» and M365-8 «اقترح موعد». Every route sits under `/api/` (answered `Cache-Control: no-store`,
 * rule 8) and needs a session. The availability routes read and write the caller's OWN windows only — there is no
 * route, and no field of any answer, that carries another member's windows. A meeting route answers only one of the
 * two members of an accepted contact request; anybody else gets the same 404 a missing request gets.
 */
export const meetRoutes: FastifyPluginAsync<MeetRoutesOptions> = async (app, { service, auth }) => {
  const requireSession = sessionGuard(auth);
  const requireAdmin = dashboardGuard(auth);

  app.get(
    '/api/meet/availability',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      return service.availabilityOf(current.session.contactId);
    }),
  );

  app.put(
    '/api/meet/availability',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(availabilitySchema, request.body, reply);
      if (!input) return;
      return service.saveAvailability(current.session.contactId, input);
    }),
  );

  // His meetings, running and lately ended — the requests list and the inbox read this.
  app.get(
    '/api/meet/meetings',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      return { meetings: await service.mine(current.session.contactId) };
    }),
  );

  app.get(
    '/api/meet/requests/:id',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const query = readSchema.safeParse(request.query);
      return service.read(current.session.contactId, params.id, query.success ? (query.data.tz ?? '') : '');
    }),
  );

  app.post(
    '/api/meet/requests/:id/offer',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const input = parse(offerSchema, request.body, reply);
      if (!input) return;
      await service.offer(current.session.contactId, params.id, input.slots);
      return service.read(current.session.contactId, params.id);
    }),
  );

  app.post(
    '/api/meet/requests/:id/pick',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const input = parse(pickSchema, request.body, reply);
      if (!input) return;
      await service.pick(current.session.contactId, params.id, input.slot);
      return service.read(current.session.contactId, params.id);
    }),
  );

  for (const action of ['other-times', 'cancel'] as const) {
    app.post(
      `/api/meet/requests/:id/${action}`,
      guard(async (request, reply) => {
        const current = await requireSession(request, reply);
        if (!current) return;
        const params = parse(idSchema, request.params, reply);
        if (!params) return;
        if (action === 'cancel') await service.cancel(current.session.contactId, params.id);
        else await service.otherTimes(current.session.contactId, params.id);
        return service.read(current.session.contactId, params.id);
      }),
    );
  }

  // The team's support list: names, the state and the time of each meeting. No dashboard page reads it yet.
  app.get(
    '/api/admin/meet',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return { meetings: await service.adminList() };
    }),
  );
};
