import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { EmbedError, useInlinePlayback, YouTubeEmbed } from '@/components/YouTubeEmbed';
import { t } from '@/i18n';
import { sized } from '@/lib/imageUrl';
import { loadVideo, youtubeIdOf } from '@/lib/player';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

type VideoModule = NonNullable<ReturnType<typeof loadVideo>>;

/**
 * M292 (owner, 2026-11-29: «اتاكد اني لما اشغل فيديو افضل في نفس الصفحة مرحش صفحة تانية لان في اخر رسالة وصلت من
 * الإدارة الفيديو بيروح صفحة تانية عشان يشتغل»): any video plays where it sits. A YouTube address is the inline embed
 * the home already uses (owner's rule of 2026-11-15); an uploaded file plays in the same box with the system's own
 * controls (scrubber, fullscreen). Both share the one playback slot of `useInlinePlayback`, so a second video stops
 * the first and the sound ends when the page is covered or the app leaves the screen.
 */
export function InlineVideo({ url, poster, title }: { url: string; poster?: string | null; title: string }) {
  if (youtubeIdOf(url)) return <YouTubeEmbed url={url} title={title} />;
  return <InlineFile url={url} poster={poster ?? null} title={title} />;
}

function InlineFile({ url, poster, title }: { url: string; poster: string | null; title: string }) {
  // A binary without expo-video (built before M19) shows the update note on the poster instead of a dead button.
  const video = useMemo(() => loadVideo(), []);
  const { playing, start } = useInlinePlayback();
  const [attempt, setAttempt] = useState(0);

  if (playing && video) {
    return (
      <View style={styles.box}>
        <FilePlayer key={attempt} module={video} url={url} onRetry={() => setAttempt((count) => count + 1)} />
      </View>
    );
  }
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} style={styles.box} onPress={() => (video ? start() : undefined)}>
      {poster ? <CachedImage source={{ uri: sized(poster, 720) }} style={StyleSheet.absoluteFill} resizeMode="contain" /> : null}
      <View style={styles.scrim} />
      {video ? (
        <View style={styles.playBadge}>
          <Ionicons name="play" size={30} color={colors.goldInk} />
        </View>
      ) : (
        <Text style={styles.unavailable}>{t('watch.unavailable')}</Text>
      )}
    </Pressable>
  );
}

/** Mounted only while this video holds the playback slot, so leaving the page releases the native player. */
function FilePlayer({ module: video, url, onRetry }: { module: VideoModule; url: string; onRetry: () => void }) {
  const player = video.useVideoPlayer(url, (instance) => {
    instance.play();
  });
  const [failed, setFailed] = useState(false);
  // An expired signed link, a dead file or no network ends in 'error': say so instead of a silent black box.
  useEffect(() => {
    const sub = player.addListener('statusChange', ({ status }) => setFailed(status === 'error'));
    return () => sub.remove();
  }, [player]);
  const VideoView = video.VideoView;
  return failed ? <EmbedError onRetry={onRetry} /> : <VideoView style={StyleSheet.absoluteFill} player={player} contentFit="contain" nativeControls />;
}

const styles = themedStyles(() => ({
  box: {
    width: '100%',
    aspectRatio: 16 / 9,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.black,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.overlay },
  playBadge: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.gold,
    // The play triangle reads centred when nudged a little forward.
    paddingStart: 4,
  },
  unavailable: { ...typography.caption, color: colors.textSecondary, textAlign: 'center', padding: spacing.md },
}));
