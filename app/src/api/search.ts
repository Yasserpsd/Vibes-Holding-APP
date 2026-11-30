import { useQuery } from '@tanstack/react-query';

import { apiGet } from './client';

// Mirrors server/src/search (M302): one search over the Projects Bank, the meetups and events, the services and the
// management messages. The server answers each viewer with what his own screens show him, nothing more.

export type SearchKind = 'projects' | 'events' | 'services' | 'messages';

/** `type` names the screen a hit opens (see `hrefOf` in app/search.tsx). */
export type SearchHit = {
  type: 'project' | 'event' | 'meetup' | 'service' | 'message';
  id: string;
  title: string;
  text: string;
  image: string | null;
  /** An event's day (`2026-12-05`) or a message's publication time. */
  date: string | null;
  /** A project's sector or a meetup's badge. */
  tag: string | null;
  past?: boolean;
  locked?: boolean;
};

export type SearchGroup = { kind: SearchKind; /** Every match, not only the ones sent. */ total: number; items: SearchHit[] };
export type SearchAnswer = { q: string; short: boolean; groups: SearchGroup[] };

/** The server answers nothing under two letters; the app does not even ask. */
export function searchable(q: string): boolean {
  return q.replace(/[^\p{L}\p{N}]/gu, '').length >= 2;
}

/** `kind` = one section with its longer list; null = every section, a few hits each. `viewer` keeps one account's answer from another's. */
export function useSearch(q: string, kind: SearchKind | null, viewer: string) {
  return useQuery({
    queryKey: ['search', viewer, kind ?? 'all', q],
    queryFn: () => apiGet<SearchAnswer>('/api/search', { q, kind: kind ?? undefined }),
    enabled: searchable(q),
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });
}
