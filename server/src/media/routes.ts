import type { Readable } from 'node:stream';
import type { FastifyPluginAsync } from 'fastify';

import { dashboardGuard, guard, parse } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { z } from 'zod';

import { isStreamId } from './bunny.js';
import { COVER_TAG, type StreamCoverStore } from './covers.js';
import { ImageVariants, pickWidth } from './images.js';
import { isMediaKey, uploadInputSchema, type MediaService } from './service.js';
import { DiskMediaStore, UploadTokenError, UploadTooLargeError } from './store.js';

/** M169: `variants` resizes pictures on the way out; absent (sharp unavailable, old tests) the originals answer as before. */
export type MediaRoutesOptions = { service: MediaService; auth: AuthService; variants?: ImageVariants | null; covers?: StreamCoverStore | null };

const coverSchema = z.object({ url: z.string().trim().url().max(2000) });

const NOT_FOUND = { error: { code: 'not_found', message: 'الملف غير موجود' } };
const IMMUTABLE = 'public, max-age=31536000, immutable';

/** `bytes=start-end` for one range; null when the header is absent, malformed or cannot be satisfied. */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (match[1] === '' && match[2] === '')) return null;
  const start = match[1] === '' ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start <= end && start < size ? { start, end } : null;
}

/** Uploaded media (M15): tickets for the dashboard and the public `/media/<key>` links the posts carry. */
export const mediaRoutes: FastifyPluginAsync<MediaRoutesOptions> = async (app, { service, auth, variants, covers }) => {
  const requireAdmin = dashboardGuard(auth, true); // M28: moderators publish posts
  const store = service.store;

  app.get(
    '/api/admin/uploads/config',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return service.config();
    }),
  );

  app.post(
    '/api/admin/uploads',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const input = parse(uploadInputSchema, request.body, reply);
      if (!input) return;
      return reply.code(201).send(await service.createUpload(input));
    }),
  );

  // Disk store only (development, tests): the signed ticket in the query is the permission, like a presigned bucket URL.
  // With a bucket the route does not exist. A raw image, video or PDF body reaches the handler as a stream (this parser is
  // scoped to this plugin); JSON and text bodies keep Fastify's default 1 MB limit, so the server never buffers a large body.
  if (store instanceof DiskMediaStore) {
    // M193: form attachments add Word and PowerPoint bodies.
    app.addContentTypeParser(/^(image\/|video\/|application\/(pdf|msword)$|application\/vnd\.)/, (_request, payload, done) => done(null, payload));
    app.put(
      '/api/admin/uploads/put',
      guard(async (request, reply) => {
        try {
          const ticket = store.readToken(String((request.query as { ticket?: unknown }).ticket ?? ''));
          if ((request.headers['content-type'] ?? '').toLowerCase() !== ticket.contentType) throw new UploadTokenError('content type differs from the ticket');
          if (Number(request.headers['content-length'] ?? 0) > ticket.maxBytes) throw new UploadTooLargeError('declared length over the limit');
          await store.write(ticket, request.body as Readable);
          return await reply.code(204).send();
        } catch (error) {
          if (error instanceof UploadTooLargeError) return reply.code(413).send({ error: { code: 'too_large', message: 'حجم الملف أكبر من الحد المسموح' } });
          if (error instanceof UploadTokenError || error instanceof SyntaxError) {
            return reply.code(403).send({ error: { code: 'invalid_token', message: 'إذن الرفع غير صالح أو انتهت مدته، أعد المحاولة' } });
          }
          throw error;
        }
      }),
    );
  }

  // M189: a Bunny Stream video (or its thumbnail) by its stable link; the CDN link is signed and short-lived.
  app.get('/media/stream/:id/:file', async (request, reply) => {
    const { id, file } = request.params as { id: string; file: string };
    const target = await service.streamRedirect(id, file);
    if (!target) return reply.code(404).send(NOT_FOUND);
    return reply.header('cache-control', 'public, max-age=600').redirect(target, 302);
  });

  // M364: the same film under its cover's tag (`/media/stream/<id>/<tag>/<file>`), the link the app receives once the
  // owner set a cover, so a phone that cached Bunny's frame under the old link asks for the cover.
  app.get('/media/stream/:id/:tag/:file', async (request, reply) => {
    const { id, tag, file } = request.params as { id: string; tag: string; file: string };
    const target = COVER_TAG.test(tag) ? await service.streamRedirect(id, file) : null;
    if (!target) return reply.code(404).send(NOT_FOUND);
    return reply.header('cache-control', 'public, max-age=600').redirect(target, 302);
  });

  if (covers) {
    const requireOwner = dashboardGuard(auth);
    app.get(
      '/api/admin/media/covers',
      guard(async (request, reply) => {
        if (!(await requireOwner(request, reply))) return;
        return { covers: await covers.all() };
      }),
    );
    app.put(
      '/api/admin/media/stream/:id/cover',
      guard(async (request, reply) => {
        if (!(await requireOwner(request, reply))) return;
        const { id } = request.params as { id: string };
        if (!isStreamId(id)) return reply.code(404).send(NOT_FOUND);
        const input = parse(coverSchema, request.body, reply);
        if (!input) return;
        await service.check(input.url, 'image');
        return { ok: true, cover: await covers.set(id, input.url) };
      }),
    );
    app.delete(
      '/api/admin/media/stream/:id/cover',
      guard(async (request, reply) => {
        if (!(await requireOwner(request, reply))) return;
        const { id } = request.params as { id: string };
        if (!isStreamId(id)) return reply.code(404).send(NOT_FOUND);
        await covers.remove(id);
        return { ok: true };
      }),
    );
  }

  app.get('/media/*', async (request, reply) => {
    const key = (request.params as { '*': string })['*'];
    // M192: members-only files (workshop slides) leave only through the members' endpoint.
    if (await service.isPrivate(key)) return reply.code(404).send(NOT_FOUND);
    const query = request.query as { w?: unknown; raw?: unknown };
    // M169: a picture leaves as a small WebP at the width the screen asked for (`?w=`), from this server,
    // cacheable for a year. `raw=1` (the dashboard's download) and videos keep the original path below.
    if (variants && isMediaKey(key) && ImageVariants.resizable(key) && query.raw !== '1') {
      const variant = await variants.get(key, pickWidth(query.w));
      if (variant) {
        reply.header('etag', variant.etag).header('cache-control', IMMUTABLE).header('x-content-type-options', 'nosniff');
        if (request.headers['if-none-match'] === variant.etag) return reply.code(304).send();
        return reply.header('content-type', variant.contentType).header('content-length', variant.body.length).send(variant.body);
      }
    }
    const location = await service.locate(key);
    if (!location) return reply.code(404).send(NOT_FOUND);
    // The presigned link lives for an hour; the redirect may be reused for ten minutes of it.
    if ('redirect' in location) return reply.header('cache-control', 'public, max-age=600').redirect(location.redirect, 302);
    if (!(store instanceof DiskMediaStore)) return reply.code(404).send(NOT_FOUND);

    reply
      .header('content-type', location.contentType)
      .header('accept-ranges', 'bytes')
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'public, max-age=31536000, immutable');
    const range = parseRange(request.headers.range, location.size);
    if (request.headers.range && !range) return reply.code(416).header('content-range', `bytes */${location.size}`).send();
    if (range) {
      return reply
        .code(206)
        .header('content-range', `bytes ${range.start}-${range.end}/${location.size}`)
        .header('content-length', range.end - range.start + 1)
        .send(store.open(location.path, range));
    }
    return reply.header('content-length', location.size).send(store.open(location.path));
  });
};
