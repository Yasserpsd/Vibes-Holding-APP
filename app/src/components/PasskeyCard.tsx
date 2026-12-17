import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Text, View } from 'react-native';

import type { PasskeyItem } from '@/api/auth';
import { AppButton } from '@/components/AppButton';
import { GlassCard, GoldHairline } from '@/components/lux';
import { PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatArabicDate } from '@/lib/format';
import { devicePasskey, enablePasskey, listPasskeys, loadPasskey, removePasskey, usePasskeyKind } from '@/lib/passkey';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';

/**
 * M365-2: «الدخول ببصمة الوجه» (Android: «الدخول بالبصمة») in «إعدادات الأمان» — register it on this phone («سجّل
 * بصمة الوجه»), see the account's passkeys, remove one or switch the whole thing off. Drawn only where the server offers passkeys (the screen checks the config).
 * On a binary without the native module the list and the removal still work; turning it on waits for the store update.
 * The explanation opens on a tap (owner rule: no standing hints in a form).
 */
export function PasskeyCard({ accountId }: { accountId: number }) {
  const canCreate = loadPasskey() !== null;
  const kind = usePasskeyKind();
  const [items, setItems] = useState<PasskeyItem[] | null>(null);
  const [here, setHere] = useState(false);
  const [mine, setMine] = useState('');
  const [busy, setBusy] = useState<'enable' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [explained, setExplained] = useState(false);

  type Loaded = { items: PasskeyItem[]; here: boolean; mine: string; problem: string | null };
  const load = useCallback(async (): Promise<Loaded> => {
    const answer = await listPasskeys(accountId);
    // The switch went off while the screen was open: the card empties itself and says nothing.
    if (!answer.ok) return { items: [], here: false, mine: '', problem: answer.problem === 'unavailable' ? null : answer.message || t('security.passkeyFailed') };
    return { items: answer.value.passkeys, here: answer.value.here, mine: await devicePasskey(accountId), problem: null };
  }, [accountId]);

  const show = useCallback((loaded: Loaded) => {
    setItems(loaded.items);
    setHere(loaded.here);
    setMine(loaded.mine);
    if (loaded.problem) setError(loaded.problem);
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      const loaded = await load();
      if (live) show(loaded);
    })();
    return () => {
      live = false;
    };
  }, [load, show]);

  const read = async () => show(await load());

  const enable = async () => {
    if (busy) return;
    setBusy('enable');
    setError(null);
    setDone(null);
    const answer = await enablePasskey(accountId);
    if (answer.ok) setDone(t('security.passkeyEnabled'));
    else if (answer.problem === 'exists') setDone(t('security.passkeyAlready'));
    else if (answer.problem !== 'cancelled') setError(answer.message || t('security.passkeyFailed'));
    await read();
    setBusy(null);
  };

  const remove = async (target: PasskeyItem | 'all') => {
    if (busy) return;
    setBusy('remove');
    setError(null);
    setDone(null);
    const answer = await removePasskey(accountId, target);
    if (answer.ok) setDone(t('security.passkeyRemoved'));
    else setError(answer.message || t('security.passkeyFailed'));
    await read();
    setBusy(null);
  };

  const confirm = (target: PasskeyItem | 'all') => {
    Alert.alert(t(target === 'all' ? 'security.passkeyOffAllTitle' : 'security.passkeyRemoveTitle'), t(target === 'all' ? 'security.passkeyOffAllText' : 'security.passkeyRemoveText'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('security.passkeyRemove'), style: 'destructive', onPress: () => void remove(target) },
    ]);
  };

  const list = items ?? [];

  return (
    <GlassCard radius={radii.lg} style={styles.card}>
      <View style={styles.titleRow}>
        <View style={styles.titleIcon}>
          <Ionicons name={kind === 'face' ? 'scan-outline' : 'finger-print-outline'} size={16} color={colors.gold} />
        </View>
        <Text style={styles.title}>{t(kind === 'face' ? 'security.passkeyTitleFace' : 'security.passkeyTitleTouch')}</Text>
        <PressScale onPress={() => setExplained((value) => !value)} accessibilityRole="button" accessibilityLabel={t('security.passkeyHintLabel')} hitSlop={12}>
          <Ionicons name={explained ? 'information-circle' : 'information-circle-outline'} size={20} color={colors.textSecondary} />
        </PressScale>
      </View>
      {explained ? <Text style={styles.hint}>{t('security.passkeyHint')}</Text> : null}

      {items === null ? null : (
        <>
          <Text style={styles.state}>{t(here ? 'security.passkeyOn' : 'security.passkeyOff')}</Text>
          {error ? <Notice tone="warning" text={error} support /> : null}
          {done ? <Notice tone="success" text={done} /> : null}
          {here ? null : canCreate ? (
            <AppButton label={t(kind === 'face' ? 'security.passkeyEnableFace' : 'security.passkeyEnableTouch')} icon={kind === 'face' ? 'scan-outline' : 'finger-print-outline'} loading={busy === 'enable'} disabled={busy !== null} onPress={() => void enable()} />
          ) : (
            <Text style={styles.hint}>{t('security.passkeyNextUpdate')}</Text>
          )}

          {list.length ? (
            <>
              <GoldHairline />
              {list.map((item) => (
                <View key={item.id} style={styles.row}>
                  <Ionicons name={item.platform === 'ios' ? 'logo-apple' : item.platform === 'android' ? 'logo-android' : 'key-outline'} size={18} color={colors.textSecondary} />
                  <View style={styles.rowText}>
                    <Text style={styles.rowTitle}>
                      {item.label || t('security.passkeyUnnamed')}
                      {mine && item.credentialId === mine ? ` · ${t('security.passkeyThisDevice')}` : ''}
                    </Text>
                    <Text style={styles.hint}>
                      {t('security.passkeyAdded', { date: formatArabicDate(item.createdAt) })}
                      {item.synced ? ` · ${t('security.passkeySynced')}` : ''}
                    </Text>
                  </View>
                  <PressScale onPress={() => confirm(item)} disabled={busy !== null} accessibilityRole="button" hitSlop={10}>
                    <Text style={styles.remove}>{t('security.passkeyRemove')}</Text>
                  </PressScale>
                </View>
              ))}
              {list.length > 1 ? (
                <AppButton label={t('security.passkeyOffAll')} variant="outline" icon="close-circle-outline" loading={busy === 'remove'} disabled={busy !== null} onPress={() => confirm('all')} />
              ) : null}
            </>
          ) : null}
        </>
      )}
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  card: { gap: spacing.sm, padding: spacing.md },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  titleIcon: { width: 30, height: 30, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.goldSoft },
  title: { ...typography.subtitle, color: colors.gold, textAlign: textStart, flex: 1 },
  state: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  hint: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  remove: { ...typography.caption, color: colors.danger, paddingVertical: spacing.xs },
}));
