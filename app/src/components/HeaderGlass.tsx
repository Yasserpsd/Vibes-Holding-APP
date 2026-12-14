import { StyleSheet, View } from 'react-native';

import { GlassSheen } from '@/components/lux';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, typography } from '@/theme/tokens';

/**
 * M363 (owner, 2026-12-14: «التصميم… جي من المستقبل»): the header of every pushed page as a sheet of the same glass
 * as the bottom bar — the surface gradient (a touch lighter at the top), the diagonal sheen, and a lit golden
 * filament along its bottom edge where the bar wears it along the top. Both themes read the active palette.
 *
 * The stack draws `headerBackground` in a box of the header's own height (status bar included) at the top of the
 * screen and makes the native header transparent over it, so this view only has to fill its parent.
 */
export function HeaderGlass() {
  return (
    <View style={styles.sheet} pointerEvents="none">
      <GlassSheen />
      <View style={styles.filament} />
    </View>
  );
}

/**
 * The header options that go with it — spread LAST inside the root stack's `detailHeader()`:
 *
 *   const detailHeader = () => ({ headerShown: true, …, ...glassHeader() });
 *
 * A function, never a constant: it reads the palette at render, after loadTheme() (M196).
 * `headerStyle` must be transparent: any other colour paints the native header over the sheet.
 */
export const glassHeader = () => ({
  headerStyle: { backgroundColor: 'transparent' },
  headerBackground: () => <HeaderGlass />,
  headerShadowVisible: false,
  headerTintColor: colors.gold,
  headerTitleStyle: headerGlassTitleStyle(),
});

/** The title on the glass: the app's semi-bold face at the subtitle step, in the page's ink (not gold — the back arrow is the gold). */
export const headerGlassTitleStyle = () => ({ fontFamily: fonts.semiBold, fontSize: typography.subtitle.fontSize, color: colors.textPrimary });

const styles = themedStyles(() => ({
  sheet: {
    flex: 1,
    backgroundColor: colors.surface,
    experimental_backgroundImage: gradients.glass,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderGoldSoft,
    overflow: 'hidden',
  },
  // The lit filament: brightest in the middle, gone before the edges (the same gradient as GoldHairline).
  filament: { position: 'absolute', bottom: 0, left: 0, right: 0, height: 1, experimental_backgroundImage: gradients.hairline },
}));
