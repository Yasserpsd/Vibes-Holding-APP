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
import { openWhatsApp } from '@/lib/whatsapp';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const NOTE_MAX = 200;

/** M295: one member as the directory shows him — only what he published himself. */
export function MemberCard({ card, onPress, large = false }: { card: DirectoryCard; onPress?: () => void; large?: boolean }) {
  const body = (
    <GlassCard golden={large} radius={radii.lg} style={styles.card}>
      <View style={styles.head}>
        <GoldGradient style={styles.face}>
          <Text style={styles.initial}>{card.name.trim().charAt(0)}</Text>
        </GoldGradient>
        <View style={styles.headText}>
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

/** After an acceptance: the detail the other member chose to pass, or the management's introduction. */
export function ContactActions({ contact, viaManagement, name }: { contact: SharedContact | null; viaManagement: boolean; name: string }) {
  const { me } = useAuth();
  if (!contact) return null;
  if (viaManagement) return <Notice tone="info" text={t('directory.requests.viaManagement')} />;
  return (
    <View style={styles.actions}>
      {contact.whatsapp ? (
        <AppButton label={t('directory.requests.whatsapp')} icon="logo-whatsapp" onPress={() => void openWhatsApp(contact.whatsapp ?? '', t('directory.requests.waText', { name: me?.name ?? '', other: name }))} />
      ) : null}
      {contact.email ? <AppButton label={t('directory.requests.email')} variant="outline" icon="mail-outline" onPress={() => void Linking.openURL(`mailto:${contact.email}`).catch(() => undefined)} /> : null}
    </View>
  );
}

/** What my acceptance passes, in words: my number when my account holds a proven one, my e-mail when I ticked it. */
export function sharedWords(mine: MyDirectory | undefined): string {
  const words = [...(mine?.numberPasses ? [t('directory.share.yourWhatsapp')] : []), ...(mine?.profile?.share.email ? [t('directory.share.yourEmail')] : [])];
  return words.join(t('directory.share.and'));
}

/** Accept or decline with one confirmation that says exactly what will pass. `after` runs once the server answered. */
export function useDecide(after?: () => void) {
  const refresh = useDirectoryRefresh();
  const mine = useMyDirectory(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (id: string, accept: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await directoryApi.decide(id, accept);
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
    showAppDialog({
      title: accept ? t('directory.requests.acceptTitle') : t('directory.requests.declineTitle'),
      message: accept ? (passes ? t('directory.requests.acceptPasses', { name, what: passes }) : t('directory.requests.acceptNothing', { name })) : t('directory.requests.declineText'),
      actions: [
        { label: accept ? t('directory.requests.accept') : t('directory.requests.decline'), style: accept ? 'default' : 'destructive', onPress: () => void run(id, accept) },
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
      <AppButton label={t('directory.card.ask')} icon="people-outline" loading={busy} onPress={() => void send()} />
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
  face: { width: 48, height: 48, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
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
}));
