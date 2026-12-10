import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Linking, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, errorMessage } from '@/api/client';
import { projectAccessKey, projectsApi, useProjectAccess } from '@/api/queries';
import type { ProjectAccess, ProjectContact, ProjectsBalance } from '@/api/types';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { showMembershipGate } from '@/components/MembershipGate';
import { entranceDelay, FadeInView, PopIn, PressScale, Sheen, useCountUp } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { isProfileGate, ProfileGateNotice } from '@/components/ProfileGate';
import { hubText, t } from '@/i18n';
import { arrowForward, chevronForward, textStart } from '@/i18n/direction';
import { trackProjectUnlock } from '@/lib/adsAttribution';
import { formatNumber } from '@/lib/format';
import type { IoniconName } from '@/lib/icons';
import { openLink } from '@/lib/openLink';
import { useScreenShield } from '@/lib/screenShield';
import { openWhatsApp } from '@/lib/whatsapp';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, shadows, spacing, typography } from '@/theme/tokens';

type Props = { projectId: string; projectTitle: string; hasPitchDeck: boolean; autoStart?: boolean };

/**
 * Unlocking a project: رصيد بنك المشاريع left, a confirm sheet, then the founder's contact data and pitch deck exactly
 * as the server answers them for this member (CLAUDE.md rule 4). Nothing is written to the device: the data lives
 * in the session's query cache only, keyed by account, dropped when the page closes and on sign-out.
 * M35 framed the same flow as «تواصل مع المؤسس مباشرة»; `autoStart` opens the confirm sheet for a member
 * who arrived through that button — the deduction still never happens without his confirmation.
 */
export function ProjectUnlock({ projectId, projectTitle, hasPitchDeck, autoStart = false }: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { status, me } = useAuth();
  const account = status === 'signedIn' ? `${me?.id ?? 'me'}:${me?.membership.status ?? ''}` : null;
  const query = useProjectAccess(projectId, account);
  const [confirming, setConfirming] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gated, setGated] = useState(false);
  const autoStarted = useRef(false);
  // A second tap in the same frame passes the `unlocking` state (it updates after the render): the ref closes that gap.
  const inFlight = useRef(false);
  const accessState = query.data?.state;
  useEffect(() => {
    if (!autoStart || autoStarted.current || accessState !== 'can_unlock') return;
    autoStarted.current = true;
    setConfirming(true);
  }, [autoStart, accessState]);

  if (status === 'loading') return null;
  if (status === 'guest') {
    return (
      <Frame icon="lock-closed-outline" text={t('unlock.guest')}>
        <AppButton label={t('auth.login.title')} icon="log-in-outline" onPress={() => router.push('/auth/login')} />
      </Frame>
    );
  }
  if (query.isPending) {
    return (
      <Frame icon="lock-closed-outline" text={t('unlock.checking')}>
        <ActivityIndicator color={colors.gold} />
      </Frame>
    );
  }
  const access = query.data;
  if (!access) {
    // A server that does not know the route yet (deployed after this update): stay quiet, the page works without it.
    if (query.error instanceof ApiError && query.error.status === 404) return <Frame icon="time-outline" text={t('unlock.notAvailable')} quiet />;
    return (
      <Frame icon="cloud-offline-outline" text={query.error ? errorMessage(query.error) : t('unlock.checkFailed')}>
        <AppButton label={t('common.retry')} variant="outline" icon="refresh-outline" onPress={() => void query.refetch()} />
      </Frame>
    );
  }

  const unlock = async () => {
    if (unlocking || inFlight.current) return;
    inFlight.current = true;
    setUnlocking(true);
    setError(null);
    try {
      const result = await projectsApi.unlock(projectId);
      if (!result.already) trackProjectUnlock(projectId);
      // The answer goes where the access answer lives, so both leave the memory together.
      queryClient.setQueryData<ProjectAccess>(projectAccessKey(projectId, account ?? ''), (previous) => ({
        state: 'unlocked',
        isMember: true,
        balance: previous?.balance ? { ...previous.balance, left: result.left, used: previous.balance.used + (result.already ? 0 : 1) } : null,
        contact: result.contact,
        message: null,
      }));
      setConfirming(false);
    } catch (cause) {
      setConfirming(false);
      setError(errorMessage(cause));
      setGated(isProfileGate(cause));
      // The balance ran out, the membership lapsed, the project became golden meanwhile, or the answer got lost on the
      // way after the server already took the project: read the state again so the page shows what the server holds.
      if (!isProfileGate(cause)) void query.refetch();
    } finally {
      inFlight.current = false;
      setUnlocking(false);
    }
  };

  switch (access.state) {
    // Golden projects cost nothing: their partner page button is already on the project page.
    case 'golden':
      return null;
    case 'not_member':
      return (
        <Frame icon="ribbon-outline" text={hubText(access.message, 'unlock.membersOnly')}>
          {/* M120 (owner): the lock answers with the subscribe popup — price and pay in one tap. */}
          <AppButton label={t('gate.activateNow')} icon="ribbon-outline" onPress={showMembershipGate} />
        </Frame>
      );
    case 'unavailable':
      return <Frame icon="time-outline" text={hubText(access.message, 'unlock.later')} quiet />;
    case 'exhausted':
      return (
        <Frame icon="wallet-outline" text={t('unlock.used')}>
          {access.balance ? <BalanceRow balance={access.balance} /> : null}
        </Frame>
      );
    case 'unlocked':
      return <UnlockedBox contact={access.contact} balance={access.balance} projectTitle={projectTitle} />;
    case 'can_unlock':
      return (
        <Frame
          icon="lock-closed-outline"
          text={hasPitchDeck ? t('unlock.promptWithDeck') : t('unlock.prompt')}
        >
          {access.balance ? <BalanceRow balance={access.balance} /> : null}
          <AppButton label={t('unlock.open')} icon="lock-open-outline" onPress={() => setConfirming(true)} />
          {error ? (
            <FadeInView offset={8}>
              {/* M109i: the complete-profile refusal comes with its own door to the editor. */}
              {gated ? <ProfileGateNotice text={error} /> : <Notice tone="warning" text={error} support />}
            </FadeInView>
          ) : null}
          <ConfirmSheet
            visible={confirming}
            busy={unlocking}
            projectTitle={projectTitle}
            balance={access.balance}
            onConfirm={() => void unlock()}
            onClose={() => (unlocking ? undefined : setConfirming(false))}
          />
        </Frame>
      );
    default:
      return null;
  }
}

function Frame({ icon, text, quiet = false, children }: { icon: IoniconName; text: string; quiet?: boolean; children?: ReactNode }) {
  return (
    <GlassCard golden={!quiet} radius={radii.lg} style={styles.box}>
      <View style={styles.row}>
        <Ionicons name={icon} size={20} color={quiet ? colors.textMuted : colors.goldLightText} />
        <Text style={[styles.text, quiet && styles.textQuiet]}>{text}</Text>
      </View>
      {children}
    </GlassCard>
  );
}

/** The emotional peak: the founder's data revealed under a golden glow, a sheen crossing the card. */
function UnlockedBox({ contact, balance, projectTitle }: { contact: ProjectContact | null; balance: ProjectsBalance | null; projectTitle: string }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  return (
    <GlassCard golden radius={radii.lg} style={styles.boxUnlocked}>
      <View
        style={styles.box}
        onLayout={(event) => setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
      >
        <View style={styles.row}>
          <PopIn>
            <Ionicons name="lock-open-outline" size={20} color={colors.success} />
          </PopIn>
          <Text style={styles.title}>{t('unlock.contactTitle')}</Text>
        </View>
        {contact ? <ContactList contact={contact} projectTitle={projectTitle} /> : <Text style={styles.hint}>{t('unlock.empty')}</Text>}
        {balance ? (
          <FadeInView delay={entranceDelay(5)} offset={10}>
            <BalanceRow balance={balance} />
          </FadeInView>
        ) : null}
        <FadeInView delay={entranceDelay(6)} offset={10}>
          <Text style={styles.hint}>{t('unlock.private')}</Text>
        </FadeInView>
      </View>
      {size.width > 0 ? <Sheen width={size.width} height={size.height} /> : null}
    </GlassCard>
  );
}

function BalanceRow({ balance }: { balance: ProjectsBalance }) {
  const total = balance.credits + balance.granted;
  const left = useCountUp(balance.left);
  return (
    <View style={styles.balance}>
      <Ionicons name="wallet-outline" size={18} color={colors.goldText} />
      <Text style={styles.balanceLabel}>{t('unlock.balance')}</Text>
      <Text style={styles.balanceValue}>{t('unlock.balanceLeft', { left: formatNumber(left), total: formatNumber(total) })}</Text>
    </View>
  );
}

function ContactList({ contact, projectTitle }: { contact: ProjectContact; projectTitle: string }) {
  const router = useRouter();
  // The founder's contact data is on screen: no screenshot, no recording.
  useScreenShield('project-contact');
  const empty = !contact.whatsapp && !contact.email && !contact.website && !contact.pitchUrl;
  if (empty) return <Text style={styles.hint}>{t('unlock.empty')}</Text>;
  const greeting = t('unlock.greeting', { title: projectTitle });
  return (
    <View style={styles.contacts}>
      {contact.whatsapp ? <ContactRow icon="logo-whatsapp" label={t('unlock.whatsapp')} value={contact.whatsapp} latin delay={entranceDelay(1)} onPress={() => void openWhatsApp(contact.whatsapp, greeting)} /> : null}
      {contact.email ? <ContactRow icon="mail-outline" label={t('unlock.email')} value={contact.email} latin delay={entranceDelay(2)} onPress={() => void Linking.openURL(`mailto:${contact.email}`).catch(() => undefined)} /> : null}
      {contact.website ? <ContactRow icon="globe-outline" label={t('unlock.website')} value={contact.website} latin delay={entranceDelay(3)} onPress={() => void openLink(contact.website)} /> : null}
      {/* M193: the deck opens at once in the in-app viewer (Android cannot show a PDF in the browser sheet). */}
      {contact.pitchUrl ? <ContactRow icon="document-text-outline" label={t('unlock.pitch')} value={t('unlock.openPitch')} delay={entranceDelay(4)} onPress={() => router.push({ pathname: '/deck', params: { url: contact.pitchUrl, title: projectTitle } })} /> : null}
    </View>
  );
}

function ContactRow({ icon, label, value, latin = false, delay = 0, onPress }: { icon: IoniconName; label: string; value: string; latin?: boolean; delay?: number; onPress: () => void }) {
  return (
    <FadeInView delay={delay} offset={10}>
      <PressScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={styles.contact}>
        <Ionicons name={icon} size={20} color={colors.gold} />
        <View style={styles.contactTexts}>
          <Text style={styles.contactLabel}>{label}</Text>
          {/* The left-to-right mark keeps a leading «+» in front of the number: Android ignores writingDirection. */}
          <Text style={[styles.contactValue, latin && styles.latin]} numberOfLines={1}>
            {latin ? `‎${value}` : value}
          </Text>
        </View>
        <Ionicons name={chevronForward()} size={16} color={colors.goldDark} />
      </PressScale>
    </FadeInView>
  );
}

type SheetProps = { visible: boolean; busy: boolean; projectTitle: string; balance: ProjectsBalance | null; onConfirm: () => void; onClose: () => void };

/** The member sees what the unlock takes from his رصيد before it happens. */
function ConfirmSheet({ visible, busy, projectTitle, balance, onConfirm, onClose }: SheetProps) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={t('unlock.close')} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg }]}>
        <View style={styles.handle} />
        <FadeInView delay={120} offset={12} style={styles.sheetBody}>
          <Text style={styles.sheetTitle}>{t('unlock.confirmTitle')}</Text>
          <Text style={styles.sheetText}>{t('unlock.confirmText', { title: projectTitle })}</Text>
          {balance ? (
            <View style={styles.sheetFigures}>
              <Figure label={t('unlock.now')} value={formatNumber(balance.left)} />
              <Ionicons name={arrowForward()} size={18} color={colors.textMuted} />
              <Figure label={t('unlock.after')} value={formatNumber(Math.max(0, balance.left - 1))} highlight />
            </View>
          ) : null}
          <AppButton label={t('unlock.confirm')} icon="lock-open-outline" loading={busy} onPress={onConfirm} />
          <AppButton label={t('common.cancel')} variant="outline" onPress={onClose} />
        </FadeInView>
      </View>
    </Modal>
  );
}

function Figure({ label, value, highlight = false }: { label: string; value: string; highlight?: boolean }) {
  return (
    <View style={styles.figure}>
      <Text style={styles.figureLabel}>{label}</Text>
      <Text style={[styles.figureValue, highlight && styles.figureValueHighlight]}>{value}</Text>
    </View>
  );
}

const styles = themedStyles(() => ({
  box: { gap: spacing.md, padding: spacing.md },
  boxUnlocked: { boxShadow: shadows.glowGold },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  title: { ...typography.subtitle, flex: 1, color: colors.textPrimary, textAlign: textStart },
  text: { ...typography.caption, fontSize: 14, lineHeight: 22, flex: 1, color: colors.textSecondary, textAlign: textStart },
  textQuiet: { color: colors.textMuted },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  balance: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radii.md, backgroundColor: colors.surfaceElevated },
  balanceLabel: { ...typography.caption, flex: 1, color: colors.textSecondary, textAlign: textStart },
  balanceValue: { fontFamily: fonts.semiBold, fontSize: 15, lineHeight: 24, color: colors.goldText },
  contacts: { borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  contact: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, backgroundColor: colors.surfaceElevated, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  contactTexts: { flex: 1 },
  contactLabel: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  contactValue: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  // Phone numbers, e-mails and links read left to right, still aligned with the Arabic labels.
  latin: { writingDirection: 'ltr' },
  backdrop: { flex: 1, backgroundColor: colors.overlay },
  sheet: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, borderTopLeftRadius: radii.lg, borderTopRightRadius: radii.lg, borderTopWidth: 1, borderColor: colors.borderGold, backgroundColor: colors.surface },
  sheetBody: { gap: spacing.md },
  handle: { alignSelf: 'center', width: 44, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: spacing.xs },
  sheetTitle: { ...typography.subtitle, color: colors.gold, textAlign: textStart },
  sheetText: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
  sheetFigures: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceElevated },
  figure: { alignItems: 'center', gap: 2 },
  figureLabel: { ...typography.caption, color: colors.textMuted },
  figureValue: { fontFamily: fonts.bold, fontSize: 22, lineHeight: 32, color: colors.textPrimary },
  figureValueHighlight: { color: colors.gold },
}));
