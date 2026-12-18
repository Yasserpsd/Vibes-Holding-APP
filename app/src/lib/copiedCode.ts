import { requireOptionalNativeModule } from 'expo';
import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';

import { toAsciiDigits } from '@/lib/validation';

type ClipboardModule = typeof import('expo-clipboard');

// Native; in store binaries since M313 (2.0.0 has it). Still checked in the registry before requiring (see referral.ts).
function loadClipboard(): ClipboardModule | null {
  if (!requireOptionalNativeModule('ExpoClipboard')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-clipboard') as ClipboardModule;
  } catch {
    return null;
  }
}

/** Direction marks, zero-width characters, the byte-order mark and the no-break space: what a chat copy can wrap around digits. */
const WRAPPING = /[\u00a0\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/**
 * The code inside what was copied, or null. Only the exact shape the server sends counts: `length` digits and nothing
 * else (WhatsApp's «نسخ الرمز» copies the digits alone). A sentence that merely holds four digits — a year, a time, a
 * price — is somebody else's copy and is never taken for the code.
 */
export function codeFromCopied(text: string, length: number): string | null {
  const plain = toAsciiDigits(text.replace(WRAPPING, '')).trim();
  return plain.length === length && /^\d+$/.test(plain) ? plain : null;
}

/** The code lives ten minutes at the hub; a screen that was told nothing else uses that. */
const DEFAULT_LIFETIME_SECONDS = 600;

type CodeWindow = {
  /** When the code on this screen was sent (the screen opening, or the last resend). */
  sentAt: number;
  /** The step's lifetime in seconds (`step.seconds`). */
  seconds: number;
};

/**
 * Owner, 2026-12-18 («نسخ الرمز → يتكتب لوحده» on the iPhone): Apple lets no app read WhatsApp, so on the iPhone the
 * member taps «نسخ الرمز» in WhatsApp and comes back — the code step reads what was copied and fills itself.
 * Android has WhatsApp's own one-tap autofill (waAutofill.ts) and is left alone.
 *
 * What iOS 16+ does on a read: `getStringAsync` of text another app copied shows «السماح باللصق؟» every time
 * (unless the member chose «السماح دائمًا» in Settings); `hasStringAsync` (`UIPasteboard.hasStrings`) never asks. So:
 *  - nothing is read when the screen opens, on a render, or on a timer — only when the app comes back to the front
 *    after really leaving it (`background`, not the `inactive` of Control Center, a banner or the paste question
 *    itself, which would make it ask again and again);
 *  - one read per return, and none if nothing was copied (`hasStringAsync` first), if the step is not waiting for a
 *    code (`enabled` — nothing typed yet, not sending), or if the code is older than its lifetime;
 *  - the text must be exactly the code (see `codeFromCopied`); `enabled` is checked again after the read because the
 *    member may have typed while the question was open; the same copied code is never handed twice.
 */
export function useCopiedCode(length: number, enabled: boolean, onCode: (code: string) => void, window: CodeWindow): void {
  const latest = useRef({ onCode, enabled, window });
  useEffect(() => {
    latest.current = { onCode, enabled, window };
  });
  // The same copied code is never handed twice (a wrong one stays wrong).
  const used = useRef<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const clipboard = loadClipboard();
    if (!clipboard) return;
    let left = false;
    let reading = false;
    const alive = () => {
      const { enabled: on, window: sent } = latest.current;
      const lifetime = (sent.seconds > 0 ? sent.seconds : DEFAULT_LIFETIME_SECONDS) * 1000;
      return on && Date.now() - sent.sentAt <= lifetime;
    };
    const look = async () => {
      if (reading || !alive()) return;
      reading = true;
      try {
        if (!(await clipboard.hasStringAsync())) return;
        const code = codeFromCopied(await clipboard.getStringAsync(), length);
        // Re-checked after the (possibly long) paste question: typed meanwhile, or the step moved on.
        if (!code || code === used.current || !alive()) return;
        used.current = code;
        latest.current.onCode(code);
      } catch {
        // A refused paste or a clipboard error: the member types the code as before.
      } finally {
        reading = false;
      }
    };
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        left = true;
      } else if (state === 'active' && left) {
        left = false;
        void look();
      }
    });
    return () => subscription.remove();
  }, [length]);
}
