import { useQuery, useQueryClient } from '@tanstack/react-query';

import { apiGet, apiRequest } from './client';

// Mirrors server/src/directory (M295): the members directory, the introduction request and the QR card.
// The privacy rule is the server's: a card holds only what its member published, and a contact detail reaches
// this app only after an acceptance. M295b (owner, 2026-11-30): at an acceptance each side receives the other's
// WhatsApp number by itself; the e-mail only when its owner ticked it.

/**
 * M308 (owner, 2026-11-30: «يظهر في دليل الأعضاء الأسم و الفئة فقط»): in the directory a card is the name and the
 * category. The server sends `jobTitle`, `headline` and `interests` EMPTY until the two members are introduced
 * (the club's team approved, then the listed member accepted); the app draws whatever it is given.
 */
export type DirectoryCard = {
  /** The card's own random id: not an account number, and it opens nothing but this card. */
  id: string;
  name: string;
  persona: string;
  personaLabel: string;
  jobTitle: string;
  headline: string;
  interests: { key: string; label: string }[];
  /** M315: his picture, the iso2 of his country (the flag) and the annual-membership «VIP» mark. Absent on an older server. */
  photo?: string;
  country?: string;
  /** The round flag picture of his country (the server's own drawing: the same on every phone). */
  flag?: string;
  vip?: boolean;
};

/** The one detail a member still chooses to pass: his e-mail (off unless ticked). */
export type ShareChoice = { email: boolean };
export type SharedContact = { whatsapp?: string; email?: string };

/** A guest (`guest`) or an account without an active membership (`membership`): no member is in the answer. */
export type DirectoryLock = { locked: true; reason: 'guest' | 'membership' };
/**
 * M329: what the locked page draws under its blur — faces of the server's picture library, the same for everyone
 * and never a member's. Absent on an older server (the page then draws plain silhouettes).
 */
export type DirectoryPreview = { faces: string[] };

/**
 * M330: how many members each filter tile opens — counted by the server before any search, the reader himself left
 * out. Absent on an older server (the tiles then show their names alone).
 */
export type DirectoryCounts = { all: number; investor: number; entrepreneur: number; neutral: number };

export type DirectoryList =
  | (DirectoryLock & { members: []; preview?: DirectoryPreview })
  | { locked: false; members: DirectoryCard[]; counts?: DirectoryCounts; me: { listed: boolean; visible?: boolean; hidden: boolean; incoming: number; daily: { limit: number; left: number } } };

export type CardRelation = 'none' | 'sent' | 'incoming' | 'accepted';
/**
 * M327 (owner, 2026-12-02: «لو حد بعتلي طلب تواصل اقدر ادخل اشوف كل بياناته معادا واتس اب فقط»): the requester's
 * profile as the member he asked reads it — the rest of his account, his country by name, his note. The server
 * sends it only on the card of a member who asked THIS account, and cuts every way to reach him out of it until
 * the acceptance (the number itself is in `contact`, null before it).
 */
export type CardAbout = { company: string; city: string; bio: string; memberType: 'individual' | 'company' | ''; website: string; social: string; countryName: string; note: string; askedAt: string };
export type CardView = {
  card: DirectoryCard;
  relation: CardRelation;
  requestId: string | null;
  contact: SharedContact | null;
  viaManagement: boolean;
  /** M314c: false = the request button is not offered on this card. */
  canAsk?: boolean;
  /** M327: absent on an older server; null on every card that is not a requester's. */
  about?: CardAbout | null;
};
export type CardAnswer = DirectoryLock | ({ locked: false } & CardView);
/** What a scanned QR opens; `self` = the member scanned his own code. */
export type ScannedAnswer = DirectoryLock | { locked: false; self: true } | ({ locked: false; self: false } & CardView);

export type MyDirectory = {
  eligible: boolean;
  /** He has a saved card — shown, or hidden by his own switch. */
  listed: boolean;
  /** M308: his own show / hide switch. Hidden, the card is shown to nobody and nobody can ask him; its text is kept. */
  visible: boolean;
  /** The club's team stopped the card from showing. */
  hidden: boolean;
  account: { name: string; persona: string; personaLabel: string; jobTitle: string };
  /** His account holds a number proven on WhatsApp, so an acceptance passes it; false = the club's team introduces him. */
  numberPasses: boolean;
  profile: { headline: string; interests: string[]; share: ShareChoice } | null;
  card: { id: string; url: string; qr: string } | null;
  incoming: number;
  daily: { limit: number; left: number };
};

export type IntroRequest = {
  id: string;
  direction: 'incoming' | 'outgoing';
  state: 'pending' | 'accepted';
  member: { id: string | null; name: string; persona: string; personaLabel: string; jobTitle: string; photo?: string; country?: string; flag?: string; vip?: boolean };
  note: string;
  createdAt: string;
  decidedAt: string | null;
  contact: SharedContact | null;
  viaManagement: boolean;
};
export type IntroRequests = { incoming: IntroRequest[]; outgoing: IntroRequest[] };

export type JoinInput = { headline: string; interests: string[]; share: ShareChoice };

export const directoryApi = {
  join: (input: JoinInput) => apiRequest<MyDirectory>('PUT', '/api/directory/me', { body: input }),
  /** M308: show or hide the saved card. */
  setVisible: (visible: boolean) => apiRequest<MyDirectory>('PUT', '/api/directory/me/visible', { body: { visible } }),
  /** Deletes the card and its QR for good (hiding keeps them). */
  leave: () => apiRequest<MyDirectory>('DELETE', '/api/directory/me'),
  renewCode: () => apiRequest<MyDirectory>('POST', '/api/directory/me/token'),
  // M352: `pledge` = he read the business-only notice and tapped its pledge; the server keeps the moment with the request.
  ask: (to: string, note: string, share: ShareChoice) => apiRequest<{ ok: true }>('POST', '/api/directory/requests', { body: { to, note, share, pledge: true } }),
  decide: (id: string, accept: boolean) => apiRequest<IntroRequests>('POST', `/api/directory/requests/${encodeURIComponent(id)}/${accept ? 'accept' : 'decline'}`),
};

/** The list, searched by name or category (M308: a card shows nothing else, so nothing else is searched). */
// M309: `persona` narrows it to one category ('' = all); the server puts paid members first.
export function useDirectory(q: string, persona: string, enabled: boolean) {
  return useQuery({
    queryKey: ['directory', 'list', q, persona],
    queryFn: () => apiGet<DirectoryList>('/api/directory', persona ? { q, persona } : { q }),
    enabled,
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });
}

export function useMyDirectory(enabled: boolean) {
  return useQuery({ queryKey: ['directory', 'me'], queryFn: () => apiGet<MyDirectory>('/api/directory/me'), enabled, staleTime: 30_000 });
}

export function useDirectoryMember(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['directory', 'member', id],
    queryFn: () => apiGet<CardAnswer>(`/api/directory/members/${encodeURIComponent(id ?? '')}`),
    enabled: enabled && Boolean(id),
    retry: false,
  });
}

export function useScannedCard(token: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['directory', 'scan', token],
    queryFn: () => apiGet<ScannedAnswer>(`/api/directory/card/${encodeURIComponent(token ?? '')}`),
    enabled: enabled && Boolean(token),
    retry: false,
  });
}

export function useIntroRequests(enabled: boolean) {
  return useQuery({ queryKey: ['directory', 'requests'], queryFn: () => apiGet<IntroRequests>('/api/directory/requests'), enabled, staleTime: 15_000 });
}

/** Every directory screen reads again after a change (joined, left, asked, answered). */
export function useDirectoryRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ['directory'] });
}

/**
 * M344 «أعضاء يستحقون التعارف»: a few cards of the directory the server offers this member for the week — the same
 * public cards as the list (name, category, picture), never a reason, never anything about what a member does.
 * Locked exactly like the directory itself. An older server has no such route: the row then stays away.
 */
export type DirectorySuggestions = (DirectoryLock & { members: [] }) | { locked: false; week: string; members: DirectoryCard[] };

export function useDirectorySuggestions(enabled: boolean) {
  return useQuery({ queryKey: ['directory', 'suggestions'], queryFn: () => apiGet<DirectorySuggestions>('/api/directory/suggestions'), enabled, staleTime: 5 * 60_000, retry: false });
}
