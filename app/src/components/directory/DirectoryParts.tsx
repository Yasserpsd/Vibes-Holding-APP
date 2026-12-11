import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Linking, Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { directoryApi, useDirectoryRefresh, useMyDirectory, type CardView, type DirectoryCard, type MyDirectory, type ShareChoice, type SharedContact } from '@/api/directory';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { showAppDialog } from '@/components/AppDialog';
import { Chip } from '@/components/Chip';
import { FormField } from '@/components/FormField';
import { GlassCard, GoldGradient } from '@/components/lux';
import { PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { t } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { SUPPORT_WHATSAPP } from '@/lib/support';
import { openWhatsApp } from '@/lib/whatsapp';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

const NOTE_MAX = 200;

/**
 * M315 (owner, 2026-12-01: «عايز العلم شكله شيك وحلو ومميز… وميبقاش واكل الصورة كلها», then on the first try «العلم مش
 * مظبوط»): the member's country as a small round pin with a thin gold rim on the corner of the picture. The flag is
 * a PICTURE the server drew (a round crop of the real flag, `/flags/<code>.webp`), never an emoji: each system
 * draws a flag emoji its own way and off-centre, which is what the owner saw on the emulator.
 */
export function FlagPin({ uri, size, style }: { uri: string | undefined; size: number; style?: object }) {
  if (!uri) return null;
  return (
    <View style={[styles.pin, { width: size, height: size }, style]}>
      <CachedImage source={{ uri }} style={{ width: size - 3, height: size - 3, borderRadius: radii.pill }} />
    </View>
  );
}

/** M315: the gold mark of an annual membership. */
export function VipBadge({ style }: { style?: object }) {
  return (
    <GoldGradient style={[styles.vip, style]}>
      <Ionicons name="diamond" size={10} color={colors.goldInk} />
      <Text style={styles.vipText}>{t('directory.vip')}</Text>
    </GoldGradient>
  );
}

/** M315: the member's picture in a gold ring, the flag of his country on its lower corner. */
export function MemberFace({ card, size }: { card: Pick<DirectoryCard, 'name' | 'photo' | 'flag' | 'vip'>; size: number }) {
  return (
    <View style={{ width: size, height: size }}>
      <GoldGradient style={[styles.face, { width: size, height: size }]}>
        {card.photo ? (
          <CachedImage source={{ uri: card.photo }} style={{ width: size - 4, height: size - 4, borderRadius: radii.pill }} accessibilityLabel={card.name} />
        ) : (
          <Text style={styles.initial}>{card.name.trim().charAt(0)}</Text>
        )}
      </GoldGradient>
      <FlagPin uri={card.flag} size={Math.round(size * 0.36)} style={styles.facePin} />
    </View>
  );
}

/**
 * M315 (owner, 2026-12-01: «اللي يدخل الدليل يلاقي أشكال مميزه جدا و شيك… اعرف العضو ده منين بدون ما افتح الأكونت»):
 * one member as a picture tile of the directory's grid — the photo, «VIP» on a paying member, the flag of his
 * country under the picture, then the name and the category.
 */
export function MemberTile({ card, onPress }: { card: DirectoryCard; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} accessibilityRole="button" accessibilityLabel={card.vip ? `${card.name} · ${t('directory.vip')}` : card.name}>
      <GlassCard golden={card.vip === true} radius={radii.lg} style={styles.tile}>
        <View style={styles.tilePhotoBox}>
          {card.photo ? (
            <CachedImage source={{ uri: card.photo }} style={styles.tilePhoto} />
          ) : (
            <GoldGradient style={[styles.tilePhoto, styles.tileFallback]}>
              <Text style={styles.tileInitial}>{card.name.trim().charAt(0)}</Text>
            </GoldGradient>
          )}
          {card.vip ? <VipBadge style={styles.tileVip} /> : null}
          <FlagPin uri={card.flag} size={30} style={styles.tilePin} />
        </View>
        <Text style={styles.tileName} numberOfLines={2}>
          {card.name}
        </Text>
        <Text style={styles.tileJob} numberOfLines={1}>
          {card.personaLabel}
        </Text>
      </GlassCard>
    </PressScale>
  );
}

/** M315: the owner's notice, in plain sight wherever a member decides to appear or to ask. */
export function DirectoryNotice() {
  return (
    <View style={styles.notice}>
      <View style={styles.noticeHead}>
        <Ionicons name="alert-circle" size={18} color={colors.gold} />
        <Text style={styles.noticeTitle}>{t('directory.notice.title')}</Text>
      </View>
      <Text style={styles.noticeLead}>{t('directory.notice.accept')}</Text>
      <Text style={styles.noticeText}>{t('directory.notice.disclaimer')}</Text>
    </View>
  );
}

/** M295: one member as the directory shows him — only what he published himself. */
export function MemberCard({ card, onPress, large = false }: { card: DirectoryCard; onPress?: () => void; large?: boolean }) {
  const body = (
    <GlassCard golden={large} radius={radii.lg} style={styles.card}>
      <View style={styles.head}>
        <MemberFace card={card} size={large ? 84 : 56} />
        <View style={styles.headText}>
          {card.vip ? <VipBadge /> : null}
          <Text style={styles.name} numberOfLines={large ? 2 : 1}>
            {card.name}
          </Text>
          <Text style={styles.job} numberOfLines={large ? 3 : 1}>
            {[card.personaLabel, card.jobTitle].filter(Boolean).join(' · ')}
          </Text>
        </View>
        {onPress ? <Ionicons name={chevronForward()} size={18} color={colors.goldLightText} /> : null}
      </View>
      {card.headline ? (
        <Text style={styles.headline} numberOfLines={large ? undefined : 2}>
          {card.headline}
        </Text>
      ) : null}
      {card.interests.length ? (
        <View style={styles.tags}>
          {card.interests.map((interest) => (
            <View key={interest.key} style={styles.tag}>
              <Text style={styles.tagText}>{interest.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </GlassCard>
  );
  if (!onPress) return body;
  return (
    <PressScale onPress={onPress} accessibilityRole="button" accessibilityLabel={card.name}>
      {body}
    </PressScale>
  );
}

/**
 * M295b: the one detail a member still chooses to pass after an acceptance — his e-mail, off unless he ticks it
 * (his WhatsApp number passes by itself, and the screens say so in plain sight). The explanation opens on a tap
 * (owner's form rule: explanations only on tap).
 */
export function EmailShare({ label, value, onChange }: { label: string; value: ShareChoice; onChange: (next: ShareChoice) => void }) {
  const [explained, setExplained] = useState(false);
  return (
    <View style={styles.share}>
      <PressScale onPress={() => setExplained((open) => !open)} style={styles.shareLabelRow} accessibilityRole="button" accessibilityLabel={t('directory.share.why')}>
        <Text style={styles.shareLabel}>{label}</Text>
        <Ionicons name={explained ? 'information-circle' : 'information-circle-outline'} size={18} color={colors.goldLightText} />
      </PressScale>
      <View style={styles.tags}>
        <Chip label={t('directory.share.email')} selected={value.email} onPress={() => onChange({ email: !value.email })} />
      </View>
      {explained ? <Text style={styles.shareHint}>{t('directory.share.hint')}</Text> : null}
    </View>
  );
}

/** M352: the member's own WhatsApp message to the club's support line about another member (he sends it himself). */
function reportMember(name: string) {
  void openWhatsApp(SUPPORT_WHATSAPP, t('directory.report.opener', { other: name }));
}

/** After an acceptance: the detail the other member chose to pass, or the management's introduction. */
export function ContactActions({ contact, viaManagement, name }: { contact: SharedContact | null; viaManagement: boolean; name: string }) {
  const { me } = useAuth();
  if (!contact) return null;
  if (viaManagement) return <Notice tone="info" text={t('directory.requests.viaManagement')} />;
  return (
    <View style={styles.actions}>
      {contact.whatsapp ? (
        <AppButton label={t('directory.requests.whatsapp')} variant="whatsapp" icon="logo-whatsapp" onPress={() => void openWhatsApp(contact.whatsapp ?? '', t('directory.requests.waText', { name: me?.name ?? '', other: name }))} />
      ) : null}
      {contact.email ? <AppButton label={t('directory.requests.email')} variant="outline" icon="mail-outline" onPress={() => void Linking.openURL(`mailto:${contact.email}`).catch(() => undefined)} /> : null}
      {/* M352: the way to the club's team stays beside the opened contact for as long as it is open. */}
      <PressScale onPress={() => reportMember(name)} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('directory.report.link')}>
        <Text style={styles.report}>{t('directory.report.link')}</Text>
      </PressScale>
    </View>
  );
}

/** What my acceptance passes, in words: my number when my account holds a proven one, my e-mail when I ticked it. */
export function sharedWords(mine: MyDirectory | undefined): string {
  const words = [...(mine?.numberPasses ? [t('directory.share.yourWhatsapp')] : []), ...(mine?.profile?.share.email ? [t('directory.share.yourEmail')] : [])];
  return words.join(t('directory.share.and'));
}

/**
 * Accept or decline with one confirmation that says exactly what will pass. `after` runs once the server answered
 * and the lists were read again; `onDeclined` (M327) runs right after a decline, BEFORE that read — the requester's
 * profile closes itself there, so it never redraws as a card of a stranger.
 */
export function useDecide(after?: () => void, onDeclined?: () => void) {
  const refresh = useDirectoryRefresh();
  const mine = useMyDirectory(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (id: string, accept: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await directoryApi.decide(id, accept);
      if (!accept) onDeclined?.();
      await refresh();
      after?.();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const decide = (id: string, name: string, accept: boolean) => {
    const passes = sharedWords(mine.data);
    if (!accept) {
      showAppDialog({
        title: t('directory.requests.declineTitle'),
        message: t('directory.requests.declineText'),
        actions: [
          { label: t('directory.requests.decline'), style: 'destructive', onPress: () => void run(id, false) },
          { label: t('common.cancel'), style: 'cancel' },
        ],
      });
      return;
    }
    // M352 (owner, 2026-12-11, after a member's complaint): before he accepts he reads that the contact is for
    // business only and where to report a breach — the support number in words, and a button that opens it.
    const what = passes ? t('directory.requests.acceptPasses', { name, what: passes }) : t('directory.requests.acceptNothing', { name });
    showAppDialog({
      tone: 'notice',
      title: t('directory.requests.acceptTitle'),
      message: `${what}\n\n${t('directory.requests.acceptNotice', { number: `\u200E${SUPPORT_WHATSAPP}\u200E` })}`,
      actions: [
        { label: t('directory.requests.accept'), style: 'default', onPress: () => void run(id, true) },
        { label: t('directory.report.button'), style: 'destructive', onPress: () => reportMember(name) },
        { label: t('common.cancel'), style: 'cancel' },
      ],
    });
  };

  return { decide, busy, error };
}

/** Under a member's card: «طلب تعارف» in one tap, or where the two of them already stand. */
export function IntroAction({ view }: { view: CardView }) {
  const refresh = useDirectoryRefresh();
  const mine = useMyDirectory(true);
  const answer = useDecide();
  const [extras, setExtras] = useState(false);
  const [note, setNote] = useState('');
  const [share, setShare] = useState<ShareChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // His own directory choice is the starting point; a member who is not listed starts with the e-mail unticked.
  const chosen = share ?? mine.data?.profile?.share ?? { email: false };

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await directoryApi.ask(view.card.id, note.trim(), chosen);
      setSent(true);
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  // M352 (owner, 2026-12-11: «يظهر له تحذير كده كبير»): no request leaves without the business-only notice. Its
  // only way forward is the pledge button; the back key and a tap outside send nothing.
  const confirm = () =>
    showAppDialog({
      tone: 'warning',
      title: t('directory.pledge.title'),
      message: t('directory.pledge.text'),
      actions: [
        { label: t('directory.pledge.confirm'), style: 'default', onPress: () => void send() },
        { label: t('common.cancel'), style: 'cancel' },
      ],
    });

  if (view.relation === 'accepted') {
    return (
      <View style={styles.actions}>
        <Notice tone="success" text={t('directory.card.accepted')} />
        <ContactActions contact={view.contact} viaManagement={view.viaManagement} name={view.card.name} />
      </View>
    );
  }
  if (view.relation === 'sent' || sent) return <Notice tone="info" text={sent ? t('directory.ask.done') : t('directory.card.sent')} />;
  if (view.relation === 'incoming' && view.requestId) {
    const id = view.requestId;
    return (
      <View style={styles.actions}>
        <Notice tone="info" text={t('directory.card.incoming')} />
        {answer.error ? <Notice tone="warning" text={answer.error} /> : null}
        <AppButton label={t('directory.requests.accept')} icon="checkmark-circle-outline" loading={answer.busy} onPress={() => answer.decide(id, view.card.name, true)} />
        <AppButton label={t('directory.requests.decline')} variant="outline" disabled={answer.busy} onPress={() => answer.decide(id, view.card.name, false)} />
      </View>
    );
  }
  if (view.canAsk === false) return <Notice tone="info" text={t('directory.card.notAskable')} />;
  return (
    <View style={styles.actions}>
      {error ? <Notice tone="warning" text={error} /> : null}
      {extras ? (
        <>
          <FormField label={t('directory.ask.note')} hint={t('directory.ask.noteHint')} value={note} onChangeText={setNote} maxLength={NOTE_MAX} multiline />
          <EmailShare label={t('directory.ask.share')} value={chosen} onChange={setShare} />
        </>
      ) : null}
      {/* M295b: said before he sends, always in sight — an acceptance passes his WhatsApp number without a tick. */}
      {mine.data ? <Text style={styles.passes}>{t(mine.data.numberPasses ? 'directory.ask.numberNote' : 'directory.ask.numberMissing')}</Text> : null}
      <AppButton label={t('directory.card.ask')} icon="people-outline" loading={busy} onPress={confirm} />
      {extras ? null : (
        <PressScale onPress={() => setExtras(true)} accessibilityRole="button" accessibilityLabel={t('directory.ask.more')}>
          <Text style={styles.more}>{t('directory.ask.more')}</Text>
        </PressScale>
      )}
      {mine.data ? <Text style={styles.left}>{t('directory.ask.left', { left: mine.data.daily.left, limit: mine.data.daily.limit })}</Text> : null}
    </View>
  );
}

const styles = themedStyles(() => ({
  card: { gap: spacing.sm, padding: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  face: { borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  pin: { borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.gold },
  facePin: { position: 'absolute', bottom: -2, end: -2 },
  vip: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 3, paddingVertical: 2, paddingHorizontal: 8, borderRadius: radii.pill, overflow: 'hidden' },
  vipText: { fontFamily: fonts.bold, fontSize: 11, lineHeight: 16, letterSpacing: 1, color: colors.goldInk },
  tile: { padding: spacing.sm, gap: 4 },
  tilePhotoBox: { borderRadius: radii.md, overflow: 'hidden' },
  tilePhoto: { width: '100%', aspectRatio: 1, borderRadius: radii.md, backgroundColor: colors.surfaceElevated },
  tileFallback: { alignItems: 'center', justifyContent: 'center' },
  tileInitial: { fontFamily: fonts.bold, fontSize: 44, lineHeight: 60, color: colors.goldInk },
  tileVip: { position: 'absolute', top: 6, start: 6 },
  tilePin: { position: 'absolute', bottom: 6, end: 6 },
  tileName: { fontFamily: fonts.bold, fontSize: 14, lineHeight: 22, color: colors.textPrimary, textAlign: 'center', marginTop: 4 },
  tileJob: { ...typography.caption, color: colors.goldLightText, textAlign: 'center' },
  notice: { gap: 4, padding: spacing.md, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.borderGold, backgroundColor: colors.goldFaint },
  noticeHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  noticeTitle: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 24, color: colors.goldLightText, textAlign: textStart },
  noticeLead: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 22, color: colors.textPrimary, textAlign: textStart },
  noticeText: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  initial: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 28, color: colors.goldInk },
  headText: { flex: 1, gap: 2 },
  name: { ...typography.subtitle, color: colors.textPrimary, textAlign: textStart },
  job: { ...typography.caption, color: colors.goldLightText, textAlign: textStart },
  headline: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  tag: { paddingVertical: 3, paddingHorizontal: spacing.sm, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  tagText: { ...typography.caption, color: colors.goldLightText },
  share: { gap: spacing.sm },
  shareLabelRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  shareLabel: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 22, color: colors.textPrimary, textAlign: textStart, flexShrink: 1 },
  shareHint: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  actions: { gap: spacing.sm },
  passes: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  more: { ...typography.caption, fontFamily: fonts.medium, color: colors.goldLightText, textAlign: 'center', paddingVertical: spacing.xs },
  left: { ...typography.caption, color: colors.textMuted, textAlign: 'center' },
  report: { ...typography.caption, fontFamily: fonts.medium, color: colors.danger, textAlign: 'center', paddingVertical: spacing.xs },
}));
