import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { FastifyBaseLogger } from 'fastify';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';

import type { Config } from '../config.js';
import { HubError, type HubClient, type HubContact, type HubPasskey } from '../hub/types.js';
import type { AppSource } from '../lang.js';
import { AuthError, type MemberLoginResult } from './service.js';
import type { SessionRecord } from './sessions.js';

/**
 * M365-2 (owner, 2026-12-17: «دخول ببصمة الوجه / البصمة بدل كود واتساب على كل جهاز جديد»): passkeys.
 *
 * Who holds what (hard rule 2 — one identity source):
 * - The HUB holds the passkeys: table `vai_passkeys`, plugin 2.36.0, ops `passkey_add / _list / _remove / _login`.
 *   A passkey opens an account by itself, exactly like the password hash and the Google / Apple identity the hub
 *   already keeps, so it lives beside them; deleting the account there deletes its passkeys with it. Only PUBLIC
 *   keys are stored. The private key never leaves the member's phone or his iCloud / Google keychain.
 * - THIS server only checks: it issues the one-time challenge, verifies the phone's signature against the public key
 *   the hub hands it, and then vouches to the hub (`passkey_login`), as it does for a Google / Apple token
 *   (`social_login`). It keeps nothing about the member: challenges live in memory for five minutes.
 *
 * The session that follows is the one a WhatsApp-code sign-in gets (`AuthService.finishPasskeyLogin`): the same
 * gate and the same session store. An account with «حماية إضافية» is not asked for its authenticator code after a
 * passkey (owner, 2026-12-17): the passkey is itself the phone plus its owner's face or fingerprint.
 */

export const PASSKEY_RP_NAME = 'Investors Club';
/** How long a challenge waits for the phone (the system sheet, Face ID, a slow network). */
export const PASSKEY_STEP_SECONDS = 300;
/** ES256 and RS256 (COSE -7, -257): what iPhone and Android passkeys use. The library's newer defaults are left out on purpose. */
const ALGORITHMS = [-7, -257];
const STEP_CAP = 5_000;

type Step = { kind: 'register' | 'login'; challenge: string; contactId: number; uuid: string; expiresAt: number };

/** One passkey as its owner sees it in «إعدادات الأمان». The public key and the hub's contact id never leave. */
export type PasskeyView = { id: number; credentialId: string; platform: 'ios' | 'android' | ''; label: string; synced: boolean; createdAt: string; lastUsedAt: string | null };

type Deps = {
  hub: HubClient;
  config: Config;
  log: FastifyBaseLogger;
  /** The sign-in ends where a code sign-in ends (gate, authenticator step, session). */
  finish: (uuid: string, contact: HubContact) => Promise<MemberLoginResult>;
  /** SHA-256 fingerprints (AA:BB:…) of every key that signs the Android app: each is an allowed origin. */
  androidFingerprints: () => string[];
};

const hashOf = (value: string): string => createHash('sha256').update(value).digest('hex');
/** Some native bridges answer classic base64; the hub and the verifier want base64url. */
const b64url = (value: string): string => value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hubTime = (value: string): string | null => (value ? `${value.replace(' ', 'T')}Z` : null);

/** `android:apk-key-hash:<base64url(sha256 of the signing certificate)>`: the origin Android's Credential Manager writes. */
export function androidOrigin(fingerprint: string): string {
  return `android:apk-key-hash:${Buffer.from(fingerprint.replace(/[^0-9a-fA-F]/g, ''), 'hex').toString('base64url')}`;
}

export function toPasskeyView(row: HubPasskey): PasskeyView {
  return {
    id: row.id,
    credentialId: row.cred_id,
    platform: row.platform === 'app-ios' ? 'ios' : row.platform === 'app-android' ? 'android' : '',
    label: row.label,
    synced: row.backed_up === 1,
    createdAt: hubTime(row.created_at) ?? '',
    lastUsedAt: hubTime(row.last_used_at),
  };
}

export class PasskeyService {
  private readonly steps = new Map<string, Step>();
  private hubKnows: { known: boolean; at: number } | null = null;

  constructor(private readonly deps: Deps) {}

  /** The relying-party id: the host that serves the app's association files (`/.well-known/*` on this server). */
  get rpId(): string {
    const set = this.deps.config.PASSKEY_RP_ID.trim().toLowerCase();
    if (set) return set;
    try {
      return new URL(this.deps.config.PUBLIC_URL).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  /** What the phone may name as its origin: this host on iPhone, the signing key of the installed app on Android. */
  get origins(): string[] {
    const extra = this.deps.config.PASSKEY_ORIGINS.split(',').map((item) => item.trim()).filter(Boolean);
    return [`https://${this.rpId}`, ...this.deps.androidFingerprints().map(androidOrigin), ...extra];
  }

  private get switchedOn(): boolean {
    return this.deps.config.PASSKEY_LOGIN === 'on' && this.rpId !== '';
  }

  /**
   * Whether the app may offer passkeys: the owner's switch (off until he turns it on), and a hub that knows the ops
   * (plugin 2.36.0; asked once every ten minutes with an empty key, which links nothing).
   */
  async ready(): Promise<boolean> {
    if (!this.switchedOn) return false;
    if (this.hubKnows && Date.now() - this.hubKnows.at < 10 * 60_000) return this.hubKnows.known;
    let known = true;
    try {
      await this.deps.hub.call('passkey_login', { check: 1, cred_id: '', ip: 'probe', source: 'app-ios' });
    } catch (error) {
      // Any refusal but «unknown op» comes from the op itself (the empty key is refused by it).
      known = !(error instanceof HubError && ['hub_not_supported', 'hub_not_trusted', 'forbidden', 'hub_unreachable', 'hub_config'].includes(error.code));
    }
    this.hubKnows = { known, at: Date.now() };
    return known;
  }

  private async requireReady(): Promise<void> {
    if (!(await this.ready())) throw new AuthError('passkey_off', 'الدخول ببصمة الوجه أو الإصبع غير متاح حاليًا، سجّل الدخول برمز واتساب', 404);
  }

  private begin(step: Omit<Step, 'expiresAt'>, now = Date.now()): string {
    if (this.steps.size >= STEP_CAP) {
      for (const [key, value] of this.steps) if (value.expiresAt <= now) this.steps.delete(key);
      // Still full: the oldest go (a Map keeps insertion order). A dropped step only means «try again».
      for (const key of this.steps.keys()) {
        if (this.steps.size < STEP_CAP) break;
        this.steps.delete(key);
      }
    }
    const token = randomBytes(32).toString('base64url');
    this.steps.set(hashOf(token), { ...step, expiresAt: now + PASSKEY_STEP_SECONDS * 1000 });
    return token;
  }

  /** A challenge is answered once: it is gone the moment it is read, whatever the answer turns out to be. */
  private take(token: string, kind: Step['kind'], now = Date.now()): Step {
    const key = hashOf(token);
    const step = this.steps.get(key);
    this.steps.delete(key);
    if (!step || step.kind !== kind || step.expiresAt <= now) throw new AuthError('passkey_expired', 'انتهت مهلة التحقق، حاول مرة أخرى', 410);
    return step;
  }

  // ---- The signed-in member: switch it on for this device, list, remove.

  async list(session: SessionRecord): Promise<PasskeyView[]> {
    await this.requireReady();
    return this.rows(await this.deps.hub.call('passkey_list', { uuid: session.uuid }));
  }

  private rows(answer: { passkeys?: HubPasskey[] }): PasskeyView[] {
    return (answer.passkeys ?? []).map(toPasskeyView);
  }

  /** «فعّل الدخول ببصمة الوجه»: what the phone needs to create the passkey. `name` is what the system sheet shows. */
  async registrationOptions(session: SessionRecord, name: string): Promise<{ stepToken: string; seconds: number; options: PublicKeyCredentialCreationOptionsJSON }> {
    await this.requireReady();
    const mine = (await this.deps.hub.call('passkey_list', { uuid: session.uuid })).passkeys ?? [];
    const options = await generateRegistrationOptions({
      rpName: PASSKEY_RP_NAME,
      rpID: this.rpId,
      // The same handle on every device of the account: a second «تفعيل» in the same keychain replaces, never piles up.
      userID: new TextEncoder().encode(`club-${session.contactId}`),
      userName: name.trim() || PASSKEY_RP_NAME,
      userDisplayName: name.trim() || PASSKEY_RP_NAME,
      timeout: PASSKEY_STEP_SECONDS * 1000,
      attestationType: 'none',
      supportedAlgorithmIDs: ALGORITHMS,
      // A key this keychain already holds is not created twice (the phone answers «already registered»).
      excludeCredentials: mine.map((row) => ({ id: row.cred_id, ...(row.transports ? { transports: row.transports.split(',') } : {}) })),
      // The phone's own keychain, found without typing anything, always behind the face / finger / device code.
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    });
    const stepToken = this.begin({ kind: 'register', challenge: options.challenge, contactId: session.contactId, uuid: session.uuid });
    return { stepToken, seconds: PASSKEY_STEP_SECONDS, options };
  }

  async register(session: SessionRecord, stepToken: string, response: RegistrationResponseJSON, label: string, source: AppSource): Promise<PasskeyView[]> {
    await this.requireReady();
    const step = this.take(stepToken, 'register');
    // The challenge was issued to this very session; another one cannot spend it.
    if (step.contactId !== session.contactId || step.uuid !== session.uuid) throw new AuthError('passkey_expired', 'انتهت مهلة التحقق، حاول مرة أخرى', 410);
    let verified: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
    try {
      verified = await verifyRegistrationResponse({ response: normalRegistration(response), expectedChallenge: step.challenge, expectedOrigin: this.origins, expectedRPID: this.rpId, requireUserVerification: true, supportedAlgorithmIDs: ALGORITHMS });
    } catch (error) {
      this.deps.log.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'passkey registration was not verified');
      throw new AuthError('passkey_failed', 'تعذر تفعيل الدخول بالبصمة على هذا الجهاز، حاول مرة أخرى', 400);
    }
    if (!verified.verified) throw new AuthError('passkey_failed', 'تعذر تفعيل الدخول بالبصمة على هذا الجهاز، حاول مرة أخرى', 400);
    const { credential, credentialBackedUp } = verified.registrationInfo;
    const answer = await this.deps.hub.call('passkey_add', {
      uuid: session.uuid,
      source,
      cred_id: credential.id,
      public_key: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: (credential.transports ?? []).join(','),
      label: label.trim().slice(0, 120),
      backed_up: credentialBackedUp ? 1 : 0,
    });
    return this.rows(answer);
  }

  async remove(session: SessionRecord, id: number | 'all'): Promise<PasskeyView[]> {
    await this.requireReady();
    return this.rows(await this.deps.hub.call('passkey_remove', { uuid: session.uuid, ...(id === 'all' ? { all: 1 } : { id }) }));
  }

  // ---- Sign-in: no number, no code.

  /** No account is named: the phone offers the passkeys it holds for this app, the member picks with his face. */
  async loginOptions(): Promise<{ stepToken: string; seconds: number; options: PublicKeyCredentialRequestOptionsJSON }> {
    await this.requireReady();
    const options = await generateAuthenticationOptions({ rpID: this.rpId, userVerification: 'required', timeout: PASSKEY_STEP_SECONDS * 1000, allowCredentials: [] });
    const stepToken = this.begin({ kind: 'login', challenge: options.challenge, contactId: 0, uuid: '' });
    return { stepToken, seconds: PASSKEY_STEP_SECONDS, options };
  }

  async login(stepToken: string, raw: AuthenticationResponseJSON, ip: string, source: AppSource): Promise<MemberLoginResult> {
    await this.requireReady();
    const step = this.take(stepToken, 'login');
    const response = normalAuthentication(raw);
    // 1) Whose key is this? The hub answers the public key and links nothing.
    let known: Awaited<ReturnType<HubClient['call']>>;
    try {
      known = await this.deps.hub.call('passkey_login', { check: 1, cred_id: response.id, ip, source });
    } catch (error) {
      throw passkeyRefusal(error);
    }
    if (known.eligible !== 1 || typeof known.public_key !== 'string' || !known.public_key) throw new AuthError('passkey_unknown', UNKNOWN_TEXT, 404);
    // 2) The signature, the challenge, the origin and «the face was asked» are checked here.
    let verified: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
    try {
      verified = await verifyAuthenticationResponse({
        response,
        expectedChallenge: step.challenge,
        expectedOrigin: this.origins,
        expectedRPID: this.rpId,
        requireUserVerification: true,
        credential: { id: response.id, publicKey: new Uint8Array(Buffer.from(known.public_key, 'base64url')), counter: Number(known.counter ?? 0) },
      });
    } catch (error) {
      this.deps.log.warn({ err: error instanceof Error ? error.message : 'unknown' }, 'passkey sign-in was not verified');
      throw new AuthError('passkey_failed', FAILED_TEXT, 400);
    }
    if (!verified.verified) throw new AuthError('passkey_failed', FAILED_TEXT, 400);
    // 3) Only now the hub links a fresh session to that account (it checks the account again).
    const uuid = `app-${randomUUID()}`;
    let signed: Awaited<ReturnType<HubClient['call']>>;
    try {
      signed = await this.deps.hub.call('passkey_login', { cred_id: response.id, uuid, ip, source, counter: verified.authenticationInfo.newCounter, backed_up: verified.authenticationInfo.credentialBackedUp ? 1 : 0, page_url: 'app://passkey' });
    } catch (error) {
      throw passkeyRefusal(error);
    }
    if (!signed.contact) throw new AuthError('hub_error', 'استجابة غير مكتملة من النادي', 502);
    return this.deps.finish(uuid, signed.contact);
  }
}

const UNKNOWN_TEXT = 'لم يعد الدخول بالبصمة مفعّلًا لهذا الحساب على هذا الجهاز. سجّل الدخول برمز واتساب ثم فعّله من جديد';
const FAILED_TEXT = 'تعذر التحقق من البصمة، حاول مرة أخرى أو سجّل الدخول برمز واتساب';

/** What the hub refuses a passkey for, in the member's words. The WhatsApp code is always the way that stays open. */
function passkeyRefusal(error: unknown): Error {
  if (!(error instanceof HubError)) return error instanceof Error ? error : new Error('passkey');
  if (error.code === 'no_passkey') return new AuthError('passkey_unknown', UNKNOWN_TEXT, 404);
  if (error.code === 'hub_not_supported') return new AuthError('passkey_off', 'الدخول ببصمة الوجه أو الإصبع غير متاح حاليًا، سجّل الدخول برمز واتساب', 404);
  return error;
}

function normalRegistration(response: RegistrationResponseJSON): RegistrationResponseJSON {
  return {
    ...response,
    id: b64url(response.id),
    rawId: b64url(response.rawId || response.id),
    response: { ...response.response, clientDataJSON: b64url(response.response.clientDataJSON), attestationObject: b64url(response.response.attestationObject) },
  };
}

function normalAuthentication(response: AuthenticationResponseJSON): AuthenticationResponseJSON {
  const { userHandle, ...rest } = response.response;
  return {
    ...response,
    id: b64url(response.id),
    rawId: b64url(response.rawId || response.id),
    response: { ...rest, clientDataJSON: b64url(rest.clientDataJSON), authenticatorData: b64url(rest.authenticatorData), signature: b64url(rest.signature), ...(userHandle ? { userHandle: b64url(userHandle) } : {}) },
  };
}
