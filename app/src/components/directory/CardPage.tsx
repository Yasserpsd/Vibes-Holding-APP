import { useRouter, type Href } from 'expo-router';

import { ApiError } from '@/api/client';
import type { CardAnswer, ScannedAnswer } from '@/api/directory';
import { AppButton } from '@/components/AppButton';
import { IntroAction, MemberCard } from '@/components/directory/DirectoryParts';
import { RequesterProfile } from '@/components/directory/RequesterProfile';
import { LockedNotice } from '@/components/LockedNotice';
import { FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';

type Props = {
  answer: CardAnswer | ScannedAnswer | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  /** Opened by a scanned QR: the way on is the directory itself, not «back». */
  scanned?: boolean;
};

/** M295: a member's card with the introduction action — the same page from the list and from a scanned QR. */
export function CardPage({ answer, loading, error, onRetry, scanned = false }: Props) {
  const router = useRouter();
  const toDirectory = <AppButton label={t('directory.title')} variant="outline" icon="people-outline" onPress={() => router.replace('/directory' as Href)} />;

  if (!answer) {
    // A card that is gone (its member left, was hidden, or renewed his code) is a plain sentence, not a retry.
    const gone = error instanceof ApiError && error.status === 404;
    return (
      <Screen title={t('directory.card.title')}>
        {gone ? <Notice tone="warning" text={t('directory.card.unavailable')} /> : <StateView loading={loading} error={error} onRetry={onRetry} />}
        {gone ? toDirectory : null}
      </Screen>
    );
  }

  if (answer.locked) {
    return (
      <Screen title={t('directory.card.title')}>
        <LockedNotice text={t(answer.reason === 'guest' ? 'directory.locked.guest' : 'directory.locked.membership')} guest={answer.reason === 'guest'} />
        <AppButton label={t('account.benefits')} variant="outline" icon="ribbon-outline" onPress={() => router.push('/membership')} />
      </Screen>
    );
  }

  if ('self' in answer && answer.self) {
    return (
      <Screen title={t('directory.card.title')}>
        <Notice tone="info" text={t('directory.card.self')} />
        <AppButton label={t('directory.myCard')} icon="qr-code-outline" onPress={() => router.replace('/directory/me' as Href)} />
      </Screen>
    );
  }

  // M327: a member who asked THIS account opens as his whole profile, with the answer on the same page.
  if (answer.about && (answer.relation === 'incoming' || answer.relation === 'accepted')) {
    const leave = () => (router.canGoBack() ? router.back() : router.replace('/directory/requests' as Href));
    return (
      <Screen title={t('directory.profile.title')} photo={false}>
        <RequesterProfile view={answer} about={answer.about} onDeclined={leave} />
        {scanned ? toDirectory : null}
      </Screen>
    );
  }

  return (
    <Screen title={t('directory.card.title')}>
      <FadeInView offset={12}>
        <MemberCard card={answer.card} large />
      </FadeInView>
      <IntroAction view={answer} />
      {scanned ? toDirectory : null}
    </Screen>
  );
}
