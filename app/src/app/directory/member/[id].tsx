import { useLocalSearchParams } from 'expo-router';

import { useDirectoryMember } from '@/api/directory';
import { useAuth } from '@/auth/AuthProvider';
import { CardPage } from '@/components/directory/CardPage';

/** M295: one member's card, opened from the directory list. */
export default function DirectoryMemberScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { status } = useAuth();
  const query = useDirectoryMember(typeof id === 'string' ? id : undefined, status !== 'loading');
  return <CardPage answer={query.data} loading={status === 'loading' || query.isLoading} error={query.error} onRetry={() => void query.refetch()} />;
}
