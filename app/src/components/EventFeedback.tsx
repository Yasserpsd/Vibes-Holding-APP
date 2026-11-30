import { useState } from 'react';
import { Text, View } from 'react-native';

import { useAgendaFeedback, type AgendaEvent } from '@/api/agenda';
import { AppButton } from '@/components/AppButton';
import { FormField } from '@/components/FormField';
import { GlassCard } from '@/components/lux';
import { FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { askStoreRating } from '@/components/RateUsPrompt';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, spacing, typography } from '@/theme/tokens';

type Step = 'ask' | 'happy' | 'unhappy' | 'sent';

/**
 * M301 «سؤال واحد بعد الحضور»: the day after an event, whoever was verified at the door finds ONE question on its
 * page (the notification opens it). «كانت ممتازة» thanks him and raises the store rating sheet; «لم تكن كما توقعت»
 * is counted at the tap and offers one optional short note that goes to the club management.
 */
export function EventFeedback({ event }: { event: AgendaEvent }) {
  const feedback = useAgendaFeedback();
  // The server stops saying `ask` once the answer is in; what follows the tap lives here.
  const [step, setStep] = useState<Step | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const shown: Step | null = step ?? (event.feedback === 'ask' ? 'ask' : null);
  if (!shown) return null;

  const answer = (happy: boolean) => {
    if (feedback.isPending) return;
    setError(null);
    feedback.mutate(
      { eventId: event.id, happy },
      {
        onSuccess: (result) => {
          // An answer given earlier on another device stands: follow what the server kept.
          const kept = result.answer.happy;
          setStep(kept ? 'happy' : result.answer.text ? 'sent' : 'unhappy');
          if (kept) askStoreRating();
        },
        onError: (cause) => setError(cause.message),
      },
    );
  };

  const sendNote = () => {
    if (feedback.isPending || !note.trim()) return;
    setError(null);
    feedback.mutate({ eventId: event.id, happy: false, text: note.trim() }, { onSuccess: () => setStep('sent'), onError: (cause) => setError(cause.message) });
  };

  return (
    <FadeInView offset={8}>
      <GlassCard golden style={styles.card}>
        {shown === 'ask' ? (
          <>
            <Text style={styles.title}>{t('agenda.askTitle')}</Text>
            {error ? <Notice tone="warning" text={error} support /> : null}
            <View style={styles.answers}>
              <AppButton label={t('agenda.askHappy')} icon="happy-outline" loading={feedback.isPending} onPress={() => answer(true)} style={styles.answer} />
              <AppButton label={t('agenda.askUnhappy')} icon="sad-outline" variant="outline" disabled={feedback.isPending} onPress={() => answer(false)} style={styles.answer} />
            </View>
          </>
        ) : shown === 'happy' ? (
          <Notice tone="success" text={t('agenda.askThanksHappy')} />
        ) : shown === 'unhappy' ? (
          <>
            <Notice tone="info" text={t('agenda.askThanksUnhappy')} />
            <FormField label={t('agenda.askWhy')} hint={t('agenda.askWhyHint')} value={note} onChangeText={setNote} maxLength={500} multiline />
            {error ? <Notice tone="warning" text={error} support /> : null}
            <AppButton label={t('agenda.askSend')} icon="send-outline" variant="outline" loading={feedback.isPending} disabled={!note.trim()} onPress={sendNote} />
          </>
        ) : (
          <Notice tone="success" text={t('agenda.askSent')} />
        )}
      </GlassCard>
    </FadeInView>
  );
}

const styles = themedStyles(() => ({
  card: { gap: spacing.md, padding: spacing.md },
  title: { ...typography.subtitle, color: colors.goldLightText, textAlign: textStart },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  answer: { flexGrow: 1, flexBasis: 140 },
}));
