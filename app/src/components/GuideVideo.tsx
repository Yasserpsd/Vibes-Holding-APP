import Ionicons from '@expo/vector-icons/Ionicons';
import { Text, View } from 'react-native';

import { InlineVideo } from '@/components/InlineVideo';
import { YouTubeEmbed } from '@/components/YouTubeEmbed';
import { textStart } from '@/i18n/direction';
import { youtubeIdOf } from '@/lib/player';
import { themedStyles } from '@/theme/styles';
import { colors, spacing, typography } from '@/theme/tokens';

/**
 * M348 (owner, 2026-12-10: «خليه يشوف الفيديو ده… بدل الصورة وان فيديو استرشادي يفهمك كل شئ… للكل سواء عضو او غير
 * عضو»): a page's guide video in its top picture's place, with one line that says what it is. The id comes from the
 * server (a form's `video`, the affiliate programme's `guideVideo`); the video plays inside the page (YouTubeEmbed),
 * never on another screen. Nothing is drawn for a value that is not a YouTube id.
 * M364c (owner, 2026-12-15: «ارفع علي سيرفر مش يوتيوب و حط الصورة»): a club film (`film`, a Bunny stream through the
 * server) plays in place instead, under the owner's cover (`poster`).
 */
export function GuideVideo({ video, film, poster, title, note }: { video: string; film?: string | null; poster?: string | null; title: string; note: string }) {
  const url = `https://www.youtube.com/watch?v=${video}`;
  if (!film && !youtubeIdOf(url)) return null;
  return (
    <View style={styles.wrap}>
      {film ? <InlineVideo url={film} poster={poster ?? null} title={title} /> : <YouTubeEmbed url={url} title={title} />}
      <View style={styles.noteRow}>
        <Ionicons name="play-circle-outline" size={18} color={colors.gold} />
        <Text style={styles.note}>{note}</Text>
      </View>
    </View>
  );
}

const styles = themedStyles(() => ({
  wrap: { gap: spacing.sm },
  noteRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs },
  note: { ...typography.caption, flex: 1, color: colors.textSecondary, textAlign: textStart, lineHeight: 20 },
}));
