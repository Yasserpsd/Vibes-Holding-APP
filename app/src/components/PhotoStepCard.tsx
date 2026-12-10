import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';

import { useChecklist, useSatisfaction } from '@/api/journey';
import { useMyPicture } from '@/api/picture';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { CachedImage } from '@/components/CachedImage';
import { GlassCard } from '@/components/lux';
import { FadeInView } from '@/components/motion';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { closePhotoStep, photoStepOwed } from '@/lib/photoStep';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing } from '@/theme/tokens';

/**
 * M350 (owner, 2026-12-10: «خلي في خطوة بعد ما يخلص تسجيل براحته خالص انه يطلع انه يرفع صورته حتي يتعرف عليه
 * الأعضاء… بعد ما يخلص تسجيل خالص ويدخل علي التطبيق»): the optional photo step of a NEW account. The sign-up is
 * untouched; once the account exists and the home is open, ONE quiet card under the hero offers «رفع صورتي الآن»
 * (the existing «صورتي» screen — the only uploader) or «لاحقًا».
 *
 * A card, not a popup, on purpose: right after a sign-up the member already meets the intro film, «اهتماماتي» and the
 * notifications question — a fourth thing opening by itself would bury him. The card waits under them, shows the face
 * the club gave him, and leaves for good on «لاحقًا», on his own photo, or two weeks after the sign-up. It is owed to
 * a registration made on this phone only (lib/photoStep), so no older account ever sees it, and it gives way to the
 * home's other one-time cards (the satisfaction question, the paid member's steps) — one at a time.
 */
export function PhotoStepCard() {
  const router = useRouter();
  const { status, me, confirmed } = useAuth();
  const account = status === 'signedIn' && confirmed && me ? String(me.id) : null;
  /** The account the step is owed to (read from the phone's store); null = not owed, or not read yet. */
  const [owedTo, setOwedTo] = useState<string | null>(null);

  useEffect(() => {
    if (!account) return undefined;
    let alive = true;
    void photoStepOwed(account).then((owed) => {
      if (alive) setOwedTo(owed ? account : null);
    });
    return () => {
      alive = false;
    };
  }, [account]);

  const owed = account !== null && owedTo === account;
  const picture = useMyPicture(owed).data;
  const steps = useChecklist(owed).data?.checklist;
  const questions = useSatisfaction(owed).data;
  const hasPhoto = picture?.source === 'photo';

  // His own photo is up (uploaded here, or from «حسابي»): the step is done and never returns.
  useEffect(() => {
    if (owed && account && hasPhoto) closePhotoStep(account);
  }, [owed, account, hasPhoto]);

  if (!owed || !account || !picture || hasPhoto) return null;
  // One card at a time under the hero.
  if (steps?.steps.some((step) => !step.done) || (questions?.enabled && questions.items.length > 0)) return null;

  const later = () => {
    closePhotoStep(account);
    setOwedTo(null);
  };

  return (
    <FadeInView delay={160}>
      <GlassCard golden radius={radii.xl} style={styles.card}>
        <View style={styles.head}>
          <View>
            {picture.url ? <CachedImage source={{ uri: picture.url }} style={styles.photo} /> : <View style={styles.photo} />}
            <View style={styles.badge}>
              <Ionicons name="camera" size={12} color={colors.goldInk} />
            </View>
          </View>
          <Text style={styles.title}>{t('account.picture.step.title')}</Text>
        </View>
        <View style={styles.actions}>
          <AppButton label={t('account.picture.step.upload')} icon="camera-outline" style={styles.main} onPress={() => router.push('/picture' as Href)} />
          <AppButton label={t('account.picture.step.later')} variant="outline" onPress={later} />
        </View>
      </GlassCard>
    </FadeInView>
  );
}

const styles = themedStyles(() => ({
  card: { padding: spacing.md, gap: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  photo: { width: 56, height: 56, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGold, backgroundColor: colors.surfaceElevated },
  badge: { position: 'absolute', bottom: -2, end: -2, width: 22, height: 22, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.gold, borderWidth: 2, borderColor: colors.surface },
  title: { flex: 1, fontFamily: fonts.bold, fontSize: 15, lineHeight: 24, color: colors.goldLightText, textAlign: textStart },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  main: { flex: 1 },
}));
