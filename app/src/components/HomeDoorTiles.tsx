import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import type { ComponentProps } from 'react';
import { Image, Text, View } from 'react-native';

import { useAppImages } from '@/api/images';
import { useAuth } from '@/auth/AuthProvider';
import { EmblemWatermark, GlassCard, GoldGradient } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { t } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { sized } from '@/lib/imageUrl';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, spacing, typography } from '@/theme/tokens';

type IoniconName = ComponentProps<typeof Ionicons>['name'];
type Door = { title: string; text: string; photo?: string; icon: IoniconName; route: Href };

/** The picture a tile asks for: wide enough for half a phone at 3x, and for the lone tile's side picture. */
const PHOTO_WIDTH = 360;

/**
 * M308 (owner, 2026-11-30: «خليه بديزين حلو كده صورة وتحت بوتون و نفس فكرة في لقاء مع المؤسس تظهر صورته… والاثنين
 * يكونوا جنب بعض اتنين بوتون دول»): the home's two doors as picture tiles side by side — «لقاء مع المؤسس» with his
 * portrait and «دليل الأعضاء» — each a picture with its button under it. They replace the two plain rows of M291
 * and M295.
 *
 * The same request: «دليل الأعضاء… خليه فقط للأعضاء المشتركين». A guest or an account without an active membership
 * gets NO door to the directory, so he sees the founder's tile alone, laid wide (the picture beside the words).
 *
 * The pictures are the dashboard's photo slots `home.tile.founder` and `home.tile.directory` (server-driven, like
 * every picture since M270). While a slot is empty the tile stands on the club emblem and its own icon.
 */
export function HomeDoorTiles() {
  const router = useRouter();
  const { me } = useAuth();
  const images = useAppImages().data?.images;
  const member = me?.membership.status === 'active';

  const founder: Door = { title: t('founder.title'), text: t('founder.cardText'), photo: images?.['home.tile.founder'], icon: 'person', route: '/founder' as Href };
  const directory: Door = { title: t('directory.title'), text: t('directory.homeText'), photo: images?.['home.tile.directory'], icon: 'people', route: '/directory' as Href };
  const open = (door: Door) => () => router.push(door.route);

  return (
    <FadeInView delay={160}>
      {/* Keyed apart: a membership that starts or ends swaps the layout, and morphing one into the other in place
          breaks Android's view mounting (the same care as the photo below). */}
      {member ? (
        <View key="pair" style={styles.pair}>
          <Tile door={founder} onPress={open(founder)} />
          <Tile door={directory} onPress={open(directory)} />
        </View>
      ) : (
        <WideTile key="lone" door={founder} onPress={open(founder)} />
      )}
    </FadeInView>
  );
}

/** The picture, or the tile's own look while the dashboard slot is empty. */
function Picture({ door, iconSize }: { door: Door; iconSize: number }) {
  // Keyed apart: the picture can arrive after the first draw (see MembershipBenefitsBlock).
  return door.photo ? (
    <View key="photo" style={styles.fill}>
      <Image source={{ uri: sized(door.photo, PHOTO_WIDTH) }} style={styles.fill} resizeMode="cover" resizeMethod="resize" accessibilityIgnoresInvertColors />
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
function TileButton({ title }: { title: string }) {
  return (
    <GoldGradient style={styles.button}>
      <Text style={styles.buttonText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
        {title}
      </Text>
      <Ionicons name={chevronForward()} size={16} color={colors.goldInk} />
    </GoldGradient>
  );
}

function Tile({ door, onPress }: { door: Door; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={door.title} wrapStyle={styles.cell}>
      <GlassCard golden radius={radii.xl}>
        <View style={styles.portrait}>
          <Picture door={door} iconSize={30} />
        </View>
        <View style={styles.foot}>
          <TileButton title={door.title} />
        </View>
      </GlassCard>
    </PressScale>
  );
}

function WideTile({ door, onPress }: { door: Door; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={door.title} wrapStyle={styles.lone}>
      <GlassCard golden radius={radii.xl} style={styles.wide}>
        <View style={styles.side}>
          <Picture door={door} iconSize={26} />
        </View>
        <View style={styles.words}>
          <Text style={styles.text} numberOfLines={3}>
            {door.text}
          </Text>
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
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 42, paddingHorizontal: spacing.sm, borderRadius: radii.pill, overflow: 'hidden' },
  buttonText: { flexShrink: 1, fontFamily: fonts.bold, fontSize: 14, lineHeight: 22, color: colors.goldInk, textAlign: 'center' },
  lone: { marginTop: spacing.sm },
  wide: { flexDirection: 'row', alignItems: 'stretch' },
  side: { width: 118, minHeight: 138, backgroundColor: colors.surfaceElevated },
  words: { flex: 1, justifyContent: 'center', gap: spacing.sm, padding: spacing.md },
  text: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
}));
