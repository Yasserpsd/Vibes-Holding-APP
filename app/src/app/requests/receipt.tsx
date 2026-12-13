import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';

import { isNoneAnswer, useFormDef, type FormDef } from '@/api/forms';
import { useMyProfile, type MyProfile } from '@/api/people';
import { formKeyOfRequest, isAnswered, type MemberRequest } from '@/api/requests';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { MemberNotice } from '@/components/FormEmbed';
import { LockedNotice } from '@/components/LockedNotice';
import { GlassCard } from '@/components/lux';
import { entranceDelay, FadeInView, PopIn } from '@/components/motion';
import { JourneyLine, ManagementReply, journeySentence, useJourneyRequest, type JourneyKind } from '@/components/request/RequestJourney';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { WhatsappNote } from '@/components/WhatsappNote';
import { getLang, t, type StringKey } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatArabicDateTime } from '@/lib/format';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/** One line of «ما أرسلته»: an answer, an attachment, or an agreement the member ticked. */
type Line = { label: string; value: string; kind: 'text' | 'file' | 'tick' };

/** The private link of a form attachment (server/src/forms/files.ts): the member reads «ملف مرفق», never the link. */
const FILE_LINK = /\/forms\/files\//;
/** What the server records for a ticked box (server/src/forms/service.ts). */
const TICKED = 'نعم';

/**
 * A form's answers as the receipt lists them. The server sends each answer's field key (M345), so the label is
 * the form's own in the app's language; an answer with no key (an older server) keeps the label it came with.
 */
function formLines(request: MemberRequest, form: FormDef | null, english: boolean): Line[] {
  return request.rows.flatMap((row): Line[] => {
    const field = row.key ? form?.fields.find((entry) => entry.key === row.key) : undefined;
    const label = field?.label ?? (english ? row.labelEn : row.label);
    if (field?.type === 'file' || FILE_LINK.test(row.value)) return [{ label, value: t('journey.attached'), kind: 'file' }];
    // A tick box the member left empty was not sent as a choice: only the ticked ones are listed.
    if (field?.type === 'agree') return row.value === TICKED ? [{ label, value: '', kind: 'tick' }] : [];
    // M360's «لا يوجد» is stored in its one Arabic spelling: the English receipt says «None» (leak check 2026-12-14).
    return [{ label, value: isNoneAnswer(row.value) ? t('form.none') : row.value, kind: 'text' }];
  });
}

/** The form's labels carry their own instructions in brackets («سطر لكل محطة»): a receipt needs the name only. */
const plainLabel = (key: StringKey): string => t(key).replace(/\s*[(（][^)）]*[)）]\s*$/u, '');

/** «شخصية ومسيرة»: the words last sent — the edit that waits when there is one, else the profile's own. */
function profileLines(profile: MyProfile): Line[] {
  const sent = profile.draft ?? profile.fields;
  const entries: [StringKey, string][] = [
    ['people.form.title', sent.title],
    ['people.form.company', sent.company],
    ['people.form.specialty', sent.specialty ?? ''],
    ['people.form.city', sent.city ?? ''],
    ['people.form.bio', sent.bio],
    ['people.form.milestones', sent.milestones.join('\n')],
    ['people.form.achievements', (sent.achievements ?? []).join('\n')],
    ['people.form.benefit', (sent.benefit ?? []).join('\n')],
    ['people.form.seeking', sent.seeking ?? ''],
    ['people.form.phone', sent.phone ?? ''],
    ['people.form.email', sent.email ?? ''],
    ['people.form.links', sent.links.map((link) => (link.label ? `${link.label}: ${link.url}` : link.url)).join('\n')],
  ];
  return entries.filter(([, value]) => value.trim()).map(([key, value]) => ({ label: plainLabel(key), value: value.trim(), kind: 'text' as const }));
}

/**
 * M345 «رحلة الطلب» (owner, 2026-12-08): the full receipt of one request of شركاء النجاح (or any registration
 * form) or «شخصية ومسيرة» — its number, what was sent, the line «تم الاستلام ← قيد المراجعة ← رد الإدارة» and
 * the management's reply. The form pushes it right after a send (`fresh=1`); the card that replaces a waiting
 * form and «متابعة طلباتي» open it again any time.
 */
export default function RequestReceiptScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ kind?: string; id?: string; fresh?: string; from?: string }>();
  const kind: JourneyKind | null = params.kind === 'form' || params.kind === 'profile' ? params.kind : null;
  const fresh = params.fresh === '1';
  const { status, me } = useAuth();
  const signedIn = status === 'signedIn';
  const { request, isLoading, isFetching, error, refetch } = useJourneyRequest(kind ?? 'form', params.id, signedIn && Boolean(kind));
  const formKey = request ? formKeyOfRequest(request) : null;
  const form = useFormDef(formKey ?? undefined).data?.form ?? null;
  const profileQuery = useMyProfile(signedIn && kind === 'profile');
  const mine = profileQuery.data?.profile ?? null;
  const profile = kind === 'profile' && mine?.id === params.id ? mine : null;
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([refetch(), kind === 'profile' ? profileQuery.refetch() : null]);
    } finally {
      setRefreshing(false);
    }
  };

  if (status === 'loading') {
    return (
      <Screen>
        <StateView loading />
      </Screen>
    );
  }
  if (!signedIn) {
    return (
      <Screen>
        <LockedNotice text={t('requests.signIn')} guest />
        <AppButton label={t('auth.login.title')} icon="log-in-outline" onPress={() => router.push('/auth/login')} />
      </Screen>
    );
  }
  if (!request) {
    // Right after a send the timeline is still on its way: the receipt waits for it instead of saying «not found».
    const waiting = Boolean(kind) && (isLoading || isFetching);
    return (
      <Screen>
        {waiting || error ? (
          <StateView loading={waiting} error={waiting ? null : error} onRetry={() => void refetch()} />
        ) : (
          <>
            <StateView empty emptyText={t('journey.missing')} />
            <AppButton label={t('account.menu.requests')} variant="outline" icon="list-outline" onPress={() => router.replace('/requests' as Href)} />
          </>
        )}
      </Screen>
    );
  }

  const english = getLang() === 'en';
  const title = (english ? request.titleEn : '') || request.title;
  const answered = isAnswered(request.status);
  const lines = request.kind === 'profile' ? (profile ? profileLines(profile) : []) : formLines(request, form, english);
  // «شخصية ومسيرة» keeps one entry for all its sendings: its day is the last sending's, when the server knows it.
  const sentAt = request.kind === 'profile' ? (profile?.appliedAt ?? null) : request.createdAt;
  const nonMember = me?.membership.status !== 'active';

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.gold} colors={[colors.gold]} progressBackgroundColor={colors.surfaceElevated} />}>
      <FadeInView>
        <GlassCard golden style={styles.headCard}>
          {fresh ? (
            <PopIn delay={120}>
              <Ionicons name="checkmark-circle" size={52} color={colors.gold} />
            </PopIn>
          ) : (
            <Ionicons name="receipt-outline" size={32} color={colors.gold} />
          )}
          <Text style={styles.headTitle}>{fresh ? t('journey.freshTitle') : title}</Text>
          {fresh ? <Text style={styles.headSub}>{title}</Text> : null}
          <View style={styles.numberBox}>
            <Text style={styles.numberLabel}>{t('journey.number')}</Text>
            <Text style={styles.number} selectable>
              {request.number}
            </Text>
          </View>
          {sentAt ? <Text style={styles.headMeta}>{`${t('journey.sentAt')}: ${formatArabicDateTime(sentAt)}`}</Text> : null}
          {/* The form's own words of thanks (server content the owner edits), once, right after the send. */}
          {fresh && form?.successText ? <Text style={styles.headBody}>{form.successText}</Text> : null}
          {fresh && request.kind === 'profile' ? <Text style={styles.headBody}>{t('people.applied')}</Text> : null}
        </GlassCard>
      </FadeInView>

      <FadeInView delay={entranceDelay(1)}>
        <GlassCard style={styles.card}>
          <JourneyLine status={request.status} />
          <Text style={styles.sentence}>{journeySentence(request.kind === 'profile' ? 'profile' : 'form', request.status)}</Text>
        </GlassCard>
      </FadeInView>

      <FadeInView delay={entranceDelay(2)}>
        <GlassCard golden={answered} style={styles.card}>
          <Text style={styles.cardTitle}>{t('journey.reply')}</Text>
          <ManagementReply request={request} />
        </GlassCard>
      </FadeInView>

      {lines.length ? (
        <FadeInView delay={entranceDelay(3)}>
          <GlassCard style={styles.card}>
            <Text style={styles.cardTitle}>{t('journey.sentTitle')}</Text>
            {lines.map((line, index) =>
              line.kind === 'tick' ? (
                <View key={`${line.label}-${index}`} style={styles.tickRow}>
                  <Ionicons name="checkmark-circle" size={18} color={colors.success} />
                  <Text style={styles.tickText}>{line.label}</Text>
                </View>
              ) : (
                <View key={`${line.label}-${index}`} style={styles.lineRow}>
                  <Text style={styles.lineLabel}>{line.label}</Text>
                  {line.kind === 'file' ? (
                    <View style={styles.fileRow}>
                      <Ionicons name="document-attach-outline" size={18} color={colors.gold} />
                      <Text style={styles.lineValue}>{line.value}</Text>
                    </View>
                  ) : (
                    <Text style={styles.lineValue} selectable>
                      {line.value}
                    </Text>
                  )}
                </View>
              ),
            )}
          </GlassCard>
        </FadeInView>
      ) : null}

      {/* The membership condition a non-member reads right after sending his project (server text, M170). */}
      {fresh && form?.memberNudge && nonMember ? <MemberNotice title={t('form.nudgeTitle')} text={form.memberNudge} delay={200} /> : null}

      <WhatsappNote kind="updates" />
      {request.kind === 'profile' && profile?.status === 'approved' ? (
        <AppButton label={t('people.view')} variant="outline" icon="person-circle-outline" onPress={() => router.push(`/people/${profile.id}` as Href)} />
      ) : null}
      {/* Opened from the list itself: the back arrow already leads there. */}
      {params.from === 'list' ? null : <AppButton label={t('account.menu.requests')} variant="outline" icon="list-outline" onPress={() => router.replace('/requests' as Href)} />}
    </Screen>
  );
}

const styles = themedStyles(() => ({
  headCard: { alignItems: 'center', gap: spacing.sm, padding: spacing.lg },
  headTitle: { ...typography.title, color: colors.textPrimary, textAlign: 'center' },
  headSub: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  headMeta: { ...typography.caption, color: colors.textMuted, textAlign: 'center' },
  headBody: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  numberBox: {
    alignSelf: 'stretch',
    alignItems: 'center',
    gap: 2,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    backgroundColor: colors.goldSoft,
  },
  numberLabel: { ...typography.caption, color: colors.textSecondary, textAlign: 'center' },
  number: { fontFamily: fonts.bold, fontSize: 24, lineHeight: 34, letterSpacing: 3, color: colors.goldLightText, writingDirection: 'ltr', textAlign: 'center' },

  card: { gap: spacing.sm, padding: spacing.md },
  cardTitle: { ...typography.subtitle, color: colors.gold, textAlign: textStart },
  sentence: { ...typography.body, color: colors.textPrimary, textAlign: textStart },

  lineRow: { gap: 2 },
  lineLabel: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  lineValue: { ...typography.body, color: colors.textPrimary, textAlign: textStart, flexShrink: 1 },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  tickRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  tickText: { ...typography.caption, color: colors.textSecondary, flex: 1, textAlign: textStart },
}));
