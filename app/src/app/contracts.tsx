import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { contractFile, useContracts, type ContractTemplate } from '@/api/contracts';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { entranceDelay, FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';

/**
 * M365-18 «نماذج العقود»: the club's contract templates. Every title, file and notice line is the owner's, from the
 * dashboard; a file opens in the app's own PDF viewer (`/deck`), which also saves it to the phone.
 */
export default function ContractsScreen() {
  const router = useRouter();
  const { status } = useAuth();
  const signedIn = status === 'signedIn';
  const { data, isLoading, error, refetch } = useContracts(signedIn);
  const [refreshing, setRefreshing] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [failure, setFailure] = useState('');

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refetch();
    } finally {
      setRefreshing(false);
    }
  };

  const open = async (template: ContractTemplate) => {
    if (opening) return;
    setOpening(template.id);
    setFailure('');
    try {
      const file = await contractFile(template.id);
      router.push({ pathname: '/deck', params: { url: file.url, title: file.title } });
    } catch (problem) {
      setFailure(errorMessage(problem));
      // A template the team just removed or hid leaves the list.
      void refetch();
    } finally {
      setOpening(null);
    }
  };

  if (!signedIn) {
    return (
      <Screen>
        <Notice text={t('contracts.signIn')} />
        <AppButton label={t('nav.login')} icon="log-in-outline" onPress={() => router.push('/auth/login')} />
      </Screen>
    );
  }

  if (!data) {
    return (
      <Screen>
        <StateView loading={isLoading} error={error} onRetry={() => void refetch()} />
      </Screen>
    );
  }

  return (
    <Screen
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.gold} colors={[colors.gold]} progressBackgroundColor={colors.surfaceElevated} />}
    >
      {data.note ? <Notice text={data.note} /> : null}
      {failure ? <Notice tone="warning" text={failure} /> : null}
      {data.items.length === 0 ? <StateView empty emptyText={t('contracts.empty')} /> : null}
      {data.items.map((template, index) => (
        <FadeInView key={template.id} delay={entranceDelay(index)}>
          <GlassCard radius={radii.lg} style={styles.card}>
            <View style={styles.head}>
              <View style={styles.icon}>
                <Ionicons name="document-text-outline" size={20} color={colors.gold} />
              </View>
              <View style={styles.heading}>
                <Text style={styles.title}>{template.title}</Text>
                {template.kind === 'other' ? null : <Text style={styles.kind}>{t(template.kind === 'nda' ? 'contracts.kind.nda' : 'contracts.kind.mou')}</Text>}
              </View>
            </View>
            {template.description ? <Text style={styles.description}>{template.description}</Text> : null}
            <AppButton label={t('contracts.open')} variant="outline" icon="eye-outline" loading={opening === template.id} disabled={opening !== null} onPress={() => void open(template)} />
          </GlassCard>
        </FadeInView>
      ))}
    </Screen>
  );
}

const styles = themedStyles(() => ({
  card: { gap: spacing.sm, padding: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  icon: { width: 40, height: 40, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.goldFaint, borderWidth: 1, borderColor: colors.borderGoldSoft },
  heading: { flex: 1 },
  title: { ...typography.subtitle, color: colors.textPrimary, textAlign: textStart },
  kind: { ...typography.caption, color: colors.goldText, textAlign: textStart },
  description: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
}));
