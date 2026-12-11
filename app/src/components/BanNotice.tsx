import Ionicons from '@expo/vector-icons/Ionicons';
import { Text, View } from 'react-native';

import type { AccountBan } from '@/api/auth';
import { SupportLink } from '@/components/SupportLink';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const DAY_MS = 24 * 60 * 60_000;

/** The days still to go, counted up: the last hours read «1», never «0» while the ban still runs. */
export function banDaysLeft(ban: AccountBan, now = Date.now()): number | null {
  if (ban.permanent || !ban.until) return null;
  return Math.max(1, Math.ceil((Date.parse(ban.until) - now) / DAY_MS));
}

/**
 * M353 (owner, 2026-12-11: «حسابه شغال عادي ولكن محروم من كل مزايا العضوية… كل لما يدوس علي شئ يظهر عنده ان حسابه
 * محظور لمدة 30 يوم… ويظهر عداد يعدد الايام اللي باقية علي فك الحظر»): what a banned account reads wherever the
 * subscribe door used to stand — the home card, the membership page, حسابي, and the popup every members-only tap
 * opens. No purchase is offered beside it: a ban is not something a payment ends.
 */
export function BanCard({ ban }: { ban: AccountBan }) {
  const days = banDaysLeft(ban);
  return (
    <View style={styles.card} accessibilityRole="alert">
      <View style={styles.head}>
        <Ionicons name="ban" size={26} color={colors.danger} />
        <Text style={styles.title}>{t(ban.permanent ? 'ban.titlePermanent' : 'ban.title')}</Text>
      </View>
      <Text style={styles.text}>{t(ban.permanent ? 'ban.textPermanent' : 'ban.text')}</Text>
      {days !== null ? (
        <View style={styles.counter}>
          <Text style={styles.days}>{days}</Text>
          <Text style={styles.daysLabel}>{t('ban.daysLabel')}</Text>
        </View>
      ) : null}
      {ban.permanent ? null : <Text style={styles.repeat}>{t('ban.repeat')}</Text>}
      <SupportLink />
    </View>
  );
}

const styles = themedStyles(() => ({
  card: { gap: spacing.sm, padding: spacing.md, borderRadius: radii.xl, borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.surfaceElevated },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { fontFamily: fonts.bold, fontSize: 18, lineHeight: 28, color: colors.danger, textAlign: textStart, flex: 1 },
  text: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  counter: { alignItems: 'center', gap: 2, paddingVertical: spacing.sm, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.surface },
  days: { fontFamily: fonts.bold, fontSize: 44, lineHeight: 56, color: colors.danger, textAlign: 'center' },
  daysLabel: { ...typography.caption, fontFamily: fonts.medium, color: colors.textSecondary, textAlign: 'center' },
  repeat: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
}));
