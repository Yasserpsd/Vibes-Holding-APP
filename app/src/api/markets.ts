import { useQuery } from '@tanstack/react-query';

import { apiGet, apiRequest } from '@/api/client';

export type MarketGroup = 'stocks' | 'metals' | 'oil' | 'fx' | 'crypto';

/** Mirrors server/src/markets/service.ts: the server's order is the display order. */
export type MarketQuote = {
  key: string;
  group: MarketGroup;
  label: string;
  labelEn: string;
  unit: string;
  unitEn: string;
  featured?: boolean;
  delayedMin?: number;
  price: number;
  changePct: number;
  gramSar?: number;
  at: string;
};

export type MarketsAnswer = { quotes: MarketQuote[]; source: string; updatedAt: string | null };

/** M178: the server reads every 30 s; open screens follow it. */
const LIVE_MS = 30_000;

export function useMarkets() {
  return useQuery({
    queryKey: ['markets'],
    queryFn: () => apiGet<MarketsAnswer>('/api/markets'),
    staleTime: LIVE_MS,
    refetchInterval: LIVE_MS,
  });
}

/** M306: the member's own gold alert (server/src/markets/gold.ts). `level` is USD per ounce or SAR per 24-karat gram. */
export type GoldAlertMode = 'percent' | 'level';
export type GoldAlertUnit = 'ounce' | 'gram';
export type GoldAlertRule = { on: boolean; mode: GoldAlertMode; percent: number; level: number | null; unit: GoldAlertUnit; lastSentAt: string | null };
/** `silenced`: he turned the notification kind these alerts travel under («رسائل المستشار») off. */
export type GoldAlertAnswer = { rule: GoldAlertRule; silenced: boolean; hours: { from: number; to: number } };

export const goldAlertKey = (account: string | null) => ['gold-alert', account] as const;

export const goldAlertApi = {
  get: () => apiRequest<GoldAlertAnswer>('GET', '/api/markets/gold-alert'),
  /** Only what changed is sent; a plain `{ on: false }` keeps the rule for the day it is turned on again. */
  save: (rule: { on: boolean } & Partial<Pick<GoldAlertRule, 'mode' | 'percent' | 'level' | 'unit'>>) => apiRequest<GoldAlertAnswer>('PUT', '/api/markets/gold-alert', { body: rule }),
};

/** Signed-in accounts only: a guest has no rule to read. */
export function useGoldAlert(account: string | null) {
  return useQuery({ queryKey: goldAlertKey(account), queryFn: goldAlertApi.get, enabled: account !== null, staleTime: 60_000 });
}
