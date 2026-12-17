import { requireOptionalNativeModule } from 'expo';
import { useEffect, useEffectEvent, useState } from 'react';
import { AppState, Platform } from 'react-native';

/**
 * M365-1 (Android only): the WhatsApp sign-in code fills itself instead of «copy code».
 *
 * Meta's order: the app tells WhatsApp «a code is coming» (the handshake), THEN the server sends the Authentication
 * template. WhatsApp hands the code back to the app — when the member taps «Autofill» under the message (one-tap), or
 * by itself the moment the message arrives (zero-tap). Which of the two is the template's business, not the app's.
 *
 * The native half is the local module `modules/club-wa-otp` (`ClubWaOtp`), in store builds from 2.0.0. The iPhone has
 * no such module, and neither has an older Android binary that an OTA bundle lands on: there `native` is null, no
 * header leaves, and the code screen behaves exactly as before (memory: a missing native module must never be required).
 */
type NativeWaOtp = {
  /** True = WhatsApp was told; false = no WhatsApp on this phone. */
  handshake(): boolean;
  /** The code WhatsApp handed over, once; null when none waits. */
  takeCode(): string | null;
  clear(): void;
  /** The 11-character hashes of the keys this install is signed with. */
  signatureHashes(): string[];
  addListener(event: 'onCode', listener: () => void): { remove(): void };
};

const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeWaOtp>('ClubWaOtp') : null;

/** The requests that can make the server send a code (a sign-in that needs none simply wastes one silent broadcast). */
const CODE_PATHS: ReadonlySet<string> = new Set([
  '/api/auth/login',
  '/api/auth/social',
  '/api/auth/quick/start',
  '/api/auth/code-login/start',
  '/api/auth/phone-proof/start',
  '/api/auth/phone/resend',
  '/api/me/phone/start',
  '/api/me/phone/confirm',
]);

/** A code screen that opens within this time of a handshake belongs to it. */
const FRESH_MS = 60_000;
let handshakeAt = 0;
let hashes: string | null = null;

/**
 * Called by the API client for every request. For the ones that can send a code it does the handshake FIRST and
 * answers the value of `x-wa-autofill`: the install's signature hashes (public values — the server logs each new one,
 * so the template's `supported_apps` can be checked against real installs), or `1` when they cannot be read.
 * Null = say nothing to the server, which then sends today's «copy code» message.
 */
export function waAutofillHeader(method: string, path: string): string | null {
  if (!native || method !== 'POST' || !CODE_PATHS.has(path)) return null;
  try {
    if (!native.handshake()) return null;
    handshakeAt = Date.now();
    hashes ??= native.signatureHashes().filter((hash) => /^[A-Za-z0-9+/]{11}$/.test(hash)).slice(0, 3).join(',');
    return hashes || '1';
  } catch {
    return null;
  }
}

function handshakeFresh(): boolean {
  return native !== null && Date.now() - handshakeAt <= FRESH_MS;
}

/**
 * The code screen's side: `onCode` gets the four digits WhatsApp handed over — at once (zero-tap), when the member
 * comes back from WhatsApp after tapping «Autofill» (one-tap), or on opening when the code beat the screen.
 * `expected` = this screen's code was asked for with a handshake, so a code may arrive by itself.
 */
export function useWaAutofill(onCode: (code: string) => void): { expected: boolean } {
  const [expected] = useState(handshakeFresh);
  const deliver = useEffectEvent((code: string) => onCode(code));

  useEffect(() => {
    if (!native) return;
    const module = native;
    const take = () => {
      try {
        const digits = (module.takeCode() ?? '').replace(/\D/g, '');
        if (digits) deliver(digits);
      } catch {
        // The member types the code, as before.
      }
    };
    // A screen whose code was asked for without a handshake (or long ago) must not pick up an older step's code.
    if (handshakeFresh()) take();
    else {
      try {
        module.clear();
      } catch {
        // Nothing to forget.
      }
    }
    const arrived = module.addListener('onCode', take);
    const back = AppState.addEventListener('change', (next) => {
      if (next === 'active') take();
    });
    return () => {
      arrived.remove();
      back.remove();
    };
  }, []);

  return { expected };
}
