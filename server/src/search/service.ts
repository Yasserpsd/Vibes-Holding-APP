import type { AgendaService, PublicAgendaEvent } from '../agenda/service.js';
import type { Me } from '../auth/service.js';
import { serviceImages } from '../content/images.js';
import { getMeetupsContent, type Meetup } from '../content/meetups.js';
import { getServicesContent, publicServices, type PublicService } from '../content/services.js';
import { fold } from '../directory/service.js';
import type { AppLang } from '../lang.js';
import { coverOf, localMedia, type Post, type PostsService, type PostViewer } from '../posts/service.js';
import { localizeProject } from '../projectsBank/lang.js';
import type { ProjectsService } from '../projectsBank/service.js';
import { makeExcerpt } from '../projectsBank/text.js';
import type { KV } from '../store.js';
import { nearest, score, scoreWord, telling, wordsOf, type Indexed } from './match.js';

/**
 * M302 «بحث واحد في التطبيق»: one field over the Projects Bank, the meetups and events, the services and the
 * management messages.
 *
 * The rule of this file: it NEVER reads a store. Every candidate comes out of the function that already answers
 * «what may THIS viewer see» on the source screen —
 *   projects  → `ProjectsService.list({ q })` (the Projects Bank tab's own search over the public mapper's output),
 *   events    → `AgendaService.forViewer`, meetups → `getMeetupsContent` (the public catalogue),
 *   services  → `publicServices(getServicesContent, me)`,
 *   messages  → `PostsService.listPublished(…, viewer)` with the viewer the inbox itself builds (`postViewerFor`).
 * So a draft or scheduled message, a message for another category and a founder's contact data cannot appear here:
 * they are not in what those functions return. A hit then carries a handful of display fields picked by name.
 *
 * Left out on purpose: the members (the directory keeps its own rules, M295), the news (rule 7) and the videos.
 * M317 (owner, 2026-12-01 / 12-02): the matching is by WORDS and ranked (search/match.ts) — every word of the query
 * must be found, a title hit first; a word found nowhere gives way to its closest spelling; and when that still
 * finds nothing the advisor's model suggests words to search (search/assist.ts). The model never writes a hit:
 * every result still comes out of the four functions above.
 */
export const SEARCH_KINDS = ['projects', 'events', 'services', 'messages'] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

/** `type` names the screen the app opens: project → /project/:id, event → /agenda/:id, meetup → /meetup/:id, service → /service/:id, message → /posts/:id. */
export type SearchHit = {
  type: 'project' | 'event' | 'meetup' | 'service' | 'message';
  id: string;
  title: string;
  /** One short passage: the words around the match where the text is long. */
  text: string;
  image: string | null;
  /** An event's day (`2026-12-05`) or a message's publication time; null elsewhere. */
  date: string | null;
  /** A project's sector or a meetup's badge; null elsewhere. */
  tag: string | null;
  /** An event whose last day has passed. */
  past?: boolean;
  /** A service this account cannot request yet (the services screen shows it locked too). */
  locked?: boolean;
};

export type SearchGroup = { kind: SearchKind; /** Every match, not only the ones sent. */ total: number; items: SearchHit[] };
export type SearchAnswer = {
  q: string;
  /** The query is under two letters: nothing was searched. */
  short: boolean;
  groups: SearchGroup[];
  /** M317: the words really searched when a typed word was found nowhere and its closest spelling was («هل تقصد»). */
  corrected?: string;
  /** M317: the hits come from words the advisor's model suggested for a query that found nothing. */
  assisted?: boolean;
};

/** Hits per group when every kind is searched, and when the app asks for ONE kind («عرض كل النتائج»). */
export const SEARCH_GROUP_CAP = 5;
export const SEARCH_KIND_CAP = 30;
const MAX_QUERY = 80;
const MAX_WORDS = 6;
const EXCERPT = 120;
/** M317: the most hits one kind shows for the advisor's words (they are suggestions, not a list to page through). */
const ASSISTED_CAP = 8;

type Deps = {
  kv: KV;
  projects: ProjectsService;
  agenda: AgendaService;
  posts: PostsService;
  /** The inbox's own viewer builder (posts/routes.ts `postViewerFor`). */
  postViewer: (me: Me | null) => Promise<PostViewer>;
  publicUrl?: string;
  /** M317: the advisor's model as the last resort of an empty search (search/assist.ts); absent = never asked. */
  assist?: { keywords(q: string, who: string): Promise<string[]> } | null;
};

/** A candidate: its words (title apart, for the ranking), and the hit as it reads once the final words are known. */
type Candidate = { doc: Indexed; hit: (words: string[]) => SearchHit };
type Pool = Partial<Record<SearchKind, Candidate[]>>;

/** The passage of `text` around the first word that matched; the opening lines when the match is in the title. */
function excerptAround(text: string | null | undefined, words: string[]): string {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= EXCERPT) return flat;
  const tokens = flat.split(' ');
  const at = tokens.findIndex((token) => {
    const folded = fold(token);
    return words.some((word) => folded.includes(word));
  });
  if (at <= 3) return makeExcerpt(flat, EXCERPT);
  const picked: string[] = [];
  let length = 0;
  let index = at - 3;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (length + token.length + 1 > EXCERPT) break;
    picked.push(token);
    length += token.length + 1;
  }
  return `…${picked.join(' ')}${index < tokens.length ? '…' : ''}`;
}

/** The best matches first; among equals the source's own order (newest, soonest) is kept. `floor` drops weak hits. */
function rank(candidates: Candidate[], words: string[], mode: 'all' | 'any', floor = 0): SearchHit[] {
  return candidates
    .map((candidate, index) => ({ candidate, index, points: score(candidate.doc, words, mode) }))
    .filter((entry) => entry.points > floor)
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .map((entry) => entry.candidate.hit(words));
}

export class SearchService {
  /** The projects' words, kept while the Projects Bank copy they were read from stays the same. */
  private projectIndex: { at: string | null; lang: AppLang; candidates: Candidate[] } | null = null;

  constructor(private readonly deps: Deps) {}

  async search(input: { q: string; me: Me | null; lang: AppLang; kind?: SearchKind; who?: string }): Promise<SearchAnswer> {
    const q = input.q.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
    const typed = [...new Set(wordsOf(q))].slice(0, MAX_WORDS);
    if (typed.join('').length < 2) return { q, short: true, groups: [] };

    const cap = input.kind ? SEARCH_KIND_CAP : SEARCH_GROUP_CAP;
    const wanted = (kind: SearchKind) => !input.kind || input.kind === kind;
    const [projects, events, services, messages] = await Promise.all([
      wanted('projects') ? this.projects(input.lang) : null,
      wanted('events') ? this.events(input.me, input.lang) : null,
      wanted('services') ? this.services(input.me, input.lang) : null,
      wanted('messages') ? this.messages(input.me, input.lang) : null,
    ]);
    const pool: Pool = { ...(projects ? { projects } : {}), ...(events ? { events } : {}), ...(services ? { services } : {}), ...(messages ? { messages } : {}) };
    const groupsFor = (words: string[], mode: 'all' | 'any', floor = 0): SearchGroup[] =>
      SEARCH_KINDS.flatMap((kind) => {
        const hits = pool[kind] ? rank(pool[kind], words, mode, floor) : [];
        return hits.length ? [{ kind, total: hits.length, items: hits.slice(0, cap) }] : [];
      });

    let groups = groupsFor(typed, 'all');
    if (groups.length) return { q, short: false, groups };

    // Nothing holds all these words as typed. First the words typed AROUND the subject go («عايز», «كيف»).
    const words = telling(typed);
    if (words.length < typed.length) {
      groups = groupsFor(words, 'all');
      if (groups.length) return { q, short: false, groups };
    }
    const everything = Object.values(pool).flat();
    const vocabulary = new Map<string, number>();
    for (const { doc } of everything) {
      for (const word of doc.title) vocabulary.set(word, (vocabulary.get(word) ?? 0) + 3);
      for (const word of doc.rest) vocabulary.set(word, (vocabulary.get(word) ?? 0) + 1);
    }
    // A word found nowhere gives way to the closest word the texts do hold. Every word must still be found: when
    // one of them has nothing close, nothing is guessed (a search never answers by ignoring what was typed).
    const repaired = words.map((word) => (everything.some(({ doc }) => scoreWord(doc, word) > 0) ? word : nearest(word, vocabulary)));
    if (repaired.every((word): word is string => word !== null) && repaired.some((word, index) => word !== words[index])) {
      groups = groupsFor(repaired, 'all');
      if (groups.length) return { q, short: false, groups, corrected: repaired.join(' ') };
    }

    // Still nothing: the advisor's model says what the member most likely means, and those words are searched.
    const suggested = this.deps.assist ? [...new Set(wordsOf(...(await this.deps.assist.keywords(q, input.who ?? 'anyone'))))].slice(0, 8) : [];
    groups = suggested.length ? this.assisted(pool, suggested, cap) : [];
    return groups.length ? { q, short: false, groups, assisted: true } : { q, short: false, groups: [] };
  }

  /**
   * The hits for the advisor's words. Seen on the live data on 2026-12-02: «محتاج فلوس لمشروعي» gave words like
   * «مشروع» and «استثمار», which half the Projects Bank mentions, and the answer was a hundred projects. So here a
   * word weighs by how FEW texts hold it (a word in more than a quarter of them weighs nothing), a hit must hold a
   * weighing word as a title word or a whole word of its text, and only the hits close to the best one are kept —
   * a handful per kind, the closest first.
   */
  private assisted(pool: Pool, words: string[], cap: number): SearchGroup[] {
    const everything = Object.values(pool).flat();
    const weights = new Map<string, number>();
    for (const word of words) {
      const holders = everything.filter(({ doc }) => scoreWord(doc, word) >= 4).length;
      if (holders > 0 && holders <= Math.max(3, everything.length * 0.25)) weights.set(word, Math.log(1 + everything.length / holders));
    }
    if (!weights.size) return [];
    const points = (doc: Indexed): number => {
      let total = 0;
      for (const [word, weight] of weights) {
        const found = scoreWord(doc, word);
        if (found >= 4) total += found * weight;
      }
      return total;
    };
    const scored = SEARCH_KINDS.map((kind) => ({ kind, hits: (pool[kind] ?? []).map((candidate, index) => ({ candidate, index, points: points(candidate.doc) })).filter((entry) => entry.points > 0) }));
    const best = Math.max(0, ...scored.flatMap((group) => group.hits.map((entry) => entry.points)));
    return scored.flatMap(({ kind, hits }) => {
      const kept = hits
        .filter((entry) => entry.points >= best * 0.5)
        .sort((a, b) => b.points - a.points || a.index - b.index)
        .slice(0, Math.min(cap, ASSISTED_CAP));
      return kept.length ? [{ kind, total: kept.length, items: kept.map((entry) => entry.candidate.hit(words)) }] : [];
    });
  }

  /** The whole Projects Bank as the tab lists it (the public mapper's output), each project as its words. */
  private projects(lang: AppLang): Candidate[] {
    const page = this.deps.projects.list({ q: '', sort: 'latest', page: 1, limit: 5000 });
    if (this.projectIndex && this.projectIndex.at === page.updatedAt && this.projectIndex.lang === lang && this.projectIndex.candidates.length === page.items.length) return this.projectIndex.candidates;
    const candidates = page.items.map((raw): Candidate => {
      const project = localizeProject(raw, lang);
      return {
        doc: {
          title: wordsOf(String(raw.number ?? ''), raw.title, raw.titleEn),
          rest: wordsOf(raw.companyName, raw.companyNameEn, raw.founderName, raw.founderNameEn, raw.sector?.name, raw.stage?.name, raw.excerpt, raw.excerptEn, raw.details, raw.detailsEn),
        },
        hit: (words) => ({
          type: 'project',
          id: String(project.id),
          title: project.title,
          text: excerptAround(project.excerpt || project.details, words),
          // The app loads every project photo through the server (projectsBank/routes.ts `proxied`).
          image: project.image ? (this.deps.publicUrl ? `${this.deps.publicUrl}/img/pb/${project.id}` : project.image) : null,
          date: null,
          tag: project.sector?.name ?? null,
        }),
      };
    });
    this.projectIndex = { at: page.updatedAt, lang, candidates };
    return candidates;
  }

  /** The agenda as this viewer reads it (upcoming first, then the past ones), then the club's meetups catalogue. */
  private async events(me: Me | null, lang: AppLang): Promise<Candidate[]> {
    const other: AppLang = lang === 'en' ? 'ar' : 'en';
    const [shown, alsoEvents, meetups, alsoMeetups] = await Promise.all([
      this.deps.agenda.forViewer(me, lang),
      this.deps.agenda.forViewer(me, other),
      getMeetupsContent(this.deps.kv, lang),
      getMeetupsContent(this.deps.kv, other),
    ]);
    const eventIn = new Map<string, PublicAgendaEvent>(alsoEvents.map((event) => [event.id, event]));
    const meetupIn = new Map<string, Meetup>(alsoMeetups.meetups.map((meetup) => [meetup.key, meetup]));
    const meetupText = (meetup: Meetup | undefined) => (meetup ? [meetup.tagline, meetup.description, ...meetup.features.flatMap((feature) => [feature.title, feature.text])] : []);
    return [
      ...shown.map((event): Candidate => {
        const also = eventIn.get(event.id);
        const attachments = [...event.recordings, ...event.files].map((entry) => entry.title);
        return {
          doc: { title: wordsOf(event.title, also?.title), rest: wordsOf(event.blurb, event.place, also?.blurb, also?.place, ...attachments) },
          hit: (words) => ({ type: 'event', id: event.id, title: event.title, text: excerptAround(event.blurb, words) || event.place, image: event.coverUrl ?? event.imageUrl, date: event.date, tag: null, past: event.past }),
        };
      }),
      ...meetups.meetups.map((meetup): Candidate => {
        const also = meetupIn.get(meetup.key);
        return {
          doc: { title: wordsOf(meetup.title, also?.title), rest: wordsOf(...meetupText(meetup), ...meetupText(also)) },
          hit: (words) => ({ type: 'meetup', id: meetup.key, title: meetup.title, text: excerptAround(meetup.description, words), image: null, date: null, tag: meetup.badge || null }),
        };
      }),
    ];
  }

  /** The services list as this account reads it; a locked service is found too, flagged, exactly as its screen shows it. */
  private async services(me: Me | null, lang: AppLang): Promise<Candidate[]> {
    const other: AppLang = lang === 'en' ? 'ar' : 'en';
    const [content, alsoContent, images] = await Promise.all([getServicesContent(this.deps.kv, lang), getServicesContent(this.deps.kv, other), serviceImages(this.deps.kv, lang)]);
    const alsoIn = new Map<string, PublicService>(publicServices(alsoContent, me).services.map((service) => [service.key, service]));
    return publicServices(content, me).services.map((service): Candidate => {
      const also = alsoIn.get(service.key);
      return {
        doc: { title: wordsOf(service.title, also?.title), rest: wordsOf(service.summary, service.detail, also?.summary, also?.detail) },
        hit: (words) => ({ type: 'service', id: service.key, title: service.title, text: excerptAround(service.summary || service.detail, words), image: images[service.key] ?? null, date: null, tag: null, locked: service.locked }),
      };
    });
  }

  /** The inbox as this viewer reads it: published, not a popup, for everyone or for him — newest first. */
  private async messages(me: Me | null, lang: AppLang): Promise<Candidate[]> {
    const viewer = await this.deps.postViewer(me);
    const { posts } = await this.deps.posts.listPublished(Number.MAX_SAFE_INTEGER, undefined, viewer);
    return posts.map((post: Post): Candidate => {
      const en = post.en ?? null;
      const shown = lang === 'en' ? { title: en?.title || post.title, body: en?.body || post.body } : { title: post.title, body: post.body };
      return {
        doc: { title: wordsOf(post.title, en?.title), rest: wordsOf(post.body, en?.body, post.event?.place, en?.place) },
        hit: (words) => ({ type: 'message', id: post.id, title: shown.title, text: excerptAround(shown.body, words), image: localMedia(post, lang).cover ?? coverOf(post), date: post.publishedAt ?? null, tag: null }),
      };
    });
  }
}
