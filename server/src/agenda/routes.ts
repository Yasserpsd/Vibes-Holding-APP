import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { adminGuard, dashboardGuard, guard, optionalSession, parse, RequestError, sentOnly, sessionGuard } from '../auth/guard.js';
import type { AuthService } from '../auth/service.js';
import type { EnglishCache } from '../englishCache.js';
import { INTEREST_KEYS } from '../interests/types.js';
import { langOf } from '../lang.js';
import type { MediaService } from '../media/service.js';
import type { Translator } from '../translate.js';
import type { WorkshopNudgeService } from './nudges.js';
import type { AgendaEvent, AgendaService } from './service.js';

export type AgendaRoutesOptions = { service: AgendaService; auth: AuthService; autoPush?: boolean; translator?: Translator; nudges?: WorkshopNudgeService; media?: MediaService; english?: EnglishCache };

const MEMBERS_ONLY = { error: { code: 'members_only', message: 'تسجيلات الورش حصرية لأعضاء العضوية السنوية' } };

const registerSchema = z.object({ attendance: z.enum(['hq', 'online']), discountCode: z.string().trim().max(30).optional() });
const discountSchema = z.object({ code: z.string().trim().min(1).max(30) });
const verifySchema = z.object({ code: z.string().trim().min(6).max(120) });
/** M301: the guest's name and mobile (digits, an optional leading +, spaces allowed while typing). */
const guestSchema = z.object({
  name: z.string().trim().min(3, 'اكتب اسم الضيف').max(80),
  phone: z
    .string()
    .trim()
    .max(24)
    .transform((value) => value.replace(/[\s-]/gu, ''))
    .pipe(z.string().regex(/^\+?\d{8,15}$/u, 'اكتب رقم جوال الضيف بالأرقام')),
});
const guestDecisionSchema = z.object({ approve: z.boolean() });
const feedbackSchema = z.object({ happy: z.boolean(), text: z.string().trim().max(500).optional() });

const eventSchema = z.object({
  title: z.string().trim().min(3, 'اكتب اسم الفعالية').max(140),
  blurb: z.string().trim().max(1000).default(''),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'اكتب اليوم بصيغة 2026-10-05'),
  /** M70: every day a multi-day workshop runs (hand-picked; the service sorts, dedupes and keeps `date` = the first day). */
  dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'اكتب اليوم بصيغة 2026-10-05')).max(14, 'بحد أقصى 14 يومًا').optional(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, 'اكتب الوقت بصيغة 19:00').or(z.literal('')).default(''),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, 'اكتب الوقت بصيغة 21:00').or(z.literal('')).default(''),
  place: z.string().trim().max(200).default(''),
  onlineUrl: z.string().trim().url('اكتب رابطًا صحيحًا').max(300).or(z.literal('')).default(''),
  /** M77: the big hero image above the event details, uploaded from the dashboard. */
  imageUrl: z.string().trim().max(500).nullish(),
  /** M167: the square card image shown outside the event page. */
  coverUrl: z.string().trim().max(500).nullish(),
  /** M351: the English versions of the two pictures; absent on an edit = kept, null = the Arabic one is shown. */
  imageUrlEn: z.string().trim().max(500).nullish(),
  coverUrlEn: z.string().trim().max(500).nullish(),
  mode: z.enum(['hq', 'online', 'both']),
  feeSar: z.number().int().min(0).max(100_000).default(0),
  /** M182e: the pre-support list price, struck through in the app; 0 = hidden. */
  originalFeeSar: z.number().int().min(0).max(100_000).default(0),
  /** M107: the ACTIVE member's price (0 = ضمن العضوية بدون رسوم إضافية). */
  memberFeeSar: z.number().int().min(0).max(100_000).default(0),
  /** M107: the unified interest keys this event suits (targets the push, badges the agenda). */
  interests: z.array(z.enum(INTEREST_KEYS as [string, ...string[]])).max(10).default([]),
  open: z.boolean().default(true),
  /** M294: the in-person seats; 0 = no limit. A full event offers the waiting list. */
  seats: z.number().int().min(0).max(100_000).default(0),
  /** M191: the workshop's recordings in order, each a Bunny Stream video uploaded from the dashboard. */
  recordings: z
    // M192 (owner: «اضيف بانر شيك … لكل حلقة»): an optional banner per part, an uploaded image.
    .array(z.object({ title: z.string().trim().min(1, 'اكتب عنوان التسجيل').max(120), videoId: z.string().uuid(), image: z.string().trim().url().max(500).nullish() }))
    .max(14, 'بحد أقصى 14 تسجيلًا')
    .optional(),
  /** M192: the slides shown at the workshop, uploaded PDFs. */
  files: z
    .array(z.object({ title: z.string().trim().min(1, 'اكتب عنوان الملف').max(120), url: z.string().trim().url().max(500) }))
    .max(10, 'بحد أقصى 10 ملفات')
    .optional(),
  /** M43: the dashboard's own English wording; absent or empty = the automatic translation stands. */
  english: z.object({ title: z.string().trim().max(140).default(''), blurb: z.string().trim().max(1000).default(''), place: z.string().trim().max(200).default('') }).nullish(),
});

const idSchema = z.object({ id: z.string().uuid() });
const rowSchema = z.object({ id: z.string().uuid(), rowId: z.string().uuid() });

/** M41 «أجندة النادي»: the public agenda, the one-tap registration, and the dashboard's event management. */
export const agendaRoutes: FastifyPluginAsync<AgendaRoutesOptions> = async (app, { service, auth, autoPush = true, translator, nudges, media, english }) => {
  // Owner (2026-11-04): the recording and slide titles («اليوم الأول») read in English in the English app.
  const englishParts = async <T extends { recordings?: { title: string }[]; files?: { title: string }[] }>(event: T, lang: ReturnType<typeof langOf>): Promise<T> => {
    if (!english || lang !== 'en' || (!event.recordings?.length && !event.files?.length)) return event;
    return {
      ...event,
      ...(event.recordings ? { recordings: await english.rows(event.recordings, ['title'], lang) } : {}),
      ...(event.files ? { files: await english.rows(event.files, ['title'], lang) } : {}),
    };
  };
  const requireSession = sessionGuard(auth);
  const requireAdmin = dashboardGuard(auth);
  const requireAppAdmin = adminGuard(auth);
  const whoIs = optionalSession(auth);

  /** M43: his own wording from the editor wins for good; otherwise AI writes the English once and
   * rewrites it only while the Arabic changes and he never edited it. */
  const applyEnglish = async (event: AgendaEvent, manual: { title: string; blurb: string; place: string } | null | undefined, previous: AgendaEvent | null): Promise<void> => {
    const manualSet = manual && (manual.title.trim() !== '' || manual.blurb.trim() !== '' || manual.place.trim() !== '') ? manual : null;
    if (manualSet) {
      if (manualSet.title !== (event.en?.title ?? '') || manualSet.blurb !== (event.en?.blurb ?? '') || manualSet.place !== (event.en?.place ?? '')) {
        await service.setEnglish(event.id, { title: manualSet.title, blurb: manualSet.blurb, place: manualSet.place || null }, false);
      }
      return;
    }
    if (!translator || translator.mode === 'off') return;
    const arabicChanged = !previous || previous.title !== event.title || previous.blurb !== event.blurb || previous.place !== event.place;
    if (event.en != null && (event.enAuto === false || !arabicChanged)) return;
    const out = await translator.translate([event.title, event.blurb, event.place]);
    if (out) await service.setEnglish(event.id, { title: out[0] || event.title, blurb: out[1] || event.blurb, place: event.place ? out[2] || event.place : null }, true);
  };

  /** M239: events saved without English (translator was off, or created before M43) get it once; never touches the owner's own wording (enAuto false). */
  let backfillRunning = false;
  let backfillAt = 0;
  const backfillEnglish = async (): Promise<void> => {
    if (backfillRunning || !translator || translator.mode === 'off' || Date.now() - backfillAt < 600_000) return;
    backfillRunning = true;
    backfillAt = Date.now();
    try {
      for (const event of await service.missingEnglish()) {
        const out = await translator.translate([event.title, event.blurb, event.place]);
        if (out) await service.fillEnglish(event.id, { title: event.title, blurb: event.blurb, place: event.place }, { title: out[0] || event.title, blurb: out[1] || event.blurb, place: event.place ? out[2] || event.place : null });
      }
    } catch (error) {
      app.log.warn({ err: error }, 'agenda: English backfill failed');
    } finally {
      backfillRunning = false;
    }
  };
  setTimeout(() => void backfillEnglish(), 60_000).unref();

  /** M191: a recording joins an event only once Bunny has it playable; ones already on the event pass as they are. M192: the same for the slides. */
  const checkAttachments = async (input: { recordings?: { videoId: string; image?: string | null }[]; files?: { url: string }[] }, previous: AgendaEvent | null): Promise<void> => {
    const knownVideos = new Set((previous?.recordings ?? []).map((recording) => recording.videoId));
    const knownFiles = new Set((previous?.files ?? []).map((file) => file.url));
    const knownImages = new Set((previous?.recordings ?? []).flatMap((recording) => (recording.image ? [recording.image] : [])));
    const banners = (input.recordings ?? []).flatMap((entry) => (entry.image && !knownImages.has(entry.image) ? [{ image: entry.image }] : []));
    const pending = [...(input.recordings ?? []).filter((entry) => !knownVideos.has(entry.videoId)), ...(input.files ?? []).filter((entry) => !knownFiles.has(entry.url)), ...banners];
    if (pending.length > 0 && !media) throw new RequestError('uploads_unavailable', 'رفع الملفات غير مفعّل على هذا الخادم', 503);
    for (const entry of pending) {
      if ('videoId' in entry) await media?.checkStream(entry.videoId);
      else if ('image' in entry) await media?.check(entry.image, 'image');
      else await media?.check(entry.url, 'document');
    }
  };

  app.get(
    '/api/agenda',
    guard(async (request) => {
      const who = await whoIs(request);
      const lang = langOf(request);
      if (lang === 'en') void backfillEnglish();
      const events = await service.forViewer(who?.me ?? null, lang);
      return { events: await Promise.all(events.map((event) => englishParts(event, lang))) };
    }),
  );

  app.get(
    '/api/agenda/:id',
    guard(async (request, reply) => {
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const who = await whoIs(request);
      const event = await service.viewerEvent(params.id, who?.me ?? null, langOf(request));
      if (!event) return reply.code(404).send({ error: { code: 'not_found', message: 'الفعالية غير موجودة' } });
      return { event: await englishParts(event, langOf(request)) };
    }),
  );

  app.post(
    '/api/agenda/:id/register',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const input = parse(registerSchema, request.body, reply);
      if (!input) return;
      const me = await auth.me(current.session);
      const result = await service.register(me, params.id, input.attendance, input.discountCode, langOf(request));
      return reply.code(201).send({
        registration: { id: result.registration.id, attendance: result.registration.attendance, paid: result.registration.paid },
        payment: result.payment,
      });
    }),
  );

  // M294: the waiting line of a full event — join (the answer is his place), leave, and the member's own cancel of a seat he paid nothing for.
  app.post(
    '/api/agenda/:id/waitlist',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const me = await auth.me(current.session);
      return reply.code(201).send({ waitlist: await service.joinWaitlist(me, params.id, langOf(request)) });
    }),
  );

  app.delete(
    '/api/agenda/:id/waitlist',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      await service.leaveWaitlist(current.session.contactId, params.id);
      return { ok: true };
    }),
  );

  app.post(
    '/api/agenda/:id/cancel',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      await service.cancel(current.session.contactId, params.id);
      return { ok: true };
    }),
  );

  // M107: «تحقق من الكود» — what a discount code does to THIS viewer's fee, before registering.
  app.post(
    '/api/agenda/:id/discount',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const input = parse(discountSchema, request.body, reply);
      if (!input) return;
      const me = await auth.me(current.session);
      return service.previewDiscount(me, params.id, input.code);
    }),
  );

  // M191: the workshop recordings, playable links for ACTIVE annual members only (whatever ticket anyone bought).
  app.get(
    '/api/agenda/:id/recordings',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      reply.header('cache-control', 'no-store');
      const event = await service.event(params.id);
      if (!event) return reply.code(404).send({ error: { code: 'not_found', message: 'الفعالية غير موجودة' } });
      const me = await auth.me(current.session);
      if (me.membership.status !== 'active') return reply.code(403).send(MEMBERS_ONLY);
      const recordings = (event.recordings ?? []).flatMap((recording) => {
        const playback = media?.memberPlayback(recording.videoId);
        return playback ? [{ title: recording.title, ...playback, ...(recording.image ? { poster: recording.image, image: recording.image } : {}) }] : [];
      });
      const files = [];
      for (const file of event.files ?? []) {
        const url = await media?.memberFileUrl(file.url);
        if (url) files.push({ title: file.title, url });
      }
      return englishParts({ recordings, files }, langOf(request));
    }),
  );

  // M107: the confirmed attendee's ticket (QR), shown in the app like the HQ pass.
  app.get(
    '/api/agenda/:id/ticket',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      return { ticket: await service.ticket(current.session.contactId, params.id) };
    }),
  );

  // M301 «دعوة ضيف»: the member asks to bring one guest on his confirmed in-person booking, takes the request back, and holds the guest ticket once the team approved.
  app.post(
    '/api/agenda/:id/guest',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const input = parse(guestSchema, request.body, reply);
      if (!input) return;
      const me = await auth.me(current.session);
      return reply.code(201).send({ guest: await service.requestGuest(me, params.id, input) });
    }),
  );

  app.delete(
    '/api/agenda/:id/guest',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      await service.withdrawGuest(current.session.contactId, params.id);
      return { ok: true };
    }),
  );

  app.get(
    '/api/agenda/:id/guest-ticket',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      reply.header('cache-control', 'no-store');
      return { ticket: await service.guestTicket(current.session.contactId, params.id) };
    }),
  );

  // M301 «سؤال واحد بعد الحضور»: the attendee's one answer (and the optional words of an unhappy one).
  app.post(
    '/api/agenda/:id/feedback',
    guard(async (request, reply) => {
      const current = await requireSession(request, reply);
      if (!current) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const input = parse(feedbackSchema, request.body, reply);
      if (!input) return;
      const me = await auth.me(current.session);
      return { answer: await service.answerFeedback(me, params.id, input.happy, input.text) };
    }),
  );

  // M107: the door scan (app admin accounts, like the HQ pass scanner).
  app.post(
    '/api/admin/agenda/verify',
    guard(async (request, reply) => {
      const admin = await requireAppAdmin(request, reply);
      if (!admin) return;
      const body = parse(verifySchema, request.body, reply);
      if (!body) return;
      return service.verifyTicket(body.code);
    }),
  );

  app.get(
    '/api/admin/agenda',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      return { events: await service.adminEvents() };
    }),
  );

  app.post(
    '/api/admin/agenda',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const input = parse(eventSchema, request.body, reply);
      if (!input) return;
      await checkAttachments(input, null);
      const { english, ...fields } = input;
      const event = await service.create(fields);
      await applyEnglish(event, english, null);
      // M42: a new open event tells every device by itself; the «إشعار» button stays for reminders.
      if (autoPush && event.open) {
        void service.notify(event.id).catch(() => undefined);
      }
      return reply.code(201).send({ event: (await service.event(event.id)) ?? event });
    }),
  );

  app.put(
    '/api/admin/agenda/:id',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const parsed = parse(eventSchema.partial(), request.body, reply);
      if (!parsed) return;
      // Zod 4 fills the defaults even under .partial(): only what the dashboard sent may change.
      const input = sentOnly(parsed, request.body);
      const previous = await service.event(params.id);
      await checkAttachments(input, previous);
      const { english, ...fields } = input;
      const updated = await service.update(params.id, fields);
      if (!updated) return reply.code(404).send({ error: { code: 'not_found', message: 'الفعالية غير موجودة' } });
      await applyEnglish(updated, english, previous);
      return { event: (await service.event(updated.id)) ?? updated };
    }),
  );

  app.delete(
    '/api/admin/agenda/:id',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const removed = await service.remove(params.id);
      if (!removed) return reply.code(404).send({ error: { code: 'not_found', message: 'الفعالية غير موجودة' } });
      return { ok: true };
    }),
  );

  app.get(
    '/api/admin/agenda/:id/registrations',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      // M294: the waiting line in order, the cancelled bookings and the seats taken ride along.
      return { registrations: await service.registrations(params.id), ...(await service.adminSeats(params.id)) };
    }),
  );

  // M294: the team removes a confirmed booking (a paid one included; no money moves here) or takes someone out of the line.
  app.delete(
    '/api/admin/agenda/:id/registrations/:rowId',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(rowSchema, request.params, reply);
      if (!params) return;
      await service.adminRemoveRegistration(params.id, params.rowId);
      return { ok: true };
    }),
  );

  app.delete(
    '/api/admin/agenda/:id/waitlist/:rowId',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(rowSchema, request.params, reply);
      if (!params) return;
      if (!(await service.adminRemoveWaiting(params.id, params.rowId))) return reply.code(404).send({ error: { code: 'not_found', message: 'هذا الاسم ليس في قائمة الانتظار' } });
      return { ok: true };
    }),
  );

  // M301: the team answers a guest request (an approval seats the guest under the waiting-list rules; a decline also takes back an approval).
  app.post(
    '/api/admin/agenda/:id/guests/:rowId/decision',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(rowSchema, request.params, reply);
      if (!params) return;
      const body = parse(guestDecisionSchema, request.body, reply);
      if (!body) return;
      return { guest: await service.decideGuest(params.id, params.rowId, body.approve) };
    }),
  );

  app.post(
    '/api/admin/agenda/:id/notify',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      return { ok: true, ...(await service.notify(params.id)) };
    }),
  );
  // M173: the 12-hour workshop nudges — the state, the switch, and «ابعت التذكير دلوقتي» (no dashboard UI yet; admin-session.mjs probes).
  if (nudges) {
    app.get(
      '/api/admin/agenda/nudges',
      guard(async (request, reply) => {
        const admin = await requireAdmin(request, reply);
        if (!admin) return;
        return nudges.load();
      }),
    );
    app.put(
      '/api/admin/agenda/nudges',
      guard(async (request, reply) => {
        const admin = await requireAdmin(request, reply);
        if (!admin) return;
        const body = parse(z.object({ enabled: z.boolean() }), request.body, reply);
        if (!body) return;
        return nudges.setEnabled(body.enabled);
      }),
    );
    app.post(
      '/api/admin/agenda/nudges/push',
      guard(async (request, reply) => {
        const admin = await requireAdmin(request, reply);
        if (!admin) return;
        const result = await nudges.sendNow();
        if (!result) return reply.code(409).send({ error: { code: 'no_event', message: 'لا توجد ورشة مفتوحة قادمة أو هناك إرسال جارٍ — حاول بعد قليل' } });
        return { ok: true, ...result };
      }),
    );
  }
};
