import type { FastifyBaseLogger } from 'fastify';

import { BACKUP_ADMIN_UUID_KEY } from '../backup/service.js';
import { hubCall, type HubClient } from '../hub/types.js';
import type { KV } from '../store.js';
import { quietHour } from '../whatsapp/tell.js';
import type { Post, PostsService } from './service.js';

/**
 * What going out means for one message: the hub hand-over and the notices the owner chose. `uuid` is an admin id the
 * hub still accepts, or null when none is left (the member registry cannot be read then).
 */
/** M347: the WhatsApp notice of a message first published at night, released by day. `uuid` as in ScheduleDeliver. */
export type HeldAnnounce = (post: Post, uuid: string | null) => Promise<void>;
export type ScheduleDeliver = (post: Post, choice: { push: boolean; whatsapp: boolean }, uuid: string | null) => Promise<void>;

type Deps = { service: PostsService; hub: HubClient; kv: KV; log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'> };

/**
 * M293 (owner, 2026-11-29): a management message written now goes out at the time he picked. The timer in app.ts calls
 * `run` once a minute. The rules of everything that sends by itself hold here (the M252 incident):
 *  - once: the message is published in the same write that ends its schedule, BEFORE anything is sent (claimDue), so
 *    a second tick or a restart never sends again — a crash right after that write means no notice, never two;
 *  - no backlog: one message per tick, and a schedule the server missed by more than 30 minutes is not sent at all;
 *  - never WhatsApp at night: refused when the schedule is saved, and checked again at the moment itself.
 */
export class PostsSchedule {
  private deliver: ScheduleDeliver | null = null;
  private running = false;
  private announceHeld: HeldAnnounce | null = null;
  private releasing = false;

  constructor(private readonly deps: Deps) {}

  /** M347: the posts routes own the WhatsApp announcement; they hand it over here for the notices held at night. */
  useHeld(announce: HeldAnnounce): void {
    this.announceHeld = announce;
  }

  /**
   * M347 (owner, 2026-12-10): a first publish between 22:00 and 08:00 Riyadh keeps its WhatsApp notice for 08:00 (the
   * message and its app notification go out at once, as before). The timer in app.ts asks once a minute; the same
   * rules as `run` hold: the wait is dropped in the write that claims it, BEFORE anything is sent (once, restart-safe),
   * one message per tick, nothing at night, and a wait the server missed by hours is marked instead of sent late.
   */
  async releaseHeld(now = new Date()): Promise<{ announced: string | null; late: string[] }> {
    const announce = this.announceHeld;
    if (this.releasing || !announce || quietHour(now.getTime())) return { announced: null, late: [] };
    this.releasing = true;
    try {
      const { claimed, late } = await this.deps.service.claimHeldWhatsapp(now);
      for (const id of late) {
        await this.deps.service.setScheduleAdmin(id, null);
        this.deps.log.warn({ post: id }, 'whatsapp notice held for the morning missed its time: not sent, waits for the owner');
      }
      if (!claimed) return { announced: null, late };
      try {
        const uuid = await this.adminUuid(claimed.id);
        await this.deps.service.setScheduleAdmin(claimed.id, null);
        await announce(claimed, uuid);
        this.deps.log.info({ post: claimed.id }, 'whatsapp notice held for the morning released');
      } catch (error) {
        // The wait is over either way: a notice that failed is never tried again by itself.
        this.deps.log.error({ err: error, post: claimed.id }, 'whatsapp notice held for the morning could not start');
      }
      return { announced: claimed.id, late };
    } finally {
      this.releasing = false;
    }
  }

  /** The posts routes own the sending (audience, push wording, WhatsApp notice); they hand it over here. */
  use(deliver: ScheduleDeliver): void {
    this.deliver = deliver;
  }

  async run(now = new Date()): Promise<{ published: string | null; missed: string[] }> {
    const deliver = this.deliver;
    if (this.running || !deliver) return { published: null, missed: [] };
    this.running = true;
    try {
      const { claimed, missed } = await this.deps.service.claimDue(now, quietHour(now.getTime()));
      for (const id of missed) {
        await this.deps.service.setScheduleAdmin(id, null);
        this.deps.log.warn({ post: id }, 'scheduled message missed its time: not published, waits for the owner');
      }
      if (!claimed) return { published: null, missed };
      const { post, push, whatsapp } = claimed;
      try {
        const uuid = await this.adminUuid(post.id);
        await this.deps.service.setScheduleAdmin(post.id, null);
        await deliver(post, { push, whatsapp }, uuid);
        this.deps.log.info({ post: post.id, push, whatsapp }, 'scheduled message published');
      } catch (error) {
        // The message is published; a notice that failed is never tried again by itself (the reminder button is the owner's).
        this.deps.log.error({ err: error, post: post.id }, 'scheduled message published, its delivery failed');
      }
      return { published: post.id, missed };
    } finally {
      this.running = false;
    }
  }

  /**
   * The admin who scheduled the message may have signed out since: the hub then forgets his id. The last admin the
   * dashboard saw (the off-site backup's note) is asked next; null when the hub accepts neither.
   */
  private async adminUuid(postId: string): Promise<string | null> {
    const candidates = [await this.deps.service.scheduleAdmin(postId), (await this.deps.kv.get<{ uuid: string }>(BACKUP_ADMIN_UUID_KEY))?.uuid ?? null];
    for (const uuid of new Set(candidates)) {
      if (!uuid) continue;
      try {
        await hubCall(this.deps.hub, 'admin_accounts', { uuid, q: '', state: 'all', page: 1, per_page: 1 });
        return uuid;
      } catch {
        // Signed out or expired: the next one is asked.
      }
    }
    return null;
  }
}
