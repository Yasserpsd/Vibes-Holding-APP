import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { followedProjectsKey, isFollowedList, projectsApi, useFollowedProjects } from '@/api/queries';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, spacing, typography } from '@/theme/tokens';

/**
 * M298 «متابعة المشروع»: any signed-in account follows a project and gets one app notification when it changes
 * (the server decides what a change is). A guest is sent to sign in. Following unlocks nothing: the founder's
 * contact and the deck stay behind «فتح المشروع» (rule 4). The one explaining sentence shows only after the tap.
 */
export function ProjectFollow({ projectId }: { projectId: number }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { status, me } = useAuth();
  const account = status === 'signedIn' ? String(me?.id ?? 'me') : null;
  const followed = useFollowedProjects(account);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second tap in the same frame passes the `busy` state (it updates after the render): the ref closes that gap.
  const inFlight = useRef(false);

  if (status === 'loading') return null;
  const following = followed.data?.ids.includes(projectId) ?? false;

  const toggle = async () => {
    if (!account) {
      router.push('/auth/login');
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = following ? await projectsApi.unfollow(String(projectId)) : await projectsApi.follow(String(projectId));
      queryClient.setQueryData(followedProjectsKey(account), { ids: result.ids });
      // The bank's «أتابعها» list is asked for again the next time it is shown.
      void queryClient.invalidateQueries({ predicate: (query) => isFollowedList(query.queryKey) });
      setHint(result.following);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <AppButton
        label={t(following ? 'project.unfollow' : 'project.follow')}
        icon={following ? 'notifications' : 'notifications-outline'}
        variant={following ? 'ghost' : 'outline'}
        loading={busy}
        onPress={() => void toggle()}
      />
      {hint && following ? <Text style={styles.hint}>{t('project.followHint')}</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = themedStyles(() => ({
  wrap: { gap: spacing.xs },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  error: { ...typography.caption, color: colors.danger, textAlign: textStart },
}));
