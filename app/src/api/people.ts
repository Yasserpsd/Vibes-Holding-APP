import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiGet, apiRequest } from './client';

// M11 «شخصية ومسيرة» — mirrors server/src/profiles/routes.ts.
export type PersonLink = { label: string; url: string };
export type Person = { id: string; name: string; title: string; company: string; photo: string | null };
/** M73: the spotlight sections (owner, 2026-10-16); an older server sends none of them. */
export type SpotlightFields = { specialty?: string; city?: string; achievements?: string[]; benefit?: string[]; seeking?: string; phone?: string; email?: string };
export type PersonFull = Person & SpotlightFields & { bio: string; milestones: string[]; links: PersonLink[]; /** M205: «عضوية شرفية», answered by the server from the hub; absent before M205. */ honorary?: boolean };
export type PeopleAnswer = { intro: string; people: Person[] };

export type ProfileStatus = 'pending' | 'approved' | 'rejected';
export type MyProfileFields = SpotlightFields & { name: string; title: string; company: string; bio: string; milestones: string[]; links: PersonLink[]; photo: string | null };
/** `appliedAt` (M345): when the member last sent his words; null on an older row, absent on an older server. */
export type MyProfile = { id: string; status: ProfileStatus; fields: MyProfileFields; draft: MyProfileFields | null; note: string; appliedAt?: string | null };
export type ApplyInput = {
  title: string;
  company: string;
  specialty: string;
  city: string;
  bio: string;
  milestones: string[];
  achievements: string[];
  benefit: string[];
  seeking: string;
  phone: string;
  email: string;
  links: PersonLink[];
};

export function usePeople() {
  return useQuery({
    queryKey: ['people'],
    queryFn: () => apiGet<PeopleAnswer>('/api/people'),
    staleTime: 60_000,
  });
}

export function usePerson(id: string | undefined) {
  return useQuery({
    queryKey: ['person', id],
    queryFn: () => apiGet<{ person: PersonFull }>(`/api/people/${encodeURIComponent(id ?? '')}`),
    enabled: Boolean(id),
    staleTime: 60_000,
  });
}

export function useMyProfile(enabled: boolean) {
  return useQuery({
    queryKey: ['profile', 'mine'],
    queryFn: () => apiGet<{ intro: string; profile: MyProfile | null }>('/api/profiles/me'),
    enabled,
  });
}

export function useApplyProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ApplyInput) => apiRequest<{ profile: MyProfile }>('POST', '/api/profiles/apply', { body: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['profile', 'mine'] });
      void queryClient.invalidateQueries({ queryKey: ['people'] });
      // M345: the receipt reads the request's number and state from the member's timeline.
      void queryClient.invalidateQueries({ queryKey: ['requests', 'mine'] });
    },
  });
}
