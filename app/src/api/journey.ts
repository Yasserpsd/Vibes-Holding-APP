import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiGet, apiRequest } from './client';

// M341 «تجربة العضو»: mirrors server/src/journey (checklist.ts, satisfaction.ts, routes.ts).
// Every word these answers carry is already in the app's language: the cards hold no copy of their own.

export type ChecklistStep = { key: string; title: string; hint: string; icon: string; route: string; done: boolean };
export type Checklist = { title: string; subtitle: string; progress: string; hide: string; done: number; total: number; steps: ChecklistStep[] };
type ChecklistAnswer = { checklist: Checklist | null };

export type SatisfactionItem = { subject: string; kind: 'meetup' | 'service'; kindLabel: string; title: string };
export type SatisfactionPending = {
  enabled: boolean;
  question: string;
  noteHint: string;
  send: string;
  skip: string;
  thanks: string;
  noteMax: number;
  items: SatisfactionItem[];
};
export type SatisfactionAnswer = { score: number; note: string; thanks: string; storeReview: boolean };

const CHECKLIST_KEY = ['journey', 'checklist'] as const;
const SATISFACTION_KEY = ['journey', 'satisfaction'] as const;

/** The paid member's steps card; `checklist: null` = nothing to show. A server without the route simply shows nothing. */
export function useChecklist(enabled: boolean) {
  return useQuery({ queryKey: CHECKLIST_KEY, queryFn: () => apiGet<ChecklistAnswer>('/api/journey/checklist'), enabled, staleTime: 30_000, retry: false });
}

/** «إخفاء»: the server remembers it, so the card stays away on every device of this account. */
export function useDismissChecklist() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<{ ok: true }>('POST', '/api/journey/checklist/dismiss'),
    onSuccess: () => queryClient.setQueryData<ChecklistAnswer>(CHECKLIST_KEY, { checklist: null }),
  });
}

/** The open «كيف كانت تجربتك؟» questions of this member (a meetup that passed, a request closed as done). */
export function useSatisfaction(enabled: boolean) {
  return useQuery({ queryKey: SATISFACTION_KEY, queryFn: () => apiGet<SatisfactionPending>('/api/journey/satisfaction'), enabled, staleTime: 60_000, retry: false });
}

/** Answered or skipped: the subject leaves the open list at once (the card keeps its own copy while it says thanks). */
function useCloseSubject() {
  const queryClient = useQueryClient();
  return (subject: string) =>
    queryClient.setQueryData<SatisfactionPending>(SATISFACTION_KEY, (current) => (current ? { ...current, items: current.items.filter((item) => item.subject !== subject) } : current));
}

/** The tap out of 5, or the optional note right after it. */
export function useSatisfactionAnswer() {
  const close = useCloseSubject();
  return useMutation({
    mutationFn: (input: { subject: string; score: number; note?: string }) =>
      apiRequest<{ answer: SatisfactionAnswer }>('POST', '/api/journey/satisfaction/answer', { body: { subject: input.subject, score: input.score, ...(input.note ? { note: input.note } : {}) } }),
    onSuccess: (_result, input) => close(input.subject),
  });
}

/** «تخطٍّ»: this subject is never asked about again. */
export function useSatisfactionDismiss() {
  const close = useCloseSubject();
  return useMutation({
    mutationFn: (subject: string) => apiRequest<{ ok: true }>('POST', '/api/journey/satisfaction/dismiss', { body: { subject } }),
    onSuccess: (_result, subject) => close(subject),
  });
}
