import { useRouter, type Href } from 'expo-router';
import { Text, View } from 'react-native';

import { useDirectorySuggestions } from '@/api/directory';
import { MemberFace } from '@/components/directory/DirectoryParts';
import { GlassCard } from '@/components/lux';
import { PressScale } from '@/components/motion';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/**
 * M344 «أعضاء يستحقون التعارف»: the week's few members of the directory, in one row above the search. Each is the
 * same public card the list shows — picture, name, category — and a tap opens the member's page, where the existing
 * «طلب تواصل» is sent (with its notice of what an acceptance passes). No reason is shown with a member and nothing
 * says what anybody does in the club: the server reads none of that (privacy first).
 *
 * Mounted inside the unlocked directory only; the server answers a locked reader with no member at all.
 */
export function DirectorySuggestions() {
  const router = useRouter();
  const suggestions = useDirectorySuggestions(true);
  const data = suggestions.data;
  if (!data || data.locked || data.members.length === 0) return null;
  return (
    <GlassCard golden radius={radii.lg} style={styles.card}>
      <Text style={styles.title}>{t('directory.suggest.title')}</Text>
      <Text style={styles.subtitle}>{t('directory.suggest.subtitle')}</Text>
      <View style={styles.row}>
        {data.members.map((card) => (
          <PressScale
            key={card.id}
            style={styles.cell}
            onPress={() => router.push(`/directory/member/${card.id}` as Href)}
            accessibilityRole="button"
            accessibilityLabel={`${card.name} · ${card.personaLabel} · ${t('directory.card.ask')}`}
          >
            <MemberFace card={card} size={58} />
            <Text style={styles.name} numberOfLines={2}>
              {card.name}
            </Text>
            <Text style={styles.persona} numberOfLines={1}>
              {card.personaLabel}
            </Text>
            <View style={styles.ask}>
              <Text style={styles.askText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                {t('directory.card.ask')}
              </Text>
            </View>
          </PressScale>
        ))}
      </View>
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  card: { padding: spacing.md, gap: spacing.xs },
  title: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 25, color: colors.goldLightText, textAlign: textStart },
  subtitle: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs, marginTop: spacing.sm },
  cell: { flex: 1, alignItems: 'center', gap: 3 },
  name: { fontFamily: fonts.bold, fontSize: 12, lineHeight: 18, color: colors.textPrimary, textAlign: 'center', marginTop: 4 },
  persona: { ...typography.caption, fontSize: 11, lineHeight: 16, color: colors.textSecondary, textAlign: 'center' },
  ask: { alignSelf: 'stretch', alignItems: 'center', marginTop: 2, paddingVertical: 3, paddingHorizontal: 2, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGold, backgroundColor: colors.goldFaint },
  askText: { fontFamily: fonts.medium, fontSize: 11, lineHeight: 16, color: colors.goldLightText },
}));
