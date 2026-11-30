import { useQuery } from '@tanstack/react-query';

import { useAuth } from '@/auth/AuthProvider';

import { apiGet, apiRequest } from './client';

// Mirrors server/src/hq/service.ts and server/src/content/hq.ts.
export type HqContent = {
  title: string;
  intro: string;
  address: string;
  mapUrl: string;
  tourVideoId: string;
  facilities: string[];
  rules: string[];
  memberOnlyText: string;
  guestText: string;
  hours: { days: number[]; open: string; close: string; slotMinutes: number };
  leadDays: number;
  maxDaysAhead: number;
  purposes: string[];
  /** M109a: the annual office/meeting-room hours wallet size; an older server sends none. */
  walletHours?: number;
  updatedAt: string;
};

/** M109a: the two hours-wallet space types. */
export type HqSpace = 'office' | 'meeting';

/** M109a: the member's annual hours wallet (live counter). */
export type HqWallet = { total: number; used: number; pending: number; remaining: number };

export type HqAccess = 'guest' | 'locked' | 'expired' | 'member';

export type HqOverview = {
  content: HqContent;
  access: HqAccess;
  lockedText: string | null;
  days: { date: string; weekday: number }[];
  times: string[];
  /** M81: the owner's HQ photos (dashboard uploads); an older server sends none. */
  photos?: string[];
};

export type VisitStatus = 'pending' | 'confirmed' | 'rejected' | 'cancelled';

export type Visit = {
  id: string;
  date: string;
  time: string;
  endTime: string;
  purpose: string;
  note: string;
  status: VisitStatus;
  createdAt: string;
  decidedAt: string | null;
  adminNote: string | null;
  hasPass: boolean;
  slotStart: string;
  slotEnd: string;
  cancellable: boolean;
  /** M109a: the hours-wallet booking parts; an older server (or a plain visit) sends none/1. */
  space?: HqSpace | null;
  hours?: number;
};

export type AdminVisit = Visit & { contactId: number; name: string; phone: string; email: string };

export type PassState = 'upcoming' | 'active' | 'expired';

export type Pass = { visit: Visit; name: string; code: string; qr: string; validFrom: string; validTo: string; state: PassState };

/** M294: my place in the waiting line of a full time (`waiting`), or the time held for me until `holdUntil` (`offered`). */
export type HqWaitlist = { id: string; place: number; state: 'waiting' | 'offered'; holdUntil: string | null };
export type HqWaiting = HqWaitlist & { date: string; time: string; endTime: string; space: HqSpace | null; hours: number };

/** M294: `available` is for me (a time held for me is mine); `waitable` = full, and I may wait for it; an older server sends neither `waitable` nor `waitlist`. */
export type Slot = { time: string; endTime: string; available: boolean; waitable?: boolean; waitlist?: HqWaitlist | null };

export type VerifyResult = { valid: boolean; state: PassState | 'unknown'; visit: AdminVisit | null; text: string };

export const hqApi = {
  overview: () => apiGet<HqOverview>('/api/hq'),
  slots: (date: string, space?: HqSpace, hours?: number) => apiGet<{ date: string; slots: Slot[] }>('/api/hq/slots', { date, space, hours }),
  myVisits: () => apiGet<{ visits: Visit[] }>('/api/hq/visits'),
  // M109a: the live annual hours counter.
  wallet: () => apiGet<{ wallet: HqWallet }>('/api/hq/wallet'),
  book: (input: { date: string; time: string; purpose: string; note: string; space?: HqSpace; hours?: number }) =>
    apiRequest<{ visit: Visit }>('POST', '/api/hq/visits', { body: input }),
  cancel: (id: string) => apiRequest<{ visit: Visit }>('POST', `/api/hq/visits/${encodeURIComponent(id)}/cancel`, { body: {} }),
  pass: (id: string) => apiGet<{ pass: Pass }>(`/api/hq/visits/${encodeURIComponent(id)}/pass`),
  // M294: the waiting line of a full time — my places, join one, leave one.
  waitlist: () => apiGet<{ waitlist: HqWaiting[] }>('/api/hq/waitlist'),
  joinWaitlist: (input: { date: string; time: string; space?: HqSpace; hours?: number }) => apiRequest<{ waitlist: HqWaiting }>('POST', '/api/hq/waitlist', { body: input }),
  leaveWaitlist: (id: string) => apiRequest<{ ok: true }>('DELETE', `/api/hq/waitlist/${encodeURIComponent(id)}`),
  adminVisits: (status?: VisitStatus) => apiGet<{ visits: AdminVisit[] }>('/api/admin/hq/visits', { status }),
  decide: (id: string, status: 'confirmed' | 'rejected', note: string) =>
    apiRequest<{ visit: AdminVisit }>('POST', `/api/admin/hq/visits/${encodeURIComponent(id)}/decision`, { body: { status, note } }),
  verify: (code: string) => apiRequest<VerifyResult>('POST', '/api/admin/hq/verify', { body: { code } }),
};

function useAccountKey(): string {
  const { status, me } = useAuth();
  return status === 'signedIn' && me ? `${me.id}:${me.membership.status}` : 'guest';
}

export function useHq() {
  const account = useAccountKey();
  return useQuery({ queryKey: ['hq', 'overview', account], queryFn: hqApi.overview, staleTime: 5 * 60_000 });
}

export function useMyVisits(enabled: boolean) {
  const account = useAccountKey();
  return useQuery({ queryKey: ['hq', 'visits', account], queryFn: hqApi.myVisits, enabled, staleTime: 30_000 });
}

/** M294: my places in the waiting lines (a held one first). */
export function useHqWaitlist(enabled: boolean) {
  const account = useAccountKey();
  return useQuery({ queryKey: ['hq', 'waitlist', account], queryFn: hqApi.waitlist, enabled, staleTime: 30_000 });
}

export function useHqSlots(date: string | null, space?: HqSpace | null, hours?: number) {
  // M294: the grid is the viewer's own (a time held for him, his place in a line), so the key carries the account.
  const account = useAccountKey();
  return useQuery({
    queryKey: ['hq', 'slots', date, space ?? 'visit', hours ?? 1, account],
    queryFn: () => hqApi.slots(date ?? '', space ?? undefined, space ? hours : undefined),
    enabled: Boolean(date),
    staleTime: 15_000,
  });
}

/** M109a: the member's live remaining-hours counter. */
export function useHqWallet(enabled: boolean) {
  const account = useAccountKey();
  return useQuery({ queryKey: ['hq', 'wallet', account], queryFn: hqApi.wallet, enabled, staleTime: 30_000 });
}

export function usePass(id: string | undefined) {
  return useQuery({ queryKey: ['hq', 'pass', id], queryFn: () => hqApi.pass(id ?? ''), enabled: Boolean(id), staleTime: 60_000 });
}

export function useAdminVisits(status: VisitStatus | undefined, enabled: boolean) {
  return useQuery({ queryKey: ['hq', 'admin', status ?? 'all'], queryFn: () => hqApi.adminVisits(status), enabled, staleTime: 15_000 });
}
