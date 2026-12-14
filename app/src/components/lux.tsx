import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, Image, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useReducedMotion } from '@/components/motion';
import { colors, gradients, radii, shadows } from '@/theme/tokens';

/**
 * Luxury visual primitives for the V2 overhaul. Everything here is core RN only
 * (boxShadow + experimental_backgroundImage, both supported by the current binary's
 * new architecture), so the whole look ships over OTA.
 */

const emblem = require('../../assets/images/club-emblem.png');

type GoldGradientProps = {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Gradient preset from the theme; `gold` reads like the logo's metal. */
  variant?: keyof typeof gradients;
  /**
   * M363: the metal bevel — a lit top edge and a shaded bottom edge inside the surface. On by default for the
   * gold metal (icons, badges, call-to-action pills), off for the washes. A `boxShadow` in `style` replaces it.
   */
  bevel?: boolean;
};

/** A view washed in one of the brand gradients, with a solid fallback color underneath. */
export function GoldGradient({ children, style, variant = 'gold', bevel = variant === 'gold' }: GoldGradientProps) {
  const fallback = variant === 'gold' ? colors.gold : colors.surfaceElevated;
  return (
    <View style={[{ backgroundColor: fallback, experimental_backgroundImage: gradients[variant] }, bevel ? { boxShadow: shadows.bevel } : null, style]}>
      {children}
    </View>
  );
}

type GlassCardProps = {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Gold hairline border + faint halo; the default quiet card keeps the neutral border. */
  golden?: boolean;
  /** Corner radius of the card (keep it in sync with inner content). */
  radius?: number;
  /** M363: the diagonal glass light across the card's top corner; `false` keeps the plain machined surface. */
  sheen?: boolean;
};

/**
 * The standard premium card: machined dark surface, hairline border, soft depth.
 * M363: the depth now carries a lit top edge (`shadows.card` / `cardGold`: an inset highlight + the drop shadow in
 * one boxShadow), and a glass sheen is painted INTO the background (two gradients in one background image), so the
 * card gains the look without a single extra view.
 */
export function GlassCard({ children, style, golden = false, radius = radii.lg, sheen = true }: GlassCardProps) {
  return (
    <View
      style={[
        {
          borderRadius: radius,
          borderWidth: 1,
          borderColor: golden ? colors.borderGold : colors.border,
          backgroundColor: colors.surface,
          experimental_backgroundImage: sheen ? `${gradients.sheen}, ${gradients.surface}` : gradients.surface,
          boxShadow: golden ? shadows.cardGold : shadows.card,
          overflow: 'hidden',
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/**
 * M363: the «aurora» — two soft lights (gold from above, navy from the side) behind the top of a screen. A still
 * view: no animation, no touches, drawn once. Absolutely placed at the top of its parent, UNDER the content; a
 * photograph heading covers it, so it is never seen over a picture.
 */
export function Aurora({ height = 360, style }: { height?: number; style?: StyleProp<ViewStyle> }) {
  return <View pointerEvents="none" style={[styles.aurora, { height, experimental_backgroundImage: gradients.aurora }, style]} />;
}

/** M363: the glass light alone, for a surface that is not a GlassCard (a bar, a header). First child of the surface. */
export function GlassSheen({ radius = 0, style }: { radius?: number; style?: StyleProp<ViewStyle> }) {
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, experimental_backgroundImage: gradients.sheen }, style]} />;
}

type NeonPulseProps = {
  /** Match the wrapped surface's borderRadius so the ring hugs its corners. */
  radius?: number;
  /** Peak halo; the ring breathes between a whisper and this. */
  intensity?: 'soft' | 'strong';
  /** M271: the ring and halo of a card that is not gold. */
  color?: string;
  halo?: string;
  duration?: number;
};

/**
 * A breathing golden neon ring. Absolutely fills its parent (which needs position
 * relative — any RN View is), ignores touches, animates opacity on the native driver.
 */
export function NeonPulse({ radius = radii.lg, intensity = 'soft', duration = 2200, color, halo }: NeonPulseProps) {
  const [glow] = useState(() => new Animated.Value(0.35));
  // Review 2026-11-15: the endless breathing holds still at a mid glow under «reduce motion».
  const reduced = useReducedMotion();
  useEffect(() => {
    if (reduced) {
      glow.setValue(0.7);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(glow, { toValue: 1, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(glow, { toValue: 0.35, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [glow, duration, reduced]);
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          opacity: glow,
          borderRadius: radius,
          borderWidth: 1,
          borderColor: color ?? colors.borderGold,
          boxShadow: halo ?? (intensity === 'strong' ? shadows.glowGoldStrong : shadows.glowGold),
        },
      ]}
    />
  );
}

/** A thin golden divider that reads as a lit filament, not a border. */
export function GoldHairline({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View
      style={[
        {
          height: StyleSheet.hairlineWidth * 2,
          borderRadius: 1,
          backgroundColor: colors.goldDark,
          experimental_backgroundImage: gradients.hairline,
        },
        style,
      ]}
    />
  );
}

type EmblemWatermarkProps = {
  /** Rendered size of the emblem square. */
  size?: number;
  /** Watermark strength; stays a whisper by default. */
  opacity?: number;
  style?: StyleProp<ViewStyle>;
};

/** The club emblem ghosted behind content. Position via `style` (start/end/top/bottom are RTL-aware). */
export function EmblemWatermark({ size = 220, opacity = 0.05, style }: EmblemWatermarkProps) {
  return (
    <View pointerEvents="none" style={[styles.watermark, style]}>
      <Image source={emblem} style={{ width: size, height: size, opacity }} resizeMode="contain" />
    </View>
  );
}

const styles = StyleSheet.create({
  watermark: { position: 'absolute', top: -24, end: -40 },
  aurora: { position: 'absolute', top: 0, left: 0, right: 0 },
});
