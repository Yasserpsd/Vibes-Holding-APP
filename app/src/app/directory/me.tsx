import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Image, Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { directoryApi, useDirectoryRefresh, useMyDirectory, type MyDirectory, type ShareChoice } from '@/api/directory';
import { useInterests } from '@/api/interests';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { showAppDialog } from '@/components/AppDialog';
import { Chip } from '@/components/Chip';
import { EmailShare, MemberCard } from '@/components/directory/DirectoryParts';
import { FormField } from '@/components/FormField';
import { GlassCard } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const HEADLINE_MAX = 160;
const MAX_INTERESTS = 3;

/**
 * M295: the member's own place in the directory. Off until he saves the short form; once in, the same page shows
 * his card as others read it, the QR for meetups, and the way out.
 */
export default function MyDirectoryScreen() {
  const router = useRouter();
  const { status } = useAuth();
  const mine = useMyDirectory(status === 'signedIn');

  if (status === 'guest') {
    return (
      <Screen title={t('directory.me.title')}>
        <LockedNotice text={t('directory.locked.guest')} guest />
      </Screen>
    );
  }
  if (!mine.data) {
    return (
      <Screen title={t('directory.me.title')}>
        <StateView loading={status === 'loading' || mine.isLoading} error={mine.error} onRetry={() => void mine.refetch()} />
      </Screen>
    );
  }
  if (!mine.data.eligible && !mine.data.listed) {
    return (
      <Screen title={t('directory.me.title')}>
        <LockedNotice text={t('directory.locked.membership')} guest={false} />
        <AppButton label={t('account.benefits')} variant="outline" icon="ribbon-outline" onPress={() => router.push('/membership')} />
      </Screen>
    );
  }
  // Keyed by the listing state: joining or leaving starts the form again from what the server holds.
  return <MyCard key={mine.data.listed ? 'in' : 'out'} data={mine.data} />;
}

function MyCard({ data }: { data: MyDirectory }) {
  const refresh = useDirectoryRefresh();
  const interests = useInterests();
  const [headline, setHeadline] = useState(data.profile?.headline ?? '');
  const [picked, setPicked] = useState<string[]>(data.profile?.interests ?? []);
  const [share, setShare] = useState<ShareChoice>(data.profile?.share ?? { email: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [headlineError, setHeadlineError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const act = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await work();
      await refresh();
      setDone(message);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (headline.trim().length < 3) {
      setHeadlineError(t('directory.me.headlineError'));
      return;
    }
    setHeadlineError(null);
    void act(() => directoryApi.join({ headline: headline.trim(), interests: picked, share }), t('directory.me.saved'));
  };

  const toggle = (key: string) => setPicked((current) => (current.includes(key) ? current.filter((item) => item !== key) : current.length >= MAX_INTERESTS ? current : [...current, key]));

  const confirmLeave = () =>
    showAppDialog({
      title: t('directory.me.leaveTitle'),
      message: t('directory.me.leaveText'),
      actions: [
        { label: t('directory.me.leave'), style: 'destructive', onPress: () => void act(() => directoryApi.leave(), t('directory.me.left')) },
        { label: t('common.cancel'), style: 'cancel' },
      ],
    });

  const confirmRenew = () =>
    showAppDialog({
      title: t('directory.qr.renew'),
      message: t('directory.qr.renewText'),
      actions: [
        { label: t('directory.qr.renew'), onPress: () => void act(() => directoryApi.renewCode(), t('directory.qr.renewed')) },
        { label: t('common.cancel'), style: 'cancel' },
      ],
    });

  const preview = {
    id: data.card?.id ?? 'preview',
    name: data.account.name,
    persona: data.account.persona,
    personaLabel: data.account.personaLabel,
    jobTitle: data.account.jobTitle,
    headline: headline.trim(),
    interests: (interests.data?.interests ?? []).filter((item) => picked.includes(item.key)),
  };

  return (
    <Screen title={t('directory.me.title')} subtitle={data.listed ? '' : t('directory.notListed')}>
      {data.hidden ? <Notice tone="warning" text={t('directory.hidden')} /> : null}
      {done ? <Notice tone="success" text={done} /> : null}
      {error ? <Notice tone="warning" text={error} /> : null}

      {data.listed && data.card ? (
        <FadeInView offset={12}>
          <GlassCard golden radius={radii.xl} style={styles.qrCard}>
            <Text style={styles.qrTitle}>{t('directory.qr.title')}</Text>
            <Text style={styles.qrName}>{data.account.name}</Text>
            <Text style={styles.qrJob}>{[data.account.personaLabel, data.account.jobTitle].filter(Boolean).join(' · ')}</Text>
            {/* The QR stays on white whatever the theme: the scanner's needs come first (same as the event ticket). */}
            <View style={styles.qrBox}>
              <Image source={{ uri: data.card.qr }} style={styles.qr} resizeMode="contain" accessibilityLabel={t('directory.qr.label')} />
            </View>
            <Text style={styles.qrHint}>{t('directory.qr.hint')}</Text>
            <AppButton label={t('directory.qr.renew')} variant="outline" icon="refresh-outline" disabled={busy} onPress={confirmRenew} />
          </GlassCard>
        </FadeInView>
      ) : null}

      <Text style={styles.section}>{t('directory.me.preview')}</Text>
      <MemberCard card={preview} large />

      <FormField label={t('directory.me.headline')} hint={t('directory.me.headlineHint')} required value={headline} onChangeText={setHeadline} maxLength={HEADLINE_MAX} multiline error={headlineError} />

      {interests.data ? (
        <View style={styles.group}>
          <Text style={styles.label}>{t('directory.me.interests')}</Text>
          <View style={styles.chips}>
            {interests.data.interests
              .filter((item) => item.key !== 'other')
              .map((item) => (
                <Chip key={item.key} label={item.label} selected={picked.includes(item.key)} onPress={() => toggle(item.key)} />
              ))}
          </View>
        </View>
      ) : null}

      <EmailShare label={t('directory.me.share')} value={share} onChange={setShare} />

      {/* M295b: said before he commits, always in sight — an acceptance passes his WhatsApp number without a tick. */}
      <Notice tone="info" text={t(data.numberPasses ? 'directory.me.numberNote' : 'directory.me.numberMissing')} />

      <AppButton label={t(data.listed ? 'directory.me.update' : 'directory.me.save')} icon="checkmark-circle-outline" loading={busy} onPress={save} />
      {data.listed ? <AppButton label={t('directory.me.leave')} variant="outline" icon="exit-outline" disabled={busy} onPress={confirmLeave} /> : null}
    </Screen>
  );
}

const styles = themedStyles(() => ({
  qrCard: { alignItems: 'center', gap: spacing.sm, padding: spacing.md },
  qrTitle: { ...typography.caption, color: colors.goldLightText, textAlign: 'center' },
  qrName: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 30, color: colors.textPrimary, textAlign: 'center' },
  qrJob: { ...typography.caption, color: colors.textSecondary, textAlign: 'center' },
  qrBox: { padding: spacing.sm, borderRadius: radii.md, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.border },
  qr: { width: 220, height: 220 },
  qrHint: { ...typography.caption, color: colors.textMuted, textAlign: 'center' },
  section: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  group: { gap: spacing.sm },
  label: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 22, color: colors.textPrimary, textAlign: textStart },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
}));
