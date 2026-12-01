import { requireOptionalNativeModule } from 'expo';
import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { loadSetting, saveSetting } from '@/lib/deviceStore';
import { referralCodeFromPaste, referralCodeFromReferrer } from '@/lib/referralCode';

export { referralCodeFromTarget } from '@/lib/referralCode';

/**
 * M313 (owner, 2026-12-01: «كل شخص يكون ليه رابط اي حد يسجل من طرفه يبقي اوتوماتيك محسوب ليه»): a representative's
 * link `https://api.vibesholdingsa.com/go/r/far2` fills his code into the sign-up by itself.
 * - App installed: the link opens the app (M312) and `+native-intent` hands the code here.
 * - Android without the app: the server's page sends the phone to Play with `referrer=ic_ref=FAR2`; after the install
 *   the app reads it once through the Play Install Referrer (expo-application). Reliable.
 * - iPhone without the app: Apple passes nothing through the App Store. The page's badge copies the code, and the
 *   sign-up form reads the clipboard ONCE per install — iOS asks «Allow Paste» (owner OK, 2026-12-01). Only a short
 *   code (FAR2) is taken from the clipboard; anything else is left alone.
 * The code waits on the phone for 30 days and fills the invite field; `ReferralClaim` sends it for an account that
 * was born without it. The server decides whether it counts (the hub keeps one referrer per account).
 */
const KEY = 'investorsclub.referral.v1';
const PLAY_READ_KEY = 'investorsclub.referral.play.v1';
const PASTE_READ_KEY = 'investorsclub.referral.paste.v1';
const FRESH_MS = 30 * 24 * 60 * 60_000;

export type ReferralSource = 'link' | 'play' | 'paste';
type Stored = { code: string; at: number; source: ReferralSource };

let current: Stored | null | undefined;
let loading: Promise<Stored | null> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function load(): Promise<Stored | null> {
  if (current !== undefined) return Promise.resolve(current);
  loading ??= (async () => {
    try {
      const raw = await loadSetting(KEY);
      const parsed = raw ? (JSON.parse(raw) as Partial<Stored>) : null;
      const fresh = parsed && typeof parsed.code === 'string' && typeof parsed.at === 'number' && Date.now() - parsed.at <= FRESH_MS;
      // A link tapped while this was loading wins over the stored one.
      if (current === undefined) current = fresh ? { code: parsed.code as string, at: parsed.at as number, source: parsed.source ?? 'link' } : null;
    } catch {
      if (current === undefined) current = null;
    }
    return current ?? null;
  })();
  return loading;
}

/** Keeps a code. A tapped link always wins; the Play referrer and the clipboard never replace a code already kept. */
export function rememberReferral(code: string, source: ReferralSource): void {
  if (source !== 'link' && current) return;
  current = { code, at: Date.now(), source };
  void saveSetting(KEY, JSON.stringify(current)).catch(() => undefined);
  notify();
}

/** The account now has its answer (the code was sent, refused, or the member cleared it on the form). */
export function forgetReferral(): void {
  if (current === null) return;
  current = null;
  void saveSetting(KEY, null).catch(() => undefined);
  notify();
}

export async function referralCode(): Promise<string | null> {
  return (await load())?.code ?? null;
}

export function onReferral(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

type ApplicationModule = typeof import('expo-application');
type ClipboardModule = typeof import('expo-clipboard');

// Both are native and absent from binaries older than M313: check the registry before requiring (see deviceStore.ts).
function loadApplication(): ApplicationModule | null {
  if (!requireOptionalNativeModule('ExpoApplication')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-application') as ApplicationModule;
  } catch {
    return null;
  }
}

function loadClipboard(): ClipboardModule | null {
  if (!requireOptionalNativeModule('ExpoClipboard')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-clipboard') as ClipboardModule;
  } catch {
    return null;
  }
}

let playRead: Promise<void> | null = null;

/** Android, once per install: the code the Play Store kept from the representative's page. */
export function readPlayReferral(): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  playRead ??= (async () => {
    try {
      if (await loadSetting(PLAY_READ_KEY)) return;
      const application = loadApplication();
      if (!application) return;
      const referrer = await application.getInstallReferrerAsync();
      void saveSetting(PLAY_READ_KEY, '1').catch(() => undefined);
      const code = referralCodeFromReferrer(referrer);
      if (code) {
        await load();
        rememberReferral(code, 'play');
      }
    } catch {
      // Play services unavailable (or no Play at all): the invite field still takes a typed code.
    }
  })();
  return playRead;
}

let pasteRead: Promise<void> | null = null;

/**
 * iPhone, once per install, from a sign-up form only: the code the page's badge copied. The clipboard is only read
 * when it holds plain text (not a link) and no code is kept yet, so iOS asks «Allow Paste» at most once.
 */
export function readPastedReferral(): Promise<void> {
  if (Platform.OS !== 'ios') return Promise.resolve();
  pasteRead ??= (async () => {
    try {
      if (await load()) return;
      if (await loadSetting(PASTE_READ_KEY)) return;
      const clipboard = loadClipboard();
      if (!clipboard || !(await clipboard.hasStringAsync()) || (await clipboard.hasUrlAsync())) return;
      void saveSetting(PASTE_READ_KEY, '1').catch(() => undefined);
      const code = referralCodeFromPaste(await clipboard.getStringAsync());
      if (code) rememberReferral(code, 'paste');
    } catch {
      // «Don't Allow», or no clipboard: nothing changes.
    }
  })();
  return pasteRead;
}

/**
 * The kept code for a sign-up form (null until there is one). `readPaste` is true on the forms that create the
 * account, the only place the iPhone clipboard is read.
 */
export function useReferralCode(readPaste: boolean): string | null {
  const [code, setCode] = useState<string | null>(current?.code ?? null);
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void referralCode().then((value) => {
        if (alive) setCode(value);
      });
    };
    const off = onReferral(refresh);
    refresh();
    void readPlayReferral();
    if (readPaste) void readPastedReferral();
    return () => {
      alive = false;
      off();
    };
  }, [readPaste]);
  return code;
}

/**
 * Hands the kept code to a sign-up form once, the moment there is one (a link tapped while the form is open counts).
 * The form decides whether its field is still empty.
 */
export function useReferralFill(readPaste: boolean, fill: (code: string) => void): void {
  const latest = useRef(fill);
  useEffect(() => {
    latest.current = fill;
  });
  useEffect(() => {
    let alive = true;
    let done = false;
    const refresh = () => {
      void referralCode().then((code) => {
        if (!alive || done || !code) return;
        done = true;
        latest.current(code);
      });
    };
    const off = onReferral(refresh);
    refresh();
    void readPlayReferral();
    if (readPaste) void readPastedReferral();
    return () => {
      alive = false;
      off();
    };
  }, [readPaste]);
}
