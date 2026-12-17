import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { verifyAgendaTicket, type AgendaVerifyResult } from '@/api/agenda';
import { hqApi, useAdminVisits, type AdminVisit, type VerifyResult, type VisitStatus } from '@/api/hq';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { FormField } from '@/components/FormField';
import { GlassCard } from '@/components/lux';
import { entranceDelay, FadeInView, PopIn } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { StateView } from '@/components/StateView';
import { t, type StringKey } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatArabicDate, formatHijriDate, weekdayOf } from '@/lib/format';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const FILTERS: { key: VisitStatus | 'all'; label: StringKey }[] = [
  { key: 'pending', label: 'hqAdmin.filter.pending' },
  { key: 'confirmed', label: 'hqAdmin.filter.confirmed' },
  { key: 'all', label: 'hqAdmin.filter.all' },
];

/** Club admins confirm or reject visit requests and check scanned passes (the dashboard's role until M7). */
export default function HqAdminScreen() {
  const queryClient = useQueryClient();
  const { me } = useAuth();
  const isAdmin = Boolean(me?.isAdmin);
  const [filter, setFilter] = useState<VisitStatus | 'all'>('pending');
  const { data, isLoading, error, refetch } = useAdminVisits(filter === 'all' ? undefined : filter, isAdmin);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);

  if (!isAdmin) {
    return (
      <Screen title={t('hqAdmin.title')}>
        <Notice tone="warning" text={t('hqAdmin.adminOnly')} />
      </Screen>
    );
  }

  const decide = async (visit: AdminVisit, status: 'confirmed' | 'rejected') => {
    setBusyId(visit.id);
    setActionError(null);
    try {
      await hqApi.decide(visit.id, status, '');
      await queryClient.invalidateQueries({ queryKey: ['hq'] });
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  };

  const verify = async () => {
    if (!code.trim()) return;
    setActionError(null);
    try {
      // M301: an event ticket (the member's own or a guest ticket) is checked by the events door. The scan reads
      // `VCEV:…`; the short code printed under the QR has no prefix, so a code the HQ desk does not know is tried there too.
      const typed = code.trim();
      const showEvent = (checked: AgendaVerifyResult) => {
        const who = checked.attendee ? [checked.attendee.name, checked.attendee.eventTitle].filter(Boolean).join(' · ') : '';
        setVerifyResult({ valid: checked.valid, state: 'unknown', visit: null, text: who ? `${checked.text} · ${who}` : checked.text });
      };
      if (typed.startsWith('VCEV:')) {
        showEvent(await verifyAgendaTicket(typed));
        return;
      }
      const pass = await hqApi.verify(typed);
      if (!pass.valid && pass.state === 'unknown' && !typed.startsWith('VCHQ')) {
        const checked = await verifyAgendaTicket(typed).catch(() => null);
        if (checked?.attendee) {
          showEvent(checked);
          return;
        }
      }
      setVerifyResult(pass);
    } catch (cause) {
      setActionError(errorMessage(cause));
    }
  };

  return (
    <Screen title={t('hqAdmin.fullTitle')} subtitle={t('hqAdmin.subtitle')}>
      <FadeInView delay={entranceDelay(1)} style={styles.chips}>
        {FILTERS.map((entry) => (
          <Chip key={entry.key} label={t(entry.label)} selected={entry.key === filter} onPress={() => setFilter(entry.key)} />
        ))}
      </FadeInView>
      {actionError ? (
        <FadeInView offset={8}>
          <Notice tone="warning" text={actionError} support />
        </FadeInView>
      ) : null}
      {data ? (
        data.visits.length ? (
          data.visits.map((visit, index) => (
            <FadeInView key={visit.id} delay={entranceDelay(index)}>
              <AdminRow visit={visit} busy={busyId === visit.id} onDecide={(status) => void decide(visit, status)} />
            </FadeInView>
          ))
        ) : (
          <Text style={styles.empty}>{t('hqAdmin.empty')}</Text>
        )
      ) : (
        <StateView loading={isLoading} error={error} onRetry={() => void refetch()} />
      )}

      <SectionHeader title={t('hqAdmin.verifyTitle')} subtitle={t('hqAdmin.verifySubtitle')} />
      <GlassCard golden style={styles.verifyCard}>
        <FormField label={t('hqAdmin.code')} value={code} onChangeText={setCode} latin autoCapitalize="none" placeholder="VCHQ:…" />
        <AppButton label={t('hqAdmin.verify')} icon="qr-code-outline" onPress={() => void verify()} />
        {verifyResult ? (
          <PopIn key={`${verifyResult.valid}:${verifyResult.text}`}>
            <Notice tone={verifyResult.valid ? 'success' : 'warning'} text={verifyResult.visit ? `${verifyResult.text} · ${verifyResult.visit.name} · ${weekdayOf(verifyResult.visit.date)} ${formatArabicDate(verifyResult.visit.date)} · ${verifyResult.visit.time}` : verifyResult.text} />
          </PopIn>
        ) : null}
      </GlassCard>
    </Screen>
  );
}

function AdminRow({ visit, busy, onDecide }: { visit: AdminVisit; busy: boolean; onDecide: (status: 'confirmed' | 'rejected') => void }) {
  const weekday = weekdayOf(visit.date);
  return (
    <GlassCard style={styles.visit}>
      <Text style={styles.name}>{visit.name}</Text>
      <Text style={[styles.meta, styles.latin]}>{`${visit.phone} · ${visit.email}`}</Text>
      <Text style={styles.meta}>{t('hqAdmin.visitMeta', { day: `${weekday} ${formatArabicDate(visit.date)}`, from: visit.time, to: visit.endTime })}</Text>
      {/* M365-13 */}
      <Text style={styles.meta}>{formatHijriDate(visit.date)}</Text>
      <Text style={styles.meta}>{`${t('hqAdmin.purpose', { purpose: visit.purpose })}${visit.note ? ` · ${visit.note}` : ''}`}</Text>
      <Text style={styles.status}>{t(`hq.status.${visit.status}`)}</Text>
      {visit.status === 'pending' ? (
        <View style={styles.actions}>
          <AppButton label={t('hqAdmin.confirm')} icon="checkmark" loading={busy} onPress={() => (busy ? null : onDecide('confirmed'))} style={styles.action} />
          <AppButton label={t('hqAdmin.decline')} variant="outline" icon="close" onPress={() => (busy ? null : onDecide('rejected'))} style={styles.action} />
        </View>
      ) : null}
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  empty: { ...typography.body, color: colors.textMuted, textAlign: textStart },
  visit: { gap: 4, padding: spacing.md },
  name: { ...typography.body, fontFamily: fonts.semiBold, color: colors.textPrimary, textAlign: textStart },
  meta: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  latin: { writingDirection: 'ltr' },
  status: { ...typography.caption, color: colors.goldLightText, textAlign: textStart },
  actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  action: { flex: 1 },
  // The scanned code is checked inside a gold-framed card: the desk's own little stage.
  verifyCard: { gap: spacing.sm, padding: spacing.md, borderRadius: radii.lg },
}));
