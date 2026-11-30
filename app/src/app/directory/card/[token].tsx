import { useLocalSearchParams } from 'expo-router';

import { useScannedCard } from '@/api/directory';
import { useAuth } from '@/auth/AuthProvider';
import { CardPage } from '@/components/directory/CardPage';

/**
 * M295: where a scanned QR lands (`<scheme>://directory/card/<token>`, handed over by the server's `/c/<token>`
 * page). The token is opaque: the server answers with the card only for a member with an active membership, and
 * with nothing at all once the holder renewed his code or left the directory. A cold start waits for the saved
 * session before it asks.
 */
export default function ScannedCardScreen() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { status } = useAuth();
  const query = useScannedCard(typeof token === 'string' ? token : undefined, status !== 'loading');
  return <CardPage answer={query.data} loading={status === 'loading' || query.isLoading} error={query.error} onRetry={() => void query.refetch()} scanned />;
}
