import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { eventOf, pollsApi, usePost, type Poll, type PostEvent } from '@/api/posts';
import { useAuth } from '@/auth/AuthProvider';
import { useAdvisorScreen, useAskAdvisorClearance } from '@/components/advisor/AskAdvisor';
import { AppButton } from '@/components/AppButton';
import { InlineVideo } from '@/components/InlineVideo';
import { GlassCard, GoldHairline } from '@/components/lux';
import { entranceDelay, FadeInView, GrowBar, PopIn, PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { PaperCard } from '@/components/paper';
import { audienceBadge } from '@/components/PostsBlock';
import { PostShareRow } from '@/components/PostShareRow';
import { StateView } from '@/components/StateView';
import { StructuredText } from '@/components/StructuredText';
import { t } from '@/i18n';
import { markParagraphs, textStart } from '@/i18n/direction';
import { formatEventDate, formatHijriDate, formatRelativeTime } from '@/lib/format';
import { sized } from '@/lib/imageUrl';
import { openLink } from '@/lib/openLink';
import { markPostRead } from '@/lib/readPosts';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, shadows, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

/** One «رسائل الإدارة» post or event: text, the event's date and place, images, a YouTube or uploaded video and link buttons, all opened in-app. */
export default function PostScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = usePost(id);
  const router = useRouter();
  const post = query.data?.post;
  // M288: «غير موجود» answered before the server confirmed this session (a launch from a notification, a session
  // restored mid-request) is asked once more by itself when the session stands — nobody has to restart the app.
  const { confirmed } = useAuth();
  const failed = query.isError;
  const refetch = query.refetch;
  const [askedAgain, setAskedAgain] = useState(false);
  useEffect(() => {
    if (!confirmed || !failed || askedAgain) return;
    const timer = setTimeout(() => {
      setAskedAgain(true);
      void refetch();
    }, 0);
    return () => clearTimeout(timer);
  }, [confirmed, failed, askedAgain, refetch]);
  const event = post ? eventOf(post) : null;
  // The floating «اسأل المستشار» button carries this post (or event) as the context.
  useAdvisorScreen(post ? { type: 'post', id: post.id, title: post.title, event: Boolean(event) } : null);
  // Keeps the last link button clear of that floating button.
  const clearance = useAskAdvisorClearance();
  // M242: a management message is read the moment it is on screen — the inbox light, the home strip and its dot go out.
  const openedId = post?.id;
  useEffect(() => {
    if (openedId) markPostRead(openedId);
  }, [openedId]);

  const isPoll = post?.kind === 'poll';
  const hasMedia = Boolean(post && (post.cover || post.youtubeId || post.video?.url || post.images.length));
  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: event ? t('posts.event') : isPoll ? t('poll.badge') : t('nav.post') }} />
      {!post ? (
        <StateView
          loading={query.isPending || query.isFetching}
          error={query.error}
          onRetry={() => query.refetch()}
          // M288: a message that does not open is never a dead end — the inbox holds every message this account may read.
          action={{ label: t('posts.openInbox'), icon: 'mail-outline', onPress: () => router.replace('/news') }}
        />
      ) : (
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: clearance }]}>
          {post.cover ? (
            <FadeInView delay={entranceDelay(0)}>
              <CachedImage source={{ uri: sized(post.cover, 720) }} style={styles.cover} resizeMode="cover" accessibilityLabel={post.title} />
            </FadeInView>
          ) : null}
          {/* M311 (owner, 2026-12-01: «اول حاجه تظهر الصورة فوق… الصورة او الفيديو اول شئ»): the message's pictures and
              videos come first, above the letter; the link buttons stay at the end. */}
          {post.youtubeId ? (
            <FadeInView delay={entranceDelay(0)}>
              <InlineVideo url={`https://www.youtube.com/watch?v=${post.youtubeId}`} title={post.title} />
            </FadeInView>
          ) : null}
          {/* M19: the uploaded video plays in expo-video. M292 (owner, 2026-11-29): both videos play HERE, in the message. */}
          {post.video?.url ? (
            <FadeInView delay={entranceDelay(0)}>
              <InlineVideo url={post.video.url} poster={post.video.poster || null} title={post.title} />
            </FadeInView>
          ) : null}
          {(post.cover ? post.images.slice(1) : post.images).map((uri, index) => (
            <FadeInView key={`${index}:${uri}`} delay={entranceDelay(1 + index)}>
              <CachedImage source={{ uri: sized(uri, 400) }} style={styles.image} resizeMode="contain" accessibilityLabel={post.title} />
            </FadeInView>
          ))}
          {/* M366 (owner, 2026-12-18): LinkedIn, X, WhatsApp, «نسخ» — right under the picture; a message without
              pictures or video carries the row under its letter instead. Hidden for «لك خصيصًا» and polls. */}
          {hasMedia ? (
            <FadeInView delay={entranceDelay(1)}>
              <PostShareRow post={post} />
            </FadeInView>
          ) : null}
          <View style={styles.meta}>
            <PopIn style={styles.badge}>
              <Ionicons name={event ? 'calendar' : isPoll ? 'stats-chart' : 'megaphone-outline'} size={14} color={colors.goldInk} />
              <Text style={styles.badgeText}>{event ? t('posts.event') : isPoll ? t('poll.badge') : t('inbox.kind.post')}</Text>
            </PopIn>
            {audienceBadge(post) ? (
              <PopIn delay={80} style={styles.badge}>
                <Ionicons name="person" size={14} color={colors.goldInk} />
                <Text style={styles.badgeText}>{audienceBadge(post)}</Text>
              </PopIn>
            ) : null}
            {post.publishedAt ? <Text style={styles.time}>{formatRelativeTime(post.publishedAt)}</Text> : null}
          </View>
          {/* M176 (owner: «رسائل الإدارة توصل وراها خلفية بيضاء ومرتبة ومنسقة»): the message reads as a letter on a white
              sheet — the title in ink, a golden rule, then the body as tidy blocks (sub-headings, bullets, figures in gold). */}
          <FadeInView delay={entranceDelay(1)}>
            <PaperCard style={styles.letter}>
              <Text style={styles.letterTitle}>{markParagraphs(post.title)}</Text>
              <GoldHairline style={styles.letterRule} />
              {post.body ? <StructuredText text={post.body} variant="paper" /> : null}
              {!event && !isPoll ? <Text style={styles.letterSign}>{t('posts.signature')}</Text> : null}
            </PaperCard>
          </FadeInView>
          {!hasMedia ? (
            <FadeInView delay={entranceDelay(2)}>
              <PostShareRow post={post} />
            </FadeInView>
          ) : null}
          {event ? (
            <FadeInView delay={entranceDelay(2)}>
              <EventCard event={event} />
            </FadeInView>
          ) : null}
          {post.kind === 'poll' && post.poll ? (
            <FadeInView delay={entranceDelay(4)}>
              <PollCard postId={post.id} initial={post.poll} />
            </FadeInView>
          ) : null}
          {post.links.map((link, index) => (
            <FadeInView key={`${link.label}:${link.url}`} delay={entranceDelay(7 + index)}>
              <AppButton label={link.label} variant="outline" icon="open-outline" onPress={() => void openLink(link.url)} />
            </FadeInView>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

/**
 * M31: the poll — a member marks his choice, then confirms it, and the vote is FINAL (the owner's
 * rule: «لو اخترت اختيار مينفعش اغيره»). Counts and bars appear once the server sends them: after
 * the member's vote, or after closing, and only when the poll shows its results.
 */
function PollCard({ postId, initial }: { postId: string; initial: Poll }) {
  const { me } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [poll, setPoll] = useState(initial);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Owner, 2026-11-30: the member reads each option's share only, never how many voted.
  const showCounts = poll.options.some((option) => typeof option.percent === 'number');
  // Choosing is open only before the member's one final vote and before the close.
  const canChoose = Boolean(me) && !poll.closed && poll.myVote === null;

  const confirm = async () => {
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await pollsApi.vote(postId, selected);
      setPoll(result.poll);
      setSelected(null);
      // The list card shows the voted state too.
      await queryClient.invalidateQueries({ queryKey: ['posts'] });
      queryClient.setQueryData(['post', postId], (current: { post: { poll?: Poll | null } } | undefined) => (current ? { post: { ...current.post, poll: result.poll } } : current));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.poll}>
      {poll.options.map((option, index) => {
        const mine = option.id === poll.myVote;
        const picked = canChoose && option.id === selected;
        const share = showCounts ? (option.percent ?? 0) / 100 : 0;
        return (
          <PressScale
            key={option.id}
            disabled={!canChoose}
            onPress={() => setSelected(option.id)}
            accessibilityLabel={option.label}
            accessibilityState={{ selected: mine || picked, disabled: !canChoose }}
            glow={canChoose}
            glowRadius={radii.lg}
            style={[styles.option, (mine || picked) && styles.optionMine]}
          >
            <View style={styles.optionRow}>
              {mine ? (
                <PopIn>
                  <Ionicons name="checkmark-circle" size={20} color={colors.gold} />
                </PopIn>
              ) : (
                <Ionicons name={picked ? 'radio-button-on' : poll.closed ? 'remove-circle-outline' : 'ellipse-outline'} size={20} color={picked ? colors.gold : colors.textMuted} />
              )}
              <Text style={[styles.optionLabel, (mine || picked) && styles.optionLabelMine]}>{markParagraphs(option.label)}</Text>
              {showCounts ? <Text style={styles.optionVotes}>{`${Math.round(share * 100)}%`}</Text> : null}
            </View>
            {showCounts ? (
              <View style={styles.optionBar}>
                <GrowBar percent={share * 100} height={6} delay={entranceDelay(index)} />
              </View>
            ) : null}
          </PressScale>
        );
      })}

      {canChoose && selected ? (
        <FadeInView offset={8} duration={260}>
          <AppButton label={busy ? t('poll.confirming') : t('poll.confirm')} icon="checkmark-circle-outline" loading={busy} onPress={() => void confirm()} />
        </FadeInView>
      ) : null}
      {!me ? (
        <>
          <Notice tone="warning" text={t('poll.signIn')} />
          <AppButton label={t('card.signIn')} icon="log-in-outline" onPress={() => router.push('/auth/login')} />
        </>
      ) : null}
      {error ? <Notice tone="warning" text={error} support /> : null}

      <Text style={styles.pollMeta}>
        {[
          canChoose ? t('poll.finalHint') : null,
          me && poll.myVote !== null ? t('poll.votedFinal') : null,
          me && poll.myVote !== null && !showCounts ? t('poll.votedHidden') : null,
          poll.closed ? t('poll.closed') : poll.closesAt ? t('poll.closesAt', { date: formatEventDate(poll.closesAt) }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </View>
  );
}

/** When and where the event happens, and the link for attending online (opened in-app). */
function EventCard({ event }: { event: PostEvent }) {
  const onlineUrl = event.onlineUrl;
  return (
    <GlassCard golden style={styles.event}>
      <View style={styles.eventRow}>
        <Ionicons name="calendar-outline" size={20} color={colors.gold} />
        <View style={styles.eventTexts}>
          <Text style={styles.eventLabel}>{t('posts.when')}</Text>
          <Text style={styles.eventValue}>{formatEventDate(event.date)}</Text>
          {/* M365-13 */}
          <Text style={styles.eventLabel}>{formatHijriDate(event.date)}</Text>
        </View>
      </View>
      {event.place ? (
        <View style={[styles.eventRow, styles.eventRowBorder]}>
          <Ionicons name="location-outline" size={20} color={colors.gold} />
          <View style={styles.eventTexts}>
            <Text style={styles.eventLabel}>{t('posts.where')}</Text>
            <Text style={styles.eventValue}>{markParagraphs(event.place)}</Text>
          </View>
        </View>
      ) : null}
      {onlineUrl ? <AppButton label={t('posts.onlineLink')} icon="videocam-outline" onPress={() => void openLink(onlineUrl)} /> : null}
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  screen: { flex: 1, backgroundColor: colors.black },
  content: { padding: spacing.md, gap: spacing.md },
  meta: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  // Padding sits on a View: Android measures a padded Text too narrow and truncates it.
  badge: {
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
  badgeText: { fontFamily: fonts.semiBold, fontSize: 12, lineHeight: 16, color: colors.goldInk },
  time: { ...typography.caption, color: colors.textMuted },
  // M176: the admin message as a white letter.
  letter: { backgroundColor: colors.paperCard, gap: spacing.sm, padding: spacing.lg },
  letterTitle: { ...typography.title, fontSize: 22, lineHeight: 36, color: colors.paperInk, textAlign: textStart },
  letterRule: { width: 64, alignSelf: 'flex-start', marginVertical: spacing.xs },
  letterSign: { fontFamily: fonts.semiBold, fontSize: 14, lineHeight: 22, color: colors.paperGold, textAlign: textStart, marginTop: spacing.sm },
  poll: { gap: spacing.sm },
  option: {
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    experimental_backgroundImage: gradients.surface,
    overflow: 'hidden',
  },
  optionMine: { borderColor: colors.borderGold, boxShadow: shadows.glowGoldFaint },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm + 2, paddingHorizontal: spacing.md },
  optionBar: { paddingHorizontal: spacing.md, paddingBottom: spacing.sm + 2 },
  optionLabel: { ...typography.body, flex: 1, color: colors.textPrimary, textAlign: textStart },
  optionLabelMine: { fontFamily: fonts.semiBold, color: colors.goldLightText },
  optionVotes: { fontFamily: fonts.semiBold, fontSize: 13, lineHeight: 20, color: colors.goldLightText, writingDirection: 'ltr' },
  pollMeta: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  event: { gap: spacing.md, padding: spacing.md },
  eventRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  eventRowBorder: { paddingTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.borderGoldSoft },
  eventTexts: { flex: 1 },
  eventLabel: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  eventValue: { ...typography.body, fontFamily: fonts.medium, color: colors.textPrimary, textAlign: textStart },
  // `contain`: a flyer or a logo keeps its text; the box colour fills the sides.
  cover: { width: '100%', aspectRatio: 16 / 9, borderRadius: radii.lg, backgroundColor: colors.surfaceElevated },
  image: { width: '100%', height: 240, borderRadius: radii.lg, backgroundColor: colors.surfaceElevated },
  video: { borderRadius: radii.lg, overflow: 'hidden', backgroundColor: colors.surfaceElevated },
  videoImage: { width: '100%', height: 200 },
  play: {
    position: 'absolute',
    alignSelf: 'center',
    top: 72,
    width: 56,
    height: 56,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.gold,
    experimental_backgroundImage: gradients.gold,
    boxShadow: shadows.glowGold,
  },
}));
