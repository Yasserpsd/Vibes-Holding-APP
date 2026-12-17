import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';

import { useIntroRequests, type IntroRequest } from '@/api/directory';
import { useMeetings, type Meeting } from '@/api/meet';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { ContactActions, MemberFace, useDecide, VipBadge } from '@/components/directory/DirectoryParts';
import { GlassCard } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { entranceDelay, FadeInView, PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { formatArabicDate } from '@/lib/format';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';
import { useScreenShield } from '@/lib/screenShield';

/**
 * M295 «طلبات التعارف»: what reached the member (accept or decline) and what he sent. A request he sent reads
 * «بانتظار الرد» until it is accepted — the server never says that it was declined.
 */
export default function IntroRequestsScreen() {
  // M357 (owner, 2026-12-12: «دليل الأعضاء… ممنوع فيه سكرين شوت خالص… بدون ما نكتب… يطلع شاشه سودا»): silent, no notice.
  useScreenShield('directory-requests');
  const router = useRouter();
  const { status } = useAuth();
  const requests = useIntroRequests(status === 'signedIn');
  const answer = useDecide();
  // M365-8 «اقترح موعد»: the meeting of each accepted request. An older server has no such list: no meeting line then.
  const meetings = useMeetings(status === 'signedIn');
  const meetingLine = (request: IntroRequest) => {
    if (!meetings.data || request.state !== 'accepted') return null;
    const meeting = meetings.data.meetings.find((entry) => entry.requestId === request.id) ?? null;
    const running = meeting ? meeting.canCancel : false;
    // The member who sent the request suggests the times; the other one has a line only once there is something to read.
    if (!running && request.direction !== 'outgoing') return null;
    return <AppButton label={meetingLabel(meeting, running)} variant="outline" icon="calendar-outline" onPress={() => router.push(`/directory/meet/${request.id}` as Href)} />;
  };

  if (status === 'guest') {
    return (
      <Screen title={t('directory.requests.title')}>
        <LockedNotice text={t('directory.locked.guest')} guest />
      </Screen>
    );
  }
  if (!requests.data) {
    return (
      <Screen title={t('directory.requests.title')}>
        <StateView loading={status === 'loading' || requests.isLoading} error={requests.error} onRetry={() => void requests.refetch()} />
      </Screen>
    );
  }

  const { incoming, outgoing } = requests.data;
  const open = (request: IntroRequest) => (request.member.id ? () => router.push(`/directory/member/${request.member.id}` as Href) : undefined);

  return (
    <Screen title={t('directory.requests.title')}>
      {answer.error ? <Notice tone="warning" text={answer.error} /> : null}
      {incoming.length === 0 && outgoing.length === 0 ? <Text style={styles.empty}>{t('directory.requests.empty')}</Text> : null}

      {incoming.length ? <Text style={styles.section}>{t('directory.requests.incoming')}</Text> : null}
      {incoming.map((request, index) => (
        <FadeInView key={request.id} delay={entranceDelay(index, 50)}>
          <RequestCard request={request} onOpen={open(request)}>
            {request.state === 'pending' ? (
              <View style={styles.row}>
                <AppButton style={styles.rowButton} label={t('directory.requests.accept')} icon="checkmark-circle-outline" loading={answer.busy} onPress={() => answer.decide(request.id, request.member.name, true)} />
                <AppButton style={styles.rowButton} label={t('directory.requests.decline')} variant="outline" disabled={answer.busy} onPress={() => answer.decide(request.id, request.member.name, false)} />
              </View>
            ) : (
              <ContactActions contact={request.contact} viaManagement={request.viaManagement} name={request.member.name} />
            )}
            {meetingLine(request)}
          </RequestCard>
        </FadeInView>
      ))}

      {outgoing.length ? <Text style={styles.section}>{t('directory.requests.outgoing')}</Text> : null}
      {outgoing.map((request, index) => (
        <FadeInView key={request.id} delay={entranceDelay(index, 50)}>
          <RequestCard request={request} onOpen={open(request)}>
            {request.state === 'accepted' ? <ContactActions contact={request.contact} viaManagement={request.viaManagement} name={request.member.name} /> : null}
            {meetingLine(request)}
          </RequestCard>
        </FadeInView>
      ))}

      <AppButton label={t('directory.title')} variant="outline" icon="people-outline" onPress={() => router.replace('/directory' as Href)} />
    </Screen>
  );
}

/** M365-8: «اقترح موعدًا للقاء» while nothing runs; otherwise «موعد اللقاء» and where it stands. */
function meetingLabel(meeting: Meeting | null, running: boolean): string {
  return meeting && running ? `${t('directory.meet.open')} · ${t(`directory.meet.pill.${meeting.state}`)}` : t('directory.meet.suggest');
}

function RequestCard({ request, onOpen, children }: { request: IntroRequest; onOpen?: () => void; children?: ReactNode }) {
  const accepted = request.state === 'accepted';
  const head = (
    <View style={styles.head}>
      <MemberFace card={request.member} size={52} />
      <View style={styles.headText}>
        {request.member.vip ? <VipBadge /> : null}
        <Text style={styles.name} numberOfLines={1}>
          {request.member.name}
        </Text>
        <Text style={styles.job} numberOfLines={1}>
          {[request.member.personaLabel, request.member.jobTitle].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <View style={[styles.pill, accepted && styles.pillDone]}>
        <Text style={[styles.pillText, accepted && styles.pillTextDone]}>{t(accepted ? 'directory.requests.accepted' : 'directory.requests.pending')}</Text>
      </View>
    </View>
  );
  return (
    <GlassCard golden={request.direction === 'incoming' && !accepted} radius={radii.lg} style={styles.card}>
      {onOpen ? (
        <PressScale onPress={onOpen} accessibilityRole="button" accessibilityLabel={request.member.name}>
          {head}
        </PressScale>
      ) : (
        head
      )}
      {request.note ? <Text style={styles.note}>{`«${request.note}»`}</Text> : null}
      <Text style={styles.date}>{formatArabicDate(request.createdAt.slice(0, 10))}</Text>
      {/* M327: the way into the requester's whole profile, in plain sight on every request that reached the member. */}
      {onOpen && request.direction === 'incoming' ? (
        <PressScale onPress={onOpen} style={styles.profileLink} accessibilityRole="button" accessibilityLabel={`${t('directory.profile.open')}: ${request.member.name}`}>
          <Ionicons name="person-circle-outline" size={18} color={colors.goldLightText} />
          <Text style={styles.profileLinkText}>{t('directory.profile.open')}</Text>
          <Ionicons name={chevronForward()} size={16} color={colors.goldLightText} />
        </PressScale>
      ) : null}
      {children}
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  empty: { ...typography.body, color: colors.textMuted, textAlign: textStart },
  section: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 23, color: colors.goldLightText, textAlign: textStart, marginTop: spacing.sm },
  card: { gap: spacing.sm, padding: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  headText: { flex: 1, gap: 2 },
  name: { ...typography.subtitle, color: colors.textPrimary, textAlign: textStart },
  job: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  pill: { paddingVertical: 3, paddingHorizontal: spacing.sm, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  pillDone: { borderColor: colors.success },
  pillText: { ...typography.caption, color: colors.goldLightText },
  pillTextDone: { color: colors.success },
  note: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  date: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  row: { flexDirection: 'row', gap: spacing.sm },
  rowButton: { flex: 1 },
  profileLink: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  profileLinkText: { flex: 1, fontFamily: fonts.medium, fontSize: 14, lineHeight: 22, color: colors.goldLightText, textAlign: textStart },
}));
