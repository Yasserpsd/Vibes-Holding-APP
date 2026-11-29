import { useQueryClient } from '@tanstack/react-query';
import { useRootNavigationState, useRouter, type Href } from 'expo-router';
import { useEffect, useRef } from 'react';

import { pushApi } from '@/api/push';
import { useAuth } from '@/auth/AuthProvider';
import { env } from '@/config/env';
import { deviceLabel, loadNotifications, obtainPushToken, targetOf } from '@/lib/notifications';

/**
 * Registers this device for push after login and routes notification taps to the screen the
 * server named in `data.screen`. Renders nothing; lives under the providers in the root layout.
 */
export function PushRegistrar() {
  const { status, me, refresh } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const navigationState = useRootNavigationState();
  // M288 (owner, 2026-11-29: «بيوصل نوتفكيشن من التطبيق افتحه… ولازم اقفل التطبيق وافتحه مرة تانية», with a screenshot
  // of «المنشور غير موجود»): a tap that LAUNCHED the app opened its screen the moment the navigator stood, while the
  // saved session was still being read from the device. The first request left with no session, the server answered
  // a category message as it answers a stranger (404), and a 404 is final. The tap now waits for the session read.
  const ready = Boolean(navigationState?.key) && status !== 'loading';
  const contactId = me?.id ?? null;
  const handled = useRef<Set<string>>(new Set());

  // Token → server once per signed-in account per launch (the server keeps one entry per device).
  useEffect(() => {
    if (status !== 'signedIn' || contactId === null) return;
    let cancelled = false;
    (async () => {
      const device = await obtainPushToken();
      if (!device || cancelled) return;
      try {
        await pushApi.register({ ...device, deviceName: deviceLabel(), appVersion: env.appVersion });
      } catch (error) {
        // Offline or an older server: the next launch registers again. Logged since M134: silence here hid real failures.
        console.warn('push register failed', error instanceof Error ? error.message : String(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status, contactId]);

  useEffect(() => {
    const notifications = loadNotifications();
    if (!notifications || !ready) return;
    const open = (identifier: string, data: unknown) => {
      if (handled.current.has(identifier)) return;
      handled.current.add(identifier);
      const target = targetOf(data);
      if (!target) return;
      if (target.type === 'membership') {
        // «تم تفعيل عضويتك» tapped from outside the app (or the tap that launched it): the account is re-read BEFORE
        // the screen opens, so it shows the active membership and not the copy the app held. The screen opens after
        // four seconds at the latest; a slower answer still updates it in place.
        void Promise.race([refresh(), new Promise((resolve) => setTimeout(resolve, 4000))]).finally(() => router.push(target.screen as Href));
        return;
      }
      router.push(target.screen as Href);
    };
    // A tap that launched the app: the response waits until the navigator is ready.
    notifications
      .getLastNotificationResponseAsync()
      .then((response) => {
        if (response) open(response.notification.request.identifier, response.notification.request.content.data);
      })
      .catch(() => undefined);
    const tapped = notifications.addNotificationResponseReceivedListener((response) =>
      open(response.notification.request.identifier, response.notification.request.content.data),
    );
    // Arrivals while the app is open refresh the data behind them.
    const received = notifications.addNotificationReceivedListener((notification) => {
      const target = targetOf(notification.request.content.data);
      if (!target) return;
      if (target.type === 'membership') void refresh();
      if (target.type === 'payment') void queryClient.invalidateQueries({ queryKey: ['payments'] });
      if (target.type === 'hq_visit') void queryClient.invalidateQueries({ queryKey: ['hq'] });
      if (target.type === 'post') void queryClient.invalidateQueries({ queryKey: ['posts'] });
      if (target.type === 'contact') void queryClient.invalidateQueries({ queryKey: ['contact'] });
      // Every affiliate message (approved, a new commission, a payout…) changes what the affiliate screens show.
      if (target.type.startsWith('affiliate')) void queryClient.invalidateQueries({ queryKey: ['affiliate'] });
    });
    return () => {
      tapped.remove();
      received.remove();
    };
  }, [ready, router, refresh, queryClient]);

  return null;
}
