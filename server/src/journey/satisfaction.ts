import { AGENDA_FEEDBACK_KEY, eventDays, type AgendaService } from '../agenda/service.js';
import { RequestError } from '../auth/guard.js';
import type { Me } from '../auth/service.js';
import type { AppLang } from '../lang.js';
import type { RequestKind } from '../requests/model.js';
import type { RequestsService } from '../requests/service.js';
import { DAY_MS, riyadhDay, riyadhDayStart } from '../riyadh.js';
import type { KV } from '../store.js';
import { JOURNEY_CHROME, pick, type JourneyConfigStore } from './config.js';

/**
 * M341 «كيف كانت تجربتك؟»: ONE question per subject, in the app only — no push, no WhatsApp, no mail. A subject is a
 * meetup the member held a confirmed seat for once its last day has passed, or a request of his that the management
 * closed as done (a service request, a form request, the printed card; HQ visits and payments are not asked about).
 * The answer is a tap out of 5 with an optional short note, kept per member and per subject for the management only:
 * no member ever reads another member's answer, and nothing here says who attended what.
 *
 * In the 1.5.0 app this REPLACES M301's «راضٍ / غير راضٍ» on the event page; M301 itself stays for the older builds, and
 * an answer on either side closes the other. Only subjects that end AFTER the feature first ran are asked about (no
 * backlog of old meetups), for `days` after they ended, and a dismissal is final.
 */
export const SATISFACTION_KEY = 'journey:satisfaction';
const MAX_RECORDS = 20_000;
export const NOTE_MAX = 300;
/** A score at or under this is listed for a follow-up call. */
export const LOW_SCORE = 3;
/** The requests whose «تم» is a finished service. */
const SERVICE_KINDS: readonly RequestKind[] = ['service', 'form', 'card'];

export type SubjectKind = 'meetup' | 'service';

type SatisfactionRecord = {
  subject: string;
  kind: SubjectKind;
  /** What the dashboard averages over: the event, or the service by its kind and title. */
  group: string;
  title: string;
  contactId: number;
  name: string;
  phone: string;
  /** null = he closed the question without answering. */
  score: number | null;
  note: string;
  at: string;
};

type Doc = { liveAt: string | null; records: SatisfactionRecord[] };

type Candidate = { subject: string; kind: SubjectKind; group: string; title: string; titleEn: string; endedAt: number };

export type PendingQuestion = { subject: string; kind: SubjectKind; kindLabel: string; title: string };
export type PendingView = {
  /** False when the dashboard switched the question off: the 1.5.0 app then keeps M301's own question on the event page. */
  enabled: boolean;
  question: string; noteHint: string; send: string; skip: string; thanks: string; noteMax: number;
  items: PendingQuestion[];
};
export type AnswerView = { score: number; note: string; thanks: string; storeReview: boolean };

export type SatisfactionReport = {
  liveAt: string | null;
  total: number;
  average: number | null;
  dismissed: number;
  scores: number[];
  groups: { group: string; kind: SubjectKind; title: string; count: number; average: number; low: number; lastAt: string }[];
  low: { subject: string; kind: SubjectKind; title: string; contactId: number; name: string; phone: string; score: number; note: string; at: string }[];
};

type Deps = { kv: KV; config: JourneyConfigStore; agenda: AgendaService; requests: RequestsService; now?: () => number };

const hasArabic = (text: string): boolean => /[؀-ۿ]/.test(text);
const average = (scores: number[]): number => Math.round((scores.reduce((sum, score) => sum + score, 0) / scores.length) * 10) / 10;

export class SatisfactionService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private async load(): Promise<Doc> {
    const stored = await this.deps.kv.get<Partial<Doc>>(SATISFACTION_KEY);
    return { liveAt: stored?.liveAt ?? null, records: stored?.records ?? [] };
  }

  private mutate<T>(change: (doc: Doc) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const doc = await this.load();
      const result = change(doc);
      await this.deps.kv.set(SATISFACTION_KEY, { liveAt: doc.liveAt, records: doc.records.slice(-MAX_RECORDS) });
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Stamps the moment the feature first ran: nothing that ended before it is ever asked about. */
  async start(): Promise<void> {
    if ((await this.load()).liveAt) return;
    const at = new Date(this.now()).toISOString();
    await this.mutate((doc) => {
      doc.liveAt ??= at;
    });
  }

  /** Every subject of his that is inside the asking window, answered or not, newest first. */
  private async subjects(contactId: number, liveAt: string | null, days: number): Promise<Candidate[]> {
    if (!liveAt) return [];
    const now = this.now();
    const from = Date.parse(liveAt);
    const today = riyadhDay(now);
    const inWindow = (endedAt: number): boolean => endedAt >= from && endedAt <= now && now - endedAt <= days * DAY_MS;
    const out: Candidate[] = [];

    for (const row of await this.deps.agenda.mineRegistrations(contactId, now)) {
      const { registration, event } = row;
      if (!event || row.waiting || !registration.paid || ('cancelledAt' in registration && registration.cancelledAt)) continue;
      const last = eventDays(event).at(-1) ?? event.date;
      if (last >= today) continue;
      const endedAt = riyadhDayStart(last) + DAY_MS;
      if (!inWindow(endedAt)) continue;
      const titleEn = event.en?.title && !hasArabic(event.en.title) ? event.en.title : '';
      out.push({ subject: `meetup:${event.id}`, kind: 'meetup', group: `meetup:${event.id}`, title: event.title, titleEn, endedAt });
    }

    for (const request of await this.deps.requests.timeline(contactId)) {
      if (!SERVICE_KINDS.includes(request.kind) || request.status !== 'done' || !request.updatedAt) continue;
      const endedAt = Date.parse(request.updatedAt);
      if (!Number.isFinite(endedAt) || !inWindow(endedAt)) continue;
      const titleEn = request.titleEn && !hasArabic(request.titleEn) ? request.titleEn : '';
      out.push({ subject: `service:${request.kind}:${request.id}`, kind: 'service', group: `service:${request.kind}:${request.title}`, title: request.title, titleEn, endedAt });
    }

    // One subject, one row: a seat and its own earlier cancelled row share the event.
    const unique = [...new Map(out.map((candidate) => [candidate.subject, candidate])).values()];
    return unique.sort((a, b) => b.endedAt - a.endedAt);
  }

  /** The events he already answered M301's question about (an older build, or the push): never asked a second time. */
  private async answeredAtAgenda(contactId: number): Promise<Set<string>> {
    const stored = await this.deps.kv.get<{ answers?: { eventId: string; contactId: number }[] }>(AGENDA_FEEDBACK_KEY);
    return new Set((stored?.answers ?? []).filter((answer) => answer.contactId === contactId).map((answer) => `meetup:${answer.eventId}`));
  }

  /** The questions still open for this member. */
  async pending(me: Me, lang: AppLang): Promise<PendingView> {
    const config = (await this.deps.config.load()).satisfaction;
    const view: PendingView = {
      enabled: config.enabled,
      question: pick(config.question, lang),
      noteHint: pick(config.noteHint, lang),
      send: pick(JOURNEY_CHROME.send, lang),
      skip: pick(JOURNEY_CHROME.skip, lang),
      thanks: pick(config.thanks, lang),
      noteMax: NOTE_MAX,
      items: [],
    };
    if (!config.enabled) return view;
    const doc = await this.load();
    const closed = new Set(doc.records.filter((record) => record.contactId === me.id).map((record) => record.subject));
    const candidates = (await this.subjects(me.id, doc.liveAt, config.days)).filter((candidate) => !closed.has(candidate.subject));
    if (!candidates.length) return view;
    const atAgenda = candidates.some((candidate) => candidate.kind === 'meetup') ? await this.answeredAtAgenda(me.id) : new Set<string>();
    view.items = candidates
      .filter((candidate) => !atAgenda.has(candidate.subject))
      .slice(0, 5)
      .map((candidate) => ({
        subject: candidate.subject,
        kind: candidate.kind,
        kindLabel: pick(JOURNEY_CHROME[candidate.kind], lang),
        title: lang === 'en' ? candidate.titleEn || pick(candidate.kind === 'meetup' ? JOURNEY_CHROME.yourMeetup : JOURNEY_CHROME.yourRequest, 'en') : candidate.title,
      }));
    return view;
  }

  private async candidate(me: Me, subject: string): Promise<Candidate | null> {
    const config = (await this.deps.config.load()).satisfaction;
    if (!config.enabled) return null;
    const doc = await this.load();
    return (await this.subjects(me.id, doc.liveAt, config.days)).find((candidate) => candidate.subject === subject) ?? null;
  }

  /**
   * The tap out of 5, with or without a note. One answer per member per subject: a second tap changes nothing, and the
   * note is added ONCE (with the tap or right after it). A 5 tells the app to offer the store's own rating sheet.
   */
  async answer(me: Me, subject: string, score: number, rawNote: string | undefined, lang: AppLang): Promise<AnswerView> {
    const note = (rawNote ?? '').trim().slice(0, NOTE_MAX);
    const thanks = pick((await this.deps.config.load()).satisfaction.thanks, lang);
    const mine = (await this.load()).records.find((record) => record.contactId === me.id && record.subject === subject);
    if (mine?.score == null && mine) throw new RequestError('closed', 'تم إغلاق هذا السؤال', 409);
    const candidate = mine ? null : await this.candidate(me, subject);
    if (!mine && !candidate) throw new RequestError('not_found', 'لا يوجد سؤال مفتوح لك عن هذا الموضوع', 404);

    const at = new Date(this.now()).toISOString();
    const outcome = await this.mutate((doc) => {
      const existing = doc.records.find((record) => record.contactId === me.id && record.subject === subject);
      if (existing) {
        if (existing.score == null) throw new RequestError('closed', 'تم إغلاق هذا السؤال', 409);
        const added = !existing.note && Boolean(note);
        if (added) existing.note = note;
        return { record: existing, created: false, added };
      }
      const from = candidate as Candidate;
      const record: SatisfactionRecord = { subject, kind: from.kind, group: from.group, title: from.title, contactId: me.id, name: me.name, phone: me.phone, score, note, at };
      doc.records.push(record);
      return { record, created: true, added: Boolean(note) };
    });

    // M301's own question about the same event is closed with it (an account that was asked there); best effort.
    if (outcome.record.kind === 'meetup' && (outcome.created || outcome.added)) {
      const happy = (outcome.record.score ?? 0) > LOW_SCORE;
      await this.deps.agenda.answerFeedback(me, subject.slice('meetup:'.length), happy, outcome.added ? outcome.record.note : undefined, this.now()).catch(() => undefined);
    }
    const final = outcome.record.score ?? score;
    return { score: final, note: outcome.record.note, thanks, storeReview: outcome.created && final === 5 };
  }

  /** «تخطٍّ»: the question about this subject is never shown to him again. */
  async dismiss(me: Me, subject: string): Promise<void> {
    const candidate = await this.candidate(me, subject);
    if (!candidate) return;
    const at = new Date(this.now()).toISOString();
    await this.mutate((doc) => {
      if (doc.records.some((record) => record.contactId === me.id && record.subject === subject)) return;
      doc.records.push({ subject, kind: candidate.kind, group: candidate.group, title: candidate.title, contactId: me.id, name: me.name, phone: me.phone, score: null, note: '', at });
    });
  }

  /** The dashboard: the average and the count per meetup / per service, and the low answers with who gave them. */
  async report(): Promise<SatisfactionReport> {
    const doc = await this.load();
    const answered = doc.records.filter((record): record is SatisfactionRecord & { score: number } => record.score != null);
    const scores = [0, 0, 0, 0, 0];
    for (const record of answered) scores[record.score - 1] = (scores[record.score - 1] ?? 0) + 1;
    const byGroup = new Map<string, (SatisfactionRecord & { score: number })[]>();
    for (const record of answered) byGroup.set(record.group, [...(byGroup.get(record.group) ?? []), record]);
    const groups = [...byGroup.entries()]
      .map(([group, records]) => {
        const latest = records.reduce((a, b) => (a.at > b.at ? a : b));
        return { group, kind: latest.kind, title: latest.title, count: records.length, average: average(records.map((record) => record.score)), low: records.filter((record) => record.score <= LOW_SCORE).length, lastAt: latest.at };
      })
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
    const low = answered
      .filter((record) => record.score <= LOW_SCORE)
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 200)
      .map(({ subject, kind, title, contactId, name, phone, score, note, at }) => ({ subject, kind, title, contactId, name, phone, score, note, at }));
    return { liveAt: doc.liveAt, total: answered.length, average: answered.length ? average(answered.map((record) => record.score)) : null, dismissed: doc.records.length - answered.length, scores, groups, low };
  }
}
