import { useQuery } from '@tanstack/react-query';

import { apiGet } from './client';

// Mirrors server/src/requests/model.ts (M138 «متابعة طلباتي»): one shape for every operation the member started.
export type RequestKind = 'card' | 'hq' | 'service' | 'workshop' | 'form' | 'golden' | 'agenda' | 'persona' | 'profile' | 'deletion' | 'payment';
export type RequestStatus = 'pending' | 'in_progress' | 'done' | 'rejected' | 'cancelled';

export type MemberRequest = {
  kind: RequestKind;
  id: string;
  title: string;
  titleEn: string;
  status: RequestStatus;
  /** The short number the member quotes (the invoice number for a payment). */
  number: string;
  createdAt: string;
  updatedAt: string | null;
  /** `key` (M345): a form answer's own field key; a server before M345 sends none. */
  rows: { label: string; labelEn: string; value: string; key?: string }[];
  /** The administration's note on a decision. */
  note: string | null;
  /** The in-app route that shows this request; null = nothing beyond the timeline. */
  screen: string | null;
  amountSar: number | null;
  invoiceNo: number | null;
  /** The card delivery: «بدون رسوم». */
  noFee: boolean;
};

/** M345: the form a `form` request belongs to — the server names it in the request's own page (`/form/<key>`). */
export function formKeyOfRequest(request: Pick<MemberRequest, 'kind' | 'screen'>): string | null {
  const prefix = '/form/';
  return request.kind === 'form' && request.screen?.startsWith(prefix) ? decodeURIComponent(request.screen.slice(prefix.length)) || null : null;
}

/** M345: a request the management has answered (the last step of its line). */
export function isAnswered(status: RequestStatus): boolean {
  return status === 'done' || status === 'rejected' || status === 'cancelled';
}

/** M345: the page that shows one request in full — its number, what was sent, its line and the management's reply. */
export function receiptHref(kind: 'form' | 'profile', id: string, options: { fresh?: boolean; from?: 'list' } = {}): string {
  return `/requests/receipt?kind=${kind}&id=${encodeURIComponent(id)}${options.fresh ? '&fresh=1' : ''}${options.from ? `&from=${options.from}` : ''}`;
}

export const requestsApi = {
  mine: () => apiGet<{ requests: MemberRequest[] }>('/api/me/requests'),
};

export function useMyRequests(enabled: boolean) {
  return useQuery({ queryKey: ['requests', 'mine'], queryFn: requestsApi.mine, enabled, staleTime: 15_000 });
}
