import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { goldAlertApi, goldAlertKey, useGoldAlert, type GoldAlertAnswer, type GoldAlertMode, type GoldAlertUnit, type MarketQuote } from '@/api/markets';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { FormField } from '@/components/FormField';
import { GlassCard } from '@/components/lux';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatSar } from '@/lib/format';
import { pushPermission } from '@/lib/notifications';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const PERCENTS = [1, 2, 3, 5];
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** «٤٬٢٠٠٫٥» / «4,200.5» → 4200.5; anything else → null. */
function readNumber(text: string): number | null {
  const latin = text
    .replace(/[٠-٩]/g, (digit) => String(ARABIC_DIGITS.indexOf(digit)))
    .replace(/[٫]/g, '.')
    .replace(/[,٬\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(latin)) return null;
  const value = Number(latin);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * M306 «تنبيه سعر الذهب»: the member's own alert, beside the gold prices. Off until he turns it on himself; one
 * simple rule — a percentage move against the previous close, or a price he writes (the ounce in dollars or the
 * 24-karat gram in riyals, the two figures the card above shows). The server decides when it is due and sends at
 * most one notification a day, by day only. Information, never advice: the wording states the rule and nothing
 * more, and the one explaining sentence shows only when the title is tapped (owner rule, 2026-11-19).
 */
export function GoldAlertCard({ quote }: { quote: MarketQuote }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { status, me } = useAuth();
  const account = status === 'signedIn' ? String(me?.id ?? 'me') : null;
  const { data } = useGoldAlert(account);
  const [hint, setHint] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The level editor: what he is typing, before it is saved.
  const [draftMode, setDraftMode] = useState<GoldAlertMode | null>(null);
  const [draftUnit, setDraftUnit] = useState<GoldAlertUnit | null>(null);
  const [draftLevel, setDraftLevel] = useState<string | null>(null);
  const [levelError, setLevelError] = useState<string | null>(null);
  // A second tap in the same frame passes the `busy` state (it updates after the render): the ref closes that gap.
  const inFlight = useRef(false);
  const rule = data?.rule;
  const on = rule?.on ?? false;
  // Whether the phone itself lets the app notify: read only, never asks (the settings screen is where he allows it).
  const permission = useQuery({ queryKey: ['gold-alert-permission'], queryFn: pushPermission, enabled: on, staleTime: 0, gcTime: 0 });

  if (status === 'loading' || (account && !data)) return null;

  const mode = draftMode ?? rule?.mode ?? 'percent';
  const unit = draftUnit ?? rule?.unit ?? 'ounce';
  const levelText = draftLevel ?? (rule?.level ? String(rule.level) : '');
  const current = unit === 'gram' ? quote.gramSar : quote.price;

  const save = async (change: Parameters<typeof goldAlertApi.save>[0]): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const answer = await goldAlertApi.save(change);
      queryClient.setQueryData<GoldAlertAnswer>(goldAlertKey(account), answer);
      setDraftMode(null);
      setDraftUnit(null);
      setDraftLevel(null);
      return true;
    } catch (caught) {
      setError(errorMessage(caught));
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const toggle = (next: boolean) => {
    if (!account) {
      router.push('/auth/login');
      return;
    }
    // Turning on keeps the rule he had; a first time starts with the percentage rule, which needs nothing typed.
    void save({ on: next });
  };

  const pickMode = (next: GoldAlertMode) => {
    setLevelError(null);
    if (next === 'percent') void save({ on: true, mode: 'percent', percent: rule?.percent ?? 2 });
    // A level needs its price first: the choice is kept on the screen until «حفظ».
    else setDraftMode('level');
  };

  const saveLevel = () => {
    const level = readNumber(levelText);
    if (level === null) {
      setLevelError(t('markets.goldAlert.levelInvalid'));
      return;
    }
    setLevelError(null);
    void save({ on: true, mode: 'level', level, unit });
  };

  const levelSaved = rule?.mode === 'level' && rule.level !== null && draftMode === null && draftUnit === null && draftLevel === null;
  const summary = !rule || !on
    ? null
    : rule.mode === 'percent'
      ? t('markets.goldAlert.summary.percent', { percent: rule.percent })
      : rule.level !== null
        ? t(rule.unit === 'gram' ? 'markets.goldAlert.summary.gram' : 'markets.goldAlert.summary.ounce', { level: formatSar(rule.level) })
        : null;
  const blocked = !on ? null : data?.silenced ? t('markets.goldAlert.silenced', { kind: t('notifications.kind.advisor') }) : permission.data === 'off' ? t('markets.goldAlert.phoneOff') : null;

  return (
    <GlassCard radius={radii.lg} style={styles.card}>
      <View style={styles.row}>
        <Pressable style={styles.name} onPress={() => setHint((shown) => !shown)} accessibilityRole="button" accessibilityLabel={t('markets.goldAlert.title')} accessibilityHint={t('markets.goldAlert.hint')}>
          <Ionicons name={on ? 'notifications' : 'notifications-outline'} size={20} color={colors.gold} />
          <Text style={styles.title}>{t('markets.goldAlert.title')}</Text>
        </Pressable>
        <Switch
          value={on}
          disabled={busy}
          onValueChange={toggle}
          trackColor={{ false: colors.surfaceElevated, true: colors.goldDark }}
          thumbColor={on ? colors.gold : colors.textMuted}
          accessibilityLabel={t('markets.goldAlert.title')}
        />
      </View>
      {hint ? <Text style={styles.hint}>{t('markets.goldAlert.hint')}</Text> : null}
      {on ? (
        <View style={styles.body}>
          <View style={styles.chips}>
            <Chip label={t('markets.goldAlert.mode.percent')} selected={mode === 'percent'} onPress={() => pickMode('percent')} />
            <Chip label={t('markets.goldAlert.mode.level')} selected={mode === 'level'} onPress={() => pickMode('level')} />
          </View>
          {mode === 'percent' ? (
            <View style={styles.chips}>
              {PERCENTS.map((value) => (
                <Chip key={value} label={`${value}%`} selected={rule?.mode === 'percent' && rule.percent === value} onPress={() => void save({ on: true, mode: 'percent', percent: value })} />
              ))}
            </View>
          ) : (
            <View style={styles.level}>
              <View style={styles.chips}>
                <Chip label={t('markets.goldAlert.unit.ounce')} selected={unit === 'ounce'} onPress={() => { setDraftUnit('ounce'); setDraftLevel(''); }} />
                <Chip label={t('markets.goldAlert.unit.gram')} selected={unit === 'gram'} onPress={() => { setDraftUnit('gram'); setDraftLevel(''); }} />
              </View>
              <FormField
                label={t('markets.goldAlert.level')}
                hint={t('markets.goldAlert.levelHint')}
                value={levelText}
                onChangeText={(text) => { setDraftLevel(text); setLevelError(null); }}
                placeholder={current ? t('markets.goldAlert.levelNow', { price: formatSar(current) }) : undefined}
                keyboardType="decimal-pad"
                latin
                error={levelError}
              />
              {levelSaved ? null : <AppButton label={t('markets.goldAlert.save')} icon="notifications-outline" variant="outline" loading={busy} onPress={saveLevel} />}
            </View>
          )}
          {summary && (mode === 'percent' || levelSaved) ? <Text style={styles.summary}>{summary}</Text> : null}
          {blocked ? (
            <Pressable onPress={() => router.push('/notification-settings' as Href)} accessibilityRole="link" accessibilityLabel={t('notifications.settings.title')}>
              <Text style={styles.blocked}>{blocked}</Text>
              <Text style={styles.link}>{t('notifications.settings.title')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  card: { padding: spacing.sm, gap: 2, marginTop: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xs, paddingHorizontal: spacing.sm, minHeight: 52 },
  name: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1 },
  title: { ...typography.body, fontFamily: fonts.semiBold, color: colors.textPrimary, flex: 1, textAlign: textStart },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: textStart, paddingHorizontal: spacing.sm, paddingBottom: spacing.sm },
  body: { gap: spacing.sm, paddingHorizontal: spacing.sm, paddingBottom: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  level: { gap: spacing.sm },
  summary: { ...typography.caption, color: colors.goldText, textAlign: textStart },
  blocked: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  link: { ...typography.caption, fontFamily: fonts.semiBold, color: colors.goldText, textAlign: textStart, textDecorationLine: 'underline' },
  error: { ...typography.caption, color: colors.danger, textAlign: textStart, paddingHorizontal: spacing.sm, paddingBottom: spacing.sm },
}));
