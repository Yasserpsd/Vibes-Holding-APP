import type { Me } from '@/api/auth';
import type { AuthStatus } from '@/auth/AuthProvider';
import type { StringKey } from '@/i18n';

import { linkTarget } from './deepLink';

/**
 * M365-5 / M365-15: the plain rules behind `lib/nativeShell.ts` (no native call, no React Native), kept apart so
 * `node --test scripts/m365-native-shell.test.mjs` can check them.
 */

export type QuickActionParams = Record<string, string> | null | undefined;

/** M365-5: each action names a `/go/<route>` link, so it opens exactly what the same link in a WhatsApp message opens. */
export const QUICK_ACTIONS: readonly { id: string; route: string; title: StringKey; ios: string; android: string }[] = [
  { id: 'projects', route: 'projects', title: 'tabs.projects', ios: 'symbol:briefcase.fill', android: 'qa_projects' },
  { id: 'advisor', route: 'advisor', title: 'tabs.advisor', ios: 'symbol:sparkles', android: 'qa_advisor' },
  { id: 'card', route: 'card', title: 'nav.card', ios: 'symbol:person.text.rectangle.fill', android: 'qa_card' },
];

/** The in-app path of a quick action, through the M312 deep-link reader (null for anything this app did not publish). */
export function quickActionTarget(action: { params?: QuickActionParams } | null | undefined): string | null {
  const route = action?.params?.route;
  if (typeof route !== 'string' || !QUICK_ACTIONS.some((item) => item.route === route)) return null;
  return linkTarget(`/go/${route}`);
}

/** M365-15: the membership that earns the gold icon — an ACTIVE ANNUAL one (the directory's VIP rule, M315). */
export function goldIconAllowed(status: AuthStatus, me: Pick<Me, 'membership'> | null | undefined): boolean {
  return status === 'signedIn' && me?.membership.status === 'active' && me.membership.kind === 'annual';
}

/** `value` ≥ `floor` on major.minor.patch; a missing value (dev build, old binary) is never enough. */
export function versionAtLeast(value: string | null | undefined, floor: string): boolean {
  if (!value) return false;
  const [a, b] = [value, floor].map((v) => v.split('.').map((part) => Number(part) || 0));
  for (let i = 0; i < 3; i += 1) if ((a?.[i] ?? 0) !== (b?.[i] ?? 0)) return (a?.[i] ?? 0) > (b?.[i] ?? 0);
  return true;
}
