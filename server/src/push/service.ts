import type { FastifyBaseLogger } from 'fastify';

import { RequestError } from '../auth/guard.js';
import { PERSONAS } from '../auth/service.js';
import { fitsGroups, namesHonorary, type GroupSpec } from '../posts/groups.js';
import type { AppLang } from '../lang.js';
import { arabicDay, englishDay, formatAmount, formatAmountEn, riyadhDateTime, riyadhDateTimeEn } from '../mail/notify.js';
import { CHANGE_TITLE } from '../requests/mail.js';
import { kindLabel, type MemberRequest } from '../requests/model.js';
import type { KV } from '../store.js';
import { readKind, type KindReading, type PushKind, type SwitchableKind } from './kinds.js';
import { PushPrefs } from './prefs.js';

/**
 * Member push notifications through Expo's push service (expo-notifications in the app).
 * Tokens are registered per device after login (kv `push:tokens`) and dropped on logout or when
 * Expo reports the device as unregistered. Sends never block a request: they run in the
 * background and their outcome is logged. Management notifications stay e-mails (mail/notify.ts).
 */
export const TOKENS_KEY = 'push:tokens';
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const CHUNK = 100;
const STALE_DAYS = 120;
const TOKEN_PATTERN = /^Expo(?:nent)?PushToken\[[A-Za-z0-9_-]{8,}\]$/;

export type PushToken = {
  token: string;
  contactId: number;
  /** M29: the account's persona at the last registration (app launch); older tokens have none until then. */
  persona?: string | null;
  /** M122: the app language at the last registration — the member pushes of this device follow it. */
  lang?: AppLang | null;
  /** M176: the account's first name (Arabic / English) and annual-membership state, for the personal daily tip. */
  name?: string | null;
  nameEn?: string | null;
  member?: boolean | null;
  /**
   * M232: the account holds the honorary membership — its devices hear nothing the club broadcasts (management
   * messages, category pushes, daily pushes); only answers to its own acts still reach it. Absent = not asked yet.
   */
  honorary?: boolean | null;
  platform: string;
  deviceName: string | null;
  appVersion: string | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * M297: `kind` says what the notification is (push/kinds.ts) — the member may have silenced that kind, and this
 * service then holds it for his devices. Absent = read from `data.type`. It never travels to the phone.
 */
export type PushMessage = { title: string; body: string; data?: Record<string, string>; kind?: PushKind; /** M365-3: the app's notification category (its action buttons); a build that knows none draws the plain notification. */ categoryId?: string };
/** One registered device as a personal broadcast sees it. */
export type PersonalDevice = { contactId: number; persona: string | null; lang: AppLang | null; name: string | null; nameEn: string | null; member: boolean | null; /** M310 */ honorary: boolean };

/** M297: `held` = devices skipped because their account silenced the kind (absent when none). */
export type PushOutcome = { sent: number; failed: number; dropped: number; held?: number };

/** M297: whether the account behind a device silenced a kind — read once for a whole send, and only when needed. */
type Hold = (token: string, kind: SwitchableKind) => boolean;
type HoldSource = () => Promise<Hold>;

function addOutcome(total: PushOutcome, part: PushOutcome): void {
  total.sent += part.sent;
  total.failed += part.failed;
  total.dropped += part.dropped;
  if (part.held) total.held = (total.held ?? 0) + part.held;
}

type Ticket = { status: 'ok'; id?: string } | { status: 'error'; message?: string; details?: { error?: string } };

export type PushDeps = { kv: KV; log: FastifyBaseLogger; fetchImpl?: typeof fetch; accessToken?: string };
/** M232: asks the hub whether an account is honorary; throws when the hub cannot say. */
export type HonoraryLookup = (contactId: number) => Promise<boolean>;

export function isExpoPushToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

export class PushService {
  private chain: Promise<unknown> = Promise.resolve();
  private inflight: Promise<unknown> = Promise.resolve();
  private known = 0;
  private sent = 0;
  private failed = 0;
  private lastError: string | null = null;
  private lastSentAt: string | null = null;

  private honoraryLookup: HonoraryLookup | null = null;
  private readonly deadListeners: ((tokens: string[]) => Promise<void>)[] = [];

  /** M297: the kinds each account silenced; `deliverItems` below is the one place that obeys it. */
  readonly prefs: PushPrefs;

  constructor(private readonly deps: PushDeps) {
    this.prefs = new PushPrefs(deps.kv);
  }

  /** M232: wired after the hub client exists; fills the honorary flag of tokens registered before it was stored. */
  setHonoraryLookup(lookup: HonoraryLookup): void {
    this.honoraryLookup = lookup;
  }

  /** M232: the dashboard gave or took back the honorary membership — the account's devices follow at once. */
  async setHonorary(contactId: number, on: boolean): Promise<void> {
    await this.mutate((tokens) => {
      for (const entry of tokens) if (entry.contactId === contactId) entry.honorary = on;
    });
  }

  /**
   * M232 (owner: «عزل كامل»): the devices a broadcast may reach — every token except the honorary members'. A token
   * that never said (registered before M232) is asked about once, through the hub, and the answer is stored.
   */
  private async reach(withHonorary = false): Promise<PushToken[]> {
    let tokens = await this.load();
    const unknown = [...new Set(tokens.filter((entry) => entry.honorary == null).map((entry) => entry.contactId))];
    if (unknown.length && this.honoraryLookup) {
      const lookup = this.honoraryLookup;
      const answers = new Map<number, boolean>();
      for (let start = 0; start < unknown.length; start += 8) {
        await Promise.all(
          unknown.slice(start, start + 8).map(async (contactId) => {
            try {
              answers.set(contactId, await lookup(contactId));
            } catch {
              /* the hub could not say: asked again on the next broadcast */
            }
          }),
        );
      }
      if (answers.size) {
        await this.mutate((stored) => {
          for (const entry of stored) if (entry.honorary == null && answers.has(entry.contactId)) entry.honorary = answers.get(entry.contactId) ?? null;
        });
        tokens = await this.load();
      }
    }
    // M310: a message whose groups name «العضوية الشرفية» reaches them too; its caller picks the devices.
    return withHonorary ? tokens : tokens.filter((entry) => entry.honorary !== true);
  }

  /** M232: how many devices a broadcast to everyone would reach (honorary members' devices stay out). */
  async reachable(): Promise<number> {
    return (await this.reach()).length;
  }

  status(): { tokens: number; sent: number; failed: number; lastError: string | null; lastSentAt: string | null; authenticated: boolean } {
    return { tokens: this.known, sent: this.sent, failed: this.failed, lastError: this.lastError, lastSentAt: this.lastSentAt, authenticated: Boolean(this.deps.accessToken) };
  }

  /** Resolves once every background send started so far has finished (tests). */
  idle(): Promise<void> {
    return this.inflight.then(() => undefined);
  }

  private async load(): Promise<PushToken[]> {
    const stored = (await this.deps.kv.get<{ tokens: PushToken[] }>(TOKENS_KEY))?.tokens ?? [];
    this.known = stored.length;
    return stored;
  }

  private mutate<T>(change: (tokens: PushToken[]) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const tokens = await this.load();
      const result = change(tokens);
      const cutoff = Date.now() - STALE_DAYS * 86_400_000;
      const kept = tokens.filter((entry) => new Date(entry.updatedAt).getTime() >= cutoff);
      await this.deps.kv.set(TOKENS_KEY, { tokens: kept });
      this.known = kept.length;
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Upserts a device token for the signed-in account; a token moves to the account that last signed in on the device. */
  async register(
    contactId: number,
    input: { token: string; platform: string; deviceName?: string | null; appVersion?: string | null },
    persona: string | null = null,
    lang: AppLang | null = null,
    now = Date.now(),
    profile: { name?: string | null; nameEn?: string | null; member?: boolean | null; honorary?: boolean | null } | null = null,
  ): Promise<{ tokens: number }> {
    const token = input.token.trim();
    if (!isExpoPushToken(token)) throw new RequestError('invalid', 'رمز الإشعارات غير صالح');
    const platform = input.platform === 'ios' ? 'ios' : input.platform === 'android' ? 'android' : 'unknown';
    const stamp = new Date(now).toISOString();
    const deviceName = input.deviceName?.trim().slice(0, 80) || null;
    const appVersion = input.appVersion?.trim().slice(0, 20) || null;
    await this.mutate((tokens) => {
      const existing = tokens.find((entry) => entry.token === token);
      if (existing) {
        // A persona missing this time (hub unreachable) keeps the known one — unless the device changed hands.
        existing.persona = persona ?? (existing.contactId === contactId ? (existing.persona ?? null) : null);
        // M122: every registration carries the app language, so a language switch updates it on the next launch.
        existing.lang = lang ?? (existing.contactId === contactId ? (existing.lang ?? null) : null);
        if (profile || existing.contactId !== contactId) {
          existing.name = profile?.name ?? null;
          existing.nameEn = profile?.nameEn ?? null;
          existing.member = profile?.member ?? null;
          existing.honorary = profile?.honorary ?? null;
        }
        existing.contactId = contactId;
        existing.platform = platform;
        existing.deviceName = deviceName ?? existing.deviceName;
        existing.appVersion = appVersion ?? existing.appVersion;
        existing.updatedAt = stamp;
      } else {
        tokens.push({ token, contactId, persona, lang, ...(profile ? { name: profile.name ?? null, nameEn: profile.nameEn ?? null, member: profile.member ?? null, honorary: profile.honorary ?? null } : {}), platform, deviceName, appVersion, createdAt: stamp, updatedAt: stamp });
      }
    });
    const mine = (await this.load()).filter((entry) => entry.contactId === contactId).length;
    this.deps.log.info({ contactId, platform }, 'push token registered');
    return { tokens: mine };
  }

  async unregister(contactId: number, token: string): Promise<void> {
    await this.mutate((tokens) => {
      const index = tokens.findIndex((entry) => entry.token === token.trim() && entry.contactId === contactId);
      if (index >= 0) tokens.splice(index, 1);
    });
  }

  /** M216: a deleted account's devices receive nothing more. */
  async forgetContact(contactId: number): Promise<void> {
    await this.mutate((tokens) => {
      for (let index = tokens.length - 1; index >= 0; index -= 1) {
        if (tokens[index]?.contactId === contactId) tokens.splice(index, 1);
      }
    });
    // M297: his notification choices go with him.
    await this.prefs.forget(contactId);
  }

  async tokensFor(contactId: number): Promise<string[]> {
    return (await this.load()).filter((entry) => entry.contactId === contactId).map((entry) => entry.token);
  }

  /** M326: whether this device token belongs to an account right now (a visitor's device never does). */
  async hasToken(token: string): Promise<boolean> {
    return (await this.load()).some((entry) => entry.token === token);
  }

  /** M326: told about every token Expo reported as unregistered, so a registry kept elsewhere (the visitors) drops it too. */
  onDead(listener: (tokens: string[]) => Promise<void>): void {
    this.deadListeners.push(listener);
  }

  /**
   * M326: a send to devices that belong to NO account (push/visitors.ts keeps them). It goes through the same
   * delivery as everything else — batches, the log, the dead tokens — and never touches the accounts' registry.
   */
  sendRaw(items: { to: string; message: PushMessage }[], context: Record<string, unknown>): Promise<PushOutcome> {
    return this.deliverItems(items, context);
  }

  /** M29: devices whose account carried this persona at the last registration. */
  async tokensForPersona(persona: string, exclude?: Set<number>): Promise<string[]> {
    return (await this.reach())
      .filter((entry) => entry.persona === persona && !exclude?.has(entry.contactId))
      .map((entry) => entry.token);
  }

  /**
   * M273: devices of one category and/or one payment state, as the account stood at the last registration (null = any).
   * A device whose payment state is not known yet fits neither «دفع» nor «لم يدفع».
   */
  async tokensForSegment(persona: GroupSpec, member: boolean | null): Promise<string[]> {
    // M310: several groups; an honorary member's device only when they name his group (no payment filter for him).
    return (await this.reach(namesHonorary(persona)))
      .filter((entry) => fitsGroups(persona, { persona: entry.persona, honorary: entry.honorary === true }) && (entry.honorary === true || member === null || (entry.member ?? null) === member))
      .map((entry) => entry.token);
  }

  /** M273: the devices of the given accounts (an honorary member's devices stay out, as everywhere). */
  async tokensForAccounts(accounts: ReadonlySet<number>, /** M310 */ withHonorary = false): Promise<string[]> {
    return (await this.reach(withHonorary)).filter((entry) => accounts.has(entry.contactId)).map((entry) => entry.token);
  }

  /** M158: signed-in devices and distinct accounts per platform — the downloads card before the store keys exist. */
  async platforms(): Promise<{ devices: { android: number; ios: number }; accounts: { android: number; ios: number; total: number } }> {
    const tokens = await this.load();
    const devices = { android: 0, ios: 0 };
    const android = new Set<number>();
    const ios = new Set<number>();
    for (const entry of tokens) {
      if (entry.platform === 'android') {
        devices.android += 1;
        android.add(entry.contactId);
      } else if (entry.platform === 'ios') {
        devices.ios += 1;
        ios.add(entry.contactId);
      }
    }
    return { devices, accounts: { android: android.size, ios: ios.size, total: new Set(tokens.map((entry) => entry.contactId)).size } };
  }

  async summary(): Promise<{ total: number; accounts: number; byPlatform: Record<string, number> }> {
    const tokens = await this.load();
    const byPlatform: Record<string, number> = {};
    for (const entry of tokens) byPlatform[entry.platform] = (byPlatform[entry.platform] ?? 0) + 1;
    return { total: tokens.length, accounts: new Set(tokens.map((entry) => entry.contactId)).size, byPlatform };
  }

  /** Sends one message to every device of the account and drops tokens Expo reports as unregistered. */
  async send(contactId: number, message: PushMessage): Promise<PushOutcome> {
    return this.deliver(await this.tokensFor(contactId), message, { contactId });
  }

  /** One message to every registered device (admin posts). */
  async broadcast(message: PushMessage): Promise<PushOutcome> {
    const tokens = (await this.reach()).map((entry) => entry.token);
    return this.deliver(tokens, message, { broadcast: true });
  }

  /** M107: a broadcast narrowed per account (interest targeting); devices whose account fails the test stay quiet. */
  async broadcastWhere(message: PushMessage, keep: (contactId: number) => boolean): Promise<PushOutcome> {
    const tokens = (await this.reach()).filter((entry) => keep(entry.contactId)).map((entry) => entry.token);
    return this.deliver(tokens, message, { targeted: true });
  }

  /** M29: one message to every device of one persona's members; `exclude` skips muted members (M87b). */
  async broadcastPersona(persona: string, message: PushMessage, exclude?: Set<number>): Promise<PushOutcome> {
    return this.deliver(await this.tokensForPersona(persona, exclude), message, { persona });
  }

  /** M134: a broadcast in two languages — each device hears the language its app last ran in (M122); `messageOf` returning null skips that language. */
  async broadcastLocalized(messageOf: (lang: AppLang) => PushMessage | null): Promise<PushOutcome> {
    const tokens = await this.reach();
    const outcome: PushOutcome = { sent: 0, failed: 0, dropped: 0 };
    const hold = this.holdOnce();
    for (const lang of ['ar', 'en'] as const) {
      const batch = tokens.filter((entry) => (entry.lang === 'en') === (lang === 'en')).map((entry) => entry.token);
      if (!batch.length) continue;
      const message = messageOf(lang);
      if (!message) continue;
      addOutcome(outcome, await this.deliver(batch, message, { broadcast: true, lang }, hold));
    }
    return outcome;
  }

  /** M136: one message per device, chosen by its account (interest targeting); devices that get the same message go out in one batch. */
  async broadcastEach(
    choose: (device: { contactId: number; persona: string | null; lang: AppLang | null; name: string | null; nameEn: string | null; member: boolean | null }) => Promise<PushMessage | null> | PushMessage | null,
  ): Promise<PushOutcome> {
    const tokens = await this.reach();
    const groups = new Map<string, { message: PushMessage; tokens: string[] }>();
    for (const entry of tokens) {
      const message = await choose({ contactId: entry.contactId, persona: entry.persona ?? null, lang: entry.lang ?? null, name: entry.name ?? null, nameEn: entry.nameEn ?? null, member: entry.member ?? null });
      if (!message) continue;
      const key = JSON.stringify(message);
      const group = groups.get(key) ?? { message, tokens: [] };
      group.tokens.push(entry.token);
      groups.set(key, group);
    }
    const outcome: PushOutcome = { sent: 0, failed: 0, dropped: 0 };
    // M297: a wave of personal wordings is many small sends — the members' choices are read once for all of them.
    const hold = this.holdOnce();
    for (const group of groups.values()) {
      addOutcome(outcome, await this.deliver(group.tokens, group.message, { targeted: true, devices: group.tokens.length }, hold));
    }
    return outcome;
  }

  /**
   * M232: a message written per device (the reader's own name in it), sent in full batches whatever the wording —
   * a hundred members with a hundred names are still one request. Honorary members' devices stay out.
   */
  async broadcastPersonal(
    choose: (device: PersonalDevice) => PushMessage | null,
    /** M310: the message names «العضوية الشرفية» — their devices are offered to `choose` too. */
    withHonorary = false,
  ): Promise<PushOutcome> {
    const items = (await this.personalItems(choose, withHonorary)).map(({ to, message }) => ({ to, message }));
    return this.deliverItems(items, { personal: true, devices: items.length });
  }

  /** The devices `choose` takes, each with its account — the first half of `broadcastPersonal`, and all of its preview. */
  private async personalItems(choose: (device: PersonalDevice) => PushMessage | null, withHonorary: boolean): Promise<{ to: string; contactId: number; message: PushMessage }[]> {
    const items: { to: string; contactId: number; message: PushMessage }[] = [];
    for (const entry of await this.reach(withHonorary)) {
      const message = choose({ contactId: entry.contactId, persona: entry.persona ?? null, lang: entry.lang ?? null, name: entry.name ?? null, nameEn: entry.nameEn ?? null, member: entry.member ?? null, honorary: entry.honorary === true });
      if (message) items.push({ to: entry.token, contactId: entry.contactId, message });
    }
    return items;
  }

  /**
   * M342: whom `broadcastPersonal` would notify now, without sending — the same devices offered to the same `choose`,
   * then the same reading of every account's own switch (M297). `accounts` hear it on at least one device; `silenced`
   * hold a device but turned this kind of notification off.
   */
  async previewPersonal(choose: (device: PersonalDevice) => PushMessage | null, withHonorary = false): Promise<{ devices: number; accounts: Set<number>; silenced: Set<number> }> {
    const items = await this.personalItems(choose, withHonorary);
    const kept = new Set((await this.withoutSilenced(items, { preview: true })).items.map((item) => item.to));
    const accounts = new Set(items.filter((item) => kept.has(item.to)).map((item) => item.contactId));
    const silenced = new Set(items.filter((item) => !accounts.has(item.contactId)).map((item) => item.contactId));
    return { devices: kept.size, accounts, silenced };
  }

  private deliver(tokens: string[], message: PushMessage, context: Record<string, unknown>, hold?: HoldSource): Promise<PushOutcome> {
    return this.deliverItems(tokens.map((to) => ({ to, message })), context, hold);
  }

  /** M297: one reading of the device registry and of every account's choice. */
  private async readHold(): Promise<Hold> {
    const [tokens, silenced] = await Promise.all([this.load(), this.prefs.snapshot()]);
    const owner = new Map(tokens.map((entry) => [entry.token, entry.contactId]));
    return (token, kind) => {
      const contactId = owner.get(token);
      return contactId !== undefined && silenced(contactId, kind);
    };
  }

  /** M297: the same reading shared by the several sends of one wave, made on the first send that needs it. */
  private holdOnce(): HoldSource {
    let reading: Promise<Hold> | null = null;
    return () => (reading ??= this.readHold());
  }

  /**
   * M297 — THE place a member's notification choice is obeyed. Every send of this service ends in `deliverItems`,
   * which passes its items through here first: a device whose account silenced the message's kind is left out.
   * A kind that is never silenced goes out untouched, without reading anything. A kind nobody knows, and any
   * failure to read the choices, FAILS OPEN: everyone is sent, and the log says why.
   */
  private async withoutSilenced(
    items: { to: string; message: PushMessage }[],
    context: Record<string, unknown>,
    hold?: HoldSource,
  ): Promise<{ items: { to: string; message: PushMessage }[]; held: number }> {
    const readings = new Map<PushMessage, KindReading>();
    const reading = (message: PushMessage): KindReading => {
      let known = readings.get(message);
      if (!known) {
        known = readKind(message);
        readings.set(message, known);
      }
      return known;
    };
    const unknown = new Set<string>();
    let switchable = false;
    for (const { message } of items) {
      const read = reading(message);
      if (read.switchable) switchable = true;
      else if (!read.known) unknown.add(read.label);
    }
    for (const label of unknown) this.deps.log.warn({ ...context, kind: label, title: items[0]?.message.title }, 'push of an unknown kind: sent to everyone');
    if (!switchable) return { items, held: 0 };
    let silenced: Hold;
    try {
      silenced = await (hold ?? (() => this.readHold()))();
    } catch (error) {
      this.deps.log.error({ err: error, ...context }, 'push preferences unreadable: sent to everyone');
      return { items, held: 0 };
    }
    const kept = items.filter(({ to, message }) => {
      const read = reading(message);
      return !(read.switchable && silenced(to, read.kind));
    });
    return { items: kept, held: items.length - kept.length };
  }

  private async deliverItems(every: { to: string; message: PushMessage }[], context: Record<string, unknown>, hold?: HoldSource): Promise<PushOutcome> {
    const outcome: PushOutcome = { sent: 0, failed: 0, dropped: 0 };
    if (!every.length) return outcome;
    const { items, held } = await this.withoutSilenced(every, context, hold);
    if (held) outcome.held = held;
    if (!items.length) {
      this.deps.log.info({ ...context, ...outcome, title: every[0]?.message.title }, 'push');
      return outcome;
    }
    const dead: string[] = [];
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    for (let start = 0; start < items.length; start += CHUNK) {
      const batch = items.slice(start, start + CHUNK);
      const messages = batch.map(({ to, message }) => ({ to, title: message.title, body: message.body, data: message.data ?? {}, sound: 'default', priority: 'high', channelId: 'default', ...(message.categoryId ? { categoryId: message.categoryId } : {}) }));
      try {
        const response = await fetchImpl(EXPO_PUSH_URL, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            ...(this.deps.accessToken ? { authorization: `Bearer ${this.deps.accessToken}` } : {}),
          },
          body: JSON.stringify(messages),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(`expo push ${response.status}: ${text.slice(0, 200)}`);
        const tickets = (JSON.parse(text) as { data?: Ticket[] }).data ?? [];
        tickets.forEach((ticket, index) => {
          if (ticket.status === 'ok') {
            outcome.sent += 1;
            return;
          }
          outcome.failed += 1;
          const reason = ticket.details?.error ?? ticket.message ?? 'unknown';
          this.lastError = reason;
          if (ticket.details?.error === 'DeviceNotRegistered') dead.push((batch[index] as { to: string }).to);
          this.deps.log.warn({ ...context, reason }, 'push ticket error');
        });
      } catch (error) {
        outcome.failed += batch.length;
        this.lastError = error instanceof Error ? error.message : 'push request failed';
        this.deps.log.error({ err: error, ...context }, 'push send failed');
      }
    }
    if (dead.length) {
      outcome.dropped = dead.length;
      await this.mutate((tokens) => {
        for (const token of dead) {
          const index = tokens.findIndex((entry) => entry.token === token);
          if (index >= 0) tokens.splice(index, 1);
        }
      });
      for (const listener of this.deadListeners) await listener(dead).catch((error: unknown) => this.deps.log.warn({ err: error }, 'dead push tokens not dropped elsewhere'));
    }
    this.sent += outcome.sent;
    this.failed += outcome.failed;
    if (outcome.sent) this.lastSentAt = new Date().toISOString();
    this.deps.log.info({ ...context, ...outcome, title: items[0]?.message.title }, 'push');
    return outcome;
  }

  /** M122: one message in two languages — each device hears the language its app last ran in. */
  /** M194: one message to one account, each device in the language its app last ran in. */
  async sendTo(contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<PushOutcome> {
    return this.sendLocalized(contactId, messageOf);
  }

  /**
   * M297: one notification of a STATED kind to one account, each device in the language its app last ran in.
   * Every new sender to a single member calls this, so its kind is never a guess: a switchable kind
   * (`introductions`, `membership`, `projects`…) is held for a member who silenced it, a fixed one (`seat_offer`,
   * `payment`, `booking`…) always goes out. A broadcast says the same with `kind` on its message.
   */
  async notify(kind: PushKind, contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<PushOutcome> {
    return this.sendLocalized(contactId, (lang) => ({ ...messageOf(lang), kind }));
  }

  /** The language the member's app last ran in (his most recently seen device); null when he has no device here. */
  async langOf(contactId: number): Promise<AppLang | null> {
    const mine = (await this.load()).filter((entry) => entry.contactId === contactId && entry.lang);
    mine.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    return mine[0]?.lang ?? null;
  }

  /** M239: the English form of the member's name as his own app last reported it (his newest device), or null. */
  async nameEnOf(contactId: number): Promise<string | null> {
    const mine = (await this.load()).filter((entry) => entry.contactId === contactId && entry.nameEn?.trim());
    mine.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    return mine[0]?.nameEn?.trim() || null;
  }

  private async sendLocalized(contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<PushOutcome> {
    const mine = (await this.load()).filter((entry) => entry.contactId === contactId);
    const english = mine.filter((entry) => entry.lang === 'en').map((entry) => entry.token);
    const arabic = mine.filter((entry) => entry.lang !== 'en').map((entry) => entry.token);
    const outcome: PushOutcome = { sent: 0, failed: 0, dropped: 0 };
    for (const [lang, tokens] of [['ar', arabic], ['en', english]] as const) {
      if (!tokens.length) continue;
      addOutcome(outcome, await this.deliver(tokens, messageOf(lang), { contactId, lang }));
    }
    return outcome;
  }

  /** M297: every notice below names its kind here — all of them answer the member's own acts, so none can be silenced. */
  private background(kind: PushKind, contactId: number, messageOf: (lang: AppLang) => PushMessage): void {
    const run = this.notify(kind, contactId, messageOf).catch((error: unknown) => {
      this.deps.log.error({ err: error, contactId }, 'push failed');
    });
    this.inflight = this.inflight.then(() => run);
  }

  hqVisitDecided(
    visit: { id: string; contactId: number; date: string; time: string; endTime: string; adminNote: string | null; space?: 'office' | 'meeting' | null },
    status: 'confirmed' | 'rejected',
  ): void {
    // M109a: office/meeting-room bookings speak of a booking, not a visit, and name the hours deduction.
    const booking = Boolean(visit.space);
    if (status === 'confirmed') {
      this.background('booking', visit.contactId, (lang) => {
        const when = lang === 'en' ? `${englishDay(visit.date)} from ${visit.time} to ${visit.endTime}` : `${arabicDay(visit.date)} من ${visit.time} إلى ${visit.endTime}`;
        return lang === 'en'
          ? {
              title: booking ? 'Your venue booking is confirmed' : 'Your venue visit is confirmed',
              body: `${when}. Your entry barcode is ready in the app${booking ? ', and the booked hours were deducted from your annual balance' : ''}.`,
              data: { type: 'hq_visit', id: visit.id, status, screen: `/hq/pass/${visit.id}` },
            }
          : {
              title: booking ? 'تم تأكيد حجزك في المقر' : 'تم تأكيد زيارتك للمقر',
              body: `${when}. باركود الدخول جاهز في التطبيق${booking ? '، وخُصمت مدة الحجز من رصيد ساعاتك السنوي' : ''}.`,
              data: { type: 'hq_visit', id: visit.id, status, screen: `/hq/pass/${visit.id}` },
            };
      });
      return;
    }
    this.background('booking', visit.contactId, (lang) => {
      const when = lang === 'en' ? `${englishDay(visit.date)} from ${visit.time} to ${visit.endTime}` : `${arabicDay(visit.date)} من ${visit.time} إلى ${visit.endTime}`;
      return lang === 'en'
        ? {
            title: booking ? 'Your venue booking could not be confirmed' : 'Your venue visit could not be confirmed',
            body: `${when}. ${visit.adminNote ? `Management note: ${visit.adminNote}` : 'You can pick another time from the app.'}${booking ? ' Nothing was deducted from your hours balance.' : ''}`,
            data: { type: 'hq_visit', id: visit.id, status, screen: '/hq' },
          }
        : {
            title: booking ? 'تعذّر تأكيد حجزك في المقر' : 'تعذّر تأكيد زيارتك للمقر',
            body: `${when}. ${visit.adminNote ? `ملاحظة الإدارة: ${visit.adminNote}` : 'يمكنك اختيار موعد آخر من التطبيق.'}${booking ? ' لم يُخصم شيء من رصيد ساعاتك.' : ''}`,
            data: { type: 'hq_visit', id: visit.id, status, screen: '/hq' },
          };
    });
  }

  paymentResult(payment: { id: string; contactId: number; serviceTitle: string; serviceTitleEn?: string | null; amount: number; currency: string; status: 'paid' | 'failed' }): void {
    // M265: the English push names the service in English when the payment kept its English title.
    const titleEn = payment.serviceTitleEn || payment.serviceTitle;
    const paid = payment.status === 'paid';
    const data = { type: 'payment', id: payment.id, status: payment.status, screen: `/payment/${payment.id}` };
    this.background('payment', payment.contactId, (lang) => {
      if (lang === 'en') {
        // M107: a 100% discount code settles at zero — the push confirms the order, not a transfer.
        const paidBody =
          payment.amount === 0
            ? `Your order for "${titleEn}" was confirmed with the discount code. We will contact you to get started.`
            : `Your payment of ${formatAmountEn(payment.amount, payment.currency)} for "${titleEn}" is complete. We will contact you to get started.`;
        return {
          title: paid ? (payment.amount === 0 ? 'Order confirmed' : 'Payment successful') : 'Payment incomplete',
          body: paid ? paidBody : `The payment for "${titleEn}" was not completed. You can try again from the app.`,
          data,
        };
      }
      const paidBody =
        payment.amount === 0
          ? `تم تأكيد طلبك لخدمة «${payment.serviceTitle}» بكود الخصم. سنتواصل معك لبدء التنفيذ.`
          : `اكتمل دفع ${formatAmount(payment.amount, payment.currency)} لخدمة «${payment.serviceTitle}». سنتواصل معك لبدء التنفيذ.`;
      return {
        title: paid ? (payment.amount === 0 ? 'تم تأكيد طلبك' : 'تم الدفع بنجاح') : 'لم يكتمل الدفع',
        body: paid ? paidBody : `لم يكتمل دفع خدمة «${payment.serviceTitle}». يمكنك المحاولة مرة أخرى من التطبيق.`,
        data,
      };
    });
  }

  /** A person of the club answered in the advisor conversation; the words stay there (no personal data in a push). */
  staffReplied(contactId: number): void {
    this.background('reply', contactId, (lang) =>
      lang === 'en'
        ? { title: 'A reply from the club team', body: 'You have a new reply from the Investors Club team in the advisor conversation.', data: { type: 'advisor', screen: '/advisor' } }
        : { title: 'رد من فريق النادي', body: 'وصلك رد جديد من فريق نادي المستثمرين في محادثة المستشار.', data: { type: 'advisor', screen: '/advisor' } },
    );
  }

  /** M36: the management answered in «راسل الإدارة»; the words stay in the thread (no personal data in a push). */
  contactReplied(contactId: number): void {
    this.background('reply', contactId, (lang) =>
      lang === 'en'
        ? { title: 'A reply from the club management', body: 'You have a new reply from the management in "Message the management".', data: { type: 'contact', screen: '/contact' } }
        : { title: 'رد من إدارة النادي', body: 'وصلك رد جديد من الإدارة في «راسل الإدارة».', data: { type: 'contact', screen: '/contact' } },
    );
  }

  /** M41: an agenda attendance fee was paid — the registration is confirmed. `titleEn` when the event carries one (M43). */
  agendaConfirmed(contactId: number, eventTitle: string, eventId: string, titleEn: string | null = null): void {
    this.background('booking', contactId, (lang) =>
      lang === 'en'
        ? { title: 'Your attendance is confirmed ✅', body: `Your attendance at "${titleEn || eventTitle}" is confirmed. Your ticket is ready in the app.`, data: { type: 'agenda', screen: `/agenda/${eventId}` } }
        : { title: 'تم تأكيد حضورك ✅', body: `حضورك في «${eventTitle}» مؤكد. تذكرتك جاهزة في التطبيق.`, data: { type: 'agenda', screen: `/agenda/${eventId}` } },
    );
  }

  /** M107: the day-before reminder for a confirmed attendee. */
  agendaReminder(contactId: number, event: { id: string; title: string; titleEn?: string | null; date: string; time: string }): void {
    this.background('booking', contactId, (lang) => {
      if (lang === 'en') {
        const when = `${englishDay(event.date)}${event.time ? ` at ${event.time}` : ''}`;
        return { title: 'Your event is tomorrow 📅', body: `"${event.titleEn || event.title}" — ${when}. Your ticket is in the app.`, data: { type: 'agenda', screen: `/agenda/${event.id}` } };
      }
      const when = `${arabicDay(event.date)}${event.time ? ` الساعة ${event.time}` : ''}`;
      return { title: 'تذكير بفعاليتك غدًا 📅', body: `«${event.title}» — ${when}. تذكرتك في التطبيق.`, data: { type: 'agenda', screen: `/agenda/${event.id}` } };
    });
  }

  /** M11: the administration decided on the member's «شخصية ومسيرة» file. */
  profileDecided(contactId: number, approved: boolean, profileId: string): void {
    const data = { type: 'profile', screen: approved ? `/people/${profileId}` : '/people/apply' };
    this.background('request', contactId, (lang) =>
      lang === 'en'
        ? {
            title: approved ? 'Your "A Life & Legacy" profile is approved' : 'An update on your "A Life & Legacy" profile',
            body: approved
              ? 'Your profile now appears among the Investors Club personalities in the app.'
              : 'The management reviewed your profile and left you a note — open your application to read it.',
            data,
          }
        : {
            title: approved ? 'تم اعتماد ملفك في «شخصية ومسيرة»' : 'تحديث بشأن ملفك في «شخصية ومسيرة»',
            body: approved ? 'أصبح ملفك ضمن شخصيات نادي المستثمرين الظاهرة في التطبيق.' : 'راجعت الإدارة ملفك وكتبت لك ملاحظتها — افتح طلبك لقراءتها.',
            data,
          },
    );
  }

  /** M109d: the dashboard decided on the member's «طلب تغيير الصفة». `persona` is the key; each language shows its own label. */
  personaChangeDecided(contactId: number, approved: boolean, persona: string, adminNote: string | null): void {
    const entry = PERSONAS.find((item) => item.key === persona);
    this.background('request', contactId, (lang) => {
      if (lang === 'en') {
        const label = entry?.labelEn ?? persona;
        return {
          title: approved ? 'Your category change is approved' : 'An update on your category change request',
          body: approved
            ? `Your category is now: ${label}. The app will take shape around your new direction.`
            : adminNote
              ? `The management did not approve your request this time. Management note: ${adminNote}`
              : 'The management did not approve your category change request this time.',
          data: { type: 'persona', screen: '/persona' },
        };
      }
      const label = entry?.label ?? persona;
      return {
        title: approved ? 'تم اعتماد تغيير فئتك' : 'تحديث بشأن طلب تغيير الفئة',
        body: approved
          ? `أصبحت فئتك الآن: ${label}. سيتشكل التطبيق حول وجهتك الجديدة.`
          : adminNote
            ? `لم تعتمد الإدارة طلبك هذه المرة. ملاحظة الإدارة: ${adminNote}`
            : 'لم تعتمد الإدارة طلب تغيير فئتك هذه المرة.',
        data: { type: 'persona', screen: '/persona' },
      };
    });
  }

  /** M138: a request moved to a new status (the dashboard) — each device hears it in its own language. */
  requestChanged(entry: MemberRequest): void {
    const data = { type: 'request', kind: entry.kind, id: entry.id, status: entry.status, screen: entry.screen ?? '/requests' };
    this.background('request', entry.contactId, (lang) => {
      const en = lang === 'en';
      const title = CHANGE_TITLE[entry.status][en ? 'en' : 'ar'];
      const what = en ? entry.titleEn : entry.title;
      const note = entry.note ? ` · ${entry.note}` : '';
      return { title, body: `${kindLabel(entry.kind, lang)}: ${what} (${en ? 'No.' : 'رقم'} ${entry.number})${note}`, data };
    });
  }

  /** M205: the administration gave this member the honorary membership (no days, no end date) or took it back. */
  honoraryChanged(contactId: number, on: boolean): void {
    const data = { type: 'membership', status: on ? 'active' : 'changed', kind: 'honorary', screen: '/membership' };
    this.background('account', contactId, (lang) => {
      if (lang === 'en') {
        return on
          ? { title: 'You have been granted Honorary Membership', body: 'Your Honorary Membership of Investors Club is active and open-ended.', data }
          : { title: 'Your Honorary Membership has ended', body: 'Honorary Membership is reserved for official partners under the articles of association of the Vibes Ventures companies. Any active annual membership you hold is not affected.', data };
      }
      return on
        ? { title: 'مُنحتم العضوية الشرفية', body: 'يسرّنا إبلاغكم بمنحكم العضوية الشرفية في نادي المستثمرين، وهي مفتوحة.', data }
        : { title: 'انتهت العضوية الشرفية', body: 'العضوية الشرفية مخصّصة للشركاء الرسميين في عقود تأسيس شركات Vibes Ventures، ولا يؤثر انتهاؤها في أي عضوية سنوية سارية لديكم.', data };
    });
  }

  /** M271: the administration gave this member «عضوية شركاء النجاح» (360 days) or took it back. */
  partnerChanged(contactId: number, on: boolean, until: string | null): void {
    const data = { type: 'membership', status: on ? 'active' : 'changed', kind: 'partner', screen: '/membership' };
    this.background('account', contactId, (lang) => {
      if (lang === 'en') {
        return on
          ? { title: 'You have been granted Success Partners Membership', body: `Your Success Partners Membership of Investors Club is active${until ? ` until ${until}` : ''}.`, data }
          : { title: 'Your Success Partners Membership has ended', body: 'Any active annual membership you hold is not affected.', data };
      }
      return on
        ? { title: 'مُنحتم عضوية شركاء النجاح', body: `يسرّنا إبلاغكم بمنحكم عضوية شركاء النجاح في نادي المستثمرين${until ? `، وهي سارية حتى ${until}` : ''}.`, data }
        : { title: 'انتهت عضوية شركاء النجاح', body: 'لا يؤثر انتهاؤها في أي عضوية سنوية سارية لديكم.', data };
    });
  }

  membershipActivated(contactId: number, activation: { expiresAt: string | null; pending: boolean }): void {
    const data = { type: 'membership', status: activation.pending ? 'pending' : 'active', screen: '/membership' };
    this.background('account', contactId, (lang) =>
      lang === 'en'
        ? {
            title: activation.pending ? 'We received your subscription' : 'Your annual membership is active',
            body: activation.pending
              ? 'Your membership will be activated shortly, and we will let you know the moment it is.'
              : `Welcome to the Investors Club. Your membership is active now${activation.expiresAt ? ` until ${riyadhDateTimeEn(activation.expiresAt)}` : ''}.`,
            data,
          }
        : {
            title: activation.pending ? 'تم استلام اشتراكك' : 'تم تفعيل عضويتك السنوية',
            body: activation.pending
              ? 'سيتم تفعيل عضويتك خلال وقت قصير، وسنخبرك عند التفعيل.'
              : `أهلًا بك في نادي المستثمرين. عضويتك فعّالة الآن${activation.expiresAt ? ` حتى ${riyadhDateTime(activation.expiresAt)}` : ''}.`,
            data,
          },
    );
  }
}
