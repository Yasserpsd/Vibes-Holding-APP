import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { adminGuard, dashboardGuard, guard, optionalSession, parse } from '../auth/guard.js';
import { PERSONAS, type AuthService, type Me } from '../auth/service.js';
import { firstName } from '../companion/tips.js';
import { isActiveMember } from '../content/services.js';
import { hubCall, type HubClient } from '../hub/types.js';
import { langOf, type AppLang } from '../lang.js';
import { MediaService } from '../media/service.js';
import type { PollsService, PollView } from '../polls/service.js';
import type { PersonalDevice, PushMessage, PushService } from '../push/service.js';
import type { SyncService } from '../sync/service.js';
import { countSkips } from '../whatsapp/audience.js';
import type { Refusal } from '../whatsapp/reasons.js';
import type { WaDelivery, WhatsappService } from '../whatsapp/service.js';
import { VERIFY_TEMPLATE, noticeTemplate } from '../whatsapp/templates.js';
import { accountInAudience, nextMorning, planAudience, quietHour, sweepRegistry, type AudienceAccount, type AudienceSpec } from '../whatsapp/tell.js';
import { namesHonorary, type GroupSpec } from './groups.js';
import type { UnverifiedReminder } from '../whatsapp/unverified.js';
import type { PostsEnglish } from './english.js';
import type { PostsHubSync } from './hubSync.js';
import type { PostOpens } from './opens.js';
import type { PostsSchedule } from './schedule.js';
import { AlreadyPublishedError, audienceFilter, audienceMemberIds, audienceOf, audienceSchema, canSee, fitsFilter, reachesHonorary, InvalidVideoError, localMedia, pollClosed, postInputSchema, postMediaUrls, schedulable, type AudienceFilter, type PaidState, type Post, type PostAudience, type PostInput, type PostsService, type PostViewer } from './service.js';

export type PostsRoutesOptions = { /** M296: the accounts whose number is unproven on WhatsApp, and the notice that reminds them. */ unverified?: UnverifiedReminder; /** M293: publishes a scheduled message at its time; the sending itself is handed to it from here. */ schedule?: PostsSchedule; /** M243: who opened each message (the dashboard's read stats). */ opens?: PostOpens; service: PostsService; auth: AuthService; hub: HubClient; polls: PollsService; push: PushService; media: MediaService; hubSync: PostsHubSync; sync: SyncService; autoPush?: boolean; english?: PostsEnglish; /** M235: a message addressed to ONE member is also announced on his WhatsApp. */ tellMember?: (contactId: number, ref: string, /** M287 */ template?: string | null) => void; /** M236: a message for everyone (persona null) or one category is announced to every account that fits. */ tellAudience?: (uuid: string, /** M275: partners only */ partners: boolean, /** M310: or several groups */ persona: GroupSpec, ref: string, /** M273: only whoever paid / did not pay. */ paid?: PaidState | null, /** M287 */ template?: string | null) => void; /** M251: the WhatsApp delivery of one message's notice, for the dashboard. */ delivery?: (postId: string) => Promise<WaDelivery>; /** M342: what the dashboard's count before a send reads of WhatsApp — never a send. */ whatsappInfo?: Pick<WhatsappService, 'enabled' | 'toldToday' | 'standing'> & Partial<Pick<WhatsappService, 'notOnWhatsapp'>>; /** M269: the reminder's WhatsApp half — starts in the background and says at once whether it started, is held for the night, or WhatsApp is off. */ remind?: (input: { uuid: string; /** M275 */ partners: boolean; persona: GroupSpec; paid?: PaidState | null; members: number[]; done: ReadonlySet<number>; ref: string; /** M287 */ template?: string | null }) => 'started' | 'night' | 'off' };

const listSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
  before: z.string().max(40).optional(),
});
const idSchema = z.object({ id: z.string().uuid() });

/**
 * M232 (owner: «توصله بإسمه بحيث الناس تحس بالخصوصية»): a management message opens with the reader's own name. The
 * English app greets with the English name when the account has one.
 */
export function greeting(lang: AppLang, name: string | null | undefined, nameEn?: string | null): string {
  if (lang === 'en') {
    // M239 (owner, 2026-11-14): never an Arabic name in English text — no English form yet means a neutral greeting.
    const english = (nameEn || '').trim();
    const own = (name || '').trim();
    const shown = english && !/[؀-ۿ]/.test(english) ? english : /[؀-ۿ]/.test(own) ? '' : own;
    if (!english && !own) return '';
    return shown ? `Dear ${shown},` : 'Dear member,';
  }
  const shown = (name || '').trim();
  return shown ? `الأستاذ/ ${shown}،` : '';
}

const HONORARY_MEMBER = { error: { code: 'honorary', message: 'هذا العضو يحمل العضوية الشرفية، ولا تصله رسائل الإدارة ولا إشعاراتها' } };
const POPUP_NO_PUSH = { error: { code: 'popup', message: 'البوب أب يظهر داخل التطبيق عند فتحه، ولا يُرسل معه إشعار' } };

const NOT_FOUND = { error: { code: 'not_found', message: 'المنشور غير موجود' } };
// M293: the refusals of a schedule. The dashboard shows each sentence as it is.
const SCHEDULE_KIND = { error: { code: 'schedule_kind', message: 'الجدولة متاحة لرسائل الإدارة والفعاليات فقط' } };
const SCHEDULE_PAST = { error: { code: 'schedule_past', message: 'هذا الموعد قد مضى. اختر وقتًا قادمًا لجدولة الرسالة.' } };
const SCHEDULE_NIGHT = { error: { code: 'schedule_night', message: 'لا تُرسل رسائل واتساب بين 10 مساءً و8 صباحًا بتوقيت الرياض. اختر وقتًا آخر، أو ألغِ اختيار واتساب لهذه الرسالة.' } };
// M296: the refusals of a message for the accounts whose number is unproven. The dashboard shows each sentence as it is.
const UNVERIFIED_KIND = { error: { code: 'unverified_kind', message: 'تذكير غير الموثّقين رسالة إدارة فقط، فلا يُرسل كفعالية أو استفتاء أو بوب أب.' } };
const UNVERIFIED_NIGHT = { error: { code: 'unverified_night', message: 'لا تُرسل رسائل واتساب بين 10 مساءً و8 صباحًا بتوقيت الرياض. أرسل التذكير بعد 8 صباحًا، أو جدوِله لوقت آخر.' } };
const UNVERIFIED_RUNNING = { error: { code: 'unverified_running', message: 'تذكير سابق لغير الموثّقين ما زال يُرسل الآن. انتظر حتى ينتهي ثم أعد المحاولة.' } };
const UNVERIFIED_DASHBOARD = { error: { code: 'unverified_dashboard', message: 'تذكير غير الموثّقين يُرسل من لوحة التحكم فقط.' } };
/** M296: the reminder asks for its own Utility template, whatever «رسالة الواتس اب» says; until Meta approves it, the plain notice (M307) carries it. */
const UNVERIFIED_TEMPLATE = VERIFY_TEMPLATE;
const ALREADY_PUBLISHED = { error: { code: 'already_published', message: 'نُشرت هذه الرسالة في موعدها قبل حفظ تعديلك، فلم يُحفظ. حدّث الصفحة ثم عدّلها من جديد.' } };

/** What the app sees: no author, no draft fields. `audience` is only its type — the viewer labels «لك خصيصًا» / «لفئتك». */
function publicPost(post: Post, lang: AppLang = 'ar') {
  const { id, links, images, pinned, publishedAt } = post;
  // M351: the reader's own cover, square picture and video — the English ones where the owner gave them, else the Arabic.
  const { cover, square, youtubeId, video } = localMedia(post, lang);
  // M43: the English app reads the stored English (AI once, owner-editable); anything untranslated stays Arabic.
  const en = lang === 'en' ? (post.en ?? null) : null;
  const event = post.event ? { ...post.event, place: en?.place || post.event.place } : (post.event ?? null);
  return {
    id,
    title: en?.title || post.title,
    body: en?.body || post.body,
    links: en?.links ? links.map((link, index) => ({ ...link, label: en.links?.[index] || link.label })) : links,
    // M278: binaries before the cover read it as the first image, exactly as before; newer ones show `cover` on top
    // and skip it inside the content (`images` still starts with it).
    images: cover ? [cover, ...images] : images,
    cover,
    // M349: the list tile's own 1:1 picture. A key of its own — never inside `images`, so older bundles see no change.
    square,
    youtubeId,
    video,
    pinned,
    publishedAt,
    kind: post.kind ?? 'post',
    event,
    // M238: a chosen list reads in the app exactly like a message for one member («لك خصيصًا»).
    // M273: a message for whoever paid / did not pay reads in the app like one for a category («لفئتك»); M275: so does one for the Success Partners.
    // M296: a reminder for the accounts whose number is unproven reads the same way («لك خصيصًا»).
    audience: ['members', 'unverified'].includes(audienceOf(post).type) ? 'member' : ['paid', 'partners', 'groups'].includes(audienceOf(post).type) ? 'persona' : audienceOf(post).type,
  };
}

/** M180: the poll's option labels in the reader's language (ids and counts stay). */
function localPoll(post: Post, poll: PollView | null, lang: AppLang): PollView | null {
  const labels = lang === 'en' ? post.en?.options : undefined;
  return poll && labels ? { ...poll, options: poll.options.map((option, index) => ({ ...option, label: labels[index] || option.label })) } : poll;
}

/** M29: the app's admin composer sends a plain targeted message (no media) and its notification in one act. */
const composeSchema = z.object({
  title: z.string().trim().min(1).max(140),
  body: z.string().trim().min(1).max(6000),
  audience: audienceSchema,
});
const reachSchema = z.object({ audience: audienceSchema });
const memberSearchSchema = z.object({ q: z.string().trim().min(2).max(120) });

const voteSchema = z.object({ optionId: z.string().trim().min(1).max(40) });

/**
 * Who is reading «رسائل الإدارة», from his account: the ONE place a `PostViewer` is built. The inbox routes below
 * use it, and so does the app's search (M302) — a search may never judge an audience with a viewer of its own making.
 */
export async function postViewerFor(me: Me | null, unverified?: Pick<UnverifiedReminder, 'holds'>): Promise<PostViewer> {
  if (!me) return null;
  // M296: asked only for an account whose number is unproven (one kv read); everybody else costs nothing.
  const unproven = unverified ? await unverified.holds(me) : false;
  return { unproven, contactId: me.id, persona: me.persona, honorary: me.membership.kind === 'honorary', paid: isActiveMember(me), expired: me.membership.status === 'expired', partner: me.membership.kind === 'partner', name: firstName(me.name), nameEn: firstName(me.en?.name) };
}

/** «رسائل الإدارة»: the member's inbox feed (M29) and the dashboard's admin endpoints. */
export const postsRoutes: FastifyPluginAsync<PostsRoutesOptions> = async (app, { unverified, schedule, opens, service, auth, hub, polls, push, media, hubSync, sync, autoPush = true, english, tellMember, tellAudience, delivery, remind, whatsappInfo }) => {
  const requireAdmin = dashboardGuard(auth, true); // M28: moderators publish posts
  const maybeSession = optionalSession(auth);

  /** Who is reading: a guest — or a member the hub cannot confirm right now — sees only what is for everyone (M29). */
  const viewerOf = async (request: FastifyRequest): Promise<PostViewer> => viewerFrom(await maybeSession(request));
  const viewerFrom = async (current: Awaited<ReturnType<typeof maybeSession>>): Promise<PostViewer> => {
    return postViewerFor(current?.me ?? null, unverified);
  };

  /** M31: the post as the app reads it, with the poll block as THIS viewer may see it. */
  const viewerPost = async (post: Post, viewer: PostViewer, lang: AppLang = 'ar') => ({
    ...personal(publicPost(post, lang), viewer, lang),
    ...(post.kind === 'poll' ? { poll: localPoll(post, await polls.view(post, viewer?.contactId ?? null), lang) } : {}),
  });

  /** M232: a plain management message («رسالة الإدارة») reads as written to this member: his name opens it. */
  const personal = <T extends { kind: string; body: string }>(shown: T, viewer: PostViewer, lang: AppLang): T => {
    const hello = shown.kind === 'post' && viewer ? greeting(lang, viewer.name, viewer.nameEn) : '';
    return hello ? { ...shown, body: shown.body ? `${hello}\n\n${shown.body}` : hello } : shown;
  };

  /** M232 + M238: the refusal when a named member (the one, or any of a chosen list) is honorary; null when none is. */
  const honoraryIn = async (audience: PostAudience) => {
    if (audience.type === 'member') return (await auth.honoraryOf(audience.contactId)) ? HONORARY_MEMBER : null;
    if (audience.type !== 'members') return null;
    const held: string[] = [];
    for (const member of audience.members) if (await auth.honoraryOf(member.contactId)) held.push(member.name || `#${member.contactId}`);
    return held.length ? { error: { code: 'honorary', message: `أزل من القائمة أصحاب العضوية الشرفية، فلا تصلهم رسائل الإدارة ولا إشعاراتها: ${held.join('، ')}` } } : null;
  };

  /** How many registered devices the post's audience holds right now (M232: honorary members' devices never count). */
  const audienceDevices = async (post: Pick<Post, 'audience'>, uuid: string, fresh = false): Promise<number> => {
    const audience = audienceOf(post);
    if (audience.type === 'all') return push.reachable();
    // M296: the accounts whose number is unproven are named by the hub's registry only (like the Success Partners).
    if (audience.type === 'unverified') {
      const ids = await unverified?.ids(uuid);
      return ids ? (await push.tokensForAccounts(ids)).length : 0;
    }
    // M273: a category, a payment state, or both — as each device's account stood at its last registration.
    const filter = audienceFilter(audience);
    const fitting = await registryAccounts(uuid, filter, fresh);
    if (fitting) return (await push.tokensForAccounts(fitting, reachesHonorary(audience))).length;
    // M275: a device does not know a Success Partner: without the hub's registry nobody is counted or notified.
    if (filter?.partners) return 0;
    // M342: nor does it know a membership that ended from one never bought.
    if (filter?.paid === 'never' || filter?.paid === 'expired') return 0;
    if (filter) return (await push.tokensForSegment(filter.persona, filter.paid ? filter.paid === 'paid' : null)).length;
    let devices = 0;
    for (const contactId of audienceMemberIds(audience)) devices += (await push.tokensFor(contactId)).length;
    return devices;
  };

  /** M235 + M236: WhatsApp says a message arrived (its words stay in the app): to the one member it is addressed to, or to every account of its audience. */
  const announce = (post: Post, uuid: string) => {
    const audience = audienceOf(post);
    // M238: every member of a chosen list hears it like the one member of a personal message.
    // M296: the unproven numbers have their own sender — one notice per number per week, never at night.
    if (audience.type === 'unverified') return void unverified?.start({ uuid, postId: post.id, template: UNVERIFIED_TEMPLATE });
    const named = audienceMemberIds(audience);
    // M287: the notice says what kind of news it is (the dashboard's choice; an event invites by itself).
    const template = noticeTemplate(post);
    // M251: each member has his own ref — one shared ref let the first send answer «already sent» for the rest of the list.
    if (named.length) for (const contactId of named) tellMember?.(contactId, `post:${post.id}:${contactId}`, template);
    else {
      const spec = specOf(audience, uuid);
      tellAudience?.(uuid, spec.partners ?? false, spec.persona, `post:${post.id}`, spec.paid ?? null, template);
    }
  };

  /**
   * M347 (owner, 2026-12-10): a first publish between 22:00 and 08:00 Riyadh does not announce on WhatsApp at night.
   * The notice waits on the post for the coming 08:00 (kept in the store, so a restart loses nothing) and the
   * scheduler releases it once (`schedule.useHeld` below). The message itself and its app notification are untouched.
   * The unproven numbers never get here at night: their publish is refused (M296).
   */
  const announceByDay = async (post: Post, uuid: string): Promise<void> => {
    const now = Date.now();
    if (!schedule || whatsappInfo?.enabled !== true || !quietHour(now) || audienceOf(post).type === 'unverified') return announce(post, uuid);
    await service.holdWhatsapp(post.id, new Date(nextMorning(now)).toISOString());
    await service.setScheduleAdmin(post.id, uuid);
  };
  schedule?.useHeld(async (post, uuid) => {
    if (uuid || audienceMemberIds(audienceOf(post)).length > 0) return announce(post, uuid ?? '');
    // No admin id the hub accepts: the registry cannot be read, so the notice is marked instead of failing in silence.
    await service.holdWhatsapp(post.id, null);
    await service.markWhatsappSkipped(post.id, true);
    app.log.warn({ post: post.id }, 'whatsapp notice held for the morning did not leave: no admin id the hub accepts');
  });

  /**
   * M269: the name of every account, by id, for the WhatsApp status list. The names are the hub's (rule 2) and are
   * kept five minutes; a hub that cannot answer leaves the list with account numbers, as before.
   */
  type AccountRow = AudienceAccount & { name: string };
  let accountsCache: { at: number; rows: AccountRow[] } | null = null;
  /** M273: every account of the hub's registry (kept five minutes); `complete` is false when the hub stopped answering midway. */
  const accountRows = async (uuid: string, fresh = false): Promise<{ rows: AccountRow[]; complete: boolean }> => {
    if (!fresh && accountsCache && Date.now() - accountsCache.at < 5 * 60_000) return { rows: accountsCache.rows, complete: true };
    // M342: the same reading of the registry the WhatsApp senders make (whatsapp/tell.ts), with what a notice needs of each account.
    const registry = await sweepRegistry(hub, uuid);
    const rows: AccountRow[] = registry.rows.map((account) => ({ id: account.id, name: String(account.name ?? '').trim(), phone: account.phone, email: account.email, lang: account.lang, persona: account.persona, state: account.state, honorary: account.honorary, partner: account.partner }));
    // A hub that stopped answering: the list still opens, rows without a name show the account number.
    if (registry.complete) accountsCache = { at: Date.now(), rows };
    return { rows, complete: registry.complete };
  };
  /**
   * M273: the accounts a payment filter names, by the hub's registry (rule 2). A device only knows the membership as it
   * stood at its last launch, so a member who paid an hour ago must not hear «لم يدفع» from it. Null when the audience
   * has no payment filter, or the hub cannot answer now — the devices' own note decides then. M275: the Success Partners
   * are named by the registry only.
   */
  const registryAccounts = async (uuid: string, filter: AudienceFilter | null, fresh = false): Promise<Set<number> | null> => {
    // M310: «العضوية الشرفية» is named by the registry too (a device's own note may be older).
    if (!filter || (!filter.paid && !filter.partners && !namesHonorary(filter.persona))) return null;
    const { rows, complete } = await accountRows(uuid, fresh);
    return complete ? new Set(rows.filter((row) => accountInAudience(row, filter.persona, filter.paid, filter.partners)).map((row) => row.id)) : null;
  };
  const accountNames = async (uuid: string): Promise<Map<number, string>> => {
    const names = new Map<number, string>();
    for (const row of (await accountRows(uuid)).rows) if (row.name) names.set(row.id, row.name);
    return names;
  };

  /** M269: who needs no reminder — whoever opened the message; for a poll that still takes votes, whoever voted. */
  const doneWith = async (post: Post): Promise<Set<number>> => {
    if (post.kind === 'poll' && post.poll && !pollClosed(post.poll)) return new Set(await polls.voters(post.id));
    return new Set((opens ? await opens.list(post.id) : []).map((open) => open.contactId));
  };

  /**
   * M342: which devices a message's notification is for — ONE rule, used by the send (`pushPost`) and by the count
   * the dashboard shows before it (`channelsOf`). `done` = a reminder leaves alone whoever opened the message.
   */
  const deviceRule = async (audience: PostAudience, uuid: string, done: ReadonlySet<number> | null, fresh: boolean, unprovenIds?: Set<number> | null): Promise<(device: PersonalDevice) => boolean> => {
    const named = audienceMemberIds(audience);
    const filter = audienceFilter(audience);
    // M273: a payment filter is judged by the hub's registry as it is this minute, not by the device's older note.
    const fitting = await registryAccounts(uuid, filter, fresh);
    // M296: only the accounts whose number is unproven this minute; nobody when the registry cannot be read.
    const unproven = audience.type === 'unverified' ? ((unprovenIds !== undefined ? unprovenIds : await unverified?.ids(uuid)) ?? new Set<number>()) : null;
    return (device) => {
      if (filter && (fitting ? !fitting.has(device.contactId) : !fitsFilter(filter, { persona: device.persona, paid: device.member, honorary: device.honorary }))) return false;
      if (named.length && !named.includes(device.contactId)) return false;
      if (unproven && !unproven.has(device.contactId)) return false;
      // M269: a reminder leaves alone whoever already opened the message (a poll: already voted).
      if (done?.has(device.contactId)) return false;
      return true;
    };
  };

  /** M342: the audience as the WhatsApp senders are given it — the announcement, the reminder and their count build it here. */
  const specOf = (audience: PostAudience, uuid: string): AudienceSpec => {
    const filter = audienceFilter(audience);
    return { uuid, partners: filter?.partners ?? false, persona: filter?.persona ?? null, paid: filter?.paid ?? null, members: audienceMemberIds(audience) };
  };

  /** A notification with no words: enough for the push service to read its kind (a management message) and each account's switch. */
  const PROBE: PushMessage = { title: '', body: '', data: { type: 'post' } };

  /**
   * M342 (owner, 2026-12-08: «يكون في تحديد فعلي للرقم الحقيقي اللي هرسله»): before a send or a reminder, how many
   * accounts of the audience each channel really reaches now, and why it misses the others. Nothing is sent. WhatsApp
   * is the senders' own plan (`planAudience`), the notification the senders' own rule (`deviceRule`): the figures
   * are the send's, counted a moment earlier. E-mail is no channel of its own — it stands in for a WhatsApp notice
   * Meta kept holding (M251), so it is counted over the accounts WhatsApp leaves to.
   */
  const channelsOf = async (audience: PostAudience, uuid: string, reminder: { done: ReadonlySet<number> } | null) => {
    const now = Date.now();
    const enabled = whatsappInfo?.enabled === true;
    const standing = enabled && whatsappInfo ? await whatsappInfo.standing(now) : { refused: new Map<string, Refusal>(), hold: null };
    let people: { id: number }[] | null = null;
    let whatsapp: { state: 'ready' | 'off' | 'night' | 'morning'; send: number | null; skipped: { reason: string; count: number }[]; doubtful: number; hold: Refusal | null };
    let email: { fallback: number; none: number } | null = null;
    let unprovenIds: Set<number> | null | undefined;
    if (audience.type === 'unverified') {
      // M296: the reminder for the unproven numbers keeps its own rule (one notice a week per number) and its own count.
      unprovenIds = (await unverified?.ids(uuid)) ?? null;
      const count = unverified ? await unverified.count(uuid, now) : null;
      people = unprovenIds ? [...unprovenIds].map((id) => ({ id })) : null;
      whatsapp = {
        state: !count?.whatsapp ? 'off' : count.night ? 'night' : 'ready',
        send: count?.ready ?? null,
        skipped: count ? [{ reason: 'reminded_week', count: count.held }, { reason: 'unreachable', count: count.unreachable }].filter((entry) => entry.count > 0) : [],
        doubtful: 0,
        hold: standing.hold,
      };
    } else {
      const plan = await planAudience(
        { hub, whatsapp: whatsappInfo, registry: async (id) => ({ ...(await accountRows(id)), error: null }) },
        { ...specOf(audience, uuid), mode: reminder ? 'remind' : 'announce', done: reminder?.done, now },
      );
      const missing = plan.seen - plan.audience.length;
      people = plan.complete ? plan.audience : null;
      whatsapp = {
        // M347: a first send at night keeps its WhatsApp notice for 08:00 (`morning`); a reminder at night sends none (`night`).
        state: !enabled ? 'off' : quietHour(now) ? (reminder ? 'night' : 'morning') : 'ready',
        send: plan.complete ? plan.send.length : null,
        // A named member the registry no longer holds is said too.
        skipped: plan.complete ? [...countSkips(plan.skipped), ...(audienceMemberIds(audience).length && missing > 0 ? [{ reason: 'gone', count: missing }] : [])] : [],
        doubtful: plan.send.filter((target) => standing.refused.get(target.phone) === 'not_on_whatsapp').length,
        hold: standing.hold,
      };
      if (plan.complete) {
        const mailed = plan.send.filter((target) => String(target.person.email ?? '').trim() !== '').length;
        email = { fallback: mailed, none: plan.send.length - mailed };
      }
    }
    const wanted = await deviceRule(audience, uuid, reminder?.done ?? null, false, unprovenIds);
    const heard = await push.previewPersonal((device) => (wanted(device) ? PROBE : null), reachesHonorary(audience));
    const missed = { opened: 0, silenced: 0, no_device: 0 };
    for (const { id } of people ?? []) {
      if (heard.accounts.has(id)) continue;
      missed[reminder?.done.has(id) ? 'opened' : heard.silenced.has(id) ? 'silenced' : 'no_device'] += 1;
    }
    return {
      /** The accounts of the audience as the hub's registry holds them now; null when it cannot be read. */
      audience: people ? people.length : null,
      inbox: { reach: people ? people.length : null, opened: reminder && people ? people.filter(({ id }) => reminder.done.has(id)).length : null },
      whatsapp,
      push: { accounts: heard.accounts.size, devices: heard.devices, skipped: people ? (['opened', 'silenced', 'no_device'] as const).map((reason) => ({ reason, count: missed[reason] })).filter((entry) => entry.count > 0) : [] },
      email,
    };
  };

  /**
   * M342: the accounts of a message's audience WhatsApp was never asked to reach, each with its reason — only the
   * reasons that stay true whatever the message log still holds (no number, a number that cannot be dialled, a number
   * another account of the same send holds). Empty for the unproven numbers (their own sender counts them).
   * M347: and a number remembered as not on WhatsApp — left out of the send, never hidden from the list.
   */
  const missedOf = async (post: Post, uuid: string, told: ReadonlySet<number>) => {
    const audience = audienceOf(post);
    if (audience.type === 'unverified') return [];
    const plan = await planAudience({ hub, whatsapp: whatsappInfo ? { notOnWhatsapp: whatsappInfo.notOnWhatsapp?.bind(whatsappInfo) } : undefined, registry: async (id) => ({ ...(await accountRows(id)), error: null }) }, { ...specOf(audience, uuid), mode: 'announce' });
    if (!plan.complete) return [];
    return plan.skipped
      .filter(({ person, reason }) => (reason === 'no_phone' || reason === 'bad_phone' || reason === 'same_phone' || reason === 'not_on_whatsapp') && !told.has(person.id))
      .map(({ person, reason }) => ({ contactId: person.id, name: String(person.name ?? '').trim() || null, reason }));
  };

  /** One notification to exactly the post's audience. Only a delivered one is recorded on the post. */
  const pushPost = async (post: Post, uuid: string, reminder: { done: ReadonlySet<number>; titled: boolean } | null = null) => {
    // M180: an English app hears the message in English (the stored English; the Arabic only until it exists).
    const messageIn = (lang: AppLang, name: string | null, nameEn: string | null) => {
      const en = lang === 'en' ? post.en : null;
      const text = (en?.body || post.body).replace(/\s+/g, ' ').trim();
      const fallback = lang === 'en' ? 'A new message from the club management' : 'رسالة جديدة من إدارة النادي';
      // M232: the notification of a management message carries the member's name too.
      const hello = (post.kind ?? 'post') === 'post' ? greeting(lang, name, nameEn) : '';
      const line = text.length > 140 ? `${text.slice(0, 139)}…` : text || fallback;
      const title = en?.title || post.title;
      return {
        // M269: a reminder says it is one.
        title: reminder?.titled ? (lang === 'en' ? `Reminder: ${title}` : `تذكير: ${title}`) : title,
        body: hello ? `${hello} ${line}` : line,
        data: { type: 'post', postId: post.id, screen: `/posts/${post.id}` },
      };
    };
    const audience = audienceOf(post);
    const wanted = await deviceRule(audience, uuid, reminder?.done ?? null, true);
    // M232: every device hears its own wording; honorary members' devices are left out by the push service itself.
    const outcome = await push.broadcastPersonal((device) => (wanted(device) ? messageIn(device.lang === 'en' ? 'en' : 'ar', device.name, device.nameEn) : null), reachesHonorary(audience));
    if (outcome.sent > 0) await service.markNotified(post.id);
    return outcome;
  };

  /** Uploaded media must exist with the right kind; pasted image links pass as before. */
  const checkMedia = async (input: PostInput): Promise<void> => {
    // M351: the English twins pass the same checks as the Arabic media.
    const english = input.englishMedia ?? null;
    for (const url of [...(input.cover ? [input.cover] : []), ...(input.square ? [input.square] : []), ...(english?.cover ? [english.cover] : []), ...(english?.square ? [english.square] : []), ...input.images]) if (media.keyOf(url)) await media.check(url, 'image');
    for (const file of [input.videoFile, english?.videoFile]) {
      if (!file) continue;
      await media.check(file.url, 'video');
      if (file.poster) await media.check(file.poster, 'image');
      // M189: a Bunny video without an uploaded poster shows Bunny's own thumbnail.
      else file.poster = media.posterFor(file.url);
    }
  };

  /** Removes the uploaded files a changed or deleted post no longer uses, unless another post still does. */
  const dropUnused = async (before: Post, after: Post | null): Promise<void> => {
    const keys = (urls: string[]) => urls.map((url) => media.keyOf(url)).filter((key): key is string => key !== null);
    // What other posts use is matched by path alone, so a post saved under an older public domain still protects its files.
    const kept = new Set<string | null>((await service.listAll()).flatMap(postMediaUrls).map((url) => MediaService.keyInPath(url)));
    if (after) for (const key of keys(postMediaUrls(after))) kept.add(key);
    await media.discard(keys(postMediaUrls(before)).filter((key) => !kept.has(key)));
  };

  app.get(
    '/api/posts',
    guard(async (request, reply) => {
      const query = parse(listSchema, request.query, reply);
      if (!query) return;
      const viewer = await viewerOf(request);
      const lang = langOf(request);
      const { posts, more } = await service.listPublished(query.limit, query.before, viewer);
      return { posts: await Promise.all(posts.map((post) => viewerPost(post, viewer, lang))), more };
    }),
  );

  /** M232: the popups waiting for this viewer — the app opens the newest one it has not shown yet, once. */
  app.get(
    '/api/popups',
    guard(async (request, reply) => {
      const viewer = await viewerOf(request);
      const lang = langOf(request);
      void reply.header('cache-control', 'no-store');
      const popups = (await service.listPopups(viewer)).slice(0, 5).map((post) => {
        const shown = publicPost(post, lang);
        return { id: shown.id, title: shown.title, body: shown.body, image: shown.images[0] ?? null, link: shown.links[0] ?? null, publishedAt: shown.publishedAt, until: post.popup?.until ?? null };
      });
      return { popups };
    }),
  );

  app.get(
    '/api/posts/:id',
    guard(async (request, reply) => {
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const post = await service.get(params.id);
      const current = await maybeSession(request);
      const viewer = await viewerFrom(current);
      // A targeted post answers the wrong viewer exactly like a missing one: its existence is private too.
      if (!post || post.status !== 'published' || !canSee(post, viewer)) return reply.code(404).send(NOT_FOUND);
      // M243: the member opened the message — recorded for the dashboard, never awaited by the reader.
      if (current?.me) void opens?.record(post.id, { contactId: current.me.id, name: current.me.name ?? '', persona: current.me.persona ?? '' });
      return { post: await viewerPost(post, viewer, langOf(request)) };
    }),
  );

  /** M31: one standing vote per member, changeable until the poll closes. Members only. */
  app.post(
    '/api/posts/:id/vote',
    guard(async (request, reply) => {
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const input = parse(voteSchema, request.body, reply);
      if (!input) return;
      const viewer = await viewerOf(request);
      if (!viewer) return reply.code(401).send({ error: { code: 'unauthorized', message: 'سجّل الدخول أولًا للمشاركة في الاستفتاء' } });
      const post = await service.get(params.id);
      if (!post || post.status !== 'published' || !canSee(post, viewer)) return reply.code(404).send(NOT_FOUND);
      await polls.vote(post, viewer.contactId, input.optionId);
      return { poll: localPoll(post, await polls.view(post, viewer.contactId), langOf(request)) };
    }),
  );

  app.get(
    '/api/admin/posts',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      // M28/M29: a moderator publishes to everyone; the admin's targeted messages are not his to read.
      const all = await service.listAll();
      const listed = admin.level === 'admin' ? all : all.filter((post) => audienceOf(post).type === 'all');
      // M31: the dashboard reads every poll's live counts beside it.
      const posts = await Promise.all(
        listed.map(async (post) => (post.kind === 'poll' ? { ...post, pollResults: await polls.view(post, null, admin.level === 'admin') } : post)),
      );
      // M243: how many members opened each message; the names wait behind /api/admin/posts/:id/opens.
      const opened = opens ? await opens.counts(posts.map((post) => post.id)) : {};
      // M296: where the WhatsApp reminder of a message for the unproven numbers stands (its newest send, with its figures).
      const reminded = unverified && posts.some((post) => audienceOf(post).type === 'unverified') ? await unverified.runs() : {};
      return { posts: posts.map((post) => ({ ...post, opened: opened[post.id] ?? 0, ...(reminded[post.id] ? { unverifiedRun: reminded[post.id] } : {}) })), devices: (await push.summary()).total };
    }),
  );

  /** M243: the members who opened one message, latest first. Names are the admin's only, like the poll voters. */
  app.get(
    '/api/admin/posts/:id/opens',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      if (admin.level !== 'admin') return reply.code(403).send({ error: { code: 'admins_only', message: 'أسماء من فتحوا الرسالة متاحة للمدير فقط' } });
      const post = await service.get(params.id);
      if (!post) return reply.code(404).send(NOT_FOUND);
      // M251: next to who opened it, where its WhatsApp notice stands (delivered, waiting, being tried again, refused).
      const whatsapp = delivery ? await delivery(post.id) : null;
      // M269 (owner: «يظهر اسم الشخص اعرف مين وصله علي واتس اب»): every row carries the account's name, the delivered ones too.
      const names = whatsapp && whatsapp.rows.length + whatsapp.reached.length > 0 ? await accountNames(admin.session.uuid) : new Map<number, string>();
      const named = <T extends { contactId: number | null }>(row: T) => ({ ...row, name: (row.contactId !== null && names.get(row.contactId)) || null });
      // M342: each row says WHY in a name the dashboard words (`reason`); Meta's own answer stays on the server.
      const worded = whatsapp ? whatsapp.rows.map(({ error: _meta, ...row }) => named(row)) : [];
      const told = new Set<number>(whatsapp ? [...whatsapp.rows, ...whatsapp.reached].flatMap((row) => (row.contactId === null ? [] : [row.contactId])) : []);
      const missed = whatsapp && told.size > 0 ? await missedOf(post, admin.session.uuid, told).catch(() => []) : [];
      return { opens: opens ? await opens.list(post.id) : [], whatsapp: whatsapp ? { ...whatsapp, rows: worded, reached: whatsapp.reached.map(named), missed } : null };
    }),
  );

  /**
   * M274 (owner, 2026-11-25: «مش عارف مين فتح ومين ما فتح… ومين سجل وسجل وين»): one row per account of the message's
   * audience — did he open it (and when), and for a poll what he chose. The audience is read from the hub's registry as
   * it is now (rule 2); whoever opened or voted stays on the list even if he left the category since. `complete` is
   * false when the registry could not be read, so «لم يفتح» may be short. Names are the admin's only.
   */
  app.get(
    '/api/admin/posts/:id/follow',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      if (admin.level !== 'admin') return reply.code(403).send({ error: { code: 'admins_only', message: 'متابعة الأعضاء بالأسماء متاحة للمدير فقط' } });
      const post = await service.get(params.id);
      if (!post) return reply.code(404).send(NOT_FOUND);
      const audience = audienceOf(post);
      const opened = new Map((opens ? await opens.list(post.id) : []).map((row) => [row.contactId, row]));
      const options = post.kind === 'poll' && post.poll ? post.poll.options.map((option) => ({ id: option.id, label: option.label })) : [];
      // A vote for an option that was removed counts nowhere, here as in the totals.
      const ballots = new Map([...(options.length ? await polls.ballots(post.id) : new Map<number, string>())].filter(([, optionId]) => options.some((option) => option.id === optionId)));
      const { rows: accounts, complete } = await accountRows(admin.session.uuid);
      const byId = new Map(accounts.map((row) => [row.id, row]));
      const filter = audienceFilter(audience);
      const named = audience.type === 'member' || audience.type === 'members';
      // M296: the unproven numbers as the registry holds them now; null when it cannot be read.
      const unproven = audience.type === 'unverified' ? ((await unverified?.ids(admin.session.uuid)) ?? null) : undefined;
      const ids = new Set<number>(named ? audienceMemberIds(audience) : unproven !== undefined ? [...(unproven ?? [])] : accounts.filter((row) => accountInAudience(row, filter?.persona ?? null, filter?.paid ?? null, filter?.partners ?? false)).map((row) => row.id));
      for (const id of opened.keys()) ids.add(id);
      for (const id of ballots.keys()) ids.add(id);
      const labels = new Map<number, string>(audience.type === 'members' ? audience.members.map((member) => [member.contactId, member.name]) : audience.type === 'member' ? [[audience.contactId, audience.name]] : []);
      const rows = [...ids].map((id) => {
        const account = byId.get(id);
        const open = opened.get(id);
        return {
          contactId: id,
          name: account?.name || open?.name || labels.get(id) || '',
          persona: typeof account?.persona === 'string' && account.persona ? account.persona : (open?.persona ?? ''),
          opened: open ? { first: open.first, last: open.last, count: open.count } : null,
          vote: ballots.get(id) ?? null,
        };
      });
      return { rows, options, complete: named || (complete && unproven !== null) };
    }),
  );

  /** M28/M29/M31: a moderator publishes plain posts to everyone; targeted messages and polls are the admin's alone. */
  const MODERATOR_TARGETED = { error: { code: 'forbidden', message: 'الرسائل الموجّهة لحسابات الأدمن فقط' } };
  const MODERATOR_POLL = { error: { code: 'forbidden', message: 'الاستفتاءات لحسابات الأدمن فقط' } };
  const isPoll = (value: Pick<Post, 'kind'> | PostInput | null): boolean => value?.kind === 'poll';

  const save = (mode: 'create' | 'update') =>
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = mode === 'update' ? parse(idSchema, request.params, reply) : { id: '' };
      if (!params) return;
      const input = parse(postInputSchema, request.body, reply);
      if (!input) return;
      try {
        const before = mode === 'update' ? await service.get(params.id) : null;
        if (mode === 'update' && !before) return await reply.code(404).send(NOT_FOUND);
        if (admin.level !== 'admin' && (input.audience.type !== 'all' || (before && audienceOf(before).type !== 'all'))) {
          return await reply.code(403).send(MODERATOR_TARGETED);
        }
        if (admin.level !== 'admin' && (isPoll(input) || isPoll(before))) return await reply.code(403).send(MODERATOR_POLL);
        // M293: a schedule — the one this save sets, or the one an edit keeps — is for a message or an event only;
        // a new time must lie ahead, and WhatsApp is never set to leave at night.
        const planned = input.status === 'draft' ? (input.schedule !== undefined ? input.schedule : (before?.schedule ?? null)) : null;
        if (planned && !schedulable(input.kind)) return await reply.code(400).send(SCHEDULE_KIND);
        if (input.status === 'draft' && input.schedule) {
          const at = Date.parse(input.schedule.at);
          if (at <= Date.now()) return await reply.code(400).send(SCHEDULE_PAST);
          if (input.schedule.whatsapp && quietHour(at)) return await reply.code(400).send(SCHEDULE_NIGHT);
        }
        // M296: a message for the accounts whose number is unproven is a plain management message, and its WhatsApp
        // notice never leaves at night — the publish itself is refused then, so nothing is half done.
        if (input.audience.type === 'unverified') {
          if (input.kind !== 'post') return await reply.code(400).send(UNVERIFIED_KIND);
          const starting = input.status === 'published' && before?.status !== 'published' ? unverified?.state() : null;
          if (starting === 'night') return await reply.code(400).send(UNVERIFIED_NIGHT);
          if (starting === 'running') return await reply.code(409).send(UNVERIFIED_RUNNING);
        }
        // M232: an honorary member is kept apart from the management's messages — say so instead of sending into nothing.
        const honorary = await honoraryIn(input.audience);
        if (honorary) return await reply.code(409).send(honorary);
        await checkMedia(input);
        // A copy: the stored post object is changed in place by the update.
        const previous = before ? { ...before, images: [...before.images] } : null;
        // M293: whether this save is the FIRST publish is judged by the status at the very write — the scheduler may
        // have published the message a moment ago, and it must not be announced twice.
        let statusBefore: Post['status'] | null = previous?.status ?? null;
        const post = mode === 'create' ? await service.create(input, admin.me.name ?? admin.me.email ?? null) : await service.update(params.id, input, new Date(), (status) => (statusBefore = status));
        if (!post) return await reply.code(404).send(NOT_FOUND);
        const firstPublish = post.status === 'published' && statusBefore !== 'published';
        await service.setScheduleAdmin(post.id, post.schedule?.state === 'pending' ? admin.session.uuid : null);
        if (previous) await dropUnused(previous, post);
        // One brain: the websites' feed and the assistant hear it now, the app through /api/sync. A hub failure never
        // blocks the post: it is recorded on it (`hubSync`) and tried again on the next edit.
        await hubSync.saved(post, admin.session.uuid);
        await sync.bump('posts');
        // M43: the English of the owner's words — his own wording from the editor wins for good;
        // otherwise AI writes it once and rewrites it only while the Arabic changes and he never edited it.
        // M180: links, place and poll options always follow by AI, even under his own title/body.
        const manual = input.english && (input.english.title.trim() !== '' || input.english.body.trim() !== '') ? input.english : null;
        if (manual && (manual.title !== (post.en?.title ?? '') || manual.body !== (post.en?.body ?? ''))) {
          await service.setEnglish(post.id, { title: manual.title, body: manual.body, place: post.en?.place ?? null, links: post.en?.links, options: post.en?.options }, false);
        }
        await english?.ensure(post.id);
        // M42 (owner: «بمجرد ما انشر اي رسالة كل الناس يجيلها اشعار فورا»): the FIRST publish notifies
        // its audience by itself; edits never re-notify, and the manual button stays for reminders.
        // M232: a popup opens inside the app by itself and sends no notification.
        if (post.kind !== 'popup' && firstPublish) await announceByDay(post, admin.session.uuid);
        if (autoPush && post.kind !== 'popup' && firstPublish && !post.notifiedAt) {
          void pushPost((await service.get(post.id)) ?? post, admin.session.uuid).catch((error: unknown) => request.log.error({ err: error, post: post.id }, 'auto post notification failed'));
        }
        return await reply.code(mode === 'create' ? 201 : 200).send({ post: (await service.get(post.id)) ?? post });
      } catch (error) {
        if (error instanceof InvalidVideoError) return reply.code(400).send({ error: { code: 'invalid', message: error.message } });
        if (error instanceof AlreadyPublishedError) return reply.code(409).send(ALREADY_PUBLISHED);
        throw error;
      }
    });

  app.post('/api/admin/posts', save('create'));
  app.put('/api/admin/posts/:id', save('update'));

  /**
   * M293: a scheduled message's moment came (posts/schedule.ts already published it, once). What a first publish does
   * from the composer happens here, with the notices the owner chose for this schedule. `uuid` is null when no admin
   * id is left that the hub accepts: the registry cannot be read then, so a WhatsApp notice for a whole audience
   * cannot start — it is marked on the post instead of failing in silence. Named members need no registry.
   */
  schedule?.use(async (post, choice, uuid) => {
    await hubSync.saved(post, uuid ?? '');
    await sync.bump('posts');
    await english?.ensure(post.id).catch(() => undefined);
    if (choice.whatsapp) {
      // M296: the reminder for the unproven numbers checks its rules again at this moment; when it cannot start
      // (no admin id, or another reminder is being sent) it is marked like any notice that did not leave.
      if (audienceOf(post).type === 'unverified' && (!uuid || unverified?.state() !== 'started')) await service.markWhatsappSkipped(post.id, true);
      else if (uuid || audienceMemberIds(audienceOf(post)).length > 0) announce(post, uuid ?? '');
      else {
        await service.markWhatsappSkipped(post.id, true);
        app.log.warn({ post: post.id }, 'scheduled message published without its whatsapp notice: no admin id the hub accepts');
      }
    }
    if (choice.push && autoPush) await pushPost((await service.get(post.id)) ?? post, uuid ?? '');
  });

  app.delete(
    '/api/admin/posts/:id',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const post = await service.get(params.id);
      if (!post) return reply.code(404).send(NOT_FOUND);
      if (admin.level !== 'admin' && audienceOf(post).type !== 'all') return reply.code(403).send(MODERATOR_TARGETED);
      if (admin.level !== 'admin' && isPoll(post)) return reply.code(403).send(MODERATOR_POLL);
      if (!(await service.remove(params.id))) return reply.code(404).send(NOT_FOUND);
      await dropUnused(post, null);
      if (isPoll(post)) await polls.remove(post.id);
      await opens?.forget(post.id);
      await service.setScheduleAdmin(post.id, null);
      await hubSync.removed(post, admin.session.uuid);
      await sync.bump('posts');
      return { ok: true };
    }),
  );

  app.post(
    '/api/admin/posts/:id/notify',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const post = await service.get(params.id);
      if (!post) return reply.code(404).send(NOT_FOUND);
      if (admin.level !== 'admin' && audienceOf(post).type !== 'all') return reply.code(403).send(MODERATOR_TARGETED);
      if (admin.level !== 'admin' && isPoll(post)) return reply.code(403).send(MODERATOR_POLL);
      if (post.kind === 'popup') return reply.code(409).send(POPUP_NO_PUSH);
      if (post.status !== 'published') {
        return reply.code(409).send({ error: { code: 'not_published', message: 'انشر المنشور أولًا ثم أرسل الإشعار' } });
      }
      // M269 (owner, 2026-11-23): the button is a reminder — the app's notification AND a WhatsApp notice, only to
      // whoever did not open the message yet (a poll still open: did not vote yet). WhatsApp runs in the background.
      const done = await doneWith(post);
      const audience = audienceOf(post);
      // M296: a second press for the unproven numbers follows the rules of the first — refused at night, and the
      // sender leaves alone every number reminded inside the week (opening the message does not prove a number).
      const unprovenPost = audience.type === 'unverified';
      if (unprovenPost && unverified?.state() === 'night') return reply.code(400).send(UNVERIFIED_NIGHT);
      if (unprovenPost && unverified?.state() === 'running') return reply.code(409).send(UNVERIFIED_RUNNING);
      const devices = await audienceDevices(post, admin.session.uuid, true);
      const whatsapp = unprovenPost ? (unverified?.start({ uuid: admin.session.uuid, postId: post.id, template: UNVERIFIED_TEMPLATE }) ?? 'off') : remind ? remind({ ...specOf(audience, admin.session.uuid), partners: specOf(audience, admin.session.uuid).partners ?? false, members: audienceMemberIds(audience), done, ref: `post:${post.id}`, template: noticeTemplate(post) }) : 'off';
      // M29: the notification goes exactly where the message goes. No registered device in the
      // audience means nobody would receive it: say so instead of reporting a sent notification.
      if (devices === 0 && whatsapp !== 'started') {
        const who = audience.type === 'all' ? 'للإشعارات بعد' : unprovenPost ? 'لغير الموثّقين بعد' : audienceFilter(audience) ? 'لهذه الفئة بعد' : audience.type === 'members' ? 'لهؤلاء الأعضاء بعد' : 'لهذا العضو بعد';
        return reply.code(409).send({ error: { code: 'no_devices', message: `لا توجد أجهزة مسجلة ${who}، فلن يصل الإشعار إلى أحد` } });
      }
      // M293: the WhatsApp notice its schedule could not start has now left with this reminder.
      if (whatsapp === 'started' && post.whatsappSkipped) await service.markWhatsappSkipped(post.id, false);
      // M347: the same for a notice that waited for the morning: this reminder carried it, nothing more is owed.
      if (whatsapp === 'started' && post.whatsappHeld) await service.holdWhatsapp(post.id, null);
      const outcome = devices > 0 ? await pushPost(post, admin.session.uuid, { done, titled: Boolean(post.notifiedAt) }) : { sent: 0, failed: 0, dropped: 0 };
      return { ok: outcome.sent > 0 || whatsapp === 'started', ...outcome, whatsapp, opened: done.size };
    }),
  );

  /**
   * M273: before sending, the dashboard shows whom an audience reaches — how many accounts read it in the app (the hub's
   * registry, rule 2; null when the hub cannot answer now) and how many registered devices hear its notification.
   */
  app.post(
    '/api/admin/posts/reach',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const input = parse(reachSchema, request.body, reply);
      if (!input) return;
      const audience = input.audience;
      if (admin.level !== 'admin' && audience.type !== 'all') return reply.code(403).send(MODERATOR_TARGETED);
      const devices = await audienceDevices({ audience }, admin.session.uuid);
      // M342: each channel's real reach; a count that cannot be made leaves the older figures alone.
      const channels = await channelsOf(audience, admin.session.uuid, null).catch((error: unknown) => {
        request.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'audience channels not counted');
        return null;
      });
      if (audience.type === 'member' || audience.type === 'members') return { members: audienceMemberIds(audience).length, devices, channels };
      // M296: the reminder's own figures — how many numbers a WhatsApp notice would reach now, and who is left alone.
      if (audience.type === 'unverified') {
        const count = unverified ? await unverified.count(admin.session.uuid) : null;
        return { members: count?.accounts ?? null, devices, unverified: count, channels };
      }
      const filter = audienceFilter(audience);
      const { rows, complete } = await accountRows(admin.session.uuid);
      return { members: complete ? rows.filter((row) => accountInAudience(row, filter?.persona ?? null, filter?.paid ?? null, filter?.partners ?? false)).length : null, devices, channels };
    }),
  );

  /**
   * M342 (owner: «لما ادوس تذكير يظهرلي ايه السبب اللي مش بيخلي ناس كتير تستلم التذكير»): what «إرسال تذكير» would do
   * NOW for one published message — per channel, who it reaches and why it leaves the others. Sends nothing.
   */
  app.get(
    '/api/admin/posts/:id/reach',
    guard(async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (!admin) return;
      const params = parse(idSchema, request.params, reply);
      if (!params) return;
      const post = await service.get(params.id);
      if (!post) return reply.code(404).send(NOT_FOUND);
      if (admin.level !== 'admin' && audienceOf(post).type !== 'all') return reply.code(403).send(MODERATOR_TARGETED);
      const done = await doneWith(post);
      return { opened: done.size, channels: await channelsOf(audienceOf(post), admin.session.uuid, { done }) };
    }),
  );

  const requireAppAdmin = adminGuard(auth);

  /**
   * M29: the composer inside the app (admins only, like every `/api/admin/app|hq` route — the app's
   * sign-in never goes through the dashboard's e-mailed code). Picking «عضو واحد» starts here.
   */
  app.get(
    '/api/admin/app/members',
    guard(async (request, reply) => {
      const admin = await requireAppAdmin(request, reply);
      if (!admin) return;
      const query = parse(memberSearchSchema, request.query, reply);
      if (!query) return;
      const result = await hubCall(hub, 'admin_accounts', { uuid: admin.session.uuid, q: query.q, state: 'all', page: 1, per_page: 8 });
      const personaLabel = (key: string) => PERSONAS.find((entry) => entry.key === key)?.label.split('—')[0]?.trim() ?? '';
      return { members: result.items.map((item) => ({ id: item.id, name: item.name, email: item.email, persona: item.persona, personaLabel: personaLabel(item.persona) })) };
    }),
  );

  /** Sends a plain message to its audience and pushes it in the same act; it lands in the inboxes at once. */
  app.post(
    '/api/admin/app/messages',
    guard(async (request, reply) => {
      const admin = await requireAppAdmin(request, reply);
      if (!admin) return;
      const input = parse(composeSchema, request.body, reply);
      if (!input) return;
      // M296: the reminder needs the dashboard's count and confirmation.
      if (input.audience.type === 'unverified') return reply.code(400).send(UNVERIFIED_DASHBOARD);
      const honorary = await honoraryIn(input.audience);
      if (honorary) return reply.code(409).send(honorary);
      const post = await service.create(
        { title: input.title, body: input.body, links: [], images: [], video: null, videoFile: null, status: 'published', pinned: false, kind: 'post', event: null, audience: input.audience },
        admin.me.name ?? admin.me.email ?? null,
      );
      // A message for everyone reaches the websites and the assistant like any dashboard post; a targeted one never does.
      await hubSync.saved(post, admin.session.uuid);
      // M180: the in-app composer gets its English before the push, like a dashboard post.
      await english?.ensure(post.id);
      await sync.bump('posts');
      await announceByDay(post, admin.session.uuid);
      const devices = await audienceDevices(post, admin.session.uuid, true);
      const outcome = devices > 0 ? await pushPost((await service.get(post.id)) ?? post, admin.session.uuid) : null;
      return reply.code(201).send({ post: (await service.get(post.id)) ?? post, devices, push: outcome });
    }),
  );
};
