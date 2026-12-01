import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { useDirectory } from '@/api/directory';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { DirectoryNotice, MemberTile } from '@/components/directory/DirectoryParts';
import { FormField } from '@/components/FormField';
import { GlassCard } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t, type StringKey } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { useDebounced } from '@/lib/useDebounced';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, spacing, typography } from '@/theme/tokens';

/** M315: the grid draws pictures, so it opens with this many tiles and grows by the same step on «عرض المزيد». */
const PAGE = 40;

const TEASER: StringKey[] = ['directory.teaser.point1', 'directory.teaser.point2', 'directory.teaser.point3'];

/** M309: one category at a time; '' = all. The keys are the account's persona keys. */
const FILTERS: { key: string; label: StringKey }[] = [
  { key: '', label: 'directory.filter.all' },
  { key: 'investor', label: 'directory.filter.investor' },
  { key: 'entrepreneur', label: 'directory.filter.entrepreneur' },
  { key: 'neutral', label: 'directory.filter.neutral' },
];

/**
 * M295 «دليل الأعضاء»: the members who chose to appear, with a search. A guest or an account without an active
 * membership sees the teaser only — the server sends them no member at all.
 * M308: a card here is the name and the category only, so the search is by those and the interest chips are gone.
 */
export default function DirectoryScreen() {
  const router = useRouter();
  const { status } = useAuth();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim());
  const [persona, setPersona] = useState('');
  const [pages, setPages] = useState(1);
  const list = useDirectory(q, persona, status !== 'loading');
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

  const searching = Boolean(q || persona);
  const tiles = data.members.slice(0, pages * PAGE);
  const rest = data.members.length - tiles.length;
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

      {data.me.hidden ? (
        <Notice tone="warning" text={t('directory.hidden')} />
      ) : !data.me.listed ? (
        <Notice tone="info" text={t('directory.notListed')} />
      ) : data.me.visible === false ? (
        <Notice tone="info" text={t('directory.selfHidden')} />
      ) : null}

      <DirectoryNotice />

      <FormField
        label={t('directory.search')}
        value={text}
        onChangeText={(next) => {
          setText(next);
          setPages(1);
        }}
        autoCorrect={false}
        returnKeyType="search"
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
        {FILTERS.map((item) => (
          <Chip key={item.key || 'all'} label={t(item.label)} selected={persona === item.key} dimmed={Boolean(persona) && persona !== item.key} onPress={() => {
              setPersona(item.key);
              setPages(1);
            }}
          />
        ))}
      </ScrollView>

      {data.members.length === 0 ? (
        <Text style={styles.empty}>{t(searching ? 'directory.emptySearch' : 'directory.empty')}</Text>
      ) : (
        <>
          <View style={styles.grid}>
            {tiles.map((card) => (
              <View key={card.id} style={styles.cell}>
                <MemberTile card={card} onPress={() => router.push(`/directory/member/${card.id}` as Href)} />
              </View>
            ))}
          </View>
          {rest > 0 ? <AppButton label={t('directory.more', { count: rest })} variant="outline" icon="chevron-down-outline" onPress={() => setPages((current) => current + 1)} /> : null}
        </>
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
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.sm },
  cell: { width: '48.5%' },
  empty: { ...typography.body, color: colors.textMuted, textAlign: textStart },
}));
