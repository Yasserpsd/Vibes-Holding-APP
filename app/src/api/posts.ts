import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

import { apiGet, apiRequest } from './client';

/** An event's day (`2026-10-05`) or exact time (ISO), where it happens and the link for attending online. */
export type PostEvent = { date: string; place: string; onlineUrl: string | null };

/** «رسائل الإدارة»: a post the club's management published from the dashboard (server: `publicPost`). */
export type Post = {
  id: string;
  title: string;
  body: string;
  links: { label: string; url: string }[];
  images: string[];
  /** M278: the cover chosen in the dashboard. When set, it is also `images[0]` (older binaries read it there), so the content skips it. */
  cover?: string | null;
  /** M349: the 1:1 picture of the post's list tile. Older servers send no key, and most posts have none: the tile then crops the cover. Never part of `images`. */
  square?: string | null;
  youtubeId: string | null;
  /** A video uploaded from the dashboard. Older servers and posts send no `video` key: treat it as null. */
  video?: { url: string; poster: string | null } | null;
  pinned: boolean;
  publishedAt: string | null;
  /** Bridge v2: a plain message or an event. Older servers send neither key: treat the post as a plain message. */
  /** `popup` (M232) never comes in the feed; a push or a link can still open one by its id, and it reads as a plain message. */
  kind?: 'post' | 'event' | 'poll' | 'popup';
  event?: PostEvent | null;
  /**
   * M29: the message reached this member because it is for everyone, for his category, or for him
   * alone — the feed only ever contains what he may read. Older servers send no key: everyone.
   */
  audience?: 'all' | 'persona' | 'member';
  /** M31: the poll block as THIS viewer may see it — counts stay null until he may read them. */
  poll?: Poll | null;
};

/** M31: «استفتاء» — one changeable vote per member until it closes (server: polls/service.ts view). */
export type PollOption = { id: string; label: string; votes: number | null; /** Whole share 0–100, null while the results are closed to this viewer. How many voted never reaches the app. */ percent?: number | null };
export type Poll = {
  options: PollOption[];
  closesAt: string | null;
  closed: boolean;
  resultsVisible: boolean;
  totalVotes: number | null;
  myVote: string | null;
};

export const pollsApi = {
  vote: (postId: string, optionId: string) => apiRequest<{ poll: Poll }>('POST', `/api/posts/${encodeURIComponent(postId)}/vote`, { body: { optionId } }),
};

/** The event's details when the post is one. */
export function eventOf(post: Post): PostEvent | null {
  return post.kind === 'event' && post.event?.date ? post.event : null;
}

export type PostsPage = { posts: Post[]; more: boolean };

const PAGE_SIZE = 10;

/** The newest posts for the home block (newest first, as the server orders them since M243). */
export function useLatestPosts(limit = 3) {
  return useQuery({
    queryKey: ['posts', 'latest', limit],
    queryFn: () => apiGet<PostsPage>('/api/posts', { limit }),
    staleTime: 2 * 60_000,
  });
}

/**
 * All posts, paged, newest first. M243: a pinned post keeps its own date, so the cursor is simply
 * `before` = the publish time of the last post on the page.
 */
export function usePosts() {
  return useInfiniteQuery({
    queryKey: ['posts', 'all'],
    queryFn: ({ pageParam }) => apiGet<PostsPage>('/api/posts', { limit: PAGE_SIZE, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: '' as string,
    getNextPageParam: (lastPage) => {
      if (!lastPage.more) return undefined;
      const last = [...lastPage.posts].reverse().find((post) => post.publishedAt);
      return last?.publishedAt ?? undefined;
    },
    staleTime: 2 * 60_000,
  });
}

export function usePost(id: string | undefined) {
  return useQuery({
    queryKey: ['post', id],
    queryFn: () => apiGet<{ post: Post }>(`/api/posts/${encodeURIComponent(id ?? '')}`),
    enabled: Boolean(id),
  });
}

/** M232: a popup the management published from the dashboard — title, text, first image and first link as its button. */
export type AdminPopupItem = { id: string; title: string; body: string; image: string | null; link: { label: string; url: string } | null; publishedAt: string | null; until: string | null };

/** The popups waiting for this viewer (the server already left out what is not his); the device shows each once. */
export function usePopups(account: string, enabled = true) {
  return useQuery({
    // The account is part of the key: signing in or out asks again, since a category popup follows the member.
    queryKey: ['popups', account],
    queryFn: () => apiGet<{ popups: AdminPopupItem[] }>('/api/popups'),
    enabled,
    staleTime: 5 * 60_000,
  });
}

// M29: the admin composer inside the app (mirrors server /api/admin/app/*; admins only).
export type MessageAudience = { type: 'all' } | { type: 'persona'; persona: 'neutral' | 'entrepreneur' | 'investor' } | { type: 'member'; contactId: number; name: string };
export type MemberHit = { id: number; name: string; email: string; persona: string; personaLabel: string };
export type SentMessage = { post: Post; devices: number; push: { sent: number; failed: number; dropped: number } | null };

export const adminMessagesApi = {
  searchMembers: (q: string) => apiGet<{ members: MemberHit[] }>('/api/admin/app/members', { q }),
  send: (input: { title: string; body: string; audience: MessageAudience }) => apiRequest<SentMessage>('POST', '/api/admin/app/messages', { body: input }),
};
