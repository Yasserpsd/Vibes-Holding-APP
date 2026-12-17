import { requireOptionalNativeModule } from 'expo';
import { AppState, Platform } from 'react-native';

import type { Me } from '@/api/auth';
import type { AuthStatus } from '@/auth/AuthProvider';
import { showAppDialog } from '@/components/AppDialog';
import { env } from '@/config/env';
import { t } from '@/i18n';
import { rememberLink } from '@/lib/deepLink';
import { goldIconAllowed, QUICK_ACTIONS, quickActionTarget, versionAtLeast } from '@/lib/nativeShellRules';

export { goldIconAllowed } from '@/lib/nativeShellRules';

/**
 * M365 (2.0.0 native shell) — the two things the app does with its home-screen icon:
 *
 * M365-5 quick actions: a long press on the icon offers «بنك المشاريع», «المستشار» and «بطاقة العضوية». A tap goes
 *   through the M312 deep-link path (`lib/deepLink`): the target is remembered and `DeepLinkResume` opens it as soon as
 *   the gate lets the visitor in — a signed-out visitor signs in first, then lands on the screen he asked for.
 *   The titles use the app's language, which is the device's language unless the member chose another in «حسابي»
 *   (a language change restarts the app, so the titles follow it).
 *
 * M365-15 the gold icon: an annual (VIP) member may switch the app's icon to the gold one. The choice falls back to
 *   the default icon when the membership is no longer an active annual one or the account signs out.
 *   iOS changes the icon at once (the system shows its own short notice). Android (off in 2.0.0, see
 *   `ANDROID_GOLD_ICON_FROM`) swaps launcher aliases, which can close the app or drop the home-screen shortcut when
 *   done in the foreground, so the swap waits until the app leaves the screen.
 *
 * Native: both modules arrive with the 2.0.0 binaries. On an older binary they are missing: every call below checks
 * the native module first (memory: a lazy require() of a missing native module is fatal in a release build).
 */

const GOLD_ICON = 'Gold';

type QuickAction = { id: string; title: string; subtitle?: string | null; icon?: string | null; params?: Record<string, string> | null };
type QuickActionsModule = {
  initial?: QuickAction | null;
  setItems: (items: QuickAction[]) => Promise<void>;
  addListener: (listener: (action: QuickAction) => void) => { remove: () => void };
};
type AltIconsModule = {
  supportsAlternateIcons: boolean;
  getAppIconName: () => string | null;
  setAlternateAppIcon: (name: string | null) => Promise<string | null>;
};

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

function quickActions(): QuickActionsModule | null {
  if (!isNative || !requireOptionalNativeModule('ExpoQuickActions')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-quick-actions') as QuickActionsModule;
  } catch {
    return null;
  }
}

/**
 * Android's gold icon is OFF in 2.0.0 (switch `ANDROID_GOLD_ICON` in app.config.ts, see the report of M365): moving the
 * launcher entry onto <activity-alias> components in an update can drop the home-screen icon of members who upgrade,
 * on some launchers. The Android module is present either way and answers `true` / no-op even without aliases, so the
 * row is offered only from the binary that really carries them. To turn it on: set the switch to true AND this to that
 * build's version (e.g. '2.0.0'), in the same commit.
 */
const ANDROID_GOLD_ICON_FROM: string | null = null;

/** The native module itself: the package's JS entry would throw on a binary without it. */
function altIcons(): AltIconsModule | null {
  if (!isNative) return null;
  if (Platform.OS === 'android' && !(ANDROID_GOLD_ICON_FROM && versionAtLeast(env.binaryVersion, ANDROID_GOLD_ICON_FROM))) return null;
  const native = requireOptionalNativeModule<AltIconsModule>('ExpoAlternateAppIcons');
  return native?.supportsAlternateIcons ? native : null;
}

// ---- M365-5 quick actions -------------------------------------------------------------------------------------------

function openQuickAction(action: QuickAction | null | undefined): void {
  const target = quickActionTarget(action);
  if (target) rememberLink(target);
}

let registeredFor: string | null | undefined;

/** Publishes the three actions (again after an Android icon swap: the launcher drops the shortcuts of a disabled alias). */
export function registerQuickActions(): void {
  const module = quickActions();
  if (!module) return;
  const icon = currentAppIcon();
  if (registeredFor !== undefined && registeredFor === icon) return;
  registeredFor = icon;
  const items = QUICK_ACTIONS.map((item) => ({
    id: item.id,
    title: t(item.title),
    icon: Platform.OS === 'ios' ? item.ios : item.android,
    params: { route: item.route },
  }));
  module.setItems(items).catch(() => {
    registeredFor = undefined;
  });
}

/** Opens the action the app was launched with, then every later one. Returns the unsubscribe. */
export function listenToQuickActions(): () => void {
  const module = quickActions();
  if (!module) return () => {};
  openQuickAction(module.initial);
  try {
    const subscription = module.addListener(openQuickAction);
    return () => subscription.remove();
  } catch {
    return () => {};
  }
}

// ---- M365-15 the gold icon -------------------------------------------------------------------------------------------

/** Whether this binary can change its icon at all (false before 2.0.0). */
export function appIconSupported(): boolean {
  return altIcons() !== null;
}

function currentAppIcon(): string | null {
  try {
    return altIcons()?.getAppIconName() ?? null;
  } catch {
    return null;
  }
}

/** Android: the icon waiting for the app to leave the screen (undefined = nothing waiting). */
let pendingAndroidIcon: string | null | undefined;

async function applyIcon(name: string | null): Promise<boolean> {
  const module = altIcons();
  if (!module) return false;
  try {
    await module.setAlternateAppIcon(name);
    return true;
  } catch {
    return false;
  }
}

/** iOS now; Android once the app is in the background (the alias swap must not happen on screen). */
function setAppIcon(name: string | null): Promise<boolean> {
  if (Platform.OS === 'android') {
    pendingAndroidIcon = name;
    return Promise.resolve(true);
  }
  return applyIcon(name);
}

/** The icon the member will see: Android's waiting choice counts as already made. */
function chosenIcon(): string | null {
  return pendingAndroidIcon !== undefined ? pendingAndroidIcon : currentAppIcon();
}

/**
 * Keeps the icon honest: back to the default when the gold one is no longer earned. Called on every change of the
 * sign-in or the membership; the loading state is skipped so a slow start never resets a member's choice.
 */
export function enforceAppIcon(status: AuthStatus, me: Pick<Me, 'membership'> | null | undefined): void {
  if (status === 'loading' || !appIconSupported()) return;
  if (status === 'signedIn' && !me) return;
  if (!goldIconAllowed(status, me) && chosenIcon() === GOLD_ICON) void setAppIcon(null);
}

/** Starts the Android background swap and the quick actions' re-publication. Returns the unsubscribe. */
export function watchAppState(): () => void {
  const subscription = AppState.addEventListener('change', (state) => {
    if (state === 'background' && pendingAndroidIcon !== undefined) {
      const name = pendingAndroidIcon;
      pendingAndroidIcon = undefined;
      void applyIcon(name);
    } else if (state === 'active') {
      registerQuickActions();
    }
  });
  return () => subscription.remove();
}

/** «أيقونة التطبيق» in «حسابي»: the gold or the default icon. Shown only to an annual member on a 2.0.0+ binary. */
export function chooseAppIcon(): void {
  const current = chosenIcon();
  const mark = (label: string, active: boolean) => (active ? `${label} (${t('appIcon.current')})` : label);
  const pick = (name: string | null) => () => {
    if (name === current) return;
    void setAppIcon(name).then((ok) => {
      if (!ok) showAppDialog({ title: t('appIcon.title'), message: t('appIcon.failed'), actions: [{ label: t('appIcon.cancel'), style: 'cancel' }] });
    });
  };
  showAppDialog({
    title: t('appIcon.title'),
    message: Platform.OS === 'android' ? `${t('appIcon.message')}\n\n${t('appIcon.androidNote')}` : t('appIcon.message'),
    actions: [
      { label: mark(t('appIcon.gold'), current === GOLD_ICON), onPress: pick(GOLD_ICON) },
      { label: mark(t('appIcon.default'), current !== GOLD_ICON), onPress: pick(null) },
      { label: t('appIcon.cancel'), style: 'cancel' },
    ],
  });
}
