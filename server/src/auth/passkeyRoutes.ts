import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';

import { sourceOf } from '../lang.js';
import { guard, parse, sessionGuard } from './guard.js';
import type { PasskeyService, PasskeyView } from './passkeys.js';
import { RateLimiter } from './rateLimit.js';
import type { AuthService, MemberLoginResult } from './service.js';

/**
 * M365-2: the passkey routes. Sign-in (`/api/auth/passkey/*`) names no account and needs no session; the member's own
 * passkeys (`/api/me/passkeys*`) need his session. Every answer is user-specific: `Cache-Control: no-store` (rule 8).
 * While the switch is off or the hub is older than 2.36.0 every route answers 404 `passkey_off`, and
 * `/api/auth/config` says `passkey: false`, so the app never draws any of it.
 */
export type PasskeyRoutesOptions = {
  service: AuthService;
  passkeys: PasskeyService;
  /** The account answer shaped for the bundle that asked (the auth routes' own `withEnglish`). */
  shapeMe: (request: FastifyRequest, me: Extract<MemberLoginResult, { pending: false; token: string }>['me']) => Promise<unknown>;
};

// WebAuthn values are base64url text (classic base64 from an older bridge is normalised by the service).
const blob = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9+/_=-]+$/);
const stepToken = z.string().min(32).max(128);
const registrationSchema = z.object({
  stepToken,
  label: z.string().trim().max(120).default(''),
  response: z.object({
    id: blob(1400),
    // Some bridges leave these two out: the id stands for the raw id, and the type has one value.
    rawId: blob(1400).optional(),
    type: z.literal('public-key').default('public-key'),
    authenticatorAttachment: z.string().max(40).nullish(),
    clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
    response: z.object({
      clientDataJSON: blob(4000),
      attestationObject: blob(16000),
      authenticatorData: blob(8000).optional(),
      publicKey: blob(4000).optional(),
      publicKeyAlgorithm: z.number().int().optional(),
      transports: z.array(z.string().max(20)).max(8).optional(),
    }),
  }),
});
const authenticationSchema = z.object({
  stepToken,
  response: z.object({
    id: blob(1400),
    // Some bridges leave these two out: the id stands for the raw id, and the type has one value.
    rawId: blob(1400).optional(),
    type: z.literal('public-key').default('public-key'),
    authenticatorAttachment: z.string().max(40).nullish(),
    clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
    response: z.object({
      clientDataJSON: blob(4000),
      authenticatorData: blob(8000),
      signature: blob(4000),
      userHandle: blob(400).nullish(),
    }),
  }),
});

export const passkeyRoutes: FastifyPluginAsync<PasskeyRoutesOptions> = async (app, { service, passkeys, shapeMe }) => {
  const limiter = new RateLimiter();
  const WINDOW = 15 * 60_000;
  const limited = (name: string, limit: number, request: FastifyRequest, reply: FastifyReply): boolean => {
    if (limiter.hit(`${name}:${request.ip}`, limit, WINDOW)) return false;
    void reply.code(429).send({ error: { code: 'rate', message: 'محاولات كثيرة، حاول بعد قليل' } });
    return true;
  };
  const requireSession = sessionGuard(service);
  // The list as the phone needs it: `rpId` and `userId` (the account's handle, base64url) let the app tell the
  // phone's keychain which passkeys are still accepted, so a removed one stops being offered (WebAuthn Signal API).
  const mine = (session: { contactId: number }, list: PasskeyView[]) => ({
    passkeys: list,
    rpId: passkeys.rpId,
    userId: Buffer.from(`club-${session.contactId}`, 'utf8').toString('base64url'),
  });

  // M264: registered inside the auth routes, so their hook records a passkey sign-in with its address and device too.

  // ---- Sign-in.

  app.post(
    '/api/auth/passkey/options',
    guard(async (request, reply) => {
      if (limited('passkey-options', 30, request, reply)) return;
      void reply.header('cache-control', 'no-store');
      return passkeys.loginOptions();
    }),
  );

  app.post(
    '/api/auth/passkey/verify',
    guard(async (request, reply) => {
      if (limited('passkey-verify', 20, request, reply)) return;
      const body = parse(authenticationSchema, request.body, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      const result = await passkeys.login(body.stepToken, body.response as unknown as AuthenticationResponseJSON, request.ip, sourceOf(request));
      // M140: an account with an authenticator app still finishes on its code screen, as after a WhatsApp code.
      return result.pending || 'totp' in result || 'phoneStep' in result ? result : { ...result, me: await shapeMe(request, result.me) };
    }),
  );

  // ---- The signed-in member's own passkeys.

  app.get(
    '/api/me/passkeys',
    guard(async (request, reply) => {
      const auth = await requireSession(request, reply);
      if (!auth) return;
      void reply.header('cache-control', 'no-store');
      return mine(auth.session, await passkeys.list(auth.session));
    }),
  );

  app.post(
    '/api/me/passkeys/options',
    guard(async (request, reply) => {
      if (limited('passkey-register', 10, request, reply)) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      void reply.header('cache-control', 'no-store');
      const me = await service.me(auth.session);
      return passkeys.registrationOptions(auth.session, me.name);
    }),
  );

  app.post(
    '/api/me/passkeys',
    guard(async (request, reply) => {
      if (limited('passkey-register', 10, request, reply)) return;
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const body = parse(registrationSchema, request.body, reply);
      if (!body) return;
      void reply.header('cache-control', 'no-store');
      const list = await passkeys.register(auth.session, body.stepToken, body.response as unknown as RegistrationResponseJSON, body.label, sourceOf(request));
      return reply.code(201).send(mine(auth.session, list));
    }),
  );

  app.delete(
    '/api/me/passkeys/:id',
    guard(async (request, reply) => {
      const auth = await requireSession(request, reply);
      if (!auth) return;
      const params = parse(z.object({ id: z.union([z.literal('all'), z.coerce.number().int().positive()]) }), request.params, reply);
      if (!params) return;
      void reply.header('cache-control', 'no-store');
      return mine(auth.session, await passkeys.remove(auth.session, params.id));
    }),
  );
};
