import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { View } from 'react-native';

import { PressScale } from '@/components/motion';
import { t } from '@/i18n';
import { themedStyles } from '@/theme/styles';
import { colors, gradients, radii, shadows, spacing } from '@/theme/tokens';

/**
 * M302: the home's door to the search (`/search`). The owner's rule stands — the home opens with the logo and the
 * hero and NOTHING sits above them — so this is a small round icon INSIDE the hero, in its corner, level with the
 * emblem: it takes no row of its own and pushes nothing down. It must be rendered inside the hero's view.
 */
export function HomeSearchButton() {
  const router = useRouter();
  return (
    <View style={styles.corner}>
      <PressScale onPress={() => router.push('/search' as Href)} accessibilityRole="button" accessibilityLabel={t('search.open')}>
        <View style={styles.button}>
          <Ionicons name="search" size={20} color={colors.goldLightText} />
        </View>
      </PressScale>
    </View>
  );
}

const styles = themedStyles(() => ({
  // `end` follows the reading direction: the far corner from where the lines begin, in Arabic and in English.
  corner: { position: 'absolute', top: spacing.xs, end: 0, zIndex: 2 },
  button: {
    width: 44,
    height: 44,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    // M363: a small glass button — the cards' sheen and lit top edge, a golden rim.
    backgroundColor: colors.surface,
    experimental_backgroundImage: `${gradients.sheen}, ${gradients.surface}`,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    boxShadow: shadows.card,
  },
}));
