import { useRouter } from 'expo-router';
import { Text, View } from 'react-native';

import type { GoldenCompany } from '@/api/types';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { Sheen } from '@/components/motion';
import { GoldSweep } from '@/components/wow';
import { t } from '@/i18n';
import { markParagraphs, textStart } from '@/i18n/direction';
import { sized } from '@/lib/imageUrl';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

type Props = {
  company: GoldenCompany;
};

/** Fixed logo square, so the sheen sweeps it without measuring. */
const LOGO_SIZE = 72;

export function GoldenCompanyCard({ company }: Props) {
  const router = useRouter();
  return (
    // V2: the golden companies wear the premium glass surface with the gold hairline.
    <GlassCard golden style={styles.card}>
      {/* M85f (owner pick): the gradient sweeping the golden card's rim. */}
      <GoldSweep radius={radii.lg} />
      <View style={styles.header}>
        <View style={styles.logoBox}>
          <CachedImage source={{ uri: sized(company.logoUrl, LOGO_SIZE) }} style={styles.logo} resizeMode="contain" accessibilityLabel={company.name} />
          {/* A light band sweeps the logo box like brushed metal. */}
          <Sheen width={LOGO_SIZE} height={LOGO_SIZE} />
        </View>
        <View style={styles.titles}>
          {/* Written in the dashboard, Latin or Arabic: each starts at the screen's start edge and reads its own way. */}
          <Text style={styles.code}>{markParagraphs(company.code)}</Text>
          <Text style={styles.name}>{markParagraphs(company.name)}</Text>
          {company.tagline ? <Text style={styles.tagline}>{markParagraphs(company.tagline)}</Text> : null}
        </View>
      </View>
      {/* §5.1: the offer opens as a native page in the app, never in the browser. */}
      <AppButton label={t('golden.offerPage')} variant="outline" icon="reader-outline" onPress={() => router.push(`/golden/${company.code}`)} />
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  card: {
    gap: spacing.md,
    padding: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  logoBox: {
    width: LOGO_SIZE,
    height: LOGO_SIZE,
    padding: spacing.xs,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    backgroundColor: colors.white,
    overflow: 'hidden',
  },
  logo: {
    width: '100%',
    height: '100%',
  },
  titles: {
    flex: 1,
    gap: 2,
  },
  code: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    // Small gold text: the readable gold in the light theme (same as gold in the dark).
    color: colors.goldText,
    textAlign: textStart,
  },
  name: {
    ...typography.subtitle,
    color: colors.textPrimary,
    textAlign: textStart,
  },
  tagline: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: textStart,
  },
}));
