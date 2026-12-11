import { useLocalSearchParams } from 'expo-router';

import { useDirectoryMember } from '@/api/directory';
import { useAuth } from '@/auth/AuthProvider';
import { CardPage } from '@/components/directory/CardPage';
import { useScreenShield } from '@/lib/screenShield';

/** M295: one member's card, opened from the directory list. */
export default function DirectoryMemberScreen() {
  // M357 (owner, 2026-12-12: «دليل الأعضاء… ممنوع فيه سكرين شوت خالص… بدون ما نكتب… يطلع شاشه سودا»): silent, no notice.
  useScreenShield('directory-member');
  const { id } = useLocalSearchParams<{ id: string }>();
  const { status } = useAuth();
  const query = useDirectoryMember(typeof id === 'string' ? id : undefined, status !== 'loading');
  return <CardPage answer={query.data} loading={status === 'loading' || query.isLoading} error={query.error} onRetry={() => void query.refetch()} />;
}
