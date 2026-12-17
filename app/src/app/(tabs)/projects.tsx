import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useProjectFilters, useProjectsCount, useProjectsList } from '@/api/queries';
import { useNotedProjects } from '@/api/projectNotes';
import type { ProjectsSort, PublicProject } from '@/api/types';
import { useAuth } from '@/auth/AuthProvider';
import { ASK_ADVISOR_CLEARANCE, useAdvisorScreen, useAskAdvisor } from '@/components/advisor/AskAdvisor';
import { Chip } from '@/components/Chip';
import { QuietBackdrop } from '@/components/QuietBackdrop';
import { Aurora } from '@/components/lux';
import { CountUp, entranceDelay, FadeInView, PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { ProjectCard } from '@/components/ProjectCard';
import { ProjectFiltersSheet } from '@/components/ProjectFiltersSheet';
import { ActiveSectorBanner, SectorStrip } from '@/components/SectorStrip';
import { StateView } from '@/components/StateView';
import { t, tOptional } from '@/i18n';
import { inputStart, isRTL } from '@/i18n/direction';
import { markSeen } from '@/lib/seen';
import { formatProjectCount, formatRelativeTime, formatSectorCount } from '@/lib/format';
import { useDebounced } from '@/lib/useDebounced';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, shadows, spacing, typography } from '@/theme/tokens';
import { PROJECT_COVER_POINTS, sized } from '@/lib/imageUrl';
import { prefetchImage } from '@/components/CachedImage';

// The labels come from the app's strings (projects.sort.*); a server label serves a sort the app does not know yet.
const DEFAULT_SORTS: { key: ProjectsSort; label: string }[] = [
  { key: 'discover', label: '' },
  { key: 'top', label: '' },
  { key: 'latest', label: '' },
  { key: 'views', label: '' },
  { key: 'golden', label: '' },
];

/** A list this old is asked for again when the tab comes back into view (not on every focus). */
const REFRESH_AFTER_MS = 5 * 60_000;

/** «اكتشف» leads the sorts row whatever order the server sends. */
function discoverFirst<T extends { key: ProjectsSort }>(sorts: T[]): T[] {
  return [...sorts.filter((option) => option.key === 'discover'), ...sorts.filter((option) => option.key !== 'discover')];
}

/** Every page flattened, each project once: when the daily rotation turns between two pages, a project can come back on the next page. */
function uniqueProjects(pages: { items: PublicProject[] }[] | undefined): PublicProject[] {
  const seen = new Set<number>();
  const out: PublicProject[] = [];
  for (const page of pages ?? []) {
    for (const project of page.items) {
      if (seen.has(project.id)) continue;
      seen.add(project.id);
      out.push(project);
    }
  }
  return out;
}

export default function ProjectsScreen() {
  const router = useRouter();
  // M201: each card's «اسأل المستشار» opens the chat on that project.
  const askAdvisor = useAskAdvisor();
  const { status, me } = useAuth();
  const signedIn = status === 'signedIn';
  const [search, setSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  // Owner, 2026-11-16 («بنك المشاريع ثابت طول الوقت» → «أيوه غيّره»): the bank opens on «اكتشف», the order
  // the server turns every Riyadh day, so the first cards change daily. It replaces M116's «الأعلى تقييمًا».
  const [sort, setSort] = useState<ProjectsSort>('discover');
  const [sector, setSector] = useState<string | undefined>();
  const [stage, setStage] = useState<string | undefined>();
  // M107 «حسب اهتماماتي»: keeps only the projects matching my saved interests.
  const [mine, setMine] = useState(false);
  // M298 «أتابعها»: keeps only the projects this account follows — the one place that lists them.
  const [following, setFollowing] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // The «حسب اهتماماتي» filter belongs to a signed-in account: signing out drops it with the chip.
  const mineOn = mine && signedIn;
  const followingOn = following && signedIn;
  // M365-16: on the «أتابعها» list, a small mark on the projects the member wrote a private note on (ids only).
  const noted = useNotedProjects(followingOn ? String(me?.id ?? 'me') : null);
  const q = useDebounced(search.trim());
  // Tab screens keep the floating «اسأل المستشار» button above the tab bar.
  useAdvisorScreen({ type: 'screen', id: 'projects', title: t('tabs.projects') }, true);
  // M75: opening the bank clears its +N badge.
  useFocusEffect(
    useCallback(() => {
      markSeen('projects');
    }, []),
  );

  const filters = useProjectFilters();
  const list = useProjectsList({ q, sort, sector, stage, mine: mineOn ? '1' : undefined, following: followingOn ? '1' : undefined });
  const total = list.data?.pages[0]?.total;
  const sorts = discoverFirst(filters.data?.sorts ?? DEFAULT_SORTS);
  const sectorOptions = filters.data?.sectors ?? [];
  const chosenSector = sector ? sectorOptions.find((option) => option.slug === sector) : undefined;
  // The «كل القطاعات» tile carries the bank's own total (the same number as the count pill), never the sum
  // of the sector counts: a project without a sector made the two disagree (258 beside 259).
  const bankCount = useProjectsCount();
  const unfiltered = !q && !sector && !stage && !mineOn && !followingOn;
  const bankTotal = bankCount.data ?? (unfiltered ? total : undefined);
  // Coming back to the tab asks for the list again once it is older than five minutes.
  const { dataUpdatedAt, refetch } = list;
  useFocusEffect(
    useCallback(() => {
      if (dataUpdatedAt > 0 && Date.now() - dataUpdatedAt > REFRESH_AFTER_MS) void refetch({ cancelRefetch: false });
    }, [dataUpdatedAt, refetch]),
  );
  // M128 (owner, 2026-10-26: «محفظة Vibes Ventures تختفي تمامًا»): the pinned M121b showcase card
  // left the list. Vibes companies will appear as REGULAR bank entries, lightly marked (next milestone).
  const pages = list.data?.pages;
  const rows = useMemo(() => uniqueProjects(pages), [pages]);
  const bankUpdated = filters.data?.updatedAt ? formatRelativeTime(filters.data.updatedAt) : '';
  // M130b (owner: «في تقل في تقليب بنك المشاريع»): the newest page's covers start downloading as
  // soon as the page lands, so scrolling meets cached images instead of one load per card.
  const lastPage = list.data?.pages[list.data.pages.length - 1];
  useEffect(() => {
    for (const row of lastPage?.items ?? []) prefetchImage(sized(row.image, PROJECT_COVER_POINTS));
  }, [lastPage]);

  const header = (
    <View style={styles.header}>
      <FadeInView delay={entranceDelay(0)}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{t('tabs.projects')}</Text>
          <PressScale onPress={() => router.push('/golden')} style={styles.goldenLink} accessibilityRole="link">
            <Ionicons name="star" size={16} color={colors.gold} />
            <Text style={styles.goldenLinkText}>{t('nav.golden')}</Text>
          </PressScale>
        </View>
      </FadeInView>

      {/* M354 (owner, 2026-12-12): every project shown is a Saudi one, inside the Kingdom, with its commercial register. */}
      <Notice text={t('projects.saudiNote')} />

      <FadeInView delay={entranceDelay(1)}>
        <View style={[styles.searchBox, searchFocused && styles.searchBoxFocused]}>
          <Ionicons name="search-outline" size={20} color={searchFocused ? colors.gold : colors.textMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder={t('projects.searchPlaceholder')}
            placeholderTextColor={colors.textMuted}
            selectionColor={colors.gold}
            style={[styles.searchInput, { textAlign: inputStart(), writingDirection: isRTL() ? 'rtl' : 'ltr' }]}
            returnKeyType="search"
            autoCorrect={false}
          />
          {search ? (
            <PressScale onPress={() => setSearch('')} accessibilityLabel={t('projects.clearSearch')} hitSlop={8}>
              <Ionicons name="close-circle" size={20} color={colors.textMuted} />
            </PressScale>
          ) : null}
        </View>
      </FadeInView>

      <FadeInView delay={entranceDelay(2)}>
        {/* The sorts scroll; «فلترة» is pinned at the row's end, outside the scrolling part, so it is always in view
            (it used to be the row's last item, off-screen until the row was dragged). */}
        <View style={styles.sortRow}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.sortScroll} contentContainerStyle={styles.chips}>
            {signedIn ? <Chip label={t('projects.mine')} selected={mineOn} onPress={() => setMine((value) => !value)} /> : null}
            {signedIn ? <Chip label={t('projects.following')} selected={followingOn} onPress={() => setFollowing((value) => !value)} /> : null}
            {sorts.map((option) => (
              <Chip key={option.key} label={tOptional(`projects.sort.${option.key}`) ?? option.label} selected={sort === option.key} onPress={() => setSort(option.key)} />
            ))}
          </ScrollView>
          {filters.data && (filters.data.sectors.length > 0 || filters.data.stages.length > 0) ? (
            <PressScale
              onPress={() => setFiltersOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={t('projects.filterTitle')}
              hitSlop={8}
              style={[styles.filterButton, (sector || stage) && styles.filterButtonActive]}
            >
              <Ionicons name="options-outline" size={15} color={sector || stage ? colors.goldInk : colors.goldLightText} />
              <Text style={[styles.filterButtonText, (sector || stage) && styles.filterButtonTextActive]}>{t('projects.filter')}</Text>
            </PressScale>
          ) : null}
        </View>
      </FadeInView>

      {/* Owner, 2026-11-10: the sectors on the screen itself, titled, with icons and counts. */}
      <FadeInView delay={entranceDelay(3)}>
        <SectorStrip sectors={sectorOptions} sector={sector} onSector={setSector} total={bankTotal} />
      </FadeInView>

      {chosenSector ? <ActiveSectorBanner option={chosenSector} total={total} onClear={() => setSector(undefined)} /> : null}

      {stage ? (
        // The chosen stage stays visible as a removable chip.
        <FadeInView offset={6}>
          <View style={styles.activeFilters}>
            {stage ? (
              <Chip label={`${filters.data?.stages.find((option) => option.slug === stage)?.name ?? stage} ✕`} selected onPress={() => setStage(undefined)} />
            ) : null}
          </View>
        </FadeInView>
      ) : null}

      {typeof total === 'number' ? (
        // Icons pass: the count as golden stat pills — keyed by the total, so a new filter result
        // remounts and the number counts up into place instead of snapping.
        <FadeInView key={total} offset={6} duration={320}>
          <View style={styles.statsRow}>
            <View style={styles.statPill}>
              <Ionicons name="briefcase-outline" size={14} color={colors.goldText} />
              {/* M363: the bank's headline figure counts up inside its own Text (the screen is not re-drawn per step).
                  Whole numbers only: the helper picks the Arabic noun form from the count itself («مشروعان»، «5 مشاريع»). */}
              <CountUp value={total} duration={600} format={(n) => formatProjectCount(Math.round(n))} style={styles.statPillText} />
            </View>
            {!sector && (filters.data?.sectors.length ?? 0) > 0 ? (
              <View style={styles.statPill}>
                <Ionicons name="pie-chart-outline" size={14} color={colors.goldText} />
                <Text style={styles.statPillText}>{formatSectorCount(filters.data?.sectors.length ?? 0)}</Text>
              </View>
            ) : null}
            {/* When the bank's data last changed on the server (the filters answer carries it). */}
            {bankUpdated ? (
              <View style={styles.freshness}>
                <Ionicons name="time-outline" size={13} color={colors.textMuted} />
                <Text style={styles.freshnessText} numberOfLines={1}>
                  {t('projects.updatedAt', { time: bankUpdated })}
                </Text>
              </View>
            ) : null}
          </View>
        </FadeInView>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <QuietBackdrop />
      {/* M363: the still aurora behind the top of the bank (this tab draws its own list, not `Screen`). */}
      <Aurora />
      <FlatList
        data={rows}
        // M365-16: the note marks arrive in their own answer; the cards redraw when they do.
        extraData={noted.data}
        keyExtractor={(item) => String(item.id)}
        renderItem={({ item, index }) => {
          const card = (
            <ProjectCard
              project={item}
              onPress={() => router.push({ pathname: '/project/[id]', params: { id: String(item.id) } })}
              onContact={() => router.push({ pathname: '/project/[id]', params: { id: String(item.id), contact: '1' } })}
              onAskAdvisor={() => askAdvisor({ type: 'project', id: item.id, title: item.title })}
              noted={followingOn && Boolean(noted.data?.ids.includes(item.id))}
            />
          );
          // M130b (owner: «في تقل في تقليب بنك المشاريع»): the entrance animation is for the first
          // screenful only — a card mounting mid-scroll renders at once instead of fading in late.
          return index < 6 ? <FadeInView delay={entranceDelay(index)}>{card}</FadeInView> : card;
        }}
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={7}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <StateView
            loading={list.isPending}
            error={list.error}
            onRetry={() => list.refetch()}
            empty={!list.isPending && !list.error}
            emptyText={followingOn && !q && !sector && !stage && !mineOn ? t('projects.followingEmpty') : t('projects.empty')}
          />
        }
        ListFooterComponent={
          list.isFetchingNextPage ? (
            <ActivityIndicator color={colors.gold} style={styles.footer} />
          ) : list.isFetchNextPageError ? (
            // A page that failed to load must not strand the rest of the bank: one tap asks for it again.
            <PressScale onPress={() => void list.fetchNextPage()} accessibilityRole="button" accessibilityLabel={t('common.retry')} style={styles.footerRetry}>
              <Ionicons name="refresh-outline" size={16} color={colors.goldLightText} />
              <Text style={styles.footerRetryText}>{t('common.retry')}</Text>
            </PressScale>
          ) : null
        }
        onEndReached={() => {
          if (list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError) void list.fetchNextPage();
        }}
        onEndReachedThreshold={0.4}
        refreshControl={
          <RefreshControl
            refreshing={list.isRefetching && !list.isFetchingNextPage}
            onRefresh={() => list.refetch()}
            tintColor={colors.gold}
            colors={[colors.gold]}
            progressBackgroundColor={colors.surfaceElevated}
          />
        }
        contentContainerStyle={styles.listContent}
        ItemSeparatorComponent={Separator}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      />
      <ProjectFiltersSheet
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        sectors={filters.data?.sectors ?? []}
        stages={filters.data?.stages ?? []}
        sector={sector}
        stage={stage}
        onSector={setSector}
        onStage={setStage}
        total={total}
      />
    </SafeAreaView>
  );
}

/** One shared component: an inline arrow would remount every separator on each keystroke of the search. */
function Separator() {
  return <View style={styles.separator} />;
}

const styles = themedStyles(() => ({
  safeArea: { flex: 1, backgroundColor: colors.black },
  // The bottom padding keeps the last card clear of the floating «اسأل المستشار» button.
  listContent: { paddingHorizontal: spacing.md, paddingBottom: ASK_ADVISOR_CLEARANCE },
  header: { gap: spacing.sm, paddingTop: spacing.md, paddingBottom: spacing.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { ...typography.title, color: colors.gold },
  goldenLink: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  goldenLinkText: { ...typography.caption, color: colors.goldLightText },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    // M363: a glass field — sheen over the surface gradient, a lit top edge and depth below.
    experimental_backgroundImage: `${gradients.sheen}, ${gradients.surface}`,
    boxShadow: shadows.card,
  },
  // Focus lights the box: golden border with a faint neon halo (the lit edge and depth stay).
  searchBoxFocused: {
    borderColor: colors.gold,
    boxShadow: `${shadows.card}, ${shadows.glowGoldFaint}`,
  },
  searchInput: { ...typography.body, flex: 1, color: colors.textPrimary, paddingVertical: spacing.sm + 2 },
  sortRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  sortScroll: { flex: 1 },
  chips: { flexDirection: 'row', gap: spacing.sm, paddingVertical: spacing.xs },
  // «فلترة» is pinned beside the sorts; it lights up gold while a filter is on.
  filterButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: 6,
    paddingHorizontal: spacing.sm + 4,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderGold,
    backgroundColor: colors.goldFaint,
    boxShadow: `inset 0 1px 0 ${colors.highlightGold}`,
  },
  // M363: lit, it is a piece of the gold metal — gradient, bevel and the faint halo.
  filterButtonActive: {
    backgroundColor: colors.gold,
    borderColor: colors.gold,
    experimental_backgroundImage: gradients.gold,
    boxShadow: `${shadows.bevel}, ${shadows.glowGoldFaint}`,
  },
  filterButtonText: { ...typography.caption, color: colors.goldLightText },
  filterButtonTextActive: { color: colors.goldInk, fontFamily: fonts.semiBold },
  activeFilters: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  // Icons pass: the count's golden stat pills.
  statsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  statPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: 4,
    paddingHorizontal: spacing.sm + 2,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    backgroundColor: colors.goldFaint,
    // M363: a lit top edge.
    boxShadow: `inset 0 1px 0 ${colors.highlightGold}`,
  },
  statPillText: { ...typography.caption, fontFamily: fonts.medium, color: colors.goldLightText },
  // The freshness line sits beside the pills as plain quiet text, not a third pill.
  freshness: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingVertical: 4, flexShrink: 1 },
  freshnessText: { ...typography.caption, color: colors.textMuted, flexShrink: 1 },
  separator: { height: spacing.sm },
  footer: { paddingVertical: spacing.md },
  footerRetry: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    marginVertical: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderGold,
    backgroundColor: colors.goldFaint,
    boxShadow: `inset 0 1px 0 ${colors.highlightGold}`,
  },
  footerRetryText: { ...typography.caption, color: colors.goldLightText },
}));
