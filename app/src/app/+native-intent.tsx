import { linkTarget, rememberLink } from '@/lib/deepLink';

/**
 * M312: every URL the phone opens the app with passes here first (cold start and while running). A club link
 * (`https://api.vibesholdingsa.com/go/…`, or `investorsclub://go/…`) becomes its in-app path and is remembered, so the
 * gate can hand it back after a sign-in (`DeepLinkResume`). Every other URL keeps its old route untouched.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const target = linkTarget(path);
    if (target) {
      rememberLink(target);
      return target;
    }
  } catch {
    // A link this code cannot read opens the app as before.
  }
  return path;
}
