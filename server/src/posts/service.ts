import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import type { Persona } from '../auth/service.js';
import type { KV } from '../store.js';
import { AUDIENCE_GROUPS, fitsGroups, namesHonorary, type AudienceGroup } from './groups.js';
import { NOTICE_TYPES, POST_LINK_TARGETS, type NoticeType } from '../whatsapp/templates.js';

/**
 * «رسائل الإدارة»: posts the club's management publishes from the dashboard (M9).
 * Stored as one kv document (`admin:posts`), newest first. Images are URLs (pasted links or uploaded
 * files under `/media/`), video is a YouTube id and/or an uploaded file with an optional poster (M15).
 * A post is a plain message or an event with its date and place (bridge v2); published ones are also handed to the
 * hub (`publish`, see hubSync.ts) so the websites and the assistant learn them at the same moment.
 * M29: a post carries an audience — everyone, one persona, or one member — and the feed shows each
 * viewer only what is addressed to him; targeted posts stay inside the app (never handed to the hub).
 */
export const POSTS_KEY = 'admin:posts';
const MAX_POSTS = 500;
/** M293: the hub id of the admin who scheduled each message. Kept beside the posts, never on them: posts travel to the dashboard. */
export const SCHEDULE_ADMINS_KEY = 'admin:posts:scheduleAdmins';
/** M293: a schedule the server missed by more than this is not sent: it waits for the owner. */
export const SCHEDULE_GRACE_MS = 30 * 60_000;
/** M347: a WhatsApp notice held for 08:00 Riyadh that could not leave within this long of its time is not sent by itself. */
export const HELD_GRACE_MS = 4 * 3_600_000;

const httpUrl = z
  .string()
  .trim()
  .max(600)
  .refine((value) => /^https?:\/\//i.test(value) && URL.canParse(value), 'رابط غير صالح');

/** An event's day (`2026-10-05`) or exact time (`2026-10-05T19:30:00+03:00`). */
const eventDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/, 'تاريخ الفعالية غير صالح')
  .refine((value) => !Number.isNaN(Date.parse(value)), 'تاريخ الفعالية غير صالح');

/** M31: a poll's options as the dashboard sends them; an option keeps its id across edits so votes survive. */
const pollInputSchema = z.object({
  options: z
    .array(z.object({ id: z.string().trim().max(40).optional(), label: z.string().trim().min(1, 'اكتب نص الخيار').max(140) }))
    .min(2, 'استفتاء يحتاج خيارين على الأقل')
    .max(20, 'حتى 20 خيارًا في الاستفتاء'),
  closesAt: eventDate.nullish(),
  resultsVisible: z.boolean().default(true),
});

/** M238: the most members one message may be addressed to by name; beyond it the owner sends to a category or to everyone. */
export const MAX_AUDIENCE_MEMBERS = 50;

/**
 * M273 (owner, 2026-11-25: «ابعت لكل اللي دفعو او لكل اللي مدفعوش»): `paid` = the annual membership is active now;
 * `unpaid` = never paid or expired. M342 (owner, 2026-12-08: the number shown is exactly the number sent to): the two
 * halves of «لم يدفع» are audiences of their own — `never` = never paid, `expired` = paid once and it ended — and
 * `unpaid` stays what it always meant, both together (every stored message keeps its audience).
 */
export const PAID_STATES = ['paid', 'unpaid', 'never', 'expired'] as const;
export type PaidState = (typeof PAID_STATES)[number];

/** M29: who a message is for. `name` on a member audience is only a display label for the dashboard. */
export const audienceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('all') }),
  // M273: a category may be narrowed to whoever paid / did not pay; `paid` alone is every category of that payment state.
  z.object({ type: z.literal('persona'), persona: z.enum(['neutral', 'entrepreneur', 'investor']), paid: z.enum(PAID_STATES).optional() }),
  z.object({ type: z.literal('paid'), paid: z.enum(PAID_STATES) }),
  // M310: several groups at once — categories and/or «العضوية الشرفية»; `paid` narrows the categories only.
  z.object({
    type: z.literal('groups'),
    groups: z
      .array(z.enum(AUDIENCE_GROUPS))
      .min(1, 'اختر فئة واحدة على الأقل')
      .max(AUDIENCE_GROUPS.length)
      .refine((list) => new Set(list).size === list.length, 'الفئة مكررة'),
    paid: z.enum(PAID_STATES).optional(),
  }),
  // M275: whoever holds the Success Partners membership now; it follows the membership, nobody chooses it.
  z.object({ type: z.literal('partners') }),
  // M296: every account whose number is not proven on WhatsApp yet (whatsapp/unverified.ts names them).
  z.object({ type: z.literal('unverified') }),
  z.object({ type: z.literal('member'), contactId: z.coerce.number().int().positive(), name: z.string().trim().max(120).default('') }),
  // M238: a chosen list of members (1 to 50), each once.
  z.object({
    type: z.literal('members'),
    members: z
      .array(z.object({ contactId: z.coerce.number().int().positive(), name: z.string().trim().max(120).default('') }))
      .min(1)
      .max(MAX_AUDIENCE_MEMBERS)
      .refine((list) => new Set(list.map((member) => member.contactId)).size === list.length, 'العضو مكرر في القائمة'),
  }),
]);

/** M293: when to publish (an exact moment with its zone) and which notices go out with it. */
const scheduleSchema = z.object({
  at: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/, 'موعد الجدولة غير صالح')
    .refine((value) => !Number.isNaN(Date.parse(value)), 'موعد الجدولة غير صالح'),
  push: z.boolean().default(true),
  whatsapp: z.boolean().default(true),
});

export const postInputSchema = z
  .object({
    title: z.string().trim().min(1).max(140),
    body: z.string().trim().max(6000).default(''),
    links: z.array(z.object({ label: z.string().trim().min(1).max(80), url: httpUrl })).max(8).default([]),
    /** M278: the cover members see on the card, at the top of the page and in the notification; `images` = the pictures inside the content. */
    cover: httpUrl.nullish(),
    /** M349: the 1:1 picture of the app's list tile; absent = the tile crops the cover to a square. */
    square: httpUrl.nullish(),
    images: z.array(httpUrl).max(10).default([]),
    video: z.string().trim().max(300).nullish(),
    videoFile: z.object({ url: httpUrl, poster: httpUrl.nullish() }).nullish(),
    status: z.enum(['draft', 'published']).default('draft'),
    /** M293: on a draft — absent = an edit keeps the schedule it has; null = cancel it; publishing ends it. */
    schedule: scheduleSchema.nullish(),
    pinned: z.boolean().default(false),
    kind: z.enum(['post', 'event', 'poll', 'popup']).default('post'),
    event: z.object({ date: eventDate, place: z.string().trim().max(200).default(''), onlineUrl: httpUrl.nullish() }).nullish(),
    poll: pollInputSchema.nullish(),
    /** M232: a popup's last day or moment; absent = it shows until it is unpublished. */
    popup: z.object({ until: eventDate.nullish() }).nullish(),
    audience: audienceSchema.default({ type: 'all' }),
    /** M287: what the WhatsApp notice says this is; absent = by the kind (an event invites, the rest is a message). */
    notice: z.enum(NOTICE_TYPES).nullish(),
    /** M312: the screen the WhatsApp notice's button opens; absent = the message itself. */
    linkTo: z.enum(POST_LINK_TARGETS).nullish(),
    /** M43: the dashboard's own English wording; absent or empty = the automatic translation stands. */
    english: z.object({ title: z.string().trim().max(140).default(''), body: z.string().trim().max(6000).default('') }).nullish(),
    /**
     * M351 (owner, 2026-12-10: «ارفع صورة عربي وصورة انجليزي… وفيديو عربي وفيديو انجليزي»): the English reader's own
     * cover, square picture and video. Absent = an edit keeps what the post has (a dashboard tab opened before this);
     * null or all empty = none, and the English reader sees the Arabic media.
     */
    englishMedia: z
      .object({ cover: httpUrl.nullish(), square: httpUrl.nullish(), video: z.string().trim().max(300).nullish(), videoFile: z.object({ url: httpUrl, poster: httpUrl.nullish() }).nullish() })
      .nullish(),
  })
  .refine((input) => input.kind !== 'event' || Boolean(input.event), 'اكتب موعد الفعالية')
  .refine((input) => input.kind !== 'poll' || Boolean(input.poll), 'اكتب خيارات الاستفتاء');
export type PostInput = z.infer<typeof postInputSchema>;

export type Post = {
  id: string;
  title: string;
  body: string;
  links: { label: string; url: string }[];
  /** M278: absent on older posts — their first image stood in as the cover (and still does). */
  cover?: string | null;
  /** M349: the square picture of the app's list tile; absent or null = the app crops the cover. Never part of `images`. */
  square?: string | null;
  images: string[];
  youtubeId: string | null;
  /** An uploaded video; posts stored before M15 have no such key. */
  video?: { url: string; poster: string | null } | null;
  status: 'draft' | 'published';
  pinned: boolean;
  author: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  notifiedAt: string | null;
  /** M293: a draft waiting for its moment; `missed` = the moment passed and nothing was published or sent. */
  schedule?: PostSchedule | null;
  /** M293: published on schedule, but its WhatsApp notice could not start (the reminder button sends it). */
  whatsappSkipped?: boolean;
  /**
   * M347: first published between 22:00 and 08:00 Riyadh — its WhatsApp notice waits for `at` (08:00) and leaves once
   * (posts/schedule.ts `releaseHeld`). `missed` = the morning passed without it (the reminder button sends it).
   */
  whatsappHeld?: { at: string; state: 'waiting' | 'missed' } | null;
  /** Posts stored before bridge v2 have neither key: they are plain posts. */
  kind?: PostKind;
  event?: PostEvent | null;
  /** M29: posts stored before it have no key and are for everyone. */
  audience?: PostAudience;
  /** M287: the WhatsApp notice's type; posts stored before it have no key and follow their kind. */
  notice?: NoticeType | null;
  /** M312: absent = the WhatsApp button opens the message itself. */
  linkTo?: string | null;
  /** M31: the poll behind a `kind: 'poll'` post; votes live in their own document (polls/service.ts). */
  poll?: PostPoll | null;
  /** M232: the window of a `kind: 'popup'` post — it opens once per device, over the app, until `until`. */
  popup?: PostPopup | null;
  /** How the last hand-over to the hub went; `published` = the hub holds a card for this post. */
  hubSync?: PostHubSync;
  /** M43: the English of the owner's words, written once by AI and editable from the dashboard. */
  en?: PostEnglish | null;
  /** False once the owner edited the English himself: automatic retranslation then stops. */
  enAuto?: boolean;
  /** M351: the English reader's own media; absent, null or an empty part = the Arabic one is shown (`localMedia`). */
  enMedia?: PostEnglishMedia | null;
};

/** M351: the English twin of a post's cover, square picture and video (a YouTube id and / or an uploaded file). */
export type PostEnglishMedia = { cover: string | null; square: string | null; youtubeId: string | null; video: { url: string; poster: string | null } | null };

/**
 * M351: the media a reader of one language sees, in the keys the app already reads. Arabic = the post's own. English =
 * each English part where the owner gave one, else the Arabic: the cover by itself; the square too, except that an
 * English cover without an English square is cropped by the tile itself (an Arabic-lettered square never sits on an
 * English post); the video as a whole — one English video (link or file) replaces both Arabic ones.
 */
export function localMedia(post: Pick<Post, 'cover' | 'square' | 'youtubeId' | 'video' | 'enMedia'>, lang: 'ar' | 'en'): PostEnglishMedia {
  const own: PostEnglishMedia = { cover: post.cover ?? null, square: post.square ?? null, youtubeId: post.youtubeId ?? null, video: post.video ?? null };
  const en = lang === 'en' ? (post.enMedia ?? null) : null;
  if (!en) return own;
  const video = en.youtubeId || en.video ? { youtubeId: en.youtubeId ?? null, video: en.video ?? null } : { youtubeId: own.youtubeId, video: own.video };
  return { cover: en.cover || own.cover, square: en.square || (en.cover ? null : own.square), ...video };
}

/** M180: `links`/`options` follow the post's link and poll-option order; `hash` = the Arabic they were written from. */
export type PostEnglish = { title: string; body: string; place: string | null; links?: string[]; options?: string[]; hash?: string };

export type PostKind = 'post' | 'event' | 'poll' | 'popup';
/** M293: `at` is UTC; `reason` says why a missed one was not sent — the server was late, or its WhatsApp would have left at night. */
export type PostSchedule = { at: string; push: boolean; whatsapp: boolean; state: 'pending' | 'missed'; reason?: 'late' | 'night' };
/** M293: only an ordinary message and an event are scheduled; a poll and a popup carry a closing date of their own. */
export const schedulable = (kind: PostKind | undefined): boolean => (kind ?? 'post') === 'post' || kind === 'event';
export type PostPopup = { until: string | null };

/** M232: a popup past its last moment is over; a bare day lasts until that day ends in Riyadh. */
export function popupOver(popup: PostPopup | null | undefined, now = Date.now()): boolean {
  if (!popup?.until) return false;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(popup.until) ? Date.parse(`${popup.until}T23:59:59+03:00`) : Date.parse(popup.until);
  return !Number.isNaN(end) && end <= now;
}
export type PostEvent = { date: string; place: string; onlineUrl: string | null };
export type PostPollOption = { id: string; label: string };
export type PostPoll = { options: PostPollOption[]; closesAt: string | null; resultsVisible: boolean };

/** M31: a poll after its closing moment takes no more votes; without one it stays open. */
export function pollClosed(poll: PostPoll, now = Date.now()): boolean {
  return poll.closesAt !== null && Date.parse(poll.closesAt) <= now;
}
export type PostAudience =
  | { type: 'all' }
  | { type: 'persona'; persona: Persona; paid?: PaidState }
  | { type: 'paid'; paid: PaidState }
  | { type: 'groups'; groups: AudienceGroup[]; paid?: PaidState }
  | { type: 'partners' }
  | { type: 'unverified' }
  | { type: 'member'; contactId: number; name: string }
  | { type: 'members'; members: { contactId: number; name: string }[] };

/** `persona`: one category, several groups (M310), or null = any category. */
export type AudienceFilter = { persona: Persona | readonly AudienceGroup[] | null; paid: PaidState | null; /** M275 */ partners: boolean };

/** M273: the category filter of an audience (a persona, a payment state, both, or the Success Partners); null when it is for everyone or for named members. */
export function audienceFilter(audience: PostAudience): AudienceFilter | null {
  if (audience.type === 'persona') return { persona: audience.persona, paid: audience.paid ?? null, partners: false };
  if (audience.type === 'groups') return { persona: audience.groups, paid: audience.paid ?? null, partners: false };
  if (audience.type === 'paid') return { persona: null, paid: audience.paid, partners: false };
  if (audience.type === 'partners') return { persona: null, paid: null, partners: true };
  return null;
}

/** M342: does a payment state fit the audience's? `expired` = his membership ended (unknown = null: it fits neither half of «لم يدفع»). */
export function fitsPaid(wanted: PaidState, who: { paid: boolean | null; expired?: boolean | null }): boolean {
  if (wanted === 'paid' || wanted === 'unpaid') return who.paid === (wanted === 'paid');
  return who.paid === false && typeof who.expired === 'boolean' && who.expired === (wanted === 'expired');
}

/** M273: does this account fit the filter? An unknown payment state (`paid: null`) fits neither «دفع» nor «لم يدفع»; M275: an unknown membership kind is no partner. */
export function fitsFilter(filter: AudienceFilter, who: { persona: string | null; paid: boolean | null; /** M342 */ expired?: boolean | null; partner?: boolean; /** M310 */ honorary?: boolean }): boolean {
  const honorary = who.honorary === true;
  if (filter.partners && (honorary || who.partner !== true)) return false;
  if (!fitsGroups(filter.persona, { persona: who.persona, honorary })) return false;
  // M310: an honorary member is given his membership — the payment filter is for the categories.
  if (!honorary && filter.paid && !fitsPaid(filter.paid, who)) return false;
  // M337: a Success Partner is in neither payment audience (the annual payers only are «مدفوع»).
  if (!honorary && filter.paid && !filter.partners && who.partner === true) return false;
  return true;
}

/** M310: does the audience name «العضوية الشرفية»? Only then may an honorary member's device or inbox be reached. */
export function reachesHonorary(audience: PostAudience): boolean {
  return namesHonorary(audienceFilter(audience)?.persona);
}

/** M238: the accounts a message is addressed to by name (one member or a chosen list); empty for everyone / a category. */
export function audienceMemberIds(audience: PostAudience): number[] {
  if (audience.type === 'member') return [audience.contactId];
  return audience.type === 'members' ? audience.members.map((member) => member.contactId) : [];
}
export type PostHubSync = { state: 'ok' | 'failed' | 'unsupported'; at: string; error: string | null; published: boolean };

/**
 * Who is reading the feed; null is a guest. M232: `honorary` = «عضوية شرفية» — such a member is kept apart from
 * everything the management sends, whatever his category; `name` / `nameEn` greet the reader of a message by name.
 */
export type PostViewer = { contactId: number; persona: string; honorary?: boolean; /** M273: the annual membership is active now. */ paid?: boolean; /** M342: he paid once and the membership ended. */ expired?: boolean; /** M275 */ partner?: boolean; /** M296: his number is not proven on WhatsApp and nothing excuses him. */ unproven?: boolean; name?: string; nameEn?: string } | null;

export function audienceOf(post: Pick<Post, 'audience'>): PostAudience {
  return post.audience ?? { type: 'all' };
}

/** M29: a post for everyone is for guests too; a targeted one only for its persona or its member. */
export function canSee(post: Pick<Post, 'audience'>, viewer: PostViewer): boolean {
  const audience = audienceOf(post);
  // M232 (owner: «عزل كامل»): an honorary member reads nothing the management sends — not even what is for everyone —
  // except (M310) a message whose groups name «العضوية الشرفية».
  if (viewer?.honorary) return reachesHonorary(audience);
  if (audience.type === 'all') return true;
  if (!viewer) return false;
  // M296: read only while the number is still unproven; once proven the reminder has done its work.
  if (audience.type === 'unverified') return viewer.unproven === true;
  const filter = audienceFilter(audience);
  if (filter) return fitsFilter(filter, { persona: viewer.persona, paid: viewer.paid ?? null, expired: viewer.expired ?? null, partner: viewer.partner });
  return audienceMemberIds(audience).includes(viewer.contactId);
}

/** M278: the picture that stands for the post — its cover, else (older posts) its first image. */
export function coverOf(post: Pick<Post, 'cover' | 'images'>): string | null {
  return post.cover || post.images[0] || null;
}

/** Every media URL a post points at (images, uploaded video, poster), ours or not. */
export function postMediaUrls(post: Pick<Post, 'cover' | 'square' | 'images' | 'video' | 'enMedia'>): string[] {
  const en = post.enMedia ?? null;
  // M351: the English twins are the post's files too (the orphan sweep keeps them).
  const english = en ? [...(en.cover ? [en.cover] : []), ...(en.square ? [en.square] : []), ...(en.video ? [en.video.url, ...(en.video.poster ? [en.video.poster] : [])] : [])] : [];
  return [...(post.cover ? [post.cover] : []), ...(post.square ? [post.square] : []), ...post.images,...(post.video ? [post.video.url, ...(post.video.poster ? [post.video.poster] : [])] : []), ...english];
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** Accepts a bare id or any usual YouTube link; null when the value is not a YouTube video. */
export function parseYoutubeId(value: string | null | undefined): string | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  if (YOUTUBE_ID.test(raw)) return raw;
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  const host = url.hostname.replace(/^www\.|^m\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    id = url.searchParams.get('v') ?? (['embed', 'shorts', 'live'].includes(parts[0] ?? '') ? (parts[1] ?? null) : null);
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

export class InvalidVideoError extends Error {}
/** M293: the message went out (on its schedule) between the owner's look and his save. */
export class AlreadyPublishedError extends Error {}

export class PostsService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly kv: KV) {}

  private async load(): Promise<Post[]> {
    return (await this.kv.get<{ posts: Post[] }>(POSTS_KEY))?.posts ?? [];
  }

  private mutate<T>(change: (posts: Post[]) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const posts = await this.load();
      const result = change(posts);
      posts.sort((a, b) => (b.publishedAt ?? b.createdAt).localeCompare(a.publishedAt ?? a.createdAt));
      await this.kv.set(POSTS_KEY, { posts: posts.slice(0, MAX_POSTS) });
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private static video(input: PostInput): string | null {
    const youtubeId = parseYoutubeId(input.video);
    if (input.video && input.video.trim() && !youtubeId) throw new InvalidVideoError('رابط الفيديو يجب أن يكون من يوتيوب');
    return youtubeId;
  }

  private static event(input: PostInput): PostEvent | null {
    return input.kind === 'event' && input.event ? { date: input.event.date, place: input.event.place, onlineUrl: input.event.onlineUrl ?? null } : null;
  }

  /**
   * M31: builds the stored poll. An edited option keeps its stored id (its votes survive); a new
   * option gets a fresh random id, never a reused one, so a removed option's votes cannot
   * resurrect under a newcomer.
   */
  private static poll(input: PostInput, before: Post | null): PostPoll | null {
    if (input.kind !== 'poll' || !input.poll) return null;
    const kept = new Set((before?.poll?.options ?? []).map((option) => option.id));
    const used = new Set<string>();
    const options = input.poll.options.map((option) => {
      const id = option.id && kept.has(option.id) && !used.has(option.id) ? option.id : randomUUID().slice(0, 8);
      used.add(id);
      return { id, label: option.label };
    });
    return { options, closesAt: input.poll.closesAt ?? null, resultsVisible: input.poll.resultsVisible };
  }

  private static popup(input: PostInput): PostPopup | null {
    return input.kind === 'popup' ? { until: input.popup?.until ?? null } : null;
  }

  private static scheduled(input: PostInput): PostSchedule | null {
    return input.status === 'draft' && input.schedule ? { at: new Date(input.schedule.at).toISOString(), push: input.schedule.push, whatsapp: input.schedule.whatsapp, state: 'pending' } : null;
  }

  private static videoFile(input: PostInput): Post['video'] {
    return input.videoFile ? { url: input.videoFile.url, poster: input.videoFile.poster ?? null } : null;
  }

  /**
   * M351: the English media as stored. `undefined` = the input says nothing (an edit keeps what the post has); null =
   * none of the four parts is filled.
   */
  private static englishMedia(input: PostInput): PostEnglishMedia | null | undefined {
    const sent = input.englishMedia;
    if (sent === undefined) return undefined;
    if (!sent) return null;
    const youtubeId = parseYoutubeId(sent.video);
    if (sent.video && sent.video.trim() && !youtubeId) throw new InvalidVideoError('رابط الفيديو الإنجليزي يجب أن يكون من يوتيوب');
    const media: PostEnglishMedia = { cover: sent.cover ?? null, square: sent.square ?? null, youtubeId, video: sent.videoFile ? { url: sent.videoFile.url, poster: sent.videoFile.poster ?? null } : null };
    return media.cover || media.square || media.youtubeId || media.video ? media : null;
  }

  async listAll(): Promise<Post[]> {
    return this.load();
  }

  /**
   * Published posts the viewer may read, newest first; `before` pages by publishedAt.
   * M243 (owner, 2026-11-16: «لو في رسالة جديدة هي اللي تظهر في البداية»): a pin no longer jumps the queue — it only
   * dresses the message as the paper sheet. A pinned post sits at its own date like any other.
   */
  async listPublished(limit: number, before?: string, viewer: PostViewer = null): Promise<{ posts: Post[]; more: boolean }> {
    // M232: a popup is not a message in the inbox; it opens by itself (listPopups).
    const published = (await this.load()).filter((post) => post.status === 'published' && post.kind !== 'popup' && canSee(post, viewer));
    const ordered = [...published].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
    const from = before ? ordered.filter((post) => (post.publishedAt ?? '') < before) : ordered;
    return { posts: from.slice(0, limit), more: from.length > limit };
  }

  /** M232: the popups this viewer may see right now, newest first. */
  async listPopups(viewer: PostViewer = null, now = Date.now()): Promise<Post[]> {
    return (await this.load()).filter((post) => post.status === 'published' && post.kind === 'popup' && !popupOver(post.popup, now) && canSee(post, viewer));
  }

  async get(id: string): Promise<Post | null> {
    return (await this.load()).find((post) => post.id === id) ?? null;
  }

  async create(input: PostInput, author: string | null, now = new Date()): Promise<Post> {
    const youtubeId = PostsService.video(input);
    const enMedia = PostsService.englishMedia(input) ?? null;
    const stamp = now.toISOString();
    const post: Post = {
      id: randomUUID(),
      title: input.title,
      body: input.body,
      links: input.links,
      cover: input.cover ?? null,
      square: input.square ?? null,
      images: input.images,
      youtubeId,
      video: PostsService.videoFile(input),
      status: input.status,
      pinned: input.pinned,
      author,
      createdAt: stamp,
      updatedAt: stamp,
      publishedAt: input.status === 'published' ? stamp : null,
      notifiedAt: null,
      schedule: PostsService.scheduled(input),
      kind: input.kind,
      event: PostsService.event(input),
      poll: PostsService.poll(input, null),
      popup: PostsService.popup(input),
      audience: input.audience,
      notice: input.notice ?? null,
      linkTo: input.linkTo ?? null,
      ...(enMedia ? { enMedia } : {}),
    };
    await this.mutate((posts) => void posts.push(post));
    return post;
  }

  /** `seen` hears the status as it stood at the very write: the scheduler may have published the post a moment before. */
  async update(id: string, input: PostInput, now = new Date(), seen?: (status: Post['status']) => void): Promise<Post | null> {
    const youtubeId = PostsService.video(input);
    const enMedia = PostsService.englishMedia(input);
    return this.mutate((posts) => {
      const post = posts.find((entry) => entry.id === id);
      if (!post) return null;
      // M351: an edit that says nothing about the English media (a dashboard tab opened before it) keeps them.
      if (enMedia !== undefined) post.enMedia = enMedia;
      // M293: a save that sets or cancels a schedule must not pull back a message that already went out.
      if (input.status === 'draft' && input.schedule !== undefined && post.status === 'published') throw new AlreadyPublishedError();
      seen?.(post.status);
      const stamp = now.toISOString();
      // M293: publishing ends the schedule; an edit that says nothing about it keeps it.
      post.schedule = input.status === 'published' ? null : input.schedule === undefined ? (post.schedule ?? null) : PostsService.scheduled(input);
      if (input.status === 'published' && post.status !== 'published') post.whatsappSkipped = false;
      Object.assign(post, { title: input.title, body: input.body, links: input.links, cover: input.cover ?? null, /* M349: an edit that says nothing about the square (a dashboard tab opened before it) keeps it; null removes it. */ square: input.square === undefined ? (post.square ?? null) : input.square, images: input.images, youtubeId, video: PostsService.videoFile(input), pinned: input.pinned, kind: input.kind, event: PostsService.event(input), poll: PostsService.poll(input, post), popup: PostsService.popup(input), audience: input.audience, notice: input.notice ?? null, linkTo: input.linkTo ?? null, updatedAt: stamp });
      if (input.status === 'published' && !post.publishedAt) post.publishedAt = stamp;
      post.status = input.status;
      return post;
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.mutate((posts) => {
      const index = posts.findIndex((entry) => entry.id === id);
      if (index < 0) return false;
      posts.splice(index, 1);
      return true;
    });
  }

  /**
   * M293: what the timer asks every minute. A schedule that is due becomes a published post in the SAME write that
   * drops its schedule, before anything is sent — so a second tick or a restart finds nothing to send again. One tick
   * takes one message. A schedule more than SCHEDULE_GRACE_MS late, or whose WhatsApp would now leave at night
   * (`night`), stays unpublished and is marked missed: the owner decides.
   */
  async claimDue(now: Date, night: boolean): Promise<{ claimed: { post: Post; push: boolean; whatsapp: boolean } | null; missed: string[] }> {
    const at = now.getTime();
    const due = (post: Post) => post.status === 'draft' && post.schedule?.state === 'pending' && Date.parse(post.schedule.at) <= at;
    // Nothing due: nothing is written.
    if (!(await this.load()).some(due)) return { claimed: null, missed: [] };
    return this.mutate((posts) => {
      const missed: string[] = [];
      const stamp = now.toISOString();
      for (const post of posts.filter(due).sort((a, b) => (a.schedule?.at ?? '').localeCompare(b.schedule?.at ?? ''))) {
        const schedule = post.schedule as PostSchedule;
        const reason = at - Date.parse(schedule.at) > SCHEDULE_GRACE_MS ? ('late' as const) : schedule.whatsapp && night ? ('night' as const) : null;
        if (reason) {
          post.schedule = { ...schedule, state: 'missed', reason };
          post.updatedAt = stamp;
          missed.push(post.id);
          continue;
        }
        Object.assign(post, { status: 'published', schedule: null, publishedAt: post.publishedAt ?? stamp, updatedAt: stamp, whatsappSkipped: false });
        return { claimed: { post: structuredClone(post), push: schedule.push, whatsapp: schedule.whatsapp }, missed };
      }
      return { claimed: null, missed };
    });
  }

  /** M293: who scheduled the message — the scheduler speaks to the hub with his id when the moment comes. */
  async setScheduleAdmin(id: string, uuid: string | null): Promise<void> {
    const run = this.chain.then(async () => {
      const admins = { ...(await this.kv.get<Record<string, string>>(SCHEDULE_ADMINS_KEY)) };
      if (uuid) admins[id] = uuid;
      else if (id in admins) delete admins[id];
      else return;
      await this.kv.set(SCHEDULE_ADMINS_KEY, admins);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  async scheduleAdmin(id: string): Promise<string | null> {
    return (await this.kv.get<Record<string, string>>(SCHEDULE_ADMINS_KEY))?.[id] ?? null;
  }

  async markWhatsappSkipped(id: string, skipped: boolean): Promise<void> {
    await this.mutate((posts) => {
      const post = posts.find((entry) => entry.id === id);
      if (post) post.whatsappSkipped = skipped;
    });
  }

  /** M347: the WhatsApp notice of a message first published at night waits for `at`; null drops the wait (it left another way). */
  async holdWhatsapp(id: string, at: string | null): Promise<void> {
    await this.mutate((posts) => {
      const post = posts.find((entry) => entry.id === id);
      if (post) post.whatsappHeld = at ? { at, state: 'waiting' } : null;
    });
  }

  /**
   * M347: what the timer asks every minute, by day. A held notice whose morning came is released in the SAME write
   * that drops its wait, before anything is sent — a second tick or a restart finds nothing to send again. One tick
   * takes one message. A message unpublished meanwhile loses its wait; a wait more than HELD_GRACE_MS late (the
   * server was down through the morning) is not sent at all and is marked `missed`: the owner decides.
   */
  async claimHeldWhatsapp(now: Date): Promise<{ claimed: Post | null; late: string[] }> {
    const at = now.getTime();
    const due = (post: Post) => post.whatsappHeld?.state === 'waiting' && (post.status !== 'published' || Date.parse(post.whatsappHeld.at) <= at);
    // Nothing due: nothing is written.
    if (!(await this.load()).some(due)) return { claimed: null, late: [] };
    return this.mutate((posts) => {
      const late: string[] = [];
      for (const post of posts.filter(due).sort((a, b) => (a.whatsappHeld?.at ?? '').localeCompare(b.whatsappHeld?.at ?? ''))) {
        const held = post.whatsappHeld as { at: string };
        if (post.status !== 'published') {
          post.whatsappHeld = null;
          continue;
        }
        if (at - Date.parse(held.at) > HELD_GRACE_MS) {
          post.whatsappHeld = { at: held.at, state: 'missed' };
          late.push(post.id);
          continue;
        }
        post.whatsappHeld = null;
        return { claimed: structuredClone(post), late };
      }
      return { claimed: null, late };
    });
  }

  async markHubSync(id: string, hubSync: PostHubSync): Promise<void> {
    await this.mutate((posts) => {
      const post = posts.find((entry) => entry.id === id);
      if (post) post.hubSync = hubSync;
    });
  }

  async markNotified(id: string, now = new Date()): Promise<void> {
    await this.mutate((posts) => {
      const post = posts.find((entry) => entry.id === id);
      if (post) post.notifiedAt = now.toISOString();
    });
  }

  /** M43: the English of the post — `auto: false` records the owner's own wording and stops retranslation. */
  async setEnglish(id: string, en: PostEnglish | null, auto: boolean): Promise<void> {
    await this.mutate((posts) => {
      const post = posts.find((entry) => entry.id === id);
      if (!post) return;
      post.en = en;
      post.enAuto = auto;
    });
  }
}
