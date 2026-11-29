import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { Text } from 'react-native';

import { errorMessage } from '@/api/client';
import { useFormDef, useMyFormSubmissions, useSubmitForm } from '@/api/forms';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { entranceDelay, FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { YouTubeEmbed } from '@/components/YouTubeEmbed';
import { t } from '@/i18n';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const FORM_KEY = 'founder-meeting';
const WAYS = ['business-outline', 'videocam-outline'] as const;

/**
 * M291 (owner, 2026-11-29: «طلب التواصل مع المؤسس… وقبلها كلام جميل كده… ويبقي فقط يدوس علي بوتون لان بالفعل عندي كل
 * بياناته», «لكل الناس اي حد عنده حساب في التطبيق», then a video on the same page): the site's
 * «لقاء مع المؤسس» form with nothing to fill in. The words, the video and the two ways to meet come from the server
 * (the `founder-meeting` form, edited where every form is edited). The video leads the page and plays in it
 * (owner, the same day: «حط الفيديو اللي بعته بدل فكرة الصورة»). One tap on a way to meet IS the request: the account supplies the name, the number and the
 * address, and the request then follows the road of every form — the management's mail, the dashboard, «طلباتي».
 */
export default function FounderScreen() {
  const router = useRouter();
  const { status } = useAuth();
  const signedIn = status === 'signedIn';
  const query = useFormDef(FORM_KEY);
  const mine = useMyFormSubmissions(signedIn);
  const submit = useSubmitForm(FORM_KEY);
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const form = query.data?.form;
  if (!form) {
    return (
      <Screen title={t('founder.title')} photo={false}>
        <StateView loading={query.isPending || query.isFetching} error={query.error} onRetry={() => void query.refetch()} />
      </Screen>
    );
  }

  const [lead, ...rest] = form.intro.split('\n').map((line) => line.trim()).filter(Boolean);
  const ways = form.fields.find((field) => field.key === 'method')?.options ?? [];
  const waiting = Boolean(mine.data?.submissions.some((entry) => entry.formKey === FORM_KEY && entry.open !== false));
  const sent = submit.isSuccess;

  const ask = (way: string) => {
    if (submit.isPending) return;
    setError(null);
    setSending(way);
    submit.mutate(
      { method: way },
      {
        onError: (cause) => setError(errorMessage(cause)),
        onSettled: () => setSending(null),
      },
    );
  };

  return (
    <Screen title={form.title} photo={false}>
      {form.video ? (
        <FadeInView delay={entranceDelay(0)}>
          <YouTubeEmbed url={`https://www.youtube.com/watch?v=${form.video}`} title={form.title} />
        </FadeInView>
      ) : null}
      <FadeInView delay={entranceDelay(1)}>
        <GlassCard golden radius={radii.xl} style={styles.card}>
          {lead ? <Text style={styles.lead}>{lead}</Text> : null}
          {rest.map((line) => (
            <Text key={line} style={styles.body}>
              {line}
            </Text>
          ))}
        </GlassCard>
      </FadeInView>
      <FadeInView delay={entranceDelay(3)} style={styles.actions}>
        {!signedIn ? (
          <>
            <Notice text={t('founder.signInFirst')} />
            <AppButton label={t('auth.login.title')} icon="log-in-outline" onPress={() => router.push('/auth/login')} />
          </>
        ) : sent || waiting ? (
          <>
            <Notice tone="success" text={sent ? form.successText : t('founder.waiting')} />
            <AppButton label={t('account.menu.requests')} variant="outline" icon="list-outline" onPress={() => router.push('/requests' as Href)} />
          </>
        ) : !form.open ? (
          <Notice tone="warning" text={form.closedText} />
        ) : (
          <>
            <Text style={styles.note}>{t('founder.note')}</Text>
            {error ? <Notice tone="warning" text={error} support /> : null}
            {ways.map((way, index) => (
              <AppButton
                key={way}
                label={way}
                icon={WAYS[index] ?? 'calendar-outline'}
                variant={index === 0 ? 'primary' : 'outline'}
                loading={sending === way}
                disabled={submit.isPending && sending !== way}
                onPress={() => ask(way)}
              />
            ))}
          </>
        )}
      </FadeInView>
    </Screen>
  );
}

const styles = themedStyles(() => ({
  card: { padding: spacing.lg, gap: spacing.sm },
  lead: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 32, color: colors.gold, textAlign: 'center' },
  body: { ...typography.body, color: colors.textPrimary, textAlign: 'center' },
  actions: { gap: spacing.sm + 4 },
  note: { ...typography.caption, color: colors.textSecondary, textAlign: 'center' },
}));
