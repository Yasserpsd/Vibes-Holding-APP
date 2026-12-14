import { requireOptionalNativeModule } from 'expo';

/**
 * M363 (owner, 2026-12-14: «التصميم جي من المستقبل»): the light tick a finger feels on a press.
 *
 * The `expo-haptics` PACKAGE is not installed and must not be imported: a missing native module is fatal in a
 * release build. This file talks to the native module by its name instead and only if the binary has it — on
 * today's binaries the lookup returns null and `tick()` does nothing. The day a store build includes
 * `expo-haptics`, every PressScale, AppButton and Chip comes alive with no further change here.
 */
type HapticsModule = { selectionAsync?: () => Promise<void> | void };

let native: HapticsModule | null | undefined;
let last = 0;

/** A selection tick. Never throws; silent where the binary has no haptics module. */
export function tick(): void {
  try {
    if (native === undefined) native = requireOptionalNativeModule<HapticsModule>('ExpoHaptics') ?? null;
    if (!native?.selectionAsync) return;
    // Two pressables under one finger (a button inside a pressable card) must not tick twice.
    const now = Date.now();
    if (now - last < 60) return;
    last = now;
    const run = native.selectionAsync();
    if (run && typeof (run as Promise<void>).catch === 'function') (run as Promise<void>).catch(() => undefined);
  } catch {
    native = null;
  }
}
