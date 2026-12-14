import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAuthConfig } from '@/api/auth';
import { useHomeContent } from '@/api/content';
import { useAuth } from '@/auth/AuthProvider';
import { AdvisorChat } from '@/components/advisor/AdvisorChat';
import { openingFor, parseContextParams, type ChatContext, type ChatOpening, type ContextParams } from '@/components/advisor/context';
import { AppButton } from '@/components/AppButton';
import { Aurora } from '@/components/lux';
import { entranceDelay, FadeInView, Skeleton, SkeletonBlock, SkeletonFrame } from '@/components/motion';
import { PlaceholderScreen } from '@/components/PlaceholderScreen';
import { t } from '@/i18n';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing } from '@/theme/tokens';

export default function AdvisorScreen() {
  const router = useRouter();
  const { status, me } = useAuth();
  const { data: config } = useAuthConfig();
  const home = useHomeContent();
  const params = useLocalSearchParams<ContextParams>();
  const [handledKey, setHandledKey] = useState<string | null>(null);
  const [context, setContext] = useState<ChatContext | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [send, setSend] = useState(false);

  // Set by the floating «اسأل المستشار» button, the inline «ناقش … مع المستشار» buttons, the home portals and services.
  const incoming = parseContextParams(params);
  if (incoming && incoming.key !== handledKey) {
    setHandledKey(incoming.key);
    setContext(incoming.context);
    setPrompt(incoming.prompt);
    setSend(Boolean(incoming.send));
  }

  // The neutral portal lets the advisor open the conversation (server copy); every other context opens with
  // starter questions that fit it, a service's suggested first message leading them.
  const opening = useMemo<ChatOpening | null>(() => {
    if (!context) return null;
    if (context.type === 'portal' && context.id === 'neutral' && home.data) return home.data.neutralOpening;
    return openingFor(context, prompt, send);
  }, [context, prompt, send, home.data]);

  if (status === 'loading') {
    return (
      // M363: the chat's own shape while the session is read — the advisor's bubble, the member's, the advisor's
      // again, and the composer at the bottom — instead of a lone spinner. One light band sweeps all of it.
      <SafeAreaView style={styles.loading} accessibilityLabel={t('common.loading')}>
        <Aurora />
        <Skeleton style={styles.ghostChat}>
          <SkeletonFrame style={[styles.ghostBubble, styles.ghostTheirs]}>
            <SkeletonBlock width="82%" />
            <SkeletonBlock width="56%" />
          </SkeletonFrame>
          <SkeletonFrame style={[styles.ghostBubble, styles.ghostMine]}>
            <SkeletonBlock width="70%" />
          </SkeletonFrame>
          <SkeletonFrame style={[styles.ghostBubble, styles.ghostTheirs, styles.ghostLong]}>
            <SkeletonBlock width="90%" />
            <SkeletonBlock width="76%" />
            <SkeletonBlock width="44%" />
          </SkeletonFrame>
          <View style={styles.ghostSpace} />
          <SkeletonFrame style={styles.ghostComposer} />
        </Skeleton>
      </SafeAreaView>
    );
  }

  if (status === 'guest') {
    return (
      <PlaceholderScreen
        title={t('advisor.title')}
        description={t('advisor.signInDescription')}
      >
        <FadeInView delay={entranceDelay(2)} style={styles.actions}>
          <AppButton label={t('auth.login.title')} icon="log-in-outline" onPress={() => router.push('/auth/login')} />
          {config?.registrationOpen === false || config?.quickEntry ? null : (
            <AppButton label={t('auth.register.title')} variant="outline" icon="person-add-outline" onPress={() => router.push('/auth/register')} />
          )}
        </FadeInView>
      </PlaceholderScreen>
    );
  }

  return (
    <AdvisorChat
      key={me?.id ?? 'me'}
      context={context}
      opening={opening}
      onClearContext={() => {
        setContext(null);
        setPrompt(null);
        setSend(false);
      }}
    />
  );
}

const styles = themedStyles(() => ({
  loading: { flex: 1, backgroundColor: colors.black },
  ghostChat: { flex: 1, gap: spacing.md, padding: spacing.md },
  ghostBubble: { gap: spacing.sm, padding: spacing.md, borderRadius: radii.lg },
  ghostTheirs: { width: '74%', alignSelf: 'flex-start' },
  ghostMine: { width: '52%', alignSelf: 'flex-end' },
  ghostLong: { width: '82%' },
  ghostSpace: { flex: 1 },
  ghostComposer: { height: 52, borderRadius: radii.pill },
  actions: { gap: spacing.sm, alignSelf: 'stretch' },
}));
