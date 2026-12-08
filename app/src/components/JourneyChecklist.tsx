import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback } from 'react';
import { Text, View } from 'react-native';

import { useChecklist, useDismissChecklist, type ChecklistStep } from '@/api/journey';
import { useAuth } from '@/auth/AuthProvider';
import { GlassCard } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { chevronForward, textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/** Coming back to the home after doing a step: the card is read again once it is older than this. */
const REFRESH_AFTER_MS = 5_000;

/**
 * M341 «أكمل تجربتك في النادي» (owner, 2026-12-08: «للأعضاء المدفوعين فقط»): the short steps card of the home, under
 * the hero. The SERVER decides everything — who sees it, the words in the app's language, which steps are done (from
 * real facts: the profile, the saved interests, a booking, a message to the advisor) and when it leaves. The card lists
 * only what is LEFT — the count and the bar say how much is done — and each row opens its existing screen; «إخفاء» is
 * remembered on the server, so the card never returns.
 */
export function JourneyChecklist() {
  const router = useRouter();
  const { status, confirmed } = useAuth();
  const query = useChecklist(status === 'signedIn' && confirmed);
  const dismiss = useDismissChecklist();
  const { refetch, dataUpdatedAt } = query;

  useFocusEffect(
    useCallback(() => {
      if (dataUpdatedAt && Date.now() - dataUpdatedAt > REFRESH_AFTER_MS) void refetch();
    }, [dataUpdatedAt, refetch]),
  );

  const card = query.data?.checklist;
  const left = card ? card.steps.filter((step) => !step.done) : [];
  if (!card || left.length === 0) return null;
  const share = card.total > 0 ? Math.min(1, card.done / card.total) : 0;

  return (
    <FadeInView delay={160}>
      <GlassCard golden radius={radii.xl} style={styles.card}>
        <View style={styles.head}>
          <Ionicons name="checkmark-done-circle-outline" size={20} color={colors.gold} />
          <Text style={styles.title}>{card.title}</Text>
          <View style={styles.badge}>
            <Text style={styles.badgeText} numberOfLines={1}>
              {card.progress}
            </Text>
          </View>
          <PressScale onPress={() => dismiss.mutate()} hitSlop={10} accessibilityRole="button" accessibilityLabel={card.hide}>
            <Ionicons name="close" size={18} color={colors.textMuted} />
          </PressScale>
        </View>
        <Text style={styles.subtitle}>{card.subtitle}</Text>
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${Math.round(share * 100)}%` }]} />
        </View>
        <View style={styles.steps}>
          {left.map((step) => (
            <StepRow key={step.key} step={step} onPress={() => router.push(step.route as Href)} />
          ))}
        </View>
      </GlassCard>
    </FadeInView>
  );
}

function StepRow({ step, onPress }: { step: ChecklistStep; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} accessibilityRole="button" accessibilityLabel={`${step.title} — ${step.hint}`}>
      <View style={styles.step}>
        {/* An open circle, on purpose: the row reads as a box still to tick. */}
        <Ionicons name="ellipse-outline" size={22} color={colors.gold} />
        <View style={styles.stepText}>
          <Text style={styles.stepTitle}>{step.title}</Text>
          <Text style={styles.stepHint}>{step.hint}</Text>
        </View>
        <Ionicons name={chevronForward()} size={18} color={colors.goldText} />
      </View>
    </PressScale>
  );
}

const styles = themedStyles(() => ({
  card: { padding: spacing.md, gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1, fontFamily: fonts.bold, fontSize: 15, lineHeight: 23, color: colors.goldLightText, textAlign: textStart },
  badge: { paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGold, backgroundColor: colors.surfaceElevated },
  badgeText: { fontFamily: fonts.medium, fontSize: 11, lineHeight: 16, color: colors.goldText },
  subtitle: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  track: { height: 4, borderRadius: 2, backgroundColor: colors.surfaceElevated, overflow: 'hidden', flexDirection: 'row' },
  fill: { height: 4, borderRadius: 2, backgroundColor: colors.gold },
  steps: { gap: spacing.xs, marginTop: spacing.xs },
  step: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.sm, paddingVertical: spacing.sm, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceElevated },
  stepText: { flex: 1, gap: 2 },
  stepTitle: { fontFamily: fonts.semiBold, fontSize: 14, lineHeight: 22, color: colors.textPrimary, textAlign: textStart },
  stepHint: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
}));
