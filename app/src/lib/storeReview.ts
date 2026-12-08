import { requireOptionalNativeModule } from 'expo';

import { askStoreRating } from '@/components/RateUsPrompt';

/**
 * M341: the store's OWN rating sheet (expo-store-review), offered after a member answers «كيف كانت تجربتك؟» with 5.
 *
 * The native module ships with the 1.5.0 build. On an older binary it is missing, and requiring the package there is
 * FATAL in a release build — so nothing touches `expo-store-review` before `requireOptionalNativeModule` has seen the
 * module. Without it (or when the system refuses the sheet) the member gets M141's own sheet, which opens the store page.
 */
export function storeReviewAvailable(): boolean {
  return requireOptionalNativeModule('ExpoStoreReview') !== null;
}

/** Never throws: a rating prompt must not break the screen it was offered on. */
export async function offerStoreReview(): Promise<void> {
  if (storeReviewAvailable()) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const StoreReview = require('expo-store-review') as typeof import('expo-store-review');
      if (await StoreReview.isAvailableAsync()) {
        // The system decides whether its sheet really appears (Apple shows it a few times a year at most).
        await StoreReview.requestReview();
        return;
      }
    } catch {
      // Fall through to the app's own sheet.
    }
  }
  askStoreRating();
}
