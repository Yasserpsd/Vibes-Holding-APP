import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ComponentProps } from 'react';
import { ActivityIndicator, Animated, Pressable, type StyleProp, type ViewStyle } from 'react-native';

import { useFormPalette } from '@/components/form/FormTheme';
import { SarText } from '@/components/SarText';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, shadows, spacing } from '@/theme/tokens';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

type Props = {
  label: string;
  onPress: () => void;
  /** `primary` glows like the logo's metal; `outline` is a lit hairline; `ghost` is text-quiet. */
  /**
   * M331 (owner, 2026-12-03: «بعلامة واتس اب نفسه الأخضر الصريح… ولوجو واتس اب»): `whatsapp` is WhatsApp's own
   * solid green with its white logo and white words — for the button that opens a member's chat, in either tone.
   */
  variant?: 'primary' | 'outline' | 'ghost' | 'whatsapp';
  icon?: IoniconName;
  style?: StyleProp<ViewStyle>;
  disabled?: boolean;
  /** Shows a spinner in place of the icon and mutes the press. */
  loading?: boolean;
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function AppButton({ label, onPress, variant = 'primary', icon, style, disabled = false, loading = false }: Props) {
  const primary = variant === 'primary';
  // M195: inside a FormCard the button wears the club identity — flat gold with navy text (no neon).
  const palette = useFormPalette();
  const whatsapp = variant === 'whatsapp';
  const color = whatsapp ? '#FFFFFF' : palette ? (primary ? palette.buttonText : palette.accent) : primary ? colors.goldInk : colors.goldText;
  const formStyle = palette
    ? primary
      ? { backgroundColor: palette.buttonBg, borderColor: palette.buttonBorder, experimental_backgroundImage: undefined, boxShadow: undefined }
      : variant === 'outline'
        ? { backgroundColor: 'transparent', borderColor: palette.accent }
        : null
    : null;
  const muted = disabled || loading;
  // M38: the button dips under the finger and springs back — felt on every press in the app.
  const [scale] = useState(() => new Animated.Value(1));
  const to = (value: number) => Animated.spring(scale, { toValue: value, speed: 40, bounciness: 5, useNativeDriver: true }).start();
  return (
    <AnimatedPressable
      onPress={muted ? undefined : onPress}
      onPressIn={() => !muted && to(0.96)}
      onPressOut={() => to(1)}
      disabled={muted}
      accessibilityRole="button"
      accessibilityState={{ disabled: muted, busy: loading }}
      style={[styles.base, styles[variant], formStyle, muted && styles.muted, style, { transform: [{ scale }] }]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={color} />
      ) : icon ? (
        <Ionicons name={icon} size={whatsapp ? 22 : 18} color={color} />
      ) : null}
      {/* A definite width (flex) keeps Android from dropping the last Arabic word of the label. */}
      <SarText style={[styles.label, icon || loading ? styles.labelBeside : null, { color }]} numberOfLines={2}>
        {label}
      </SarText>
    </AnimatedPressable>
  );
}

const styles = themedStyles(() => ({
  base: {
    // 44 pt is the smallest comfortable touch target (a one-line label already measures 48).
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm + 4,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  primary: {
    backgroundColor: colors.gold,
    borderColor: colors.goldLight,
    experimental_backgroundImage: gradients.gold,
    boxShadow: shadows.glowGold,
  },
  outline: {
    backgroundColor: colors.goldFaint,
    borderColor: colors.borderGold,
  },
  ghost: {
    backgroundColor: 'transparent',
    borderColor: 'transparent',
  },
  whatsapp: {
    backgroundColor: colors.whatsapp,
    borderColor: colors.whatsapp,
  },
  muted: {
    opacity: 0.55,
  },
  // flexShrink lets a long Arabic label wrap instead of silently dropping its last word (Android row measurement).
  label: {
    fontFamily: fonts.semiBold,
    fontSize: 15,
    lineHeight: 22,
    flexShrink: 1,
    textAlign: 'center',
  },
  // Beside an icon the text gets the row's remaining width outright: Android's row measurement
  // otherwise drops the label's last Arabic word even with room to spare.
  labelBeside: { flexGrow: 1, flexBasis: 0 },
}));
