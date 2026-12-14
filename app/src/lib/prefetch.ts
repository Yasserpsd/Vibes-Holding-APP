import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useSegments } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { cardImageOf, type AgendaEvent } from '@/api/agenda';
import { apiGet } from '@/api/client';
import { useAccountKey } from '@/api/content';
import type { PostsPage } from '@/api/posts';
import { companionApi } from '@/api/push';
import { PAGE_SIZE } from '@/api/queries';
import type { ProjectsPage, ProjectsSort } from '@/api/types';
import { useAuth } from '@/auth/AuthProvider';
import { prefetchImages } from '@/components/CachedImage';
import { BANNER_POINTS } from '@/components/RotatingBanner';
import { PROJECT_COVER_POINTS, sized } from '@/lib/imageUrl';

/**
 * M363 (owner, 2026-12-14: «الصور وكل شئ يتحمل على التليفون من أول مرة تفتح فيها… ابلكيشن يكون سريع جدا»).
 *
 * Until now a tab asked the server only when the member tapped it, and its pictures started downloading only when
 * its rows were drawn: the first visit to the bank, the inbox or any titled page showed a skeleton and empty frames.
 * This runs ONCE per launch and per account, a few seconds after the home has its data and is on screen: it asks for
 * what the other tabs open on (the same query keys and the same requests as the hooks in `src/api/*.ts`, so the tab
 * finds its answer already in the cache) and then downloads their first pictures at the exact `sized()` widths the
 * screens draw, into the store the pictures are drawn from.
 *
 * It never delays the first paint: nothing starts before the home's own requests have answered and a pause has
 * passed, the pictures go a few at a time, and it stops while the app is in the background.
 *
 * Privacy: nothing new reaches the disk. The answers land in the query cache and the file keeps only what
 * `keepQuery` (lib/queryCache.ts) allows — the member's daily tips stay in memory. Only project LISTS are asked for
 * (public fields; CLAUDE.md rule 4 — no access call, no founder contact, no deck). Sign-out clears the query cache,
 * its file and the picture store (auth/AuthProvider.tsx `clearLocal`).
 *
 * If a hook in `src/api/` changes its key or its request, change it here too: a key that no longer matches only
 * costs one wasted request — the tab then loads the old way.
 */

/** After the home's data: the opening artwork has left and the home's own pictures are on their way. */
const START_DELAY_MS = 2500;
/** Pictures per batch: the screen the member is looking at keeps most of the connection. */
const BATCH = 4;
/** A ceiling for one launch (first open ≈ 2–3 MB on a dense screen, then nothing: the pictures are kept for a year). */
const MAX_PICTURES = 60;

const MINUTE = 60_000;

/** The accounts already served in this launch (a sign-in is a new account and is served once too). */
const done = new Set<string>();
/** The account on screen now: a run in flight for another one (a sign-out, a second account) stops at its next step. */
let current = '';

type ProjectsList = { pages?: ProjectsPage[] };

const projectsKey = (sort: ProjectsSort) => ['projects', { q: '', sort }] as const;

function projectsList(client: QueryClient, sort: ProjectsSort): Promise<void> {
  // api/queries.ts `useProjectsList({ q: '', sort })`: the bank tab and the home open on «discover», the inbox on «latest».
  return client.prefetchInfiniteQuery({
    queryKey: projectsKey(sort),
    queryFn: () => apiGet<ProjectsPage>('/api/projects', { q: '', sort, page: 1, limit: PAGE_SIZE }),
    initialPageParam: 1,
  });
}

function warmQueries(client: QueryClient, memberId: number): Promise<unknown> {
  return Promise.all([
    projectsList(client, 'discover'),
    projectsList(client, 'latest'),
    // api/queries.ts `useProjectFilters` and `useProjectsCount` (the bank tab's chips and headline number).
    client.prefetchQuery({ queryKey: ['projects', 'filters'], queryFn: () => apiGet('/api/projects/filters'), staleTime: 5 * MINUTE }),
    client.prefetchQuery({ queryKey: ['projects', 'count'], queryFn: () => apiGet<ProjectsPage>('/api/projects', { q: '', sort: 'latest', page: 1, limit: 1 }), staleTime: 5 * MINUTE }),
    // api/posts.ts `useLatestPosts(10)` (the inbox).
    client.prefetchQuery({ queryKey: ['posts', 'latest', 10], queryFn: () => apiGet<PostsPage>('/api/posts', { limit: 10 }), staleTime: 2 * MINUTE }),
    // api/auth.ts `useMembershipContent` and api/membership.ts `useStoreConfig` (the account tab and the membership page).
    client.prefetchQuery({ queryKey: ['membership', 'content'], queryFn: () => apiGet('/api/membership'), staleTime: 10 * MINUTE }),
    client.prefetchQuery({ queryKey: ['membership', 'store'], queryFn: () => apiGet('/api/membership/store'), staleTime: 10 * MINUTE }),
    // (tabs)/news.tsx: the member's daily suggestions — memory only, never in the file.
    memberId ? client.prefetchQuery({ queryKey: ['companion', 'tips', memberId], queryFn: companionApi.tips, staleTime: 30 * MINUTE }) : null,
  ]);
}

/** The first pictures the other tabs and the titled pages draw, most likely first, at the widths they are drawn. */
function picturesToWarm(client: QueryClient, account: string): string[] {
  const out: (string | undefined)[] = [];
  const discover = client.getQueryData<ProjectsList>(projectsKey('discover'))?.pages?.[0]?.items ?? [];
  const latest = client.getQueryData<ProjectsList>(projectsKey('latest'))?.pages?.[0]?.items ?? [];
  const posts = client.getQueryData<PostsPage>(['posts', 'latest', 10])?.posts ?? [];
  const events = client.getQueryData<{ events?: AgendaEvent[] }>(['agenda', 'list', account])?.events ?? [];
  const sets = client.getQueryData<{ sets?: Record<string, string[]> }>(['images'])?.sets;
  const hqPhotos = client.getQueryData<{ photos?: string[] }>(['hq', 'overview', account])?.photos;

  // The bank tab: the first rows' covers (components/ProjectCard.tsx).
  for (const project of discover.slice(0, 8)) out.push(sized(project.image, PROJECT_COVER_POINTS));
  // The inbox rows' small pictures ((tabs)/news.tsx `InboxThumb`, 54 points): messages, events, newest projects.
  for (const post of posts) out.push(sized(post.square || post.images[0], 54));
  for (const event of [...events.filter((entry) => !entry.past).slice(0, 6), ...events.filter((entry) => entry.past).slice(0, 3)]) out.push(sized(cardImageOf(event), 54));
  for (const project of latest.slice(0, 6)) out.push(sized(project.image, 54));
  // The photograph every titled page opens on (components/Screen.tsx, 400 points; the set is api/images.ts `usePagePhotos`).
  const pagePhotos = sets?.['page.photo'] ?? sets?.['membership.photo'];
  for (const photo of pagePhotos?.length ? pagePhotos : (hqPhotos ?? [])) out.push(sized(photo, 400));
  // The newest messages' covers (posts/[id].tsx, 720 points) and the membership page's moving banner (360 points).
  for (const post of posts.slice(0, 3)) out.push(sized(post.cover, 720));
  for (const slide of (sets?.['membership.slide'] ?? []).slice(0, 2)) out.push(sized(slide, BANNER_POINTS));
  // The rest of the bank's first page.
  for (const project of discover.slice(8)) out.push(sized(project.image, PROJECT_COVER_POINTS));

  return [...new Set(out.filter((uri): uri is string => Boolean(uri)))].slice(0, MAX_PICTURES);
}

async function warm(client: QueryClient, account: string, memberId: number, stopped: () => boolean): Promise<void> {
  try {
    await warmQueries(client, memberId);
    if (stopped()) return;
    const pictures = picturesToWarm(client, account);
    for (let index = 0; index < pictures.length; index += BATCH) {
      // A member who left the app is not downloading pictures in the background; what is left waits for its screen.
      if (stopped() || AppState.currentState !== 'active') return;
      await prefetchImages(pictures.slice(index, index + BATCH));
    }
  } catch {
    // Never fatal: whatever was not warmed loads the usual way when its screen opens.
  }
}

/** Mounted once in the root layout (inside the query and auth providers). Draws nothing. */
export function LaunchPrefetch(): null {
  const client = useQueryClient();
  const account = useAccountKey();
  const { status, me } = useAuth();
  const memberId = status === 'signedIn' && me ? me.id : 0;
  // Only inside the app proper: a visitor standing at the gate or on a sign-in screen downloads nothing ahead.
  const inTabs = useSegments()[0] === '(tabs)';

  useEffect(() => {
    current = account;
  }, [account]);

  useEffect(() => {
    if (!inTabs || done.has(account)) return;
    // Leaving the tabs for a pushed page cancels a run that has not STARTED yet; one that started goes on to its end.
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const homeReady = () => client.getQueryState(['content', 'home'])?.status === 'success';
    const start = () => {
      if (timer || cancelled || done.has(account)) return;
      timer = setTimeout(() => {
        timer = null;
        if (cancelled || done.has(account) || AppState.currentState !== 'active') return;
        done.add(account);
        void warm(client, account, memberId, () => current !== account);
      }, START_DELAY_MS);
    };
    if (homeReady()) start();
    // The home's data may arrive after this mounts (a first open), and a launch that went to the background before
    // the pause was over starts again with the first answer that lands once the member is back.
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'success' && homeReady()) start();
    });
    return () => {
      cancelled = true;
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [client, account, memberId, inTabs]);

  return null;
}
