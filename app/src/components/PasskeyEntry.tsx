import { useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useAuthConfig } from '@/api/auth';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { FadeInView } from '@/components/motion';
import { t } from '@/i18n';
import { claimAutoLook, passkeyUsable, quietLookSupported, signInWithPasskey, useGatePasskeyMark, usePasskeyKind } from '@/lib/passkey';
import { gateButtonShown } from '@/lib/passkeyRules';
import { useAutoPopupFree } from '@/lib/popupGate';

/** How long the gate settles before it looks for a passkey by itself. */
const SETTLE_MS = 700;

/**
 * M365-2: the gate's «الدخول ببصمة الوجه» (Android: «الدخول بالبصمة»). Draws nothing unless the server offers passkeys
 * AND this binary has the native module — so with the switch off, or on a binary before 2.0.0, the gate is exactly
 * what it was.
 *
 * Owner (2026-12-17: «يقدر يسجل وشه ويدخل بيه ما يحتاج لا كود ولا اي شئ»): the face is a full way in — the gate's
 * first button, above the number field; no number is typed, no code is sent, no password is asked.
 *
 * Owner, the same day («خلي الزر يختفي عند اللي ما فعّلهاش»): the BUTTON is drawn only on a phone where the face
 * sign-in is known to be on (lib/passkey.ts, the gate's mark). Everyone else sees no face button at all.
 *
 * Once per launch the gate still looks by itself, button or not: where this phone holds a passkey for the app (also
 * one that arrived with the member's iCloud / Google account) the system sheet rises and the mark is set; where it
 * holds none, nothing is shown. The WhatsApp field below stays the way in of a phone without a passkey.
 */
export function PasskeyEntry({ onMessage }: { onMessage: (message: string | null) => void }) {
  const router = useRouter();
  const { data: config } = useAuthConfig();
  const { signIn } = useAuth();
  // No system sheet over the forced-update cover or another popup.
  const free = useAutoPopupFree();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const usable = passkeyUsable(config);
  const marked = useGatePasskeyMark();
  const kind = usePasskeyKind();
  // The gate hands a fresh callback on every draw: the latest one is kept aside so the look's timer is not restarted.
  const say = useRef(onMessage);
  useEffect(() => {
    say.current = onMessage;
  }, [onMessage]);

  const run = useCallback(
    async (byTap: boolean) => {
      if (running.current) return;
      running.current = true;
      if (byTap) {
        setBusy(true);
        say.current(null);
      }
      try {
        const answer = await signInWithPasskey();
        if (answer.ok) {
          // The server no longer asks the authenticator code after a passkey (owner, 2026-12-17); an older server still may.
          if ('totp' in answer.value) router.push(`/auth/totp?stepToken=${encodeURIComponent(answer.value.stepToken)}` as Href);
          // The gate leaves by itself once the session is announced.
          else await signIn(answer.value.token, answer.value.me);
          return;
        }
        // The gate's own look stays silent. A tap that found nothing (the passkey left this phone's keychain) says how
        // to turn it on again — and the button goes with the mark.
        if (answer.problem === 'cancelled' || answer.problem === 'unavailable') return;
        if (answer.problem === 'none') {
          if (byTap) say.current(t(kind === 'face' ? 'quick.passkeyNoneFace' : 'quick.passkeyNoneTouch'));
          return;
        }
        say.current(answer.message || t('quick.passkeyFailed'));
      } finally {
        running.current = false;
        if (byTap) setBusy(false);
      }
    },
    [router, signIn, kind],
  );

  useEffect(() => {
    if (!usable || !free || !quietLookSupported()) return;
    const timer = setTimeout(() => {
      if (claimAutoLook()) void run(false);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [usable, free, run]);

  if (!gateButtonShown({ usable, marked })) return null;
  return (
    <FadeInView>
      <AppButton label={t(kind === 'face' ? 'quick.passkeyFace' : 'quick.passkeyTouch')} icon={kind === 'face' ? 'scan-outline' : 'finger-print-outline'} loading={busy} onPress={() => void run(true)} />
    </FadeInView>
  );
}
