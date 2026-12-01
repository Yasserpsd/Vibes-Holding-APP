import { usePathname, useRootNavigationState, useRouter, useSegments, type Href } from 'expo-router';
import { useEffect, useState } from 'react';

import { useAuth } from '@/auth/AuthProvider';
import { useGuestGate } from '@/auth/GuestGate';
import { clearLink, onLink, pendingLink } from '@/lib/deepLink';

/**
 * M312: keeps a deep link's screen through the gate. A link opened while the app sends the visitor to the gate
 * (`/welcome`) waits in `lib/deepLink`; once he signs in, registers or continues as a guest — and the sign-in screens
 * have taken him where they go — the linked screen opens on top. A link the app could open at once is just cleared.
 */
export function DeepLinkResume() {
  const { status } = useAuth();
  const { locked, ready } = useGuestGate();
  const segments = useSegments();
  const pathname = usePathname();
  const router = useRouter();
  const navigationReady = useRootNavigationState()?.key != null;
  const [, setVersion] = useState(0);
  const first = segments[0];
  const atGate = first === 'welcome' || first === 'auth';

  useEffect(() => onLink(() => setVersion((value) => value + 1)), []);

  const target = pendingLink();
  useEffect(() => {
    if (!target || !navigationReady || !ready || status === 'loading' || locked || atGate) return;
    // usePathname() drops route groups: /(tabs)/news is /news there.
    if (pathname === (target.split('?')[0] ?? target).replace(/\/\([^)]+\)/g, '')) {
      clearLink(target);
      return;
    }
    // A short wait lets the sign-in screen finish its own move (to the account or the membership screen) first.
    const timer = setTimeout(() => {
      clearLink(target);
      router.push(target as Href);
    }, 400);
    return () => clearTimeout(timer);
  }, [target, navigationReady, ready, status, locked, atGate, pathname, router]);

  return null;
}
