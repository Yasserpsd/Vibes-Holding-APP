import Ionicons from '@expo/vector-icons/Ionicons';
import { useSegments } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Modal, Text, View } from 'react-native';

import { useMyPicture, usePictureRefresh, usePictureSuggestion } from '@/api/picture';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { CachedImage } from '@/components/CachedImage';
import { GlassCard, GoldGradient } from '@/components/lux';
import { PopIn } from '@/components/motion';
import { PhotoChoices } from '@/components/PhotoChoices';
import { useInlineVideoPlaying } from '@/components/YouTubeEmbed';
import { t } from '@/i18n';
import { loadSetting, saveSetting } from '@/lib/deviceStore';
import { canPickPhoto } from '@/lib/memberPhoto';
import { photoStepOwed } from '@/lib/photoStep';
import { markCardSeen, markShown, offerDue, offerMayOpen, parseMark, pictureSettleMs } from '@/lib/pictureOfferRules';
import { autoPopupHeld, autoPopupsBlocked, claimAutoPopup, useAutoPopupFree, usePopupHold } from '@/lib/popupGate';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const markKey = (accountId: number): string => `investorsclub.pictureOffer.v1.${accountId}`;
/** iOS may refuse a Modal silently (another one is up): a presentation not confirmed by `onShow` in time is taken down. */
const SHOW_CONFIRM_MS = 2_500;

/**
 * M366 (owner, 2026-12-18: «خليها تقترح عليه اننا نستخدم الصورة ده في حسابه او يتصور صورة تانية يرفعها علي حسابه او
 * يختار من الجوال… عايزين نفكر في حاجة تخلي ناس اكتر ترفع صورهم»): a light popup for a member who still wears a
 * library face — the picture he already has («ملفاتي», his Google photo) with «استخدم هذه الصورة», then «التقط صورة»
 * and «اختر من الجوال», and «ليس الآن». The rules of its timing are in lib/pictureOfferRules (three times at most,
 * fourteen days apart, never in a new account's card weeks, never over another popup or a film).
 *
 * It takes the launch's one automatic popup slot (M128), so it never shows in the launch where the face sign-in
 * offer (or any other popup) already appeared; it waits for a later launch. Mounted once in the root layout.
 */
export function PictureOfferHost() {
  const { status, me, confirmed } = useAuth();
  const segments = useSegments();
  const free = useAutoPopupFree();
  const filmPlaying = useInlineVideoPlaying();
  const refresh = usePictureRefresh();
  const accountId = status === 'signedIn' && confirmed && me ? me.id : 0;
  const calm = Boolean(me) && !me?.phoneConfirmDue && !me?.phoneRequired && !me?.phoneMandatory;
  const onTabs = segments[0] === '(tabs)';

  /** The account the popup is due for on this phone (read from the store); 0 = not due, or not read yet. */
  const [dueFor, setDueFor] = useState(0);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const previous = useRef(status);
  const fresh = useRef(false);
  const shown = useRef(false);
  usePopupHold(visible);

  // A sign-in of this launch (the gate → signed in) is told apart from a saved session read at the start.
  useEffect(() => {
    const before = previous.current;
    previous.current = status;
    if (status === 'signedIn' && before !== 'signedIn') fresh.current = before === 'guest';
  }, [status]);

  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    void (async () => {
      const mark = parseMark(await loadSetting(markKey(accountId)));
      // A new account meets the home's «أضف صورتك» card first (M350); the popup's two weeks start after its last day.
      if (await photoStepOwed(String(accountId))) {
        void saveSetting(markKey(accountId), JSON.stringify(markCardSeen(mark, Date.now())));
        return;
      }
      if (alive && offerDue(mark, Date.now())) setDueFor(accountId);
    })();
    return () => {
      alive = false;
    };
  }, [accountId]);

  const due = accountId !== 0 && dueFor === accountId;
  const picture = useMyPicture(due).data;
  const hasPhoto = picture ? picture.source === 'photo' : null;
  const suggestion = usePictureSuggestion(due && hasPhoto === false);
  const candidate = suggestion.data?.candidate ?? null;
  const ready = due && suggestion.isFetched;

  useEffect(() => {
    if (visible || !ready) return;
    const input = { accountId, hasPhoto, onTabs, calm, free, filmPlaying, anyChoice: Boolean(candidate) || canPickPhoto };
    if (!offerMayOpen(input)) return;
    const timer = setTimeout(() => {
      // Asked again at the last moment: another popup may have risen meanwhile.
      if (autoPopupHeld() || autoPopupsBlocked() || !claimAutoPopup()) return;
      shown.current = false;
      setDone(false);
      setVisible(true);
    }, pictureSettleMs(fresh.current));
    return () => clearTimeout(timer);
  }, [visible, ready, accountId, hasPhoto, onTabs, calm, free, filmPlaying, candidate]);

  // iPhone (Face ID finding, 2026-12-18): a refused presentation must not count as shown.
  useEffect(() => {
    if (!visible) return undefined;
    const timer = setTimeout(() => {
      if (!shown.current) setVisible(false);
    }, SHOW_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [visible]);

  if (!visible || !accountId) return null;

  const confirmShown = () => {
    if (shown.current) return;
    shown.current = true;
    const id = accountId;
    void loadSetting(markKey(id)).then((saved) => saveSetting(markKey(id), JSON.stringify(markShown(parseMark(saved), Date.now()))));
  };
  const close = () => {
    if (busy) return;
    setVisible(false);
  };

  return (
    <Modal transparent animationType="fade" statusBarTranslucent visible onShow={confirmShown} onRequestClose={close}>
      <View style={styles.backdrop}>
        <PopIn style={styles.wrap}>
          <GlassCard golden radius={radii.xxl} style={styles.card}>
            {done ? (
              <>
                <GoldGradient style={styles.ring}>{picture?.url ? <CachedImage source={{ uri: picture.url }} style={styles.photo} /> : <Ionicons name="checkmark" size={40} color={colors.goldInk} />}</GoldGradient>
                <Text style={styles.title}>{t('account.picture.saved')}</Text>
                <AppButton label={t('account.picture.offer.ok')} onPress={close} />
              </>
            ) : (
              <>
                {candidate ? (
                  <>
                    <GoldGradient style={styles.ring}>
                      <CachedImage source={{ uri: candidate.url }} style={styles.photo} />
                    </GoldGradient>
                    <Text style={styles.from}>{t(candidate.from === 'files' ? 'account.picture.fromFiles' : 'account.picture.fromGoogle')}</Text>
                  </>
                ) : (
                  <View style={styles.icon}>
                    <Ionicons name="person-circle-outline" size={40} color={colors.gold} />
                  </View>
                )}
                <Text style={styles.title}>{t(candidate ? 'account.picture.offer.found' : 'account.picture.offer.title')}</Text>
                <Text style={styles.text}>{t('account.picture.offer.text')}</Text>
                <PhotoChoices
                  candidate={candidate}
                  onBusy={setBusy}
                  onDone={async (next) => {
                    await refresh(next);
                    setDone(true);
                  }}
                />
                <AppButton label={t('account.picture.offer.later')} variant="ghost" disabled={busy} onPress={close} />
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
  ring: { alignSelf: 'center', width: 104, height: 104, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  photo: { width: 98, height: 98, borderRadius: radii.pill, backgroundColor: colors.surfaceElevated },
  icon: { alignSelf: 'center' },
  from: { ...typography.caption, color: colors.textSecondary, textAlign: 'center' },
  title: { fontFamily: fonts.semiBold, fontSize: 18, lineHeight: 28, color: colors.textPrimary, textAlign: 'center' },
  text: { ...typography.body, color: colors.textMuted, textAlign: 'center' },
}));
