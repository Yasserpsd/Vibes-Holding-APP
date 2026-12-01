import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { guard, optionalSession, parse } from '../auth/guard.js';
import { RateLimiter } from '../auth/rateLimit.js';
import type { AuthService } from '../auth/service.js';
import { langOf } from '../lang.js';
import { SEARCH_KINDS, type SearchService } from './service.js';

export type SearchRoutesOptions = { service: SearchService; auth: AuthService };

const querySchema = z.object({
  q: z.string().max(200).default(''),
  /** One kind only, with a longer list («عرض كل النتائج»); absent = every kind, a few hits each. */
  kind: z.enum(SEARCH_KINDS).optional(),
});

const RATE = { error: { code: 'rate', message: 'طلبات كثيرة في وقت قصير، حاول بعد قليل' } };

/**
 * M302: `GET /api/search?q=` — signed in or guest, each reading exactly what his own screens show (search/service.ts
 * says how). A member the hub cannot confirm right now is answered as a guest, like the inbox does.
 */
export const searchRoutes: FastifyPluginAsync<SearchRoutesOptions> = async (app, { service, auth }) => {
  const whoIs = optionalSession(auth);
  const limiter = new RateLimiter();

  app.get(
    '/api/search',
    guard(async (request, reply) => {
      const who = await whoIs(request);
      // A signed-in account is counted by itself (members share the HQ's network); a guest by his address.
      const key = who ? `search:c${who.session.contactId}` : `search:${request.ip}`;
      if (!limiter.hit(key, 120, 5 * 60_000)) return reply.code(429).send(RATE);
      const query = parse(querySchema, request.query, reply);
      if (!query) return;
      return service.search({ q: query.q, me: who?.me ?? null, lang: langOf(request), kind: query.kind, who: key });
    }),
  );
};
