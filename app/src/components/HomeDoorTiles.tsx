import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import type { ComponentProps } from 'react';
import { Text, View } from 'react-native';

import { useAppImages } from '@/api/images';
import { FadingPhotos } from '@/components/FadingPhotos';
import { EmblemWatermark, GlassCard, GoldGradient } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { t } from '@/i18n';
import { chevronForward } from '@/i18n/direction';
import { sized } from '@/lib/imageUrl';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, spacing } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

type IoniconName = ComponentProps<typeof Ionicons>['name'];
/** M365-20: shared with HomeFilmDoors (the doors under the persona film). */
export type Door = {
  title: string;
  photo?: string;
  icon: IoniconName;
  route: Href;
  /** 2026-12-18: every picture the tile cross-fades through while the home is open, opening at `start`. */
  photos?: string[];
  start?: number;
  /** Seconds-apart swaps, so two tiles side by side never flip together. */
  holdMs?: number;
  /** 2026-12-18 (owner): a ribbon over the picture telling what the tile is for («ارفع مشروعك من هنا»), with its icon. */
  note?: string;
  noteIcon?: IoniconName;
};

/** The picture a tile asks for: wide enough for half a phone at 3x. */
const PHOTO_WIDTH = 360;

/**
 * M308 (owner, 2026-11-30: «خليه بديزين حلو كده صورة وتحت بوتون و نفس فكرة في لقاء مع المؤسس تظهر صورته… والاثنين
 * يكونوا جنب بعض اتنين بوتون دول»): the home's two doors as picture tiles side by side — «لقاء مع المؤسس» with his
 * portrait and «دليل الأعضاء» — each a picture with its button under it. They replace the two plain rows of M291
 * and M295.
 *
 * The same request: «دليل الأعضاء… خليه فقط للأعضاء المشتركين» — the directory itself stays the annual members'.
 * M329 (owner, 2026-12-03: «دليل الأعضاء يظهر لغير المشترك زي ما العضو شايفه بالظبط… بس ما يفتحلوش الأعضاء»): the
 * HOME is now the same for everyone — a guest and an account without a membership see the two tiles too. What the
 * directory's tile opens for them is the locked page (components/directory/LockedDirectory.tsx): the page's shape
 * under a blur, no member in it (the server sends them none), and the way to subscribe.
 *
 * The pictures are the dashboard's photo slots `home.tile.founder` and `home.tile.directory` (server-driven, like
 * every picture since M270). While a slot is empty the tile stands on the club emblem and its own icon.
 */
export function HomeDoorTiles() {
  const router = useRouter();
  const images = useAppImages().data?.images;

  const founder: Door = { title: t('founder.title'), photo: images?.['home.tile.founder'], icon: 'person', route: '/founder' as Href };
  const directory: Door = { title: t('directory.title'), photo: images?.['home.tile.directory'], icon: 'people', route: '/directory' as Href };
  const open = (door: Door) => () => router.push(door.route);

  return (
    <FadeInView delay={160}>
      <View style={styles.pair}>
        <Tile door={founder} onPress={open(founder)} />
        <Tile door={directory} onPress={open(directory)} />
      </View>
    </FadeInView>
  );
}

/** The picture, or the tile's own look while the dashboard slot is empty. */
export function Picture({ door, iconSize, width = PHOTO_WIDTH }: { door: Door; iconSize: number; /** M365-20: the wide door asks for a wider picture. */ width?: number }) {
  // Keyed apart: the picture can arrive after the first draw (see MembershipBenefitsBlock).
  // Several pictures: one slow cross-fade every few seconds (one timer, native-driver fades — light on the home).
  if (door.photos && door.photos.length > 1) {
    return (
      <View key="photos" style={styles.fill}>
        <FadingPhotos urls={door.photos} points={width} start={door.start} holdMs={door.holdMs} />
        <View style={[styles.fill, styles.scrim]} />
      </View>
    );
  }
  return door.photo ? (
    <View key="photo" style={styles.fill}>
      <CachedImage source={{ uri: sized(door.photo, width) }} style={styles.fill} resizeMode="cover" resizeMethod="resize" accessibilityIgnoresInvertColors />
      <View style={[styles.fill, styles.scrim]} />
    </View>
  ) : (
    <View key="empty" style={[styles.fill, styles.empty]}>
      <EmblemWatermark size={150} opacity={0.09} style={styles.emblem} />
      <GoldGradient style={[styles.emptyIcon, { width: iconSize * 2, height: iconSize * 2 }]}>
        <Ionicons name={door.icon} size={iconSize} color={colors.goldInk} />
      </GoldGradient>
    </View>
  );
}

/** The tile's button: drawn, not pressed on its own — the whole tile is the button. */
export function TileButton({ title }: { title: string }) {
  return (
    <GoldGradient style={styles.button}>
      <Text style={styles.buttonText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
        {title}
      </Text>
      <Ionicons name={chevronForward()} size={16} color={colors.goldInk} />
    </GoldGradient>
  );
}

/** The ribbon on the picture's foot (nothing when the door has no note). Shared with the wide door (HomeFilmDoors). */
export function DoorNote({ door }: { door: Door }) {
  if (!door.note) return null;
  return (
    <View style={styles.note}>
      <Ionicons name={door.noteIcon ?? 'information-circle-outline'} size={15} color={colors.onPhotoGold} />
      <Text style={styles.noteText} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.85}>
        {door.note}
      </Text>
    </View>
  );
}

export function Tile({ door, onPress }: { door: Door; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={door.title} wrapStyle={styles.cell}>
      <GlassCard golden radius={radii.xl}>
        <View style={styles.portrait}>
          <Picture door={door} iconSize={30} />
          <DoorNote door={door} />
        </View>
        <View style={styles.foot}>
          <TileButton title={door.title} />
        </View>
      </GlassCard>
    </PressScale>
  );
}

const styles = themedStyles(() => ({
  pair: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  cell: { flex: 1 },
  // Upright, so a portrait keeps its face: four wide, five tall.
  portrait: { width: '100%', aspectRatio: 4 / 5, backgroundColor: colors.surfaceElevated },
  fill: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 },
  // A whisper of the photo scrim at the foot, so the picture settles into the button under it.
  scrim: { experimental_backgroundImage: gradients.scrim, opacity: 0.35 },
  empty: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceElevated, overflow: 'hidden' },
  emblem: { top: undefined, bottom: -34, end: -34 },
  emptyIcon: { borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  foot: { padding: spacing.sm },
  // The tile's note sits on the picture's foot: a dark glass pill, readable on any photograph, in both themes.
  note: {
    position: 'absolute',
    start: spacing.xs,
    end: spacing.xs,
    bottom: spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 5,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: 'rgba(5, 5, 6, 0.66)',
  },
  noteText: { flexShrink: 1, fontFamily: fonts.bold, fontSize: 12, lineHeight: 19, color: colors.onPhoto, textAlign: 'center' },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 42, paddingHorizontal: spacing.sm, borderRadius: radii.pill, overflow: 'hidden' },
  buttonText: { flexShrink: 1, fontFamily: fonts.bold, fontSize: 14, lineHeight: 22, color: colors.goldInk, textAlign: 'center' },
}));
