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

  constructor(private readonly deps: Deps) {}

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
