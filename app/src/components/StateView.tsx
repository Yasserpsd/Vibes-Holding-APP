import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { Animated, Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { AppButton } from '@/components/AppButton';
import { FadeInView, SkeletonCards, usePulse, Wiggle } from '@/components/motion';
import { SupportLink } from '@/components/SupportLink';
import { t } from '@/i18n';
import { themedStyles } from '@/theme/styles';
import { colors, gradients, radii, shadows, spacing, typography } from '@/theme/tokens';

type Props = {
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty?: boolean;
  emptyText?: string;
  /** M288: a second way out of a failed screen, under «إعادة المحاولة» (the inbox for a message that did not open). */
  action?: { label: string; icon: ComponentProps<typeof AppButton>['icon']; onPress: () => void };
};

/** Loading, error and empty states for list and detail screens. */
export function StateView({ loading, error, onRetry, empty, emptyText, action }: Props) {
  if (loading) {
    // M38: ghost cards while the list loads, instead of a bare spinner (M363: a light band sweeps them).
    return (
      <View style={styles.skeleton} accessibilityLabel={t('common.loading')}>
        <SkeletonCards />
      </View>
    );
  }
  if (error) {
    return (
      <View style={styles.box}>
        <FadeInView offset={10}>
          {/* M84e: the offline cloud nudges every few seconds — the eye lands on the retry. */}
          <Wiggle delay={400} repeatEvery={3600}>
            <View style={styles.iconRing}>
              <Ionicons name="cloud-offline-outline" size={32} color={colors.goldLightText} />
            </View>
          </Wiggle>
        </FadeInView>
        <FadeInView delay={90} offset={10}>
          <Text style={styles.text}>{errorMessage(error)}</Text>
        </FadeInView>
        {onRetry ? (
          // M288 (owner's screenshot, 2026-11-29: a lone arrow under «المنشور غير موجود»): the box centres its children,
          // and a button left to its own width lost its label (the label beside an icon has no width of its own). The
          // row is stretched, so «إعادة المحاولة» is written on it.
          <FadeInView delay={180} offset={10} style={styles.actionRow}>
            <AppButton label={t('common.retry')} variant="outline" icon="refresh" onPress={onRetry} />
          </FadeInView>
        ) : null}
        {action ? (
          <FadeInView delay={240} offset={10} style={styles.actionRow}>
            <AppButton label={action.label} icon={action.icon} onPress={action.onPress} />
          </FadeInView>
        ) : null}
        {/* Owner (2026-11-03): every failed screen offers the management's WhatsApp line right away. */}
        <SupportLink problem={errorMessage(error)} />
      </View>
    );
  }
  if (empty) {
    return (
      <View style={styles.box}>
        <FadeInView offset={10}>
          <EmptyMark />
        </FadeInView>
        <FadeInView delay={90} offset={10}>
          <Text style={styles.text}>{emptyText ?? t('common.noResults')}</Text>
        </FadeInView>
      </View>
    );
  }
  return null;
}

/**
 * The empty state's breathing mark. M363: its own component, so the breath runs only while an empty state is on
 * screen — the hook used to sit in StateView itself and kept an endless loop alive on every screen that mounts a
 * StateView, even when it drew nothing.
 */
function EmptyMark() {
  const pulse = usePulse(0.55, 1, 900);
  return (
    <Animated.View style={{ opacity: pulse }}>
      <View style={styles.iconRing}>
        <Ionicons name="search-outline" size={32} color={colors.goldLightText} />
      </View>
    </Animated.View>
  );
}

const styles = themedStyles(() => ({
  skeleton: {
    paddingVertical: spacing.md,
  },
  box: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.lg,
  },
  actionRow: { alignSelf: 'stretch', paddingHorizontal: spacing.xl },
  iconRing: {
    width: 72,
    height: 72,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    backgroundColor: colors.goldFaint,
    // M363: a small glass medallion — golden wash, lit top edge, the cards' own depth.
    experimental_backgroundImage: gradients.goldWash,
    boxShadow: shadows.cardGold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
  },
}));
