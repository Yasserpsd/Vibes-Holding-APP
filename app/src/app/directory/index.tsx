import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { useDirectory } from '@/api/directory';
import { useInterests } from '@/api/interests';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { MemberCard } from '@/components/directory/DirectoryParts';
import { FormField } from '@/components/FormField';
import { GlassCard } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { entranceDelay, FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t, type StringKey } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { useDebounced } from '@/lib/useDebounced';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, spacing, typography } from '@/theme/tokens';

const TEASER: StringKey[] = ['directory.teaser.point1', 'directory.teaser.point2', 'directory.teaser.point3'];

/**
 * M295 «دليل الأعضاء»: the members who chose to appear, with a search. A guest or an account without an active
 * membership sees the teaser only — the server sends them no member at all.
 */
export default function DirectoryScreen() {
  const router = useRouter();
  const { status } = useAuth();
  const [text, setText] = useState('');
  const [interest, setInterest] = useState('');
  const q = useDebounced(text.trim());
  const list = useDirectory({ q, interest }, status !== 'loading');
  const interests = useInterests();
  const data = list.data;

  if (!data) {
    return (
      <Screen title={t('directory.title')} subtitle={t('directory.subtitle')}>
        <StateView loading={status === 'loading' || list.isLoading} error={list.error} onRetry={() => void list.refetch()} />
      </Screen>
    );
  }

  if (data.locked) {
    return (
      <Screen title={t('directory.title')} subtitle={t('directory.subtitle')}>
        <FadeInView offset={10}>
          <GlassCard style={styles.teaser}>
            <Text style={styles.teaserTitle}>{t('directory.teaser.title')}</Text>
            {TEASER.map((key) => (
              <View key={key} style={styles.point}>
                <Ionicons name="checkmark-circle-outline" size={18} color={colors.goldLightText} />
                <Text style={styles.pointText}>{t(key)}</Text>
              </View>
            ))}
          </GlassCard>
        </FadeInView>
        <LockedNotice text={t(data.reason === 'guest' ? 'directory.locked.guest' : 'directory.locked.membership')} guest={data.reason === 'guest'} />
        <AppButton label={t('account.benefits')} variant="outline" icon="ribbon-outline" onPress={() => router.push('/membership')} />
      </Screen>
    );
  }

  const searching = Boolean(q || interest);
  return (
    <Screen title={t('directory.title')} subtitle={t('directory.subtitle')}>
      <View style={styles.top}>
        <AppButton style={styles.topButton} label={t('directory.myCard')} variant="outline" icon="qr-code-outline" onPress={() => router.push('/directory/me' as Href)} />
        <AppButton
          style={styles.topButton}
          label={data.me.incoming > 0 ? t('directory.requestsCount', { count: data.me.incoming }) : t('directory.requests.title')}
          variant={data.me.incoming > 0 ? 'primary' : 'outline'}
          icon="people-outline"
          onPress={() => router.push('/directory/requests' as Href)}
        />
      </View>

      {data.me.hidden ? <Notice tone="warning" text={t('directory.hidden')} /> : !data.me.listed ? <Notice tone="info" text={t('directory.notListed')} /> : null}

      <FormField label={t('directory.search')} value={text} onChangeText={setText} autoCorrect={false} returnKeyType="search" />
      {interests.data ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
          <Chip label={t('directory.allInterests')} selected={!interest} onPress={() => setInterest('')} />
          {interests.data.interests
            .filter((item) => item.key !== 'other')
            .map((item) => (
              <Chip key={item.key} label={item.label} selected={interest === item.key} dimmed={Boolean(interest) && interest !== item.key} onPress={() => setInterest(interest === item.key ? '' : item.key)} />
            ))}
        </ScrollView>
      ) : null}

      {data.members.length === 0 ? (
        <Text style={styles.empty}>{t(searching ? 'directory.emptySearch' : 'directory.empty')}</Text>
      ) : (
        data.members.map((card, index) => (
          <FadeInView key={card.id} delay={entranceDelay(index, 50)}>
            <MemberCard card={card} onPress={() => router.push(`/directory/member/${card.id}` as Href)} />
          </FadeInView>
        ))
      )}
    </Screen>
  );
}

const styles = themedStyles(() => ({
  teaser: { gap: spacing.sm, padding: spacing.md },
  teaserTitle: { fontFamily: fonts.bold, fontSize: 18, lineHeight: 28, color: colors.goldLightText, textAlign: textStart },
  point: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  pointText: { ...typography.body, color: colors.textPrimary, textAlign: textStart, flex: 1 },
  top: { flexDirection: 'row', gap: spacing.sm },
  topButton: { flex: 1 },
  filters: { gap: spacing.xs, paddingVertical: spacing.xs },
  empty: { ...typography.body, color: colors.textMuted, textAlign: textStart },
}));
