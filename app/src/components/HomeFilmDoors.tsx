import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { Fragment, type ComponentProps, type ReactElement } from 'react';
import { View } from 'react-native';

import type { HomeFilmDoor, PortalKey } from '@/api/content';
import { doorPhotos, useAppImages } from '@/api/images';
import { GlassCard } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { DoorNote, Picture, Tile, TileButton, type Door } from '@/components/HomeDoorTiles';
import { t } from '@/i18n';
import { themedStyles } from '@/theme/styles';
import { radii, spacing } from '@/theme/tokens';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

/** The wide picture spans the page: ask for a picture wide enough for a phone at 3x. */
const WIDE_PHOTO_WIDTH = 1080;

const ICONS: Record<HomeFilmDoor['key'], IoniconName> = {
  'success-partners': 'ribbon',
  'projects-bank': 'briefcase',
  'app-publish': 'phone-portrait',
};

/**
 * M365-20: the doors an OLDER server does not send yet (`personas.<p>.filmDoors` missing) — the same layout the
 * server serves (server/src/content/filmDoors.ts). A persona with an empty list from the server shows none.
 */
export function defaultFilmDoors(persona: PortalKey | 'guest'): HomeFilmDoor[] {
  const partners = t('home.filmDoorPartners');
  const bank = t('tabs.projects');
  switch (persona) {
    case 'entrepreneur':
      return [
        { key: 'success-partners', look: 'gold', title: partners, route: '/service/success-partners', slot: null },
        { key: 'app-publish', look: 'gold', title: t('home.appPublish'), route: '/service/app-publish', slot: null },
      ];
    case 'neutral':
      return [
        { key: 'success-partners', look: 'tile', title: partners, route: '/service/success-partners', slot: 'home.door.partners' },
        { key: 'projects-bank', look: 'tile', title: bank, route: '/projects', slot: 'home.door.bank' },
      ];
    case 'investor':
      return [{ key: 'projects-bank', look: 'wide', title: bank, route: '/projects', slot: 'home.door.investor-bank' }];
    default:
      return [];
  }
}

/**
 * M365-20 (owner, 2026-12-17): what stands right under the persona film —
 * - the entrepreneur: the gold «شركاء النجاح» card and its «انشر تطبيقك» door (moved up from the services block,
 *   drawn by the home itself through `renderGold`, and no longer repeated there);
 * - the neutral: two picture tiles side by side, «شركاء النجاح» and «بنك المشاريع», each with its own button;
 * - the investor: one wide picture with a «بنك المشاريع» button.
 * The pictures are the dashboard slots `home.door.*` (with their English twins, served in `GET /api/images`);
 * an empty slot keeps its door on the golden emblem (HomeDoorTiles' Picture).
 *
 * Each look is its own keyed row, so a door list that changes (an account adopted at launch, a server edit)
 * mounts fresh rows instead of morphing one view into another (memory: fabric-view-morph-crash).
 */
export function HomeFilmDoors({ doors, renderGold }: { doors: HomeFilmDoor[]; renderGold: (door: HomeFilmDoor) => ReactElement | null }) {
  const router = useRouter();
  const data = useAppImages().data;
  const images = data?.images;
  if (!doors.length) return null;
  const gold = doors.filter((door) => door.look === 'gold');
  const tiles = doors.filter((door) => door.look === 'tile');
  const wide = doors.filter((door) => door.look === 'wide');
  // 2026-12-18 (owner): a tile turns through all its pictures while the home is open (5.5 s, the next tile 0.5 s
  // slower so the two never flip together), and the Success Partners tile says it is where a project is uploaded.
  const asDoor = (door: HomeFilmDoor, index = 0): Door => {
    const { photos, start } = doorPhotos(data, door.slot);
    return {
      title: door.title,
      photo: door.slot ? images?.[door.slot] : undefined,
      icon: ICONS[door.key] ?? 'grid',
      route: door.route as Href,
      photos: door.look === 'tile' ? photos : undefined,
      start,
      holdMs: 5500 + index * 500,
      ...doorNote(door),
    };
  };
  const open = (door: HomeFilmDoor) => () => router.push(door.route as Href);
  return (
    <FadeInView delay={150}>
      {gold.length ? (
        <View key="gold" style={styles.list}>
          {gold.map((door) => (
            <Fragment key={door.key}>{renderGold(door)}</Fragment>
          ))}
        </View>
      ) : null}
      {tiles.length ? (
        <View key="tiles" style={styles.pair}>
          {tiles.map((door, index) => (
            <Tile key={door.key} door={asDoor(door, index)} onPress={open(door)} />
          ))}
        </View>
      ) : null}
      {wide.map((door) => (
        <WideDoor key={`wide-${door.key}`} door={asDoor(door)} onPress={open(door)} />
      ))}
    </FadeInView>
  );
}

/**
 * 2026-12-18 (owner): the ribbon on a picture door — «ارفع مشروعك من هنا» on the Success Partners tile and
 * («وعند بنك المشاريع حط ريبون برده») «فرص الشراكة المتاحة» on every Projects Bank picture (tile and wide).
 */
function doorNote(door: HomeFilmDoor): Pick<Door, 'note' | 'noteIcon'> {
  if (door.look === 'gold') return {};
  if (door.key === 'success-partners') return { note: t('home.filmDoorUpload'), noteIcon: 'cloud-upload-outline' };
  if (door.key === 'projects-bank') return { note: t('home.filmDoorBankNote'), noteIcon: 'briefcase-outline' };
  return {};
}

/** One wide picture with its button under it — the whole card is the button. */
function WideDoor({ door, onPress }: { door: Door; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={door.title} wrapStyle={styles.wideWrap}>
      <GlassCard golden radius={radii.xl}>
        <View style={styles.wide}>
          <Picture door={door} iconSize={30} width={WIDE_PHOTO_WIDTH} />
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
  list: { gap: spacing.sm, marginTop: spacing.sm },
  pair: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  wideWrap: { marginTop: spacing.sm },
  // Wide like the home's banners: sixteen across, nine tall.
  wide: { width: '100%', aspectRatio: 16 / 9, overflow: 'hidden' },
  foot: { padding: spacing.sm },
}));
