import { usePathname, useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { authApi, phoneStepPath, useAuthConfig } from '@/api/auth';
import { errorMessage } from '@/api/client';
import { useAuth } from '@/auth/AuthProvider';
import { availableSocialProvider, socialSignIn } from '@/auth/social';
import { AppButton } from '@/components/AppButton';
import { GoldHairline } from '@/components/lux';
import { FadeInView } from '@/components/motion';
import { t } from '@/i18n';
import { trackRegistration } from '@/lib/adsAttribution';
import { markIntroDue } from '@/lib/introGate';
import { themedStyles } from '@/theme/styles';
import { colors, spacing, typography } from '@/theme/tokens';

/**
 * M46: the one-tap sign-in block — Google on Android, Apple on iOS. Rendered only when this
 * binary has the native module AND the server announces the provider (auth config `social`),
 * so OTA updates on older binaries and unconfigured servers both simply hide it.
 */
export function SocialButtons({ onError, fastest = false, bare = false }: { onError: (message: string) => void; /** M257: the sign-up form says this is the fastest way in. */ fastest?: boolean; /** M272: the button alone — the gate draws its own divider above it. */ bare?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const { signIn } = useAuth();
  const { data: config } = useAuthConfig();
  const [busy, setBusy] = useState(false);
  const provider = availableSocialProvider(config?.social);
  if (!provider) return null;

  const press = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await socialSignIn(provider);
      if (!result.ok) {
        if (!result.cancelled) onError(t('auth.social.failed'));
        return;
      }
      const signedIn = await authApi.social(result.provider, result.token, result.name || undefined);
      // M140: an account with an authenticator app finishes on its code screen.
      if ('totp' in signedIn) {
        router.push(`/auth/totp?stepToken=${encodeURIComponent(signedIn.stepToken)}` as Href);
        return;
      }
      // M203: Apple and Google pass the same WhatsApp code; a brand-new account gets no step, it has no number yet.
      if ('phoneStep' in signedIn) {
        router.push(phoneStepPath(signedIn) as Href);
        return;
      }
      // M211: a first sign-in has no account yet. M212 (owner, 2026-11-07: «نفس صفحة التسجيل عادي جدا»): the ordinary
      // sign-up form opens, filled with the provider's name and e-mail, and its WhatsApp button proves the number.
      if ('phoneFirst' in signedIn) {
        const params = new URLSearchParams({ signupToken: signedIn.signupToken, provider: result.provider, name: signedIn.name, email: signedIn.email });
        // M289 (owner, 2026-11-29): where the quick entry works, the number alone is asked (auth/social), then its
        // code and the short form; the long form stays the road of a server that has the quick entry off.
        const target = `${config?.quickEntry ? '/auth/social' : '/auth/register'}?${params.toString()}` as Href;
        if (pathname === '/auth/register') router.replace(target);
        else router.push(target);
        return;
      }
      // M209: a brand-new account owes the intro film once; marked BEFORE the session is announced.
      if (signedIn.created) markIntroDue();
      await signIn(signedIn.token, signedIn.me);
      // M157: a first social sign-in is a registration for ads attribution (the server says `created`).
      if (signedIn.created) trackRegistration(result.provider, signedIn.me);
      if (router.canDismiss()) router.dismissAll();
      else router.replace('/account');
    } catch (cause) {
      onError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FadeInView>
      {fastest ? <Text style={styles.fastest}>{t('auth.social.fastest', { provider: provider === 'google' ? 'Google' : 'Apple' })}</Text> : null}
      <AppButton
        label={t(provider === 'google' ? 'auth.social.google' : 'auth.social.apple')}
        icon={provider === 'google' ? 'logo-google' : 'logo-apple'}
        variant="outline"
        loading={busy}
        onPress={() => void press()}
      />
      {bare ? null : (
      <View style={styles.divider}>
        <GoldHairline style={styles.line} />
        <Text style={styles.or}>{t('auth.social.or')}</Text>
        <GoldHairline style={styles.line} />
      </View>
      )}
    </FadeInView>
  );
}

const styles = themedStyles(() => ({
  divider: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm },
  line: { flex: 1 },
  or: { ...typography.caption, color: colors.textMuted },
  fastest: { ...typography.caption, color: colors.goldLightText, textAlign: 'center', paddingBottom: spacing.xs },
}));
