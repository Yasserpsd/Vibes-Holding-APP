import { useSegments } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Alert, AppState } from 'react-native';

import { pushApi } from '@/api/push';
import { useAuth } from '@/auth/AuthProvider';
import { useGuestGate } from '@/auth/GuestGate';
import { env } from '@/config/env';
import { t } from '@/i18n';
import { loadSetting, saveSetting } from '@/lib/deviceStore';
import { deviceLabel, obtainPushToken, pushPermission } from '@/lib/notifications';

/**
 * M326 (owner, 2026-12-02): a VISITOR — the app is open, no account — may hear from the club too. Until now a
 * device was saved for notifications only after sign-in (PushRegistrar), so whoever browsed as a guest and left
 * could never be reminded.
 *
 * The visitor is asked ONCE by the app itself, in its own words (what he will receive, and that he can stop it),
 * before the phone's own question: a notification that invites to sign up needs a clear yes. «لاحقًا» is asked one
 * more time, three days later, and never again. Only a yes saves the device, as a visitor's, in a registry apart
 * from the accounts' (server/src/push/visitors.ts); the moment he signs in, PushRegistrar registers the same
 * device under his account and the server takes it out of the visitors.
 *
 * The question waits half a minute inside the app and never opens over the gate or a sign-in form. A device that
 * ever held an account is not asked: its owner is no visitor.
 */
const ANSWER_KEY = 'investorsclub.visitorPush';
const ASK_AFTER_MS = 30_000;
const REGISTER_AFTER_MS = 4_000;
const ASK_AGAIN_MS = 3 * 86_400_000;
const MAX_ASKS = 2;

type Answer = { state: 'yes' | 'member' } | { state: 'later'; asks: number; at: number } | null;

function readAnswer(saved: string | null): Answer {
  if (saved === 'yes' || saved === 'member') return { state: saved };
  const later = /^later:(\d+):(\d+)$/.exec(saved ?? '');
  return later ? { state: 'later', asks: Number(later[1]), at: Number(later[2]) } : null;
}

function whenActive(): Promise<void> {
  if (AppState.currentState === 'active') return Promise.resolve();
  return new Promise<void>((resolve) => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      subscription.remove();
      resolve();
    });
  });
}

function ask(): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    Alert.alert(
      t('visitorPush.title'),
      t('visitorPush.body'),
      [
        { text: t('visitorPush.later'), style: 'cancel', onPress: () => resolve(false) },
        { text: t('visitorPush.allow'), onPress: () => resolve(true) },
      ],
      { cancelable: false },
    );
  });
}

async function registerDevice(): Promise<void> {
  // Asks the phone when it has not answered yet; null when it refused or the build cannot receive push.
  const device = await obtainPushToken();
  if (!device) return;
  try {
    await pushApi.registerVisitor({ ...device, deviceName: deviceLabel(), appVersion: env.appVersion });
  } catch (error) {
    // Offline or an older server: the next launch registers again.
    console.warn('visitor push register failed', error instanceof Error ? error.message : String(error));
  }
}

export function VisitorPush() {
  const { status } = useAuth();
  const { locked, ready } = useGuestGate();
  const segments = useSegments();
  const first = segments[0];
  const atGate = useRef(false);
  useEffect(() => {
    atGate.current = first === 'welcome' || first === 'auth';
  }, [first]);

  // A device an account signed in on is never asked as a visitor (the server knows it too).
  useEffect(() => {
    if (status === 'signedIn') void saveSetting(ANSWER_KEY, 'member').catch(() => undefined);
  }, [status]);

  const visiting = status === 'guest' && ready && !locked;
  useEffect(() => {
    if (!visiting) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const question = async () => {
      if (cancelled) return;
      // Not over the gate or a sign-in form: looked at again in half a minute.
      if (atGate.current) {
        timer = setTimeout(() => void question(), ASK_AFTER_MS);
        return;
      }
      await whenActive();
      if (cancelled || atGate.current) return;
      const before = readAnswer(await loadSetting(ANSWER_KEY).catch(() => null));
      if (before?.state === 'yes' || before?.state === 'member') return;
      const asks = before?.state === 'later' ? before.asks : 0;
      const yes = await ask();
      await saveSetting(ANSWER_KEY, yes ? 'yes' : `later:${asks + 1}:${Date.now()}`).catch(() => undefined);
      if (yes && !cancelled) await registerDevice();
    };

    void (async () => {
      const answer = readAnswer(await loadSetting(ANSWER_KEY).catch(() => null));
      if (cancelled || answer?.state === 'member') return;
      const permission = await pushPermission();
      // A build without the notifications module: nothing to ask and nothing to save.
      if (cancelled || permission === 'unknown') return;
      if (answer?.state === 'yes') {
        // He said yes before: the device is refreshed at every launch while the phone still allows it.
        if (permission === 'granted') timer = setTimeout(() => void registerDevice(), REGISTER_AFTER_MS);
        return;
      }
      if (answer?.state === 'later' && (answer.asks >= MAX_ASKS || Date.now() - answer.at < ASK_AGAIN_MS)) return;
      timer = setTimeout(() => void question(), ASK_AFTER_MS);
    })();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [visiting]);

  return null;
}
