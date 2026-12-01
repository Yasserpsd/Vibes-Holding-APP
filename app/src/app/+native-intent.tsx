import { linkTarget, rememberLink } from '@/lib/deepLink';
import { referralCodeFromTarget, rememberReferral } from '@/lib/referral';

/**
 * M312: every URL the phone opens the app with passes here first (cold start and while running). A club link
 * (`https://api.vibesholdingsa.com/go/…`, or `investorsclub://go/…`) becomes its in-app path and is remembered, so the
 * gate can hand it back after a sign-in (`DeepLinkResume`). Every other URL keeps its old route untouched.
 * M313: a representative's link (`…/go/r/far2`) keeps his code for the sign-up and opens the app where it starts.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const target = linkTarget(path);
    const referral = referralCodeFromTarget(target);
    if (referral) {
      rememberReferral(referral, 'link');
      return '/';
    }
    if (target) {
      rememberLink(target);
      return target;
    }
  } catch {
    // A link this code cannot read opens the app as before.
  }
  return path;
}
