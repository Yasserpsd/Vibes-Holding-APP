import Ionicons from '@expo/vector-icons/Ionicons';
import { View, type DimensionValue } from 'react-native';

import { withAlpha } from '@/components/AuthPhotos';
import { LockedNotice } from '@/components/LockedNotice';
import { GlassCard } from '@/components/lux';
import { FadeInView } from '@/components/motion';
import { t } from '@/i18n';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

/** One row of the grid above the notice — so the notice and its button are in sight when the page opens (seen on
 * the emulator: under two rows nobody was told why the page is blurred) — and two more rows under it, the last
 * one fainter, so the page trails off (by its own opacity: a colour laid over it showed its edge in the light). */
const ROW = 2;
/** The library faces are 128-pixel copies: at this radius a face is a soft patch of colour, on both systems. */
const BLUR = 12;
/** The four category chips of the member's page, as plain pills of about their widths. */
const CHIPS = [54, 84, 96, 70];

/**
 * M329 (owner, 2026-12-03: «لما يدخل يشوف صفحة الدليل كلها مطموسة… ما يعرفش يشوف ولا عضو، وتحتها مكتوب ان الخدمة دي
 * للأعضاء أصحاب العضوية السنوية فقط، و call to action مباشر ياخده يشترك»): what the directory shows a guest or an
 * account without the annual membership — the member's page as a shape, and the way in.
 *
 * Nothing here is a member: the server sends these accounts none (m329.directory-preview.test.ts). The pictures are
 * the server's fixed pick of library faces under a heavy blur, and where the member's page writes (a name, a
 * category, a button, the search) this one draws a bar — there is no text to read, in any language. The whole
 * blurred part takes no touch and is hidden from screen readers; the notice under the first row is the only thing
 * on the page that answers: it opens the app's own subscribe popup (a guest is offered the sign-in first, as on
 * every lock). The page goes on blurred under it and melts into the background.
 */
export function LockedDirectory({ reason, faces }: { reason: 'guest' | 'membership'; faces: string[] }) {
  const guest = reason === 'guest';
  const tiles = (from: number, count: number) => (
    <View style={styles.grid}>
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={styles.cell}>
          <StandIn face={faces.length ? faces[(from + index) % faces.length] : undefined} />
        </View>
      ))}
    </View>
  );
  return (
    <View style={styles.page}>
      <FadeInView offset={10}>
        <View style={styles.veiled} pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View style={styles.top}>
            <View style={styles.button}>
              <Bar width="52%" />
            </View>
            <View style={styles.button}>
              <Bar width="60%" />
            </View>
          </View>
          <View style={styles.input} />
          <View style={styles.chips}>
            {CHIPS.map((width) => (
              <View key={width} style={[styles.chip, { width }]} />
            ))}
          </View>
          {tiles(0, ROW)}
        </View>
      </FadeInView>
      <LockedNotice text={t(guest ? 'directory.locked.guest' : 'directory.locked.notice')} guest={guest} />
      <View style={styles.veiled} pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {tiles(ROW, ROW)}
        <View style={styles.trail}>{tiles(ROW * 2, ROW)}</View>
      </View>
    </View>
  );
}

/** A line of text that is not there. */
function Bar({ width, height = 10 }: { width: DimensionValue; height?: number }) {
  return <View style={[styles.bar, { width, height }]} />;
}

/** One tile of the grid with nobody in it: a blurred library face (or a silhouette), two bars for the two lines. */
function StandIn({ face }: { face: string | undefined }) {
  return (
    <GlassCard radius={radii.lg} style={styles.tile}>
      <View style={styles.photoBox}>
        {face ? (
          <CachedImage key="face" source={{ uri: face }} style={styles.photo} blurRadius={BLUR} resizeMode="cover" accessibilityIgnoresInvertColors />
        ) : (
          <View key="none" style={[styles.photo, styles.silhouette]}>
            <Ionicons name="person" size={56} color={colors.textFaint} />
          </View>
        )}
        <View style={styles.mist} />
      </View>
      <View style={styles.lines}>
        <Bar width="68%" height={11} />
        <Bar width="42%" height={8} />
      </View>
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  page: { gap: spacing.md },
  veiled: { gap: spacing.sm, opacity: 0.9 },
  top: { flexDirection: 'row', gap: spacing.sm },
  button: { flex: 1, height: 40, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGoldSoft, alignItems: 'center', justifyContent: 'center' },
  input: { height: 42, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  chips: { flexDirection: 'row', gap: spacing.xs },
  chip: { height: 28, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.sm },
  cell: { width: '48.5%' },
  tile: { padding: spacing.sm, gap: 4 },
  photoBox: { borderRadius: radii.md, overflow: 'hidden' },
  // A little wider than tall (the member's tile is square): the first row and the notice fit one screen.
  photo: { width: '100%', aspectRatio: 1.14, borderRadius: radii.md, backgroundColor: colors.surfaceElevated },
  silhouette: { alignItems: 'center', justifyContent: 'center' },
  // A thin wash of the page's own colour over the picture: the blur reads as fog, in the dark and in the light.
  mist: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: withAlpha(colors.surface, 0.28) },
  lines: { alignItems: 'center', gap: 6, paddingTop: 6, paddingBottom: 4 },
  bar: { borderRadius: radii.pill, backgroundColor: withAlpha(colors.textMuted, 0.3) },
  trail: { opacity: 0.35 },
}));
