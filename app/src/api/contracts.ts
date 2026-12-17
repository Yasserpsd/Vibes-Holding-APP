import { useQuery } from '@tanstack/react-query';

import { apiGet } from './client';

// M365-18 «نماذج العقود» — mirrors server/src/contracts/routes.ts. The list is for signed-in accounts and carries
// no file link: the link is asked for on tap, lives for a short while and is never cached.
export type ContractKind = 'nda' | 'mou' | 'other';
export type ContractTemplate = { id: string; title: string; description: string; kind: ContractKind };
export type ContractLibrary = { note: string; items: ContractTemplate[] };

/**
 * `['content', …]`: the dashboard's «content» bump refreshes it. A disabled query still hands out a cached answer,
 * so callers check the sign-in themselves before showing anything.
 */
export function useContracts(signedIn: boolean) {
  return useQuery({
    queryKey: ['content', 'contracts'],
    queryFn: () => apiGet<ContractLibrary>('/api/contracts'),
    enabled: signedIn,
    staleTime: 60_000,
  });
}

export const contractFile = (id: string) => apiGet<{ title: string; url: string }>(`/api/contracts/${id}/file`);
