import Ionicons from '@expo/vector-icons/Ionicons';
import { usePathname, useRouter, useSegments, type Href } from 'expo-router';
import { createContext, useContext, useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { Animated, Easing, Keyboard, Platform, Pressable, StyleSheet, Text, View, type ColorValue, type GestureResponderEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AdvisorDockButton, useAskAdvisor, useCurrentAdvisorContext } from '@/components/advisor/AskAdvisor';
import { GlassSheen, NeonPulse } from '@/components/lux';
import { useReducedMotion } from '@/components/motion';
import { t, type StringKey } from '@/i18n';
import { useAppIconBadge, useTabBadges } from '@/lib/badges';
import { tick } from '@/lib/haptics';
import { useHiddenTabs } from '@/lib/personaTabs';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, shadows, typography } from '@/theme/tokens';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

type TabDefinition = { key: string; path: Href; title: StringKey; icon: IoniconName; iconOutline: IoniconName };

// Mirrors the (tabs) bar (same order, icons and labels) so the two bars read as ONE fixed bar.
const TABS: TabDefinition[] = [
  { key: 'home', path: '/', title: 'tabs.home', icon: 'home', iconOutline: 'home-outline' },
  { key: 'projects', path: '/projects', title: 'tabs.projects', icon: 'briefcase', iconOutline: 'briefcase-outline' },
  { key: 'advisor', path: '/advisor', title: 'tabs.advisor', icon: 'sparkles', iconOutline: 'sparkles-outline' },
  // The group is spelled out: «/news» alone also names the news list (app/news/index), which is not this tab.
  { key: 'news', path: '/(tabs)/news', title: 'tabs.inbox', icon: 'mail', iconOutline: 'mail-outline' },
  { key: 'account', path: '/account', title: 'tabs.account', icon: 'person', iconOutline: 'person-outline' },
];

// The navigator's measurements (expo-router's bottom-tabs): the bar is 49 pt over the bottom inset, the icon
// is 25 pt in a 31×28 box, the badge is 0.75 × the icon.
const TAB_BAR_HEIGHT = 49;
export const TAB_ICON_SIZE = 25;
const TAB_BADGE_SIZE = TAB_ICON_SIZE * 0.75;

/**
 * M363 (owner, 2026-12-14: «التصميم… جي من المستقبل»): the bottom bar's parts live HERE, once, and BOTH bars are built
 * from them — the (tabs) navigator's bar (app/(tabs)/_layout.tsx) and this file's twin on every other screen — so the
 * two cannot drift apart again (review 2026-11-15, item 35: a 3 pt jump between them).
 *
 * The look: a glass sheet with a lit golden top edge; under the chosen tab's icon a capsule of the logo's gold metal
 * springs in (the icon on it turns to the gold's ink), over it a short beam of light hangs from the sheet's edge,
 * and the icon rises a little. One native-driver value per tab; under «reduce motion» the mark simply stands in
 * place.
 */

/** The sheet itself: `tabBarStyle` of the navigator, and the twin's own box. */
export const tabBarSheetStyle = () => styles.sheet;

/** What lies on the sheet under the tabs: the glass sheen and the lit edge. Fills its parent, never touchable. */
export function TabBarBackdrop() {
  return (
    <View style={styles.backdrop} pointerEvents="none">
      <GlassSheen />
      <View style={styles.litEdge} />
    </View>
  );
}

/** 0 → 1 as the tab becomes the chosen one; the icon inside reads it to rise with the capsule. */
const TabMarkContext = createContext<Animated.Value | null>(null);

type TabBarItemProps = {
  selected: boolean;
  onPress?: (event: GestureResponderEvent) => void;
  onLongPress?: (event: GestureResponderEvent) => void;
  accessibilityLabel?: string;
  testID?: string;
  children: ReactNode;
};

/**
 * One tab of the bar: the navigator's own box (flex 1, 5 pt of padding, the icon box then the label) with the mark
 * drawn first, so the icon and the label sit over it (drawing order, no zIndex — M240).
 */
export function TabBarItem({ selected, onPress, onLongPress, accessibilityLabel, testID, children }: TabBarItemProps) {
  // Born in place: a bar that mounts (a page opening over the tabs) shows its mark at once, only a CHANGE moves it.
  const [mark] = useState(() => new Animated.Value(selected ? 1 : 0));
  const reduced = useReducedMotion();
  useEffect(() => {
    if (reduced) {
      mark.setValue(selected ? 1 : 0);
      return;
    }
    const animation = selected
      ? Animated.spring(mark, { toValue: 1, speed: 16, bounciness: 11, useNativeDriver: true })
      : Animated.timing(mark, { toValue: 0, duration: 170, easing: Easing.out(Easing.quad), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [mark, selected, reduced]);
  const opacity = mark.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' });
  return (
    <Pressable
      onPress={(event) => {
        // The light tick under the finger — silent on a binary without the haptics module (lib/haptics.ts).
        if (!selected) tick();
        onPress?.(event);
      }}
      onLongPress={onLongPress}
      // The navigator's own roles: a tab on Android, a button on iOS (VoiceOver reads «tab» badly there).
      role={Platform.OS === 'ios' ? 'button' : 'tab'}
      aria-label={accessibilityLabel}
      aria-selected={selected}
      android_ripple={{ borderless: true, color: colors.goldSoft, radius: 36 }}
      testID={testID}
      style={styles.item}
    >
      <View style={styles.markLayer} pointerEvents="none">
        <Animated.View style={[styles.beam, { opacity, transform: [{ scaleX: mark.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }) }] }]} />
        <Animated.View
          style={[
            styles.capsule,
            { opacity, transform: [{ scaleX: mark.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] }) }, { scaleY: mark.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1] }) }] },
          ]}
        />
      </View>
      <TabMarkContext.Provider value={mark}>{children}</TabMarkContext.Provider>
    </Pressable>
  );
}

/**
 * A tab's icon. It rises 1.5 pt and grows a touch with the mark, onto the middle of the capsule. The caller gives
 * the colour: `tabIconColor(true)` on the capsule, the quiet grey off it.
 * M242: `unread` — a management message not opened yet — lights the envelope of a tab that is NOT the chosen one:
 * gold, over a soft glow breathing BEHIND it (drawn first, no zIndex: M240; NeonPulse holds still under «reduce
 * motion»). On the chosen tab the capsule is the light, so the caller passes `unread` only for the quiet state.
 */
export function TabBarGlyph({ name, color, unread = false }: { name: IoniconName; color: ColorValue; unread?: boolean }) {
  const mark = useContext(TabMarkContext);
  const lift = mark
    ? { transform: [{ translateY: mark.interpolate({ inputRange: [0, 1], outputRange: [0, -1.5] }) }, { scale: mark.interpolate({ inputRange: [0, 1], outputRange: [1, 1.06] }) }] }
    : null;
  return (
    <Animated.View style={[styles.glyph, lift]}>
      {unread ? (
        <View style={styles.unreadGlow} pointerEvents="none">
          <NeonPulse radius={radii.pill} intensity="strong" duration={1300} />
        </View>
      ) : null}
      <Ionicons name={name} size={TAB_ICON_SIZE} color={unread ? colors.gold : color} />
    </Animated.View>
  );
}

/** The icon's colour in both bars: the gold's ink on the capsule, the quiet grey otherwise. */
export const tabIconColor = (selected: boolean): string => (selected ? colors.goldInk : colors.textMuted);

/**
 * The bar's label. Never scaled by the system font size and shrunk to fit before it is ever cut: a fifth of the
 * width holds one line, and a Samsung phone with a larger font drew «بنك المشا…».
 */
export function TabBarLabel({ title, selected }: { title: string; selected: boolean }) {
  return (
    <Text style={[styles.label, selected && styles.labelActive]} numberOfLines={1} allowFontScaling={false} adjustsFontSizeToFit minimumFontScale={0.75}>
      {title}
    </Text>
  );
}

// On these routes the bar stays away: the gate and auth flow (no tabs yet) and the fullscreen player.
const HIDDEN = ['/welcome', '/auth', '/watch'];
const TAB_PATHS = new Set(['/', '/projects', '/advisor', '/news', '/account']);

/** Which tab a detail screen belongs to, so the bar keeps a lit section while browsing deep pages. */
function sectionOf(path: string): string {
  if (path.startsWith('/project') || path.startsWith('/golden')) return 'projects';
  // The inbox tab lights for the management's messages only; news pages belong to the home's news door.
  if (path.startsWith('/posts')) return 'news';
  if (
    path.startsWith('/membership') ||
    path.startsWith('/payment') ||
    path.startsWith('/card') ||
    path.startsWith('/invite') ||
    path.startsWith('/security') ||
    path.startsWith('/delete-account') ||
    path.startsWith('/profile-edit')
  )
    return 'account';
  return 'home';
}

/** Android resizes the window for the keyboard, which lifts this in-flow bar above it; the bar steps aside while typing (the (tabs) bar does the same). */
function useKeyboardOpenOnAndroid(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const shown = Keyboard.addListener('keyboardDidShow', () => setOpen(true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setOpen(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return open;
}

/**
 * Owner (2026-10-17): «خلي الشريط اللي تحت ثابت في كل الصفحات». The (tabs) navigator draws its own bar
 * only on the five tab screens; this bar renders on every OTHER screen, visually identical, so the
 * bottom bar never disappears. It lives in the root layout UNDER the Stack (normal flow, not overlay),
 * so every screen keeps its full height above it.
 */
export function GlobalTabBar() {
  const pathname = usePathname();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const badges = useTabBadges();
  // M242: this component lives for the whole launch (it only draws nothing on some routes), so it also keeps
  // the number on the app icon equal to the unread management messages.
  useAppIconBadge();
  // The advisor dock opens the conversation knowing which detail page the member is on.
  const ask = useAskAdvisor();
  const advisorContext = useCurrentAdvisorContext();
  // M99: mirror the (tabs) bar — a tab the persona hides leaves this twin too.
  const hiddenTabs = useHiddenTabs();
  const keyboardOpen = useKeyboardOpenOnAndroid();
  const segments = useSegments();
  // The inbox tab and the news list both answer to «/news»; only the tab has the navigator's own bar,
  // so on the news list (first segment «news») this twin must show.
  const newsList = pathname === '/news' && segments[0] === 'news';
  if (keyboardOpen || (TAB_PATHS.has(pathname) && !newsList) || HIDDEN.some((prefix) => pathname.startsWith(prefix))) return null;
  const active = sectionOf(pathname);
  const badgeOf = (key: string): number =>
    key === 'news' ? badges.inbox : key === 'projects' ? badges.projects : key === 'home' ? badges.home : key === 'account' ? badges.account : 0;
  return (
    // The navigator's own box, number for number (see the styles): 49 pt of bar over the bottom inset.
    <View style={[styles.sheet, styles.row, { height: TAB_BAR_HEIGHT + insets.bottom, paddingBottom: insets.bottom, paddingHorizontal: Math.max(insets.left, insets.right) }]}>
      <TabBarBackdrop />
      {TABS.map((tab) => {
        // A tab the persona hides keeps its (empty) slot, as in the (tabs) bar: the advisor circle stays
        // in the middle with two slots on each side.
        if (hiddenTabs.has(tab.key)) return <View key={tab.key} style={styles.slot} />;
        if (tab.key === 'advisor') {
          // Owner (2026-10-18): the raised golden circle in the middle — same dock as the (tabs) bar,
          // inside the same icon box so it sits at the same height.
          return (
            <Pressable
              key={tab.key}
              onPress={() => (advisorContext ? ask(advisorContext) : router.navigate(tab.path))}
              accessibilityRole="button"
              accessibilityLabel={t(tab.title)}
              style={styles.dockItem}
            >
              <View style={styles.iconBox}>
                <View style={styles.iconFill}>
                  <AdvisorDockButton />
                </View>
              </View>
            </Pressable>
          );
        }
        const current = tab.key === active;
        const count = badgeOf(tab.key);
        // M242: an unread management message lights «بريد وارد» here exactly as in the (tabs) bar.
        const unread = tab.key === 'news' && count > 0;
        const iconName = unread ? (current ? 'mail-unread' : 'mail-unread-outline') : current ? tab.icon : tab.iconOutline;
        return (
          <TabBarItem key={tab.key} selected={current} onPress={() => router.navigate(tab.path)} accessibilityLabel={unread ? t('inbox.tabUnread', { count }) : t(tab.title)}>
            {/* The navigator's icon box: the icon fills it, the count sits on its corner (drawn last, no zIndex: M240). */}
            <View style={styles.iconBox}>
              <View style={styles.iconFill}>
                <TabBarGlyph name={iconName} color={tabIconColor(current)} unread={unread && !current} />
              </View>
              {count > 0 ? (
                <Text style={styles.badge} numberOfLines={1} allowFontScaling={false}>
                  {count > 9 ? '+9' : `+${count}`}
                </Text>
              ) : null}
            </View>
            <TabBarLabel title={t(tab.title)} selected={current} />
          </TabBarItem>
        );
      })}
    </View>
  );
}

const styles = themedStyles(() => ({
  // The glass sheet: rounded shoulders over the page, a golden hairline, a lit inner edge and depth going up.
  // Attached (not floating), so the bar's height stays true and every screen's bottom clearance keeps working.
  // No overflow:'hidden': the advisor dock's crown rises above the top edge.
  sheet: {
    backgroundColor: colors.surface,
    experimental_backgroundImage: gradients.glass,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderGoldSoft,
    borderTopStartRadius: radii.xxl,
    borderTopEndRadius: radii.xxl,
    boxShadow: shadows.bar,
  },
  row: { flexDirection: 'row' },
  backdrop: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, borderTopLeftRadius: radii.xxl, borderTopRightRadius: radii.xxl, overflow: 'hidden' },
  // The lit edge: a golden filament along the top, fading out before the rounded shoulders.
  litEdge: { position: 'absolute', top: 0, left: radii.xxl, right: radii.xxl, height: 1, experimental_backgroundImage: gradients.hairline },
  // Emulator review 2026-11-15 (item 35): every number below is the navigator's own (expo-router's bottom-tabs:
  // BottomTabItem `tabVerticalUiKit`, TabBarIcon `wrapperUikit`, Badge) — and since M363 both bars draw THIS item.
  item: { flex: 1, alignItems: 'center', justifyContent: 'flex-start', padding: 5 },
  dockItem: { flex: 1, alignItems: 'center', justifyContent: 'flex-start', padding: 5 },
  slot: { flex: 1 },
  // The mark, in the item's own box: the beam hangs from the sheet's top edge (2.5 pt), 1 pt of air, then the
  // capsule (28 pt): its middle is 1.5 pt above the middle of the 28 pt icon box (which starts under the item's
  // 5 pt padding) — exactly where the icon rises to.
  markLayer: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center' },
  beam: { width: 26, height: 2.5, borderBottomLeftRadius: 3, borderBottomRightRadius: 3, backgroundColor: colors.goldNeon, boxShadow: shadows.glowGoldStrong },
  // The logo's metal: the gold gradient with its bevel (lit top edge, shaded bottom) and a soft halo.
  capsule: {
    width: 52,
    height: 28,
    marginTop: 1,
    borderRadius: radii.pill,
    backgroundColor: colors.gold,
    experimental_backgroundImage: gradients.gold,
    boxShadow: `${shadows.bevel}, ${shadows.glowGold}`,
  },
  iconBox: { width: 31, height: 28, alignItems: 'center', justifyContent: 'center' },
  iconFill: { position: 'absolute', alignSelf: 'center', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%' },
  glyph: { alignItems: 'center', justifyContent: 'center' },
  // The navigator's Badge (size = 0.75 × the icon) wearing the (tabs) bar's `tabBarBadgeStyle`.
  badge: {
    position: 'absolute',
    top: -3,
    end: -3,
    height: TAB_BADGE_SIZE,
    minWidth: 20,
    paddingHorizontal: 4,
    borderRadius: TAB_BADGE_SIZE / 2,
    overflow: 'hidden',
    textAlign: 'center',
    backgroundColor: colors.gold,
    color: colors.goldInk,
    fontFamily: fonts.bold,
    fontSize: 10,
    lineHeight: 14,
    boxShadow: shadows.glowGoldFaint,
  },
  // M242: the unread glow behind the envelope.
  unreadGlow: { position: 'absolute', width: 40, height: 30, borderRadius: radii.pill, backgroundColor: colors.goldSoft },
  label: { ...typography.tabLabel, color: colors.textMuted, textAlign: 'center', backgroundColor: 'transparent' },
  labelActive: { color: colors.goldText },
}));
