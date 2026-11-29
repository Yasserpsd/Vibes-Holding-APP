import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { Image, Text, View } from 'react-native';

import { usePhotoSet } from '@/api/images';
import { GlassCard, GoldGradient } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { t } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { sized } from '@/lib/imageUrl';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/**
 * M291: the home's door to «لقاء مع المؤسس» (the page is `/founder`). One quiet row for every visitor, guest or
 * member; the founder's photograph stands in the round frame once the owner fills `founder.photo`.
 */
export function FounderHomeCard() {
  const router = useRouter();
  const photo = usePhotoSet('founder.photo')[0];

  return (
    <FadeInView delay={160}>
      <PressScale onPress={() => router.push('/founder' as Href)} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={t('founder.title')}>
        <GlassCard golden radius={radii.xl} style={styles.card}>
          {photo ? (
            <Image source={{ uri: sized(photo, 160) }} style={styles.face} resizeMode="cover" />
          ) : (
            <GoldGradient style={styles.face}>
              <Ionicons name="people" size={24} color={colors.goldInk} />
            </GoldGradient>
          )}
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
