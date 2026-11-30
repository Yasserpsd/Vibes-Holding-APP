import { useRouter, type Href } from 'expo-router';
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';

import { useIntroRequests, type IntroRequest } from '@/api/directory';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { ContactActions, useDecide } from '@/components/directory/DirectoryParts';
import { GlassCard } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { entranceDelay, FadeInView, PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatArabicDate } from '@/lib/format';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/**
 * M295 «طلبات التعارف»: what reached the member (accept or decline) and what he sent. A request he sent reads
 * «بانتظار الرد» until it is accepted — the server never says that it was declined.
 */
export default function IntroRequestsScreen() {
  const router = useRouter();
  const { status } = useAuth();
  const requests = useIntroRequests(status === 'signedIn');
  const answer = useDecide();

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
          </RequestCard>
        </FadeInView>
      ))}

      {outgoing.length ? <Text style={styles.section}>{t('directory.requests.outgoing')}</Text> : null}
      {outgoing.map((request, index) => (
        <FadeInView key={request.id} delay={entranceDelay(index, 50)}>
          <RequestCard request={request} onOpen={open(request)}>
            {request.state === 'accepted' ? <ContactActions contact={request.contact} viaManagement={request.viaManagement} name={request.member.name} /> : null}
          </RequestCard>
        </FadeInView>
      ))}

      <AppButton label={t('directory.title')} variant="outline" icon="people-outline" onPress={() => router.replace('/directory' as Href)} />
    </Screen>
  );
}

function RequestCard({ request, onOpen, children }: { request: IntroRequest; onOpen?: () => void; children?: ReactNode }) {
  const accepted = request.state === 'accepted';
  const head = (
    <View style={styles.head}>
      <View style={styles.headText}>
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
}));
