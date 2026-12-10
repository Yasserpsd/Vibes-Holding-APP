import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { Text, View } from 'react-native';

import { formKeyOfRequest, isAnswered, receiptHref, useMyRequests, type MemberRequest, type RequestStatus } from '@/api/requests';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { FadeInView, PressScale } from '@/components/motion';
import { WhatsappNote } from '@/components/WhatsappNote';
import { t, tOptional } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { formatArabicDateTime } from '@/lib/format';
import { lazyTokens, themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/**
 * M345 «رحلة الطلب» (owner, 2026-12-08): one request of شركاء النجاح or «شخصية ومسيرة» as the member follows it —
 * the line «تم الاستلام ← قيد المراجعة ← رد الإدارة», the card that takes the form's place while the request
 * waits, and the management's reply. Every state here is read from the member's own timeline (`/api/me/requests`,
 * M138): the dashboard's status and note are the reply, nothing is kept on the phone.
 */
export type JourneyKind = 'form' | 'profile';

const OUTCOME_COLOR: Record<RequestStatus, string> = lazyTokens(() => ({
  pending: colors.warning,
  in_progress: colors.gold,
  done: colors.success,
  rejected: colors.danger,
  cancelled: colors.textMuted,
}));

/** A status the app does not know yet (a newer server) keeps a neutral colour. */
export const journeyColor = (status: RequestStatus): string => OUTCOME_COLOR[status] ?? colors.textMuted;

/** One sentence on where the request stands now. */
export function journeySentence(kind: JourneyKind, status: RequestStatus): string {
  if (kind === 'profile' && status === 'done') return t('journey.state.profileApproved');
  if (kind === 'profile' && status === 'rejected') return t('journey.state.profileRejected');
  return tOptional(`journey.state.${status}`) ?? t('journey.state.pending');
}

/** The member's own request of one kind, from the timeline he already follows in «متابعة طلباتي». */
export function useJourneyRequest(kind: JourneyKind, id: string | undefined, enabled = true) {
  const query = useMyRequests(enabled && Boolean(id));
  const request = query.data?.requests.find((entry) => entry.kind === kind && entry.id === id) ?? null;
  return { ...query, request };
}

type StepState = 'done' | 'current' | 'waiting' | 'outcome';

/**
 * The three stations of a request. Each station is a column (its mark above its label) and the row follows the
 * language's direction by itself, so the first station sits on the right in Arabic.
 */
export function JourneyLine({ status }: { status: RequestStatus }) {
  const answered = isAnswered(status);
  const steps: { label: string; state: StepState }[] = [
    { label: t('journey.received'), state: 'done' },
    { label: t('journey.review'), state: answered ? 'done' : 'current' },
    { label: t('journey.reply'), state: answered ? 'outcome' : 'waiting' },
  ];
  const reached = (index: number): boolean => steps[index]?.state !== 'waiting';
  const outcome = journeyColor(status);
  const statusLabel = tOptional(`requests.status.${status}`) ?? '';
  return (
    <View style={styles.line} accessibilityRole="progressbar" accessibilityLabel={`${steps[answered ? 2 : 1]?.label ?? ''} ${statusLabel}`.trim()}>
      {steps.map((step, index) => (
        <View key={step.label} style={styles.station}>
          <View style={styles.rail}>
            <View style={[styles.link, index === 0 ? styles.linkHidden : reached(index) ? styles.linkOn : null]} />
            <View
              style={[
                styles.mark,
                step.state === 'done' ? styles.markDone : null,
                step.state === 'current' ? styles.markCurrent : null,
                step.state === 'outcome' ? { backgroundColor: outcome, borderColor: outcome } : null,
              ]}
            >
              {step.state === 'done' ? <Ionicons name="checkmark" size={16} color={colors.goldInk} /> : null}
              {step.state === 'current' ? <View style={styles.dot} /> : null}
              {step.state === 'waiting' ? <Ionicons name="ellipsis-horizontal" size={14} color={colors.textMuted} /> : null}
              {step.state === 'outcome' ? <Ionicons name={status === 'rejected' ? 'close' : status === 'cancelled' ? 'remove' : 'checkmark'} size={16} color={colors.white} /> : null}
            </View>
            <View style={[styles.link, index === steps.length - 1 ? styles.linkHidden : reached(index + 1) ? styles.linkOn : null]} />
          </View>
          <Text numberOfLines={2} style={[styles.stationLabel, step.state === 'waiting' ? styles.stationWaiting : null, step.state === 'current' ? styles.stationCurrent : null]}>
            {step.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** The management's reply as the dashboard recorded it: the decision, its note, its day. Waiting = one quiet line. */
export function ManagementReply({ request }: { request: Pick<MemberRequest, 'status' | 'note' | 'updatedAt'> }) {
  if (!isAnswered(request.status)) {
    return (
      <View style={styles.replyWaiting}>
        <Ionicons name="time-outline" size={18} color={colors.textMuted} />
        <Text style={styles.replyWaitingText}>{t('journey.replyWaiting')}</Text>
      </View>
    );
  }
  const color = journeyColor(request.status);
  const label = tOptional(`requests.status.${request.status}`) ?? '';
  return (
    <View style={styles.reply}>
      <View style={styles.replyHead}>
        {label ? (
          <View style={[styles.badge, { borderColor: color }]}>
            <Text style={[styles.badgeText, { color }]}>{label}</Text>
          </View>
        ) : null}
        {request.updatedAt ? <Text style={styles.replyDate}>{formatArabicDateTime(request.updatedAt)}</Text> : null}
      </View>
      {request.note ? <Text style={styles.replyNote}>{request.note}</Text> : null}
    </View>
  );
}

type StateCardProps = {
  kind: JourneyKind;
  /** The submission's id (a form) or the profile's id («شخصية ومسيرة»). */
  id: string;
  /** «شخصية ومسيرة»: an edit of an approved profile is waiting — the approved words stay public meanwhile. */
  pendingEdit?: boolean;
  /** The door opens again after the reply (a form that reopens, «شخصية ومسيرة»): the waiting card says so. */
  canReapply?: boolean;
};

/**
 * What stands where the form was while a request waits (the server refuses a second one, M338): the request's
 * number, its line, where it stands, and the door to its full receipt. A once-only form keeps this card after
 * the reply too, with the reply on it.
 */
export function RequestStateCard({ kind, id, pendingEdit = false, canReapply = false }: StateCardProps) {
  const router = useRouter();
  const { request, isLoading } = useJourneyRequest(kind, id);
  const status: RequestStatus = request?.status ?? 'pending';
  const answered = isAnswered(status);
  // The timeline answered without this request (one of its sources failed): the form's old one-line notice still holds.
  const unknown = !request && !isLoading && kind === 'form';
  return (
    <FadeInView style={styles.wrap}>
      <GlassCard golden style={styles.card}>
        <View style={styles.head}>
          <Ionicons name={answered ? 'chatbubble-ellipses-outline' : 'hourglass-outline'} size={20} color={colors.gold} />
          <Text style={styles.title}>{t(answered ? 'journey.answeredTitle' : 'journey.waitingTitle')}</Text>
        </View>
        {request ? <Text style={styles.meta}>{`${t('requests.number', { number: request.number })} · ${formatArabicDateTime(request.createdAt)}`}</Text> : null}
        <JourneyLine status={status} />
        <Text style={styles.sentence}>{unknown ? t('form.alreadySent') : pendingEdit && !answered ? t('people.pendingEdit') : journeySentence(kind, status)}</Text>
        {request && answered ? <ManagementReply request={request} /> : null}
        {canReapply && !answered ? <Text style={styles.next}>{t('journey.waitingNext')}</Text> : null}
        {request ? <AppButton label={t('journey.openReceipt')} icon="receipt-outline" onPress={() => router.push(receiptHref(kind, id) as Href)} /> : null}
      </GlassCard>
      <WhatsappNote kind="updates" />
    </FadeInView>
  );
}

/**
 * A form that opened again after the management answered (M338 `reopen`): one row above it leading to the
 * answered request, so the reply is never lost behind an empty form.
 */
export function PreviousReply({ formKey }: { formKey: string }) {
  const router = useRouter();
  const { data } = useMyRequests(true);
  // The timeline is newest first.
  const last = data?.requests.find((entry) => formKeyOfRequest(entry) === formKey && isAnswered(entry.status)) ?? null;
  if (!last) return null;
  const color = journeyColor(last.status);
  const label = tOptional(`requests.status.${last.status}`) ?? '';
  return (
    <FadeInView>
      <PressScale onPress={() => router.push(receiptHref('form', last.id) as Href)} accessibilityRole="button" accessibilityLabel={t('journey.previousReply')}>
        <GlassCard style={styles.previous}>
          <Ionicons name="chatbubble-ellipses-outline" size={18} color={colors.gold} />
          <Text style={styles.previousText} numberOfLines={2}>
            {t('journey.previousReply')}
          </Text>
          {label ? (
            <View style={[styles.badge, { borderColor: color }]}>
              <Text style={[styles.badgeText, { color }]}>{label}</Text>
            </View>
          ) : null}
          <Ionicons name={chevronForward()} size={16} color={colors.goldText} />
        </GlassCard>
      </PressScale>
    </FadeInView>
  );
}

const MARK = 28;

const styles = themedStyles(() => ({
  wrap: { gap: spacing.sm },
  card: { gap: spacing.sm, padding: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { ...typography.subtitle, color: colors.textPrimary, flex: 1, textAlign: textStart },
  meta: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  sentence: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  next: { ...typography.caption, color: colors.textMuted, textAlign: textStart },

  line: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: spacing.xs },
  station: { flex: 1, alignItems: 'center', gap: spacing.xs },
  rail: { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch' },
  link: { flex: 1, height: 2, backgroundColor: colors.border },
  linkOn: { backgroundColor: colors.gold },
  linkHidden: { backgroundColor: 'transparent' },
  mark: {
    width: MARK,
    height: MARK,
    borderRadius: MARK / 2,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markDone: { backgroundColor: colors.gold, borderColor: colors.gold },
  markCurrent: { backgroundColor: colors.goldSoft, borderColor: colors.gold },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.gold },
  stationLabel: { ...typography.caption, color: colors.textPrimary, textAlign: 'center', paddingHorizontal: 2 },
  stationCurrent: { fontFamily: fonts.semiBold, color: colors.goldText },
  stationWaiting: { color: colors.textMuted },

  reply: { gap: spacing.xs, padding: spacing.sm, borderRadius: radii.md, backgroundColor: colors.surfaceElevated },
  replyHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  replyDate: { ...typography.caption, color: colors.textMuted, flexShrink: 1, textAlign: textStart },
  replyNote: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  replyWaiting: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  replyWaitingText: { ...typography.body, color: colors.textSecondary, flex: 1, textAlign: textStart },
  badge: { paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radii.pill, borderWidth: 1, backgroundColor: colors.surface },
  badgeText: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 18 },

  previous: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, paddingHorizontal: spacing.md, minHeight: 48 },
  previousText: { ...typography.body, color: colors.textPrimary, flex: 1, textAlign: textStart },
}));
