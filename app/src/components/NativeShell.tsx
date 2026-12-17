import { useEffect } from 'react';

import { useAuth } from '@/auth/AuthProvider';
import { enforceAppIcon, listenToQuickActions, registerQuickActions, watchAppState } from '@/lib/nativeShell';

/**
 * M365-5 / M365-15: the home-screen icon's two jobs, mounted once at the root next to `DeepLinkResume`
 * (which opens the quick action's screen): publish and answer the quick actions, and put the default icon
 * back when the gold one is no longer earned (signed out, or the annual membership ended). Draws nothing.
 */
export function NativeShell() {
  const { status, me } = useAuth();
  const membershipStatus = me?.membership.status;
  const membershipKind = me?.membership.kind;

  useEffect(() => {
    registerQuickActions();
    const stopActions = listenToQuickActions();
    const stopAppState = watchAppState();
    return () => {
      stopActions();
      stopAppState();
    };
  }, []);

  useEffect(() => {
    enforceAppIcon(status, me);
    // Only the sign-in and the membership matter here, not every profile edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, membershipStatus, membershipKind]);

  return null;
}
