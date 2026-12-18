import Ionicons from '@expo/vector-icons/Ionicons';
import { useSegments } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Modal, Text, View } from 'react-native';

import { useAuthConfig } from '@/api/auth';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { PopIn } from '@/components/motion';
import { useInlineVideoPlaying } from '@/components/YouTubeEmbed';
import { t } from '@/i18n';
import { devicePasskey, enablePasskey, noteSignedIn, offerState, passkeyUsable, setOfferState, takePasskeySignIn, usePasskeyKind } from '@/lib/passkey';
import { offerAfterSession, offerMayOpen, offerSettleMs } from '@/lib/passkeyRules';
import { autoPopupHeld, autoPopupsBlocked, markAutoPopupUsed, useAutoPopupFree, usePopupHold } from '@/lib/popupGate';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/** How long a presentation may take before it counts as refused by the phone (a fade-in is ~0.3 s). */
const SHOW_CONFIRM_MS = 2_500;


/**
 * M365-2: the one-time offer «سجّل بصمة الوجه وادخل بها». Rendered once at the root; draws nothing unless the server
 * offers passkeys AND this binary has the native module.
 *
 * Owner (2026-12-17): the registration is offered right after the first successful sign-in or sign-up, once, and can
 * be skipped. A sign-in or a sign-up that did not use a passkey (WhatsApp code, password, Apple, Google) marks the
 * account 'pending' on this phone, and the offer opens over the tabs in that same launch.
 *
 * Owner, the same day («اعرض البصمة مرة واحدة على الأعضاء المسجّلين دخول حاليًا»): a member who was ALREADY signed in
 * when he updated is marked 'pending' too and gets the same offer once. He meets his home and its film first (the
 * owner's first rule for the home): for a session that was there at launch the offer waits longer on the tabs, and
 * it never opens while a film is playing in place. A session that began with a passkey is marked 'done' unasked.
 *
 * It is a SEQUENCED popup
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
  // The session of this launch: whether it came from the gate, whether a passkey began it, and the account whose
  // offer mark was already written for it.
  const fromGate = useRef(false);
  const byPasskey = useRef(false);
  const marked = useRef(0);
  // True once the Modal really appeared (its `onShow`).
  const shown = useRef(false);
  const filmPlaying = useInlineVideoPlaying();
  usePopupHold(visible);

  const usable = passkeyUsable(config);
  const kind = usePasskeyKind();
  const accountId = status === 'signedIn' && me ? me.id : 0;
  const onTabs = segments[0] === '(tabs)';
  // An unproven number comes first (its own popup, or the cover that closes the app until the code): the offer
  // follows as soon as the number is proven.
  const calm = Boolean(me) && !me?.phoneConfirmDue && !me?.phoneRequired && !me?.phoneMandatory;

  // Every signed-in account is marked once per launch: a sign-in of this launch (the gate → signed in) and a saved
  // session read at the start alike. The mark never turns a 'done' back.
  useEffect(() => {
    const before = previous.current;
    previous.current = status;
    if (status !== 'signedIn') {
      marked.current = 0;
      return;
    }
    noteSignedIn();
    if (before !== 'signedIn') {
      fromGate.current = before === 'guest';
      byPasskey.current = before === 'guest' && takePasskeySignIn();
    }
    if (!accountId || marked.current === accountId) return;
    marked.current = accountId;
    const began = byPasskey.current;
    void (async () => {
      const next = offerAfterSession({ byPasskey: began, current: await offerState(accountId) });
      if (next) await setOfferState(accountId, next);
    })();
  }, [status, accountId]);

  useEffect(() => {
    if (visible) return;
    const ready = { usable, accountId, onTabs, calm, free, filmPlaying };
    // Before the phone is read: is the screen free at all?
    if (!offerMayOpen({ ...ready, state: 'pending', hasPasskeyHere: false })) return;
    let live = true;
    const timer = setTimeout(() => {
      void (async () => {
        const state = await offerState(accountId);
        if (state !== 'pending') return;
        // Already turned on here (from the settings row): nothing to offer.
        const hasPasskeyHere = Boolean(await devicePasskey(accountId));
        if (hasPasskeyHere) await setOfferState(accountId, 'done');
        if (!offerMayOpen({ ...ready, state, hasPasskeyHere })) return;
        // Asked again at the last moment: another popup may have risen while the phone was read.
        if (!live || autoPopupHeld() || autoPopupsBlocked()) return;
        markAutoPopupUsed();
        // Marked 'done' only in `onShow`, once the phone really drew it (see `confirmShown` below).
        shown.current = false;
        if (live) setVisible(true);
      })();
    }, offerSettleMs(fromGate.current));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [usable, accountId, onTabs, calm, free, filmPlaying, visible]);

  /**
   * iPhone 2.0.0 (owner, 2026-12-18: the face sign-in «مش ظاهر خالص», never offered): iOS presents a Modal from the
   * app's root screen and silently refuses while another one is already up there (the profile popup on the account
   * tab, a picker, a sheet) — no error, no `onShow`. The offer used to be marked 'done' BEFORE it was drawn, so one
   * refused presentation burned it for good on that phone, and with the gate's button kept for phones that turned it
   * on, nothing of the face sign-in was left in sight. Now the mark waits for `onShow`; a presentation that did not
   * happen within a moment is taken down and tried again later (still 'pending').
   */
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => {
      if (!shown.current) setVisible(false);
    }, SHOW_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [visible]);

  const confirmShown = () => {
    if (shown.current || !accountId) return;
    shown.current = true;
    void setOfferState(accountId, 'done');
  };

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
    <Modal transparent animationType="fade" visible onShow={confirmShown} onRequestClose={close}>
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
