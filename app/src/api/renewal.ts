import { useQuery } from '@tanstack/react-query';

import { apiGet } from './client';
import { useAccountKey } from './content';

// Mirrors server/src/renewal/service.ts (M299 «قبل التجديد»).
export type RenewalNotice = { id: string; kind: 'hours' | 'renew14' | 'renew3' | 'ended'; title: string; body: string; screen: string; at: string };
export type RenewalOverview = { recap: boolean; daysLeft: number | null; endDate: string | null; notices: RenewalNotice[] };
export type RecapLineKey = 'meetups' | 'hqVisits' | 'hqHours' | 'partnerships' | 'projects' | 'services' | 'days';
export type Recap = { available: boolean; endDate: string | null; daysLeft: number | null; lines: { key: RecapLineKey; count: number }[]; action: { screen: string } };

/** Whether the recap is offered now (the membership's last weeks) and the reminders that still stand (the inbox trace). */
export function useRenewal(enabled: boolean) {
  const account = useAccountKey();
  return useQuery({ queryKey: ['renewal', 'overview', account], queryFn: () => apiGet<RenewalOverview>('/api/renewal'), enabled, staleTime: 5 * 60_000 });
}

/** «حصاد عضويتك»: the member's own numbers; a line with nothing behind it never arrives. */
export function useRecap(enabled: boolean) {
  const account = useAccountKey();
  return useQuery({ queryKey: ['renewal', 'recap', account], queryFn: () => apiGet<Recap>('/api/renewal/recap'), enabled, staleTime: 60_000 });
}
