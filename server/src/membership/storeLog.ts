import type { PurchaseEvent } from './service.js';

/**
 * M286: how the dashboard shows one store event. The raw `reason` stays in the log for us; the screen gets formal
 * Arabic only (the dashboard is shown to partners), and test traffic (sandbox purchases, RevenueCat's TEST ping)
 * is flagged so the page can keep it out of the real numbers.
 */
export function isTestStoreEvent(event: Pick<PurchaseEvent, 'type' | 'environment'>): boolean {
  return event.environment === 'SANDBOX' || event.type === 'TEST';
}

const IGNORED: Record<string, string> = {
  CANCELLATION: 'أوقف العضو التجديد التلقائي، وتبقى عضويته سارية حتى نهاية مدتها',
  EXPIRATION: 'انتهت مدة الاشتراك لدى المتجر',
  BILLING_ISSUE: 'تعذّر على المتجر تحصيل رسوم التجديد',
  TEST: 'إشعار اختبار أرسله المتجر للتحقق من الربط',
  SUBSCRIPTION_PAUSED: 'أوقف العضو الاشتراك مؤقتًا لدى المتجر',
  TRANSFER: 'نُقل الاشتراك بين حسابين لدى المتجر',
};

/** One Arabic line under the result, or null when the result says it all. */
export function storeEventNote(event: Pick<PurchaseEvent, 'type' | 'environment' | 'activation' | 'reason'>): string | null {
  switch (event.activation) {
    case 'activated':
      return null;
    case 'duplicate':
      return 'سبق تفعيل العضوية بهذه العملية، فلم تُحتسب مرة ثانية';
    case 'skipped':
      return 'عملية تجريبية من المتجر، لا تُحتسب على النظام الفعلي';
    case 'pending':
      if (event.reason?.startsWith('not_found')) return 'لم يُعثر على حساب العضو في المنصة، فتحتاج تفعيلًا يدويًا';
      return event.reason === 'unknown app user id'
        ? 'لم يُعرف حساب العضو صاحب الشراء، فتحتاج تفعيلًا يدويًا'
        : 'تعذّر تفعيل العضوية تلقائيًا، فتحتاج تفعيلًا يدويًا';
    case 'ignored':
      return IGNORED[event.type] ?? 'حدث من المتجر لا يغيّر حالة العضوية';
    default:
      return null;
  }
}
