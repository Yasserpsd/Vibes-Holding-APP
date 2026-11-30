import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import type { ActButton, AdvisorAction } from '@/api/advisor';
import { GlassCard } from '@/components/lux';
import { PressScale } from '@/components/motion';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

export type ActAction = Extract<AdvisorAction, { type: 'act' }>;
type IoniconName = ComponentProps<typeof Ionicons>['name'];
type Props = {
  action: ActAction;
  busy: boolean;
  /** Only the newest reply's buttons can still run: the server ends them when the member sends another line. */
  live: boolean;
  onPress: (button: ActButton) => void;
};

const ICONS: Record<ActButton['kind'], IoniconName> = {
  run: 'checkmark-circle-outline',
  event: 'calendar-outline',
  agenda: 'calendar-outline',
  contact: 'chatbubbles-outline',
  membership: 'ribbon-outline',
  requests: 'list-outline',
};

/**
 * M303 «المستشار ينفّذ بضغطة»: what the server offers under a reply — an optional small card (the membership status)
 * and buttons. Every label is the server's own sentence and names exactly what the tap does. A `run` button executes
 * once on the server (an event seat, the waiting list, a cancel); the others only open a screen of the app.
 */
export function ActCard({ action, busy, live, onPress }: Props) {
  return (
    <View style={styles.wrap}>
      {action.card ? (
        <GlassCard radius={radii.md} style={styles.card}>
          <Text style={styles.title}>{action.card.title}</Text>
          {action.card.lines.map((line) => (
            <Text key={line} style={styles.line}>
              {line}
            </Text>
          ))}
        </GlassCard>
      ) : null}
      {action.buttons.map((button, index) => {
        const run = button.kind === 'run';
        const stop = run && button.tone === 'stop';
        const off = run && (!live || busy);
        const ink = stop ? colors.danger : colors.goldText;
        return (
          <PressScale
            key={`${button.kind}-${index}`}
            onPress={() => onPress(button)}
            disabled={off}
            glow={run && !off}
            glowRadius={radii.md}
            hitSlop={4}
            wrapStyle={styles.buttonWrap}
            style={[styles.button, run && styles.buttonRun, stop && styles.buttonStop, off && styles.buttonOff]}
            accessibilityRole="button"
            accessibilityLabel={button.label}
            accessibilityState={{ disabled: off, busy: run && busy }}
          >
            {run && busy && live ? <ActivityIndicator color={ink} size="small" /> : <Ionicons name={stop ? 'close-circle-outline' : ICONS[button.kind]} size={18} color={ink} />}
            <Text style={[styles.label, run && styles.labelRun, { color: ink }]} numberOfLines={3}>
              {button.label}
            </Text>
          </PressScale>
        );
      })}
    </View>
  );
}

const styles = themedStyles(() => ({
  wrap: { gap: spacing.xs, alignSelf: 'stretch' },
  card: { padding: spacing.md, gap: spacing.xs, alignSelf: 'stretch' },
  title: { ...typography.body, fontFamily: fonts.semiBold, color: colors.goldText, textAlign: textStart, marginBottom: spacing.xs },
  line: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  buttonWrap: { alignSelf: 'flex-start', maxWidth: '100%' },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderGold,
    backgroundColor: colors.goldFaint,
  },
  // The button that executes is taller and bolder than the ones that only open a screen.
  buttonRun: { paddingVertical: spacing.sm, borderColor: colors.gold },
  buttonStop: { borderColor: colors.danger, backgroundColor: 'transparent' },
  buttonOff: { opacity: 0.45 },
  label: { ...typography.caption, fontFamily: fonts.medium, flexShrink: 1, textAlign: textStart },
  labelRun: { ...typography.body, fontFamily: fonts.semiBold },
}));
