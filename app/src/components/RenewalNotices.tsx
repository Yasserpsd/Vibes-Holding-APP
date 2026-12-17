import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { Text, View } from 'react-native';

import { useRenewal, type RenewalNotice } from '@/api/renewal';
import { useAuth } from '@/auth/AuthProvider';
import { GlassCard } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { t } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import type { IoniconName } from '@/lib/icons';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, spacing, typography } from '@/theme/tokens';

const ICONS: Record<RenewalNotice['kind'], IoniconName> = { hours: 'time-outline', renew14: 'ribbon-outline', renew3: 'ribbon-outline', ended: 'ribbon-outline', anniversary: 'sparkles-outline', hq_visit: 'calendar-outline' };

/**
 * M299: the trace a membership reminder leaves in the inbox — the notification's own words, for as long as it still
 * stands. A tap opens the screen the notification opens (the recap, the membership page, the HQ booking), always
 * inside the app. Renders nothing for a guest or when no reminder stands.
 */
export function RenewalNotices() {
  const router = useRouter();
  const { status } = useAuth();
  const { data } = useRenewal(status === 'signedIn');
  if (!data?.notices.length) return null;
  return (
    <>
      {data.notices.map((notice) => (
        <FadeInView key={notice.id} offset={10}>
          <PressScale onPress={() => router.push(notice.screen as Href)} accessibilityLabel={notice.title}>
            <GlassCard golden style={styles.card}>
              <View style={styles.head}>
                <Ionicons name={ICONS[notice.kind]} size={20} color={colors.goldText} />
                <Text style={styles.title}>{notice.title}</Text>
                <Ionicons name={chevronForward()} size={16} color={colors.goldText} />
              </View>
              <Text style={styles.body}>{notice.body}</Text>
            </GlassCard>
          </PressScale>
        </FadeInView>
      ))}
    </>
  );
}

/** M299: the membership page's door to the recap, in the membership's last weeks only. */
export function RecapDoor() {
  const router = useRouter();
  const { status } = useAuth();
  const { data } = useRenewal(status === 'signedIn');
  if (!data?.recap) return null;
  return (
    <FadeInView offset={10}>
      <PressScale onPress={() => router.push('/recap' as Href)} accessibilityLabel={t('membership.recap.title')}>
        <GlassCard golden style={styles.card}>
          <View style={styles.head}>
            <Ionicons name="sparkles-outline" size={20} color={colors.goldText} />
            <Text style={styles.title}>{t('membership.recap.title')}</Text>
            <Ionicons name={chevronForward()} size={16} color={colors.goldText} />
          </View>
          <Text style={styles.body}>{t('membership.recap.door')}</Text>
        </GlassCard>
      </PressScale>
    </FadeInView>
  );
}

/** M305: the membership page's door to «عامك مع النادي», once the membership is a few months old (the server decides). */
export function YearDoor() {
  const router = useRouter();
  const { status } = useAuth();
  const { data } = useRenewal(status === 'signedIn');
  if (!data?.year) return null;
  return (
    <FadeInView offset={10}>
      <PressScale onPress={() => router.push('/recap?view=year' as Href)} accessibilityLabel={t('membership.year.title')}>
        <GlassCard style={styles.card}>
          <View style={styles.head}>
            <Ionicons name="people-outline" size={20} color={colors.goldText} />
            <Text style={styles.title}>{t('membership.year.title')}</Text>
            <Ionicons name={chevronForward()} size={16} color={colors.goldText} />
          </View>
          <Text style={styles.body}>{t('membership.year.door')}</Text>
        </GlassCard>
      </PressScale>
    </FadeInView>
  );
}

const styles = themedStyles(() => ({
  card: { padding: spacing.md, gap: spacing.xs },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { fontFamily: fonts.semiBold, fontSize: 16, lineHeight: 26, color: colors.textPrimary, textAlign: textStart, flex: 1 },
  body: { ...typography.caption, fontSize: 14, lineHeight: 24, color: colors.textSecondary, textAlign: textStart },
}));
