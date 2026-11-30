import type { AgendaService, PublicAgendaEvent } from '../agenda/service.js';
import type { Me } from '../auth/service.js';
import { serviceImages } from '../content/images.js';
import { getMeetupsContent, type Meetup } from '../content/meetups.js';
import { getServicesContent, publicServices, type PublicService } from '../content/services.js';
import { fold } from '../directory/service.js';
import type { AppLang } from '../lang.js';
import { coverOf, type Post, type PostsService, type PostViewer } from '../posts/service.js';
import { localizeProject } from '../projectsBank/lang.js';
import type { ProjectsService } from '../projectsBank/service.js';
import { makeExcerpt, normalizeForSearch } from '../projectsBank/text.js';
import type { KV } from '../store.js';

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
 * No AI anywhere: plain folded substring matching, every word of the query must be found.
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
export type SearchAnswer = { q: string; /** The query is under two letters: nothing was searched. */ short: boolean; groups: SearchGroup[] };

/** Hits per group when every kind is searched, and when the app asks for ONE kind («عرض كل النتائج»). */
export const SEARCH_GROUP_CAP = 5;
export const SEARCH_KIND_CAP = 30;
const MAX_QUERY = 80;
const MAX_WORDS = 6;
const EXCERPT = 120;

type Deps = {
  kv: KV;
  projects: ProjectsService;
  agenda: AgendaService;
  posts: PostsService;
  /** The inbox's own viewer builder (posts/routes.ts `postViewerFor`). */
  postViewer: (me: Me | null) => Promise<PostViewer>;
  publicUrl?: string;
};

/** A candidate of the three kinds matched here: the hit, and its folded text in both languages (title apart, for the ranking). */
type Candidate = { hit: SearchHit; title: string; rest: string };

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

/** The query's words: folded like the texts, signs dropped (a query of signs only is no query), a handful at most. */
function queryWords(q: string): string[] {
  return fold(q.replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')).split(' ').filter(Boolean).slice(0, MAX_WORDS);
}

const folded = (...parts: (string | null | undefined)[]): string => fold(parts.filter(Boolean).join(' '));

/** Every word must be found; the candidates whose TITLE holds them all lead, the source's own order is kept inside each half. */
function matchAll(candidates: Candidate[], words: string[]): SearchHit[] {
  const inTitle: SearchHit[] = [];
  const elsewhere: SearchHit[] = [];
  for (const candidate of candidates) {
    if (words.every((word) => candidate.title.includes(word))) inTitle.push(candidate.hit);
    else if (words.every((word) => candidate.title.includes(word) || candidate.rest.includes(word))) elsewhere.push(candidate.hit);
  }
  return [...inTitle, ...elsewhere];
}

export class SearchService {
  constructor(private readonly deps: Deps) {}

  async search(input: { q: string; me: Me | null; lang: AppLang; kind?: SearchKind }): Promise<SearchAnswer> {
    const q = input.q.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
    const words = queryWords(q);
    if (words.join('').length < 2) return { q, short: true, groups: [] };

    const cap = input.kind ? SEARCH_KIND_CAP : SEARCH_GROUP_CAP;
    const wanted = (kind: SearchKind) => !input.kind || input.kind === kind;
    const [projects, events, services, messages] = await Promise.all([
      wanted('projects') ? this.projects(q, input.lang, cap) : null,
      wanted('events') ? this.events(words, input.me, input.lang, cap) : null,
      wanted('services') ? this.services(words, input.me, input.lang, cap) : null,
      wanted('messages') ? this.messages(words, input.me, input.lang, cap) : null,
    ]);
    const groups = [projects, events, services, messages].filter((group): group is SearchGroup => group !== null && group.total > 0);
    return { q, short: false, groups };
  }

  /** The Projects Bank tab's own search (number, title, company, founder name, sector, stage, description — both languages). */
  private projects(q: string, lang: AppLang, cap: number): SearchGroup {
    // `list` reads an empty query as «no filter»: a query of signs only (nothing left after its own folding) finds nothing here.
    if (normalizeForSearch(q).replace(/\s/g, '').length < 2) return { kind: 'projects', total: 0, items: [] };
    const page = this.deps.projects.list({ q, sort: 'latest', page: 1, limit: cap });
    const words = queryWords(q);
    const items = page.items.map((raw): SearchHit => {
      const project = localizeProject(raw, lang);
      return {
        type: 'project',
        id: String(project.id),
        title: project.title,
        text: excerptAround(project.excerpt || project.details, words),
        // The app loads every project photo through the server (projectsBank/routes.ts `proxied`).
        image: project.image ? (this.deps.publicUrl ? `${this.deps.publicUrl}/img/pb/${project.id}` : project.image) : null,
        date: null,
        tag: project.sector?.name ?? null,
      };
    });
    return { kind: 'projects', total: page.total, items };
  }

  /** The agenda as this viewer reads it (upcoming first, then the past ones), then the club's meetups catalogue. */
  private async events(words: string[], me: Me | null, lang: AppLang, cap: number): Promise<SearchGroup> {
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
    const candidates: Candidate[] = [
      ...shown.map((event): Candidate => {
        const also = eventIn.get(event.id);
        const attachments = [...event.recordings, ...event.files].map((entry) => entry.title);
        return {
          hit: { type: 'event', id: event.id, title: event.title, text: excerptAround(event.blurb, words) || event.place, image: event.coverUrl ?? event.imageUrl, date: event.date, tag: null, past: event.past },
          title: folded(event.title, also?.title),
          rest: folded(event.blurb, event.place, also?.blurb, also?.place, ...attachments),
        };
      }),
      ...meetups.meetups.map((meetup): Candidate => {
        const also = meetupIn.get(meetup.key);
        return {
          hit: { type: 'meetup', id: meetup.key, title: meetup.title, text: excerptAround(meetup.description, words), image: null, date: null, tag: meetup.badge || null },
          title: folded(meetup.title, also?.title),
          rest: folded(...meetupText(meetup), ...meetupText(also)),
        };
      }),
    ];
    const hits = matchAll(candidates, words);
    return { kind: 'events', total: hits.length, items: hits.slice(0, cap) };
  }

  /** The services list as this account reads it; a locked service is found too, flagged, exactly as its screen shows it. */
  private async services(words: string[], me: Me | null, lang: AppLang, cap: number): Promise<SearchGroup> {
    const other: AppLang = lang === 'en' ? 'ar' : 'en';
    const [content, alsoContent, images] = await Promise.all([getServicesContent(this.deps.kv, lang), getServicesContent(this.deps.kv, other), serviceImages(this.deps.kv, lang)]);
    const alsoIn = new Map<string, PublicService>(publicServices(alsoContent, me).services.map((service) => [service.key, service]));
    const candidates = publicServices(content, me).services.map((service): Candidate => {
      const also = alsoIn.get(service.key);
      return {
        hit: { type: 'service', id: service.key, title: service.title, text: excerptAround(service.summary || service.detail, words), image: images[service.key] ?? null, date: null, tag: null, locked: service.locked },
        title: folded(service.title, also?.title),
        rest: folded(service.summary, service.detail, also?.summary, also?.detail),
      };
    });
    const hits = matchAll(candidates, words);
    return { kind: 'services', total: hits.length, items: hits.slice(0, cap) };
  }

  /** The inbox as this viewer reads it: published, not a popup, for everyone or for him — newest first. */
  private async messages(words: string[], me: Me | null, lang: AppLang, cap: number): Promise<SearchGroup> {
    const viewer = await this.deps.postViewer(me);
    const { posts } = await this.deps.posts.listPublished(Number.MAX_SAFE_INTEGER, undefined, viewer);
    const candidates = posts.map((post: Post): Candidate => {
      const en = post.en ?? null;
      const shown = lang === 'en' ? { title: en?.title || post.title, body: en?.body || post.body } : { title: post.title, body: post.body };
      return {
        hit: { type: 'message', id: post.id, title: shown.title, text: excerptAround(shown.body, words), image: coverOf(post), date: post.publishedAt ?? null, tag: null },
        title: folded(post.title, en?.title),
        rest: folded(post.body, en?.body, post.event?.place, en?.place),
      };
    });
    const hits = matchAll(candidates, words);
    return { kind: 'messages', total: hits.length, items: hits.slice(0, cap) };
  }
}
