import Ionicons from '@expo/vector-icons/Ionicons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ComponentProps } from 'react';
import { AppState, Linking, Pressable, Switch, Text, View } from 'react-native';

import { pushApi, pushPrefsApi, type PushPrefs } from '@/api/push';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { entranceDelay, FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { env } from '@/config/env';
import { t, tOptional } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { deviceLabel, obtainPushToken, pushPermission } from '@/lib/notifications';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

const PREFS_KEY = ['push', 'prefs'] as const;
const PERMISSION_KEY = ['push', 'permission'] as const;
/** The icon of each kind this bundle knows; a kind the server lists and this bundle has no wording for is not shown. */
const ICONS: Record<string, IoniconName> = {
  management: 'mail-outline',
  events: 'calendar-outline',
  workshops: 'easel-outline',
  projects: 'briefcase-outline',
  membership: 'ribbon-outline',
  introductions: 'people-outline',
  advisor: 'sparkles-outline',
};

/**
 * M297 «إعدادات الإشعارات»: the member chooses which kinds of app notification reach him. The choice is stored on
 * the server for his ACCOUNT (every phone he signs in on follows it) and only the notification is held — the
 * message, event or project itself stays where it always is in the app. A row's explanation shows when its
 * name is tapped (owner rule: a form looks short).
 */
export default function NotificationSettingsScreen() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const signedIn = Boolean(me);
  const query = useQuery({ queryKey: PREFS_KEY, queryFn: pushPrefsApi.get, enabled: signedIn });
  const [open, setOpen] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const change = useMutation({
    mutationFn: (input: { key: string; on: boolean }) => pushPrefsApi.set({ [input.key]: input.on }),
    // The switch moves at once; a refused save puts it back and says so.
    onMutate: async (input) => {
      setFailed(false);
      await queryClient.cancelQueries({ queryKey: PREFS_KEY });
      const before = queryClient.getQueryData<PushPrefs>(PREFS_KEY);
      if (before) queryClient.setQueryData<PushPrefs>(PREFS_KEY, { kinds: before.kinds.map((kind) => (kind.key === input.key ? { ...kind, on: input.on } : kind)) });
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) queryClient.setQueryData(PREFS_KEY, context.before);
      setFailed(true);
    },
    onSuccess: (answer, input) => {
      queryClient.setQueryData(PREFS_KEY, answer);
      // M87b: the advisor's switch is the same stored choice as the older row in the account menu.
      if (input.key === 'advisor') queryClient.setQueryData(['companion', 'me'], { muted: !input.on });
    },
  });

  const permission = usePhonePermission(signedIn);

  if (!me) {
    return (
      <Screen title={t('notifications.settings.title')}>
        <Notice tone="warning" text={t('profile.signInFirst')} />
      </Screen>
    );
  }

  const kinds = (query.data?.kinds ?? []).flatMap((kind) => {
    const label = tOptional(`notifications.kind.${kind.key}`);
    return label ? [{ ...kind, label, hint: tOptional(`notifications.kindHint.${kind.key}`) }] : [];
  });
  const toggleHint = (key: string) => setOpen((current) => (current === key ? null : key));

  return (
    <Screen title={t('notifications.settings.title')} subtitle={t('notifications.settings.subtitle')}>
      {permission === 'off' ? (
        <FadeInView delay={entranceDelay(0)}>
          <GlassCard radius={radii.lg} style={styles.phone}>
            <View style={styles.phoneLine}>
              <Ionicons name="notifications-off-outline" size={20} color={colors.warning} />
              <Text style={styles.phoneText}>{t('notifications.system.off')}</Text>
            </View>
            <AppButton label={t('notifications.system.open')} icon="settings-outline" variant="outline" onPress={() => void Linking.openSettings().catch(() => undefined)} />
          </GlassCard>
        </FadeInView>
      ) : null}

      {failed ? <Notice tone="warning" text={t('notifications.settings.saveFailed')} /> : null}

      {query.data ? (
        <FadeInView delay={entranceDelay(1)}>
          <GlassCard radius={radii.lg} style={styles.card}>
            {kinds.map((kind) => (
              <View key={kind.key}>
                <View style={styles.row}>
                  <Pressable style={styles.rowName} onPress={() => toggleHint(kind.key)} accessibilityRole="button" accessibilityLabel={kind.label} accessibilityHint={kind.hint ?? undefined}>
                    <Ionicons name={ICONS[kind.key] ?? 'notifications-outline'} size={20} color={colors.gold} />
                    <Text style={styles.rowLabel}>{kind.label}</Text>
                  </Pressable>
                  <Switch
                    value={kind.on}
                    onValueChange={(on) => change.mutate({ key: kind.key, on })}
                    trackColor={{ false: colors.surfaceElevated, true: colors.goldDark }}
                    thumbColor={kind.on ? colors.gold : colors.textMuted}
                    accessibilityLabel={kind.label}
                  />
                </View>
                {open === kind.key && kind.hint ? <Text style={styles.hint}>{kind.hint}</Text> : null}
              </View>
            ))}
            {/* What concerns his own money, bookings and requests is never a switch: said by a locked row, explained on tap. */}
            <View>
              <Pressable style={styles.row} onPress={() => toggleHint('fixed')} accessibilityRole="button" accessibilityLabel={t('notifications.fixed.label')} accessibilityHint={t('notifications.fixed.hint')}>
                <View style={styles.rowName}>
                  <Ionicons name="receipt-outline" size={20} color={colors.textMuted} />
                  <Text style={[styles.rowLabel, styles.rowLabelFixed]}>{t('notifications.fixed.label')}</Text>
                </View>
                <Ionicons name="lock-closed-outline" size={18} color={colors.textMuted} />
              </Pressable>
              {open === 'fixed' ? <Text style={styles.hint}>{t('notifications.fixed.hint')}</Text> : null}
            </View>
          </GlassCard>
        </FadeInView>
      ) : (
        <StateView loading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} />
      )}
    </Screen>
  );
}

/**
 * Whether the PHONE lets the app notify. Read when the screen opens and again whenever the app returns to the
 * front — the member comes back from the system settings and the line is gone. A phone that was off and is now
 * on registers its token at once, so notifications start without restarting the app.
 */
function usePhonePermission(enabled: boolean): 'granted' | 'off' | 'unknown' {
  // Never cached: the answer lives in the phone's settings, outside the app.
  const queryClient = useQueryClient();
  const { data, refetch } = useQuery({ queryKey: PERMISSION_KEY, queryFn: pushPermission, enabled, staleTime: 0, gcTime: 0 });

  useEffect(() => {
    if (!enabled) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      const wasOff = queryClient.getQueryData(PERMISSION_KEY) === 'off';
      void refetch().then(async (answer) => {
        if (!wasOff || answer.data !== 'granted') return;
        try {
          const device = await obtainPushToken();
          if (device) await pushApi.register({ ...device, deviceName: deviceLabel(), appVersion: env.appVersion });
        } catch (error) {
          // The next launch registers again (PushRegistrar).
          console.warn('push register after enabling failed', error instanceof Error ? error.message : String(error));
        }
      });
    });
    return () => subscription.remove();
  }, [enabled, refetch, queryClient]);

  return data ?? 'unknown';
}

const styles = themedStyles(() => ({
  phone: { padding: spacing.md, gap: spacing.sm, marginBottom: spacing.md },
  phoneLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  phoneText: { ...typography.body, color: colors.textPrimary, flex: 1, textAlign: textStart },
  card: { padding: spacing.sm, gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, paddingHorizontal: spacing.sm, minHeight: 52 },
  rowName: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1 },
  rowLabel: { ...typography.body, color: colors.textPrimary, flex: 1, textAlign: textStart },
  rowLabelFixed: { color: colors.textMuted },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: textStart, paddingHorizontal: spacing.sm, paddingBottom: spacing.sm },
}));
