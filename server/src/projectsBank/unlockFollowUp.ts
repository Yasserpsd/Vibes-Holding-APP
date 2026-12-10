import type { FastifyBaseLogger } from 'fastify';

import { RequestError } from '../auth/guard.js';
import type { AppLang } from '../lang.js';
import type { PushMessage, PushOutcome } from '../push/service.js';
import { DAY_MS, riyadhDay } from '../riyadh.js';
import type { KV } from '../store.js';
import { isQuiet } from './follow.js';
import { localizeProject } from './lang.js';
import type { PublicProject } from './types.js';

/**
 * M344 «هل تواصلت مع صاحب المشروع؟» (owner's approved 1.5.0 queue, 2026-12-08): a week after a member unlocks a
 * project of the Projects Bank FROM THE APP, he is asked once whether he reached its founder — yes / not yet / no —
 * so the management reads a real count of the partnerships that started in the app.
 *
 *  - Only an unlock made through this server from the day this file went live is noted (`noteUnlock`, called by
 *    `access.ts` when the Projects Bank says the unlock is NEW). Nothing older is ever asked about: there is no
 *    record of it here, and none is rebuilt from the member's balance.
 *  - One question per unlock, one answer, final. The question is a card in the app (the project page and the home)
 *    plus ONE app notification that opens the project. Never a burst: one such notification per member per Riyadh
 *    day (a second unlock of the same day is asked the day after), nothing between 22:00 and 08:00 Riyadh (the
 *    question itself waits for the morning with its notification).
 *  - The card stays for `OPEN_FOR_MS` after it was asked, then closes unanswered.
 *  - What is kept: the account id, the project id and title, and his tap. Nothing of the founder's contact data or
 *    the deck is read, kept or sent here (CLAUDE.md rule 4): this file sees `PublicProject` only.
 *  - No member reads another member's answer; the dashboard reads totals and the per-project counts.
 */
export const UNLOCK_FOLLOWUP_KEY = 'projectsBank:unlockFollowUp';
/** The question is asked this long after the unlock. */
export const ASK_AFTER_MS = 7 * DAY_MS;
/** The card stays this long after the question was asked. */
export const OPEN_FOR_MS = 30 * DAY_MS;
const MAX_RECORDS = 20_000;
const REPORT_PROJECTS = 100;

export const FOLLOWUP_ANSWERS = ['yes', 'not_yet', 'no'] as const;
export type FollowUpAnswer = (typeof FOLLOWUP_ANSWERS)[number];

type UnlockRecord = {
  /** 0 = the account was deleted since: the answer still counts, nobody owns it. */
  contactId: number;
  projectId: number;
  /** The project's Arabic title on the day of the unlock, for the dashboard (the project may leave the bank). */
  title: string;
  unlockedAt: string;
  /** When the question became his to answer (the card appeared and the notification left); null before it. */
  askedAt: string | null;
  answer: FollowUpAnswer | null;
  answeredAt: string | null;
  /** The project left the bank before the question was due: never asked. */
  dropped?: true;
};

type Doc = { liveAt: string | null; records: UnlockRecord[] };

export type PendingFollowUp = { projectId: number; title: string; askedAt: string };
export type FollowUpRunResult = { held: boolean; asked: number; dropped: number };
export type FollowUpReport = {
  /** The day the count starts: unlocks before it were never noted. */
  liveAt: string | null;
  /** The unlocks noted since, asked or not yet. */
  unlocks: number;
  asked: number;
  yes: number;
  notYet: number;
  no: number;
  /** Asked, not answered, the card still open. */
  waiting: number;
  /** Asked and the card closed without an answer. */
  unanswered: number;
  projects: { projectId: number; title: string; asked: number; yes: number; notYet: number; no: number }[];
};

type ProjectsLike = { all(): PublicProject[]; get(id: number): PublicProject | null };
type PushLike = { sendTo(contactId: number, messageOf: (lang: AppLang) => PushMessage): Promise<PushOutcome> };
type Deps = { kv: KV; log: FastifyBaseLogger; projects: ProjectsLike; push: PushLike };

const QUESTION: Record<AppLang, string> = { ar: 'هل تواصلت مع صاحب المشروع؟', en: 'Did you reach the project owner?' };
const NUDGE: Record<AppLang, string> = { ar: 'إجابتك بنقرة واحدة تساعدنا على تطوير بنك المشاريع.', en: 'Your one-tap answer helps us improve the Projects Bank.' };

/** The one notification of a question: the project's public name and the question. Nothing else of the project rides along. */
export function followUpPush(project: PublicProject, lang: AppLang): PushMessage {
  return {
    title: QUESTION[lang],
    body: [localizeProject(project, lang).title, NUDGE[lang]].join('\n'),
    // `type: project` is the Projects Bank kind of the notification preferences (push/kinds.ts): a member who
    // silenced that kind is not notified, and still finds the card in the app.
    data: { type: 'project', reason: 'unlock-followup', projectId: String(project.id), screen: `/project/${project.id}` },
  };
}

export class UnlockFollowUpService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  private async load(): Promise<Doc> {
    const stored = await this.deps.kv.get<Partial<Doc>>(UNLOCK_FOLLOWUP_KEY);
    return { liveAt: stored?.liveAt ?? null, records: stored?.records ?? [] };
  }

  /** One writer at a time over the document. */
  private mutate<T>(change: (doc: Doc) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const doc = await this.load();
      const result = change(doc);
      await this.deps.kv.set(UNLOCK_FOLLOWUP_KEY, { liveAt: doc.liveAt, records: doc.records.slice(-MAX_RECORDS) });
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Stamps the day the count starts (shown in the dashboard beside the totals). */
  async start(now = Date.now()): Promise<void> {
    if ((await this.load()).liveAt) return;
    await this.mutate((doc) => {
      doc.liveAt ??= new Date(now).toISOString();
    });
  }

  /** A NEW unlock made from the app. Never throws: the unlock itself must not fail over this note. */
  async noteUnlock(contactId: number, projectId: number, now = Date.now()): Promise<void> {
    try {
      const title = this.deps.projects.get(projectId)?.title ?? '';
      await this.mutate((doc) => {
        doc.liveAt ??= new Date(now).toISOString();
        if (doc.records.some((record) => record.contactId === contactId && record.projectId === projectId)) return;
        doc.records.push({ contactId, projectId, title, unlockedAt: new Date(now).toISOString(), askedAt: null, answer: null, answeredAt: null });
      });
    } catch (error) {
      this.deps.log.warn({ err: error, project: projectId }, 'unlock follow-up: unlock not noted');
    }
  }

  private open(record: UnlockRecord, now: number): boolean {
    return Boolean(record.askedAt) && record.answer === null && now - Date.parse(record.askedAt as string) < OPEN_FOR_MS;
  }

  /** The questions that wait for this member's tap, newest first. A project that left the bank shows no card. */
  async pending(contactId: number, lang: AppLang, now = Date.now()): Promise<PendingFollowUp[]> {
    const mine = (await this.load()).records.filter((record) => record.contactId === contactId && this.open(record, now));
    return mine
      .flatMap((record) => {
        const project = this.deps.projects.get(record.projectId);
        return project ? [{ projectId: record.projectId, title: localizeProject(project, lang).title, askedAt: record.askedAt as string }] : [];
      })
      .sort((a, b) => b.askedAt.localeCompare(a.askedAt));
  }

  /** His tap. One answer per unlock: a second tap changes nothing and reads back the first. */
  async answer(contactId: number, projectId: number, answer: FollowUpAnswer, now = Date.now()): Promise<FollowUpAnswer> {
    return this.mutate((doc) => {
      const record = doc.records.find((entry) => entry.contactId === contactId && entry.projectId === projectId);
      if (record?.answer) return record.answer;
      if (!record || !this.open(record, now)) throw new RequestError('not_found', 'لا يوجد سؤال مفتوح لك عن هذا الموضوع', 404);
      record.answer = answer;
      record.answeredAt = new Date(now).toISOString();
      return answer;
    });
  }

  /** The scheduled tick: the questions that came due are opened and their one notification leaves. Never throws. */
  run(now = Date.now()): Promise<FollowUpRunResult | null> {
    return this.doRun(now).catch((error: unknown) => {
      this.deps.log.error({ err: error }, 'unlock follow-up run failed');
      return null;
    });
  }

  private async doRun(now: number): Promise<FollowUpRunResult | null> {
    // Night in Riyadh: the question and its notification wait for the morning together.
    if (isQuiet(now)) return { held: true, asked: 0, dropped: 0 };
    // A feed that has not loaded yet is not «every project removed».
    if (!this.deps.projects.all().length) return null;
    const isDue = (record: UnlockRecord): boolean => !record.askedAt && !record.answer && !record.dropped && record.contactId > 0 && now - Date.parse(record.unlockedAt) >= ASK_AFTER_MS;
    // A quiet tick (nothing due) writes nothing.
    if (!(await this.load()).records.some(isDue)) return { held: false, asked: 0, dropped: 0 };

    const today = riyadhDay(now);
    const at = new Date(now).toISOString();
    // The marks are saved before the sends: a crash mid-way means a missed notification, never a second one.
    const outcome = await this.mutate((doc) => {
      const askedToday = new Set(doc.records.filter((record) => record.askedAt && riyadhDay(Date.parse(record.askedAt)) === today).map((record) => record.contactId));
      const picks: { contactId: number; project: PublicProject }[] = [];
      let dropped = 0;
      for (const record of [...doc.records].filter(isDue).sort((a, b) => a.unlockedAt.localeCompare(b.unlockedAt))) {
        const project = this.deps.projects.get(record.projectId);
        if (!project) {
          record.dropped = true;
          dropped += 1;
          continue;
        }
        // One question a day per member: his other unlock of the same week is asked tomorrow.
        if (askedToday.has(record.contactId)) continue;
        askedToday.add(record.contactId);
        record.askedAt = at;
        picks.push({ contactId: record.contactId, project });
      }
      return { picks, dropped };
    });

    let asked = 0;
    for (const { contactId, project } of outcome.picks) {
      asked += 1;
      try {
        await this.deps.push.sendTo(contactId, (lang) => followUpPush(project, lang));
      } catch (error) {
        this.deps.log.warn({ err: error, project: project.id }, 'unlock follow-up notification failed');
      }
    }
    if (asked || outcome.dropped) this.deps.log.info({ asked, dropped: outcome.dropped }, 'unlock follow-up run');
    return { held: false, asked, dropped: outcome.dropped };
  }

  /** An account that was deleted: its open questions go; an answer it gave stays in the totals under no account. */
  async forgetContact(contactId: number): Promise<void> {
    if (!(await this.load()).records.some((record) => record.contactId === contactId)) return;
    await this.mutate((doc) => {
      doc.records = doc.records.filter((record) => record.contactId !== contactId || record.answer !== null);
      for (const record of doc.records) if (record.contactId === contactId) record.contactId = 0;
    });
  }

  /** The dashboard: totals since the first day, and the count per project. No account is named. */
  async report(now = Date.now()): Promise<FollowUpReport> {
    const doc = await this.load();
    const asked = doc.records.filter((record) => record.askedAt);
    const count = (rows: UnlockRecord[], answer: FollowUpAnswer): number => rows.filter((record) => record.answer === answer).length;
    const byProject = new Map<number, UnlockRecord[]>();
    for (const record of asked) byProject.set(record.projectId, [...(byProject.get(record.projectId) ?? []), record]);
    const projects = [...byProject.entries()]
      .map(([projectId, rows]) => ({
        projectId,
        title: this.deps.projects.get(projectId)?.title ?? rows.find((record) => record.title)?.title ?? '',
        asked: rows.length,
        yes: count(rows, 'yes'),
        notYet: count(rows, 'not_yet'),
        no: count(rows, 'no'),
      }))
      .sort((a, b) => b.yes - a.yes || b.asked - a.asked || a.projectId - b.projectId)
      .slice(0, REPORT_PROJECTS);
    const waiting = asked.filter((record) => this.open(record, now)).length;
    const answered = asked.filter((record) => record.answer !== null).length;
    return {
      liveAt: doc.liveAt,
      unlocks: doc.records.length,
      asked: asked.length,
      yes: count(asked, 'yes'),
      notYet: count(asked, 'not_yet'),
      no: count(asked, 'no'),
      waiting,
      unanswered: asked.length - answered - waiting,
      projects,
    };
  }
}
