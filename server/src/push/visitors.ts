import type { FastifyBaseLogger } from 'fastify';

import { RequestError } from '../auth/guard.js';
import type { AppLang } from '../lang.js';
import { riyadhHour } from '../riyadh.js';
import type { KV } from '../store.js';
import { isExpoPushToken, type PushMessage, type PushOutcome, type PushService } from './service.js';

/**
 * M326 (owner, 2026-12-02: «اللي عمل داونلود ولكن نسى يسجل… هل في إمكانية أن توصل النوتيفيكيشن؟»): the devices of
 * VISITORS — people who opened the app, browse it as guests and never made an account.
 *
 * They live in a registry of their own (kv `push:visitors`), apart from the accounts' devices (`push:tokens`), so
 * nothing the club sends to its accounts can reach a visitor by accident, and nothing here can reach an account.
 * A visitor's device is saved only after its owner said yes to the app's own question (the opt-in card before the
 * system prompt). The moment an account signs in on the device it LEAVES the visitors for good: the entry stays,
 * marked `claimedAt`, so a later sign-out does not turn an account holder back into «a visitor who never registered».
 *
 * Two senders use it:
 *  - the dashboard's «زوار لم يسجّلوا» message (one notification, written by the owner);
 *  - the automatic reminder: three messages in the device's life — a day, three days and seven days after it was
 *    first saved — then silence. The rules of M252 are built in: a reminder is born only from a device saved AFTER
 *    this code is live, each step leaves ONCE (one try, never a second), nothing leaves at night (22:00–09:00
 *    Riyadh), and a step that could not leave within fourteen hours of its time is dropped, never sent late.
 *
 * Rule 3: the wording invites to complete the sign-up inside the app — no price, no payment link.
 */
export type VisitorDevice = {
  token: string;
  platform: string;
  lang: AppLang | null;
  deviceName: string | null;
  appVersion: string | null;
  createdAt: string;
  updatedAt: string;
  /** Saved as a visitor at least once before any account used it (false = an account's device noted on sign-in). */
  visitor: boolean;
  /** An account signed in on this device: no visitor message reaches it again. */
  claimedAt?: string | null;
  /** Automatic reminders that left, or were dropped, so far (0–3). */
  step: number;
};

export type VisitorText = { title: string; body: string; titleEn: string; bodyEn: string };
export type VisitorSettings = { enabled: boolean; messages: VisitorText[] };
export type VisitorStats = { sent: number[]; manual: number };
export type VisitorOverview = {
  visitors: number;
  byPlatform: { android: number; ios: number };
  /** Devices that were visitors and now belong to an account (as far back as the registry remembers). */
  joined: number;
  settings: VisitorSettings;
  stats: VisitorStats;
  stepHours: number[];
};

const DEVICES_KEY = 'push:visitors';
const SETTINGS_KEY = 'push:visitors:settings';
const STATS_KEY = 'push:visitors:stats';
const STALE_DAYS = 120;
const REFRESH_MS = 7 * 86_400_000;
const MAX_DEVICES = 30_000;
const MAX_PER_RUN = 300;
const LATE_MS = 14 * 3_600_000;
export const VISITOR_STEP_HOURS = [24, 72, 168];
/** Where a tap lands: the gate, with its one sign-up field. */
const SCREEN = '/welcome';

export const DEFAULT_VISITOR_MESSAGES: VisitorText[] = [
  {
    title: 'أكمل تسجيلك في Investors Club',
    body: 'يُنشأ حسابك في دقيقة واحدة برقم جوالك، لتتابع فرص الشراكات وخدمات النادي.',
    titleEn: 'Complete your sign-up to Investors Club',
    bodyEn: 'Your account takes one minute with your mobile number. Then follow partnership opportunities and the club services.',
  },
  {
    title: 'بنك المشاريع بانتظارك',
    body: 'سجّل حسابك لتتابع المشاريع التي تهمّك، وتصلك تحديثاتها أولًا بأول.',
    titleEn: 'The Projects Bank is waiting for you',
    bodyEn: 'Create your account to follow the projects you care about and hear their updates first.',
  },
  {
    title: 'العلاقات لا تُقدَّر بثمن',
    body: 'انضم إلى مجتمع المستثمرين ورواد الأعمال في Investors Club. التسجيل يستغرق دقيقة واحدة.',
    titleEn: 'Relationships are priceless',
    bodyEn: 'Join the community of investors and entrepreneurs at Investors Club. Signing up takes one minute.',
  },
];

/** 22:00–09:00 in Riyadh: no automatic reminder leaves. */
const quietHour = (now: number): boolean => {
  const hour = riyadhHour(now);
  return hour >= 22 || hour < 9;
};

const clean = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function textOf(input: Partial<VisitorText> | undefined, fallback: VisitorText): VisitorText {
  return {
    title: clean(input?.title, 80) || fallback.title,
    body: clean(input?.body, 240) || fallback.body,
    // An empty English wording is allowed: the English app then hears the Arabic.
    titleEn: input?.titleEn === undefined ? fallback.titleEn : clean(input.titleEn, 80),
    bodyEn: input?.bodyEn === undefined ? fallback.bodyEn : clean(input.bodyEn, 240),
  };
}

function messageOf(text: VisitorText, lang: AppLang | null): PushMessage {
  const english = lang === 'en' && text.titleEn && text.bodyEn;
  return { title: english ? text.titleEn : text.title, body: english ? text.bodyEn : text.body, data: { type: 'visitor', screen: SCREEN } };
}

type Deps = {
  kv: KV;
  log: FastifyBaseLogger;
  push: Pick<PushService, 'hasToken' | 'onDead' | 'sendRaw'>;
  /** The server-wide switch for automatic notifications (AUTO_PUSH); the dashboard's own switch is in the settings. */
  enabled: () => boolean;
  now?: () => number;
};

export class VisitorPush {
  private chain: Promise<unknown> = Promise.resolve();
  private running = false;

  constructor(private readonly deps: Deps) {
    // A token Expo reports as unregistered (the app was removed) leaves this registry too.
    deps.push.onDead((tokens) => this.drop(tokens));
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async load(): Promise<VisitorDevice[]> {
    return (await this.deps.kv.get<{ devices: VisitorDevice[] }>(DEVICES_KEY))?.devices ?? [];
  }

  private mutate<T>(change: (devices: VisitorDevice[]) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const devices = await this.load();
      const result = change(devices);
      const cutoff = this.now() - STALE_DAYS * 86_400_000;
      const kept = devices.filter((entry) => Date.parse(entry.updatedAt) >= cutoff);
      // Over the cap, the devices that were heard from longest ago leave first.
      if (kept.length > MAX_DEVICES) kept.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).splice(MAX_DEVICES);
      await this.deps.kv.set(DEVICES_KEY, { devices: kept });
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** The app of a visitor who accepted notifications: saved once, refreshed at every launch. */
  async register(input: { token: string; platform: string; deviceName?: string | null; appVersion?: string | null }, lang: AppLang | null): Promise<void> {
    const token = input.token.trim();
    if (!isExpoPushToken(token)) throw new RequestError('invalid', 'رمز الإشعارات غير صالح');
    const platform = input.platform === 'ios' ? 'ios' : input.platform === 'android' ? 'android' : 'unknown';
    const deviceName = input.deviceName?.trim().slice(0, 80) || null;
    const appVersion = input.appVersion?.trim().slice(0, 20) || null;
    // A device that still belongs to an account (its sign-out never reached the server) is not a visitor.
    const owned = await this.deps.push.hasToken(token);
    const stamp = new Date(this.now()).toISOString();
    await this.mutate((devices) => {
      const existing = devices.find((entry) => entry.token === token);
      if (existing) {
        existing.platform = platform;
        existing.lang = lang ?? existing.lang;
        existing.deviceName = deviceName ?? existing.deviceName;
        existing.appVersion = appVersion ?? existing.appVersion;
        existing.updatedAt = stamp;
        if (owned && !existing.claimedAt) existing.claimedAt = stamp;
        return;
      }
      devices.push({ token, platform, lang, deviceName, appVersion, createdAt: stamp, updatedAt: stamp, visitor: !owned, claimedAt: owned ? stamp : null, step: 0 });
    });
  }

  /** An account signed in on this device: it is no visitor from now on. Written only when something changes. */
  async claim(token: string): Promise<void> {
    const now = this.now();
    const known = (await this.load()).find((entry) => entry.token === token);
    if (known?.claimedAt && now - Date.parse(known.updatedAt) < REFRESH_MS) return;
    const stamp = new Date(now).toISOString();
    await this.mutate((devices) => {
      const existing = devices.find((entry) => entry.token === token);
      if (existing) {
        existing.claimedAt ??= stamp;
        existing.updatedAt = stamp;
        return;
      }
      devices.push({ token, platform: 'unknown', lang: null, deviceName: null, appVersion: null, createdAt: stamp, updatedAt: stamp, visitor: false, claimedAt: stamp, step: VISITOR_STEP_HOURS.length });
    });
  }

  private async drop(tokens: string[]): Promise<void> {
    const dead = new Set(tokens);
    if (!(await this.load()).some((entry) => dead.has(entry.token))) return;
    await this.mutate((devices) => {
      for (let index = devices.length - 1; index >= 0; index -= 1) if (dead.has((devices[index] as VisitorDevice).token)) devices.splice(index, 1);
    });
  }

  async settings(): Promise<VisitorSettings> {
    const stored = await this.deps.kv.get<Partial<VisitorSettings>>(SETTINGS_KEY);
    return {
      enabled: stored?.enabled !== false,
      messages: DEFAULT_VISITOR_MESSAGES.map((fallback, index) => textOf(stored?.messages?.[index], fallback)),
    };
  }

  async saveSettings(input: { enabled: boolean; messages: Partial<VisitorText>[] }): Promise<VisitorSettings> {
    const next: VisitorSettings = {
      enabled: input.enabled,
      messages: DEFAULT_VISITOR_MESSAGES.map((fallback, index) => textOf(input.messages[index], fallback)),
    };
    await this.deps.kv.set(SETTINGS_KEY, next);
    return next;
  }

  private async stats(): Promise<VisitorStats> {
    const stored = await this.deps.kv.get<Partial<VisitorStats>>(STATS_KEY);
    return { sent: VISITOR_STEP_HOURS.map((_, index) => Number(stored?.sent?.[index]) || 0), manual: Number(stored?.manual) || 0 };
  }

  async overview(): Promise<VisitorOverview> {
    const devices = await this.load();
    const open = devices.filter((entry) => !entry.claimedAt);
    return {
      visitors: open.length,
      byPlatform: { android: open.filter((entry) => entry.platform === 'android').length, ios: open.filter((entry) => entry.platform === 'ios').length },
      joined: devices.filter((entry) => entry.visitor && entry.claimedAt).length,
      settings: await this.settings(),
      stats: await this.stats(),
      stepHours: VISITOR_STEP_HOURS,
    };
  }

  /** The dashboard's message to every visitor's device, now. The automatic steps are not moved by it. */
  async send(text: Partial<VisitorText> & { title: string; body: string }): Promise<PushOutcome & { devices: number }> {
    const wording: VisitorText = { title: clean(text.title, 80), body: clean(text.body, 240), titleEn: clean(text.titleEn, 80), bodyEn: clean(text.bodyEn, 240) };
    if (!wording.title || !wording.body) throw new RequestError('invalid', 'اكتب عنوان الإشعار ونصه');
    const devices = (await this.load()).filter((entry) => !entry.claimedAt);
    const outcome = await this.deps.push.sendRaw(devices.map((entry) => ({ to: entry.token, message: messageOf(wording, entry.lang) })), { visitors: true, manual: true });
    if (outcome.sent) {
      const stats = await this.stats();
      await this.deps.kv.set(STATS_KEY, { ...stats, manual: stats.manual + outcome.sent });
    }
    return { ...outcome, devices: devices.length };
  }

  /** The automatic reminders whose time has come. Each step leaves a device's list whatever happens to it. */
  async run(): Promise<{ sent: number; dropped: number }> {
    const idle = { sent: 0, dropped: 0 };
    if (this.running || !this.deps.enabled()) return idle;
    this.running = true;
    try {
      await this.chain;
      const now = this.now();
      if (quietHour(now)) return idle;
      const settings = await this.settings();
      if (!settings.enabled) return idle;
      const due: { device: VisitorDevice; step: number; late: boolean }[] = [];
      for (const device of await this.load()) {
        if (device.claimedAt || device.step >= VISITOR_STEP_HOURS.length) continue;
        const at = Date.parse(device.createdAt) + (VISITOR_STEP_HOURS[device.step] as number) * 3_600_000;
        if (now < at) continue;
        due.push({ device, step: device.step, late: now - at > LATE_MS });
        if (due.length >= MAX_PER_RUN) break;
      }
      if (!due.length) return idle;
      const sentBy = VISITOR_STEP_HOURS.map(() => 0);
      let dropped = 0;
      for (let step = 0; step < VISITOR_STEP_HOURS.length; step += 1) {
        const items: { to: string; message: PushMessage }[] = [];
        for (const entry of due) {
          if (entry.step !== step) continue;
          // Asked at the moment of sending: a device an account holds meanwhile hears nothing.
          if (entry.late || (await this.deps.push.hasToken(entry.device.token))) dropped += 1;
          else items.push({ to: entry.device.token, message: messageOf(settings.messages[step] as VisitorText, entry.device.lang) });
        }
        if (items.length) sentBy[step] = (await this.deps.push.sendRaw(items, { visitors: true, step: step + 1 })).sent;
      }
      // One try: the step moves on for every device it was due for, sent or not.
      const moved = new Map(due.map((entry) => [entry.device.token, entry.step]));
      await this.mutate((devices) => {
        for (const device of devices) if (moved.get(device.token) === device.step) device.step += 1;
      });
      const sent = sentBy.reduce((total, count) => total + count, 0);
      if (sent) {
        const stats = await this.stats();
        await this.deps.kv.set(STATS_KEY, { ...stats, sent: stats.sent.map((count, index) => count + (sentBy[index] as number)) });
      }
      if (sent || dropped) this.deps.log.info({ sent, dropped }, 'visitor reminders');
      return { sent, dropped };
    } catch (error) {
      this.deps.log.warn({ err: error }, 'visitor reminders run failed');
      return idle;
    } finally {
      this.running = false;
    }
  }
}
