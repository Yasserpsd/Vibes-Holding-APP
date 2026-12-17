import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { dashboardGuard, guard, optionalSession, parse } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import { langOf } from '../lang.js';
import type { Notifier } from '../mail/notify.js';
import type { RequestsService } from '../requests/service.js';
import type { StreamCoverStore } from '../media/covers.js';
import type { KV } from '../store.js';
import type { SyncService } from '../sync/service.js';
import { getAboutContent } from './about.js';
import type { GoldenOffersService } from '../golden/service.js';
import { ContentError, adminContent, saveContentEdit } from './admin.js';
import type { EnglishSweep } from './englishSweep.js';
import { CONTENT_BLOCK_KEYS, MAX_CONTENT_TEXT } from './edits.js';
import { adminValues, saveContentValue } from './values.js';
import { getGoldenContent } from './golden.js';
import { getGuideContent } from './guide.js';
import { getHomeContent } from './home.js';
import { withFilmDoors } from './filmDoors.js';
import { getMeetupsContent } from './meetups.js';
import { getMembershipContent } from './membership.js';
import { appImages, doorViewer, imageSlots, opportunityImage, saveImage, serviceGalleries, serviceImages } from './images.js';
import { getServicesContent, publicServices, withFormVideos } from './services.js';
import { getFormsContent } from '../forms/content.js';

export type ContentRoutesOptions = { kv: KV; auth: AuthService; notifier: Notifier; sync: SyncService; offers: GoldenOffersService; englishSweep?: EnglishSweep; requests?: RequestsService; covers?: StreamCoverStore | null };

const requestSchema = z.object({
  answers: z.record(z.string().max(40), z.string().trim().max(300)).default({}),
});

const interestSchema = z.object({
  name: z.string().trim().max(120).default(''),
  phone: z.string().trim().max(40).default(''),
  note: z.string().trim().max(500).default(''),
});

const editSchema = z.object({
  block: z.enum(CONTENT_BLOCK_KEYS),
  path: z.string().trim().min(1).max(200),
  lang: z.enum(['ar', 'en']),
  /** `null` = back to the block's own text. */
  value: z.string().max(MAX_CONTENT_TEXT * 2).nullable(),
});

const valueSchema = z.object({
  block: z.enum(CONTENT_BLOCK_KEYS),
  path: z.string().trim().min(1).max(200),
  /** `null` = back to the seed's value (M33 «القيم والأسعار»). */
  value: z.union([z.number(), z.string().max(500), z.boolean()]).nullable(),
  /** M351: `en` saves the English twin of a video value (empty or null = the Arabic video is shown); absent = the value itself. */
  lang: z.enum(['ar', 'en']).optional(),
});

const imageSchema = z.object({
  key: z.string().trim().min(1).max(80),
  /** `null` (or absent) = clear the slot (M81 «صور التطبيق»). */
  url: z.string().trim().max(500).nullish(),
  /** M270: `en` fills the slot's English picture (the English app's version of a banner that carries words). */
  lang: z.enum(['ar', 'en']).optional(),
});

/**
 * Server-driven content, in the language of the app that asks (`langOf`: `?lang=` or the app's header, Arabic
 * otherwise). Services are the only list shaped per account (locked for non-members). The dashboard edits the
 * wording of every block in both languages through the admin routes.
 */
export const contentRoutes: FastifyPluginAsync<ContentRoutesOptions> = async (app, { kv, auth, notifier, sync, offers, englishSweep, requests, covers }) => {
  const whoIs = optionalSession(auth);
  const requireAdmin = dashboardGuard(auth);

  app.get('/api/golden', async (request) => {
    const content = await getGoldenContent(kv, langOf(request));
    // M121: the owner's uploaded photo rides on the opportunity entry inside the block the app already reads.
    return { ...content, opportunity: { ...content.opportunity, imageUrl: await opportunityImage(kv, langOf(request)) } };
  });

  // The native offer page (PROJECT_BRIEF §5.1): blocks pulled from the company's web /offer/ page.
  // Guests may read it like the golden portal. An empty blocks list means the first pull has not
  // landed yet; the app shows its pending state and the interest CTA still works.
  app.get(
    '/api/golden/offer/:code',
    guard(async (request, reply) => {
      const code = String((request.params as { code?: string }).code ?? '');
      const content = await getGoldenContent(kv, langOf(request));
      const company = [content.umbrella, ...content.companies].find((entry) => entry.code === code);
      if (!company) return reply.code(404).send({ error: { code: 'not_found', message: 'الشركة غير موجودة' } });
      const offer = offers.get(code);
      return {
        company: { code: company.code, name: company.name, tagline: company.tagline, logoUrl: company.logoUrl },
        // M242: the English app gets the page's English copy (golden/service.ts); until it exists, the Arabic one.
        blocks: (langOf(request) === 'en' ? (offer?.blocksEn ?? offer?.blocks) : offer?.blocks) ?? [],
        fetchedAt: offer?.fetchedAt ?? null,
        disclaimer: content.disclaimer,
      };
    }),
  );

  // «سجّل اهتمامك»: the offer page's call to action, kept in-app. The management is mailed; nothing leaves the app.
  app.post(
    '/api/golden/offer/:code/interest',
    guard(async (request, reply) => {
      const code = String((request.params as { code?: string }).code ?? '');
      const body = parse(interestSchema, request.body, reply);
      if (!body) return;
      const arabic = await getGoldenContent(kv, 'ar');
      const company = [arabic.umbrella, ...arabic.companies].find((entry) => entry.code === code);
      if (!company) return reply.code(404).send({ error: { code: 'not_found', message: 'الشركة غير موجودة' } });
      const who = await whoIs(request);
      const me = who?.me ?? null;
      if (!me && !body.phone.trim()) {
        return reply.code(400).send({ error: { code: 'invalid', message: 'أدخل رقم الجوال للتواصل معك' } });
      }
      notifier.goldenInterest({
        companyName: company.name,
        code: company.code,
        sender: me ? { name: me.name, phone: me.phone, email: me.email } : null,
        name: body.name,
        phone: body.phone,
        note: body.note,
      });
      // M138: a member's interest lands on his timeline with a receipt mail; a guest leaves only the admin mail.
      if (me) {
        const note = body.note.trim();
        await requests?.record(me, { kind: 'golden', title: company.name, ref: company.code, rows: note ? [{ label: 'ملاحظتك', labelEn: 'Your note', value: note }] : [], lang: langOf(request) });
      }
      return { ok: true };
    }),
  );
  // M81 extension: the owner-filled screen banners (home/golden/membership/about), empty keys left out.
  // M270: plus the home's moving banners and the photo sets, each in the asking app's language.
  // 2026-12-18: the home tiles turn per viewer (content/images.ts doorViewer).
  app.get('/api/images', async (request) =>
    appImages(kv, langOf(request), doorViewer(request.headers.authorization, request.ip, request.headers['user-agent'])),
  );
  app.get('/api/membership', async (request) => getMembershipContent(kv, langOf(request)));
  // M364: a persona film with an owner's cover reaches the app under the cover's tag (media/covers.ts).
  app.get('/api/home', async (request) => {
    // M365-20: plus the doors under each persona's film (additive; older apps ignore the field).
    const home = withFilmDoors(await getHomeContent(kv, langOf(request)), langOf(request));
    return covers ? covers.tagLinks(home) : home;
  });
  // M119: the five club meetups — content only; registration goes through the forms module.
  app.get('/api/meetups', async (request) => getMeetupsContent(kv, langOf(request)));
  app.get('/api/about', async (request) => getAboutContent(kv, langOf(request)));
  app.get('/api/guide', async (request) => getGuideContent(kv, langOf(request)));

  app.get(
    '/api/services',
    guard(async (request) => {
      const who = await whoIs(request);
      // M348: a service that opens a form plays the form's guide video (one field for both pages).
      // M351: the forms are read in the asking app's language, so an English reader gets the form's English video.
      const list = publicServices(withFormVideos(await getServicesContent(kv, langOf(request)), (await getFormsContent(kv, langOf(request))).forms), who?.me ?? null);
      // M81 + M105: the owner's uploaded service photos ride on the services the app already reads —
      // `imageUrl` stays the first photo (older apps), `imageUrls` carries the whole rotating banner.
      const images = await serviceImages(kv, langOf(request));
      const galleries = await serviceGalleries(kv, langOf(request));
      return { ...list, services: list.services.map((service) => ({ ...service, imageUrl: images[service.key] ?? null, imageUrls: galleries[service.key] ?? [] })) };
    }),
  );

  app.get(
    '/api/services/:key',
    guard(async (request, reply) => {
      const key = String((request.params as { key?: string }).key ?? '');
      const content = withFormVideos(await getServicesContent(kv, langOf(request)), (await getFormsContent(kv, langOf(request))).forms);
      const who = await whoIs(request);
      const list = publicServices(content, who?.me ?? null);
      const service = list.services.find((entry) => entry.key === key);
      if (!service) return reply.code(404).send({ error: { code: 'not_found', message: 'الخدمة غير موجودة' } });
      const images = await serviceImages(kv, langOf(request));
      const galleries = await serviceGalleries(kv, langOf(request));
      return { service: { ...service, imageUrl: images[service.key] ?? null, imageUrls: galleries[service.key] ?? [] }, lockedText: list.lockedText, isMember: list.isMember, upsell: list.upsell };
    }),
  );

  // A WhatsApp handover leaves the app, so the management is told right away, whether or not the
  // member finishes sending the message. Locked services (no action for this account) are refused.
  // The management reads Arabic: the mail names the service and its fields from the Arabic block.
  app.post(
    '/api/services/:key/request',
    guard(async (request, reply) => {
      const key = String((request.params as { key?: string }).key ?? '');
      const body = parse(requestSchema, request.body, reply);
      if (!body) return;
      const lang = langOf(request);
      const content = await getServicesContent(kv, lang);
      const who = await whoIs(request);
      const service = publicServices(content, who?.me ?? null).services.find((entry) => entry.key === key);
      if (!service) return reply.code(404).send({ error: { code: 'not_found', message: 'الخدمة غير موجودة' } });
      if (!service.action || service.action.type !== 'whatsapp') {
        return reply.code(403).send({ error: { code: 'locked', message: 'هذه الخدمة غير متاحة لحسابك' } });
      }
      const arabic = lang === 'ar' ? content : await getServicesContent(kv, 'ar');
      const arabicService = arabic.services.find((entry) => entry.key === key);
      const arabicFields = arabicService?.action.type === 'whatsapp' ? arabicService.action.fields : [];
      const fields = service.action.fields;
      const answers = fields.map((field) => ({ label: arabicFields.find((entry) => entry.key === field.key)?.label ?? field.label, value: body.answers[field.key] ?? '' }));
      const me = who?.me ?? null;
      notifier.serviceRequested({
        serviceTitle: arabicService?.title ?? service.title,
        answers,
        sender: me ? { name: me.name, phone: me.phone, email: me.email } : null,
        channel: service.action.phone,
      });
      // M138: the request is kept for «متابعة طلباتي» and the member gets his receipt at once.
      if (me) {
        const rows = fields.map((field, index) => ({ label: answers[index]?.label ?? field.label, labelEn: field.label, value: (body.answers[field.key] ?? '').trim() })).filter((row) => row.value);
        await requests?.record(me, { kind: 'service', title: arabicService?.title ?? service.title, ref: key, rows, lang });
      }
      return { ok: true };
    }),
  );

  app.get(
    '/api/admin/content',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return adminContent(kv);
    }),
  );

  app.put(
    '/api/admin/content',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const body = parse(editSchema, request.body, reply);
      if (!body) return;
      try {
        const saved = await saveContentEdit(kv, { ...body, by: admin.me.name });
        // Open apps hear it through /api/sync and read the block again at once.
        await sync.bump('content').catch(() => undefined);
        // M122: an Arabic edit gets its English written by AI moments later, with no step from the owner.
        if (body.lang === 'ar') englishSweep?.kick();
        return { ok: true, ...saved };
      } catch (error) {
        if (error instanceof ContentError) return reply.code(400).send({ error: { code: 'invalid', message: error.message } });
        throw error;
      }
    }),
  );

  // M122: run the English sweep now (the dashboard's «فحص الإنجليزية») and answer with what it did.
  app.post(
    '/api/admin/content/english-sweep',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      if (!englishSweep) return reply.code(404).send({ error: { code: 'off', message: 'الترجمة التلقائية غير مفعّلة (لا يوجد مفتاح OpenAI)' } });
      return { ok: true, ...(await englishSweep.run()), ...englishSweep.status() };
    }),
  );

  // «تحديث الآن» for the golden offer pages: pulls every company's web page again without waiting for the schedule.
  app.post(
    '/api/admin/golden/refresh',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      await offers.refresh();
      await sync.bump('content').catch(() => undefined);
      return { ok: true, ...offers.status() };
    }),
  );

  // M81 «صور التطبيق»: the owner fills code-defined image slots with uploads; the app reads them inside hq/services.
  app.get(
    '/api/admin/content/images',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return { slots: await imageSlots(kv) };
    }),
  );

  app.put(
    '/api/admin/content/image',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const body = parse(imageSchema, request.body, reply);
      if (!body) return;
      const slot = await saveImage(kv, body.key, body.url ?? null, body.lang ?? 'ar');
      if (!slot) return reply.code(404).send({ error: { code: 'not_found', message: 'خانة الصورة غير موجودة' } });
      await sync.bump('content').catch(() => undefined);
      return { ok: true, slot };
    }),
  );

  // M33 «القيم والأسعار»: the prices, links, phone numbers, order numbers and switches of the same blocks.
  app.get(
    '/api/admin/content/values',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return adminValues(kv);
    }),
  );

  app.put(
    '/api/admin/content/value',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const body = parse(valueSchema, request.body, reply);
      if (!body) return;
      try {
        const saved = await saveContentValue(kv, { ...body, by: admin.me.name });
        await sync.bump('content').catch(() => undefined);
        return { ok: true, ...saved };
      } catch (error) {
        if (error instanceof ContentError) return reply.code(400).send({ error: { code: 'invalid', message: error.message } });
        throw error;
      }
    }),
  );
};
