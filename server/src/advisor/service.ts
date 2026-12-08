import type { FastifyBaseLogger } from 'fastify';

import { toMe, type Me } from '../auth/service.js';
import type { SessionRecord } from '../auth/sessions.js';
import type { HubClient, HubContact } from '../hub/types.js';
import type { AppLang } from '../lang.js';
import type { NewsService } from '../news/service.js';
import type { PostsService } from '../posts/service.js';
import type { ProjectsService } from '../projectsBank/service.js';
import type { RatingSummary } from '../ratings/service.js';
import type { KV } from '../store.js';
import type { MarketsService } from '../markets/service.js';
import type { VideosService } from '../videos/service.js';
import type { AffiliateService } from '../affiliate/service.js';
import type { AuthService } from '../auth/service.js';
import type { FetchImpl } from '../news/rss.js';
import type { ProjectAccessService } from '../projectsBank/access.js';
import type { RequestsService } from '../requests/service.js';
import { ContextResolver, CONTEXT_TEXT_MAX, type AdvisorContext } from './context.js';
import { knowledgeFor } from './knowledge.js';
import { MemberPresence, fetchDeck, NO_PRESENCE } from './presence.js';
import { BlockList, blockListFromConfig, isSystemNoise, stripUrls, toGate, toMessage, type AdvisorGate, type AdvisorMessage } from './sanitize.js';

/** M151: a PDF the member attached, as base64 (checked by the route: magic bytes, ≤ 10 MB). */
export type OutgoingFile = { name: string; base64: string };

const SETTINGS_TTL_MS = 30 * 60_000;
const SETTINGS_RETRY_MS = 60_000;
const DEFAULT_BOT_NAME = 'المستشار';
/**
 * How long one poll may wait for the hub's «reply stored» webhook before it answers «still waiting». Kept under the
 * app's 2 s tick, so a member never waits longer than before and usually sees the reply the moment the hub has it.
 */
export const REPLY_WAIT_MS = 1700;
/**
 * A message sent with no page behind it carries only the server's own blocks (the member's activity, the app guide).
 * Together they stay under this length: the workflow's `Pick Model` sends a context longer than 1500 characters to
 * the slow analysis model, and a plain question must not pay 40 seconds for facts the server added by itself.
 */
export const SERVER_BLOCKS_MAX = 1450;
const DEFAULT_WELCOME = 'حياك الله في نادي المستثمرين. اسألني عن بنك المشاريع أو الشراكات أو العضوية أو خدمات النادي.';
/** Quick-menu entries that invite a web payment are not offered in the app. */
const PAYMENT_TALK = /ادفع|دفع|اشترك/;

export type { AdvisorContext } from './context.js';
export type AdvisorProfile = { botName: string; welcome: string; suggestions: string[] };
export type HistoryResult = { messages: AdvisorMessage[]; profile: AdvisorProfile; me: Me | null };
export type SendResult = { messageId: number | null; waiting: boolean; human: boolean; gate: AdvisorGate | null; me: Me | null };
export type PollResult = { messages: AdvisorMessage[]; waiting: boolean; timeout: boolean; human: boolean; me: Me | null };

type Settings = AdvisorProfile & { block: BlockList };
type Deps = { hub: HubClient; projects: ProjectsService; news: NewsService; kv: KV; log: FastifyBaseLogger; posts?: PostsService; videos?: VideosService; markets?: MarketsService; ratingOf?: (projectId: number) => RatingSummary };

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const meOf = (contact: HubContact | null | undefined): Me | null => (contact && contact.has_account ? toMe(contact) : null);

/**
 * The AI advisor is the account's hub conversation: the same messages the member sees on the
 * websites, because the hub stores them per account, not per site. The server only relays them.
 * It never writes a reply itself, and it removes what the app must not show (membership and
 * payment links, web prices, widgets that only exist on the web).
 */
export class AdvisorService {
  private settings: { value: Settings; at: number; ttl: number } | null = null;
  private readonly contexts: ContextResolver;
  private presence: MemberPresence | null = null;
  private fetchImpl: FetchImpl = fetch;
  /** Polls parked until the hub says this account's reply is stored (`message.assistant`), by contact id. */
  private readonly parked = new Map<number, Set<() => void>>();
  replyWaitMs = REPLY_WAIT_MS;

  constructor(private readonly deps: Deps) {
    this.contexts = new ContextResolver(deps);
  }

  /**
   * M183 live awareness: built after the other services exist (app.ts wires them later than the advisor).
   * Without this call the advisor still works, only without the member block and the deck attachment.
   */
  wire(extra: { auth: AuthService; requests?: RequestsService; access?: ProjectAccessService; affiliate?: AffiliateService; fetchImpl?: FetchImpl }): void {
    this.presence = new MemberPresence({ auth: extra.auth, requests: extra.requests, access: extra.access, affiliate: extra.affiliate, log: this.deps.log });
    if (extra.fetchImpl) this.fetchImpl = extra.fetchImpl;
  }

  /** The hub's webhook says its config changed (`config.changed`): the next message reads it again. */
  resetSettings(): void {
    this.settings = null;
  }

  async history(session: SessionRecord): Promise<HistoryResult> {
    const settings = await this.settingsOf();
    const result = await this.deps.hub.call('history', { uuid: session.uuid });
    return {
      messages: (result.messages ?? []).map((message) => toMessage(message, settings.block)).filter((message) => !isSystemNoise(message)),
      profile: { botName: settings.botName, welcome: settings.welcome, suggestions: settings.suggestions },
      me: meOf(result.contact),
    };
  }

  /**
   * M151 `file`: a PDF the member attached, handed to the hub as a data URL (`store_file()` in hub 2.23.0 keeps it in
   * vcmem's uploads under a random name and the workflow reads its text). An empty line is allowed with a file.
   */
  async send(session: SessionRecord, message: string, context: AdvisorContext | null, ip: string, lang: AppLang = 'ar', file: OutgoingFile | null = null): Promise<SendResult> {
    const settings = await this.settingsOf();
    // What the member points at («اسأل المستشار»), built here from public data: the hub hands it to the workflow as `focus`.
    // The English app says so in the page title and the focus, so the brain answers in English (no plugin change).
    const page = await this.contexts.resolve(context, lang);
    // M183: the member's live app activity rides inside the focus, and an unlocked project's deck
    // rides as the message file when he asks for its analysis (same PDF branch as his own uploads).
    const live = this.presence ? await this.presence.of(session, context, message) : NO_PRESENCE;
    let focus = page.focus;
    let outgoing = file;
    // M339: the app guide for what he asks about (features newer than the brain's prompt), after his activity block.
    const guide = knowledgeFor(message, focus?.text ? 1200 : SERVER_BLOCKS_MAX - live.block.length - 2);
    const blocks = [live.block, guide].filter(Boolean).join('\n\n');
    if (blocks) {
      focus = focus
        ? { ...focus, text: focus.text ? `${focus.text.slice(0, CONTEXT_TEXT_MAX - blocks.length - 2)}\n\n${blocks}` : blocks }
        : { type: 'screen', id: 'app', title: 'تطبيق نادي المستثمرين', text: blocks };
    }
    if (!outgoing && live.deckUrl && live.deckName) {
      outgoing = await fetchDeck(live.deckUrl, live.deckName, this.fetchImpl, this.deps.log);
    }
    const result = await this.deps.hub.call('message', {
      uuid: session.uuid,
      message,
      page_url: page.url,
      page_title: page.title || (blocks ? 'تطبيق نادي المستثمرين' : ''),
      ip,
      ...(focus ? { context: focus } : {}),
      ...(outgoing ? { file: `data:application/pdf;base64,${outgoing.base64}`, file_name: outgoing.name } : {}),
    }, outgoing ? { timeoutMs: 90_000 } : {});
    const me = meOf(result.contact);
    if (result.gated) {
      return { messageId: null, waiting: false, human: false, gate: toGate(result.gate, result.contact ?? null, settings.block), me };
    }
    return {
      messageId: typeof result.message_id === 'number' ? result.message_id : null,
      waiting: result.waiting === true,
      human: result.human === true,
      gate: null,
      me,
    };
  }

  /** The hub's webhook says a reply was stored for this account: every poll parked on it asks the hub again now. */
  replyArrived(contactId: number): void {
    const waiting = this.parked.get(contactId);
    if (!waiting) return;
    this.parked.delete(contactId);
    for (const wake of waiting) wake();
  }

  /** Resolves true when the reply webhook comes within the wait, false when the time runs out. Never rejects. */
  private park(contactId: number): { arrived: Promise<boolean>; cancel: () => void } {
    let settle: (value: boolean) => void = () => undefined;
    const arrived = new Promise<boolean>((resolve) => (settle = resolve));
    const wake = () => finish(true);
    const timer = setTimeout(() => finish(false), this.replyWaitMs);
    const finish = (value: boolean) => {
      clearTimeout(timer);
      const set = this.parked.get(contactId);
      if (set) {
        set.delete(wake);
        if (!set.size) this.parked.delete(contactId);
      }
      settle(value);
    };
    const set = this.parked.get(contactId) ?? new Set<() => void>();
    set.add(wake);
    this.parked.set(contactId, set);
    return { arrived, cancel: () => finish(false) };
  }

  /**
   * While the brain is still writing, the poll waits (under two seconds) for the hub's webhook and then reads the
   * reply at once, instead of answering «still waiting» and leaving the reply to the app's next tick. A webhook that
   * never comes costs nothing: the answer is the same «still waiting» as before.
   */
  async poll(session: SessionRecord, after: number): Promise<PollResult> {
    const settings = await this.settingsOf();
    // Parked before the hub is asked, so a reply stored during that call is not missed.
    const slot = this.replyWaitMs > 0 ? this.park(session.contactId) : null;
    const ask = () => this.deps.hub.call('poll', { uuid: session.uuid, after });
    let result: Awaited<ReturnType<typeof ask>>;
    try {
      result = await ask();
    } catch (error) {
      slot?.cancel();
      throw error;
    }
    if (slot) {
      if (result.waiting === true && !(result.messages ?? []).length) {
        if (await slot.arrived) result = await ask();
      } else {
        slot.cancel();
      }
    }
    return {
      messages: (result.messages ?? []).map((message) => toMessage(message, settings.block)).filter((message) => !isSystemNoise(message)),
      waiting: result.waiting === true,
      timeout: result.timeout === true,
      human: result.human === true,
      me: meOf(result.contact),
    };
  }

  /** Hub widget config: bot name, welcome, quick menu, and the link library that feeds the block list. */
  private async settingsOf(): Promise<Settings> {
    const cached = this.settings;
    if (cached && Date.now() - cached.at < cached.ttl) return cached.value;
    try {
      const result = await this.deps.hub.call('config', {});
      const config = result.config ?? {};
      const block = blockListFromConfig(config);
      const menu = Array.isArray(config.menu) ? config.menu : [];
      const value: Settings = {
        block,
        botName: text(config.bot_name, 60) || DEFAULT_BOT_NAME,
        welcome: stripUrls(text(config.welcome, 600), block) || DEFAULT_WELCOME,
        suggestions: menu
          .map((item) => text(item, 80))
          .filter((item) => item && !PAYMENT_TALK.test(item))
          .slice(0, 6),
      };
      this.settings = { value, at: Date.now(), ttl: SETTINGS_TTL_MS };
      return value;
    } catch (error) {
      this.deps.log.warn({ err: error }, 'hub config unavailable, the advisor uses defaults');
      const value: Settings = { block: new BlockList(), botName: DEFAULT_BOT_NAME, welcome: DEFAULT_WELCOME, suggestions: [] };
      this.settings = { value, at: Date.now(), ttl: SETTINGS_RETRY_MS };
      return value;
    }
  }
}
