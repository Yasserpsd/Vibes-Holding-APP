import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, Share, Text, View } from 'react-native';

import { useRecap, useYear, type RecapLineKey } from '@/api/renewal';
import { useAuth } from '@/auth/AuthProvider';
import { useAdvisorScreen } from '@/components/advisor/AskAdvisor';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { entranceDelay, FadeInView, useCountUp } from '@/components/motion';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatArabicDate } from '@/lib/format';
import type { IoniconName } from '@/lib/icons';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const ICONS: Record<RecapLineKey, IoniconName> = {
  meetups: 'people-outline',
  hqVisits: 'business-outline',
  hqHours: 'time-outline',
  partnerships: 'git-merge-outline',
  projects: 'briefcase-outline',
  services: 'construct-outline',
  days: 'calendar-outline',
};

/**
 * M299 «حصاد عضويتك»: what the member did with the membership, before renewing it. Every number is the server's
 * (the member's own records); a line with nothing behind it never arrives, so nothing here is a zero or a guess.
 * It opens on the relationships and the meetups and ends with ONE action: the in-app membership page (rule 3).
 */
export default function RecapScreen() {
  // M305: the same screen tells the member's year when it is opened as `/recap?view=year`.
  const params = useLocalSearchParams<{ view?: string }>();
  return params.view === 'year' ? <YearView /> : <RecapView />;
}

function RecapView() {
  const router = useRouter();
  const { status } = useAuth();
  const signedIn = status === 'signedIn';
  const { data, isLoading, error, refetch } = useRecap(signedIn);
  // The advisor knows a fixed list of screens: the recap is part of the membership one.
  useAdvisorScreen({ type: 'screen', id: 'membership', title: t('membership.recap.title') });
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refetch();
    } finally {
      setRefreshing(false);
    }
  };
  const toMembership = () => router.push('/membership' as Href);

  if (status === 'loading' || (signedIn && !data)) {
    return (
      <Screen>
        <StateView loading={status === 'loading' || isLoading} error={error} onRetry={() => void refetch()} />
      </Screen>
    );
  }

  // A guest, or a membership that is not running: no numbers, only the way to the membership page.
  if (!signedIn || !data?.available) {
    return (
      <Screen title={t('membership.recap.title')}>
        <FadeInView offset={10}>
          <GlassCard style={styles.note}>
            <Text style={styles.noteText}>{t('membership.recap.unavailable')}</Text>
          </GlassCard>
        </FadeInView>
        <AppButton label={t('nav.membership')} icon="ribbon-outline" onPress={toMembership} />
      </Screen>
    );
  }

  return (
    <Screen
      title={t('membership.recap.title')}
      subtitle={t('membership.recap.subtitle')}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.gold} colors={[colors.gold]} progressBackgroundColor={colors.surfaceElevated} />}
    >
      <FadeInView offset={10}>
        <GlassCard golden style={styles.note}>
          <Text style={styles.lead}>{t('membership.recap.lead')}</Text>
          {data.endDate ? <Text style={styles.meta}>{t('membership.recap.endsOn', { date: formatArabicDate(data.endDate) })}</Text> : null}
        </GlassCard>
      </FadeInView>

      {data.lines.length === 0 ? (
        <FadeInView delay={entranceDelay(1)}>
          <GlassCard style={styles.note}>
            <Text style={styles.noteText}>{t('membership.recap.empty')}</Text>
          </GlassCard>
        </FadeInView>
      ) : (
        data.lines.map((line, index) => (
          <FadeInView key={line.key} delay={entranceDelay(index + 1)}>
            <RecapLine icon={ICONS[line.key] ?? 'checkmark-circle-outline'} count={line.count} label={t(`membership.recap.line.${line.key}`)} />
          </FadeInView>
        ))
      )}

      <FadeInView delay={entranceDelay(data.lines.length + 2)} style={styles.closing}>
        <Text style={styles.closingText}>{t('membership.recap.closing')}</Text>
        <AppButton label={t('membership.recap.renew')} icon="ribbon-outline" onPress={toMembership} />
      </FadeInView>
    </Screen>
  );
}

const YEAR_ICONS: Record<string, IoniconName> = { ...ICONS, introductions: 'chatbubbles-outline' };

/**
 * M305 «عامك مع النادي»: the member's year as a short story — the relationships and the meetups first — with the
 * numbers and the words the server sends (his own records, in his language; a line with nothing behind it never
 * arrives). «مشاركة» hands the server's text to the system share sheet: his first name and his own numbers only.
 * The greeting sits on top while the anniversary of his joining is near.
 */
function YearView() {
  const router = useRouter();
  const { status } = useAuth();
  const signedIn = status === 'signedIn';
  const { data, isLoading, error, refetch } = useYear(signedIn);
  useAdvisorScreen({ type: 'screen', id: 'membership', title: t('membership.year.title') });
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refetch();
    } finally {
      setRefreshing(false);
    }
  };
  const toMembership = () => router.push('/membership' as Href);
  const share = async () => {
    if (!data?.share) return;
    try {
      await Share.share({ message: data.share.text });
    } catch {
      // The member closed the share sheet or the system refused it; nothing to do.
    }
  };
  // The header is the recap's by the layout; this view names itself.
  const header = <Stack.Screen options={{ title: t('membership.year.title') }} />;

  if (status === 'loading' || (signedIn && !data)) {
    return (
      <Screen>
        {header}
        <StateView loading={status === 'loading' || isLoading} error={error} onRetry={() => void refetch()} />
      </Screen>
    );
  }

  // A guest, a membership that is not running, or one that is only a few weeks old.
  if (!signedIn || !data?.available) {
    return (
      <Screen title={t('membership.year.title')}>
        {header}
        <FadeInView offset={10}>
          <GlassCard style={styles.note}>
            <Text style={styles.noteText}>{t('membership.year.unavailable')}</Text>
          </GlassCard>
        </FadeInView>
        <AppButton label={t('nav.membership')} icon="ribbon-outline" onPress={toMembership} />
      </Screen>
    );
  }

  return (
    <Screen
      title={t('membership.year.title')}
      subtitle={t('membership.year.subtitle')}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.gold} colors={[colors.gold]} progressBackgroundColor={colors.surfaceElevated} />}
    >
      {header}
      <FadeInView offset={10}>
        <GlassCard golden style={styles.note}>
          {data.greeting ? (
            <>
              <Text style={styles.lead}>{data.greeting.title}</Text>
              <Text style={styles.noteText}>{data.greeting.body}</Text>
            </>
          ) : (
            <Text style={styles.lead}>{t('membership.year.lead')}</Text>
          )}
          {data.since ? <Text style={styles.meta}>{t('membership.year.since', { date: formatArabicDate(data.since) })}</Text> : null}
          {data.from && data.from !== data.since ? <Text style={styles.meta}>{t('membership.year.from', { date: formatArabicDate(data.from) })}</Text> : null}
        </GlassCard>
      </FadeInView>

      {data.lines.length === 0 ? (
        <FadeInView delay={entranceDelay(1)}>
          <GlassCard style={styles.note}>
            <Text style={styles.noteText}>{t('membership.recap.empty')}</Text>
          </GlassCard>
        </FadeInView>
      ) : (
        data.lines.map((line, index) => (
          <FadeInView key={line.key} delay={entranceDelay(index + 1)}>
            <RecapLine icon={YEAR_ICONS[line.key] ?? 'checkmark-circle-outline'} count={line.count} label={line.text} />
          </FadeInView>
        ))
      )}

      <FadeInView delay={entranceDelay(data.lines.length + 2)} style={styles.closing}>
        {data.share ? (
          <>
            <AppButton label={t('membership.year.share')} icon="share-social-outline" onPress={() => void share()} />
            <Text style={styles.closingText}>{t('membership.year.shareHint')}</Text>
          </>
        ) : null}
        {data.renew ? (
          <>
            <Text style={styles.closingText}>{t('membership.recap.closing')}</Text>
            <AppButton label={t('membership.recap.renew')} icon="ribbon-outline" variant="outline" onPress={toMembership} />
          </>
        ) : null}
      </FadeInView>
    </Screen>
  );
}

function RecapLine({ icon, count, label }: { icon: IoniconName; count: number; label: string }) {
  const shown = useCountUp(count);
  return (
    <GlassCard style={styles.line}>
      <View style={styles.iconBox}>
        <Ionicons name={icon} size={22} color={colors.goldText} />
      </View>
      <Text style={styles.count}>{shown}</Text>
      <Text style={styles.label}>{label}</Text>
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  note: { padding: spacing.md, gap: spacing.xs },
  noteText: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  lead: { fontFamily: fonts.semiBold, fontSize: 17, lineHeight: 28, color: colors.textPrimary, textAlign: textStart },
  meta: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
  iconBox: { width: 40, height: 40, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.goldSoft },
  count: { fontFamily: fonts.bold, fontSize: 26, lineHeight: 38, color: colors.goldText, minWidth: 44, textAlign: 'center' },
  label: { ...typography.body, fontSize: 15, lineHeight: 24, color: colors.textPrimary, textAlign: textStart, flex: 1 },
  closing: { gap: spacing.sm, marginTop: spacing.sm },
  closingText: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
}));
