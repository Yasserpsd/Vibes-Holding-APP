import { AsyncLocalStorage } from 'node:async_hooks';

import type { FastifyInstance } from 'fastify';

/**
 * M365-1: the WhatsApp sign-in code that fills itself on Android (Meta one-tap / zero-tap autofill).
 *
 * How it fits together (Meta's docs, read 2026-12-17):
 * 1. The Android app (binary 2.0.0+) tells WhatsApp «a code is coming» — the handshake — and only then calls the
 *    request that asks this server for a code, with the header `x-wa-autofill`.
 * 2. This server answers that request with the AUTOFILL Authentication template instead of the copy-code one. The send
 *    payload is the same for both (the code in the body and in button 0); only the template's name differs.
 * 3. WhatsApp checks the handshake, the package name and the app's signature hash against the template's
 *    `supported_apps`. All good = an «Autofill» button (one-tap) or the code simply appears in the app (zero-tap);
 *    anything off = the same message with «copy code», i.e. today's behaviour.
 *
 * `WA_CODE_AUTOFILL` (Railway) is OFF by default: nothing changes until the owner files the template at Meta, sees
 * it approved, and sets `one_tap` (recommended) or `zero_tap`. With the switch on and no approved template in the
 * member's language, the copy-code template still goes out.
 */
export type WaAutofillMode = 'off' | 'one_tap' | 'zero_tap';

/** The Authentication templates to file at Meta (ar + en each); spec in docs/reviews/2026-12-17-m365/m365-wa-autofill.md. */
export const AUTOFILL_TEMPLATES: Record<Exclude<WaAutofillMode, 'off'>, string> = {
  one_tap: 'club_login_code_autofill',
  zero_tap: 'club_login_code_zero_tap',
};

/** What the app said about itself: the signature hashes of its install (public values; empty when it sent `1`). */
export type AutofillSignal = { hashes: string[] };

const HASH = /^[A-Za-z0-9+/]{11}$/;

/** `x-wa-autofill`: `1`, or up to three 11-character signature hashes separated by commas. Anything else = no handshake. */
export function readAutofillHeader(value: unknown): AutofillSignal | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > 40) return null;
  if (text === '1') return { hashes: [] };
  const hashes = text.split(',').map((part) => part.trim());
  return hashes.length <= 3 && hashes.every((hash) => HASH.test(hash)) ? { hashes } : null;
}

const store = new AsyncLocalStorage<AutofillSignal>();

/**
 * The handshake signal of the request being answered, read where the code is sent (the `PhoneCodeStore` callback in
 * app.ts) without threading a flag through every sign-in road. Null outside such a request: the hub's own code sends,
 * Meta's webhook and the background jobs never carry it, so they keep the copy-code template.
 */
export function autofillSignal(): AutofillSignal | null {
  return store.getStore() ?? null;
}

/**
 * Must be added before the routes are registered. `preHandler` and not `onRequest`: the body is parsed in between on
 * the socket's own async context, and a context entered earlier would be lost by the time the handler runs.
 */
export function registerAutofillSignal(app: FastifyInstance): void {
  app.addHook('preHandler', (request, _reply, done) => {
    const signal = request.method === 'POST' ? readAutofillHeader(request.headers['x-wa-autofill']) : null;
    if (signal) store.run(signal, done);
    else done();
  });
}
