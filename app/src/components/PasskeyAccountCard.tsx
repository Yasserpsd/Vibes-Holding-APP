import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';

import { useAuthConfig } from '@/api/auth';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { t } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { devicePasskey, enablePasskey, onDevicePasskeyChange, passkeyUsable, usePasskeyKind } from '@/lib/passkey';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';

/**
 * Owner (2026-12-18, for 2.0.1): «وخليها كمان تظهر في حسابي… سواء سجلت من حسابي او من بوب اب الحالتين الدنيا تمشي».
 * «حسابي» carries the face / fingerprint sign-in in sight: «سجّل بصمة وجهك» (Android «سجّل بصمتك») while this phone
 * holds no passkey of this account, then the «on» state that opens «إعدادات الأمان». Registering here marks the
 * one-time offer 'done' (enablePasskey), and registering from the offer reaches this card through
 * onDevicePasskeyChange, so either place hides the other. Drawn only where the server offers passkeys and the
 * binary has the native module (passkeyUsable) — old 1.x binaries never see it.
 */
export function PasskeyAccountCard({ accountId }: { accountId: number }) {
  const router = useRouter();
  const { data: config } = useAuthConfig();
  const usable = passkeyUsable(config);
  const kind = usePasskeyKind();
  const [here, setHere] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(() => {
    let live = true;
    void devicePasskey(accountId).then((mine) => {
      if (live) setHere(Boolean(mine));
    });
    return () => {
      live = false;
    };
  }, [accountId]);

  useFocusEffect(read);
  useEffect(() => onDevicePasskeyChange(() => void read()), [read]);

  if (!usable || !accountId || here === null) return null;

  const icon = kind === 'face' ? 'scan-outline' : 'finger-print-outline';
  const title = t(kind === 'face' ? 'security.passkeyTitleFace' : 'security.passkeyTitleTouch');

  if (here) {
    return (
      <PressScale onPress={() => router.push('/security')} accessibilityRole="button" accessibilityLabel={title}>
        <GlassCard style={styles.card}>
          <View style={styles.row}>
            <View style={styles.icon}>
              <Ionicons name={icon} size={18} color={colors.gold} />
            </View>
            <View style={styles.rowText}>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.on}>{t('security.passkeyOn')}</Text>
            </View>
            <Ionicons name="checkmark-circle" size={20} color={colors.success} />
            <Ionicons name={chevronForward()} size={18} color={colors.textSecondary} />
          </View>
          {done ? <Notice tone="success" text={done} /> : null}
        </GlassCard>
      </PressScale>
    );
  }

  const enable = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    const answer = await enablePasskey(accountId);
    if (answer.ok) setDone(t('security.passkeyEnabled'));
    else if (answer.problem === 'exists') setDone(t('security.passkeyAlready'));
    else if (answer.problem !== 'cancelled') setError(answer.message || t('security.passkeyFailed'));
    setBusy(false);
    // enablePasskey stored the device mark; the listener re-reads it and the card turns «on».
  };

  return (
    <GlassCard style={styles.card}>
      <View style={styles.row}>
        <View style={styles.icon}>
          <Ionicons name={icon} size={18} color={colors.gold} />
        </View>
        <View style={styles.rowText}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.hint}>{t('security.passkeyOfferText')}</Text>
        </View>
      </View>
      {error ? <Notice tone="warning" text={error} support /> : null}
      <AppButton label={t(kind === 'face' ? 'security.passkeyOfferTitleFace' : 'security.passkeyOfferTitleTouch')} icon={icon} loading={busy} disabled={busy} onPress={() => void enable()} />
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  card: { gap: spacing.sm, padding: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  icon: { width: 34, height: 34, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.goldSoft },
  rowText: { flex: 1, gap: 2 },
  title: { ...typography.subtitle, color: colors.gold, textAlign: textStart },
  on: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  hint: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
}));
