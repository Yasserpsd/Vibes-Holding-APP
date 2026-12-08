import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';

import type { AgendaEvent } from '@/api/agenda';
import { useSatisfaction, useSatisfactionAnswer, useSatisfactionDismiss, type SatisfactionItem } from '@/api/journey';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { EventFeedback } from '@/components/EventFeedback';
import { FormField } from '@/components/FormField';
import { GlassCard } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { StarsPicker } from '@/components/Stars';
import { textStart } from '@/i18n/direction';
import { offerStoreReview } from '@/lib/storeReview';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

type Stage = 'ask' | 'note' | 'done';

/** Coming back to the screen: the open questions are read again once they are older than this. */
const REFRESH_AFTER_MS = 30_000;

/**
 * M341 «كيف كانت تجربتك؟»: ONE tap out of five about a meetup the member had a booking for, or a request the club
 * closed as done. It is asked here, inside the app, only — never by a notification or a message — once per subject,
 * and never again after «تخطٍّ». The answer goes to the club management alone; no other member ever sees it. After the
 * tap comes one optional short note, and a 5 offers the store's own rating sheet.
 *
 * `subject` narrows the card to one subject (the meetup's own page); without it the home shows the first open one.
 * Every word comes from the server in the app's language.
 */
export function SatisfactionCard({ subject }: { subject?: string }) {
  const { status, confirmed } = useAuth();
  const pending = useSatisfaction(status === 'signedIn' && confirmed);
  const answer = useSatisfactionAnswer();
  const dismiss = useSatisfactionDismiss();
  // The question being answered stays on screen while the server's open list moves on to the next one.
  const [held, setHeld] = useState<SatisfactionItem | null>(null);
  const [stage, setStage] = useState<Stage>('ask');
  const [score, setScore] = useState(0);
  const [note, setNote] = useState('');
  const [thanks, setThanks] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { refetch, dataUpdatedAt } = pending;

  useFocusEffect(
    useCallback(() => {
      if (dataUpdatedAt && Date.now() - dataUpdatedAt > REFRESH_AFTER_MS) void refetch();
    }, [dataUpdatedAt, refetch]),
  );

  const data = pending.data;
  const open = data?.enabled ? (data.items.find((item) => !subject || item.subject === subject) ?? null) : null;
  const item = held ?? open;
  if (!data || !item) return null;
  const busy = answer.isPending || dismiss.isPending;

  const reset = () => {
    setHeld(null);
    setStage('ask');
    setScore(0);
    setNote('');
    setError(null);
  };

  const rate = (stars: number) => {
    if (busy) return;
    setError(null);
    setHeld(item);
    setScore(stars);
    answer.mutate(
      { subject: item.subject, score: stars },
      {
        onSuccess: ({ answer: kept }) => {
          // An answer given earlier on another device stands: follow what the server kept.
          setScore(kept.score);
          setThanks(kept.thanks);
          setStage(kept.note ? 'done' : 'note');
          if (kept.storeReview) void offerStoreReview();
        },
        onError: (cause) => {
          setScore(0);
          setError(cause.message);
        },
      },
    );
  };

  const sendNote = () => {
    const text = note.trim();
    if (busy || !text) return;
    setError(null);
    answer.mutate({ subject: item.subject, score, note: text }, { onSuccess: () => setStage('done'), onError: (cause) => setError(cause.message) });
  };

  const close = () => {
    if (busy) return;
    // Before the tap the cross means «تخطٍّ» (never asked again); after it, it only puts the thanks away.
    if (stage === 'ask') dismiss.mutate(item.subject, { onSuccess: reset, onError: (cause) => setError(cause.message) });
    else reset();
  };

  return (
    <FadeInView offset={8}>
      <GlassCard golden radius={radii.xl} style={styles.card}>
        <View style={styles.head}>
          <Ionicons name="chatbubble-ellipses-outline" size={20} color={colors.gold} />
          <View style={styles.headText}>
            <Text style={styles.title}>{data.question}</Text>
            <Text style={styles.about}>{`${item.kindLabel} · ${item.title}`}</Text>
          </View>
          <PressScale onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel={data.skip}>
            <Ionicons name="close" size={18} color={colors.textMuted} />
          </PressScale>
        </View>
        {stage === 'ask' ? (
          <View style={[styles.stars, busy ? styles.busy : null]}>
            <StarsPicker value={score} onChange={rate} size={36} />
          </View>
        ) : (
          <>
            <View style={styles.stars}>
              <StarsPicker value={score} onChange={() => undefined} size={26} />
            </View>
            <Notice tone="success" text={thanks || data.thanks} />
          </>
        )}
        {stage === 'note' ? (
          <>
            <FormField label={data.noteHint} value={note} onChangeText={setNote} maxLength={data.noteMax} multiline />
            <AppButton label={data.send} icon="send-outline" variant="outline" loading={answer.isPending} disabled={!note.trim()} onPress={sendNote} />
          </>
        ) : null}
        {error ? <Notice tone="warning" text={error} support /> : null}
      </GlassCard>
    </FadeInView>
  );
}

/**
 * The meetup's own page. Where the club runs the 1–5 question, it REPLACES M301's two-button one on this build (an
 * answer on either side closes the other on the server); where the server has it switched off, or does not know the
 * route yet, M301's question stays exactly as it was.
 */
export function EventSatisfaction({ event }: { event: AgendaEvent }) {
  const { status, confirmed } = useAuth();
  const signedIn = status === 'signedIn' && confirmed;
  const pending = useSatisfaction(signedIn);
  if (signedIn && pending.isLoading) return null;
  if (signedIn && pending.data?.enabled) return <SatisfactionCard subject={`meetup:${event.id}`} />;
  return <EventFeedback event={event} />;
}

const styles = themedStyles(() => ({
  card: { padding: spacing.md, gap: spacing.md },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  headText: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 23, color: colors.goldLightText, textAlign: textStart },
  about: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  stars: { alignItems: 'center' },
  busy: { opacity: 0.5 },
}));
