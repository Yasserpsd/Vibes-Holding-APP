import { Stack, useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, Text } from 'react-native';

import { usePosts } from '@/api/posts';
import { useAuth } from '@/auth/AuthProvider';
import { useAdvisorScreen } from '@/components/advisor/AskAdvisor';
import { AppButton } from '@/components/AppButton';
import { entranceDelay, FadeInView } from '@/components/motion';
import { MarkAllReadButton, PostCard } from '@/components/PostsBlock';
import { RenewalNotices } from '@/components/RenewalNotices';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { isPostUnread, useReadPosts } from '@/lib/readPosts';
import { themedStyles } from '@/theme/styles';
import { colors, typography } from '@/theme/tokens';

/** Every «رسائل الإدارة» post, newest first (M243: a pin keeps its date); older pages load on demand. M29: it is the member's inbox. */
export default function PostsScreen() {
  const query = usePosts();
  const { me } = useAuth();
  const router = useRouter();
  const [refreshing, setRefreshing] = useState(false);
  useAdvisorScreen({ type: 'screen', id: 'posts', title: t('nav.posts') });
  // M242: opening this list no longer marks anything read — each message stays unread (gold dot, semi-bold title)
  // until the member opens it, or taps «تعليم الكل كمقروء».
  const read = useReadPosts();
  const posts = query.data?.pages.flatMap((page) => page.posts) ?? [];
  const unreadIds = posts.filter((post) => isPostUnread(post, read)).map((post) => post.id);

  const onRefresh = async () => {
    setRefreshing(true);
    await query.refetch();
    setRefreshing(false);
  };

  if (!query.data) {
    return (
      <Screen>
        <Stack.Screen options={{ title: t('nav.posts') }} />
        <StateView loading={query.isPending} error={query.error} onRetry={() => void query.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.gold} colors={[colors.gold]} progressBackgroundColor={colors.surfaceElevated} />}>
      <Stack.Screen options={{ title: t('nav.posts') }} />
      {me?.isAdmin ? (
        <FadeInView offset={10}>
          <AppButton label={t('posts.compose')} icon="send" onPress={() => router.push('/posts/compose' as Href)} />
        </FadeInView>
      ) : null}
      {/* M299: a membership reminder that still stands (renewal, unused HQ hours); nothing otherwise. */}
      <RenewalNotices />
      {posts.length === 0 ? (
        <FadeInView offset={10}>
          <Text style={styles.empty}>{t('posts.empty')}</Text>
        </FadeInView>
      ) : null}
      <MarkAllReadButton ids={unreadIds} />
      {posts.map((post, index) => (
        <FadeInView key={post.id} delay={entranceDelay(index)}>
          <PostCard post={post} />
        </FadeInView>
      ))}
      {query.hasNextPage ? (
        <AppButton
          label={query.isFetchingNextPage ? t('common.loadingMore') : t('common.loadMore')}
          variant="outline"
          icon="chevron-down"
          loading={query.isFetchingNextPage}
          onPress={() => void query.fetchNextPage()}
        />
      ) : null}
    </Screen>
  );
}

const styles = themedStyles(() => ({
  empty: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
}));
