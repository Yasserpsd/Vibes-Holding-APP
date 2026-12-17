import { useQuery } from '@tanstack/react-query';

import { apiGet } from './client';
import { useAccountKey } from './content';

// Mirrors server/src/renewal/service.ts (M299 «قبل التجديد»).
export type RenewalNotice = { id: string; kind: 'hours' | 'renew14' | 'renew3' | 'ended' | 'anniversary' | 'hq_visit'; title: string; body: string; screen: string; at: string };
export type RenewalOverview = { recap: boolean; /** M305: «عامك مع النادي» is offered. */ year?: boolean; daysLeft: number | null; endDate: string | null; notices: RenewalNotice[] };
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

// M305 «عامك مع النادي» (server/src/renewal/service.ts `YearPage`): the member's own numbers since `from`, each
// with the server's words in his language, the greeting while the anniversary is near, and the text he may share.
export type YearLine = { key: string; count: number; text: string };
export type YearPage = {
  available: boolean;
  greeting: { title: string; body: string } | null;
  since: string | null;
  from: string | null;
  years: number;
  lines: YearLine[];
  share: { text: string } | null;
  renew: boolean;
};

/** «عامك مع النادي»: a line with nothing behind it never arrives; `share` is null when there is nothing to tell. */
export function useYear(enabled: boolean) {
  const account = useAccountKey();
  return useQuery({ queryKey: ['renewal', 'year', account], queryFn: () => apiGet<YearPage>('/api/renewal/year'), enabled, staleTime: 60_000 });
}
