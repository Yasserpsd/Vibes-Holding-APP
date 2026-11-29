import { Redirect, useLocalSearchParams, type Href } from 'expo-router';

import { useAuthConfig } from '@/api/auth';
import { FadeInView, entranceDelay } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { QuickEntryForm } from '@/components/QuickEntryForm';
import { Screen } from '@/components/Screen';
import { t } from '@/i18n';

/**
 * M289 (owner, 2026-11-29, on «تقصير أول دخول بـ Apple و Google»): a first Google / Apple sign-in used to open the
 * whole sign-up form (M212). The provider has already given the name and the address, so what is left is the short
 * road of the quick entry: the mobile number here, its WhatsApp code, then the category and the job. A number that
 * already has an account signs that account in with its code instead of being refused.
 */
export default function SocialNumberScreen() {
  const params = useLocalSearchParams<{ signupToken?: string; provider?: string; name?: string; email?: string }>();
  const { data: config } = useAuthConfig();
  const provider = params.provider === 'apple' ? 'apple' : 'google';

  // A restored screen without its token has nothing to finish.
  if (!params.signupToken) return <Redirect href={'/auth/login' as Href} />;

  return (
    <Screen title={t('quick.social.title')} subtitle={t('quick.social.subtitle', { provider: provider === 'apple' ? 'Apple' : 'Google' })}>
      {params.email ? (
        <FadeInView delay={entranceDelay(0)}>
          <Notice tone="success" text={t('quick.social.signedAs', { email: `‎${params.email}‎` })} />
        </FadeInView>
      ) : null}
      <FadeInView delay={entranceDelay(1)}>
        <QuickEntryForm config={config} social={{ token: params.signupToken, provider, name: params.name ?? '' }} />
      </FadeInView>
    </Screen>
  );
}
