import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { memo, useCallback, useState, type ReactElement } from 'react';
import { Image, RefreshControl, ScrollView, Text, View } from 'react-native';

import { useAgenda } from '@/api/agenda';
import { displayProfile } from '@/api/auth';
import { useHomeContent, useMeetupsContent, useServices, type HomeContent, type HomeFilmDoor, type HomePortal, type HomeCta, type HomeSectionKey, type PortalKey, type Service } from '@/api/content';
import { useHq } from '@/api/hq';
import { launchStart, useAppImages, usePhotoSetOrStandin } from '@/api/images';
import { usePartners, type Partner } from '@/api/partners';
import { usePeople } from '@/api/people';
import { useLatestPosts } from '@/api/posts';
import { useProjectsList } from '@/api/queries';
import { useVideos } from '@/api/videos';
import { useAuth } from '@/auth/AuthProvider';
import { ClampText } from '@/components/ClampText';
import { useAdvisorScreen } from '@/components/advisor/AskAdvisor';
import { AffiliateHomeCard } from '@/components/AffiliateHomeCard';
import { AgendaBlock as AgendaBlockPlain } from '@/components/AgendaBlock';
import { MeetupsBlock as MeetupsBlockPlain } from '@/components/MeetupsBlock';
import { ClubTourStrip as ClubTourStripPlain } from '@/components/ClubTourStrip';
import { GlassCard, GoldGradient, GoldHairline } from '@/components/lux';
import { FeaturedProgramCard } from '@/components/FeaturedProgramCard';
import { HomeDoorTiles as HomeDoorTilesPlain } from '@/components/HomeDoorTiles';
import { defaultFilmDoors, HomeFilmDoors } from '@/components/HomeFilmDoors';
import { HomeSearchButton } from '@/components/HomeSearchButton';
import { HomeTopVideo } from '@/components/HomeTopVideo';
import { MembershipBenefitsBlock as MembershipBenefitsBlockPlain, MembershipBenefitsRow } from '@/components/MembershipBenefitsBlock';
import { MembershipHomeCard } from '@/components/MembershipGate';
import { entranceDelay, FadeInView, Floating, PressScale, Skeleton, SkeletonBlock, SkeletonFrame } from '@/components/motion';
import { PeopleBlock as PeopleBlockPlain } from '@/components/PeopleBlock';
import { PhotoDoorCard } from '@/components/PhotoDoorCard';
import { ProjectsBankCarousel as ProjectsBankCarouselPlain } from '@/components/ProjectsBankCarousel';
import { HOME_POSTS_LIMIT, PostsBlock as PostsBlockPlain } from '@/components/PostsBlock';
import { RotatingBanner } from '@/components/RotatingBanner';
import { SatisfactionCard } from '@/components/SatisfactionCard';
import { UnlockFollowUp } from '@/components/project/UnlockFollowUp';
import { Screen } from '@/components/Screen';
import { NewsCarousel as NewsCarouselPlain } from '@/components/NewsCarousel';
import { JourneyChecklist } from '@/components/JourneyChecklist';
import { PhotoStepCard } from '@/components/PhotoStepCard';
import { NextVisitCard } from '@/components/NextVisitCard';
import { SectionHeader } from '@/components/SectionHeader';
import { SlotBanner } from '@/components/SlotBanner';
import { GoldenOpportunity } from '@/components/GoldenOpportunity';
import { ServiceTile, serviceGridStyle, serviceTileWrapStyle } from '@/components/ServiceTile';
import { WalletCard } from '@/components/WalletCard';
import { StateView } from '@/components/StateView';
import { VideoCard } from '@/components/VideoCard';
import { t } from '@/i18n';
import { chevronForward, textStart } from '@/i18n/direction';
import { reportBannerTap } from '@/lib/analytics';
import { iconFor, type IoniconName } from '@/lib/icons';
import { sized } from '@/lib/imageUrl';
import { playVideo } from '@/lib/player';
import { takeInterestsDue } from '@/lib/introGate';
import { markSeen } from '@/lib/seen';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, shadows, spacing, typography } from '@/theme/tokens';
import { CachedImage } from '@/components/CachedImage';

// V2: the hero carries the official emblem (mark only) — the full logo lives on the auth screens.
const clubEmblem = require('../../../assets/images/club-emblem.png');

// M127 (owner): every app open leads with a DIFFERENT corner of the HQ — one draw per JS launch,
// stable while the app stays open so the banner never flickers between renders.
const HQ_BANNER_DRAW = Math.random();

// Card widths of the horizontal strips; the snap step is the width plus the strip gap.
const MINI_WIDTH = 124;
const MINI_LOGO = 72;
/** The club's flagship programme: leads the services of the neutral and the entrepreneur as its own card. */
const FLAGSHIP_SERVICE = 'success-partners';
/** The club-sections tiles shown before «اضغط للمزيد»: one full row. */
const SECTIONS_SHOWN = 4;
const VIDEO_WIDTH = 240;

// M363 (speed): the home is one component with ten queries, the account and three local states; each of them
// landing draws the WHOLE page again — at a cold start that is several full passes in the first second, exactly
// while the entrance animations run. The heavy blocks below take no props, or only values that keep their identity
// between passes (a string, the same object out of the query cache), and each reads its own data through its own
// hooks: memoised, a pass of the home skips them unless their own data changed. Nothing about them changes.
const PeopleBlock = memo(PeopleBlockPlain);
const PostsBlock = memo(PostsBlockPlain);
const AgendaBlock = memo(AgendaBlockPlain);
const MeetupsBlock = memo(MeetupsBlockPlain);
const ClubTourStrip = memo(ClubTourStripPlain);
const NewsCarousel = memo(NewsCarouselPlain);
const ProjectsBankCarousel = memo(ProjectsBankCarouselPlain);
const MembershipBenefitsBlock = memo(MembershipBenefitsBlockPlain);
const HomeDoorTiles = memo(HomeDoorTilesPlain);

// M74: the default block order (an older server sends no personas map). New blocks render only when the server carries them.
// The membership block left the home page for good (owner, 2026-10-17), and the golden strip followed it
// (owner, 2026-10-18) — «جولة في النادي» stands in its place; a server order naming either is skipped.
const DEFAULT_ORDER: HomeSectionKey[] = ['famous', 'posts', 'agenda', 'meetups', 'portals', 'tour', 'services', 'partners', 'videos', 'projectsBank', 'quickActions'];

export default function HomeScreen() {
  const router = useRouter();
  const { status, me } = useAuth();
  const home = useHomeContent();
  const services = useServices();
  const videos = useVideos();
  const partners = usePartners();
  // Same query as <PostsBlock />: one cache entry, refetched with the rest on pull-to-refresh.
  const latestPosts = useLatestPosts(HOME_POSTS_LIMIT);
  // M152: the blocks' own queries (same keys as inside PeopleBlock, AgendaBlock, MeetupsBlock and the
  // Projects Bank carousel) start in the FIRST wave with the home, not half a second later when the
  // blocks mount — measured on the test API: ten requests in parallel finish in under a second.
  const people = usePeople();
  const agenda = useAgenda();
  const meetups = useMeetupsContent();
  const bank = useProjectsList({ q: '', sort: 'discover' });
  const hq = useHq();
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  // Tab screens keep the floating «اسأل المستشار» button above the tab bar.
  useAdvisorScreen({ type: 'screen', id: 'home', title: t('tabs.home') }, true);
  // M75: opening the home clears its +N badge.
  useFocusEffect(
    useCallback(() => {
      markSeen('home');
    }, []),
  );
  // M277: a new account picks its interests right after the sign-up — «اهتماماتي» opens once over the home (the intro
  // film, when one is owed, plays above it). The pause lets the sign-up screens finish closing first.
  useFocusEffect(
    useCallback(() => {
      if (status !== 'signedIn' || !takeInterestsDue()) return undefined;
      const timer = setTimeout(() => router.push('/news/interests'), 400);
      return () => clearTimeout(timer);
    }, [status, router]),
  );

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      // Every block of the home refreshes, not only the first five; one failing request never stops the rest or the spinner.
      await Promise.allSettled([
        home.refetch(),
        services.refetch(),
        videos.refetch(),
        partners.refetch(),
        latestPosts.refetch(),
        people.refetch(),
        agenda.refetch(),
        meetups.refetch(),
        bank.refetch(),
        hq.refetch(),
        // Complaint 2026-11-16 («برنامج الممثلين مش بيظهر غير بعد 3-4 مرات»): the member's affiliate state is re-read
        // too, so an approval shows «أرباحي» on the next pull. Invalidate, not refetch(): a guest's disabled query
        // must not send a request.
        queryClient.invalidateQueries({ queryKey: ['affiliate'] }),
        // M341: the steps card and the open «كيف كانت تجربتك؟» questions, the same way.
        queryClient.invalidateQueries({ queryKey: ['journey'] }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const content = home.data;
  if (!content) {
    return (
      <Screen aboveTabBar backdrop={false}>
        {home.isLoading ? (
          <HomeSkeleton />
        ) : (
          <StateView loading={false} error={home.error} onRetry={() => void home.refetch()} />
        )}
      </Screen>
    );
  }

  const openPortal = (portal: HomePortal, nonce: string) => {
    switch (portal.target) {
      case 'projects':
        router.push('/projects');
        return;
      case 'entrepreneurs':
        router.push('/portal/entrepreneurs');
        return;
      case 'guide':
        // M10: the neutral portal opens the neutral's guide; its first step opens the advisor.
        router.push('/guide' as Href);
        return;
      default:
        router.push({ pathname: '/advisor', params: { ctxType: 'portal', ctxId: portal.key, ctxTitle: portal.title, ctxNonce: nonce } });
    }
  };

  // A legacy account with an empty name gets no greeting at all (never «أهلاً ،»).
  const firstName = status === 'signedIn' && me ? (displayProfile(me).name ?? '').trim().split(/\s+/)[0] : '';
  const greeting = firstName ? t('home.greeting', { name: firstName }) : '';
  const featured = videos.data?.pages[0]?.featured ?? [];

  // M74: the home follows the account's persona — a signed-in account without one reads the neutral variant.
  const signedIn = status === 'signedIn';
  const personaKey: PortalKey | 'guest' = signedIn ? (me?.persona || 'neutral') : 'guest';
  const variant = content.personas?.[personaKey];
  const heroSubtitle = variant?.heroSubtitle || content.hero.subtitle;
  // M362: the persona's film from the dashboard takes the top pictures' place (the banners, or the subscribe card's photos).
  const topVideo = signedIn ? (variant?.videoUrl ?? '').trim() : '';
  // The server's order first, then any block it left out, so nothing silently disappears —
  // M99: except the blocks the persona explicitly hides (the Projects Bank leaves the entrepreneur's home).
  const hidden = new Set(variant?.hide ?? []);
  const baseOrder: HomeSectionKey[] = [...(variant?.order ?? []), ...DEFAULT_ORDER.filter((key) => !(variant?.order ?? []).includes(key))].filter(
    (key) => !hidden.has(key),
  );
  // M177 (owner, 2026-11-01): «رسائل الإدارة» right after the golden opportunities (or first), the meetups a few blocks lower.
  // M244 (owner, 2026-11-16: «اول حاجه لوجو زي ما كان»): the M243 move to the top of the home was a misreading — he
  // meant the top of «بريد وارد» (news.tsx). The hero leads again and nothing sits above it.
  const order: HomeSectionKey[] = baseOrder.filter((key) => key !== 'posts' && key !== 'meetups');
  if (baseOrder.includes('posts')) order.splice(order.indexOf('opportunity') + 1, 0, 'posts');
  if (baseOrder.includes('meetups')) order.splice(Math.min(order.length, order.indexOf('posts') + 4), 0, 'meetups');
  const ctaOf = (key: HomeSectionKey): HomeCta | null => variant?.ctas?.[key] ?? null;
  const pushRoute = (route: string) => router.push(route as Href);

  // M74/M99: the persona's lead services open his grid, the rest follow; the entrepreneur keeps his «+»
  // and his full grid, and the guest browses EVERYTHING (M99a).
  const allServices = services.data?.services ?? [];
  const leadKeys = variant?.serviceKeys ?? [];
  const leadRank = (key: string): number => {
    const at = leadKeys.indexOf(key);
    return at === -1 ? leadKeys.length : at;
  };
  const orderedServices = leadKeys.length ? [...allServices].sort((a, b) => leadRank(a.key) - leadRank(b.key)) : allServices;
  // M102 (owner): the entrepreneur's home shows only HIS two doors — شركاء النجاح and نشر تطبيقه،
  // TWIN gold cards — and the rest of the grid waits behind a loud «اضغط للمزيد».
  // M261 (owner, 2026-11-22: «نظهر الخدمات اكتر لكن ميبقاش زحمة ويفضل اضغط للمزيد»): every persona reads MORE of
  // the grid up front — six tiles (four under the entrepreneur's two gold doors, where «نشر تطبيقك» is not repeated
  // as a tile; he used to see none, a member four) — and the rest waits behind the loud «اضغط للمزيد» bar, which
  // stays for everyone so the home is never crowded.
  // Owner's TestFlight pass (2026-11-22: «خدمات النادي كبير جدا جدا… يكون فقط 4 واضغط للمزيد»): FOUR things up
  // front, no more — four tiles, or the entrepreneur's two gold doors and two tiles — and the bar opens the rest.
  // Owner (2026-11-22: «اول حاجه تظهر بشكل مميز جدا شركاء النجاح ده اهم برنامج عندي… للمحايدين و رواد الأعمال فقط
  // لكن المستثمر… يفضل زي ما هو»): the flagship programme leads the services as its own gold card for the neutral and
  // the entrepreneur, and leaves their tiles so it is not said twice. The investor and the guest keep their grid.
  // M365-20: the doors right under the persona film — the server's list, or the app's own on an older server.
  // A guest has no persona film and keeps his home as it was.
  const filmDoors: HomeFilmDoor[] = signedIn ? (variant?.filmDoors ?? defaultFilmDoors(personaKey)) : [];
  // Owner (2026-12-17: «ميظهرش مرتين ابدا، طالما ظهر فوق خلاص نشيله من تحت»): a programme that has a door under the film
  // is never said again lower on the home — neither as the services' gold card nor as a tile, for every persona.
  const doorKeys = new Set<string>(filmDoors.map((door) => door.key));
  const flagship = personaKey === 'neutral' || personaKey === 'entrepreneur' ? (allServices.find((service) => service.key === FLAGSHIP_SERVICE) ?? null) : null;
  const fullGrid = orderedServices.filter((service) => !(flagship && service.key === FLAGSHIP_SERVICE) && !(personaKey === 'entrepreneur' && service.key === 'app-publish') && !doorKeys.has(service.key));
  // M365-20 (owner, 2026-12-17): the entrepreneur's two gold doors moved up under his film and are not repeated in
  // the services block, so his grid shows the same four tiles up front as everyone's.
  const shownFirst = 4;
  const renderGoldDoor = (door: HomeFilmDoor): ReactElement | null => {
    const go = () => pushRoute(door.route);
    if (door.key === 'app-publish') return <AppPublishDoor key="appPublish" onPress={go} />;
    if (door.key !== 'success-partners') return null;
    // Keyed apart: the services list can land after the first draw; the stand-in is replaced, never morphed.
    return flagship ? <FeaturedProgramCard key="flagship" service={flagship} onPress={go} /> : <GoldDoorCard key="plus" icon="add" title={t('home.partnersPlus')} hint={t('home.partnersPlusHint')} onPress={go} />;
  };
  // M365-21 (owner, 2026-12-17): the benefits — a slim row near the top and the full block at the bottom — are for
  // a non-member only (a guest, or an account without an active membership); an active member sees neither.
  const nonMember = status === 'guest' || (signedIn && !!me && me.membership.status !== 'active');

  const sections: Partial<Record<HomeSectionKey, () => ReactElement | null>> = {
    famous: () => <PeopleBlock key="famous" block={content.famous} />,
    posts: () => <PostsBlock key="posts" />,
    agenda: () => <AgendaBlock key="agenda" ctaLabel={ctaOf('agenda')?.label} />,
    // M119: the five club meetups — ordered per persona inside the block itself.
    meetups: () => (content.meetups ? <MeetupsBlock key="meetups" block={content.meetups} ctaLabel={ctaOf('meetups')?.label} /> : null),
    // M74 addition 3 (owner): the three gateway icons show for a GUEST only, side by side, compact.
    portals: () =>
      signedIn && me?.persona ? null : (
        <View key="portals" style={styles.portalsRow}>
          {content.portals.map((portal, index) => (
            <FadeInView key={portal.key} delay={120 + entranceDelay(index, 80)} style={styles.portalItem}>
              <PortalChip portal={portal} onPress={() => openPortal(portal, String(Date.now()))} />
            </FadeInView>
          ))}
        </View>
      ),
    // M261 (owner: «نبين كل… المخفية»): the four quick tiles grew into the club's whole map, for everyone — the
    // screens that only the account menu (or nothing at all, like the prices) used to reach. Twelve tiles either
    // way, so the rows of four stay full: the member's card and invite stand where the guest reads the services
    // and «عنّا».
    // Owner's TestFlight pass (2026-11-22: «واقسام النادي نفس الفكرة… يكون بس 4 واضغط للمزيد»): one row of four —
    // the HQ, the meetups and workshops calendar, the workshops and the membership — and the same gold bar opens
    // the other eight.
    quickActions: () => (
      <FadeInView key="quickActions" delay={180}>
        <ClubSections signedIn={signedIn} onOpen={pushRoute} />
      </FadeInView>
    ),
    // M84 (owner): the Projects Bank block with the auto-rotating images, «زي الموقع بالظبط».
    projectsBank: () =>
      content.projectsBank ? (
        <FadeInView key="projectsBank" delay={200}>
          <SectionHeader
            icon="briefcase-outline"
            title={content.projectsBank.title}
            subtitle={content.projectsBank.subtitle}
            cta={ctaOf('projectsBank')?.label ?? content.projectsBank.cta}
            onPress={() => pushRoute(ctaOf('projectsBank')?.route ?? '/projects')}
          />
          <ProjectsBankCarousel />
        </FadeInView>
      ) : null,
    // M99a: the guest's first CONTENT block — مميزات العضوية, straight after the persona picker.
    membership: () =>
      !signedIn && content.membership ? (
        <FadeInView key="membership" delay={190}>
          <MembershipTeaserCard block={content.membership} onPress={() => pushRoute(ctaOf('membership')?.route ?? '/membership')} />
        </FadeInView>
      ) : null,
    // M99c: the investor's opening act — one golden opportunity, renewed on every app open.
    opportunity: () =>
      content.opportunity ? (
        <FadeInView key="opportunity" delay={170}>
          <GoldenOpportunity block={content.opportunity} />
        </FadeInView>
      ) : null,
    // M99c: the investor's wallet — his balance and unlocked projects at a glance.
    wallet: () =>
      signedIn && content.wallet ? (
        <FadeInView key="wallet" delay={220}>
          <WalletCard block={content.wallet} />
        </FadeInView>
      ) : null,
    // M74-8 (owner): the advisor as the neutral's companion — next-step suggestion chips, one tap to the conversation.
    advisor: () =>
      content.advisor ? (
        <FadeInView key="advisor" delay={210}>
          <AdvisorCompanionCard block={content.advisor} onChip={pushRoute} onOpen={() => router.push('/advisor' as Href)} />
        </FadeInView>
      ) : null,
    // M74-7 (owner): the podcast studio featured — the member's stage to introduce himself and his field.
    podcast: () =>
      content.podcast ? (
        <FadeInView key="podcast" delay={230}>
          <PodcastStageCard block={content.podcast} onPress={() => pushRoute(ctaOf('podcast')?.route ?? content.podcast?.route ?? '/service/studio')} />
        </FadeInView>
      ) : null,
    // M74-5: what the membership saves while he explores his direction.
    savings: () =>
      content.savings ? (
        <FadeInView key="savings" delay={250}>
          <SavingsCard block={content.savings} onPress={() => pushRoute(ctaOf('savings')?.route ?? '/membership')} />
        </FadeInView>
      ) : null,
    // Owner (2026-10-18): the golden strip left the home («ملهاش اي داعي» — it lives inside بنك المشاريع);
    // the REAL HQ photos stand in its spot.
    tour: () => <ClubTourStrip key="tour" />,
    services: () => (
      <FadeInView key="services" delay={320}>
        <SectionHeader
          icon="grid-outline"
          title={content.services.title}
          subtitle={content.services.subtitle}
          cta={ctaOf('services')?.label ?? content.services.cta}
          onPress={() => pushRoute(ctaOf('services')?.route ?? '/services')}
        />
        {flagship && !doorKeys.has(FLAGSHIP_SERVICE) ? (
          <View style={styles.list}>
            <FeaturedProgramCard service={flagship} onPress={() => pushRoute(`/service/${FLAGSHIP_SERVICE}`)} />
          </View>
        ) : null}
        {/* M365-20: a door shown under the film (HomeFilmDoors) is not repeated here — the gold card above and the tiles below skip it. */}
        <ServicesGrid services={fullGrid} shownFirst={shownFirst} onOpen={(key) => router.push({ pathname: '/service/[key]', params: { key } })} />
      </FadeInView>
    ),
    // M68 «شركاؤنا»: renders only when the server already carries the block and at least one partner is visible.
    partners: () =>
      content.partners && (partners.data?.partners.length ?? 0) > 0 ? (
        <FadeInView key="partners" delay={340}>
          <SectionHeader icon="pricetags-outline" title={content.partners.title} subtitle={content.partners.subtitle} cta={content.partners.cta} onPress={() => router.push('/partners' as Href)} />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.strip}
            snapToInterval={MINI_WIDTH + spacing.sm}
            decelerationRate="fast"
          >
            {(partners.data?.partners ?? []).map((partner, index) => (
              <FadeInView key={partner.id} delay={entranceDelay(index)}>
                <PartnerMini partner={partner} onPress={() => router.push('/partners' as Href)} />
              </FadeInView>
            ))}
          </ScrollView>
        </FadeInView>
      ) : null,
    videos: () =>
      featured.length ? (
        <FadeInView key="videos" delay={360}>
          <SectionHeader icon="play-circle-outline" title={content.videos.title} subtitle={content.videos.subtitle} cta={content.videos.cta} onPress={() => router.push('/videos')} />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.strip}
            snapToInterval={VIDEO_WIDTH + spacing.sm}
            decelerationRate="fast"
          >
            {featured.slice(0, 6).map((video, index) => (
              <FadeInView key={video.id} delay={entranceDelay(index)}>
                <VideoCard video={video} width={VIDEO_WIDTH} onPress={() => playVideo(router, { url: video.url, title: video.title, poster: video.thumbnail })} />
              </FadeInView>
            ))}
          </ScrollView>
        </FadeInView>
      ) : null,
  };

  return (
    <Screen aboveTabBar backdrop={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.gold} colors={[colors.gold]} progressBackgroundColor={colors.surfaceElevated} />}>
      {/* Owner (2026-12-17, on a screenshot of it: «لأ ألغي دي» — «نافذة الإعلان نفسها»): the workshop ad popup no longer
          rises over the home. The event stays in the agenda with its booking, calendar button and Hijri date. */}
      {/* The hero leads for everyone; after it the blocks follow the persona's order (M74). */}
      <View style={styles.hero}>
        {/* M302: the search icon sits INSIDE the hero's corner, level with the emblem — nothing is added above the hero. */}
        <HomeSearchButton />
        {/* Perf (owner, 2026-10-19): the dust and neon-pulse loops left the home — they ran forever
            alongside every other animation and dragged weaker phones. The floating emblem stays. */}
        <FadeInView offset={12}>
          <Floating>
            {/* M363: the emblem on a medallion — a quiet outer ring, then a glass disc with a golden rim, a lit top
                edge and a STILL golden glow (no loop: the home's endless animations left in 2026-10-19). */}
            <View style={styles.emblemHalo}>
              <View style={styles.emblemRing}>
                <Image source={clubEmblem} style={styles.emblem} resizeMode="contain" accessibilityLabel={t('common.clubName')} />
              </View>
            </View>
          </Floating>
        </FadeInView>
        {/* M120 (owner): the club-name eyebrow left the hero — letter-spaced Arabic breaks the
            letter joins («فونت وحش»); the emblem and the title carry the name. */}
        <FadeInView delay={170} offset={10}>
          <Text style={styles.heroTitle}>{content.hero.title}</Text>
        </FadeInView>
        <FadeInView delay={250} offset={8}>
          <ClampText style={styles.heroSubtitle} text={greeting ? `${greeting} ${heroSubtitle}` : heroSubtitle} />
        </FadeInView>
        <FadeInView delay={330} offset={0}>
          <GoldHairline style={styles.heroDivider} />
        </FadeInView>
      </View>

      {/* M194 (owner): «أرباحي» — first thing under the hero for an approved affiliate only. */}
      <AffiliateHomeCard />

      {/* M102 (owner, third ask): the image at the very top is the CLUB HQ photo, never the podcast
          banner — the first HQ-gallery photo leads; the home.banner slot only fills an empty gallery.
          M270 (owner: «في فولدر اسمه Banner كله بنرات ممتازة… وزعها»): the club's moving banners take this
          spot when the owner filled them — each one opens its own screen; the HQ photo stays the fallback.
          Owner, the same night, on a banner standing right above the membership photo card (2026-11-25: «شيل دي يا
          غالي كفاية اللي تحتها ممتازة جدا»): a signed-in visitor who has not subscribed opens on that card alone, so
          the two pictures never stack; a guest and a subscribed member, who have no such card, keep the banners.
          M288 (owner, 2026-11-29: «زرار الاشتراك… مربوط بالصور في الأول»): the guest has that card too now, so he
          opens on it as well; only a subscribed member keeps the banners. */}
      {topVideo ? <HomeTopVideo url={topVideo} /> : status === 'guest' || (signedIn && me && me.membership.status !== 'active') ? null : <HomeSlides />}

      {/* M365-20 (owner, 2026-12-17): right under the persona film — the entrepreneur's gold doors, the neutral's two
          picture tiles, the investor's one «بنك المشاريع» picture. Keyed by persona: a new account mounts fresh. */}
      <HomeFilmDoors key={`filmDoors-${personaKey}`} doors={filmDoors} renderGold={renderGoldDoor} />

      {/* M262 (owner): the member's next HQ booking, with its entry pass — only when one is ahead. */}
      <NextVisitCard />

      {/* M341 (owner, 2026-12-08): under the hero, never above it — the one-tap «كيف كانت تجربتك؟» about a meetup
          or a request that just ended, then the paid member's short steps card. Each shows only when the server
          has something for this member. */}
      <SatisfactionCard />
      {/* M344: a week after an unlock in the Projects Bank — «هل تواصلت مع صاحب المشروع؟», once per project. */}
      <UnlockFollowUp />
      <JourneyChecklist />
      {/* M350 (owner, 2026-12-10): a NEW account's optional «أضف صورتك» step — one quiet card, upload now or «لاحقًا». */}
      <PhotoStepCard />

      {/* The HQ booking-hours card left this spot (owner's TestFlight pass, 2026-11-22: «مش اول حاجه كده خالص…
          تحت حتي شخصية ومسيرة»): it lives under the office photos of «جولة في النادي», below the people block. */}

      {/* M120 (owner's TestFlight feedback): the subscribe door, high on every non-member's home. */}
      <MembershipHomeCard photo={!topVideo} />

      {/* M261 (owner): the membership's benefits, out in the open — a card per group, the page one tap away.
          M365-21 (owner, 2026-12-17: «مزايا العضوية» stops blocking the top): here only one slim row for a non-member;
          the full block moved to the bottom, before the HQ / about links. */}
      {nonMember ? <MembershipBenefitsRow key="benefitsRow" /> : null}

      {/* M291 + M295, redrawn by M308 (owner, 2026-11-30): two picture tiles side by side — «لقاء مع المؤسس» and
          «دليل الأعضاء». M329 (owner, 2026-12-03): both for every visitor; without the annual membership the
          directory's tile opens its locked, blurred page. */}
      <HomeDoorTiles />

      {/* M176 (owner): the news moved a little lower and became a moving carousel with the live price strip. */}
      {order.slice(0, 2).map((key) => sections[key]?.() ?? null)}
      <NewsCarousel />
      {order.slice(2).map((key) => sections[key]?.() ?? null)}

      {/* M74's «هل حددت وجهتك؟» card left the neutral's home (owner, 2026-10-21); persona change
          stays reachable from the «تغيير التوجه» row in حسابي. */}

      {/* M365-21: the full benefits block, at the bottom of a non-member's home. */}
      {nonMember ? <MembershipBenefitsBlock key="benefitsBlock" /> : null}

      <FadeInView delay={400}>
        <View style={styles.footerLinks}>
          <FooterLink icon="business-outline" label={t('nav.hq')} onPress={() => router.push('/hq')} />
          <FooterLink icon="information-circle-outline" label={t('nav.about')} onPress={() => router.push('/about')} />
        </View>
      </FadeInView>
    </Screen>
  );
}

/**
 * M363: the home's own shape while its first data arrives (a first open with nothing saved) — the medallion, the
 * title and the two lines under it stand exactly where the hero will, then the picture, the two door tiles and a
 * row of four, so the page fills in without a jump. One light band sweeps all of it (Skeleton); still under
 * «reduce motion».
 */
function HomeSkeleton() {
  return (
    <Skeleton>
      <View style={styles.hero}>
        <SkeletonBlock width={88} height={88} radius={radii.pill} style={styles.ghostEmblem} />
        <View style={styles.ghostTitle}>
          <SkeletonBlock width="58%" height={18} />
        </View>
        <View style={styles.ghostLine}>
          <SkeletonBlock width="86%" />
        </View>
        <View style={styles.ghostLine}>
          <SkeletonBlock width="64%" />
        </View>
      </View>
      <SkeletonFrame style={styles.ghostBanner} />
      <View style={styles.ghostPair}>
        <SkeletonFrame style={styles.ghostDoor} />
        <SkeletonFrame style={styles.ghostDoor} />
      </View>
      <View style={styles.ghostHeading}>
        <SkeletonBlock width="42%" height={16} />
      </View>
      <View style={styles.ghostPair}>
        {[0, 1, 2, 3].map((index) => (
          <SkeletonFrame key={index} style={styles.ghostTile}>
            <SkeletonBlock width={40} height={40} radius={radii.pill} />
            <SkeletonBlock width="70%" height={10} />
          </SkeletonFrame>
        ))}
      </View>
    </Skeleton>
  );
}

/**
 * M261: the club's whole map as icon tiles, one row of four up front and the gold bar for the other eight.
 * M363: the block keeps its own «open» state — a tap on the bar draws these twelve tiles again, not the whole home.
 *
 * M261 (owner: «نبين كل… المخفية»): the four quick tiles grew into the club's whole map, for everyone — the screens
 * that only the account menu (or nothing at all, like the prices) used to reach. Twelve tiles either way, so the
 * rows of four stay full: the member's card and invite stand where the guest reads the services and «عنّا».
 * Owner's TestFlight pass (2026-11-22: «واقسام النادي نفس الفكرة… يكون بس 4 واضغط للمزيد»): one row of four — the HQ,
 * the meetups and workshops calendar, the workshops and the membership — and the same gold bar opens the other eight.
 */
function ClubSections({ signedIn, onOpen }: { signedIn: boolean; onOpen: (route: string) => void }) {
  const [open, setOpen] = useState(false);
  const tiles: { icon: IoniconName; label: string; route: string }[] = [
    { icon: 'business-outline', label: t('account.menu.hq'), route: '/hq' },
    { icon: 'calendar-outline', label: t('nav.agenda'), route: '/agenda' },
    { icon: 'easel-outline', label: t('nav.workshops'), route: '/workshops' },
    { icon: 'ribbon-outline', label: t('nav.membership'), route: '/membership' },
    signedIn ? { icon: 'card-outline', label: t('nav.card'), route: '/card' } : { icon: 'grid-outline', label: t('nav.services'), route: '/services' },
    { icon: 'stats-chart-outline', label: t('nav.markets'), route: '/markets' },
    { icon: 'sparkles-outline', label: t('nav.people'), route: '/people' },
    { icon: 'pricetags-outline', label: t('nav.partners'), route: '/partners' },
    { icon: 'document-text-outline', label: t('nav.decisions'), route: '/news/decisions' },
    { icon: 'play-circle-outline', label: t('account.menu.videos'), route: '/videos' },
    signedIn ? { icon: 'gift-outline', label: t('account.menu.invite'), route: '/invite' } : { icon: 'information-circle-outline', label: t('nav.about'), route: '/about' },
    { icon: 'chatbubbles-outline', label: t('account.menu.contact'), route: '/contact' },
  ];
  return (
    <>
      <SectionHeader icon="apps-outline" title={t('home.sections')} />
      <View style={styles.quickRow}>
        {(open ? tiles : tiles.slice(0, SECTIONS_SHOWN)).map((tile) => (
          <QuickAction key={tile.route} icon={tile.icon} label={tile.label} onPress={() => onOpen(tile.route)} />
        ))}
      </View>
      <MoreBar open={open} onPress={() => setOpen((value) => !value)} moreLabel={t('home.moreSections')} lessLabel={t('home.lessSections')} />
    </>
  );
}

/**
 * M85: the light 2-column service tiles, on the home too; M102 / M261 (owner: «يفضل اضغط للمزيد… ده اهم شئ»): the
 * rest of the grid waits behind one loud tap. M363: the grid keeps its own «open» state, like ClubSections.
 */
function ServicesGrid({ services, shownFirst, onOpen }: { services: Service[]; shownFirst: number; onOpen: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const shown = open ? services : services.slice(0, shownFirst);
  return (
    <>
      <View style={serviceGridStyle}>
        {shown.map((service, index) => (
          <FadeInView key={service.key} delay={entranceDelay(index)} style={serviceTileWrapStyle}>
            <ServiceTile service={service} onPress={() => onOpen(service.key)} />
          </FadeInView>
        ))}
      </View>
      {services.length > shownFirst ? <MoreBar open={open} onPress={() => setOpen((value) => !value)} moreLabel={t('home.moreServices')} lessLabel={t('home.lessServices')} /> : null}
    </>
  );
}

/**
 * M270: the home's moving banners — finished advertisements from the dashboard, changing on their own, each a
 * button to its own screen (the server names it), opening on a different one every launch. With none filled
 * (or on an older server) the HQ photo stands here as before.
 */
function HomeSlides() {
  const router = useRouter();
  const slides = useAppImages().data?.slides ?? [];
  if (!slides.length) return <HqBanner />;
  const open = (url: string) => {
    const slide = slides.find((entry) => entry.url === url);
    // M304: the dashboard counts the taps per banner (the banner's id alone, guests too).
    if (slide) reportBannerTap(slide.id);
    if (slide) router.push(slide.route as Href);
  };
  return (
    <FadeInView delay={140}>
      <RotatingBanner urls={slides.map((slide) => slide.url)} height={200} steady startAt={launchStart(slides.length)} onPress={open} accessibilityLabel={t('common.clubName')} style={styles.slides} />
    </FadeInView>
  );
}

/** M102: the home's top image — the real HQ, opening the HQ screen; the banner slot is the fallback. */
function HqBanner() {
  const router = useRouter();
  const photos = useHq().data?.photos ?? [];
  // M127: a different HQ photo each app open (same one for the whole session).
  // Owner, on a wordless hall photograph standing alone above the membership card (2026-11-25: «الصورة دي ملهاش
  // داعي خالص شيلها»): no stand-in here — this spot shows a picture only when it has something to say (a lettered
  // banner) or the owner's own HQ gallery.
  const photo = photos.length > 0 ? photos[Math.floor(HQ_BANNER_DRAW * photos.length) % photos.length] : null;
  if (!photo) return <SlotBanner slot="home.banner" />;
  return (
    <FadeInView delay={140}>
      <PressScale onPress={() => router.push('/hq')} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={t('nav.hq')}>
        <CachedImage source={{ uri: sized(photo, 360) }} style={styles.hqBanner} resizeMode="cover" resizeMethod="resize" accessibilityLabel={t('nav.hq')} />
      </PressScale>
    </FadeInView>
  );
}

/** Icons pass: three live counts — the bank's projects, its sectors, the services. All from the API, never hardcoded. */
/** M74 addition 3: a guest's gateway — one compact icon chip per persona, the three side by side. */
function PortalChip({ portal, onPress }: { portal: HomePortal; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.lg} accessibilityRole="button" accessibilityLabel={`${portal.title} — ${portal.subtitle}`}>
      <GlassCard golden radius={radii.lg} style={styles.portalChip}>
        <GoldGradient style={styles.portalChipIcon}>
          <Ionicons name={iconFor(portal.icon, 'grid-outline')} size={22} color={colors.goldInk} />
        </GoldGradient>
        <Text style={styles.portalChipTitle} numberOfLines={1}>
          {portal.title}
        </Text>
        <Text style={styles.portalChipSubtitle} numberOfLines={1}>
          {portal.subtitle}
        </Text>
      </GlassCard>
    </PressScale>
  );
}

/** M102 / M261: the loud gold «اضغط للمزيد» bar (owner: «ده اهم شئ… حلوة جدا»), shared by the services grid and the club sections. */
function MoreBar({ open, onPress, moreLabel, lessLabel }: { open: boolean; onPress: () => void; moreLabel: string; lessLabel: string }) {
  const label = open ? lessLabel : moreLabel;
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.md} accessibilityRole="button" accessibilityLabel={label}>
      <View style={styles.moreServices}>
        <Text style={styles.moreServicesText}>{label}</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.goldInk} />
      </View>
    </PressScale>
  );
}

/** M84 (owner): the shortcuts that lived deep in «حسابي», now icon tiles on the first page — icons gently alive. */
function QuickAction({ icon, label, onPress }: { icon: IoniconName; label: string; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.lg} wrapStyle={styles.quickItem} accessibilityRole="button" accessibilityLabel={label}>
      <GlassCard radius={radii.lg} style={styles.quickCard}>
        <Floating amplitude={2} duration={2200}>
          <View style={styles.quickIcon}>
            <Ionicons name={icon} size={22} color={colors.gold} />
          </View>
        </Floating>
        {/* Two lines, and a label a little too long for them shrinks to fit instead of ending in «…»
            (English «Club headquarters a…», emulator review item 26). */}
        <Text style={styles.quickLabel} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>
          {label}
        </Text>
      </GlassCard>
    </PressScale>
  );
}

/** M74-8: the advisor-as-companion card — the neutral's central guide; every chip is a suggested next step. */
function AdvisorCompanionCard({ block, onChip, onOpen }: { block: NonNullable<HomeContent['advisor']>; onChip: (route: string) => void; onOpen: () => void }) {
  return (
    <GlassCard golden radius={radii.xl} style={styles.advisorCard}>
      <View style={styles.advisorHead}>
        <Floating amplitude={2} duration={2400}>
          <GoldGradient style={styles.advisorIcon}>
            <Ionicons name="sparkles" size={22} color={colors.goldInk} />
          </GoldGradient>
        </Floating>
        <View style={styles.advisorTexts}>
          <Text style={styles.advisorTitle}>{block.title}</Text>
          <ClampText style={styles.advisorSubtitle} text={block.subtitle} />
        </View>
      </View>
      <View style={styles.advisorChips}>
        {block.chips.map((chip) => (
          <PressScale key={chip.label} onPress={() => onChip(chip.route)} glow glowRadius={radii.pill} accessibilityRole="button" accessibilityLabel={chip.label} hitSlop={6} style={styles.advisorChip}>
            <Text style={styles.advisorChipText}>{chip.label}</Text>
          </PressScale>
        ))}
      </View>
      <PressScale onPress={onOpen} glow glowRadius={radii.md} accessibilityRole="button" accessibilityLabel={block.cta}>
        <GoldGradient style={styles.advisorCta}>
          <Ionicons name="chatbubbles" size={18} color={colors.goldInk} />
          <Text style={styles.advisorCtaText}>{block.cta}</Text>
        </GoldGradient>
      </PressScale>
    </GlassCard>
  );
}

/** M74-7: the featured podcast card — the studio as the member's stage. */
function PodcastStageCard({ block, onPress }: { block: NonNullable<HomeContent['podcast']>; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={block.cta}>
      <GlassCard golden radius={radii.xl} style={styles.podcastCard}>
        <Floating amplitude={2} duration={2600}>
          <GoldGradient style={styles.podcastIcon}>
            <Ionicons name="mic" size={26} color={colors.goldInk} />
          </GoldGradient>
        </Floating>
        <View style={styles.podcastTexts}>
          <Text style={styles.podcastTitle}>{block.title}</Text>
          <Text style={styles.podcastSubtitle} numberOfLines={3}>{block.subtitle}</Text>
          <View style={styles.podcastCtaRow}>
            <Text style={styles.podcastCta}>{block.cta}</Text>
            <Ionicons name={chevronForward()} size={14} color={colors.goldText} />
          </View>
        </View>
      </GlassCard>
    </PressScale>
  );
}

/** M74-5: what the membership saves while he explores — golden bullets, one quiet CTA to the membership screen. */
function SavingsCard({ block, onPress }: { block: NonNullable<HomeContent['savings']>; onPress: () => void }) {
  return (
    <GlassCard radius={radii.xl} style={styles.savingsCard}>
      <Text style={styles.savingsTitle}>{block.title}</Text>
      <ClampText style={styles.savingsSubtitle} text={block.subtitle} />
      <View style={styles.savingsList}>
        {block.items.map((item) => (
          <View key={item} style={styles.savingsRow}>
            <Ionicons name="diamond" size={12} color={colors.goldText} />
            <Text style={styles.savingsItem}>{item}</Text>
          </View>
        ))}
      </View>
      <PressScale onPress={onPress} glow glowRadius={radii.md} accessibilityRole="button" accessibilityLabel={block.cta}>
        <View style={styles.savingsCta}>
          <Text style={styles.savingsCtaText}>{block.cta}</Text>
          <Ionicons name={chevronForward()} size={16} color={colors.goldText} />
        </View>
      </PressScale>
    </GlassCard>
  );
}

/** M99a: the guest's «مميزات العضوية» card — his first content block, one tap to the full copy. */
function MembershipTeaserCard({ block, onPress }: { block: HomeContent['membership']; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.xl} accessibilityRole="button" accessibilityLabel={block.cta}>
      <GlassCard golden radius={radii.xl} style={styles.membershipCard}>
        <Floating amplitude={2} duration={2600}>
          <GoldGradient style={styles.membershipIcon}>
            <Ionicons name="star" size={24} color={colors.goldInk} />
          </GoldGradient>
        </Floating>
        <View style={styles.membershipTexts}>
          <Text style={styles.membershipTitle}>{block.title}</Text>
          <Text style={styles.membershipSubtitle} numberOfLines={3}>{block.subtitle}</Text>
          <View style={styles.membershipCtaRow}>
            <Text style={styles.membershipCta}>{block.cta}</Text>
            <Ionicons name={chevronForward()} size={14} color={colors.goldText} />
          </View>
        </View>
      </GlassCard>
    </PressScale>
  );
}

/** M270: the entrepreneur's second door wears its own photographs once the owner filled the set; the gold bar until then. */
function AppPublishDoor({ onPress }: { onPress: () => void }) {
  const photos = usePhotoSetOrStandin('home.card.app-publish');
  if (photos.length) return <PhotoDoorCard photos={photos} title={t('home.appPublish')} hint={t('home.appPublishHint')} onPress={onPress} />;
  return <GoldDoorCard icon="phone-portrait-outline" title={t('home.appPublish')} hint={t('home.appPublishHint')} onPress={onPress} />;
}

/** M74 + M102 (owner): the entrepreneur's gold doors — شركاء النجاح and نشر تطبيقه, twins by design. */
function GoldDoorCard({ icon, title, hint, onPress }: { icon: IoniconName; title: string; hint: string; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.lg} accessibilityRole="button" accessibilityLabel={title}>
      <GoldGradient style={styles.plusCard}>
        <View style={styles.plusBadge}>
          <Ionicons name={icon} size={icon === 'add' ? 30 : 24} color={colors.gold} />
        </View>
        <View style={styles.plusTexts}>
          <Text style={styles.plusTitle}>{title}</Text>
          {/* Two lines: one line cut the mixed text inside the English name («…App S», emulator review item 28). */}
          <Text style={styles.plusHint} numberOfLines={2}>
            {hint}
          </Text>
        </View>
        <Ionicons name={chevronForward()} size={20} color={colors.goldInk} />
      </GoldGradient>
    </PressScale>
  );
}

/** A partner on the home strip: the logo and the name; the card opens the partners page. */
function PartnerMini({ partner, onPress }: { partner: Partner; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.lg} accessibilityLabel={partner.name}>
      <GlassCard radius={radii.lg} style={styles.mini}>
        <View style={styles.miniLogoBox}>
          {partner.logoUrl ? (
            <CachedImage source={{ uri: sized(partner.logoUrl, MINI_LOGO) }} style={styles.miniLogo} resizeMode="contain" accessibilityLabel={partner.name} />
          ) : (
            <View style={styles.miniLogoFallback}>
              <Ionicons name="business-outline" size={28} color={colors.gold} />
            </View>
          )}
        </View>
        <Text style={styles.miniName} numberOfLines={2}>
          {partner.name}
        </Text>
      </GlassCard>
    </PressScale>
  );
}

function FooterLink({ icon, label, onPress }: { icon: IoniconName; label: string; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} glow glowRadius={radii.md} wrapStyle={styles.footerLinkWrap} style={styles.footerLink}>
      <Ionicons name={icon} size={20} color={colors.gold} />
      <Text style={styles.footerLinkText}>{label}</Text>
    </PressScale>
  );
}

const styles = themedStyles(() => ({
  // M85c: the hero got compact — the screen belongs to the content, not the emblem.
  hero: { alignItems: 'center', gap: 2, paddingTop: spacing.xs },
  // M363: the medallion keeps the hero's 88 pt — an outer ring as a quiet wash, the lit disc inside it.
  emblemHalo: {
    width: 88,
    height: 88,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.goldFaint,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    marginBottom: 2,
  },
  emblemRing: {
    width: 74,
    height: 74,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    experimental_backgroundImage: `${gradients.goldWash}, ${gradients.surface}`,
    borderWidth: 1,
    borderColor: colors.borderGold,
    // A still glow: the warm lit edge inside, the golden halo outside (navy depth in the light theme).
    boxShadow: `inset 0 1px 0 ${colors.highlightGold}, ${shadows.glowGoldStrong}`,
  },
  emblem: { width: 58, height: 58 },
  // M363: the skeleton's ghosts — the same boxes as the hero's lines (title 34, text 26) and the blocks under it.
  ghostEmblem: { marginBottom: 2 },
  ghostTitle: { height: 34, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  ghostLine: { height: 26, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  ghostBanner: { height: 200, borderRadius: radii.xl, marginTop: spacing.md },
  ghostPair: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  ghostDoor: { flex: 1, aspectRatio: 4 / 6, borderRadius: radii.xl },
  ghostHeading: { height: 28, justifyContent: 'center', marginTop: spacing.sm },
  ghostTile: { flex: 1, height: 92, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  heroDivider: { width: 72, marginTop: spacing.xs, alignSelf: 'center' },
  heroTitle: { fontFamily: fonts.bold, fontSize: 22, lineHeight: 34, color: colors.textPrimary, textAlign: 'center' },
  heroSubtitle: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  // M102: the HQ photo crowning the home.
  hqBanner: {
    width: '100%',
    height: 150,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    backgroundColor: colors.surfaceElevated,
    marginTop: spacing.sm,
    boxShadow: shadows.lift,
  },
  // M270: the moving banners sit a little apart from the hero and lift off the page.
  slides: { marginTop: spacing.sm, boxShadow: shadows.lift },
  // M102 (owner): «اضغط للمزيد» must CATCH the eye — a full gold bar, not a quiet outline.
  moreServices: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm + 4,
    borderRadius: radii.md,
    backgroundColor: colors.gold,
    experimental_backgroundImage: gradients.gold,
    // M363: the metal bevel inside the bar, its halo outside.
    boxShadow: `${shadows.bevel}, ${shadows.glowGold}`,
    marginTop: spacing.sm,
  },
  moreServicesText: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 23, color: colors.goldInk },
  // M74: the guest's three gateway chips, side by side and compact.
  portalsRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  portalItem: { flex: 1 },
  portalChip: { alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.sm + 2, paddingHorizontal: spacing.xs },
  portalChipIcon: {
    width: 44,
    height: 44,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: `${shadows.bevel}, ${shadows.glowGoldFaint}`,
  },
  portalChipTitle: { fontFamily: fonts.bold, fontSize: 14, lineHeight: 22, color: colors.textPrimary, textAlign: 'center' },
  portalChipSubtitle: { ...typography.caption, fontSize: 10, lineHeight: 15, color: colors.textSecondary, textAlign: 'center' },
  // M84: the quick-action icon tiles.
  // M261: rows of four that wrap (twelve tiles); the basis leaves room for the three gaps of a row.
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  quickItem: { flexBasis: '21%', flexGrow: 1 },
  quickCard: { alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.sm, paddingHorizontal: 4 },
  // M363: the icon sits in a small lit well — a golden rim and a warm top edge instead of a flat wash.
  quickIcon: {
    width: 40,
    height: 40,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.goldSoft,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    boxShadow: `inset 0 1px 0 ${colors.highlightGold}, ${shadows.glowGoldFaint}`,
  },
  // Reserved two-line height: a one-line label keeps its tile as tall as the rest of the row.
  quickLabel: { ...typography.caption, fontSize: 10, lineHeight: 15, minHeight: 30, fontFamily: fonts.medium, color: colors.textPrimary, textAlign: 'center' },
  // M74-8: the advisor companion card.
  advisorCard: { gap: spacing.sm, padding: spacing.md, marginTop: spacing.sm },
  advisorHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  advisorIcon: {
    width: 44,
    height: 44,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: `${shadows.bevel}, ${shadows.glowGoldFaint}`,
  },
  advisorTexts: { flex: 1, gap: 2 },
  advisorTitle: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 24, color: colors.textPrimary, textAlign: textStart },
  advisorSubtitle: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  advisorChips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  advisorChip: {
    paddingVertical: 6,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    backgroundColor: colors.goldFaint,
  },
  advisorChipText: { ...typography.caption, fontFamily: fonts.medium, color: colors.textPrimary },
  advisorCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    boxShadow: `${shadows.bevel}, ${shadows.glowGoldFaint}`,
  },
  advisorCtaText: { fontFamily: fonts.bold, fontSize: 14, lineHeight: 22, color: colors.goldInk },
  // M74-7: the podcast stage card.
  podcastCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, marginTop: spacing.sm },
  podcastIcon: {
    width: 56,
    height: 56,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: `${shadows.bevel}, ${shadows.glowGold}`,
  },
  podcastTexts: { flex: 1, gap: 2 },
  podcastTitle: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 23, color: colors.textPrimary, textAlign: textStart },
  podcastSubtitle: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  podcastCtaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  podcastCta: { fontFamily: fonts.bold, fontSize: 13, lineHeight: 20, color: colors.goldText },
  // M74-5: the savings card.
  savingsCard: { gap: spacing.xs, padding: spacing.md, marginTop: spacing.sm },
  savingsTitle: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 24, color: colors.textPrimary, textAlign: textStart },
  savingsSubtitle: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  savingsList: { gap: spacing.xs, marginTop: 2 },
  savingsRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  savingsItem: { ...typography.body, fontSize: 13, lineHeight: 21, color: colors.textPrimary, flex: 1, textAlign: textStart },
  savingsCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    marginTop: spacing.xs,
  },
  savingsCtaText: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 22, color: colors.goldText },
  // M99a: the guest's membership card.
  membershipCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, marginTop: spacing.sm },
  membershipIcon: {
    width: 52,
    height: 52,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: `${shadows.bevel}, ${shadows.glowGold}`,
  },
  membershipTexts: { flex: 1, gap: 2 },
  membershipTitle: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 23, color: colors.textPrimary, textAlign: textStart },
  membershipSubtitle: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  membershipCtaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  membershipCta: { fontFamily: fonts.bold, fontSize: 13, lineHeight: 20, color: colors.goldText },
  // M74: the entrepreneur's «+» to شركاء النجاح — deliberately unlike every other card.
  plusCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.xl,
    // M363: a slab of the logo's metal — bevelled edges inside, the halo outside.
    boxShadow: `${shadows.bevel}, ${shadows.glowGold}`,
  },
  // The dark socket the icon sits in: pressed into the metal (a shade along its top edge).
  plusBadge: {
    width: 48,
    height: 48,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.goldInk,
    boxShadow: 'inset 0 2px 3px rgba(0, 0, 0, 0.55)',
  },
  plusTexts: { flex: 1, gap: 2 },
  plusTitle: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 24, color: colors.goldInk, textAlign: textStart },
  plusHint: { ...typography.caption, color: colors.goldInk, opacity: 0.8, textAlign: textStart },
  list: { gap: spacing.sm, marginTop: spacing.sm },
  // The same distance under a section's description as the agenda, people and meetups strips (emulator review item 25).
  strip: { gap: spacing.sm, paddingTop: spacing.sm, paddingBottom: spacing.xs },
  mini: {
    width: MINI_WIDTH,
    gap: spacing.xs,
    padding: spacing.sm,
    alignItems: 'center',
  },
  miniLogoBox: {
    width: MINI_LOGO,
    height: MINI_LOGO,
    padding: spacing.xs,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderGoldSoft,
    backgroundColor: colors.white,
    overflow: 'hidden',
  },
  miniLogo: { width: '100%', height: '100%' },
  miniLogoFallback: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  miniName: { ...typography.caption, fontFamily: fonts.medium, color: colors.textPrimary, textAlign: 'center', minHeight: 40 },
  footerLinks: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  footerLinkWrap: { flex: 1 },
  footerLink: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    // M363: the same glass as the cards — the sheen, the lit top edge and the depth.
    experimental_backgroundImage: `${gradients.sheen}, ${gradients.surface}`,
    boxShadow: shadows.card,
  },
  footerLinkText: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 22, color: colors.textPrimary },
}));
