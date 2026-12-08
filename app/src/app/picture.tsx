import Ionicons from '@expo/vector-icons/Ionicons';
import { requireOptionalNativeModule } from 'expo';
import * as FileSystem from 'expo-file-system/legacy';
import { useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { PHOTO_MAX_BYTES, pictureApi, useMyPicture, usePictureRefresh, type MyPicture } from '@/api/picture';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { FlagPin } from '@/components/directory/DirectoryParts';
import { GlassCard, GoldGradient } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

/**
 * M315 (owner, 2026-12-01: «لازم كل اكونت ليه صورة… يقدر يغيرها او يرفع صورته… والأفضل تنصحه يرفع صورته عشان تظهر
 * للأعضاء»): the account's picture. Every account already wears a face of its country; here the member uploads his
 * own photo (the advice at the top) or picks another face of the club's library. Open to every signed-in account.
 *
 * The photo picker is native and arrived with the 1.4.0 binaries; an older binary falls back to the document
 * picker it already has, and one without either says so quietly (a missing native module must never be required).
 */
const imagePicker = requireOptionalNativeModule('ExponentImagePicker')
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('expo-image-picker') as typeof import('expo-image-picker'))
  : null;
const documentPicker = requireOptionalNativeModule('ExpoDocumentPicker')
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('expo-document-picker') as typeof import('expo-document-picker'))
  : null;

const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };

type Picked = { uri: string; mimeType: string; size: number };

/** One picture from the phone: the photo library (cut square and shrunk by the system) or, on an older binary, a file. */
async function pickPhoto(): Promise<Picked | null> {
  if (imagePicker) {
    const result = await imagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.8 });
    const asset = result.canceled ? null : result.assets[0];
    if (!asset) return null;
    return { uri: asset.uri, mimeType: asset.mimeType && Object.values(TYPES).includes(asset.mimeType) ? asset.mimeType : 'image/jpeg', size: asset.fileSize ?? 0 };
  }
  if (!documentPicker) return null;
  const result = await documentPicker.getDocumentAsync({ type: ['image/jpeg', 'image/png'], copyToCacheDirectory: true, multiple: false });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  const extension = (asset.name.split('.').pop() ?? '').toLowerCase();
  return { uri: asset.uri, mimeType: asset.mimeType && Object.values(TYPES).includes(asset.mimeType) ? asset.mimeType : (TYPES[extension] ?? 'image/jpeg'), size: asset.size ?? 0 };
}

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
  const canUpload = Boolean(imagePicker ?? documentPicker);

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

  const upload = () =>
    act('upload', async () => {
      const picked = await pickPhoto();
      if (!picked) return null;
      if (picked.size > PHOTO_MAX_BYTES) throw new Error(t('account.picture.tooBig'));
      const body = await FileSystem.readAsStringAsync(picked.uri, { encoding: FileSystem.EncodingType.Base64 });
      if (body.length * 0.75 > PHOTO_MAX_BYTES) throw new Error(t('account.picture.tooBig'));
      return pictureApi.upload(picked.mimeType, body);
    });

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

      {canUpload ? (
        <AppButton label={t(data.source === 'photo' ? 'account.picture.replace' : 'account.picture.upload')} icon="camera-outline" loading={busy === 'upload'} disabled={Boolean(busy)} onPress={() => void upload()} />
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
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.sm },
  cell: { width: '23%' },
  faceBox: { width: '100%', borderRadius: radii.lg, overflow: 'hidden', borderWidth: 2, borderColor: 'transparent' },
  faceSelected: { borderColor: colors.gold },
  face: { width: '100%', aspectRatio: 1, backgroundColor: colors.surfaceElevated },
  faceBusy: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.45)' },
  tick: { position: 'absolute', top: 4, end: 4, width: 18, height: 18, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.gold },
}));
