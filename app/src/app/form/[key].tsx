import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef } from 'react';
import { Text, type ScrollView } from 'react-native';

import { ApiError } from '@/api/client';
import { useFormDef } from '@/api/forms';
import { useAdvisorScreen } from '@/components/advisor/AskAdvisor';
import { AppButton } from '@/components/AppButton';
import { FormEmbed } from '@/components/FormEmbed';
import { GuideVideo } from '@/components/GuideVideo';
import { entranceDelay, FadeInView } from '@/components/motion';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, typography } from '@/theme/tokens';

/** M16: a website registration form, native — the fields come from the server, the answers go back to it. */
export default function RegistrationFormScreen() {
  const { key, ticks } = useLocalSearchParams<{ key: string; ticks?: string }>();
  const router = useRouter();
  const { data, isLoading, error, refetch } = useFormDef(key);
  // The form scrolls the screen to its first red field after a failed submit.
  const scrollRef = useRef<ScrollView | null>(null);
  useAdvisorScreen(data ? { type: 'service', id: `form-${data.form.key}`, title: data.form.title } : null);

  if (!data) {
    // A form key that no longer exists (an old link): say so and lead to the services, a retry would only fail again.
    if (error instanceof ApiError && error.status === 404) {
      return (
        <Screen>
          <StateView empty emptyText={t('errors.code.not_found')} />
          <AppButton label={t('nav.services')} variant="outline" icon="grid-outline" onPress={() => router.replace('/services')} />
        </Screen>
      );
    }
    return (
      <Screen>
        <StateView loading={isLoading} error={error} onRetry={() => void refetch()} />
      </Screen>
    );
  }

  // M348 (owner, 2026-12-10: «خليه يشوف الفيديو ده… بدل الصورة… للكل سواء عضو او غير عضو»): a form with a guide video
  // opens on it in the page photograph's place — above the sign-in door and the membership notice, which belong to
  // the form below — and the intro follows the video instead of sitting on the photograph.
  const video = data.form.video?.trim();
  if (video) {
    return (
      <Screen title={data.form.title} photo={false} scrollRef={scrollRef}>
        <FadeInView delay={entranceDelay(0)}>
          <GuideVideo video={video} title={data.form.title} note={t('form.guideVideo')} />
        </FadeInView>
        {data.form.intro ? <Text style={styles.intro}>{data.form.intro}</Text> : null}
        <FormEmbed formKey={data.form.key} scrollRef={scrollRef} ticks={ticks ? ticks.split(',').filter(Boolean) : undefined} />
      </Screen>
    );
  }

  return (
    <Screen title={data.form.title} subtitle={data.form.intro} scrollRef={scrollRef}>
      <FormEmbed formKey={data.form.key} scrollRef={scrollRef} ticks={ticks ? ticks.split(',').filter(Boolean) : undefined} />
    </Screen>
  );
}

const styles = themedStyles(() => ({
  intro: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
}));
