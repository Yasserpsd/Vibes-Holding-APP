import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { Stack, useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, Share, Text, View } from 'react-native';

import { useAffiliate, useAffiliateGuide, affiliateApi, type AffiliateCycle, type AffiliatePayout, type AffiliateReferral } from '@/api/affiliate';
import { errorMessage } from '@/api/client';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { GlassCard } from '@/components/lux';
import { GuideVideo } from '@/components/GuideVideo';
import { entranceDelay, FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { SarText } from '@/components/SarText';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { getLang, t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatArabicDate, formatNumber, formatSar } from '@/lib/format';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';

// Left-to-right mark: keeps the Latin code and link readable inside Arabic lines (Android RTL).
const LRM = '‎';

/**
 * M184: «برنامج ممثلي نادي المستثمرين» — every signed-in account may apply (full form), the agreement
 * arrives by e-mail and is accepted here, and ONLY the administration's dashboard approval
 * activates the affiliate. Approved: the panel shows the personal link, every referral with its
 * paid state («عضو غير دافع» until the server confirms the payment), the balance and «سحب الأرباح».
 *
 * M348 (owner, 2026-12-10: «اللي يدخل علي ممثلي نادي المستثمرين خليه يشوف الفيديو ده… بدل الصورة… للكل سواء عضو او غير
 * عضو»): the programme's guide video (server-driven, `/api/affiliate/guide`, readable without an account) leads the
 * page in its photograph's place for the visitor, before applying, at the agreement and while pending. The approved
 * representative's page is his working panel, so there the photograph and his numbers stay on top and the video
 * follows his link and buttons.
 */
export default function AffiliateScreen() {
  const { me, status } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const overview = useAffiliate(status === 'signedIn');
  const guide = useAffiliateGuide();
  const video = guide.data?.video?.trim() || null;
  const film = guide.data?.film?.trim() || null;
  // While the video's id is still on its way the page keeps the plain heading, so the photograph never flashes
  // and then gives its place to the video. No video (removed by the owner, or an older server): the photograph.
  const noVideo = !guide.isPending && !video && !film;
  const guideVideo = video || film ? <GuideVideo video={video ?? ''} film={film} poster={guide.data?.poster ?? null} title={t('affiliate.title')} note={t('affiliate.guideVideo')} /> : null;
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Pull down to see a newer state at once (the approval, a new referral, a paid payout).
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await overview.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  // The account is still being restored: no sign-in prompt flashes at a signed-in member.
  if (status === 'loading') {
    return (
      <Screen title={t('affiliate.title')}>
        <Stack.Screen options={{ title: t('nav.affiliate') }} />
        <StateView loading />
      </Screen>
    );
  }

  if (status !== 'signedIn' || !me) {
    return (
      <Screen title={t('affiliate.title')} photo={noVideo}>
        <Stack.Screen options={{ title: t('nav.affiliate') }} />
        {guideVideo ? <FadeInView delay={entranceDelay(0)}>{guideVideo}</FadeInView> : null}
        <Notice tone="warning" text={t('affiliate.guest')} />
        <AppButton label={t('affiliate.signIn')} icon="log-in-outline" onPress={() => router.push('/auth/login')} />
      </Screen>
    );
  }

  const data = overview.data;
  // The approved representative's working panel keeps its photograph; every other state opens on the video.
  const panel = data?.status === 'approved' && Boolean(data.balance);

  const acceptAgreement = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await affiliateApi.acceptAgreement();
      await queryClient.invalidateQueries({ queryKey: ['affiliate'] });
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    // An older server sends no ready sentence: the personal link alone is still worth sharing.
    const message = data?.shareText || data?.link;
    if (!message) return;
    try {
      await Share.share({ message });
    } catch {
      // The member closed the share sheet or the system refused it; nothing to do.
    }
  };

  return (
    <Screen
      title={t('affiliate.title')}
      subtitle={t('affiliate.subtitle')}
      photo={panel || noVideo}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.gold} colors={[colors.gold]} progressBackgroundColor={colors.surfaceElevated} />}
    >
      <Stack.Screen options={{ title: t('nav.affiliate') }} />

      {data && !panel && guideVideo ? <FadeInView delay={entranceDelay(0)}>{guideVideo}</FadeInView> : null}

      {!data ? (
        <StateView loading={overview.isLoading} error={overview.error} onRetry={() => void overview.refetch()} />
      ) : data.status === 'approved' && data.balance ? (
        <>
          {/* ——— The affiliate panel ——— */}
          <FadeInView delay={entranceDelay(0)}>
            <GlassCard radius={radii.lg} style={styles.balanceCard}>
              <Text style={styles.balanceLabel}>{t('affiliate.available')}</Text>
              <SarText style={styles.balanceValue}>{`${formatSar(data.balance.available)} ريال`}</SarText>
              <View style={styles.balanceRow}>
                <BalanceCell label={t('affiliate.paidCount')} value={formatNumber(data.balance.paid)} />
                <BalanceCell label={t('affiliate.unpaidCount')} value={formatNumber(data.balance.unpaid)} />
                <BalanceCell label={t('affiliate.withdrawn')} value={formatSar(data.balance.withdrawn)} />
              </View>
              <SarText style={styles.commissionNote}>
                {data.balance.commissionMember === undefined
                  ? t('affiliate.commissionNote', { amount: formatSar(data.balance.commission) })
                  : data.balance.member
                    ? t('affiliate.commissionMember', { amount: formatSar(data.balance.commission) })
                    : t('affiliate.commissionBase', { amount: formatSar(data.balance.commission), member: formatSar(data.balance.commissionMember) })}
              </SarText>
              {data.balance.bonuses ? (
                <SarText style={styles.commissionNote}>{t('affiliate.bonuses', { amount: formatSar(data.balance.bonuses) })}</SarText>
              ) : null}
            </GlassCard>
          </FadeInView>

          {data.cycle ? (
            <FadeInView delay={entranceDelay(1)}>
              <CycleCard cycle={data.cycle} />
            </FadeInView>
          ) : null}

          <FadeInView delay={entranceDelay(1)}>
            <View style={styles.linkBox}>
              <Text style={styles.linkLabel}>{t('affiliate.linkLabel')}</Text>
              {/* `selectable`: a long press selects and copies the link or the code on both platforms. */}
              {data.link ? (
                <Text style={styles.link} selectable>
                  {`${LRM}${data.link}`}
                </Text>
              ) : null}
              {/* M202 (owner): the short code alone; the long membership number is gone from this screen. */}
              <Text style={styles.codeLine}>{t('affiliate.codeLabel')}</Text>
              <Text style={styles.shortCode} selectable>
                {`${LRM}${data.code ?? ''}`}
              </Text>
            </View>
          </FadeInView>

          <FadeInView delay={entranceDelay(2)}>
            <AppButton label={t('affiliate.share')} icon="share-social-outline" onPress={() => void share()} />
          </FadeInView>

          <FadeInView delay={entranceDelay(3)}>
            <AppButton
              label={t('affiliate.payout')}
              icon="cash-outline"
              variant="outline"
              disabled={
                data.balance.available <= 0 ||
                data.balance.paid < (data.balance.minPaid ?? 0) ||
                (data.payouts ?? []).some((payout) => payout.status === 'requested')
              }
              onPress={() => router.push('/affiliate/payout' as Href)}
            />
          </FadeInView>
          {(data.payouts ?? []).some((payout) => payout.status === 'requested') ? (
            <Notice tone="info" text={t('affiliate.payoutOpen')} />
          ) : data.balance.paid < (data.balance.minPaid ?? 0) ? (
            // Owner (2026-11-02): «حد أدنى للسحب 5 أعضاء» — the member sees why the door is shut.
            <Notice tone="info" text={t('affiliate.payoutMin', { count: formatNumber(data.balance.minPaid ?? 0) })} />
          ) : null}

          {/* M348: the guide video stays within reach, under his numbers, his link and his two buttons. */}
          {guideVideo ? <FadeInView delay={entranceDelay(4)}>{guideVideo}</FadeInView> : null}

          {(data.payouts ?? []).length > 0 ? (
            <FadeInView delay={entranceDelay(4)}>
              <Text style={styles.sectionTitle}>{t('affiliate.payoutsTitle')}</Text>
              {(data.payouts ?? []).map((payout) => (
                <PayoutRow key={payout.id} payout={payout} />
              ))}
            </FadeInView>
          ) : null}

          <FadeInView delay={entranceDelay(5)}>
            <View style={styles.listHead}>
              <Text style={styles.sectionTitle}>{t('affiliate.referralsTitle')}</Text>
              <Text style={styles.sectionHint}>{t('affiliate.referralsHint')}</Text>
            </View>
          </FadeInView>
          {(data.referrals ?? []).length === 0 ? (
            <StateView empty emptyText={t('affiliate.noReferrals')} />
          ) : (
            (data.referrals ?? []).map((person, index) => (
              <FadeInView key={`${person.at}-${index}`} delay={entranceDelay(index + 6)}>
                <ReferralRow person={person} />
              </FadeInView>
            ))
          )}
        </>
      ) : data.status === 'agreement' ? (
        <>
          {/* ——— The agreement step: mailed, read here, accepted here ——— */}
          <Notice tone="info" text={t('affiliate.agreementSent')} />
          <FadeInView delay={entranceDelay(1)}>
            <GlassCard radius={radii.md} style={styles.agreementCard}>
              <Text style={styles.agreementText}>{data.agreementText}</Text>
            </GlassCard>
          </FadeInView>
          {actionError ? <Notice tone="warning" text={actionError} support /> : null}
          <AppButton label={t('affiliate.accept')} icon="checkmark-circle-outline" loading={busy} onPress={() => void acceptAgreement()} />
          <AppButton label={t('affiliate.editApplication')} variant="ghost" onPress={() => router.push('/affiliate/apply' as Href)} />
        </>
      ) : data.status === 'pending' ? (
        <Notice tone="info" text={t('affiliate.pending')} />
      ) : (
        <>
          {/* ——— Not applied yet (or rejected): the pitch and the application door ——— */}
          {data.status === 'rejected' ? (
            <Notice
              tone="warning"
              text={data.application?.adminNote && !(getLang() === 'en' && /[؀-ۿ]/.test(data.application.adminNote)) ?`${t('affiliate.rejected')}\n${t('affiliate.adminNote')}: ${data.application.adminNote}` : t('affiliate.rejected')}
            />
          ) : null}
          <FadeInView delay={entranceDelay(0)}>
            <Text style={styles.intro}>{data.introText}</Text>
          </FadeInView>
          <FadeInView delay={entranceDelay(1)}>
            <AppButton label={t(data.status === 'rejected' ? 'affiliate.reapply' : 'affiliate.apply')} icon="megaphone-outline" onPress={() => router.push('/affiliate/apply' as Href)} />
          </FadeInView>
          <FadeInView delay={entranceDelay(2)}>
            <GlassCard radius={radii.md} style={styles.agreementCard}>
              <Text style={styles.agreementTitle}>{t('affiliate.agreementTitle')}</Text>
              <Text style={styles.agreementText}>{data.agreementText}</Text>
            </GlassCard>
          </FadeInView>
        </>
      )}
    </Screen>
  );
}

function BalanceCell({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.cell}>
      <Text style={styles.cellValue}>{value}</Text>
      <Text style={styles.cellLabel} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** M186: the performance-cycle counter — days left, paying members against the target, the allowance. */
function CycleCard({ cycle }: { cycle: AffiliateCycle }) {
  const progress = cycle.target > 0 ? Math.min(1, cycle.paid / cycle.target) : 0;
  return (
    <GlassCard radius={radii.lg} style={styles.cycleCard}>
      <View style={styles.cycleHead}>
        <Ionicons name="hourglass-outline" size={18} color={colors.gold} />
        <Text style={styles.cycleTitle}>{t('affiliate.cycleTitle', { n: formatNumber(cycle.n) })}</Text>
      </View>
      <View style={styles.balanceRow}>
        <BalanceCell label={t('affiliate.cycleDaysLeft')} value={formatNumber(cycle.daysLeft)} />
        <BalanceCell label={t('affiliate.cyclePaid')} value={formatNumber(cycle.paid)} />
        <BalanceCell label={t('affiliate.cycleTarget')} value={formatNumber(cycle.target)} />
      </View>
      <View style={styles.track}>
        <View style={[styles.trackFill, { width: `${Math.round(progress * 100)}%` }]} />
      </View>
      {cycle.state === 'running' ? <Text style={styles.cycleNote}>{t('affiliate.cycleEnds', { date: formatArabicDate(cycle.endAt) })}</Text> : null}
      {cycle.achieved ? (
        <SarText style={styles.cycleNote}>{t('affiliate.cycleAchieved', { bonus: formatSar(cycle.bonus) })}</SarText>
      ) : cycle.state === 'running' && cycle.bonus > 0 ? (
        <SarText style={styles.cycleNote}>{t('affiliate.cycleBonusHint', { target: formatNumber(cycle.target), bonus: formatSar(cycle.bonus) })}</SarText>
      ) : null}
      {cycle.state === 'renewal' ? <Notice tone="info" text={t('affiliate.cycleRenewal')} /> : null}
    </GlassCard>
  );
}

function ReferralRow({ person }: { person: AffiliateReferral }) {
  return (
    <GlassCard radius={radii.md} style={styles.row}>
      <Ionicons name={person.paid ? 'ribbon-outline' : 'time-outline'} size={20} color={person.paid ? colors.gold : colors.textMuted} />
      <View style={styles.rowText}>
        <Text style={styles.rowName} numberOfLines={1}>
          {person.name}
        </Text>
        <Text style={styles.rowState}>{formatArabicDate(person.at)}</Text>
      </View>
      <View style={[styles.pill, person.paid ? styles.pillPaid : styles.pillUnpaid]}>
        <Text style={[styles.pillText, person.paid ? styles.pillTextPaid : null]} numberOfLines={1}>
          {t(person.paid ? 'affiliate.paidMember' : 'affiliate.unpaidMember')}
        </Text>
      </View>
    </GlassCard>
  );
}

function PayoutRow({ payout }: { payout: AffiliatePayout }) {
  const stateKey = payout.status === 'paid' ? 'affiliate.payoutPaid' : payout.status === 'rejected' ? 'affiliate.payoutRejected' : 'affiliate.payoutRequested';
  return (
    <GlassCard radius={radii.md} style={styles.row}>
      <Ionicons name="cash-outline" size={20} color={payout.status === 'paid' ? colors.gold : colors.textMuted} />
      <View style={styles.rowText}>
        <SarText style={styles.rowName}>{`${formatSar(payout.amount)} ريال`}</SarText>
        <Text style={styles.rowState}>{`${t(stateKey)} · ${formatArabicDate(payout.requestedAt)}`}</Text>
        {payout.adminNote && !(getLang() === 'en' && /[؀-ۿ]/.test(payout.adminNote)) ? <Text style={styles.rowState}>{payout.adminNote}</Text> : null}
      </View>
    </GlassCard>
  );
}

const styles = themedStyles(() => ({
  intro: { ...typography.body, color: colors.textSecondary, textAlign: textStart, lineHeight: 26 },
  balanceCard: { padding: spacing.lg, gap: spacing.sm, alignItems: 'center' },
  balanceLabel: { ...typography.caption, color: colors.textSecondary },
  balanceValue: { ...typography.title, color: colors.gold, fontVariant: ['tabular-nums'] },
  balanceRow: { flexDirection: 'row', gap: spacing.sm, alignSelf: 'stretch', marginTop: spacing.xs },
  cell: { flex: 1, alignItems: 'center', gap: 2 },
  cellValue: { ...typography.subtitle, color: colors.textPrimary, fontVariant: ['tabular-nums'] },
  cellLabel: { ...typography.caption, color: colors.textMuted },
  commissionNote: { ...typography.caption, color: colors.textMuted, textAlign: 'center' },
  cycleCard: { padding: spacing.lg, gap: spacing.sm },
  cycleHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  cycleTitle: { ...typography.subtitle, color: colors.textPrimary, textAlign: textStart },
  cycleNote: { ...typography.caption, color: colors.textSecondary, textAlign: textStart, lineHeight: 20 },
  track: { height: 6, borderRadius: radii.pill, backgroundColor: colors.border, overflow: 'hidden' },
  trackFill: { height: 6, borderRadius: radii.pill, backgroundColor: colors.gold },
  linkBox: {
    borderWidth: 1,
    borderColor: colors.gold,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    padding: spacing.md,
    gap: spacing.xs,
  },
  linkLabel: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  link: { ...typography.body, color: colors.goldText, textAlign: 'center' },
  codeLine: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  shortCode: { ...typography.title, color: colors.textPrimary, textAlign: 'center', letterSpacing: 2 },
  sectionTitle: { ...typography.subtitle, color: colors.textPrimary, textAlign: textStart, marginTop: spacing.md },
  sectionHint: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  listHead: { gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md },
  rowText: { flex: 1, gap: 2 },
  rowName: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  rowState: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  pill: { borderRadius: radii.pill, paddingHorizontal: spacing.sm, paddingVertical: 4, borderWidth: 1 },
  pillPaid: { borderColor: colors.gold, backgroundColor: colors.goldSoft },
  pillUnpaid: { borderColor: colors.border, backgroundColor: 'transparent' },
  pillText: { ...typography.caption, color: colors.textMuted },
  pillTextPaid: { color: colors.goldText },
  agreementCard: { padding: spacing.md, gap: spacing.sm },
  agreementTitle: { ...typography.subtitle, color: colors.textPrimary, textAlign: textStart },
  agreementText: { ...typography.caption, color: colors.textSecondary, textAlign: textStart, lineHeight: 22 },
}));
