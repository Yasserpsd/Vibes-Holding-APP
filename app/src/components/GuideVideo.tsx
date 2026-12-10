import Ionicons from '@expo/vector-icons/Ionicons';
import { Text, View } from 'react-native';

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
 */
export function GuideVideo({ video, title, note }: { video: string; title: string; note: string }) {
  const url = `https://www.youtube.com/watch?v=${video}`;
  if (!youtubeIdOf(url)) return null;
  return (
    <View style={styles.wrap}>
      <YouTubeEmbed url={url} title={title} />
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
