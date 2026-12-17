import { requireOptionalNativeModule } from 'expo';
import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';

import { toAsciiDigits } from '@/lib/validation';

type ClipboardModule = typeof import('expo-clipboard');

// Native, and absent from binaries older than M313: check the registry before requiring (see referral.ts).
function loadClipboard(): ClipboardModule | null {
  if (!requireOptionalNativeModule('ExpoClipboard')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-clipboard') as ClipboardModule;
  } catch {
    return null;
  }
}

/** The code inside what was copied: WhatsApp's «نسخ الرمز» copies the digits alone; a few words around them are allowed. */
export function codeFromCopied(text: string, length: number): string | null {
  const plain = toAsciiDigits(text).trim();
  if (plain.length > 80) return null;
  const runs = plain.match(/\d+/g) ?? [];
  const exact = runs.filter((run) => run.length === length);
  return exact.length === 1 ? exact[0] : null;
}

/**
 * Owner, 2026-12-18 («نسخ الرمز → يتكتب لوحده» on the iPhone): Apple lets no app read WhatsApp, so on the iPhone the
 * member taps «نسخ الرمز» in WhatsApp and comes back — the code step reads what was copied and fills itself. iOS asks
 * «السماح باللصق؟» on the read; the check before it (`hasStringAsync`) asks nothing, so a member who copied nothing
 * never sees the question. Android has WhatsApp's own one-tap autofill (waAutofill.ts) and is left alone.
 */
export function useCopiedCode(length: number, active: boolean, onCode: (code: string) => void): void {
  const latest = useRef(onCode);
  useEffect(() => {
    latest.current = onCode;
  }, [onCode]);
  // The same copied code is never handed twice (a wrong one stays wrong).
  const used = useRef<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !active) return;
    const clipboard = loadClipboard();
    if (!clipboard) return;
    const look = async () => {
      try {
        if (!(await clipboard.hasStringAsync())) return;
        const code = codeFromCopied(await clipboard.getStringAsync(), length);
        if (!code || code === used.current) return;
        used.current = code;
        latest.current(code);
      } catch {
        // A refused paste or a clipboard error: the member types the code as before.
      }
    };
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void look();
    });
    return () => subscription.remove();
  }, [length, active]);
}
