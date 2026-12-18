import { useState } from 'react';
import { Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { pictureApi, type MyPicture, type PictureCandidate } from '@/api/picture';
import { AppButton } from '@/components/AppButton';
import { t } from '@/i18n';
import { canPickPhoto, canTakePhoto, pickPhoto, sendPhoto, takePhoto } from '@/lib/memberPhoto';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, spacing } from '@/theme/tokens';

type Props = {
  /** A picture he already has (M366), offered first. */
  candidate?: PictureCandidate | null;
  /** The labels of a member who already wears his own photo («تغيير…»). */
  hasPhoto?: boolean;
  /** A choice is being sent (the caller may hide its own buttons meanwhile). */
  onBusy?: (busy: boolean) => void;
  onDone: (next: MyPicture) => void | Promise<void>;
};

/**
 * M366 (owner, 2026-12-18: «اننا نستخدم الصورة ده في حسابه او يتصور صورة تانية يرفعها علي حسابه او يختار من الجوال»):
 * the three ways to a real photo, the same in the popup and on «صورتي» — «استخدم هذه الصورة» (only when one was
 * found), «التقط صورة» (only on a binary that may open the camera) and «اختر من الجوال». Nothing is drawn when the
 * phone offers none of them.
 */
export function PhotoChoices({ candidate, hasPhoto = false, onBusy, onDone }: Props) {
  const [busy, setBusy] = useState<'use' | 'camera' | 'library' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const camera = canTakePhoto();

  const run = async (mark: 'use' | 'camera' | 'library', work: () => Promise<MyPicture | null>) => {
    if (busy) return;
    setBusy(mark);
    onBusy?.(true);
    setError(null);
    try {
      const next = await work();
      if (next) await onDone(next);
    } catch (failure) {
      setError(errorMessage(failure) || t('account.picture.failed'));
    } finally {
      setBusy(null);
      onBusy?.(false);
    }
  };

  if (!candidate && !canPickPhoto) return null;
  return (
    <View style={styles.wrap}>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {candidate ? <AppButton label={t('account.picture.use')} icon="checkmark-circle-outline" loading={busy === 'use'} disabled={Boolean(busy)} onPress={() => void run('use', () => pictureApi.use(candidate))} /> : null}
      {camera ? (
        <AppButton
          label={t('account.picture.camera')}
          icon="camera-outline"
          variant={candidate ? 'outline' : 'primary'}
          loading={busy === 'camera'}
          disabled={Boolean(busy)}
          onPress={() =>
            void run('camera', async () => {
              const picked = await takePhoto();
              return picked ? sendPhoto(picked) : null;
            })
          }
        />
      ) : null}
      {canPickPhoto ? (
        <AppButton
          label={t(camera || candidate ? 'account.picture.library' : hasPhoto ? 'account.picture.replace' : 'account.picture.upload')}
          icon="images-outline"
          variant={candidate || camera ? 'outline' : 'primary'}
          loading={busy === 'library'}
          disabled={Boolean(busy)}
          onPress={() =>
            void run('library', async () => {
              const picked = await pickPhoto();
              return picked ? sendPhoto(picked) : null;
            })
          }
        />
      ) : null}
    </View>
  );
}

const styles = themedStyles(() => ({
  wrap: { gap: spacing.sm, alignSelf: 'stretch' },
  error: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 20, color: colors.danger, textAlign: 'center' },
}));
