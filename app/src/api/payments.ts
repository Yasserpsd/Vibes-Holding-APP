import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { useAuth } from '@/auth/AuthProvider';
import { t } from '@/i18n';

import { apiGet, apiRequest } from './client';

// Mirrors server/src/payments/service.ts (PublicPayment).
export type PaymentStatus = 'created' | 'paid' | 'failed';

export type Payment = {
  id: string;
  serviceKey: string;
  serviceTitle: string;
  /** M239: `original` is the member's own text when `value` is its English for display. */
  answers: { key: string; label: string; value: string; original?: string }[];
  /** M359: the priced choice of the service this payment is for; an older server (or a service without choices) sends none. */
  optionKey?: string | null;
  amount: number;
  currency: string;
  memberPrice: boolean;
  status: PaymentStatus;
  /** M107: `code` = confirmed by a 100% discount code, no gateway and no checkout. */
  /** `hub` = a payment made on the club's websites, listed here with an empty `checkoutUrl` (server M132). */
  provider: 'paymob' | 'moyasar' | 'mock' | 'code' | 'hub';
  /** M107: the discount applied, when any. */
  discountCode?: string | null;
  discountPercent?: number | null;
  preDiscountSar?: number | null;
  checkoutUrl: string;
  transactionId: string | null;
  failureReason: string | null;
  /** M110: set once the payment is paid; the invoice lives at /pay/invoice/<id> on the server. */
  invoiceNo?: number | null;
  createdAt: string;
  paidAt: string | null;
  failedAt: string | null;
};

export const paymentsApi = {
  /** M359: `option` = the priced choice picked on the service page; the server charges that choice's price. */
  start: (serviceKey: string, answers: Record<string, string>, discountCode?: string, option?: string) =>
    apiRequest<{ payment: Payment }>('POST', '/api/payments', { body: { serviceKey, answers, ...(discountCode ? { discountCode } : {}), ...(option ? { option } : {}) } }),
  get: (id: string) => apiGet<{ payment: Payment }>(`/api/payments/${encodeURIComponent(id)}`),
  list: () => apiGet<{ payments: Payment[] }>('/api/payments'),
  /** M107: previews a discount code against an amount before paying. */
  checkDiscount: (code: string, amount: number) =>
    apiRequest<{ code: string; percent: number; amountBefore: number; amountAfter: number }>('POST', '/api/discounts/check', { body: { code, amount } }),
};

/** M176: this month's automatic code (NOVDEAL…), shown already applied on every priced screen. */
export type MonthlyDeal = { code: string; percent: number; endsAt: string };

/**
 * M359 (owner, 2026-12-12): the month's code is for non-members only — the server answers «no deal» to an annual
 * member. The answer follows the account, so it is kept per account and per membership state: signing in, or
 * subscribing, asks again instead of showing the previous viewer's badge.
 */
export function useMonthlyDeal(): MonthlyDeal | null {
  const { me } = useAuth();
  const query = useQuery({
    queryKey: ['discounts', 'active', me?.id ?? 0, me?.membership.status ?? 'guest'],
    queryFn: () => apiGet<{ monthly: MonthlyDeal | null }>('/api/discounts/active'),
    staleTime: 60 * 60_000,
  });
  return query.data?.monthly ?? null;
}

/** How long an open screen keeps asking about a payment that is still `created`. */
const PAYMENT_POLL_MS = 10 * 60_000;

/**
 * One payment; polls every few seconds while the gateway's callback is still awaited.
 * An abandoned checkout stops being asked about after ten minutes on the screen: the last state stays,
 * and opening the screen again (or pulling to refresh) asks the server again.
 */
export function usePayment(id: string | undefined) {
  const [openedAt] = useState(() => Date.now());
  return useQuery({
    queryKey: ['payments', 'one', id],
    queryFn: () => paymentsApi.get(id ?? ''),
    enabled: Boolean(id),
    staleTime: 5_000,
    refetchInterval: (query) => (query.state.data?.payment.status === 'created' && Date.now() - openedAt < PAYMENT_POLL_MS ? 3_000 : false),
  });
}

export function useMyPayments(enabled: boolean) {
  return useQuery({ queryKey: ['payments', 'mine'], queryFn: paymentsApi.list, enabled, staleTime: 15_000 });
}

export function amountLabel(payment: Pick<Payment, 'amount' | 'currency'>): string {
  const amount = new Intl.NumberFormat('en-US').format(payment.amount);
  return payment.currency === 'SAR' ? t('common.sar', { amount }) : `${amount} ${payment.currency}`;
}
