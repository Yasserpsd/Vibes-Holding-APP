import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { Text, View } from 'react-native';

import { GlassCard, GoldGradient } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { t } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/**
 * M295: the home's door to «دليل الأعضاء» (the page is `/directory`). One quiet row for every visitor; a guest or
 * an account without a membership lands on the teaser, where no member is shown.
 */
export function DirectoryHomeCard() {
  const router = useRouter();

  return (
    <FadeInView delay={160}>
      <PressScale onPress={() => router.push('/directory' as Href)} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={t('directory.title')}>
        <GlassCard golden radius={radii.xl} style={styles.card}>
          <GoldGradient style={styles.face}>
            <Ionicons name="people-circle" size={26} color={colors.goldInk} />
          </GoldGradient>
          <View style={styles.texts}>
            <Text style={styles.title}>{t('directory.title')}</Text>
            <Text style={styles.subtitle} numberOfLines={2}>
              {t('directory.homeText')}
            </Text>
          </View>
          <Ionicons name={chevronForward()} size={20} color={colors.goldText} />
        </GlassCard>
      </PressScale>
    </FadeInView>
  );
}

const styles = themedStyles(() => ({
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, marginTop: spacing.sm },
  face: { width: 52, height: 52, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  texts: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 23, color: colors.textPrimary, textAlign: textStart },
  subtitle: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
}));
