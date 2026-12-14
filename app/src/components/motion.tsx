import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, I18nManager, Pressable, StyleSheet, Text, View, type AccessibilityRole, type AccessibilityState, type DimensionValue, type LayoutChangeEvent, type StyleProp, type TextProps, type ViewStyle } from 'react-native';

import { tick } from '@/lib/haptics';
import { themedStyles } from '@/theme/styles';
import { colors, gradients, radii, shadows, spacing } from '@/theme/tokens';

/**
 * M38: the app's motion, with the core `Animated` API only — no new native module, so every
 * animation ships over OTA on the current binary. Transforms and opacity run on the native driver.
 */

/**
 * M152 (owner: «التطبيق بطيء شوية»): every entrance delay in the app is scaled down here, so the
 * content stops «arriving» long after its data is there. 1 restores the M38 timings.
 */
const DELAY_SCALE = 0.55;

/** Staggers a list: the first cards slide in one after the other, the rest appear instantly. */
export const entranceDelay = (index: number, step = 60, cap = 5) => Math.min(Math.max(index, 0), cap) * step;

type FadeInProps = {
  children: ReactNode;
  delay?: number;
  duration?: number;
  /** How far the content slides up while fading in; 0 fades in place. */
  offset?: number;
  style?: StyleProp<ViewStyle>;
};

/**
 * Mount entrance: fade in while sliding up a little. Vertical only, so RTL never mirrors it.
 * M363: the content also settles from 98.5% to its full size (a lens coming into focus — one transform more on
 * the same native-driver value, no extra animation), and under the OS «reduce motion» switch it only fades.
 * The switch is read from the module's own copy: 450 entrances must not each open a listener.
 */
export function FadeInView({ children, delay = 0, duration = 340, offset = 16, style }: FadeInProps) {
  const [progress] = useState(() => new Animated.Value(0));
  const [still] = useState(() => reduceMotion);
  useEffect(() => {
    const animation = Animated.timing(progress, { toValue: 1, duration, delay: delay * DELAY_SCALE, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [progress, delay, duration]);
  const transform = still
    ? undefined
    : [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [offset, 0] }) }, { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1] }) }];
  return <Animated.View style={[style, { opacity: progress, transform }]}>{children}</Animated.View>;
}

type PressScaleProps = {
  children: ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  /** The pressable content box (layout, borders, padding). */
  style?: StyleProp<ViewStyle>;
  /** The animated wrapper (margins, flex within the parent). */
  wrapStyle?: StyleProp<ViewStyle>;
  /** V2: a golden halo rises around the card while the finger is down. */
  glow?: boolean;
  /** Corner radius of the glow halo; match the card's borderRadius. */
  glowRadius?: number;
  accessibilityRole?: AccessibilityRole;
  accessibilityLabel?: string;
  /** Forwarded to the inner Pressable so selected/checked states keep announcing. */
  accessibilityState?: AccessibilityState;
  hitSlop?: number;
  /** M363: the light tick under the finger (silent on a binary without the haptics module). */
  haptic?: boolean;
};

/** A touch the finger can feel: the card dips under the press and springs back (optionally lighting up). */
export function PressScale({ children, onPress, onLongPress, disabled, style, wrapStyle, glow = false, glowRadius = radii.lg, accessibilityRole = 'button', accessibilityLabel, accessibilityState, hitSlop, haptic = true }: PressScaleProps) {
  const [scale] = useState(() => new Animated.Value(1));
  const [halo] = useState(() => new Animated.Value(0));
  const to = (value: number) => {
    Animated.spring(scale, { toValue: value, speed: 40, bounciness: 5, useNativeDriver: true }).start();
    if (glow) Animated.timing(halo, { toValue: value < 1 ? 1 : 0, duration: 180, useNativeDriver: true }).start();
  };
  return (
    <Animated.View style={[wrapStyle, { transform: [{ scale }] }]}>
      {glow ? (
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { opacity: halo, borderRadius: glowRadius, borderWidth: 1, borderColor: colors.borderGold, boxShadow: shadows.glowGold }]}
        />
      ) : null}
      <Pressable
        onPress={onPress}
        onLongPress={onLongPress}
        disabled={disabled}
        onPressIn={() => {
          to(0.965);
          if (haptic && onPress) tick();
        }}
        onPressOut={() => to(1)}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        hitSlop={hitSlop}
        style={style}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

/** A slow, weightless float for hero marks (the emblem breathing over the welcome screen). */
/**
 * Perf (owner, 2026-10-19 round 2: «لسه تقيل جدا في الحركة بالذات في اول صفحة»): the endless float
 * loops are RETIRED — every Floating is now a still wrapper, so no screen keeps animating forever.
 * The entrance animations (FadeInView / PopIn) run once and stop, and they carry the life now.
 */
export function Floating({ children, style }: { children: ReactNode; amplitude?: number; duration?: number; style?: StyleProp<ViewStyle> }) {
  return <View style={style}>{children}</View>;
}

/** Badges and icons pop into place with a spring — sharper than a fade for small elements. */
export function PopIn({ children, delay = 0, style }: { children: ReactNode; delay?: number; style?: StyleProp<ViewStyle> }) {
  const [pop] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const animation = Animated.sequence([
      Animated.delay(delay * DELAY_SCALE),
      Animated.spring(pop, { toValue: 1, speed: 16, bounciness: 9, useNativeDriver: true }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [pop, delay]);
  return (
    <Animated.View style={[style, { opacity: pop, transform: [{ scale: pop.interpolate({ inputRange: [0, 1], outputRange: [0.82, 1] }) }] }]}>
      {children}
    </Animated.View>
  );
}

/**
 * M84e: an attention shake — the content swings a few degrees and settles. One-shot on mount;
 * `repeatEvery` re-runs it as a gentle periodic nudge (keep that to one element per screen).
 */
export function Wiggle({ children, delay = 0, repeatEvery, style }: { children: ReactNode; delay?: number; repeatEvery?: number; style?: StyleProp<ViewStyle> }) {
  const [swing] = useState(() => new Animated.Value(0));
  // Review 2026-11-15: the repeating nudge is an endless loop, so it follows M152's rule and rests under
  // «reduce motion»; the one-shot shake still runs.
  const reduced = useReducedMotion();
  const repeat = reduced ? undefined : repeatEvery;
  useEffect(() => {
    const shake = () =>
      Animated.sequence([
        Animated.timing(swing, { toValue: 1, duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(swing, { toValue: -1, duration: 140, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(swing, { toValue: 0.6, duration: 120, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(swing, { toValue: 0, duration: 110, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      ]);
    const animation = repeat
      ? Animated.loop(Animated.sequence([Animated.delay(delay), shake(), Animated.delay(repeat)]))
      : Animated.sequence([Animated.delay(delay), shake()]);
    animation.start();
    return () => animation.stop();
  }, [swing, delay, repeat]);
  return (
    <Animated.View style={[style, { transform: [{ rotate: swing.interpolate({ inputRange: [-1, 1], outputRange: ['-9deg', '9deg'] }) }] }]}>
      {children}
    </Animated.View>
  );
}

/**
 * M152: the OS «reduce motion» switch is respected app-wide — the endless breathing loops below
 * hold still at a mid value; one-shot entrances keep running (short, and they settle).
 */
let reduceMotion = false;
AccessibilityInfo.isReduceMotionEnabled()
  .then((on) => {
    reduceMotion = on;
  })
  .catch(() => undefined);
// M363: the module's copy follows the switch by itself, so a component can read it at mount without a listener.
AccessibilityInfo.addEventListener('reduceMotionChanged', (on) => {
  reduceMotion = on;
});

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(reduceMotion);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => {
        reduceMotion = on;
        if (live) setReduced(on);
      })
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (on) => {
      reduceMotion = on;
      setReduced(on);
    });
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}

/**
 * M152: a slow in-out breath (0 → 1 → 0, `period` ms per cycle) on the native driver. Idle while
 * `active` is false, and held still at 0.5 under reduce-motion so the glow stays visible without moving.
 */
export function useBreath(active: boolean, period = 2000): Animated.Value {
  const [breath] = useState(() => new Animated.Value(0));
  const reduced = useReducedMotion();
  useEffect(() => {
    if (!active || reduced) {
      breath.setValue(active && reduced ? 0.5 : 0);
      return;
    }
    const half = period / 2;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, { toValue: 1, duration: half, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(breath, { toValue: 0, duration: half, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [breath, active, reduced, period]);
  return breath;
}

type GlowButtonProps = {
  children: ReactNode;
  /** False parks the button: no halo, no motion (a send button with nothing to send). */
  enabled?: boolean;
  /** The louder state — faster breath, wider neon ring (the mic while it records). */
  strong?: boolean;
  /** Corner radius of the halo; match the button's borderRadius. */
  radius?: number;
  style?: StyleProp<ViewStyle>;
};

/**
 * M152 (owner: «أي بوتون كده يكون متوهج خفيف ومتحرك خفيف بحيث أفهم إن ده بوتون»): a primary action
 * wrapped in a breathing golden halo — the ring swells and brightens (~2 s per breath) while the
 * button itself scales 1 → 1.05. Core Animated + boxShadow only, so it ships over OTA on the 1.1.0 binary.
 */
export function GlowButton({ children, enabled = true, strong = false, radius = radii.pill, style }: GlowButtonProps) {
  const breath = useBreath(enabled, strong ? 1300 : 2000);
  const scale = breath.interpolate({ inputRange: [0, 1], outputRange: [1, strong ? 1.07 : 1.05] });
  const haloOpacity = breath.interpolate({ inputRange: [0, 1], outputRange: [strong ? 0.6 : 0.3, 1] });
  const haloScale = breath.interpolate({ inputRange: [0, 1], outputRange: [1.02, strong ? 1.24 : 1.14] });
  return (
    <Animated.View style={[style, { transform: [{ scale }] }]}>
      {enabled ? (
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              borderRadius: radius,
              borderWidth: 1,
              borderColor: strong ? colors.goldNeon : colors.borderGold,
              boxShadow: strong ? shadows.glowGoldStrong : shadows.glowGold,
              opacity: haloOpacity,
              transform: [{ scale: haloScale }],
            },
          ]}
        />
      ) : null}
      {children}
    </Animated.View>
  );
}

/** A soft opacity loop for skeletons and waiting states. */
export function usePulse(from = 0.4, to = 1, duration = 700): Animated.Value {
  const [pulse] = useState(() => new Animated.Value(from));
  // Review 2026-11-15: under «reduce motion» the skeleton holds still at a mid value (visible, not breathing).
  const reduced = useReducedMotion();
  useEffect(() => {
    if (reduced) {
      pulse.setValue((from + to) / 2);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: to, duration, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: from, duration, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, from, to, duration, reduced]);
  return pulse;
}

/**
 * M363: the skeleton. ONE native-driver value sweeps a light band across the ghost cards while a page loads; each
 * ghost card clips its own copy of the band, so the light is only ever seen on the cards. It replaces the old
 * opacity breath (the same single loop, alive only while something loads) and stands still under «reduce motion».
 *
 * `Skeleton` owns the sweep. Every shape below works alone (it makes its own `Skeleton`) or inside a shared one.
 */
type Sweep = { progress: Animated.Value; width: number };

const SkeletonContext = createContext<Sweep | null | undefined>(undefined);

function SkeletonRoot({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const [progress] = useState(() => new Animated.Value(0));
  const [width, setWidth] = useState(0);
  const reduced = useReducedMotion();
  const moving = !reduced && width > 0;
  useEffect(() => {
    if (!moving) return;
    progress.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(progress, { toValue: 1, duration: 1250, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.delay(350),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [progress, moving]);
  const sweep = useMemo<Sweep | null>(() => (moving ? { progress, width } : null), [moving, progress, width]);
  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next !== width) setWidth(next);
  };
  return (
    <SkeletonContext.Provider value={sweep}>
      <View style={[skeletonStyles.wrap, style]} onLayout={onLayout} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {children}
      </View>
    </SkeletonContext.Provider>
  );
}

/** The frame that owns the one sweep. Shapes placed inside share it; a nested Skeleton is a plain column. */
export function Skeleton({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const outer = useContext(SkeletonContext);
  if (outer !== undefined) return <View style={[skeletonStyles.wrap, style]}>{children}</View>;
  return <SkeletonRoot style={style}>{children}</SkeletonRoot>;
}

/** A ghost card: clips the light band to its own rounded box. Put SkeletonBlock children inside. */
export function SkeletonFrame({ children, style }: { children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const sweep = useContext(SkeletonContext);
  if (sweep === undefined) {
    return (
      <SkeletonRoot>
        <SkeletonFrame style={style}>{children}</SkeletonFrame>
      </SkeletonRoot>
    );
  }
  // The band enters from the side the reading starts on and leaves at the other; translateX is never mirrored by RTL.
  const far = sweep ? sweep.width : 0;
  const range = I18nManager.isRTL ? [far, -far] : [-far, far];
  return (
    <View style={[skeletonStyles.frame, style]}>
      {children}
      {sweep ? (
        <Animated.View
          pointerEvents="none"
          style={[
            skeletonStyles.band,
            { width: Math.min(260, Math.round(sweep.width * 0.6)), experimental_backgroundImage: gradients.shimmer, transform: [{ translateX: sweep.progress.interpolate({ inputRange: [0, 1], outputRange: range }) }] },
          ]}
        />
      ) : null}
    </View>
  );
}

/** A plain ghost block (a thumb, a line of text, a button). */
export function SkeletonBlock({ width = '100%', height = 12, radius = radii.sm, style }: { width?: DimensionValue; height?: DimensionValue; radius?: number; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ width, height, borderRadius: radius, backgroundColor: colors.skeleton }, style]} />;
}

/** Ghost cards while a list loads: alive, instead of an empty page with a spinner. */
export function SkeletonCards({ count = 3 }: { count?: number }) {
  return (
    <Skeleton>
      {Array.from({ length: count }, (_, index) => (
        <SkeletonFrame key={index} style={skeletonStyles.card}>
          <SkeletonBlock width={72} height={72} radius={radii.md} />
          <View style={skeletonStyles.lines}>
            <SkeletonBlock />
            <SkeletonBlock width="70%" />
            <SkeletonBlock width="45%" />
          </View>
        </SkeletonFrame>
      ))}
    </Skeleton>
  );
}

/** One ghost text card: a heading bar and a few lines. */
export function SkeletonLines({ lines = 3 }: { lines?: number }) {
  return (
    <Skeleton>
      <SkeletonFrame style={skeletonStyles.text}>
        <SkeletonBlock width="55%" height={16} />
        {Array.from({ length: lines }, (_, index) => (
          <SkeletonBlock key={index} width={index === lines - 1 ? '62%' : '100%'} />
        ))}
      </SkeletonFrame>
    </Skeleton>
  );
}

/** A ghost banner or hero block. */
export function SkeletonHero({ height = 200 }: { height?: number }) {
  return (
    <Skeleton>
      <SkeletonFrame style={[skeletonStyles.hero, { height }]}>
        <SkeletonBlock width="48%" height={18} />
        <SkeletonBlock width="72%" />
      </SkeletonFrame>
    </Skeleton>
  );
}

/** A ghost grid of tiles (doors, services, companies). */
export function SkeletonTiles({ count = 4, columns = 2, height = 96 }: { count?: number; columns?: number; height?: number }) {
  const rows = Math.ceil(count / columns);
  return (
    <Skeleton>
      {Array.from({ length: rows }, (_, row) => (
        <View key={row} style={skeletonStyles.tileRow}>
          {Array.from({ length: columns }, (_unused, column) =>
            row * columns + column < count ? (
              <SkeletonFrame key={column} style={[skeletonStyles.tile, { height }]}>
                <SkeletonBlock width={32} height={32} radius={radii.md} />
                <SkeletonBlock width="70%" />
              </SkeletonFrame>
            ) : (
              <View key={column} style={skeletonStyles.tileGap} />
            ),
          )}
        </View>
      ))}
    </Skeleton>
  );
}

/** The home's shape while its first data arrives: the hero, a row of doors, then two list rows. */
export function SkeletonHome() {
  return (
    <Skeleton>
      <SkeletonHero height={210} />
      <SkeletonTiles count={2} columns={2} />
      <SkeletonCards count={2} />
    </Skeleton>
  );
}

/**
 * Counts the shown number from where it stands to its target (the first render counts up from zero).
 * M363: a screen that calls this hook re-renders WHOLE about 20 times while the number runs — prefer <CountUp>,
 * which keeps the counting inside one Text. Under «reduce motion» the number is simply there.
 */
export function useCountUp(target: number, duration = 800): number {
  const [value, setValue] = useState(() => (reduceMotion ? target : 0));
  const latest = useRef(value);
  useEffect(() => {
    const from = latest.current;
    if (from === target) return;
    // Under «reduce motion» the first step is also the last: the number lands on its value at once.
    const span = reduceMotion ? 0 : duration;
    const start = Date.now();
    const timer = setInterval(() => {
      const progress = span > 0 ? Math.min(1, (Date.now() - start) / span) : 1;
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = Math.round(from + (target - from) * eased);
      latest.current = next;
      setValue(next);
      if (progress >= 1) clearInterval(timer);
    }, 40);
    return () => clearInterval(timer);
  }, [target, duration]);
  return value;
}

type CountUpProps = Omit<TextProps, 'children'> & {
  value: number;
  duration?: number;
  /** How the running number is written (default: the plain integer). */
  format?: (shown: number) => string;
  prefix?: string;
  suffix?: string;
  /** For a number that is not written by a plain Text (a price with the riyal sign): draws the running number itself. */
  render?: (shown: number) => ReactNode;
};

/**
 * M363: a number that counts to its value inside its OWN Text — the screen around it renders once, not on every
 * step. Takes every Text prop (style, numberOfLines…). Screen readers get the final value, not the running one.
 */
export function CountUp({ value, duration = 800, format, prefix = '', suffix = '', render, accessibilityLabel, ...text }: CountUpProps) {
  const shown = useCountUp(value, duration);
  if (render) return <>{render(shown)}</>;
  const write = (n: number) => `${prefix}${format ? format(n) : n}${suffix}`;
  return (
    <Text accessibilityLabel={accessibilityLabel ?? write(value)} {...text}>
      {write(shown)}
    </Text>
  );
}

/** A light band sweeping across gold surfaces (the membership card's metal sheen). */
export function Sheen({ width, height, band = 90, duration = 2600, delay = 1200, color = 'rgba(255, 244, 204, 0.14)' }: { width: number; height: number; band?: number; duration?: number; delay?: number; /** M271: a card of another colour sweeps its own light. */ color?: string }) {
  const [progress] = useState(() => new Animated.Value(0));
  const reduced = useReducedMotion();
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(progress, { toValue: 1, duration, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.delay(delay),
        Animated.timing(progress, { toValue: 0, duration: 0, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [progress, duration, delay, reduced]);
  const travel = width + band * 2;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]}>
      <Animated.View
        style={{
          position: 'absolute',
          top: -height * 0.4,
          left: -band * 2,
          width: band,
          height: height * 1.8,
          backgroundColor: color,
          transform: [
            { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [0, travel] }) },
            { rotate: '18deg' },
          ],
        }}
      />
    </View>
  );
}

/** A bar growing to its share (poll results, meters). Width animates on the JS driver: a few bars, no cost. */
export function GrowBar({ percent, color = colors.gold, height = 8, trackColor = colors.surfaceElevated, delay = 0 }: { percent: number; color?: string; height?: number; trackColor?: string; delay?: number }) {
  const [progress] = useState(() => new Animated.Value(0));
  const share = Math.max(0, Math.min(100, percent));
  useEffect(() => {
    const animation = Animated.timing(progress, { toValue: share, duration: 650, delay, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [progress, share, delay]);
  return (
    <View style={{ height, borderRadius: height / 2, backgroundColor: trackColor, overflow: 'hidden' }}>
      <Animated.View style={{ height: '100%', borderRadius: height / 2, backgroundColor: color, width: progress.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }) }} />
    </View>
  );
}

const skeletonStyles = themedStyles(() => ({
  wrap: { gap: spacing.sm, alignSelf: 'stretch' },
  frame: {
    overflow: 'hidden',
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.skeletonCard,
  },
  // Wider than it needs to be and placed by translateX alone, so the same numbers work in both directions.
  band: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  card: { flexDirection: 'row', gap: spacing.md, padding: spacing.md },
  lines: { flex: 1, gap: spacing.sm, justifyContent: 'center' },
  text: { gap: spacing.sm, padding: spacing.md },
  hero: { justifyContent: 'flex-end', gap: spacing.sm, padding: spacing.md, borderRadius: radii.xl },
  tileRow: { flexDirection: 'row', gap: spacing.sm },
  tile: { flex: 1, justifyContent: 'space-between', padding: spacing.md },
  tileGap: { flex: 1 },
}));
