import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useState, type ComponentProps, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { displayProfile, useAuthConfig, useMembershipContent, type Me } from '@/api/auth';
import { QuickEntryForm } from '@/components/QuickEntryForm';
import { useStoreConfig } from '@/api/membership';
import { useMyPicture } from '@/api/picture';
import { useAuth } from '@/auth/AuthProvider';
import { hasSecureStorage } from '@/auth/storage';
import { AppButton } from '@/components/AppButton';
import { showAppDialog } from '@/components/AppDialog';
import { Aurora, GlassCard, GoldGradient } from '@/components/lux';
import { legalUrl } from '@/components/StorePurchaseCard';
import { BanCard } from '@/components/BanNotice';
import { MembershipStatusCard } from '@/components/MembershipStatusCard';
import { entranceDelay, FadeInView, PopIn, PressScale, Skeleton, SkeletonBlock, SkeletonFrame } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { PasskeyAccountCard } from '@/components/PasskeyAccountCard';
import { PasskeyEntry } from '@/components/PasskeyEntry';
import { PlaceholderScreen } from '@/components/PlaceholderScreen';
import { CompleteProfilePopup, CompletionMeter, profileCompletion } from '@/components/ProfileCompleteness';
import { DeletionBanner } from '@/components/DeletionBanner';
import { Screen } from '@/components/Screen';
import { SupportLink } from '@/components/SupportLink';
import { VerifiedBadge, badgeTierOf } from '@/components/VerifiedBadge';
import { showWhatsappVerify } from '@/components/WhatsappVerify';
import { WalletCard } from '@/components/WalletCard';
import { env } from '@/config/env';
import { getLang, languageChoiceOffered, t, tOptional } from '@/i18n';
import { chooseLanguage } from '@/i18n/chooseLanguage';
import { chooseTheme } from '@/theme/theme';
import { appIconSupported, chooseAppIcon, goldIconAllowed } from '@/lib/nativeShell';
import { chevronForward, textStart } from '@/i18n/direction';
import { sized } from '@/lib/imageUrl';
import { markSeen } from '@/lib/seen';

import { themedStyles } from '@/theme/styles';
import { colors, gradients, radii, shadows, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

export default function AccountScreen() {
  const router = useRouter();
  const { status, me, signOut, refresh } = useAuth();
  const { data: config, refetch: refetchConfig } = useAuthConfig();
  const { data: content } = useMembershipContent();
  // M109c: the legal rows of «المزيد» open the server's own pages (or the owner's override URLs).
  const { data: store } = useStoreConfig();
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  // The face sign-in's refusal on the guest screen («حسابي»), shown under its button.
  const [passkeyNote, setPasskeyNote] = useState<string | null>(null);
  // M75: opening حسابي clears its +N badge.
  useFocusEffect(
    useCallback(() => {
      markSeen('account');
    }, []),
  );

  if (status === 'loading') {
    return (
      // M363: the page's own shape while the session is read — the profile header (picture + three lines), the
      // membership card, then two menu groups — so it fills in without a jump. One light band sweeps all of it.
      <SafeAreaView style={styles.loading} accessibilityLabel={t('common.loading')}>
        <Aurora />
        <Skeleton style={styles.ghost}>
          <View style={styles.header}>
            <SkeletonBlock width={78} height={78} radius={radii.pill} />
            <View style={styles.ghostLines}>
              <SkeletonBlock width="56%" height={16} />
              <SkeletonBlock width="38%" />
              <SkeletonBlock width="68%" />
            </View>
          </View>
          <SkeletonFrame style={styles.ghostCard}>
            <SkeletonBlock width="44%" height={16} />
            <SkeletonBlock width="80%" />
            <SkeletonBlock width="100%" height={44} radius={radii.pill} />
          </SkeletonFrame>
          {[0, 1].map((group) => (
            <View key={group} style={styles.group}>
              <SkeletonBlock width="30%" style={styles.ghostEyebrow} />
              <SkeletonFrame style={styles.ghostMenu}>
                {[0, 1, 2].map((row) => (
                  <View key={row} style={styles.ghostRow}>
                    <SkeletonBlock width={32} height={32} radius={radii.pill} />
                    <SkeletonBlock width={row === 1 ? '46%' : '62%'} />
                  </View>
                ))}
              </SkeletonFrame>
            </View>
          ))}
        </Skeleton>
      </SafeAreaView>
    );
  }

  if (status === 'guest') {
    return (
      <PlaceholderScreen
        title={t('account.title')}
        description={t(config?.quickEntry ? 'quick.subtitle' : 'account.guestDescription')}
      >
        <FadeInView delay={120} style={styles.actions}>
          {/* Owner, 2026-12-18 (iPhone 2.0.0: signed out, no face button, the WhatsApp code again): a signed-out member
              lands HERE, not on the welcome gate, so the face sign-in stands here too — the same button and the same
              once-per-launch quiet look, drawn only where this phone has it on. */}
          <PasskeyEntry onMessage={setPasskeyNote} />
          {passkeyNote ? <Notice tone="warning" text={passkeyNote} /> : null}
          {/* M272 (owner: «هو الدخول السريع اللي اتفقنا عليه فين؟»): a phone that once chose «المتابعة كضيف» never
              meets the gate again, so its one number field stands here too; the two old buttons return only where
              the server cannot answer it. */}
          {config?.quickEntry ? (
            <QuickEntryForm config={config} onRefused={() => void refetchConfig()} />
          ) : (
            <>
              <AppButton label={t('account.signIn')} icon="log-in-outline" onPress={() => router.push('/auth/login')} />
              {config?.registrationOpen === false ? null : (
                <AppButton label={t('account.register')} variant="outline" icon="person-add-outline" onPress={() => router.push('/auth/register')} />
              )}
            </>
          )}
          <AppButton label={t('account.benefits')} variant="outline" icon="ribbon-outline" onPress={() => router.push('/membership')} />
          <AppButton label={t('account.about')} variant="outline" icon="information-circle-outline" onPress={() => router.push('/about')} />
          {languageChoiceOffered(false) ? <AppButton label={t('account.menu.language')} variant="outline" icon="language-outline" onPress={chooseLanguage} /> : null}
          {/* M196: light or dark, the member's call. */}
          <AppButton label={t('account.menu.theme')} variant="outline" icon="contrast-outline" onPress={chooseTheme} />
          {/* Owner (2026-11-03): the management's only WhatsApp line, for everyone — guests too. */}
          <SupportLink />
        </FadeInView>
      </PlaceholderScreen>
    );
  }

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      // Complaint 2026-11-16: the affiliate state is re-read with the account, so an approval shows on the next
      // pull. Invalidate, not refetch(): only a query that is in use asks the server.
      await Promise.allSettled([refresh(), queryClient.invalidateQueries({ queryKey: ['affiliate'] })]);
    } finally {
      setRefreshing(false);
    }
  };

  // One tap on a settings row must not end the session: a new sign-in costs a WhatsApp code (M203).
  // The app's own dialog (AppDialog): themed, right-to-left in Arabic, closed by the Android back key.
  const confirmSignOut = () =>
    showAppDialog({
      title: t('account.menu.signOut'),
      actions: [
        { label: t('account.menu.signOut'), style: 'destructive', onPress: () => void signOut() },
        { label: t('common.cancel'), style: 'cancel' },
      ],
    });

  return (
    <Screen aboveTabBar refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.gold} colors={[colors.gold]} progressBackgroundColor={colors.surfaceElevated} />}>
      {me ? (
        <FadeInView offset={12}>
          {/* M103: the gentle «كمّل بياناتك» popup — at most once a week while the profile is incomplete. */}
          <CompleteProfilePopup me={me} />
          <ProfileHeader me={me} />
        </FadeInView>
      ) : (
        <Notice tone="warning" text={t('account.loadFailed')} support />
      )}
      {/* M117: the 30-day deletion countdown with its «تراجع» door — only while a deletion is scheduled. */}
      {me ? <DeletionBanner account={String(me.id)} /> : null}
      <FadeInView delay={entranceDelay(1, 90)}>
        {/* M353: a banned account reads the ban with its days left, where the membership card stands. */}
        {me?.ban ? <BanCard ban={me.ban} /> : <MembershipStatusCard membership={me?.membership ?? null} texts={content?.statusTexts} activationNote={content?.activationNote} title={content?.title} subscribeCta />}
      </FadeInView>
      {/* Owner 2026-12-18 (2.0.1): the face / fingerprint sign-in stays in sight in «حسابي» until it is on here. */}
      {me && !me.ban ? (
        <FadeInView delay={entranceDelay(1, 90)}>
          <PasskeyAccountCard accountId={me.id} />
        </FadeInView>
      ) : null}
      {!hasSecureStorage() ? <Notice tone="warning" text={t('account.noSecureStorage')} /> : null}

      {/* M79 (owner): «الحاجات اللي ليها علاقة ببعض لازم تتحط مع بعض» — the pile became titled groups. */}
      <FadeInView delay={entranceDelay(2, 90)}>
        <MenuGroup title={t('account.group.data')} icon="person-circle-outline">
          {/* M209 (owner): «توثيق WhatsApp» — opens the same one-tap code popup; shows «موثّق» once the number is proven. */}
          {me && me.phoneVerified !== null && me.phoneVerified !== undefined ? (
            <MenuRow
              icon="logo-whatsapp"
              label={t('wa.menu.title')}
              onPress={me.phoneVerified ? () => undefined : showWhatsappVerify}
              iconColor={me.phoneVerified ? colors.whatsapp : colors.textMuted}
              trailing={
                me.phoneVerified ? (
                  <Text style={styles.verifiedText}>{t('wa.menu.verified')}</Text>
                ) : (
                  <Text style={styles.unverifiedText}>{t('wa.menu.unverified')}</Text>
                )
              }
              hideChevron={me.phoneVerified}
            />
          ) : null}
          <MenuRow icon="create-outline" label={t('account.menu.profile')} onPress={() => router.push('/profile-edit')} />
          <MenuRow icon="heart-outline" label={t('nav.interests')} onPress={() => router.push('/news/interests' as Href)} />
          {/* M101: the member changes his direction with an e-mailed code, once every 30 days. */}
          <MenuRow icon="compass-outline" label={t('persona.title')} onPress={() => router.push('/persona' as Href)} />
          <MenuRow icon="card-outline" label={t('nav.card')} onPress={() => router.push('/card' as Href)} />
          <MenuRow icon="sparkles-outline" label={t('people.title')} onPress={() => router.push('/people/apply' as Href)} />
        </MenuGroup>
      </FadeInView>

      <FadeInView delay={entranceDelay(3, 90)}>
        <MenuGroup title={t('account.group.membership')} icon="ribbon-outline">
          <MenuRow icon="ribbon-outline" label={t('account.menu.membership')} onPress={() => router.push('/membership')} />
          <MenuRow icon="receipt-outline" label={t('account.menu.payments')} onPress={() => router.push('/payments')} />
          {/* M138: every operation the member started, with its status. */}
          <MenuRow icon="list-outline" label={t('account.menu.requests')} onPress={() => router.push('/requests' as Href)} />
          {/* M365-17 «ملفاتي»: his documents, kept once and attached to any form in one tap. */}
          <MenuRow icon="folder-open-outline" label={t('files.title')} onPress={() => router.push('/files' as Href)} />
          <MenuRow icon="gift-outline" label={t('account.menu.invite')} onPress={() => router.push('/invite' as Href)} />
          {/* M184: join (or run) the affiliate program — the screen itself walks the states. */}
          <MenuRow icon="megaphone-outline" label={t('account.menu.affiliate')} onPress={() => router.push('/affiliate' as Href)} />
        </MenuGroup>
      </FadeInView>

      <FadeInView delay={entranceDelay(4, 90)}>
        {/* M144 (owner): the Projects Bank balance sits with the club group too. */}
        <WalletCard />
        <MenuGroup title={t('account.group.club')} icon="business-outline">
          <MenuRow icon="grid-outline" label={t('account.menu.services')} onPress={() => router.push('/services')} />
          {/* M99b: the Projects Bank stays reachable from here for the persona whose tabs hide it. */}
          <MenuRow icon="briefcase-outline" label={t('tabs.projects')} onPress={() => router.push('/projects')} />
          <MenuRow icon="calendar-outline" label={t('agenda.title')} onPress={() => router.push('/agenda' as Href)} />
          <MenuRow icon="business-outline" label={t('account.menu.hq')} onPress={() => router.push('/hq')} />
          <MenuRow icon="chatbubbles-outline" label={t('account.menu.contact')} onPress={() => router.push('/contact' as Href)} />
          <MenuRow icon="people-circle-outline" label={t('founder.title')} onPress={() => router.push('/founder' as Href)} />
          {/* M308 (owner: «خليه فقط للأعضاء المشتركين»): no door to the directory without an active membership. */}
          {me?.membership.status === 'active' ? <MenuRow icon="people-outline" label={t('directory.title')} onPress={() => router.push('/directory' as Href)} /> : null}
          <MenuRow icon="play-circle-outline" label={t('account.menu.videos')} onPress={() => router.push('/videos')} />
        </MenuGroup>
      </FadeInView>

      <FadeInView delay={entranceDelay(5, 90)}>
        <MenuGroup title={t('account.group.security')} icon="shield-checkmark-outline">
          <MenuRow icon="shield-checkmark-outline" label={t('security.title')} onPress={() => router.push('/security' as Href)} />
        </MenuGroup>
      </FadeInView>

      <FadeInView delay={entranceDelay(6, 90)}>
        <MenuGroup title={t('account.group.preferences')} icon="options-outline">
          {/* M297: which kinds of notification reach this account — one screen, a switch per kind. */}
          <MenuRow icon="notifications-outline" label={t('account.menu.notifications')} onPress={() => router.push('/notification-settings' as Href)} />
          {/* M365-19 «أوقات تواجدي»: when he is usually free — his alone, used to mark suitable meeting times. */}
          <MenuRow icon="time-outline" label={t('account.availability.title')} onPress={() => router.push('/availability' as Href)} />
          {languageChoiceOffered(me?.isAdmin === true) ? <MenuRow icon="language-outline" label={t('account.menu.language')} onPress={chooseLanguage} /> : null}
          {/* M196: light or dark, the member's call. */}
          <MenuRow icon="contrast-outline" label={t('account.menu.theme')} onPress={chooseTheme} />
          {/* M365-15: the gold app icon — annual (VIP) members only, on a binary that can change its icon (2.0.0+). */}
          {goldIconAllowed(status, me) && appIconSupported() ? <MenuRow icon="diamond-outline" label={t('appIcon.menu')} onPress={chooseAppIcon} /> : null}
          {me?.isAdmin ? <MenuRow icon="key-outline" label={t('account.menu.hqAdmin')} onPress={() => router.push('/hq/admin')} /> : null}
          <MenuRow icon="log-out-outline" label={t('account.menu.signOut')} onPress={confirmSignOut} />
        </MenuGroup>
      </FadeInView>

      {/* M109c «المزيد»: the low-traffic legal and account rows, gathered in one quiet group. */}
      <FadeInView delay={entranceDelay(7, 90)}>
        <MenuGroup title={t('account.group.more')} icon="ellipsis-horizontal-outline">
          <MenuRow icon="information-circle-outline" label={t('account.menu.about')} onPress={() => router.push('/about')} />
          {/* M116d (owner): legal pages render INSIDE the app — no browser bar, no hosting domain on show. */}
          {store?.termsUrl ? <MenuRow icon="document-text-outline" label={t('store.terms')} onPress={() => router.push({ pathname: '/webpage', params: { url: legalUrl(store.termsUrl ?? ''), title: t('store.terms') } })} /> : null}
          {store?.privacyUrl ? <MenuRow icon="shield-outline" label={t('store.privacy')} onPress={() => router.push({ pathname: '/webpage', params: { url: legalUrl(store.privacyUrl ?? ''), title: t('store.privacy') } })} /> : null}
          {/* M118d (owner): deletion left «المزيد» — it lives deep inside الأمان ← إعدادات أمان إضافية. */}
        </MenuGroup>
      </FadeInView>

      {/* M204 (owner): the management's WhatsApp line is one small line at the very end, no longer a big card on top. */}
      <SupportLink />
      <Text style={styles.footer}>{t(env.isProduction ? 'account.version' : 'account.versionPreview', { version: env.appVersion })}</Text>
    </Screen>
  );
}

// M209e (owner, 2026-11-07: «أخضر منوّر لما يكون موثّق»): the WhatsApp row's icon and «موثّق» light up in WhatsApp green (colors.whatsapp).
function ProfileHeader({ me }: { me: Me }) {
  // M109e: the English app shows the member's own data in English (display only).
  const shown = displayProfile(me);
  const initial = shown.name.trim().charAt(0) || (getLang() === 'en' ? '?' : '؟');
  // M315: the picture every account wears (his photo, the face he picked, or a face of his country); a tap changes it.
  const router = useRouter();
  const picture = useMyPicture(true).data?.url || me.avatarUrl;
  // M103: the completion meter around the avatar — golden dots fill as the profile does.
  const percent = profileCompletion(me);
  // M209: the verification rosette sits on the avatar's corner — grey while only the number is proven, gold with a glow once a membership is active.
  const tier = badgeTierOf(me);
  return (
    <View style={styles.header}>
      <PressScale onPress={() => router.push('/picture' as Href)} accessibilityRole="button" accessibilityLabel={t('account.picture.change')}>
        <CompletionMeter percent={percent} size={78}>
          <GoldGradient style={styles.avatarRing}>
            {picture ? (
              <CachedImage source={{ uri: sized(picture, 70) }} style={styles.avatar} accessibilityLabel={me.name} />
            ) : (
              <View style={[styles.avatar, styles.avatarFallback]}>
                <Text style={styles.avatarInitial}>{initial}</Text>
              </View>
            )}
          </GoldGradient>
        </CompletionMeter>
        {tier ? <VerifiedBadge tier={tier} size={28} style={styles.badge} /> : null}
        <View style={styles.avatarEdit}>
          <Ionicons name="camera" size={12} color={colors.goldInk} />
        </View>
      </PressScale>
      <View style={styles.headerText}>
        <View style={styles.nameRow}>
          <Text style={styles.name}>{shown.name}</Text>
          {me.isAdmin ? (
            <PopIn delay={260}>
              <View style={styles.adminBadge}>
                <Text style={styles.adminBadgeText}>{t('account.adminBadge')}</Text>
              </View>
            </PopIn>
          ) : null}
        </View>
        {me.personaLabel ? <Text style={styles.meta}>{tOptional(`persona.${me.persona}`) ?? me.personaLabel}</Text> : null}
        {shown.jobTitle ? <Text style={styles.meta}>{shown.jobTitle}</Text> : null}
        {/* One line each, whatever the system font size: the address shrinks to fit, and only a very long one is cut — in the middle, never as «…@gmail» / «.com». */}
        {me.email ? (
        <Text style={styles.contact} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} ellipsizeMode="middle">
          {me.email}
        </Text>
        ) : null}
        <Text style={styles.contact} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
          {me.phone}
        </Text>
      </View>
    </View>
  );
}

/** Icons pass: the member's Projects Bank wallet, at a glance — hidden entirely while both are zero. */
/** M79: one titled group of related rows — the eyebrow title sits above its card (icons pass: with its small gold icon). */
function MenuGroup({ title, icon, children }: { title: string; icon?: IoniconName; children: ReactNode }) {
  return (
    <View style={styles.group}>
      <View style={styles.groupHead}>
        {icon ? <Ionicons name={icon} size={14} color={colors.goldText} /> : null}
        <Text style={styles.groupTitle}>{title}</Text>
      </View>
      <GlassCard radius={radii.lg}>{children}</GlassCard>
    </View>
  );
}

type MenuRowProps = {
  icon: IoniconName;
  label: string;
  onPress: () => void;
  danger?: boolean;
  trailing?: ReactNode;
  hideChevron?: boolean;
  /** M209e: a row may colour its icon itself (the WhatsApp row: bright green once verified, dimmed before). */
  iconColor?: string;
};

function MenuRow({ icon, label, onPress, danger = false, trailing, hideChevron = false, iconColor }: MenuRowProps) {
  const color = iconColor ?? (danger ? colors.danger : colors.gold);
  return (
    <PressScale onPress={onPress} style={styles.row}>
      {/* M84e: every menu icon pops into place — the reorganized groups read icon-first. */}
      <PopIn delay={80}>
        {/* M363: the icon sits in a small lit well, like the home's quick tiles. */}
        <View style={styles.rowIcon}>
          <Ionicons name={icon} size={18} color={color} />
        </View>
      </PopIn>
      <Text style={[styles.rowLabel, danger && styles.rowLabelDanger]}>{label}</Text>
      {trailing}
      {hideChevron ? null : <Ionicons name={chevronForward()} size={18} color={colors.textMuted} />}
    </PressScale>
  );
}

const styles = themedStyles(() => ({
  loading: { flex: 1, backgroundColor: colors.black },
  // The same paddings and gaps as the page itself (Screen), so the real blocks land where the ghosts stood.
  ghost: { padding: spacing.md, gap: spacing.md },
  ghostLines: { flex: 1, gap: spacing.sm },
  ghostCard: { gap: spacing.md, padding: spacing.md },
  ghostEyebrow: { marginHorizontal: spacing.xs },
  ghostMenu: { paddingVertical: spacing.xs },
  ghostRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 1 },
  actions: { alignSelf: 'stretch', gap: spacing.sm, marginTop: spacing.sm },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  badge: { position: 'absolute', bottom: -4, end: -6 },
  verifiedText: { ...typography.caption, color: colors.whatsapp },
  unverifiedText: { ...typography.caption, color: colors.textMuted, opacity: 0.7 },
  avatarRing: {
    width: 78,
    height: 78,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    // M363: the ring is a piece of the gold metal — bevel inside, the faint halo outside.
    boxShadow: `${shadows.bevel}, ${shadows.glowGoldFaint}`,
  },
  avatar: { width: 70, height: 70, borderRadius: radii.pill },
  avatarEdit: { position: 'absolute', bottom: 0, start: 0, width: 22, height: 22, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.gold, experimental_backgroundImage: gradients.gold, borderWidth: 1.5, borderColor: colors.black },
  avatarFallback: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceElevated },
  avatarInitial: { ...typography.title, color: colors.gold },
  headerText: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  name: { ...typography.subtitle, color: colors.textPrimary, textAlign: textStart },
  adminBadge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderGold,
    backgroundColor: colors.goldSoft,
    boxShadow: `inset 0 1px 0 ${colors.highlightGold}`,
  },
  adminBadgeText: { ...typography.caption, color: colors.goldLightText, fontSize: 11 },
  meta: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  contact: { ...typography.caption, color: colors.textMuted, textAlign: textStart, writingDirection: 'ltr' },
  // M79: the titled groups.
  group: { gap: spacing.xs },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.xs },
  groupTitle: { ...typography.caption, color: colors.goldText, textAlign: textStart, flex: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    // M363: 9 + a 32 pt well = the old 14 + a 22 pt icon — every row keeps its 50 pt height.
    paddingVertical: spacing.sm + 1,
  },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.goldFaint,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    boxShadow: `inset 0 1px 0 ${colors.highlightGold}`,
  },
  rowLabel: { ...typography.body, color: colors.textPrimary, flex: 1, textAlign: textStart },
  rowLabelDanger: { color: colors.danger },
  footer: { ...typography.caption, color: colors.textMuted, textAlign: 'center', marginTop: spacing.md },
}));
