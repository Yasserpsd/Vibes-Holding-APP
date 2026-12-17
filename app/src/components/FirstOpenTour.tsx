import Ionicons from '@expo/vector-icons/Ionicons';
import { useSegments } from 'expo-router';
// The legacy entry gates its own native module (M92 pattern inside the package): safe on every binary.
import * as FileSystem from 'expo-file-system/legacy';
import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { Animated, BackHandler, Image, PanResponder, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GATE_STANDIN, PAGE_STANDIN, useAppImages } from '@/api/images';
import { useAuth } from '@/auth/AuthProvider';
import { useGuestGate } from '@/auth/GuestGate';
import { AppButton } from '@/components/AppButton';
import { withAlpha } from '@/components/AuthPhotos';
import { CachedImage } from '@/components/CachedImage';
import { GoldGradient } from '@/components/lux';
import { PressScale, useReducedMotion } from '@/components/motion';
import { t, type StringKey } from '@/i18n';
import { isRTL } from '@/i18n/direction';
import { syncStrings } from '@/i18n/remote';
import { tick } from '@/lib/haptics';
import { usePopupHold } from '@/lib/popupGate';
import { SPLASH_EMBLEM } from '@/lib/reloadApp';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

/**
 * M365-10 (owner, 2026-12-17, M365 «الإصدار 2.0.0»): a short tour the first time the app opens — four screens, one
 * idea each, «تخطي» always in reach and «ابدأ» on the last one, then the one-field gate (M272) that was under it all
 * along. Shown once per INSTALL to a brand-new visitor only:
 *   - it sits over `/welcome`, so it is seen only by a visitor the gate holds (no session, never chose «ضيف»);
 *   - a phone that already has a session (a member updating to 2.0.0, an iPhone reinstall whose keychain kept the
 *     token) or whose session was refused at launch is marked as «seen» without ever drawing it, so signing out
 *     later never brings it back;
 *   - the mark is a file in the app's own sandbox (not the keychain, which iOS keeps across a reinstall).
 * Texts are app strings (`tour.*`: bundled, overridable from «نصوص التطبيق»); pictures are the dashboard slots
 * `tour.1`…`tour.4` with an English twin each, and the bundled photographs stand in until they are filled or while
 * the phone is offline — the tour draws at once on a fresh install with no network.
 */

const SEEN_FILE = 'first-open-tour.v1';

type Page = { slot: string; title: StringKey; body: StringKey; icon: IoniconName | null; standin: string[] };

/** The four screens, in reading order. `icon: null` = the club's emblem. */
const PAGES: Page[] = [
  { slot: 'tour.1', title: 'tour.club.title', body: 'tour.club.body', icon: null, standin: GATE_STANDIN },
  { slot: 'tour.2', title: 'tour.partnerships.title', body: 'tour.partnerships.body', icon: 'briefcase-outline', standin: PAGE_STANDIN },
  { slot: 'tour.3', title: 'tour.services.title', body: 'tour.services.body', icon: 'sparkles-outline', standin: PAGE_STANDIN },
  { slot: 'tour.4', title: 'tour.relationships.title', body: 'tour.relationships.body', icon: 'people-outline', standin: GATE_STANDIN },
];

function seenUri(): string | null {
  const dir = FileSystem.documentDirectory;
  return dir ? `${dir}${SEEN_FILE}` : null;
}

/** Whether this install has had (or skipped) the tour. Any doubt counts as seen: the tour is a welcome, never a wall. */
async function readSeen(): Promise<boolean> {
  const uri = seenUri();
  if (!uri) return true;
  try {
    return (await FileSystem.getInfoAsync(uri)).exists;
  } catch {
    return true;
  }
}

function markSeen(): void {
  const uri = seenUri();
  if (uri) void FileSystem.writeAsStringAsync(uri, String(Date.now())).catch(() => undefined);
}

/** Rendered once at the root, over the gate. Draws nothing for everyone but a brand-new install standing at the gate. */
export function FirstOpenTour() {
  const { hasSession, sessionExpired } = useAuth();
  const { locked } = useGuestGate();
  const atWelcome = useSegments()[0] === 'welcome';
  // undefined = still reading the mark.
  const [seen, setSeen] = useState<boolean | undefined>(undefined);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let live = true;
    void readSeen().then((value) => {
      if (live) setSeen(value);
    });
    return () => {
      live = false;
    };
  }, []);

  // An install that already knew an account (updated from an older version, or signed in before) never gets it.
  const known = hasSession === true || sessionExpired;
  useEffect(() => {
    if (seen === false && known) markSeen();
  }, [seen, known]);

  const show = !done && seen === false && !known && hasSession === false && locked && atWelcome;
  // M365 integration: the tour holds the popup slot (lib/popupGate) while it is up — and while a phone with no session
  // is still reading the mark — so the gate's quiet passkey look (PasskeyEntry) and any other self-opening popup wait
  // for it instead of rising over it.
  usePopupHold(show || (seen === undefined && hasSession === false));
  if (!show) return null;
  return (
    <Tour
      onClose={() => {
        markSeen();
        setDone(true);
      }}
    />
  );
}

/** How far the finger must travel (points) or how fast (points per ms) for a swipe to turn the page. */
const SWIPE_DISTANCE = 60;
const SWIPE_SPEED = 0.4;

function Tour({ onClose }: { onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const images = useAppImages().data?.images;
  const [index, setIndex] = useState(0);
  const [drag] = useState(() => new Animated.Value(0));
  const [moving, setMoving] = useState(false);
  // The overrides saved from the dashboard arrive a moment after a fresh install opens: draw them as soon as they land.
  const [, setStringsTick] = useState(0);
  useEffect(() => {
    let live = true;
    void syncStrings().then(() => {
      if (live) setStringsTick((value) => value + 1);
    });
    return () => {
      live = false;
    };
  }, []);

  const last = PAGES.length - 1;
  // The finger's direction that means «next»: right-to-left reading turns the page with a swipe to the right.
  const forwardSign = isRTL() ? 1 : -1;

  // Built again only when the page, the width or the motion setting changes — never in the middle of a swipe (the
  // strings or the pictures arriving re-render the tour, and a new responder would lose the finger).
  const { turn, pan } = useMemo(() => {
    /** Turns to `next`: the page leaves the way the finger went and the next one comes in from the other side. */
    const go = (next: number) => {
      // A second tap while the page is still turning is not a second turn.
      if (moving) return;
      if (next < 0 || next > last) {
        Animated.spring(drag, { toValue: 0, useNativeDriver: true, bounciness: 6 }).start();
        return;
      }
      tick();
      if (reduced) {
        drag.setValue(0);
        setIndex(next);
        return;
      }
      const away = (next > index ? forwardSign : -forwardSign) * width;
      setMoving(true);
      Animated.timing(drag, { toValue: away, duration: 180, useNativeDriver: true }).start(() => {
        setIndex(next);
        drag.setValue(-away);
        Animated.timing(drag, { toValue: 0, duration: 240, useNativeDriver: true }).start(() => setMoving(false));
      });
    };
    const responder = PanResponder.create({
      onMoveShouldSetPanResponder: (_event, gesture) => Math.abs(gesture.dx) > 12 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5,
      onPanResponderMove: (_event, gesture) => {
        // A pull past the first or the last page gives way only a little.
        const ahead = Math.sign(gesture.dx) === forwardSign;
        const edge = (ahead && index === last) || (!ahead && index === 0);
        drag.setValue(reduced ? 0 : edge ? gesture.dx / 4 : gesture.dx);
      },
      onPanResponderRelease: (_event, gesture) => {
        const along = gesture.dx * forwardSign;
        const speed = gesture.vx * forwardSign;
        if (along > SWIPE_DISTANCE || speed > SWIPE_SPEED) go(index + 1);
        else if (along < -SWIPE_DISTANCE || speed < -SWIPE_SPEED) go(index - 1);
        else Animated.spring(drag, { toValue: 0, useNativeDriver: true, bounciness: 6 }).start();
      },
      onPanResponderTerminate: () => Animated.spring(drag, { toValue: 0, useNativeDriver: true }).start(),
    });
    return { turn: go, pan: responder };
  }, [index, moving, reduced, width, drag, forwardSign, last]);

  // Android's back button walks back through the pages; on the first one it does what it always does.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (index === 0) return false;
      turn(index - 1);
      return true;
    });
    return () => subscription.remove();
  });

  const page = PAGES[index] ?? PAGES[0];
  const photo = images?.[page.slot] ?? page.standin[0] ?? null;
  const heroHeight = Math.round(height * 0.5);
  const fade = `linear-gradient(180deg, rgba(0, 0, 0, 0.36) 0%, rgba(0, 0, 0, 0.04) 26%, ${withAlpha(colors.black, 0.2)} 52%, ${withAlpha(colors.black, 0.9)} 82%, ${colors.black} 100%)`;
  const opacity = reduced ? 1 : drag.interpolate({ inputRange: [-width, 0, width], outputRange: [0.2, 1, 0.2], extrapolate: 'clamp' });

  return (
    <View style={styles.root} accessibilityViewIsModal {...pan.panHandlers}>
      <Animated.View style={[styles.page, { opacity, transform: [{ translateX: drag }] }]}>
        <View style={[styles.hero, { height: heroHeight }]} pointerEvents="none">
          {photo ? <CachedImage source={{ uri: photo }} style={styles.fill} resizeMode="cover" accessible={false} /> : null}
          <View style={[styles.fill, { experimental_backgroundImage: fade }]} />
        </View>
        <View style={[styles.copy, { paddingTop: heroHeight - 56 }]}>
          {page.icon ? (
            <GoldGradient style={styles.medal}>
              <Ionicons name={page.icon} size={30} color={colors.goldInk} />
            </GoldGradient>
          ) : (
            <Image source={SPLASH_EMBLEM} style={styles.emblem} resizeMode="contain" accessibilityIgnoresInvertColors />
          )}
          <Text style={styles.title} accessibilityRole="header">
            {t(page.title)}
          </Text>
          <Text style={styles.body}>{t(page.body)}</Text>
        </View>
      </Animated.View>

      <View style={[styles.skipRow, { top: insets.top + spacing.sm }]}>
        <PressScale onPress={onClose} accessibilityRole="button" hitSlop={10} style={styles.skip}>
          <Text style={styles.skipText} numberOfLines={1}>
            {t('tour.skip')}
          </Text>
        </PressScale>
      </View>

      <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.lg }]}>
        <View style={styles.dots} accessible accessibilityLabel={t('tour.progress', { n: index + 1, total: PAGES.length })}>
          {PAGES.map((item, at) => (
            <View key={item.slot} style={[styles.dot, at === index ? styles.dotOn : null]} />
          ))}
        </View>
        <AppButton label={t(index === last ? 'tour.start' : 'tour.next')} onPress={index === last ? onClose : () => turn(index + 1)} />
      </View>
    </View>
  );
}

const styles = themedStyles(() => ({
  // M240: no zIndex on a root cover — it stacks by its place in the root layout.
  root: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.black },
  page: { flex: 1 },
  hero: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: colors.black },
  fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  copy: { alignItems: 'center', paddingHorizontal: spacing.xl, gap: spacing.md },
  medal: { width: 64, height: 64, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center' },
  emblem: { width: 72, height: 72 },
  title: { ...typography.title, color: colors.textPrimary, textAlign: 'center' },
  body: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  // `end` is the reading end of the line: the left in Arabic, the right in English.
  skipRow: { position: 'absolute', end: spacing.lg },
  skip: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs + 2, borderRadius: radii.pill, backgroundColor: 'rgba(0, 0, 0, 0.38)' },
  skipText: { ...typography.label, color: colors.onPhoto },
  footer: { paddingHorizontal: spacing.lg, gap: spacing.md },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: radii.pill, backgroundColor: colors.border },
  dotOn: { width: 22, backgroundColor: colors.gold },
}));
