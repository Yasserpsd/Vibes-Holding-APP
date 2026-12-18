import * as FileSystem from 'expo-file-system/legacy';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { NativeModules, Platform, TurboModuleRegistry } from 'react-native';

import { authApi, type AuthConfig, type PasskeyItem, type PasskeyList, type SignedInResult, type TotpStepResult } from '@/api/auth';
import { ApiError, errorMessage } from '@/api/client';
import { loadLocalAuth } from '@/lib/appLock';
import { loadSetting, saveSetting } from '@/lib/deviceStore';
import { markAfterRemoval, markAfterSignIn, type OfferState, type SignInOutcome } from '@/lib/passkeyRules';

/**
 * M365-2: sign-in with a passkey — the face or the fingerprint instead of a WhatsApp code on every new device.
 *
 * `react-native-passkey` is a NATIVE module that arrives with the 2.0.0 store build. Binaries before it do not have
 * it, and requiring the package there is fatal before any try/catch can run (its loader throws on first touch). So
 * the native registry is asked first and the package is required only when the module is really there — on every
 * older binary `loadPasskey()` answers null and nothing of the feature is drawn. Never import the package statically.
 *
 * The server decides whether the feature exists at all (`/api/auth/config` → `passkey`, off by default): with the
 * switch off this file is never reached past `passkeyUsable()`.
 *
 * What stays on the phone: which account turned it on here (to draw the settings card), whether the one-time offer
 * was shown, and the gate's mark (below). The key itself lives in the phone's keychain; its public half lives at the hub.
 */
type PasskeyPackage = typeof import('react-native-passkey');
type PasskeyApi = PasskeyPackage['Passkey'];

let cached: PasskeyApi | null | undefined;

/**
 * Is the native module in this binary? Asked without touching the package (see above). Under the New Architecture
 * (bridgeless, RN 0.88) both lookups reach the same interop proxy — checked on the Android emulator 2026-12-18: the
 * module answers there — but `TurboModuleRegistry` also covers a binary that registers it as a TurboModule.
 */
function nativePasskeyPresent(): boolean {
  try {
    return Boolean(TurboModuleRegistry.get('Passkey') ?? (NativeModules as Record<string, unknown>).Passkey);
  } catch {
    return false;
  }
}

/** The package's `Passkey` class, or null on a binary / platform / OS version without it. */
export function loadPasskey(): PasskeyApi | null {
  if (cached !== undefined) return cached;
  cached = null;
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  try {
    // The package registers itself as the plain native module «Passkey»; null on a binary built before 2.0.0.
    if (!nativePasskeyPresent()) return null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loaded = require('react-native-passkey') as PasskeyPackage;
    cached = loaded.Passkey && loaded.Passkey.isSupported() ? loaded.Passkey : null;
  } catch {
    cached = null;
  }
  return cached;
}

/** True when the server offers passkeys AND this binary and phone can use them. */
export function passkeyUsable(config: Pick<AuthConfig, 'passkey'> | null | undefined): boolean {
  return Boolean(config?.passkey) && loadPasskey() !== null;
}

/**
 * The quiet look («is there a passkey for this app on this phone?») shows nothing when there is none — on Android and
 * from iOS 16. iOS 15 has no quiet look: there only the member's own tap on the button may ask.
 */
export function quietLookSupported(): boolean {
  if (Platform.OS === 'android') return true;
  return Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) >= 16;
}

/**
 * The owner's wording (2026-12-17): «الدخول ببصمة الوجه» on iPhone, «الدخول بالبصمة» on Android. An iPhone that has a
 * finger sensor and no face camera (Touch ID) reads like Android.
 */
export type PasskeyKind = 'face' | 'touch';

export function usePasskeyKind(): PasskeyKind {
  const [kind, setKind] = useState<PasskeyKind>(Platform.OS === 'ios' ? 'face' : 'touch');
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let live = true;
    void (async () => {
      try {
        // 1 = fingerprint, 2 = face (expo-local-authentication's AuthenticationType).
        const types = (await loadLocalAuth()?.supportedAuthenticationTypesAsync()) ?? [];
        if (live && types.length && !types.includes(2)) setKind('touch');
      } catch {
        // The platform's usual word stays.
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  return kind;
}

// ---- What this launch already did.

let autoTried = false;
let signedInByPasskey = false;

/** The gate looks for a passkey by itself once per launch, and never after the app was already signed in this launch. */
export function claimAutoLook(): boolean {
  if (autoTried) return false;
  autoTried = true;
  return true;
}

/** A signed-in app: a later return to the gate (sign-out) must not raise the system sheet by itself. */
export function noteSignedIn(): void {
  autoTried = true;
}

/** True once when the session that just started came from a passkey: that member is not offered what he already has. */
export function takePasskeySignIn(): boolean {
  const value = signedInByPasskey;
  signedInByPasskey = false;
  return value;
}

// ---- The gate's mark: «the face sign-in is on, on this phone».

/**
 * Owner (2026-12-17: «خلي الزر يختفي عند اللي ما فعّلهاش»): the gate draws its face button only where this mark is set.
 * It is set when a passkey is created on this phone or signs in on it (also by the gate's own quiet look, so a new
 * phone that received the passkey with the member's iCloud / Google account gets its button after the first entry),
 * and it goes when the member switches the face sign-in off or a try finds no usable passkey.
 *
 * It is a file in the app's own sandbox, as the first-open tour's mark is — not the device store, whose keychain half
 * outlives a reinstall on iOS: a reinstalled app starts without the button, and the quiet look gives it back at once
 * where the passkey is still in the keychain. Per phone, not per account: the gate knows no account.
 */
const GATE_FILE = 'passkey-gate.v1';
let gateMark: boolean | undefined;
let gateRead: Promise<boolean> | null = null;
const gateListeners = new Set<() => void>();

function gateUri(): string | null {
  const dir = FileSystem.documentDirectory;
  return dir ? `${dir}${GATE_FILE}` : null;
}

function readGateMark(): Promise<boolean> {
  gateRead ??= (async () => {
    const uri = gateUri();
    let found = false;
    try {
      found = uri ? (await FileSystem.getInfoAsync(uri)).exists : false;
    } catch {
      found = false;
    }
    // A write that happened while the file was being read wins.
    gateMark ??= found;
    gateListeners.forEach((listener) => listener());
    return gateMark;
  })();
  return gateRead;
}

async function setGateMark(value: boolean): Promise<void> {
  if (gateMark === value) return;
  gateMark = value;
  gateListeners.forEach((listener) => listener());
  const uri = gateUri();
  if (!uri) return;
  try {
    if (value) await FileSystem.writeAsStringAsync(uri, '1');
    else await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    // A phone that cannot write keeps the answer for this launch only.
  }
}

function subscribeGate(listener: () => void): () => void {
  gateListeners.add(listener);
  return () => {
    gateListeners.delete(listener);
  };
}

/** True once this phone is known to have the face sign-in on (false until the mark is read). */
export function useGatePasskeyMark(): boolean {
  useEffect(() => {
    void readGateMark();
  }, []);
  return useSyncExternalStore(subscribeGate, () => gateMark === true);
}

async function noteSignInOutcome(outcome: SignInOutcome): Promise<void> {
  await setGateMark(markAfterSignIn(outcome, await readGateMark()));
}

// ---- What the phone remembers (per account).

const DEVICE_KEY = 'passkey.device.v1';
// v2 (2.0.1): on 2.0.0 the mark was written before the offer was drawn, and iOS could refuse to draw it, so 'done'
// there does not mean «seen». 2.0.0 reached only TestFlight / Play internal testers: every phone is asked once more.
const OFFER_KEY = 'passkey.offer.v2';

async function readMap(key: string): Promise<Record<string, string>> {
  try {
    const raw = await loadSetting(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, value]) => typeof value === 'string')) as Record<string, string>;
  } catch {
    return {};
  }
}

async function writeMap(key: string, map: Record<string, string>): Promise<void> {
  try {
    await saveSetting(key, JSON.stringify(map));
  } catch {
    // A phone that cannot save only asks again later.
  }
}

/** The id of the passkey this phone created for the account ('' = none created here). */
export async function devicePasskey(accountId: number): Promise<string> {
  return (await readMap(DEVICE_KEY))[String(accountId)] ?? '';
}

// Owner, 2026-12-18 («سواء سجلت من حسابي او من بوب اب الحالتين الدنيا تمشي»): «حسابي» and the one-time offer both
// register; each redraws when the other one did.
const deviceListeners = new Set<() => void>();

/** Called whenever this phone's «passkey for this account» answer changes (registered, removed, corrected). */
export function onDevicePasskeyChange(listener: () => void): () => void {
  deviceListeners.add(listener);
  return () => {
    deviceListeners.delete(listener);
  };
}

async function setDevicePasskey(accountId: number, credentialId: string | null): Promise<void> {
  const map = await readMap(DEVICE_KEY);
  if (credentialId) map[String(accountId)] = credentialId;
  else delete map[String(accountId)];
  await writeMap(DEVICE_KEY, map);
  deviceListeners.forEach((listener) => listener());
}

async function forgetCredential(credentialId: string): Promise<void> {
  const map = await readMap(DEVICE_KEY);
  const kept = Object.fromEntries(Object.entries(map).filter(([, value]) => value !== credentialId));
  if (Object.keys(kept).length !== Object.keys(map).length) await writeMap(DEVICE_KEY, kept);
}

export type { OfferState };

/** The one-time «فعّل الدخول ببصمة الوجه» offer: 'pending' after a sign-in without a passkey, 'done' once it was shown. */
export async function offerState(accountId: number): Promise<OfferState> {
  const value = (await readMap(OFFER_KEY))[String(accountId)];
  return value === 'pending' || value === 'done' ? value : '';
}

export async function setOfferState(accountId: number, state: Exclude<OfferState, ''>): Promise<void> {
  const map = await readMap(OFFER_KEY);
  // Once shown it is never asked again on this phone.
  if (map[String(accountId)] === 'done' || map[String(accountId)] === state) return;
  map[String(accountId)] = state;
  await writeMap(OFFER_KEY, map);
}

// ---- The phone's own answers.

/** The package rejects with `{ error, message }`; anything else is an ordinary failure. */
function nativeCode(cause: unknown): string {
  const code = (cause as { error?: unknown } | null)?.error;
  return typeof code === 'string' ? code : '';
}

const QUIET_CODES = new Set(['UserCancelled', 'Interrupted', 'Aborted', 'TimedOut']);

export type PasskeyProblem =
  /** The member closed the sheet: say nothing. */
  | 'cancelled'
  /** No passkey for this app on this phone. */
  | 'none'
  /** The server no longer knows this passkey (removed from another phone, or the account is gone). */
  | 'unknown'
  /** This phone already holds a passkey for the account. */
  | 'exists'
  /** The switch went off, or the binary has no module. */
  | 'unavailable'
  | 'failed';

export type PasskeyResult<T> = { ok: true; value: T } | { ok: false; problem: PasskeyProblem; message: string };

function refused<T>(problem: PasskeyProblem, message = ''): PasskeyResult<T> {
  return { ok: false, problem, message };
}

function fromCause<T>(cause: unknown): PasskeyResult<T> {
  if (cause instanceof ApiError) {
    if (cause.code === 'passkey_off') return refused('unavailable', cause.message);
    if (cause.code === 'passkey_unknown') return refused('unknown', cause.message);
    return refused('failed', cause.message);
  }
  const code = nativeCode(cause);
  if (QUIET_CODES.has(code)) return refused('cancelled');
  if (code === 'NoCredentials') return refused('none');
  if (code === 'CredentialAlreadyExists') return refused('exists');
  if (code === 'NotSupported') return refused('unavailable');
  return refused('failed', code ? '' : errorMessage(cause));
}

/** A name for this phone in the member's list (the model on Android; Apple gives no model name). */
function deviceLabel(): string {
  if (Platform.OS === 'ios') return Platform.isPad ? 'iPad' : 'iPhone';
  const constants = Platform.constants as { Brand?: unknown; Model?: unknown };
  const brand = typeof constants.Brand === 'string' ? constants.Brand : '';
  const model = typeof constants.Model === 'string' ? constants.Model : '';
  const name = model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`;
  return name.trim().slice(0, 60) || 'Android';
}

/**
 * Sign in with a passkey. Where the phone can look quietly it does: with no passkey for this app nothing is shown and
 * the answer is 'none' (the plain request would raise the «use another device» sheet instead). The caller starts the
 * session from the value (or opens the authenticator step).
 */
export async function signInWithPasskey(): Promise<PasskeyResult<SignedInResult | TotpStepResult>> {
  const passkey = loadPasskey();
  if (!passkey) return refused('unavailable');
  let credentialId = '';
  let rpId = '';
  try {
    const step = await authApi.passkeyOptions();
    const options = step.options as { challenge: string; rpId: string; timeout?: number; userVerification?: 'required' | 'preferred' | 'discouraged' };
    rpId = options.rpId;
    const request = { challenge: options.challenge, rpId: options.rpId, timeout: options.timeout, userVerification: options.userVerification ?? 'required' };
    const assertion = quietLookSupported() ? await passkey.getImmediate(request) : await passkey.get(request);
    credentialId = (assertion as { id?: string }).id ?? '';
    const result = await authApi.passkeyVerify(step.stepToken, assertion);
    signedInByPasskey = true;
    await noteSignInOutcome('ok');
    return { ok: true, value: result };
  } catch (cause) {
    const answer = fromCause<SignedInResult | TotpStepResult>(cause);
    if (!answer.ok) await noteSignInOutcome(answer.problem);
    // A passkey the club no longer accepts is taken out of the phone's list, so it is not offered again.
    if (!answer.ok && answer.problem === 'unknown' && credentialId && rpId) {
      await forgetCredential(credentialId);
      try {
        await passkey.signalUnknownCredential({ rpId, credentialId });
      } catch {
        // Older systems have no such call: the passkey stays in the keychain and simply does not sign in.
      }
    }
    return answer;
  }
}

/** «تفعيل»: creates the passkey on this phone for the signed-in account and registers its public half. */
export async function enablePasskey(accountId: number): Promise<PasskeyResult<PasskeyList>> {
  const passkey = loadPasskey();
  if (!passkey) return refused('unavailable');
  try {
    const step = await authApi.passkeyRegisterOptions();
    const created = await passkey.create(step.options as unknown as Parameters<PasskeyApi['create']>[0]);
    const list = await authApi.passkeyRegister(step.stepToken, deviceLabel(), created);
    await setDevicePasskey(accountId, (created as { id?: string }).id ?? '1');
    await setGateMark(true);
    // Registered from «حسابي» or the security page: the one-time offer has nothing left to offer here.
    await setOfferState(accountId, 'done');
    return { ok: true, value: list };
  } catch (cause) {
    const answer = fromCause<PasskeyList>(cause);
    // The keychain already holds this account's passkey (it came with the member's iCloud / Google account).
    if (!answer.ok && answer.problem === 'exists') {
      await setDevicePasskey(accountId, '1');
      await setGateMark(true);
      await setOfferState(accountId, 'done');
    }
    return answer;
  }
}

/** Tells the phone's keychain which passkeys the club still accepts; the others leave its list. */
async function syncKeychain(list: PasskeyList): Promise<void> {
  const passkey = loadPasskey();
  if (!passkey || !list.rpId || !list.userId) return;
  try {
    await passkey.signalAllAcceptedCredentials({ rpId: list.rpId, userId: list.userId, allAcceptedCredentialIds: list.passkeys.map((item) => item.credentialId) });
  } catch {
    // Older systems have no such call (see signInWithPasskey).
  }
}

/** Removes one passkey of the account, or all of them («إيقاف»). */
export async function removePasskey(accountId: number, target: PasskeyItem | 'all'): Promise<PasskeyResult<PasskeyList>> {
  try {
    const list = await authApi.passkeyRemove(target === 'all' ? 'all' : target.id);
    const mine = await devicePasskey(accountId);
    const gone = mine === '1' ? list.passkeys.length === 0 : !list.passkeys.some((item) => item.credentialId === mine);
    if (mine && gone) await setDevicePasskey(accountId, null);
    await setGateMark(markAfterRemoval({ marked: await readGateMark(), hadOneHere: mine !== '', goneHere: gone, left: list.passkeys.length }));
    await syncKeychain(list);
    return { ok: true, value: list };
  } catch (cause) {
    return fromCause<PasskeyList>(cause);
  }
}

/** The account's list for the settings card; also corrects what this phone remembers. */
export async function listPasskeys(accountId: number): Promise<PasskeyResult<PasskeyList & { here: boolean }>> {
  try {
    const list = await authApi.passkeys();
    const mine = await devicePasskey(accountId);
    // '1' = a passkey the keychain already held when «تفعيل» was pressed here: its id is not known to this phone.
    const here = mine === '1' ? list.passkeys.length > 0 : mine !== '' && list.passkeys.some((item) => item.credentialId === mine);
    if (mine && !here) await setDevicePasskey(accountId, null);
    if (here) await setGateMark(true);
    else if (list.passkeys.length === 0) await setGateMark(false);
    return { ok: true, value: { ...list, here } };
  } catch (cause) {
    return fromCause<PasskeyList & { here: boolean }>(cause);
  }
}
