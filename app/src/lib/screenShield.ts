import { requireOptionalNativeModule } from 'expo';
import { useIsFocused } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

/**
 * Sensitive screens (owner, 2026-12-08: «الخصوصية عندنا مهمة جدا»): no screenshot and no screen recording while a
 * founder's contact data, a pitch deck or the membership card is on screen, and the app is covered in the app switcher.
 *
 * Native: `expo-screen-capture` ships from binary 1.5.0. An older binary has no such module, and requiring the
 * package there is fatal in a release build — so it is loaded only once the module is known to exist, and every
 * call here is a no-op on those binaries.
 *
 * Android: FLAG_SECURE on the window while a shielded screen is focused (it also blanks the recents card). The
 * app-wide recents cover is native, `plugins/withAndroidRecentsCover.js` (Android 13+).
 * iPhone: the shield blanks screenshots and recordings; `coverAppSwitcher()` blurs the app in the switcher.
 */
type Shield = {
  preventScreenCaptureAsync: (key?: string) => Promise<void>;
  allowScreenCaptureAsync: (key?: string) => Promise<void>;
  enableAppSwitcherProtectionAsync: (blurIntensity?: number) => Promise<void>;
};

let shield: Shield | null | undefined;

function load(): Shield | null {
  if (shield !== undefined) return shield;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    shield = requireOptionalNativeModule('ExpoScreenCapture') ? (require('expo-screen-capture') as Shield) : null;
  } catch {
    shield = null;
  }
  return shield;
}

/**
 * Shields the screen that calls it while it is focused and `active`. `key` names the caller: two shielded
 * screens in the stack keep their own lock, so leaving one never opens the other.
 */
export function useScreenShield(key: string, active = true): void {
  const focused = useIsFocused();
  useEffect(() => {
    if (!active || !focused) return;
    const api = load();
    if (!api) return;
    void api.preventScreenCaptureAsync(key).catch(() => undefined);
    return () => {
      void api.allowScreenCaptureAsync(key).catch(() => undefined);
    };
  }, [key, active, focused]);
}

/** iPhone: the whole app is blurred in the app switcher. Called once at launch. */
export function coverAppSwitcher(): void {
  if (Platform.OS !== 'ios') return;
  const api = load();
  if (!api) return;
  void api.enableAppSwitcherProtectionAsync(1).catch(() => undefined);
}
