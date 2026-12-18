import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, parse, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { AVATAR_ID, readFlag, readLibraryAvatar } from './library.js';
import { PHOTO_MAX_BYTES, PHOTO_TYPES, type AvatarService } from './service.js';
import type { SocialPictures } from './suggest.js';

export type AvatarRoutesOptions = {
  service: AvatarService;
  auth: AuthService;
  /** «ملفاتي»: told of every picture a member uploads (never awaited, never fails the upload). */
  onPhoto?: (contactId: number, body: Buffer, contentType: string) => void;
  /** M366: where a picture he already has may be found («ملفاتي», his Google picture). */
  suggest?: {
    files: {
      newestPhoto(contactId: number): Promise<{ id: string } | null>;
      readBytes(contactId: number, id: string): Promise<{ body: Buffer; contentType: string } | null>;
      openLink(contactId: number, id: string): Promise<{ url: string }>;
    };
    social: SocialPictures;
  };
};

/** M366: the picture offered to a member who still wears a library face. */
export type PictureSuggestion = { photo: boolean; candidate: { from: 'files'; id: string; url: string } | { from: 'google'; url: string } | null };

const chooseSchema = z.object({ avatar: z.string().trim().max(40) });
const photoSchema = z.object({ contentType: z.string().trim().toLowerCase().max(60), data: z.string().min(100) });
const contactSchema = z.object({ contactId: z.coerce.number().int().positive() });
const kindSchema = z.object({ woman: z.boolean() });
const useSchema = z.discriminatedUnion('from', [z.object({ from: z.literal('files'), id: z.string().trim().min(1).max(60) }), z.object({ from: z.literal('google') })]);
const UNAVAILABLE = { error: { code: 'picture_unavailable', message: 'تعذّر الوصول إلى هذه الصورة الآن، اختر صورة من الجوال' } };

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NOT_FOUND = { error: { code: 'not_found', message: 'الصورة غير موجودة' } };

/**
 * M315: the account's picture. The two picture routes are public files (a face of the library, or a member's photo
 * under a random name that never changes — a new upload gets a new name), cacheable for a year. Everything under
 * `/api/` is the account's own and answered `no-store` (rule 8).
 */
export const avatarRoutes: FastifyPluginAsync<AvatarRoutesOptions> = async (app, { service, auth, onPhoto, suggest }) => {
  const requireSession = sessionGuard(auth);
  const requireAdmin = dashboardGuard(auth);

  app.get('/avatars/:file', async (request, reply) => {
    const id = String((request.params as { file?: string }).file ?? '').replace(/\.webp$/, '');
    const body = AVATAR_ID.test(id) ? readLibraryAvatar(id) : null;
    if (!body) return reply.code(404).send(NOT_FOUND);
    return reply.header('content-type', 'image/webp').header('cache-control', IMMUTABLE).header('x-content-type-options', 'nosniff').send(body);
  });

  // The round flag pin of a country (M315: a real picture, the same on every phone).
  app.get('/flags/:file', async (request, reply) => {
    const body = readFlag(String((request.params as { file?: string }).file ?? '').replace(/\.webp$/, ''));
    if (!body) return reply.code(404).send(NOT_FOUND);
    return reply.header('content-type', 'image/webp').header('cache-control', IMMUTABLE).header('x-content-type-options', 'nosniff').send(body);
  });

  // The picker's small copy of a library face.
  app.get('/avatars/thumb/:file', async (request, reply) => {
    const id = String((request.params as { file?: string }).file ?? '').replace(/.webp$/, '');
    const body = AVATAR_ID.test(id) ? readLibraryAvatar(id, true) : null;
    if (!body) return reply.code(404).send(NOT_FOUND);
    return reply.header('content-type', 'image/webp').header('cache-control', IMMUTABLE).header('x-content-type-options', 'nosniff').send(body);
  });

  app.get('/avatars/photo/:file', async (request, reply) => {
    const body = await service.readPhoto(String((request.params as { file?: string }).file ?? ''));
    if (!body) return reply.code(404).send(NOT_FOUND);
    return reply.header('content-type', 'image/webp').header('cache-control', IMMUTABLE).header('x-content-type-options', 'nosniff').send(body);
  });

  app.get(
    '/api/me/picture',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const me = await auth.me(current.session);
      return service.mine(me.id, me.phone, me.name);
    }),
  );

  // He picks a face of the library ('' = the face of his country again).
  app.put(
    '/api/me/picture',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(chooseSchema, request.body, reply);
      if (!input) return;
      const me = await auth.me(current.session);
      await service.choose(me.id, input.avatar, me.name);
      return service.mine(me.id, me.phone, me.name);
    }),
  );

  // His own photo, sent as base64 in one request (a phone picture; the server cuts and shrinks it).
  app.post(
    '/api/me/picture/photo',
    { bodyLimit: Math.ceil(PHOTO_MAX_BYTES * 1.4) + 4096 },
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(photoSchema, request.body, reply);
      if (!input) return;
      if (!PHOTO_TYPES.has(input.contentType)) return reply.code(400).send({ error: { code: 'unsupported_type', message: 'نوع الملف غير مدعوم: اختر صورة بصيغة JPG أو PNG' } });
      const me = await auth.me(current.session);
      const photo = Buffer.from(input.data, 'base64');
      await service.upload(me.id, photo);
      // «ملفاتي» (owner, 2026-12-17: «حتى لو صورتي»): the picture he sent is kept with his documents too.
      onPhoto?.(me.id, photo, input.contentType);
      return reply.code(201).send(await service.mine(me.id, me.phone, me.name));
    }),
  );

  /**
   * M366: the picture he may already have, for the app's «استخدم هذه الصورة». Nothing while he wears his own photo;
   * the «ملفاتي» picture is shown through a short-lived link of his own file, the Google one through Google's link.
   */
  app.get(
    '/api/me/picture/suggestion',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const me = await auth.me(current.session);
      const mine = await service.mine(me.id, me.phone, me.name);
      const answer: PictureSuggestion = { photo: mine.source === 'photo', candidate: null };
      if (answer.photo || !suggest) return answer;
      const kept = await suggest.files.newestPhoto(me.id).catch(() => null);
      if (kept) {
        const link = await suggest.files.openLink(me.id, kept.id).catch(() => null);
        if (link) return { ...answer, candidate: { from: 'files', id: kept.id, url: link.url } };
      }
      const google = await suggest.social.get(me.id).catch(() => null);
      return google ? { ...answer, candidate: { from: 'google', url: google } } : answer;
    }),
  );

  // M366: «استخدم هذه الصورة» — the picture found above becomes his photo, through the same cut as an upload.
  app.post(
    '/api/me/picture/use',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const input = parse(useSchema, request.body, reply);
      if (!input) return;
      if (!suggest) return reply.code(404).send(UNAVAILABLE);
      const me = await auth.me(current.session);
      if (input.from === 'files') {
        const kept = await suggest.files.readBytes(me.id, input.id).catch(() => null);
        if (!kept || !PHOTO_TYPES.has(kept.contentType)) return reply.code(404).send(UNAVAILABLE);
        await service.upload(me.id, kept.body);
      } else {
        const url = await suggest.social.get(me.id);
        const body = url ? await suggest.social.read(url) : null;
        if (!body) return reply.code(404).send(UNAVAILABLE);
        await service.upload(me.id, body);
        // «ملفاتي» (owner, 2026-12-17): the picture he now wears is kept with his documents, like an upload.
        onPhoto?.(me.id, body, body[0] === 0x89 ? 'image/png' : 'image/jpeg');
      }
      return reply.code(201).send(await service.mine(me.id, me.phone, me.name));
    }),
  );

  app.delete(
    '/api/me/picture/photo',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const me = await auth.me(current.session);
      await service.removePhoto(me.id);
      return service.mine(me.id, me.phone, me.name);
    }),
  );

  // The team takes down a member's own photo (an unfit picture); his library face shows instead.
  app.delete(
    '/api/admin/members/:contactId/picture',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(contactSchema, request.params, reply);
      if (!params) return;
      return { removed: await service.removePhoto(params.contactId) };
    }),
  );

  // The team corrects which faces an account is offered (the women's or the men's).
  app.put(
    '/api/admin/members/:contactId/picture/kind',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(contactSchema, request.params, reply);
      if (!params) return;
      const body = parse(kindSchema, request.body, reply);
      if (!body) return;
      await service.setKind(params.contactId, body.woman);
      return { ok: true, woman: body.woman };
    }),
  );
};
