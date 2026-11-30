import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiGet, apiRequest } from './client';
import { useAccountKey } from './content';
import type { Payment } from './payments';

// M41 «أجندة النادي» — mirrors server/src/agenda/routes.ts.
export type AgendaMode = 'hq' | 'online' | 'both';
export type AgendaAttendance = 'hq' | 'online';

export type AgendaEvent = {
  id: string;
  title: string;
  blurb: string;
  date: string;
  /** M70: every day the event runs (a multi-day workshop); an older server sends none. */
  dates?: string[];
  time: string;
  endTime: string;
  place: string;
  mode: AgendaMode;
  feeSar: number;
  /** M182e: the pre-support list price (struck through in the UI); 0/absent = none. */
  originalFeeSar?: number;
  /** M107: the member price (0 = ضمن العضوية), what THIS viewer pays, and the membership saving. */
  memberFeeSar?: number;
  myFeeSar?: number;
  savingsSar?: number;
  /** M107: the unified interest keys this event suits. */
  interests?: string[];
  open: boolean;
  /** My registration, when I am signed in and registered. */
  mine: { attendance: AgendaAttendance; paid: boolean } | null;
  /** M294: I may cancel my confirmed booking myself (nothing paid for it, not started); an older server sends none. */
  cancellable?: boolean;
  /** M294: the in-person seats are taken for me (online attendance, where the event has it, stays open); an older server sends none. */
  full?: boolean;
  /** M294: my place in the waiting line, or the seat held for me. */
  waitlist?: AgendaWaitlist | null;
  /** True when THIS viewer pays a fee. */
  mustPay: boolean;
  /** Only for a confirmed online attendee. */
  onlineUrl: string | null;
  /** M77: the big hero image above the details; an older server sends none. */
  imageUrl?: string | null;
  /** M167: the square card image for the cards outside the event page; an older server sends none. */
  coverUrl?: string | null;
  /** M77: the event's last day has passed — listed faded; an older server sends none. */
  past?: boolean;
  /** M191: the workshop recordings' titles (the videos come only through the members-only endpoint). */
  recordings?: { title: string; image?: string }[];
  /** M192: the slides' titles (the PDFs come only through the members-only endpoint). */
  files?: { title: string }[];
  /** M301: may I invite a guest, and the request I already made; an older server sends none. */
  guest?: AgendaGuestView;
  /** M301: `ask` while the one question after attending waits for my answer. */
  feedback?: 'ask' | null;
};

/** M301: `pending` = under review, `waiting` = approved and waiting for a seat, `approved` = seated (I hold the guest ticket). */
export type AgendaGuestState = 'pending' | 'waiting' | 'approved' | 'declined' | 'cancelled';
export type AgendaGuestView = { canInvite: boolean; mine: { id: string; name: string; state: AgendaGuestState } | null };

/** M294: `waiting` = my number among those still waiting; `offered` = a seat is held for me until `holdUntil`. */
export type AgendaWaitlist = { id: string; place: number; state: 'waiting' | 'offered'; holdUntil: string | null };

export type AgendaRegisterAnswer = {
  registration: { id: string; attendance: AgendaAttendance; paid: boolean };
  payment: Payment | null;
};

/** M107: what a code does to this viewer's fee, and the confirmed attendee's QR ticket. */
export type AgendaDiscount = { code: string; percent: number; amountBefore: number; amountAfter: number };
export type AgendaTicket = {
  event: { id: string; title: string; date: string; dates: string[]; time: string; endTime: string; place: string };
  name: string;
  attendance: AgendaAttendance;
  attendanceLabel: string;
  code: string;
  qr: string;
  state: 'upcoming' | 'active' | 'expired';
  /** M301: on a guest ticket, the member who invited the guest. */
  guestOf?: string;
};

// The fees, `mine`, `mustPay`, the ticket and the recordings differ per account (and per membership status), so every
// agenda key carries the account: a guest who signs in never sees the guest prices from a cache still fresh.
export function useAgenda() {
  const account = useAccountKey();
  return useQuery({
    queryKey: ['agenda', 'list', account],
    queryFn: () => apiGet<{ events: AgendaEvent[] }>('/api/agenda'),
    staleTime: 30_000,
  });
}

export function useAgendaEvent(id: string | undefined) {
  const account = useAccountKey();
  return useQuery({
    queryKey: ['agenda', 'event', id, account],
    queryFn: () => apiGet<{ event: AgendaEvent }>(`/api/agenda/${encodeURIComponent(id ?? '')}`),
    enabled: Boolean(id),
    staleTime: 15_000,
  });
}

export function useRegisterAgenda() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { eventId: string; attendance: AgendaAttendance; discountCode?: string }) =>
      apiRequest<AgendaRegisterAnswer>('POST', `/api/agenda/${encodeURIComponent(input.eventId)}/register`, {
        body: { attendance: input.attendance, ...(input.discountCode ? { discountCode: input.discountCode } : {}) },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['agenda'] });
      void queryClient.invalidateQueries({ queryKey: ['payments'] });
    },
  });
}

/** M294: join the waiting line of a full event, leave it (a held seat then goes to the next), or cancel my own booking (only one I paid nothing for). */
export function useAgendaSeat() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { eventId: string; action: 'join' | 'leave' | 'cancel' }): Promise<{ waitlist?: AgendaWaitlist; ok?: true }> => {
      const base = `/api/agenda/${encodeURIComponent(input.eventId)}`;
      if (input.action === 'join') return apiRequest('POST', `${base}/waitlist`, { body: {} });
      if (input.action === 'leave') return apiRequest('DELETE', `${base}/waitlist`);
      return apiRequest('POST', `${base}/cancel`, { body: {} });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['agenda'] });
      void queryClient.invalidateQueries({ queryKey: ['requests'] });
    },
  });
}

/** M107 «تحقق من الكود»: previews a discount code against this event's fee for me. */
export function useAgendaDiscount() {
  return useMutation({
    mutationFn: (input: { eventId: string; code: string }) =>
      apiRequest<AgendaDiscount>('POST', `/api/agenda/${encodeURIComponent(input.eventId)}/discount`, { body: { code: input.code } }),
  });
}

/** M301 «دعوة ضيف»: ask to bring one guest on my confirmed in-person booking, or take the request back. */
export function useAgendaGuest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { eventId: string; action: 'invite'; name: string; phone: string } | { eventId: string; action: 'withdraw' }): Promise<{ guest?: AgendaGuestView; ok?: true }> => {
      const url = `/api/agenda/${encodeURIComponent(input.eventId)}/guest`;
      return input.action === 'invite' ? apiRequest('POST', url, { body: { name: input.name, phone: input.phone } }) : apiRequest('DELETE', url);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['agenda'] });
    },
  });
}

/** M301 «سؤال واحد بعد الحضور»: my one answer; an unhappy answer may carry (or be followed once by) a short note for the management. */
export function useAgendaFeedback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { eventId: string; happy: boolean; text?: string }) =>
      apiRequest<{ answer: { happy: boolean; text: string | null } }>('POST', `/api/agenda/${encodeURIComponent(input.eventId)}/feedback`, {
        body: { happy: input.happy, ...(input.text ? { text: input.text } : {}) },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['agenda'] });
    },
  });
}

/** M301: the door check of an event ticket (app admin accounts): the member's own ticket or a guest ticket. */
export type AgendaVerifyResult = { valid: boolean; text: string; attendee: { name: string; phone: string; attendance: AgendaAttendance; eventTitle: string; guestOf?: string } | null };
export const verifyAgendaTicket = (code: string) => apiRequest<AgendaVerifyResult>('POST', '/api/admin/agenda/verify', { body: { code } });

/** M107: the confirmed attendee's ticket (QR). M301: `guest` asks for the guest ticket I hold beside my own. */
export function useAgendaTicket(eventId: string | undefined, enabled: boolean, guest = false) {
  const account = useAccountKey();
  return useQuery({
    queryKey: ['agenda', guest ? 'guest-ticket' : 'ticket', eventId, account],
    queryFn: () => apiGet<{ ticket: AgendaTicket }>(`/api/agenda/${encodeURIComponent(eventId ?? '')}/${guest ? 'guest-ticket' : 'ticket'}`),
    enabled: Boolean(eventId) && enabled,
    staleTime: 60_000,
  });
}

export type AgendaRecordingLink = { title: string; url: string; poster: string };
export type AgendaFileLink = { title: string; url: string };

/** M191: the workshop recordings' playable links — the server answers them to ACTIVE annual members only. */
export function useAgendaRecordings(eventId: string | undefined, enabled: boolean) {
  const account = useAccountKey();
  return useQuery({
    queryKey: ['agenda', 'recordings', eventId, account],
    queryFn: () => apiGet<{ recordings: AgendaRecordingLink[]; files?: AgendaFileLink[] }>(`/api/agenda/${encodeURIComponent(eventId ?? '')}/recordings`),
    enabled: Boolean(eventId) && enabled,
    // The CDN links are signed for hours; refresh well before they lapse.
    staleTime: 5 * 60_000,
  });
}

/** M167: the picture a CARD shows (home strip, agenda list, inbox row): the square cover, else the wide hero. */
export function cardImageOf(event: Pick<AgendaEvent, 'coverUrl' | 'imageUrl'>): string | null {
  return event.coverUrl || event.imageUrl || null;
}
