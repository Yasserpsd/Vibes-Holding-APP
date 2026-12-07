import { createHash } from 'node:crypto';

import type { FastifyBaseLogger } from 'fastify';

import { RequestError } from '../auth/guard.js';
import { INTERESTS_KEY, type InterestPrefs } from '../interests/service.js';
import { matchesInterests } from '../interests/types.js';
import type { AppLang } from '../lang.js';
import type { PushMessage, PushOutcome } from '../push/service.js';
import { DAY_MS, riyadhDay, riyadhHour } from '../riyadh.js';
import type { KV } from '../store.js';
import { localizeProject } from './lang.js';
import { normalizeForSearch } from './text.js';
import type { PublicProject } from './types.js';

/**
 * M298 «متابعة مشروع + تنبيه حسب الاهتمامات» (owner's approved queue, 2026-11-29).
 *
 * 1. A signed-in account follows projects of the Projects Bank (kv, per account). Following unlocks nothing
 *    (CLAUDE.md rule 4): this file reads `PublicProject` only, which never carries founder contact or the deck.
 * 2. `run()` compares the feed with what it saw last time. A followed project that really changed — a stage the
 *    SITE declares, becoming golden, a pitch deck appearing, a material rewrite of its text — earns its followers
 *    ONE app notification that opens the project page. Never a burst: the first run only records the feed; one
 *    alert per project per member per Riyadh day (a later change waits for the next day); nothing between 22:00
 *    and 08:00 Riyadh (held, sent after 08:00); a change older than two days is dropped, never sent late.
 * 3. A project that ENTERED the feed after the first run is «new» for a week. `beginSlot()` lets the scheduled
 *    12:00 project push (every 3 days since M333) (`daily.ts`) give a member whose saved interests match such a project THAT
 *    project instead of the day's pick — the same single push, no extra send; each new project once per member.
 */
export const FOLLOWS_KEY = 'projectsBank:follows';
export const FOLLOW_STATE_KEY = 'projectsBank:followState';

/** How many projects one account follows at most. */
export const MAX_FOLLOWS = 50;
/** No follow alert leaves between these Riyadh hours (22:00 → 08:00). */
export const QUIET_FROM = 22;
export const QUIET_UNTIL = 8;
/** A text edit counts as material when the title changed or the description grew or shrank by this many letters. */
const EDIT_MIN_CHARS = 40;
/** A change nobody could be told about within this time is dropped. */
const PENDING_MAX_MS = 2 * DAY_MS;
/** How long a project that entered the feed stays «new» for the interest match. */
const FRESH_MS = 7 * DAY_MS;
const FRESH_MAX = 60;

export const FOLLOW_CHANGES = ['stage', 'golden', 'deck', 'edit'] as const;
export type FollowChange = (typeof FOLLOW_CHANGES)[number];

type Follow = { id: number; at: string };
type FollowsDoc = { byContact: Record<string, Follow[]> };

/** What the last run saw of one project: only the fields a change is judged on. */
type Mark = { /** The last stage the SITE declared (never the adviser's estimate). */ stage: string | null; declared: boolean; golden: boolean; deck: boolean; title: string; hash: string; size: number };
type Pending = { projectId: number; kinds: FollowChange[]; at: string; done: number[] };
type State = {
  /** null until the first run recorded the feed. */
  marks: Record<string, Mark> | null;
  pending: Pending[];
  /** `contactId:projectId` → the Riyadh day of the last alert. */
  alerted: Record<string, string>;
  /** Projects that entered the feed after the first run, oldest first. */
  fresh: { id: number; at: string }[];
  /** The new projects each account was already given in a scheduled push. */
  offered: Record<string, number[]>;
  /** The choices of the slot being sent, so a retried slot repeats them. */
  slot: { key: string; byContact: Record<string, number> } | null;
};

export type FollowRunResult = { firstRun: boolean; changed: number; fresh: number; alerts: number; held: boolean };
/** One scheduled push's personal choices: `pick` is called per device, `done` saves what was given. */
export type SlotPicks = { pick(contactId: number): PublicProject | null; done(): Promise<void> };

type ProjectsLike = { all(): PublicProject[]; get(id: number): PublicProject | null };
type PushLike = { sendTo(contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<PushOutcome> };
type Deps = { kv: KV; log: FastifyBaseLogger; projects: ProjectsLike; push: PushLike };

const emptyState = (): State => ({ marks: null, pending: [], alerted: {}, fresh: [], offered: {}, slot: null });

const ALERT_TITLE: Record<AppLang, string> = { ar: 'تحديث في مشروع تتابعه', en: 'An update on a project you follow' };
const CHANGE_LINE: Record<Exclude<FollowChange, 'stage'>, Record<AppLang, string>> = {
  golden: { ar: 'أصبح من المشاريع الذهبية.', en: 'It is now a golden project.' },
  deck: { ar: 'أُضيف عرض تقديمي إلى صفحة المشروع.', en: 'A pitch deck was added to the project page.' },
  edit: { ar: 'حُدِّث وصف المشروع.', en: 'The project description was updated.' },
};

function markOf(project: PublicProject, before?: Mark): Mark {
  // A stage the adviser only estimated from the description moves with every rewrite: it is never announced, and a
  // feed that drops the site's stage for one reading does not make the same stage «new» when it comes back.
  const declared = Boolean(project.stage && !project.stage.estimated);
  const text = normalizeForSearch(`${project.title} ${project.details ?? project.excerpt ?? ''}`);
  return {
    stage: declared ? (project.stage?.slug ?? null) : (before?.stage ?? null),
    declared,
    golden: project.isGolden,
    deck: project.hasPitchDeck,
    title: normalizeForSearch(project.title),
    hash: createHash('sha1').update(text).digest('hex').slice(0, 16),
    size: text.length,
  };
}

/** What changed between two readings of one project, most important first. */
export function changesOf(before: Mark, after: Mark): FollowChange[] {
  const out: FollowChange[] = [];
  if (after.declared && after.stage && after.stage !== before.stage) out.push('stage');
  if (after.golden && !before.golden) out.push('golden');
  if (after.deck && !before.deck) out.push('deck');
  if (materialEdit(before, after)) out.push('edit');
  return out;
}

function materialEdit(before: Mark, after: Mark): boolean {
  return after.hash !== before.hash && (after.title !== before.title || Math.abs(after.size - before.size) >= EDIT_MIN_CHARS);
}

export function isQuiet(now: number): boolean {
  const hour = riyadhHour(now);
  return hour >= QUIET_FROM || hour < QUIET_UNTIL;
}

/** The alert of one language: the project's public name and what changed. Nothing else of the project rides along. */
export function followAlert(project: PublicProject, kinds: FollowChange[], lang: AppLang): PushMessage {
  const shown = localizeProject(project, lang);
  const lines = FOLLOW_CHANGES.filter((kind) => kinds.includes(kind)).flatMap((kind) => {
    if (kind !== 'stage') return [CHANGE_LINE[kind][lang]];
    // A held alert names the stage the project shows at the moment it is sent; no stage any more = no stage line.
    const stage = shown.stage?.name;
    return stage ? [lang === 'en' ? `It moved to the stage: ${stage}.` : `انتقل إلى مرحلة: ${stage}.`] : [];
  });
  return {
    title: ALERT_TITLE[lang],
    body: [shown.title, ...lines].join('\n'),
    // `type: project` is the Projects Bank kind of the notification preferences (push/kinds.ts): one switch covers both.
    data: { type: 'project', reason: 'follow', projectId: String(project.id), screen: `/project/${project.id}` },
  };
}

export class ProjectFollowService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  /** One writer at a time over the two documents (follows, state). */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async follows(): Promise<FollowsDoc> {
    return (await this.deps.kv.get<FollowsDoc>(FOLLOWS_KEY)) ?? { byContact: {} };
  }

  private async state(): Promise<State> {
    return { ...emptyState(), ...((await this.deps.kv.get<Partial<State>>(FOLLOW_STATE_KEY)) ?? {}) };
  }

  /** The ids this account follows, newest first. */
  async mine(contactId: number): Promise<number[]> {
    const rows = (await this.follows()).byContact[String(contactId)] ?? [];
    return rows.map((row) => row.id).reverse();
  }

  follow(contactId: number, projectId: number, now = Date.now()): Promise<number[]> {
    return this.serial(async () => {
      if (!this.deps.projects.get(projectId)) throw new RequestError('not_found', 'المشروع غير موجود', 404);
      const doc = await this.follows();
      const rows = doc.byContact[String(contactId)] ?? [];
      if (!rows.some((row) => row.id === projectId)) {
        if (rows.length >= MAX_FOLLOWS) throw new RequestError('follow_limit', `يمكنك متابعة ${MAX_FOLLOWS} مشروعًا كحد أقصى. ألغِ متابعة مشروع لتتابع غيره.`, 409);
        doc.byContact[String(contactId)] = [...rows, { id: projectId, at: new Date(now).toISOString() }];
        await this.deps.kv.set(FOLLOWS_KEY, doc);
      }
      return (doc.byContact[String(contactId)] ?? []).map((row) => row.id).reverse();
    });
  }

  unfollow(contactId: number, projectId: number): Promise<number[]> {
    return this.serial(async () => {
      const doc = await this.follows();
      const rows = doc.byContact[String(contactId)] ?? [];
      const kept = rows.filter((row) => row.id !== projectId);
      if (kept.length !== rows.length) {
        if (kept.length) doc.byContact[String(contactId)] = kept;
        else delete doc.byContact[String(contactId)];
        await this.deps.kv.set(FOLLOWS_KEY, doc);
      }
      return kept.map((row) => row.id).reverse();
    });
  }

  /** An account that was deleted: its follows and its alert marks go. */
  forgetContact(contactId: number): Promise<void> {
    return this.serial(async () => {
      const doc = await this.follows();
      if (doc.byContact[String(contactId)]) {
        delete doc.byContact[String(contactId)];
        await this.deps.kv.set(FOLLOWS_KEY, doc);
      }
      const state = await this.state();
      const prefix = `${contactId}:`;
      for (const key of Object.keys(state.alerted)) if (key.startsWith(prefix)) delete state.alerted[key];
      delete state.offered[String(contactId)];
      if (state.slot) delete state.slot.byContact[String(contactId)];
      for (const entry of state.pending) entry.done = entry.done.filter((id) => id !== contactId);
      await this.deps.kv.set(FOLLOW_STATE_KEY, state);
    });
  }

  /** How many accounts follow each project (read-only figures; no account is named). */
  async counts(): Promise<Record<number, number>> {
    const out: Record<number, number> = {};
    for (const rows of Object.values((await this.follows()).byContact)) for (const row of rows) out[row.id] = (out[row.id] ?? 0) + 1;
    return out;
  }

  /** The scheduled tick: read the feed against the last reading, then tell the followers what is due. Never throws. */
  run(now = Date.now()): Promise<FollowRunResult | null> {
    return this.serial(() => this.doRun(now)).catch((error: unknown) => {
      this.deps.log.error({ err: error }, 'project follow run failed');
      return null;
    });
  }

  private async doRun(now: number): Promise<FollowRunResult | null> {
    const projects = this.deps.projects.all();
    // A feed that has not loaded yet is not «every project removed»: nothing is recorded from it.
    if (!projects.length) return null;
    const state = await this.state();
    // A quiet run (nothing changed, nothing due) writes nothing.
    const asRead = JSON.stringify(state);
    const at = new Date(now).toISOString();

    if (!state.marks) {
      // First run: everything already in the bank counts as seen. No alert, no «new» project.
      state.marks = Object.fromEntries(projects.map((project) => [String(project.id), markOf(project)]));
      await this.deps.kv.set(FOLLOW_STATE_KEY, state);
      return { firstRun: true, changed: 0, fresh: 0, alerts: 0, held: false };
    }

    const follows = await this.follows();
    const followers = new Map<number, { contactId: number; at: number }[]>();
    for (const [contactId, rows] of Object.entries(follows.byContact)) {
      for (const row of rows) followers.set(row.id, [...(followers.get(row.id) ?? []), { contactId: Number(contactId), at: Date.parse(row.at) }]);
    }

    let changed = 0;
    let fresh = 0;
    for (const project of projects) {
      const key = String(project.id);
      const before = state.marks[key];
      const after = markOf(project, before);
      if (!before) {
        state.marks[key] = after;
        state.fresh = [...state.fresh, { id: project.id, at }].slice(-FRESH_MAX);
        fresh += 1;
        continue;
      }
      const kinds = changesOf(before, after);
      // A small wording fix keeps the old reading of the text, so a run of small fixes adds up to a material one.
      state.marks[key] = materialEdit(before, after) ? after : { ...after, title: before.title, hash: before.hash, size: before.size };
      if (!kinds.length) continue;
      changed += 1;
      // A change of a project nobody follows is told to nobody, also not to someone who follows it later.
      if (followers.has(project.id)) state.pending.push({ projectId: project.id, kinds, at, done: [] });
    }

    // Housekeeping: what is too old to be news leaves.
    state.pending = state.pending.filter((entry) => now - Date.parse(entry.at) < PENDING_MAX_MS);
    state.fresh = state.fresh.filter((entry) => now - Date.parse(entry.at) < FRESH_MS);
    const stillFresh = new Set(state.fresh.map((entry) => entry.id));
    for (const [contactId, ids] of Object.entries(state.offered)) {
      const kept = ids.filter((id) => stillFresh.has(id));
      if (kept.length) state.offered[contactId] = kept;
      else delete state.offered[contactId];
    }
    const today = riyadhDay(now);
    const yesterday = riyadhDay(now - DAY_MS);
    for (const [key, day] of Object.entries(state.alerted)) if (day !== today && day !== yesterday) delete state.alerted[key];

    const held = isQuiet(now);
    let alerts = 0;
    if (!held && state.pending.length) {
      const due = new Map<number, Pending[]>();
      for (const entry of state.pending) due.set(entry.projectId, [...(due.get(entry.projectId) ?? []), entry]);
      for (const [projectId, entries] of due) {
        const project = this.deps.projects.get(projectId);
        if (!project) continue;
        const recipients: { contactId: number; kinds: FollowChange[] }[] = [];
        for (const follower of followers.get(projectId) ?? []) {
          // Only what changed AFTER he followed, and what he was not told yet.
          const mine = entries.filter((entry) => !entry.done.includes(follower.contactId) && Date.parse(entry.at) >= follower.at);
          if (!mine.length) continue;
          const capKey = `${follower.contactId}:${projectId}`;
          // One alert per project per member per day: today's second change waits for tomorrow.
          if (state.alerted[capKey] === today) continue;
          state.alerted[capKey] = today;
          for (const entry of mine) entry.done.push(follower.contactId);
          recipients.push({ contactId: follower.contactId, kinds: FOLLOW_CHANGES.filter((kind) => mine.some((entry) => entry.kinds.includes(kind))) });
        }
        if (!recipients.length) continue;
        // The marks are saved before the sends: a crash mid-way means a missed alert, never a second one.
        await this.deps.kv.set(FOLLOW_STATE_KEY, state);
        for (const { contactId, kinds } of recipients) {
          try {
            await this.deps.push.sendTo(contactId, (lang) => followAlert(project, kinds, lang));
            alerts += 1;
          } catch (error) {
            this.deps.log.warn({ err: error, project: projectId }, 'project follow alert failed');
          }
        }
      }
      // An entry every follower of its time has heard is finished.
      state.pending = state.pending.filter((entry) => (followers.get(entry.projectId) ?? []).some((follower) => Date.parse(entry.at) >= follower.at && !entry.done.includes(follower.contactId)));
    }

    if (JSON.stringify(state) !== asRead) await this.deps.kv.set(FOLLOW_STATE_KEY, state);
    if (changed || fresh || alerts) this.deps.log.info({ changed, fresh, alerts, held }, 'project follow run');
    return { firstRun: false, changed, fresh, alerts, held };
  }

  /**
   * The personal side of ONE scheduled project push (`slotKey` = `YYYY-MM-DD#HH`). `pick` answers, per account, the
   * new project that matches his saved interests (the oldest he was not given yet, never one he already follows),
   * or null = the day's project like everyone else. Devices of one account get the same answer, a retried slot too.
   */
  async beginSlot(slotKey: string, now = Date.now()): Promise<SlotPicks> {
    const state = await this.state();
    const fresh = state.fresh.filter((entry) => now - Date.parse(entry.at) < FRESH_MS);
    const repeat = state.slot?.key === slotKey ? state.slot.byContact : {};
    if (!fresh.length && !Object.keys(repeat).length) return { pick: () => null, done: async () => undefined };

    const interests = (await this.deps.kv.get<{ byContact: Record<string, InterestPrefs> }>(INTERESTS_KEY))?.byContact ?? {};
    const follows = (await this.follows()).byContact;
    const chosen = new Map<number, number | null>();
    const pick = (contactId: number): PublicProject | null => {
      const key = String(contactId);
      if (!chosen.has(contactId)) {
        let id: number | null = repeat[key] ?? null;
        const keys = interests[key]?.keys ?? [];
        if (id === null && keys.length) {
          const given = new Set(state.offered[key] ?? []);
          const followed = new Set((follows[key] ?? []).map((row) => row.id));
          for (const entry of fresh) {
            if (given.has(entry.id) || followed.has(entry.id)) continue;
            const project = this.deps.projects.get(entry.id);
            if (project && matchesInterests(keys, `${project.sector?.name ?? ''} ${project.title}`)) {
              id = project.id;
              break;
            }
          }
        }
        chosen.set(contactId, id);
      }
      const id = chosen.get(contactId) ?? null;
      return id === null ? null : this.deps.projects.get(id);
    };
    const done = (): Promise<void> =>
      this.serial(async () => {
        const picks = [...chosen].filter((entry): entry is [number, number] => entry[1] !== null);
        if (!picks.length) return;
        const latest = await this.state();
        const byContact: Record<string, number> = latest.slot?.key === slotKey ? { ...latest.slot.byContact } : {};
        for (const [contactId, id] of picks) {
          byContact[String(contactId)] = id;
          const given = latest.offered[String(contactId)] ?? [];
          if (!given.includes(id)) latest.offered[String(contactId)] = [...given, id];
        }
        latest.slot = { key: slotKey, byContact };
        await this.deps.kv.set(FOLLOW_STATE_KEY, latest);
      });
    return { pick, done };
  }
}
