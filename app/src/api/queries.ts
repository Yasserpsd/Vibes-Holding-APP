import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { useAuth } from '@/auth/AuthProvider';

import { apiGet, apiRequest } from './client';
import type { GoldenContent, GoldenOffer, ProjectAccess, ProjectBrief, ProjectReview, ProjectReviews, ProjectUnlockResult, ProjectsBalance, ProjectsFilters, ProjectsPage, ProjectsSort, PublicProject } from './types';

export const PAGE_SIZE = 20;

export type ProjectsListParams = {
  q: string;
  sort: ProjectsSort;
  sector?: string;
  stage?: string;
  /** M107 «حسب اهتماماتي»: '1' keeps only the projects matching my saved interests. */
  mine?: '1';
  /** M298 «أتابعها»: '1' keeps only the projects this account follows. */
  following?: '1';
};

/**
 * Which page to ask for. M242: a later page carries the rotation `day` of the page before it, so a list opened
 * before midnight Riyadh (when «اكتشف» and the tail of «الأعلى تقييمًا» are dealt again) keeps its order to the
 * end and never repeats a project. A bare number is the first page, and what an older cache file holds.
 */
type ProjectsPageParam = number | { page: number; day?: number };

export function useProjectsList(params: ProjectsListParams) {
  return useInfiniteQuery({
    queryKey: ['projects', params],
    queryFn: ({ pageParam }) => {
      const { page, day } = typeof pageParam === 'number' ? { page: pageParam, day: undefined } : pageParam;
      return apiGet<ProjectsPage>('/api/projects', { ...params, page, limit: PAGE_SIZE, day });
    },
    initialPageParam: 1 as ProjectsPageParam,
    getNextPageParam: (lastPage): ProjectsPageParam | undefined => (lastPage.hasMore ? { page: lastPage.page + 1, day: lastPage.day } : undefined),
  });
}

/**
 * Owner, 2026-11-30 (a project opened from the bank on a weak connection showed «تعذّر الاتصال بالخادم» although
 * the list had just drawn that same project): the page opens on the copy the list already holds and refreshes it
 * behind. A refresh that fails then leaves the project on screen; only a project the phone has never received
 * (a notification, a link) can meet the error state.
 */
export function useProject(id: string | undefined) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ['project', id],
    queryFn: () => apiGet<{ project: PublicProject }>(`/api/projects/${encodeURIComponent(id ?? '')}`),
    enabled: Boolean(id),
    initialData: () => {
      if (!id) return undefined;
      for (const [, cached] of queryClient.getQueriesData<{ pages?: ProjectsPage[] }>({ queryKey: ['projects'] })) {
        if (!Array.isArray(cached?.pages)) continue;
        for (const page of cached.pages) {
          const found = Array.isArray(page?.items) ? page.items.find((item) => String(item.id) === id) : undefined;
          if (found) return { project: found };
        }
      }
      return undefined;
    },
    // The list's copy is shown at once and counted as old, so the page always asks the server for the fresh one.
    initialDataUpdatedAt: 0,
  });
}

/** «ملخص المستشار». The first call of a project can take up to 25 s on the server; afterwards it is cached there by content. */
export function useProjectBrief(id: string | undefined) {
  return useQuery({
    queryKey: ['project-brief', id],
    queryFn: () => apiGet<ProjectBrief>(`/api/projects/${encodeURIComponent(id ?? '')}/brief`),
    enabled: Boolean(id),
    staleTime: 10 * 60_000,
    // The page works without the brief: no retry storm against a slow first build.
    retry: false,
  });
}

export const projectAccessKey = (id: string | undefined, account: string) => ['project-access', id, account] as const;

/**
 * What this member may do with the project, and the founder's contact data once he unlocked it (rule 4).
 * Keyed by account, never kept after the page closes (`gcTime: 0`), and removed on sign-out (AuthProvider).
 */
export function useProjectAccess(id: string | undefined, account: string | null) {
  return useQuery({
    queryKey: projectAccessKey(id, account ?? ''),
    queryFn: () => apiGet<ProjectAccess>(`/api/projects/${encodeURIComponent(id ?? '')}/access`),
    enabled: Boolean(id) && Boolean(account),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** Wallet cards waiting for an unlock to finish (a few can be mounted at once: home, account, services). */
const unlockListeners = new Set<() => void>();

/** M99c: the member's Projects Bank wallet — his balance and how many projects he opened. */
export type ProjectsWallet = { isMember: boolean; balance: ProjectsBalance | null; unlockedCount: number };

export function useProjectsWallet(account: string | null) {
  const queryClient = useQueryClient();
  const { me } = useAuth();
  // The card sits on tabs that stay mounted under the project page: an unlock refreshes its balance at once.
  useEffect(() => {
    const refresh = () => void queryClient.invalidateQueries({ queryKey: ['projects-wallet'] });
    unlockListeners.add(refresh);
    return () => {
      unlockListeners.delete(refresh);
    };
  }, [queryClient]);
  return useQuery({
    // The membership status is part of the key: buying or losing the membership must not keep the old «isMember» answer.
    queryKey: ['projects-wallet', account ?? '', me?.membership.status ?? 'none'],
    queryFn: () => apiGet<ProjectsWallet>('/api/projects/wallet'),
    enabled: Boolean(account),
    staleTime: 60_000,
    retry: false,
  });
}

/** M298: the ids of the projects this account follows — one light answer the project page reads its button from. */
export const followedProjectsKey = (account: string) => ['projects-following', account] as const;

export function useFollowedProjects(account: string | null) {
  return useQuery({
    queryKey: followedProjectsKey(account ?? ''),
    queryFn: () => apiGet<{ ids: number[] }>('/api/projects/following'),
    enabled: Boolean(account),
    staleTime: 60_000,
  });
}

/** M298: true for the query of the bank's «أتابعها» list (a follow or an unfollow makes it stale). */
export function isFollowedList(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === 'projects' && (queryKey[1] as { following?: string } | undefined)?.following === '1';
}

type FollowResult = { ok: true; following: boolean; ids: number[] };

export const projectsApi = {
  // M298: follow / unfollow a project (any signed-in account); the answer is the account's whole followed list.
  follow: (id: string) => apiRequest<FollowResult>('PUT', `/api/projects/${encodeURIComponent(id)}/follow`, { body: {} }),
  unfollow: (id: string) => apiRequest<FollowResult>('DELETE', `/api/projects/${encodeURIComponent(id)}/follow`),
  unlock: async (id: string) => {
    const result = await apiRequest<ProjectUnlockResult>('POST', `/api/projects/${encodeURIComponent(id)}/unlock`, { body: {} });
    unlockListeners.forEach((listener) => listener());
    return result;
  },
  // M116: rate a project (any signed-in account; resubmitting updates the same review).
  review: (id: string, stars: number, comment: string) =>
    apiRequest<{ ok: true; review: ProjectReview; summary: ProjectReviews['summary'] }>('POST', `/api/projects/${encodeURIComponent(id)}/reviews`, { body: { stars, comment } }),
};

/** M116 «تقييمات المشاريع»: public like the project; `mine` marks the signed-in account's own review. */
export function useProjectReviews(id: string | undefined, account: string | null) {
  return useQuery({
    // The account in the key: `mine` flips when another account signs in.
    queryKey: ['project-reviews', id, account ?? ''],
    queryFn: () => apiGet<ProjectReviews>(`/api/projects/${encodeURIComponent(id ?? '')}/reviews`),
    enabled: Boolean(id),
    staleTime: 60_000,
  });
}

/** Icons pass: the bank's headline number alone — the lightest possible page (one item) for its `total`. */
export function useProjectsCount() {
  return useQuery({
    queryKey: ['projects', 'count'],
    queryFn: () => apiGet<ProjectsPage>('/api/projects', { q: '', sort: 'latest', page: 1, limit: 1 }),
    staleTime: 5 * 60_000,
    select: (page) => page.total,
  });
}

export function useProjectFilters() {
  return useQuery({
    queryKey: ['projects', 'filters'],
    queryFn: () => apiGet<ProjectsFilters>('/api/projects/filters'),
    staleTime: 5 * 60_000,
  });
}

export function useGolden() {
  return useQuery({
    queryKey: ['golden'],
    queryFn: () => apiGet<GoldenContent>('/api/golden'),
    staleTime: 10 * 60_000,
  });
}

/** The native offer page of one golden company (§5.1): blocks pulled from its web page by the server. */
export function useGoldenOffer(code: string | undefined) {
  return useQuery({
    queryKey: ['golden', 'offer', code],
    queryFn: () => apiGet<GoldenOffer>(`/api/golden/offer/${encodeURIComponent(code ?? '')}`),
    enabled: Boolean(code),
    staleTime: 10 * 60_000,
  });
}

/** «سجّل اهتمامك» on the offer page: the management is mailed, nothing leaves the app. */
export function sendGoldenInterest(code: string, body: { name: string; phone: string; note: string }) {
  return apiRequest<{ ok: boolean }>('POST', `/api/golden/offer/${encodeURIComponent(code)}/interest`, { body });
}

/** The in-app page for a golden company's web offer link, when the link belongs to one (§5.1: never leave the app). */
export function goldenCodeForUrl(content: GoldenContent | undefined, url: string | null): string | null {
  if (!content || !url) return null;
  const hostOf = (value: string): string | null => {
    try {
      return new URL(value).hostname.replace(/^www\./, '');
    } catch {
      return null;
    }
  };
  const host = hostOf(url);
  if (!host) return null;
  const match = [content.umbrella, ...content.companies].find((company) => hostOf(company.offerUrl) === host);
  return match?.code ?? null;
}
