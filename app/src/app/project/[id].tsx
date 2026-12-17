import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useContext, useEffect, useRef, useState } from 'react';
import { Animated, Image, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { goldenCodeForUrl, useGolden, useProject, useProjectBrief } from '@/api/queries';
import { useAdvisorScreen, useAskAdvisor, useAskAdvisorClearance } from '@/components/advisor/AskAdvisor';
import { AppButton } from '@/components/AppButton';
import { Highlight, ownDirection } from '@/components/Highlight';
import { FadeInView, PopIn, PressScale } from '@/components/motion';
import { EMPTY_VALUE, ProjectBrief } from '@/components/project/ProjectBrief';
import { ProjectFollow } from '@/components/project/ProjectFollow';
import { ProjectNote } from '@/components/project/ProjectNote';
import { ProjectShare } from '@/components/project/ProjectShare';
import { FieldScrollProvider, useFieldScroller } from '@/components/Screen';
import { ProjectReviews } from '@/components/project/ProjectReviews';
import { ProjectUnlock } from '@/components/project/ProjectUnlock';
import { UnlockFollowUp } from '@/components/project/UnlockFollowUp';
import { RateProjectModal } from '@/components/project/RateProjectModal';
import { StarsRow } from '@/components/Stars';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { isRTL, textStart } from '@/i18n/direction';
import { trackProjectView } from '@/lib/adsAttribution';
import { formatNumber } from '@/lib/format';
import { topicIcon, type IoniconName } from '@/lib/icons';
import { openLink } from '@/lib/openLink';
import { lazyTokens, themedStyles } from '@/theme/styles';
import { colors, fonts, getThemeName, gradients, radii, shadows, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

export default function ProjectScreen() {
  const { id, contact } = useLocalSearchParams<{ id: string; contact?: string }>();
  const router = useRouter();
  const askAdvisor = useAskAdvisor();
  const { width } = useWindowDimensions();
  const query = useProject(id);
  const golden = useGolden();
  const project = query.data?.project;
  // The same cached query the «ملخص المستشار» block reads (no second request). The brief carries the disclaimer;
  // when it settled without data the founder's own text below gets the disclaimer instead — never both.
  const brief = useProjectBrief(project ? String(project.id) : undefined);
  const briefMissing = Boolean(project) && !brief.isPending && !brief.data;
  // §5.1: a partner page that belongs to a golden company opens as the native offer page.
  const partnerCode = goldenCodeForUrl(golden.data, project?.goldenPartnerUrl ?? null);
  const advisorContext = project ? ({ type: 'project', id: project.id, title: project.title } as const) : null;
  // The floating «اسأل المستشار» button opens the advisor with this project as the context.
  useAdvisorScreen(advisorContext);
  // M217: one «content view» signal per opened opportunity (the id only).
  const viewedId = project?.id;
  useEffect(() => {
    if (viewedId) trackProjectView(String(viewedId));
  }, [viewedId]);
  // Keeps the last card (the unlock button) clear of that floating button.
  const clearance = useAskAdvisorClearance();
  // M365-16: the note box is the page's first text field — the keyboard wrapper and the focused-field scroller of
  // `Screen` keep it above the keys (edge-to-edge Android: memory android-keyboard-edge-to-edge).
  const scrollRef = useRef<ScrollView | null>(null);
  const keeper = useFieldScroller(scrollRef);
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const imageWidth = width - spacing.md * 2;
  // V2: the gallery's page indicator follows the swipes.
  const [page, setPage] = useState(0);
  // M116d: the rating sheet, opened from the stars under the title.
  const [rateOpen, setRateOpen] = useState(false);

  return (
    <KeyboardAvoidingView style={styles.screen} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen options={{ title: project?.title ?? t('nav.project') }} />
      {!project ? (
        <StateView loading={query.isPending} error={query.error} onRetry={() => query.refetch()} />
      ) : (
        <FieldScrollProvider value={keeper.field}>
        <ScrollView ref={scrollRef} contentContainerStyle={[styles.content, { paddingBottom: clearance }]} keyboardShouldPersistTaps="handled" {...keeper.scrollProps}>
          {project.gallery.length > 0 ? (
            <FadeInView>
              <ScrollView
                horizontal
                pagingEnabled
                showsHorizontalScrollIndicator={false}
                style={styles.gallery}
                onMomentumScrollEnd={({ nativeEvent }) => {
                  // Android reports raw left-origin scrollX even under RTL (snap targeting is the
                  // only RTL-converted part), so the logical page counts from the far end there.
                  const maxOffset = nativeEvent.contentSize.width - nativeEvent.layoutMeasurement.width;
                  const logicalX =
                    Platform.OS === 'android' && isRTL()
                      ? maxOffset - nativeEvent.contentOffset.x
                      : Math.abs(nativeEvent.contentOffset.x);
                  const index = Math.round(logicalX / imageWidth);
                  setPage(Math.min(project.gallery.length - 1, Math.max(0, index)));
                }}
              >
                {project.gallery.map((uri, index) => (
                  <GalleryImage key={`${index}:${uri}`} uri={uri} width={imageWidth} />
                ))}
              </ScrollView>
              {project.gallery.length > 1 ? (
                <View style={styles.dots}>
                  {project.gallery.map((uri, index) => (
                    <View key={`${index}:${uri}`} style={[styles.dot, index === page && styles.dotActive]} />
                  ))}
                </View>
              ) : null}
            </FadeInView>
          ) : (
            /* M116c (owner: «لازم يظهر صورة من فوق»): no gallery → the cover photo leads the page,
               and a project with no photo at all still opens on the golden emblem, never on text. */
            <FadeInView>
              <View style={styles.gallery}>
                {project.image ? (
                  <GalleryImage uri={project.image} width={imageWidth} />
                ) : (
                  <View style={[styles.galleryImage, styles.heroFallback, { width: imageWidth }]}>
                    <Image source={require('../../../assets/images/club-emblem.png')} style={styles.heroEmblem} resizeMode="contain" />
                  </View>
                )}
              </View>
            </FadeInView>
          )}

          {project.isGolden ? (
            <PopIn delay={60} style={styles.goldenWrap}>
              <View style={styles.goldenBadge}>
                <Ionicons name="star" size={14} color={colors.goldInk} />
                <Text style={styles.goldenText}>{t('project.golden')}</Text>
              </View>
            </PopIn>
          ) : null}

          <FadeInView delay={30}>
            <Text style={[styles.title, ownDirection(project.title)]}>{project.title}</Text>
            {/* M116d (owner): a tap on the stars under the name opens the rating sheet right away. */}
            {project.rating ? (
              <PressScale onPress={() => setRateOpen(true)} accessibilityRole="button" accessibilityLabel={t('ratings.add')} wrapStyle={styles.titleStars}>
                <StarsRow value={project.rating.stars} count={project.rating.count} size={18} />
              </PressScale>
            ) : null}
          </FadeInView>
          {project.titleEn ? (
            <FadeInView delay={50}>
              {/* The Latin company line starts at the page's start edge like its neighbours, written left to right. */}
              <Text style={[styles.titleEn, ownDirection(project.titleEn)]}>{project.titleEn}</Text>
            </FadeInView>
          ) : null}

          <FadeInView delay={70}>
            <View style={styles.tags}>
              {/* The padding sits on a View: Android measures a padded Text too narrow and clips the last letter. */}
              {project.sector ? <Tag label={project.sector.name} /> : null}
              {project.stage ? <Tag label={project.stage.name} /> : null}
              {project.number ? <Tag label={t('project.number', { number: project.number })} /> : null}
            </View>
          </FadeInView>

          {/* Founder and views in one quiet line — they used to occupy a whole card further down. */}
          {project.founderName || project.viewsCount ? (
            <FadeInView delay={90}>
              <View style={styles.metaRow}>
                {project.founderName ? (
                  <View style={styles.metaItem}>
                    <Ionicons name="person-circle-outline" size={16} color={colors.goldDark} />
                    <Text style={styles.metaText} numberOfLines={1}>
                      {project.founderName}
                    </Text>
                  </View>
                ) : null}
                <View style={styles.metaItem}>
                  <Ionicons name="eye-outline" size={15} color={colors.goldDark} />
                  <Text style={styles.metaText}>{formatNumber(project.viewsCount)}</Text>
                </View>
              </View>
            </FadeInView>
          ) : null}

          {/* M201 (owner): the advisor button up where it is seen — the chat opens already on this project. */}
          <FadeInView delay={100}>
            <AppButton label={t('project.discuss')} icon="sparkles" variant="outline" onPress={() => (advisorContext ? askAdvisor(advisorContext) : undefined)} />
          </FadeInView>

          {/* M298: follow the project — one notification when it changes; a guest is sent to sign in. */}
          <FadeInView delay={110}>
            <ProjectFollow projectId={project.id} />
          </FadeInView>

          {/* M365-11: share the project — a /go link that opens it in the app, or the store. */}
          <FadeInView delay={115}>
            <ProjectShare projectId={project.id} title={project.title} />
          </FadeInView>

          {/* M365-16 «ملاحظاتي»: the member's private note, beside the follow button; nothing for a guest. */}
          <FadeInView delay={120}>
            <ProjectNote projectId={project.id} />
          </FadeInView>

          {/* M35: contact with the founder sits at the top — a golden project offers its partner page instead. */}
          {project.isGolden && project.goldenPartnerUrl ? (
            <FadeInView delay={60}>
              <AppButton
                label={t('project.partnerPage')}
                icon={partnerCode ? 'reader-outline' : 'open-outline'}
                onPress={() => (partnerCode ? router.push(`/golden/${partnerCode}`) : openLink(project.goldenPartnerUrl ?? ''))}
              />
            </FadeInView>
          ) : null}

          {/* M35 + M106 (owner, third ask): the adviser's table TRULY first — the brief opens the page,
              the unlock/contact block follows it. */}
          <FadeInView delay={80}>
            <ProjectBrief projectId={String(project.id)} />
          </FadeInView>

          <FadeInView delay={140}>
            <ProjectUnlock projectId={String(project.id)} projectTitle={project.title} hasPitchDeck={project.hasPitchDeck} autoStart={contact === '1'} />
          </FadeInView>

          {/* M344: a week after he unlocked this project — «هل تواصلت مع صاحب المشروع؟», once, right under the contact block. */}
          <UnlockFollowUp projectId={project.id} />

          {/* M80 (owner): the original text hides behind «اقرأ المزيد», collapsed by default. */}
          {project.details ?? project.detailsEn ? (
            <FadeInView delay={240}>
              <ReadMore text={project.details ?? project.detailsEn ?? ''} disclaimer={briefMissing} />
            </FadeInView>
          ) : null}

          {/* M116: the meetup-credibility block — stars and words from real people. */}
          <FadeInView delay={260}>
            <ProjectReviews projectId={String(project.id)} />
          </FadeInView>

          <FadeInView delay={280}>
            <AppButton label={t('project.discuss')} icon="sparkles-outline" variant="outline" onPress={() => (advisorContext ? askAdvisor(advisorContext) : undefined)} />
          </FadeInView>

          <RateProjectModal projectId={String(project.id)} visible={rateOpen} onClose={() => setRateOpen(false)} />
        </ScrollView>
        </FieldScrollProvider>
      )}
    </KeyboardAvoidingView>
  );
}

function Tag({ label }: { label: string }) {
  return (
    <View style={styles.tag}>
      <Text style={styles.tagText} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** M80: the project's raw description behind an «اقرأ المزيد» expander — a tap reveals the original wording. */
function ReadMore({ text, disclaimer }: { text: string; disclaimer: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.section}>
      <PressScale onPress={() => setOpen((current) => !current)} accessibilityRole="button" accessibilityLabel={t('project.about')} style={styles.readMoreHeader}>
        <Ionicons name="document-text-outline" size={18} color={colors.gold} />
        <Text style={styles.sectionTitle}>{t('project.about')}</Text>
        <View style={styles.readMorePill}>
          <Text style={styles.readMorePillText}>{open ? t('project.readLess') : t('project.readMore')}</Text>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={14} color={colors.goldLightText} />
        </View>
      </PressScale>
      {open ? (
        <FadeInView offset={8}>
          <RichText text={text} />
        </FadeInView>
      ) : null}
      {/* A valuation in the founder's text always carries the disclaimer; with the brief shown it is already on the page. */}
      {disclaimer ? <Text style={styles.disclaimer}>{t('project.disclaimer')}</Text> : null}
    </View>
  );
}

// M95 (owner): long content rotates through soft accents so pages never read single-toned.
const GOLD_ACCENT = lazyTokens(() => ({ ink: colors.goldLightText, bg: colors.goldSoft, border: colors.borderGoldSoft }));
// M196: the pale inks of the dark theme vanish on white, so the light theme gets their deep cousins.
const RICH_ACCENTS = lazyTokens(() => {
  const light = getThemeName() === 'light';
  return [
    GOLD_ACCENT,
    { ink: light ? '#0E7A5F' : '#5ECFA0', bg: 'rgba(52,178,123,0.14)', border: 'rgba(52,178,123,0.4)' },
    { ink: light ? '#6D4FC2' : '#B9A6F7', bg: 'rgba(109,79,194,0.18)', border: 'rgba(167,139,250,0.4)' },
    { ink: light ? '#1E6FA8' : '#7CC4EA', bg: 'rgba(95,184,232,0.14)', border: 'rgba(95,184,232,0.4)' },
  ];
});

/** A paragraph longer than this becomes icon-led rows instead of one gray block. */
const LONG_PARAGRAPH = 160;

/** Sentence split without lookbehind (Hermes-safe); a dot only closes before whitespace or the end. */
function sentencesOf(text: string): string[] {
  const out: string[] = [];
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    current += char;
    const next = text.charAt(index + 1);
    const closes = '؟!؛'.includes(char) || (char === '.' && (next === '' || /\s/u.test(next)));
    if (closes && current.trim().length > 1) {
      out.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

type RichLine =
  | { kind: 'heading'; text: string; accent: number }
  | { kind: 'bullet'; text: string }
  | { kind: 'piece'; text: string; icon: IoniconName }
  | { kind: 'para'; text: string };

/** Pure classifier: headings, list lines, and long paragraphs broken into sentence rows. */
function parseRich(text: string): RichLine[] {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const out: RichLine[] = [];
  let headings = 0;
  for (const line of lines) {
    const bullet = /^([-•*◦▪–]|[0-9٠-٩]{1,2}[).\-–])\s*/u.exec(line);
    const clean = bullet ? line.slice(bullet[0].length) : line;
    // M98 (owner): «لابل: غير محدد» lines and bare placeholders leave the page entirely.
    const parts = clean.split(/[:：]/);
    if (EMPTY_VALUE.test(clean.trim()) || (parts.length === 2 && EMPTY_VALUE.test(parts[1]?.trim() ?? ''))) continue;
    const heading = !bullet && clean.length <= 48 && (/[:：]$/u.test(clean) || !/[.؟!،;]/u.test(clean));
    if (heading) {
      out.push({ kind: 'heading', text: clean.replace(/[:：]$/u, ''), accent: headings });
      headings += 1;
    } else if (bullet) {
      out.push({ kind: 'bullet', text: clean });
    } else if (clean.length > LONG_PARAGRAPH) {
      // M95 (owner): «اي كلام كتير ورا بعض تفصله أيقونات» — the wall becomes scannable rows.
      let chunk = '';
      for (const sentence of sentencesOf(clean)) {
        chunk = chunk ? `${chunk} ${sentence}` : sentence;
        if (chunk.length >= 110) {
          out.push({ kind: 'piece', text: chunk, icon: topicIcon(chunk) });
          chunk = '';
        }
      }
      if (chunk) out.push({ kind: 'piece', text: chunk, icon: topicIcon(chunk) });
    } else {
      out.push({ kind: 'para', text: line });
    }
  }
  // M98 (owner): a heading with nothing under it («نموذج الإيرادات» and friends) never renders.
  return out.filter((entry, index) => entry.kind !== 'heading' || (out[index + 1] !== undefined && out[index + 1]?.kind !== 'heading'));
}

/**
 * M80 (owner): «عن المشروع» with visual signposting instead of a wall of text — heading-like lines
 * get a topic icon, list lines get golden diamonds. M95: long paragraphs break into icon-led rows,
 * figures light up in gold, and heading badges rotate through soft accent colors.
 */
function RichText({ text }: { text: string }) {
  const lines = parseRich(text);
  return (
    <View style={styles.rich}>
      {lines.map((line, index) => {
        if (line.kind === 'heading') {
          const accent = RICH_ACCENTS[line.accent % RICH_ACCENTS.length] ?? GOLD_ACCENT;
          return (
            <View key={index} style={styles.richHeading}>
              {/* M84e: each heading's badge pops into place as the reader reaches it. */}
              <PopIn delay={100}>
                <View style={[styles.richIconBadge, { backgroundColor: accent.bg, borderColor: accent.border }]}>
                  <Ionicons name={topicIcon(line.text)} size={15} color={accent.ink} />
                </View>
              </PopIn>
              <Text style={[styles.richHeadingText, { color: accent.ink }]}>{line.text}</Text>
            </View>
          );
        }
        if (line.kind === 'bullet') {
          return (
            <View key={index} style={styles.richBullet}>
              <Text style={styles.richDiamond}>◆</Text>
              <Highlight text={line.text} style={styles.richBulletText} />
            </View>
          );
        }
        if (line.kind === 'piece') {
          return (
            <View key={index} style={styles.richPiece}>
              <View style={styles.richPieceIcon}>
                <Ionicons name={line.icon} size={13} color={colors.goldDark} />
              </View>
              <Highlight text={line.text} style={styles.richPieceText} />
            </View>
          );
        }
        return <Highlight key={index} text={line.text} style={styles.body} />;
      })}
    </View>
  );
}

/** A gallery page that fades in once its image arrives; a failed photo shows the emblem, never a dark hole. */
function GalleryImage({ uri, width }: { uri: string; width: number }) {
  const [reveal] = useState(() => new Animated.Value(0));
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <View style={[styles.galleryImage, styles.heroFallback, { width }]}>
        <Image source={require('../../../assets/images/club-emblem.png')} style={styles.heroEmblem} resizeMode="contain" />
      </View>
    );
  }
  return (
    <View style={[styles.galleryImage, { width }]}>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: reveal }]}>
        <CachedImage
          source={{ uri }}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
          resizeMethod="resize"
          onLoad={() => Animated.timing(reveal, { toValue: 1, duration: 320, useNativeDriver: true }).start()}
          onError={() => setBroken(true)}
        />
      </Animated.View>
    </View>
  );
}

const styles = themedStyles(() => ({
  screen: { flex: 1, backgroundColor: colors.black },
  content: { padding: spacing.md, gap: spacing.md },
  gallery: { borderRadius: radii.lg, overflow: 'hidden' },
  galleryImage: { height: 220, backgroundColor: colors.surfaceElevated },
  heroFallback: { alignItems: 'center', justifyContent: 'center', experimental_backgroundImage: gradients.goldWash },
  heroEmblem: { width: 110, height: 110, opacity: 0.5 },
  titleStars: { alignSelf: 'flex-start', marginTop: spacing.xs },
  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.xs + 2,
    marginTop: spacing.sm,
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.border },
  dotActive: { width: 16, backgroundColor: colors.gold, boxShadow: shadows.glowGoldFaint },
  goldenWrap: { alignSelf: 'flex-start' },
  goldenBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: 4,
    paddingHorizontal: spacing.sm + 2,
    borderRadius: radii.pill,
    backgroundColor: colors.gold,
    experimental_backgroundImage: gradients.gold,
    boxShadow: shadows.glowGoldFaint,
  },
  goldenText: { fontFamily: fonts.semiBold, fontSize: 12, lineHeight: 16, color: colors.goldInk },
  title: { ...typography.title, color: colors.textPrimary },
  titleEn: { ...typography.body, color: colors.textSecondary },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tag: {
    paddingVertical: 4,
    paddingHorizontal: spacing.sm + 2,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    backgroundColor: colors.goldFaint,
    maxWidth: '100%',
  },
  tagText: { ...typography.caption, color: colors.goldLightText },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.md },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, maxWidth: '70%' },
  metaText: { ...typography.caption, color: colors.textSecondary },
  section: { gap: spacing.sm },
  sectionTitle: { ...typography.subtitle, color: colors.gold },
  body: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
  disclaimer: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  readMoreHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  readMorePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 3,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderGold,
    backgroundColor: colors.goldSoft,
    marginStart: 'auto',
  },
  readMorePillText: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 18, color: colors.goldLightText },
  // M80: the signposted «عن المشروع».
  rich: { gap: spacing.sm },
  richHeading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.xs },
  richIconBadge: {
    width: 30,
    height: 30,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.goldSoft,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
  },
  richHeadingText: { fontFamily: fonts.semiBold, fontSize: 15, lineHeight: 24, color: colors.goldLightText, flex: 1, textAlign: textStart },
  richBullet: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingStart: spacing.xs },
  richDiamond: { fontSize: 9, lineHeight: 24, color: colors.goldText },
  richBulletText: { ...typography.body, color: colors.textSecondary, flex: 1, textAlign: textStart },
  // M95: a long paragraph's sentence rows, each led by its matched icon.
  richPiece: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  richPieceIcon: {
    width: 24,
    height: 24,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    marginTop: 2,
  },
  richPieceText: { ...typography.body, color: colors.textSecondary, flex: 1, textAlign: textStart },
}));
