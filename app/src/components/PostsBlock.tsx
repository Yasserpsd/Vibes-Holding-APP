import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { Image, Text, View } from 'react-native';

import { eventOf, useLatestPosts, type Post } from '@/api/posts';
import { GlassCard } from '@/components/lux';
import { entranceDelay, FadeInView, PressScale } from '@/components/motion';
import { PaperCard } from '@/components/paper';
import { SectionHeader } from '@/components/SectionHeader';
import { t } from '@/i18n';
import { markParagraphs, textStart } from '@/i18n/direction';
import { formatEventDate, formatRelativeTime } from '@/lib/format';
import { sized } from '@/lib/imageUrl';
import { isPostUnread, markAllPostsRead, useReadPosts } from '@/lib/readPosts';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, shadows, spacing, typography } from '@/theme/tokens';
import { firstImageLine, withoutMediaLines } from '@/components/StructuredText';
import { CachedImage } from '@/components/CachedImage';

const clubEmblem = require('../../assets/images/club-emblem.png');

/** M349: two rows of two tiles on the home (it was three stacked cards). */
export const HOME_POSTS_LIMIT = 4;

/** M349: a tile's own square picture is drawn about half a phone wide. */
const TILE_POINTS = 180;
/**
 * M349: a wide cover cropped to the tile's square must fill the tile's HEIGHT, so it is asked for wider than the
 * tile — the same file the full-width card asked for on a dense phone, already on the device.
 */
const TILE_CROP_POINTS = 320;

/**
 * The server opens a member's plain message with a greeting line of its own — «الأستاذ/ ناصر،», «Dear Nasser,»,
 * «Dear member,» — followed by a blank line (server/src/posts/routes.ts: `greeting` + `personal`). A short preview
 * spent itself on it: the home card showed the greeting and «…», none of the message's own words (final emulator
 * pass, 2026-11-16). The preview starts at the message's own first words; the message screen keeps the greeting.
 */
const GREETING_LINE = /^\s*(?:الأستاذ\/ [^\n]{1,80}،|Dear [^\n]{1,80},)[ \t]*\r?\n\s*/u;

/** The words a card or a row previews: no greeting line, no media lines. */
export function postPreview(body: string): string {
  return withoutMediaLines(body.replace(GREETING_LINE, ''));
}

/**
 * First image of the post, else the first photo placed inside its text (M243), else the YouTube thumbnail, else the
 * uploaded video's poster, else nothing.
 */
function thumbnailOf(post: Post): string | null {
  if (post.images[0]) return post.images[0];
  const inline = post.body ? firstImageLine(post.body) : null;
  if (inline) return inline;
  if (post.youtubeId) return `https://img.youtube.com/vi/${post.youtubeId}/hqdefault.jpg`;
  return post.video?.poster || null;
}

/**
 * M349: the picture of a post's square tile — the square picture the dashboard holds for it, else the cover (or
 * whatever stood for it) cropped from its centre by the tile itself. Null = the tile draws the club's own face.
 */
export function tilePictureOf(post: Post): string | null {
  if (post.square) return sized(post.square, TILE_POINTS);
  const wide = thumbnailOf(post);
  return wide ? sized(wide, TILE_CROP_POINTS) : null;
}

/**
 * «رسائل الإدارة» on the home: the newest posts from the club's management. Renders nothing while
 * loading, when there is no post, or when the request fails, so the home never breaks because of it.
 */
export function PostsBlock() {
  const router = useRouter();
  const posts = useLatestPosts(HOME_POSTS_LIMIT).data?.posts ?? [];
  if (posts.length === 0) return null;

  return (
    <FadeInView delay={140}>
      <View style={styles.block}>
        <SectionHeader icon="newspaper-outline" title={t('nav.posts')} cta={t('common.viewAll')} onPress={() => router.push('/posts' as Href)} />
        <PostsGrid posts={posts} stagger={70} />
      </View>
    </FadeInView>
  );
}

/**
 * M242: «تعليم الكل كمقروء» — a small text button that exists only while something is unread (the inbox tab, the
 * messages list). `ids` are the unread messages it marks.
 */
export function MarkAllReadButton({ ids }: { ids: string[] }) {
  if (ids.length === 0) return null;
  return (
    <PressScale onPress={() => markAllPostsRead(ids)} hitSlop={12} accessibilityRole="button" accessibilityLabel={t('inbox.markAllRead')} wrapStyle={styles.markAllWrap} style={styles.markAll}>
      <Ionicons name="checkmark-done" size={14} color={colors.goldText} />
      <Text style={styles.markAllText} numberOfLines={1}>
        {t('inbox.markAllRead')}
      </Text>
    </PressScale>
  );
}

/** M29: a targeted message is marked for its reader; the feed already holds only what he may read. */
export function audienceBadge(post: Pick<Post, 'audience'>): string | null {
  if (post.audience === 'member') return t('posts.forYou');
  if (post.audience === 'persona') return t('posts.forYourCategory');
  return null;
}

/**
 * M349 (owner, 2026-12-10: «اعملهم زي مربعات كده جنب بعض… مربعين كده شيك جنب بعض»): the posts as square tiles, two
 * per row. A row runs from the reading side, so the newest sits at the top right in Arabic; an odd last tile keeps
 * its half of the row. Every tile has the same parts at the same sizes, so a row's two tiles are equal by build.
 */
export function PostsGrid({ posts, stagger = 60 }: { posts: Post[]; stagger?: number }) {
  const rows: Post[][] = [];
  for (let index = 0; index < posts.length; index += 2) rows.push(posts.slice(index, index + 2));
  return (
    <View style={styles.grid}>
      {rows.map((row, at) => (
        <View key={row[0]?.id ?? at} style={styles.gridRow}>
          {row.map((post, column) => (
            <FadeInView key={post.id} delay={entranceDelay(at * 2 + column, stagger)} style={styles.gridCell}>
              <PostTile post={post} />
            </FadeInView>
          ))}
          {row.length === 1 ? <View style={styles.gridCell} /> : null}
        </View>
      ))}
    </View>
  );
}

type TileKind = 'post' | 'event' | 'poll';
const KIND_ICON: Record<TileKind, keyof typeof Ionicons.glyphMap> = { post: 'mail-open-outline', event: 'calendar-outline', poll: 'stats-chart-outline' };
const kindLabel = (kind: TileKind): string => (kind === 'event' ? t('posts.eventBadge') : kind === 'poll' ? t('poll.badge') : t('posts.tile.message'));

/**
 * M349: one post as a square tile — its picture filling a square, the title in two lines at most, the time line.
 * No body text. A PINNED message stays a paper sheet under its golden pin (M85f); the rest keep the dark glass.
 * A post with no picture at all wears the club's own face: gold on dark, the emblem and what the message is.
 */
export function PostTile({ post }: { post: Post }) {
  const router = useRouter();
  const picture = tilePictureOf(post);
  // A picture that would not load (a pasted link that died) gives way to the designed face, never to an empty box.
  const [failed, setFailed] = useState<string | null>(null);
  const shown = picture && failed !== picture ? picture : null;
  const event = eventOf(post);
  const kind: TileKind = event ? 'event' : post.kind === 'poll' ? 'poll' : 'post';
  const targeted = audienceBadge(post);
  // One small mark over the picture: what it is (an event, a poll), else whom it is for. The designed face already says what it is.
  const mark = kind !== 'post' && shown ? { icon: kind === 'event' ? ('calendar' as const) : ('stats-chart' as const), label: kindLabel(kind) } : targeted ? { icon: 'person' as const, label: targeted } : null;
  const video = Boolean(post.youtubeId || post.video?.url);
  const paper = post.pinned;
  // M242: unread until the member opens it — a gold dot and a heavier title.
  const read = useReadPosts();
  const unread = isPostUnread(post, read);
  const label = [unread ? `${t('inbox.unread')}: ${post.title}` : post.title, video ? t('posts.tile.video') : null].filter(Boolean).join(' · ');

  const inside = (
    <>
      <View style={styles.tilePicture}>
        {shown ? (
          <CachedImage source={{ uri: shown }} style={styles.tileImage} resizeMode="cover" onError={() => setFailed(shown)} accessible={false} />
        ) : (
          <View style={styles.tileFace}>
            <Image source={clubEmblem} style={styles.tileEmblem} resizeMode="contain" accessibilityIgnoresInvertColors />
            <View style={styles.tileFaceKind}>
              <Ionicons name={KIND_ICON[kind]} size={14} color={colors.onPhotoGold} />
              <Text style={styles.tileFaceText} numberOfLines={1}>
                {kindLabel(kind)}
              </Text>
            </View>
          </View>
        )}
        {video ? (
          <View style={styles.tilePlayLayer} pointerEvents="none">
            <View style={styles.tilePlay}>
              <Ionicons name="play" size={18} color={colors.onPhotoGold} />
            </View>
          </View>
        ) : null}
        {mark ? (
          <View style={styles.tileMark} pointerEvents="none">
            <Ionicons name={mark.icon} size={11} color={colors.goldInk} />
            <Text style={styles.tileMarkText} numberOfLines={1}>
              {mark.label}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={styles.tileTexts}>
        <View style={styles.titleRow}>
          {unread ? <View style={[styles.unreadDot, paper && styles.unreadDotPaper]} /> : null}
          <Text style={[styles.tileTitle, paper && styles.titlePaper, unread && styles.titleUnread]} numberOfLines={2}>
            {markParagraphs(post.title)}
          </Text>
        </View>
        <View style={styles.metaRow}>
          {event ? (
            <>
              <Ionicons name="calendar-outline" size={13} color={paper ? colors.paperGold : colors.goldLightText} />
              <Text style={[styles.tileWhen, paper && styles.eventWhenPaper]} numberOfLines={1}>
                {formatEventDate(event.date)}
              </Text>
            </>
          ) : post.publishedAt ? (
            <Text style={[styles.time, paper && styles.timePaper]} numberOfLines={1}>
              {formatRelativeTime(post.publishedAt)}
            </Text>
          ) : null}
        </View>
      </View>
    </>
  );

  return (
    <PressScale onPress={() => router.push(`/posts/${post.id}` as Href)} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={label}>
      {paper ? (
        // The golden pin head comes from PaperCard; the sheet lies straight here, so a row's two tiles stay level.
        <PaperCard pinned style={[styles.tile, styles.tilePaper]}>
          {inside}
        </PaperCard>
      ) : (
        <GlassCard radius={radii.xl} style={styles.tile}>
          {inside}
        </GlassCard>
      )}
    </PressScale>
  );
}

const TITLE_LINE = 22;

const styles = themedStyles(() => ({
  block: { gap: spacing.sm },
  // M349: the grid. The top margin leaves room for the golden pin of a pinned tile in the first row.
  grid: { gap: spacing.md, marginTop: spacing.xs },
  gridRow: { flexDirection: 'row', gap: spacing.md },
  gridCell: { flex: 1, minWidth: 0 },
  // One geometry for the paper tile and the glass tile: the same padding, the same picture, the same text block.
  tile: { padding: spacing.sm, paddingTop: spacing.sm, gap: spacing.sm },
  tilePaper: { transform: [] },
  tilePicture: { width: '100%', aspectRatio: 1, borderRadius: radii.md, overflow: 'hidden', backgroundColor: colors.stage },
  tileImage: { width: '100%', height: '100%' },
  // The designed face of a post with no picture — dark in both themes, like the club's own banners.
  tileFace: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    backgroundColor: colors.stage,
    experimental_backgroundImage: gradients.goldWash,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderGold,
  },
  tileEmblem: { width: '46%', aspectRatio: 1 },
  tileFaceKind: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%' },
  tileFaceText: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 18, color: colors.onPhotoGold, flexShrink: 1 },
  tilePlayLayer: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  tilePlay: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.overlay, borderWidth: 1, borderColor: colors.onPhotoGold },
  tileMark: { position: 'absolute', top: 6, start: 6, maxWidth: '88%', flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2, paddingHorizontal: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.gold },
  tileMarkText: { fontFamily: fonts.semiBold, fontSize: 11, lineHeight: 16, color: colors.goldInk, flexShrink: 1 },
  tileTexts: { gap: spacing.xs },
  // Two lines are always reserved, so a one-line title and a two-line title make tiles of the same height.
  tileTitle: { fontFamily: fonts.medium, fontSize: 14, lineHeight: TITLE_LINE, minHeight: TITLE_LINE * 2, flex: 1, color: colors.textPrimary, textAlign: textStart },
  tileWhen: { ...typography.caption, fontFamily: fonts.medium, color: colors.goldLightText, flexShrink: 1 },
  titlePaper: { color: colors.paperInk },
  timePaper: { color: colors.paperMuted },
  eventWhenPaper: { color: colors.paperGold },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs },
  // M242: the unread mark — a lit gold dot before a heavier title (ink-gold on the paper sheet).
  titleUnread: { fontFamily: fonts.bold },
  unreadDot: { width: 8, height: 8, borderRadius: 4, marginTop: (TITLE_LINE - 8) / 2, backgroundColor: colors.goldNeon, boxShadow: shadows.glowGoldFaint },
  unreadDotPaper: { backgroundColor: colors.paperGold, boxShadow: undefined },
  markAllWrap: { alignSelf: 'flex-end' },
  markAll: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2 },
  markAllText: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 19, color: colors.goldText },
  // The time line keeps its height even when empty, for the same reason as the title.
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: typography.caption.lineHeight },
  time: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
}));
