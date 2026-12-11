import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { useDirectory, type DirectoryCounts } from '@/api/directory';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { DirectoryNotice, MemberTile } from '@/components/directory/DirectoryParts';
import { LockedDirectory } from '@/components/directory/LockedDirectory';
import { DirectorySuggestions } from '@/components/directory/Suggestions';
import { FormField } from '@/components/FormField';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t, type StringKey } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatNumber } from '@/lib/format';
import { useDebounced } from '@/lib/useDebounced';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, shadows, spacing, typography } from '@/theme/tokens';
import { useScreenShield } from '@/lib/screenShield';

/** M315: the grid draws pictures, so it opens with this many tiles and grows by the same step on «عرض المزيد». */
const PAGE = 40;

/**
 * M309: one category at a time; '' = all. The keys are the account's persona keys.
 * M330 (owner, 2026-12-03: «يبان العدد الفعلي… بحيث يزود المصداقية»): four equal tiles in one row, each with the
 * server's count above its name — no sideways scroll, and the number is what the tile opens.
 */
const FILTERS: { key: string; count: keyof DirectoryCounts; label: StringKey }[] = [
  { key: '', count: 'all', label: 'directory.filter.all' },
  { key: 'investor', count: 'investor', label: 'directory.filter.investor' },
  { key: 'entrepreneur', count: 'entrepreneur', label: 'directory.filter.entrepreneur' },
  { key: 'neutral', count: 'neutral', label: 'directory.filter.neutral' },
];

/**
 * M295 «دليل الأعضاء»: the members who chose to appear, with a search. A guest or an account without the annual
 * membership gets the locked page — the server sends them no member at all (M329: the page's shape under a blur,
 * then the notice and the way to subscribe; before it, a teaser card).
 * M308: a card here is the name and the category only, so the search is by those and the interest chips are gone.
 */
export default function DirectoryScreen() {
  // M357 (owner, 2026-12-12: «دليل الأعضاء… ممنوع فيه سكرين شوت خالص… بدون ما نكتب… يطلع شاشه سودا»): silent, no notice.
  useScreenShield('directory-list');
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
        <LockedDirectory reason={data.reason} faces={data.preview?.faces ?? []} />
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

      {/* M344: the week's few members worth meeting — only while the whole list is shown, never over a search. */}
      {searching ? null : <DirectorySuggestions />}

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

      <View style={styles.filters}>
        {FILTERS.map((item) => {
          const selected = persona === item.key;
          const count = data.counts?.[item.count];
          return (
            <Pressable
              key={item.count}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={count === undefined ? t(item.label) : `${t(item.label)} ${formatNumber(count)}`}
              style={[styles.tile, selected && styles.tileSelected]}
              onPress={() => {
                setPersona(item.key);
                setPages(1);
              }}
            >
              {count === undefined ? null : <Text style={[styles.tileCount, selected && styles.tileInk]}>{formatNumber(count)}</Text>}
              <Text style={[styles.tileLabel, selected && styles.tileInk]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                {t(item.label)}
              </Text>
            </Pressable>
          );
        })}
      </View>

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
  top: { flexDirection: 'row', gap: spacing.sm },
  topButton: { flex: 1 },
  filters: { flexDirection: 'row', gap: spacing.xs, paddingVertical: spacing.xs },
  tile: { flex: 1, alignItems: 'center', paddingVertical: spacing.sm, paddingHorizontal: 2, borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.surface },
  tileSelected: { borderColor: colors.goldLight, backgroundColor: colors.gold, experimental_backgroundImage: gradients.gold, boxShadow: shadows.glowGold },
  tileCount: { fontFamily: fonts.bold, fontSize: 18, lineHeight: 26, color: colors.goldText },
  tileLabel: { ...typography.caption, fontSize: 12, lineHeight: 18, color: colors.textSecondary, textAlign: 'center' },
  tileInk: { color: colors.goldInk },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.sm },
  cell: { width: '48.5%' },
  empty: { ...typography.body, color: colors.textMuted, textAlign: textStart },
}));
