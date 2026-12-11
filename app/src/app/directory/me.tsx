import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { Switch, Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { directoryApi, useDirectoryRefresh, useMyDirectory, type MyDirectory, type ShareChoice } from '@/api/directory';
import { useInterests } from '@/api/interests';
import { useMyPicture } from '@/api/picture';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { showAppDialog } from '@/components/AppDialog';
import { Chip } from '@/components/Chip';
import { DirectoryNotice, EmailShare, MemberCard, MemberFace } from '@/components/directory/DirectoryParts';
import { FormField } from '@/components/FormField';
import { GlassCard } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { FadeInView, PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';
import { useScreenShield } from '@/lib/screenShield';

const HEADLINE_MAX = 160;
const MAX_INTERESTS = 3;

/**
 * M295: the member's own place in the directory. Off until he saves the short form; once in, the same page shows
 * his card as others read it, the QR for meetups, and the way out.
 * M308 (owner, 2026-11-30: «ظهور في قائمة الأعضاء وإخفاء وضيف عندها شرح كافي… يقدر يخفي بروفايله ميظهرش ابدا»): a
 * show / hide switch at the top of the page with its full explanation always in sight. Hiding keeps the card's
 * text for a later return; deleting the card stays a separate button at the foot.
 */
export default function MyDirectoryScreen() {
  // M357 (owner, 2026-12-12: «دليل الأعضاء… ممنوع فيه سكرين شوت خالص… بدون ما نكتب… يطلع شاشه سودا»): silent, no notice.
  useScreenShield('directory-me');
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
  const router = useRouter();
  const { me } = useAuth();
  const picture = useMyPicture(true).data;
  const refresh = useDirectoryRefresh();
  const interests = useInterests();
  const [headline, setHeadline] = useState(data.profile?.headline ?? '');
  const [picked, setPicked] = useState<string[]>(data.profile?.interests ?? []);
  const [share, setShare] = useState<ShareChoice>(data.profile?.share ?? { email: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [headlineError, setHeadlineError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // The switch shows the member's tap at once and settles on what the server answers.
  const [asked, setAsked] = useState<boolean | null>(null);
  const shown = data.listed && data.visible;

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
      setAsked(null);
    }
  };

  const save = () => {
    if (headline.trim().length < 3) {
      setHeadlineError(t('directory.me.headlineError'));
      return;
    }
    setHeadlineError(null);
    // Saving a card he hid keeps it hidden: only the switch shows it again.
    void act(() => directoryApi.join({ headline: headline.trim(), interests: picked, share }), t(data.listed && !data.visible ? 'directory.me.savedHidden' : 'directory.me.saved'));
  };

  const setVisible = (next: boolean) => {
    // No card yet: switching on is saving the form below (the same act as its button).
    if (!data.listed) {
      if (next) save();
      return;
    }
    setAsked(next);
    void act(() => directoryApi.setVisible(next), t(next ? 'directory.visible.shown' : 'directory.visible.hiddenDone'));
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
    photo: picture?.url ?? '',
    country: picture?.country ?? '',
    flag: picture?.flag ?? '',
    vip: me?.membership.status === 'active' && me.membership.kind === 'annual',
  };

  return (
    <Screen title={t('directory.me.title')} subtitle={data.listed ? '' : t('directory.notListed')}>
      {data.hidden ? <Notice tone="warning" text={t('directory.hidden')} /> : null}
      {done ? <Notice tone="success" text={done} /> : null}
      {error ? <Notice tone="warning" text={error} /> : null}

      <GlassCard golden={shown} radius={radii.lg} style={styles.switchCard}>
        <View style={styles.switchRow}>
          <Ionicons name={shown ? 'eye-outline' : 'eye-off-outline'} size={22} color={shown ? colors.gold : colors.textMuted} />
          <View style={styles.switchTexts}>
            <Text style={styles.switchTitle}>{t('directory.visible.title')}</Text>
            <Text style={[styles.switchState, shown && styles.switchStateOn]}>{t(shown ? 'directory.visible.on' : data.listed ? 'directory.visible.off' : 'directory.visible.none')}</Text>
          </View>
          <Switch
            value={asked ?? shown}
            disabled={busy}
            onValueChange={setVisible}
            trackColor={{ false: colors.border, true: colors.goldDark }}
            thumbColor={(asked ?? shown) ? colors.gold : colors.textMuted}
            accessibilityLabel={t('directory.visible.title')}
          />
        </View>
        <Text style={styles.switchText}>{t('directory.visible.explain')}</Text>
      </GlassCard>

      <DirectoryNotice />

      {/* M315: the picture his card wears; the page behind it uploads his own photo or picks another face. */}
      <PressScale onPress={() => router.push('/picture' as Href)} accessibilityRole="button" accessibilityLabel={t('account.picture.change')}>
        <GlassCard radius={radii.lg} style={styles.pictureRow}>
          <MemberFace card={preview} size={56} />
          <View style={styles.switchTexts}>
            <Text style={styles.switchTitle}>{t('account.picture.title')}</Text>
            <Text style={styles.switchState}>{t(picture?.source === 'photo' ? 'account.picture.sourcePhoto' : 'account.picture.rowHint')}</Text>
          </View>
          <Ionicons name="camera-outline" size={20} color={colors.goldLightText} />
        </GlassCard>
      </PressScale>

      {/* The QR opens nothing while the card is hidden, so it is not offered then. */}
      {shown && data.card ? (
        <FadeInView offset={12}>
          <GlassCard golden radius={radii.xl} style={styles.qrCard}>
            <Text style={styles.qrTitle}>{t('directory.qr.title')}</Text>
            <Text style={styles.qrName}>{data.account.name}</Text>
            <Text style={styles.qrJob}>{[data.account.personaLabel, data.account.jobTitle].filter(Boolean).join(' · ')}</Text>
            {/* The QR stays on white whatever the theme: the scanner's needs come first (same as the event ticket). */}
            <View style={styles.qrBox}>
              <CachedImage source={{ uri: data.card.qr }} style={styles.qr} resizeMode="contain" accessibilityLabel={t('directory.qr.label')} />
            </View>
            <Text style={styles.qrHint}>{t('directory.qr.hint')}</Text>
            <AppButton label={t('directory.qr.renew')} variant="outline" icon="refresh-outline" disabled={busy} onPress={confirmRenew} />
          </GlassCard>
        </FadeInView>
      ) : null}

      {/* M308: the whole card is what the introduced member reads; the caption says what everyone else reads. */}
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
      {data.listed ? <AppButton label={t('directory.me.leave')} variant="outline" icon="trash-outline" disabled={busy} onPress={confirmLeave} /> : null}
    </Screen>
  );
}

const styles = themedStyles(() => ({
  switchCard: { gap: spacing.sm, padding: spacing.md },
  pictureRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  switchTexts: { flex: 1, gap: 2 },
  switchTitle: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 25, color: colors.textPrimary, textAlign: textStart },
  switchState: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  switchStateOn: { color: colors.goldLightText },
  switchText: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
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
