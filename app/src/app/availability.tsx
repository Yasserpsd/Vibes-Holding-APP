import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { deviceTimeZone, meetApi, useAvailability, useMeetRefresh, type AvailabilityWindow } from '@/api/meet';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { GlassCard } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { weekdayName } from '@/lib/format';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const STEP = 30;
const DAY_END = 24 * 60;
const DAYS = [0, 1, 2, 3, 4, 5, 6];
const MAX_WINDOWS = 12;

const minutesOf = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const clockOf = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** A row of the draft: the window, and a key of its own so that removing one never re-uses another's views. */
type Row = AvailabilityWindow & { key: string };
let rowSeed = 0;
const rowOf = (window: AvailabilityWindow): Row => ({ ...window, key: `w${(rowSeed += 1)}` });

/**
 * M365-19 «أوقات تواجدي»: the days and the hours the member is usually free, on his phone's own clock. They are his
 * alone — the server gives them back to nobody else; their one use is to mark, in another member's «اقترح موعد»
 * picker, a few times that are likely to suit him.
 */
export default function AvailabilityScreen() {
  const { status } = useAuth();
  const saved = useAvailability(status === 'signedIn');
  const refresh = useMeetRefresh();
  // The draft starts from what the server holds, once it answered; from then on it is the member's own typing.
  const [draft, setDraft] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (status === 'guest') {
    return (
      <Screen title={t('account.availability.title')}>
        <LockedNotice text={t('directory.locked.guest')} guest />
      </Screen>
    );
  }
  if (!saved.data) {
    return (
      <Screen title={t('account.availability.title')}>
        <StateView loading={status === 'loading' || saved.isLoading} error={saved.error} onRetry={() => void saved.refetch()} />
      </Screen>
    );
  }

  // Saved rows are keyed by their place (they never move while untouched); a row added here gets a key of its own.
  const rows = draft ?? saved.data.windows.map((window, index): Row => ({ ...window, key: `s${index}` }));
  const change = (next: Row[]) => {
    setDraft(next);
    setDone(false);
    setError(null);
  };
  const patch = (key: string, part: Partial<AvailabilityWindow>) => change(rows.map((row) => (row.key === key ? { ...row, ...part } : row)));
  const toggleDay = (row: Row, day: number) => patch(row.key, { days: row.days.includes(day) ? row.days.filter((entry) => entry !== day) : [...row.days, day].sort((a, b) => a - b) });
  // «من» never reaches «إلى»: the range keeps the length of one meeting at least.
  const shift = (row: Row, edge: 'from' | 'to', by: number) => {
    const from = minutesOf(row.from);
    const to = minutesOf(row.to);
    if (edge === 'from') patch(row.key, { from: clockOf(Math.min(Math.max(0, from + by), to - STEP)) });
    else patch(row.key, { to: clockOf(Math.max(Math.min(DAY_END, to + by), from + STEP)) });
  };

  const save = async () => {
    if (rows.some((row) => row.days.length === 0)) {
      setError(t('account.availability.pickDay'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await meetApi.saveAvailability(rows.map(({ days, from, to }) => ({ days, from, to })));
      await refresh();
      setDraft(null);
      setDone(true);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={t('account.availability.title')} subtitle={t('account.availability.subtitle')}>
      {error ? <Notice tone="warning" text={error} /> : null}
      {done ? <Notice tone="success" text={t('account.availability.saved')} /> : null}
      {rows.length === 0 ? <Text style={styles.empty}>{t('account.availability.empty')}</Text> : null}

      {rows.map((row) => (
        <GlassCard key={row.key} radius={radii.lg} style={styles.card}>
          <View style={styles.head}>
            <Text style={styles.label}>{t('account.availability.days')}</Text>
            <PressScale onPress={() => change(rows.filter((entry) => entry.key !== row.key))} accessibilityLabel={t('account.availability.remove')} hitSlop={10} style={styles.remove}>
              <Ionicons name="trash-outline" size={18} color={colors.textMuted} />
            </PressScale>
          </View>
          <View style={styles.chips}>
            {DAYS.map((day) => (
              <Chip key={day} label={weekdayName(day)} selected={row.days.includes(day)} onPress={() => toggleDay(row, day)} />
            ))}
          </View>
          <View style={styles.times}>
            <TimeStepper label={t('account.availability.from')} value={row.from} onEarlier={() => shift(row, 'from', -STEP)} onLater={() => shift(row, 'from', STEP)} />
            <TimeStepper label={t('account.availability.to')} value={row.to} onEarlier={() => shift(row, 'to', -STEP)} onLater={() => shift(row, 'to', STEP)} />
          </View>
        </GlassCard>
      ))}

      {rows.length < MAX_WINDOWS ? (
        <AppButton label={t('account.availability.add')} variant="outline" icon="add-circle-outline" onPress={() => change([...rows, rowOf({ days: [0, 1, 2, 3, 4], from: '10:00', to: '13:00' })])} />
      ) : null}
      {/* The clock the windows are read on is the phone's: said in one line, where the member saves. */}
      {rows.length ? <Text style={styles.zone}>{t('account.availability.timezone', { zone: `‎${deviceTimeZone()}‎` })}</Text> : null}
      {draft ? <AppButton label={t('account.availability.save')} icon="checkmark-circle-outline" loading={busy} onPress={() => void save()} /> : null}
    </Screen>
  );
}

function TimeStepper({ label, value, onEarlier, onLater }: { label: string; value: string; onEarlier: () => void; onLater: () => void }) {
  return (
    <View style={styles.stepper}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.stepperRow}>
        <PressScale onPress={onEarlier} accessibilityLabel={`${label}: ${t('account.availability.earlier')}`} hitSlop={8} style={styles.stepButton}>
          <Ionicons name="remove" size={18} color={colors.goldLightText} />
        </PressScale>
        <Text style={styles.clock} numberOfLines={1}>
          {value}
        </Text>
        <PressScale onPress={onLater} accessibilityLabel={`${label}: ${t('account.availability.later')}`} hitSlop={8} style={styles.stepButton}>
          <Ionicons name="add" size={18} color={colors.goldLightText} />
        </PressScale>
      </View>
    </View>
  );
}

const styles = themedStyles(() => ({
  empty: { ...typography.body, color: colors.textMuted, textAlign: textStart },
  card: { gap: spacing.sm, padding: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  remove: { padding: spacing.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  times: { flexDirection: 'row', gap: spacing.md },
  stepper: { flex: 1, gap: spacing.xs },
  // The clock reads left to right in both languages: minus, the time, plus.
  stepperRow: { flexDirection: 'row', direction: 'ltr', alignItems: 'center', justifyContent: 'space-between', borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint, paddingVertical: spacing.xs, paddingHorizontal: spacing.xs },
  stepButton: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill },
  clock: { fontFamily: fonts.bold, fontSize: 17, lineHeight: 24, color: colors.textPrimary, textAlign: 'center', minWidth: 58 },
  zone: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
}));
