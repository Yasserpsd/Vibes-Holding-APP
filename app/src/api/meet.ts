import { useQuery, useQueryClient } from '@tanstack/react-query';

import { apiGet, apiRequest } from './client';

// Mirrors server/src/meet (M365-19 «أوقات تواجدي», M365-8 «اقترح موعد»).
// The privacy rule is the server's: a member's availability windows are sent to that member only. What this app
// ever gets of another member's windows is `suggested` — a few instants a day for the picker's gold chips.

/** A day of the week as JavaScript counts it: 0 = Sunday … 6 = Saturday. `from` / `to` are «HH:MM» on a half hour. */
export type AvailabilityWindow = { days: number[]; from: string; to: string };
export type Availability = { timezone: string; windows: AvailabilityWindow[]; updatedAt: string | null };

export type MeetingState = 'offered' | 'reoffer' | 'confirmed' | 'cancelled' | 'past' | 'expired';
export type Meeting = {
  id: string;
  /** The accepted contact request this meeting belongs to — the address of its screen. */
  requestId: string;
  role: 'requester' | 'listed';
  /** The other member's name. */
  name: string;
  state: MeetingState;
  /** The offered times still ahead (ISO instants), soonest first; empty outside `offered`. */
  slots: string[];
  /** The confirmed time. */
  at: string | null;
  minutes: number;
  round: number;
  cancelledByMe: boolean | null;
  updatedAt: string;
  canOffer: boolean;
  canPick: boolean;
  canAskOther: boolean;
  canCancel: boolean;
};

export type MeetingAnswer = {
  requestId: string;
  role: 'requester' | 'listed';
  name: string;
  meeting: Meeting | null;
  canOffer: boolean;
  minutes: number;
  suggested: string[];
};

/** The phone's own timezone name («Asia/Riyadh»); Riyadh when the system gives none. */
export function deviceTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.includes('/') ? zone : 'Asia/Riyadh';
  } catch {
    return 'Asia/Riyadh';
  }
}

const path = (id: string, action = '') => `/api/meet/requests/${encodeURIComponent(id)}${action}`;

export const meetApi = {
  saveAvailability: (windows: AvailabilityWindow[]) => apiRequest<Availability>('PUT', '/api/meet/availability', { body: { timezone: deviceTimeZone(), windows } }),
  offer: (id: string, slots: string[]) => apiRequest<MeetingAnswer>('POST', path(id, '/offer'), { body: { slots } }),
  pick: (id: string, slot: string) => apiRequest<MeetingAnswer>('POST', path(id, '/pick'), { body: { slot } }),
  otherTimes: (id: string) => apiRequest<MeetingAnswer>('POST', path(id, '/other-times')),
  cancel: (id: string) => apiRequest<MeetingAnswer>('POST', path(id, '/cancel')),
};

export function useAvailability(enabled: boolean) {
  return useQuery({ queryKey: ['meet', 'availability'], queryFn: () => apiGet<Availability>('/api/meet/availability'), enabled, staleTime: 60_000 });
}

/** His meetings, running and lately ended. An older server has no such route: the lists then show no meeting line. */
export function useMeetings(enabled: boolean) {
  return useQuery({ queryKey: ['meet', 'meetings'], queryFn: () => apiGet<{ meetings: Meeting[] }>('/api/meet/meetings'), enabled, staleTime: 30_000, retry: false });
}

export function useMeeting(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['meet', 'request', id],
    queryFn: () => apiGet<MeetingAnswer>(path(id ?? ''), { tz: deviceTimeZone() }),
    enabled: enabled && Boolean(id),
    staleTime: 15_000,
    retry: false,
  });
}

/** Every meeting list and screen reads again after a step (offered, picked, cancelled) or a meeting notification. */
export function useMeetRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ['meet'] });
}
