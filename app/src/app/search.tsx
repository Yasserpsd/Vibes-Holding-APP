import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { useState, type ComponentProps } from 'react';
import { Text, View } from 'react-native';

import { searchable, useSearch, type SearchGroup, type SearchHit, type SearchKind } from '@/api/search';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { FormField } from '@/components/FormField';
import { GlassCard } from '@/components/lux';
import { entranceDelay, FadeInView, PressScale } from '@/components/motion';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t, type StringKey } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { formatEventDate, formatRelativeTime } from '@/lib/format';
import { sized } from '@/lib/imageUrl';
import { clearRecentSearches, rememberSearch, useRecentSearches } from '@/lib/recentSearches';
import { useDebounced } from '@/lib/useDebounced';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

const GROUP_TITLE: Record<SearchKind, StringKey> = {
  projects: 'search.group.projects',
  events: 'search.group.events',
  services: 'search.group.services',
  messages: 'search.group.messages',
};
const HIT_ICON: Record<SearchHit['type'], IoniconName> = {
  project: 'briefcase-outline',
  event: 'calendar-outline',
  meetup: 'people-outline',
  service: 'grid-outline',
  message: 'mail-outline',
};
/** The longest list one section sends (server SEARCH_KIND_CAP). */
const KIND_CAP = 30;
const THUMB = 52;

/** Every hit opens the screen that already shows it. */
function hrefOf(hit: SearchHit): Href {
  const id = encodeURIComponent(hit.id);
  switch (hit.type) {
    case 'project':
      return `/project/${id}` as Href;
    case 'event':
      return `/agenda/${id}` as Href;
    case 'meetup':
      return `/meetup/${id}` as Href;
    case 'service':
      return `/service/${id}` as Href;
    case 'message':
      return `/posts/${id}` as Href;
  }
}

/** The small line under a hit: a project's sector, an event's day, a message's age, a locked service. */
function metaOf(hit: SearchHit): string {
  const parts: string[] = [];
  if (hit.tag) parts.push(hit.tag);
  if (hit.date) parts.push(hit.type === 'message' ? formatRelativeTime(hit.date) : formatEventDate(hit.date));
  if (hit.past) parts.push(t('search.past'));
  if (hit.locked) parts.push(t('search.locked'));
  return parts.filter(Boolean).join(' · ');
}

/**
 * M302 «بحث واحد في التطبيق»: one field over the Projects Bank, the meetups and events, the services and the
 * management messages. The results come grouped, a few per section; «عرض كل النتائج» opens one section's longer list.
 * The recent searches live on this phone only.
 */
export default function SearchScreen() {
  const router = useRouter();
  const { me } = useAuth();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<SearchKind | null>(null);
  const q = useDebounced(text.replace(/\s+/g, ' ').trim());
  const ready = searchable(q);
  const result = useSearch(q, kind, me ? String(me.id) : 'guest');
  const recent = useRecentSearches();
  const groups = ready ? (result.data?.groups ?? []) : [];

  const type = (value: string) => {
    setText(value);
    // A new query starts from every section again.
    if (kind) setKind(null);
  };
  const open = (hit: SearchHit) => {
    rememberSearch(q);
    router.push(hrefOf(hit));
  };

  return (
    <Screen backdrop={false}>
      <FormField
        label={t('search.label')}
        hint={t('search.hint')}
        value={text}
        onChangeText={type}
        autoFocus
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        maxLength={80}
        onSubmitEditing={() => rememberSearch(text)}
      />

      {!ready ? (
        recent.length > 0 ? (
          <View style={styles.recent}>
            <View style={styles.groupHead}>
              <Text style={styles.groupTitle}>{t('search.recent')}</Text>
              <Text style={styles.clear} onPress={clearRecentSearches} accessibilityRole="button">
                {t('search.recentClear')}
              </Text>
            </View>
            <View style={styles.chips}>
              {recent.map((entry) => (
                <Chip key={entry} label={entry} onPress={() => setText(entry)} />
              ))}
            </View>
          </View>
        ) : (
          <Text style={styles.quiet}>{t('search.start')}</Text>
        )
      ) : !result.data ? (
        <StateView loading={result.isLoading || result.isFetching} error={result.error} onRetry={() => void result.refetch()} />
      ) : groups.length === 0 ? (
        <View style={styles.empty}>
          <Ionicons name="search-outline" size={30} color={colors.textMuted} />
          <Text style={styles.emptyTitle}>{t('search.empty', { q: result.data.q })}</Text>
          <Text style={styles.quiet}>{t('search.emptyHelp')}</Text>
          {kind ? <AppButton label={t('search.allKinds')} variant="outline" icon="apps-outline" onPress={() => setKind(null)} /> : null}
        </View>
      ) : (
        <>
          {kind ? (
            <View style={styles.chips}>
              <Chip label={t('search.allKinds')} onPress={() => setKind(null)} />
            </View>
          ) : null}
          {groups.map((group) => (
            <Group key={group.kind} group={group} single={kind !== null} onOpen={open} onShowAll={() => setKind(group.kind)} />
          ))}
        </>
      )}
    </Screen>
  );
}

function Group({ group, single, onOpen, onShowAll }: { group: SearchGroup; single: boolean; onOpen: (hit: SearchHit) => void; onShowAll: () => void }) {
  const more = group.total > group.items.length;
  return (
    <View style={styles.group}>
      <View style={styles.groupHead}>
        <Text style={styles.groupTitle}>{t(GROUP_TITLE[group.kind])}</Text>
        <Text style={styles.count}>{group.total}</Text>
      </View>
      {group.items.map((hit, index) => (
        <FadeInView key={`${hit.type}:${hit.id}`} delay={entranceDelay(index, 40)}>
          <HitRow hit={hit} onPress={() => onOpen(hit)} />
        </FadeInView>
      ))}
      {more && !single ? <AppButton label={t('search.showAll', { count: group.total })} variant="ghost" icon="list-outline" onPress={onShowAll} /> : null}
      {more && single ? <Text style={styles.quiet}>{t('search.firstOnly', { count: Math.min(group.items.length, KIND_CAP) })}</Text> : null}
    </View>
  );
}

function HitRow({ hit, onPress }: { hit: SearchHit; onPress: () => void }) {
  const meta = metaOf(hit);
  return (
    <PressScale onPress={onPress} accessibilityRole="button" accessibilityLabel={hit.title}>
      <GlassCard radius={radii.lg} style={styles.row}>
        {hit.image ? (
          <CachedImage source={{ uri: sized(hit.image, THUMB) }} style={styles.thumb} resizeMode="cover" />
        ) : (
          <View style={[styles.thumb, styles.thumbIcon]}>
            <Ionicons name={hit.locked ? 'lock-closed-outline' : HIT_ICON[hit.type]} size={22} color={colors.gold} />
          </View>
        )}
        <View style={styles.rowText}>
          <Text style={[styles.title, hit.past ? styles.faded : null]} numberOfLines={2}>
            {hit.title}
          </Text>
          {hit.text ? (
            <Text style={styles.text} numberOfLines={2}>
              {hit.text}
            </Text>
          ) : null}
          {meta ? (
            <Text style={styles.meta} numberOfLines={1}>
              {meta}
            </Text>
          ) : null}
        </View>
        <Ionicons name={chevronForward()} size={18} color={colors.goldLightText} />
      </GlassCard>
    </PressScale>
  );
}

const styles = themedStyles(() => ({
  recent: { gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  clear: { ...typography.caption, color: colors.goldLightText, paddingVertical: spacing.xs, paddingHorizontal: spacing.sm },
  quiet: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  empty: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.lg },
  emptyTitle: { ...typography.body, color: colors.textPrimary, textAlign: 'center' },
  group: { gap: spacing.sm },
  groupHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  groupTitle: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 26, color: colors.goldLightText, textAlign: textStart, flex: 1 },
  count: { ...typography.caption, color: colors.textMuted },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.sm },
  thumb: { width: THUMB, height: THUMB, borderRadius: radii.md, backgroundColor: colors.surfaceElevated },
  thumbIcon: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.goldFaint },
  rowText: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 24, color: colors.textPrimary, textAlign: textStart },
  faded: { color: colors.textSecondary },
  text: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  meta: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
}));
