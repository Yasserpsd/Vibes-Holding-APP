import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';

/**
 * M365-2: a passkey authenticator in software, for the tests only (the server test and the rig's end-to-end check).
 * It does what a phone's keychain does with the two WebAuthn ceremonies: makes an ES256 key pair, answers a
 * registration with attestation «none», and signs a sign-in challenge. Nothing in the server imports it.
 */

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const sha256 = (bytes: Uint8Array | string): Buffer => createHash('sha256').update(bytes).digest();

/** The little CBOR a passkey needs: small integers, byte strings, text strings and maps. */
function cbor(value: number | string | Uint8Array | Map<number | string, unknown>): Buffer {
  const head = (major: number, length: number): Buffer => {
    if (length < 24) return Buffer.from([(major << 5) | length]);
    if (length < 256) return Buffer.from([(major << 5) | 24, length]);
    return Buffer.from([(major << 5) | 25, length >> 8, length & 0xff]);
  };
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), Buffer.from(value)]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([key, item]) => [cbor(key), cbor(item as Parameters<typeof cbor>[0])])]);
}

export type SoftOptions = {
  /** The origin written into the client data: `https://<rp id>` on iPhone, `android:apk-key-hash:…` on Android. */
  origin: string;
  /** false = the face / finger was NOT asked (the server must refuse it). */
  userVerified?: boolean;
  /** Synced to the keychain (iCloud / Google Password Manager): the backup flags. */
  backedUp?: boolean;
  counter?: number;
};

export class SoftAuthenticator {
  readonly credentialId = randomBytes(32);
  private readonly privateKey: KeyObject;
  private readonly cosePublicKey: Buffer;
  private userHandle = '';

  constructor(readonly rpId: string) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = pair.privateKey;
    const jwk = pair.publicKey.export({ format: 'jwk' });
    // COSE_Key: kty EC2 (2), alg ES256 (-7), crv P-256 (1), x, y.
    this.cosePublicKey = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(String(jwk.x), 'base64url')], [-3, Buffer.from(String(jwk.y), 'base64url')]]));
  }

  get id(): string {
    return b64(this.credentialId);
  }

  private flags(options: SoftOptions, attested: boolean): number {
    const backedUp = options.backedUp ?? true;
    return 0x01 | (options.userVerified === false ? 0 : 0x04) | (backedUp ? 0x08 | 0x10 : 0) | (attested ? 0x40 : 0);
  }

  private authData(options: SoftOptions, attested: boolean): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(options.counter ?? 0);
    const start = Buffer.concat([sha256(this.rpId), Buffer.from([this.flags(options, attested)]), counter]);
    if (!attested) return start;
    const length = Buffer.alloc(2);
    length.writeUInt16BE(this.credentialId.length);
    return Buffer.concat([start, Buffer.alloc(16), length, this.credentialId, this.cosePublicKey]);
  }

  /** `navigator.credentials.create()` as the app would post it. */
  create(creation: { challenge: string; user: { id: string } }, options: SoftOptions) {
    this.userHandle = creation.user.id;
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: creation.challenge, origin: options.origin, crossOrigin: false }));
    const attestationObject = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', this.authData(options, true)]]));
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: { clientDataJSON: b64(clientDataJSON), attestationObject: b64(attestationObject), transports: ['internal', 'hybrid'] },
    };
  }

  /** `navigator.credentials.get()` as the app would post it. */
  get(request: { challenge: string }, options: SoftOptions) {
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: request.challenge, origin: options.origin, crossOrigin: false }));
    const authenticatorData = this.authData(options, false);
    const signature = createSign('sha256').update(Buffer.concat([authenticatorData, sha256(clientDataJSON)])).sign(this.privateKey);
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authenticatorData), signature: b64(signature), ...(this.userHandle ? { userHandle: this.userHandle } : {}) },
    };
  }
}
