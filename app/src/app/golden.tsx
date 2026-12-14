import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { useGolden } from '@/api/queries';
import { ClampText } from '@/components/ClampText';
import { useAdvisorScreen, useAskAdvisorClearance } from '@/components/advisor/AskAdvisor';
import { AppButton } from '@/components/AppButton';
import { GoldenCompanyCard } from '@/components/GoldenCompanyCard';
import { GlassCard } from '@/components/lux';
import { CountUp, entranceDelay, FadeInView, Sheen } from '@/components/motion';
import { SarText } from '@/components/SarText';
import { SlotBanner } from '@/components/SlotBanner';
import { StateView } from '@/components/StateView';
import { GoldSweep } from '@/components/wow';
import { t } from '@/i18n';
import { formatMillionsSar, formatNumber } from '@/lib/format';
import { sized } from '@/lib/imageUrl';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, shadows, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

export default function GoldenScreen() {
  const router = useRouter();
  const query = useGolden();
  const content = query.data;
  useAdvisorScreen({ type: 'screen', id: 'golden', title: content?.title ?? t('nav.golden') });
  // Keeps the disclaimer at the end clear of the floating «اسأل المستشار» button.
  const clearance = useAskAdvisorClearance();
  // V2: the portfolio number and the portfolio's size count up to their values — measured, not pasted. M363: each
  // counts inside its own <CountUp>, so the page (hero, sheen, the companies' list) renders once, not per step.
  // The hero's metal sheen sweeps the card's rendered size.
  const [heroSize, setHeroSize] = useState({ width: 0, height: 0 });

  if (!content) {
    return (
      <View style={styles.screen}>
        <StateView loading={query.isPending} error={query.error} onRetry={() => query.refetch()} />
      </View>
    );
  }

  const companies = [...content.companies].sort((a, b) => a.order - b.order);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={[styles.content, { paddingBottom: clearance }]}>
      {/* M81 extension: the owner's golden banner, above the portfolio hero — shows only when filled. */}
      <SlotBanner slot="golden.banner" />
      <FadeInView offset={12}>
        <GlassCard golden radius={radii.xl} style={styles.heroCard}>
          {/* M85f (owner pick): the gradient sweeping the portfolio hero's rim. */}
          <GoldSweep radius={radii.xl} duration={6200} />
          <View
            style={styles.hero}
            onLayout={({ nativeEvent: { layout } }) => {
              const width = Math.round(layout.width);
              const height = Math.round(layout.height);
              setHeroSize((size) => (size.width === width && size.height === height ? size : { width, height }));
            }}
          >
            <View style={styles.logoBox}>
              <CachedImage
                source={{ uri: sized(content.umbrella.logoUrl, 120) }}
                style={styles.logo}
                resizeMode="contain"
                accessibilityLabel={content.umbrella.name}
              />
            </View>
            <Text style={styles.heroTitle}>{content.umbrella.name}</Text>
            <ClampText style={styles.intro} text={content.intro} />
            <View style={styles.valueRow}>
              <View style={styles.valueBadge}>
                <Text style={styles.valueLabel}>{t('golden.portfolioValue')}</Text>
                <CountUp value={content?.portfolioValueSarMillions ?? 0} render={(shown) => <SarText style={styles.valueText}>{formatMillionsSar(shown)}</SarText>} />
              </View>
              {/* Icons pass: how many companies stand under the umbrella — the same live feed. */}
              <View style={styles.valueBadge}>
                <Text style={styles.valueLabel}>{t('stats.companies')}</Text>
                <CountUp value={content?.companies.length ?? 0} format={formatNumber} style={styles.valueText} />
              </View>
            </View>
            {/* §5.1: the umbrella's offer opens as a native page in the app, never in the browser. */}
            <AppButton label={t('golden.vibesPage')} icon="reader-outline" onPress={() => router.push(`/golden/${content.umbrella.code}`)} />
          </View>
          {heroSize.width > 0 ? <Sheen width={heroSize.width} height={heroSize.height} /> : null}
        </GlassCard>
      </FadeInView>

      {companies.length === 0 ? <Text style={styles.empty}>{t('golden.empty')}</Text> : null}
      {companies.map((company, index) => (
        <FadeInView key={company.code} delay={140 + entranceDelay(index, 70)}>
          <GoldenCompanyCard company={company} />
        </FadeInView>
      ))}

      <Text style={styles.disclaimer}>{content.disclaimer}</Text>
    </ScrollView>
  );
}

const styles = themedStyles(() => ({
  screen: { flex: 1, backgroundColor: colors.black },
  content: { padding: spacing.md, gap: spacing.md },
  // The portfolio hero earns the full golden halo; the company cards below keep the faint one.
  heroCard: { boxShadow: shadows.glowGold },
  hero: {
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.lg,
  },
  logoBox: {
    width: 120,
    height: 120,
    padding: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.white,
  },
  logo: { width: '100%', height: '100%' },
  heroTitle: { ...typography.title, color: colors.gold, textAlign: 'center' },
  intro: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  valueRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'stretch', alignSelf: 'stretch' },
  valueBadge: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 2,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    backgroundColor: colors.goldSoft,
  },
  valueLabel: { ...typography.caption, color: colors.textMuted },
  valueText: { fontFamily: fonts.bold, fontSize: 18, lineHeight: 28, color: colors.goldLightText },
  empty: { ...typography.body, color: colors.textMuted, textAlign: 'center', paddingVertical: spacing.lg },
  disclaimer: { ...typography.caption, color: colors.textMuted, textAlign: 'center', paddingHorizontal: spacing.md },
}));
