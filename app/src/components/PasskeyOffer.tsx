import Ionicons from '@expo/vector-icons/Ionicons';
import { useSegments } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Modal, Text, View } from 'react-native';

import { useAuthConfig } from '@/api/auth';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { PopIn } from '@/components/motion';
import { t } from '@/i18n';
import { devicePasskey, enablePasskey, noteSignedIn, offerState, passkeyUsable, setOfferState, takePasskeySignIn, usePasskeyKind } from '@/lib/passkey';
import { autoPopupHeld, autoPopupsBlocked, markAutoPopupUsed, useAutoPopupFree, usePopupHold } from '@/lib/popupGate';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/** The offer waits for the home screen to settle after the sign-in, and for a popup before it to be gone that long. */
const SETTLE_MS = 2_500;

/**
 * M365-2: the one-time offer «سجّل بصمة الوجه وادخل بها». Rendered once at the root; draws nothing unless the server
 * offers passkeys AND this binary has the native module.
 *
 * Owner (2026-12-17): the registration is offered right after the first successful sign-in or sign-up, once, and can
 * be skipped. A sign-in or a sign-up that did not use a passkey (WhatsApp code, password, Apple, Google) marks the
 * account 'pending' on this phone, and the offer opens over the tabs in that same launch. It is a SEQUENCED popup
 * like the WhatsApp confirmation (M209): it never opens over another one — the intro film of a new account and the
 * unproven-number popup go first, and it follows once the screen is free — and it marks the launch as used so no
 * later automatic popup stacks on it (M128). Shown once per account per phone, whatever the member answers; after
 * that the card in «إعدادات الأمان» is the way to it.
 */
export function PasskeyOfferHost() {
  const { status, me } = useAuth();
  const { data: config } = useAuthConfig();
  const segments = useSegments();
  const free = useAutoPopupFree();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const previous = useRef(status);
  // A sign-in of this launch whose account is not marked yet.
  const fresh = useRef(false);
  usePopupHold(visible);

  const usable = passkeyUsable(config);
  const kind = usePasskeyKind();
  const accountId = status === 'signedIn' && me ? me.id : 0;
  const onTabs = segments[0] === '(tabs)';
  // An unproven number comes first (its own popup, or the cover that closes the app until the code): the offer
  // follows as soon as the number is proven.
  const calm = Boolean(me) && !me?.phoneConfirmDue && !me?.phoneRequired && !me?.phoneMandatory;

  // A sign-in that happened in this launch (the gate → signed in), not a saved session read at the start.
  useEffect(() => {
    const before = previous.current;
    previous.current = status;
    if (status !== 'signedIn') {
      fresh.current = false;
      return;
    }
    noteSignedIn();
    if (before === 'guest') fresh.current = !takePasskeySignIn();
    if (fresh.current && accountId) {
      fresh.current = false;
      void setOfferState(accountId, 'pending');
    }
  }, [status, accountId]);

  useEffect(() => {
    if (!usable || !accountId || !onTabs || !calm || !free || visible) return;
    let live = true;
    const timer = setTimeout(() => {
      void (async () => {
        if ((await offerState(accountId)) !== 'pending') return;
        // Already turned on here (from the settings row): nothing to offer.
        if (await devicePasskey(accountId)) {
          await setOfferState(accountId, 'done');
          return;
        }
        // Asked again at the last moment: another popup may have risen while the phone was read.
        if (!live || autoPopupHeld() || autoPopupsBlocked()) return;
        markAutoPopupUsed();
        await setOfferState(accountId, 'done');
        if (live) setVisible(true);
      })();
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [usable, accountId, onTabs, calm, free, visible]);

  if (!visible || !accountId) return null;

  const close = () => setVisible(false);

  const enable = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const answer = await enablePasskey(accountId);
    setBusy(false);
    if (answer.ok || answer.problem === 'exists') setDone(true);
    else if (answer.problem === 'unavailable') close();
    else if (answer.problem !== 'cancelled') setError(answer.message || t('security.passkeyFailed'));
  };

  return (
    <Modal transparent animationType="fade" visible onRequestClose={close}>
      <View style={styles.backdrop}>
        <PopIn style={styles.wrap}>
          <GlassCard golden radius={radii.xxl} style={styles.card}>
            <View style={styles.ring}>
              <Ionicons name={done ? 'checkmark-circle-outline' : kind === 'face' ? 'scan-outline' : 'finger-print-outline'} size={36} color={colors.gold} />
            </View>
            <Text style={styles.title}>{t(done ? 'security.passkeyOfferDoneTitle' : kind === 'face' ? 'security.passkeyOfferTitleFace' : 'security.passkeyOfferTitleTouch')}</Text>
            <Text style={styles.text}>{t(done ? 'security.passkeyOfferDone' : 'security.passkeyOfferText')}</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            {done ? (
              <AppButton label={t('security.passkeyOfferOk')} onPress={close} />
            ) : (
              <>
                <AppButton label={t(kind === 'face' ? 'security.passkeyEnableFace' : 'security.passkeyEnableTouch')} icon={kind === 'face' ? 'scan-outline' : 'finger-print-outline'} loading={busy} onPress={() => void enable()} />
                <AppButton label={t('phoneAlert.later')} variant="outline" disabled={busy} onPress={close} />
              </>
            )}
          </GlassCard>
        </PopIn>
      </View>
    </Modal>
  );
}

const styles = themedStyles(() => ({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg, backgroundColor: colors.overlay },
  wrap: { width: '100%', maxWidth: 380 },
  card: { padding: spacing.lg, gap: spacing.sm, alignItems: 'stretch' },
  ring: { alignSelf: 'center' },
  title: { fontFamily: fonts.semiBold, fontSize: 18, lineHeight: 28, color: colors.textPrimary, textAlign: 'center' },
  text: { ...typography.body, color: colors.textMuted, textAlign: 'center' },
  error: { ...typography.caption, color: colors.danger, textAlign: 'center' },
}));
