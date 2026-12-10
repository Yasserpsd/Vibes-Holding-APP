import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiGet, apiRequest } from './client';

// M344 «هل تواصلت مع صاحب المشروع؟»: mirrors server/src/projectsBank/unlockFollowUp.ts. A week after the member
// unlocked a project from the app, the server opens ONE question about it; his tap is final. The answers here carry
// the project's id and public title only — never the founder's contact data (rule 4).

export type FollowUpAnswer = 'yes' | 'not_yet' | 'no';
export type FollowUpItem = { projectId: number; title: string; askedAt: string };

/** Keyed by account, so one member's open questions never show under another sign-in on the same phone. */
const followUpsKey = (account: string) => ['projects', 'followups', account] as const;

/** The questions that wait for this member. An older server has no such route: the card then stays away. */
export function useUnlockFollowUps(account: string | null) {
  return useQuery({
    queryKey: followUpsKey(account ?? ''),
    queryFn: () => apiGet<{ items: FollowUpItem[] }>('/api/projects/followups'),
    enabled: Boolean(account),
    staleTime: 60_000,
    retry: false,
  });
}

export function useAnswerFollowUp(account: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { projectId: number; answer: FollowUpAnswer }) =>
      apiRequest<{ ok: true; answer: FollowUpAnswer }>('POST', `/api/projects/${encodeURIComponent(String(input.projectId))}/followup`, { body: { answer: input.answer } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: followUpsKey(account ?? '') }),
  });
}
