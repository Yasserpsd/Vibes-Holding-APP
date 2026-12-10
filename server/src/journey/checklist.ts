import type { AgendaService } from '../agenda/service.js';
import type { Me } from '../auth/service.js';
import type { SessionRecord } from '../auth/sessions.js';
import type { InterestsService } from '../interests/service.js';
import type { AppLang } from '../lang.js';
import { profileComplete } from '../profiles/gate.js';
import { DAY_MS } from '../riyadh.js';
import type { KV } from '../store.js';
import type { WorkshopsService } from '../workshops/service.js';
import { JOURNEY_CHROME, pick, STEP_ICONS, STEP_KEYS, STEP_ROUTES, type JourneyConfigStore, type StepKey } from './config.js';

/**
 * M341 «أكمل تجربتك في النادي»: a short steps card on the home of a PAID member (owner, 2026-12-08: «للأعضاء المدفوعين
 * فقط» — the M337 meaning: a running annual membership he paid for; honorary and Success Partners memberships are not
 * it). Every step is ticked HERE from a real fact — the profile fields, the saved interests, a booking, a message to
 * the advisor — never from a flag the app sends. The card leaves when every step is done, when the member hides it,
 * or `days` after the server first saw him as a paid member with the feature on.
 */
export const CHECKLIST_KEY = 'journey:checklist';

type MemberState = {
  /** The first time the server saw this account as a paid member with the feature on: the window counts from here. */
  since: string;
  dismissedAt?: string;
  /** A message of his reached the advisor (the route's own success, or his history at the hub). */
  advisorAt?: string;
  /** The steps that were done at his last look — the dashboard's numbers read this, nothing is decided from it. */
  done?: StepKey[];
};

type Doc = { byContact: Record<string, MemberState> };

export type ChecklistView = {
  title: string;
  subtitle: string;
  progress: string;
  hide: string;
  done: number;
  total: number;
  steps: { key: StepKey; title: string; hint: string; icon: string; route: string; done: boolean }[];
};

export type ChecklistStats = { seen: number; open: number; completed: number; dismissed: number; steps: Record<StepKey, number> };

type Deps = {
  kv: KV;
  config: JourneyConfigStore;
  interests: InterestsService;
  agenda: AgendaService;
  workshops?: WorkshopsService;
  /** His conversation at the hub holds a message of his own (asked once, then remembered). */
  advisorHistory?: (session: SessionRecord) => Promise<boolean>;
  now?: () => number;
};

/** M337: a running membership the member paid for. */
export const isPaidMember = (me: Pick<Me, 'membership'>): boolean => me.membership.status === 'active' && me.membership.kind === 'annual';

/** A hub that could not answer about his history is asked again after this long, not on every home refresh. */
const HISTORY_RETRY_MS = 10 * 60_000;

export class ChecklistService {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly historyAsked = new Map<number, number>();

  constructor(private readonly deps: Deps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private async load(): Promise<Doc> {
    return { byContact: (await this.deps.kv.get<Partial<Doc>>(CHECKLIST_KEY))?.byContact ?? {} };
  }

  private mutate<T>(change: (doc: Doc) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const doc = await this.load();
      const result = change(doc);
      await this.deps.kv.set(CHECKLIST_KEY, doc);
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** A confirmed seat at an event or a workshop, past or coming. A cancelled one, or a place in a waiting line, is not it. */
  private async hasBooking(contactId: number): Promise<boolean> {
    const rows = await this.deps.agenda.mineRegistrations(contactId, this.now());
    if (rows.some((row) => !row.waiting && row.registration.paid && !('cancelledAt' in row.registration && row.registration.cancelledAt))) return true;
    const workshops = (await this.deps.workshops?.mine(contactId)) ?? [];
    return workshops.some((entry) => entry.status !== 'cancelled' && entry.status !== 'rejected');
  }

  private async usedAdvisor(session: SessionRecord, state: MemberState): Promise<boolean> {
    if (state.advisorAt) return true;
    if (!this.deps.advisorHistory) return false;
    const asked = this.historyAsked.get(session.contactId) ?? 0;
    if (this.now() - asked < HISTORY_RETRY_MS) return false;
    this.historyAsked.set(session.contactId, this.now());
    try {
      return await this.deps.advisorHistory(session);
    } catch {
      return false;
    }
  }

  /** The card for this member right now, or null when there is nothing to show him. */
  async view(me: Me, session: SessionRecord, lang: AppLang): Promise<ChecklistView | null> {
    const config = (await this.deps.config.load()).checklist;
    if (!config.enabled || !isPaidMember(me)) return null;
    const steps = config.steps.filter((step) => step.on);
    if (!steps.length) return null;
    const now = this.now();
    const stored = (await this.load()).byContact[String(me.id)];
    if (stored?.dismissedAt) return null;
    if (stored && now - Date.parse(stored.since) > config.days * DAY_MS) return null;
    const state: MemberState = stored ?? { since: new Date(now).toISOString() };

    const wanted = new Set(steps.map((step) => step.key));
    const [interests, booking, advisor] = await Promise.all([
      // Picked once is picked: the saved prefs of «اهتماماتي», or the interests the hub keeps from sign-up / the gate.
      wanted.has('interests') ? me.hubInterests === true || this.deps.interests.mine(me.id).then((prefs) => prefs !== null) : false,
      wanted.has('booking') ? this.hasBooking(me.id) : false,
      wanted.has('advisor') ? this.usedAdvisor(session, state) : false,
    ]);
    const facts: Record<StepKey, boolean> = { profile: profileComplete(me), interests, booking, advisor };
    const done = STEP_KEYS.filter((key) => wanted.has(key) && facts[key]);

    const advisorNew = advisor && !state.advisorAt;
    if (!stored || advisorNew || done.join() !== (stored.done ?? []).join()) {
      await this.mutate((doc) => {
        const mine = doc.byContact[String(me.id)] ?? { since: state.since };
        if (advisorNew && !mine.advisorAt) mine.advisorAt = new Date(now).toISOString();
        mine.done = done;
        doc.byContact[String(me.id)] = mine;
      });
    }
    if (done.length === steps.length) return null;

    return {
      title: pick(config.title, lang),
      subtitle: pick(config.subtitle, lang),
      progress: pick(JOURNEY_CHROME.progress, lang).replace('{done}', String(done.length)).replace('{total}', String(steps.length)),
      hide: pick(JOURNEY_CHROME.hide, lang),
      done: done.length,
      total: steps.length,
      steps: steps.map((step) => ({ key: step.key, title: pick(step.title, lang), hint: pick(step.hint, lang), icon: STEP_ICONS[step.key], route: STEP_ROUTES[step.key], done: facts[step.key] })),
    };
  }

  /** «إخفاء»: the card never returns for this account. Only an account that could see it leaves a mark. */
  async dismiss(me: Me): Promise<void> {
    if (!isPaidMember(me)) return;
    const at = new Date(this.now()).toISOString();
    await this.mutate((doc) => {
      const mine = doc.byContact[String(me.id)] ?? { since: at };
      mine.dismissedAt ??= at;
      doc.byContact[String(me.id)] = mine;
    });
  }

  /** The advisor's send route answered this account with success: the «جرّب المستشار» fact, noted once. */
  async advisorUsed(contactId: number): Promise<void> {
    const mine = (await this.load()).byContact[String(contactId)];
    // An account the card never showed to has no row to mark: its history at the hub answers when the card first shows.
    if (!mine || mine.advisorAt) return;
    const at = new Date(this.now()).toISOString();
    await this.mutate((doc) => {
      const row = doc.byContact[String(contactId)];
      if (row && !row.advisorAt) row.advisorAt = at;
    });
  }

  /** The dashboard's numbers: who was shown the card, who finished, who hid it, and how many did each step. */
  async stats(): Promise<ChecklistStats> {
    const config = (await this.deps.config.load()).checklist;
    const on = config.steps.filter((step) => step.on).map((step) => step.key);
    const rows = Object.values((await this.load()).byContact);
    const steps: Record<StepKey, number> = { profile: 0, interests: 0, booking: 0, advisor: 0 };
    let completed = 0;
    let dismissed = 0;
    for (const row of rows) {
      const done = new Set(row.done ?? []);
      for (const key of STEP_KEYS) if (done.has(key)) steps[key] += 1;
      const finished = on.length > 0 && on.every((key) => done.has(key));
      if (finished) completed += 1;
      else if (row.dismissedAt) dismissed += 1;
    }
    return { seen: rows.length, open: rows.length - completed - dismissed, completed, dismissed, steps };
  }
}
