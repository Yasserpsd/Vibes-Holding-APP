import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';

import { useAnswerFollowUp, useUnlockFollowUps, type FollowUpAnswer, type FollowUpItem } from '@/api/followup';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { t, type StringKey } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/** Coming back to the screen: the open questions are read again once they are older than this. */
const REFRESH_AFTER_MS = 30_000;

const THANKS: Record<FollowUpAnswer, StringKey> = { yes: 'followup.thanks.yes', not_yet: 'followup.thanks.notYet', no: 'followup.thanks.no' };

/**
 * M344 «هل تواصلت مع صاحب المشروع؟»: one question about a project the member unlocked from the app a week earlier —
 * yes / not yet / no, one tap, final. The server decides when it opens (never for an unlock older than the feature)
 * and closes it by itself after a while. The answer goes to the club management alone; no other member and no
 * founder ever sees it, and the card shows nothing of the founder's contact data.
 *
 * `projectId` narrows the card to that project (its own page); without it the home shows the newest open question
 * and names the project, which opens on a tap.
 */
export function UnlockFollowUp({ projectId }: { projectId?: number }) {
  const router = useRouter();
  const { status, confirmed, me } = useAuth();
  const account = status === 'signedIn' && confirmed ? String(me?.id ?? 'me') : null;
  const pending = useUnlockFollowUps(account);
  const answer = useAnswerFollowUp(account);
  // The question that was just answered stays on screen with its thanks while the server's list moves on.
  const [held, setHeld] = useState<{ item: FollowUpItem; answer: FollowUpAnswer } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { refetch, dataUpdatedAt } = pending;

  useFocusEffect(
    useCallback(() => {
      if (dataUpdatedAt && Date.now() - dataUpdatedAt > REFRESH_AFTER_MS) void refetch();
    }, [dataUpdatedAt, refetch]),
  );

  const open = pending.data?.items.find((entry) => projectId === undefined || entry.projectId === projectId) ?? null;
  const item = held?.item ?? open;
  if (!item) return null;
  const busy = answer.isPending;

  const tap = (choice: FollowUpAnswer) => {
    if (busy) return;
    setError(null);
    answer.mutate(
      { projectId: item.projectId, answer: choice },
      // An answer given earlier on another device stands: the thanks follow what the server kept.
      { onSuccess: (result) => setHeld({ item, answer: result.answer }), onError: (cause) => setError(cause.message) },
    );
  };

  return (
    <FadeInView offset={8}>
      <GlassCard golden radius={radii.xl} style={styles.card}>
        <View style={styles.head}>
          <Ionicons name="chatbubbles-outline" size={20} color={colors.gold} />
          <View style={styles.headText}>
            <Text style={styles.title}>{t('followup.question')}</Text>
            {projectId === undefined ? (
              <PressScale onPress={() => router.push(`/project/${item.projectId}` as Href)} accessibilityRole="link" accessibilityLabel={t('followup.open', { title: item.title })}>
                <Text style={styles.project} numberOfLines={2}>
                  {item.title}
                </Text>
              </PressScale>
            ) : null}
          </View>
          {held ? (
            <PressScale onPress={() => setHeld(null)} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('common.close')}>
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </PressScale>
          ) : null}
        </View>
        {held ? (
          <Notice tone="success" text={t(THANKS[held.answer])} />
        ) : (
          <>
            <View style={[styles.answers, busy ? styles.busy : null]}>
              <AppButton style={styles.answer} label={t('followup.yes')} disabled={busy} onPress={() => tap('yes')} />
              <AppButton style={styles.answer} label={t('followup.notYet')} variant="outline" disabled={busy} onPress={() => tap('not_yet')} />
              <AppButton style={styles.answer} label={t('followup.no')} variant="outline" disabled={busy} onPress={() => tap('no')} />
            </View>
            <Text style={styles.private}>{t('followup.private')}</Text>
          </>
        )}
        {error ? <Notice tone="warning" text={error} support /> : null}
      </GlassCard>
    </FadeInView>
  );
}

const styles = themedStyles(() => ({
  card: { padding: spacing.md, gap: spacing.md },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  headText: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 23, color: colors.goldLightText, textAlign: textStart },
  project: { ...typography.caption, fontFamily: fonts.medium, color: colors.textPrimary, textAlign: textStart },
  answers: { flexDirection: 'row', gap: spacing.sm },
  answer: { flex: 1 },
  busy: { opacity: 0.5 },
  private: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
}));
