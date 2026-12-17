import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { Text, View } from 'react-native';

import { useContracts } from '@/api/contracts';
import { useAuth } from '@/auth/AuthProvider';
import { GlassCard } from '@/components/lux';
import { PressScale } from '@/components/motion';
import { t } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';

/**
 * M365-18: the door to «نماذج العقود» inside the club's services. It draws nothing for a guest, while the library is
 * empty, or against a server that does not have the route yet.
 */
export function ContractsEntry() {
  const router = useRouter();
  const { status } = useAuth();
  const signedIn = status === 'signedIn';
  const { data } = useContracts(signedIn);
  if (!signedIn || !data?.items.length) return null;

  return (
    <PressScale onPress={() => router.push('/contracts' as Href)} accessibilityRole="button" accessibilityLabel={t('nav.contracts')}>
      <GlassCard radius={radii.lg} style={styles.card}>
        <View style={styles.icon}>
          <Ionicons name="document-text-outline" size={22} color={colors.gold} />
        </View>
        <View style={styles.text}>
          <Text style={styles.title}>{t('nav.contracts')}</Text>
          <Text style={styles.hint}>{t('contracts.entryHint')}</Text>
        </View>
        <Ionicons name={chevronForward()} size={18} color={colors.textMuted} />
      </GlassCard>
    </PressScale>
  );
}

const styles = themedStyles(() => ({
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
  icon: { width: 44, height: 44, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.goldFaint, borderWidth: 1, borderColor: colors.borderGoldSoft },
  text: { flex: 1 },
  title: { ...typography.subtitle, color: colors.textPrimary, textAlign: textStart },
  hint: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
}));
