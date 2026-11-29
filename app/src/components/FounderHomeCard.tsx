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
 * M291: the home's door to «لقاء مع المؤسس» (the page is `/founder`). One quiet row for every visitor, guest or
 * member.
 */
export function FounderHomeCard() {
  const router = useRouter();

  return (
    <FadeInView delay={160}>
      <PressScale onPress={() => router.push('/founder' as Href)} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={t('founder.title')}>
        <GlassCard golden radius={radii.xl} style={styles.card}>
          <GoldGradient style={styles.face}>
            <Ionicons name="people" size={24} color={colors.goldInk} />
          </GoldGradient>
          <View style={styles.texts}>
            <Text style={styles.title}>{t('founder.title')}</Text>
            <Text style={styles.subtitle} numberOfLines={2}>
              {t('founder.cardText')}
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
