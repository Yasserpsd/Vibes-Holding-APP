import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { pictureApi, useMyPicture, usePictureRefresh, usePictureSuggestion, type MyPicture } from '@/api/picture';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { FlagPin } from '@/components/directory/DirectoryParts';
import { GlassCard, GoldGradient } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { PhotoChoices } from '@/components/PhotoChoices';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';
import { canPickPhoto } from '@/lib/memberPhoto';

/**
 * M315 (owner, 2026-12-01: «لازم كل اكونت ليه صورة… يقدر يغيرها او يرفع صورته… والأفضل تنصحه يرفع صورته عشان تظهر
 * للأعضاء»): the account's picture. Every account already wears a face of its country; here the member uploads his
 * own photo (the advice at the top) or picks another face of the club's library. Open to every signed-in account.
 *
 * M366: the three ways to a real photo (lib/memberPhoto, components/PhotoChoices) — a picture he already has, the
 * camera on a 2.0.1+ binary, and the phone's photos — lead the page while he wears a library face.
 */

export default function PictureScreen() {
  const { status } = useAuth();
  const mine = useMyPicture(status === 'signedIn');

  if (status === 'guest') {
    return (
      <Screen title={t('account.picture.title')}>
        <LockedNotice text={t('account.picture.guest')} guest />
      </Screen>
    );
  }
  if (!mine.data) {
    return (
      <Screen title={t('account.picture.title')}>
        <StateView loading={status === 'loading' || mine.isLoading} error={mine.error} onRetry={() => void mine.refetch()} />
      </Screen>
    );
  }
  return <Picture data={mine.data} />;
}

function Picture({ data }: { data: MyPicture }) {
  const refresh = usePictureRefresh();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [all, setAll] = useState(false);
  const suggestion = usePictureSuggestion(data.source !== 'photo').data;
  const candidate = data.source === 'photo' ? null : (suggestion?.candidate ?? null);

  const act = async (mark: string, work: () => Promise<MyPicture | null>) => {
    if (busy) return;
    setBusy(mark);
    setError(null);
    setDone(false);
    try {
      const next = await work();
      if (next) {
        await refresh(next);
        setDone(true);
      }
    } catch (failure) {
      setError(errorMessage(failure) || t('account.picture.failed'));
    } finally {
      setBusy(null);
    }
  };

  // His country's faces lead the library; the rest opens on a tap so the page stays short.
  const faces = all ? data.library : data.library.slice(0, 24);

  return (
    <Screen title={t('account.picture.title')}>
      {done ? <Notice tone="success" text={t('account.picture.saved')} /> : null}
      {error ? <Notice tone="warning" text={error} /> : null}

      <GlassCard golden radius={radii.xl} style={styles.current}>
        <View>
          <GoldGradient style={styles.ring}>{data.url ? <CachedImage source={{ uri: data.url }} style={styles.photo} /> : <Ionicons name="person" size={64} color={colors.goldInk} />}</GoldGradient>
          <FlagPin uri={data.flag} size={38} style={styles.pin} />
        </View>
        <Text style={styles.state}>{t(data.source === 'photo' ? 'account.picture.sourcePhoto' : data.source === 'library' ? 'account.picture.sourceLibrary' : 'account.picture.sourceAuto')}</Text>
      </GlassCard>

      <View style={styles.advice}>
        <Ionicons name="sparkles-outline" size={18} color={colors.gold} />
        <Text style={styles.adviceText}>{t('account.picture.advice')}</Text>
      </View>

      {candidate ? (
        <View style={styles.found}>
          <CachedImage source={{ uri: candidate.url }} style={styles.foundPhoto} />
          <View style={styles.foundText}>
            <Text style={styles.foundTitle}>{t('account.picture.offer.found')}</Text>
            <Text style={styles.hint}>{t(candidate.from === 'files' ? 'account.picture.fromFiles' : 'account.picture.fromGoogle')}</Text>
          </View>
        </View>
      ) : null}
      {candidate || canPickPhoto ? (
        <PhotoChoices
          candidate={candidate}
          hasPhoto={data.source === 'photo'}
          onBusy={(value) => setBusy(value ? 'choices' : null)}
          onDone={async (next) => {
            setError(null);
            await refresh(next);
            setDone(true);
          }}
        />
      ) : (
        <Notice tone="info" text={t('account.picture.unavailable')} />
      )}
      {data.source === 'photo' ? <AppButton label={t('account.picture.remove')} variant="outline" icon="trash-outline" loading={busy === 'remove'} disabled={Boolean(busy)} onPress={() => void act('remove', () => pictureApi.removePhoto())} /> : null}

      <Text style={styles.section}>{t('account.picture.choose')}</Text>
      <Text style={styles.hint}>{t('account.picture.kindHint')}</Text>
      <View style={styles.grid}>
        {faces.map((face) => {
          const selected = data.source !== 'photo' && data.avatar === face.id;
          return (
            <View key={face.id} style={styles.cell}>
              <PressScale disabled={Boolean(busy)} onPress={() => void act(face.id, () => pictureApi.choose(face.id))} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={t('account.picture.face')}>
              <View style={[styles.faceBox, selected && styles.faceSelected]}>
                <CachedImage source={{ uri: face.thumb }} style={styles.face} />
                {busy === face.id ? (
                  <View style={styles.faceBusy}>
                    <ActivityIndicator color={colors.gold} />
                  </View>
                ) : null}
                {selected ? (
                  <View style={styles.tick}>
                    <Ionicons name="checkmark" size={12} color={colors.goldInk} />
                  </View>
                ) : null}
              </View>
              </PressScale>
            </View>
          );
        })}
      </View>
      {!all && data.library.length > faces.length ? <AppButton label={t('account.picture.more')} variant="outline" icon="chevron-down-outline" onPress={() => setAll(true)} /> : null}
    </Screen>
  );
}

const styles = themedStyles(() => ({
  current: { alignItems: 'center', gap: spacing.sm, padding: spacing.lg },
  ring: { width: 148, height: 148, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  photo: { width: 142, height: 142, borderRadius: radii.pill, backgroundColor: colors.surfaceElevated },
  pin: { position: 'absolute', bottom: 2, end: 2 },
  state: { ...typography.caption, color: colors.textSecondary, textAlign: 'center' },
  advice: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, padding: spacing.md, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.borderGold, backgroundColor: colors.goldFaint },
  adviceText: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 22, color: colors.textPrimary, textAlign: textStart, flex: 1 },
  section: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 26, color: colors.goldLightText, textAlign: textStart, marginTop: spacing.sm },
  hint: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  found: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.borderGold },
  foundPhoto: { width: 64, height: 64, borderRadius: radii.pill, backgroundColor: colors.surfaceElevated },
  foundText: { flex: 1, gap: 2 },
  foundTitle: { fontFamily: fonts.semiBold, fontSize: 15, lineHeight: 24, color: colors.textPrimary, textAlign: textStart },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.sm },
  cell: { width: '23%' },
  faceBox: { width: '100%', borderRadius: radii.lg, overflow: 'hidden', borderWidth: 2, borderColor: 'transparent' },
  faceSelected: { borderColor: colors.gold },
  face: { width: '100%', aspectRatio: 1, backgroundColor: colors.surfaceElevated },
  faceBusy: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.45)' },
  tick: { position: 'absolute', top: 4, end: 4, width: 18, height: 18, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.gold },
}));
