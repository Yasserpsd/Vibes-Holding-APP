import { Platform } from 'react-native';

import { GATE_FIELDS } from '@/api/gateFields';
import { env } from '@/config/env';
import { getLang, t, tOptional } from '@/i18n';
import { waAutofillHeader } from '@/lib/waAutofill';
import { whatsappGateHolds } from '@/lib/whatsappGate';

/** M253: one refused field of the body the app sent — which one, which line of it, and the sentence for under it. */
export type FieldProblem = { field: string; path: string; index?: number; message: string };

/** Requests that ran into the deadline (the server was reached or awaited for the whole wait), as opposed to a connection that failed at once. */
const TIMED_OUT = new WeakSet<object>();
/** True when this failure was the deadline, not a connection refused on the spot. */
export const timedOut = (error: unknown): boolean => typeof error === 'object' && error !== null && TIMED_OUT.has(error);

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    /** M253: the fields the server refused, each with its own sentence (empty for a refusal that is not about a field). */
    readonly fields: FieldProblem[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const ARABIC_TEXT = /[؀-ۿ]/;

/** The refused fields as the server named them; the English app never shows an Arabic sentence under a field. */
function fieldProblems(raw: unknown): FieldProblem[] {
  if (!Array.isArray(raw)) return [];
  const english = getLang() !== 'ar';
  const problems: FieldProblem[] = [];
  for (const entry of raw as { field?: unknown; path?: unknown; index?: unknown; message?: unknown }[]) {
    if (!entry || typeof entry.field !== 'string' || !entry.field) continue;
    const text = typeof entry.message === 'string' ? entry.message : '';
    problems.push({
      field: entry.field,
      path: typeof entry.path === 'string' ? entry.path : entry.field,
      ...(typeof entry.index === 'number' ? { index: entry.index } : {}),
      message: text && !(english && ARABIC_TEXT.test(text)) ? text : t('form.error.fieldGeneric'),
    });
  }
  return problems;
}

type Params = Record<string, string | number | boolean | undefined | null>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type RequestOptions = {
  params?: Params;
  body?: unknown;
  token?: string | null;
  /** How long to wait for the answer. A poller passes less than its interval, so a stalled request never blocks the next tick. */
  timeoutMs?: number;
};

// React Native's Android HTTP client waits forever by itself: without a deadline one stalled connection keeps a
// spinner, or a poller's "request in flight" flag, stuck until the app restarts. The server gives its own upstream
// calls (hub, Projects Bank, Paymob) 30 seconds at most, so a healthy answer is never this late. Reads fail fast
// (the cached home is already on screen); writes get longer because the hub mails and the gateways answer slowly.
const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 30_000;

// The auth provider registers the current session token and a handler for rejected sessions.
let currentToken: string | null = null;
let onUnauthorized: (() => void) | null = null;
// M195: the server answered 426 update_required — the UpdateGate shows the forced-update cover.
let onUpdateRequired: ((message: string) => void) | null = null;

export function setAuthToken(token: string | null): void {
  currentToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

export function setUpdateRequiredHandler(handler: ((message: string) => void) | null): void {
  onUpdateRequired = handler;
}

// Built by hand: Hermes does not implement URLSearchParams fully.
function buildUrl(path: string, params?: Params): string {
  const query = Object.entries(params ?? {})
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join('&');
  return `${env.apiBaseUrl}${path}${query ? `?${query}` : ''}`;
}

export async function apiRequest<T>(method: Method, path: string, options: RequestOptions = {}): Promise<T> {
  if (!env.apiBaseUrl) {
    throw new ApiError(t('errors.noApiUrl'), 0, 'no_api_url');
  }
  // M204: a new dealing of an account whose number is unproven waits for the WhatsApp confirmation popup.
  if (whatsappGateHolds(method, path)) throw new ApiError(t('waGate.error'), 0, 'phone_required');
  const token = options.token === undefined ? currentToken : options.token;
  // The server answers in the app's language where it has both (news feeds, topics, content).
  // M146: the platform rides along so the hub's «عضو جديد» mail says iPhone / Android.
  // M168: the completion-gate fields this bundle draws — the server's wall names only these.
  // M195: the binary version rides along so the server can refuse a build that is too old (426 update_required).
  const headers: Record<string, string> = { accept: 'application/json', 'x-app-lang': getLang(), 'x-app-platform': Platform.OS, 'x-app-gate': GATE_FIELDS.join(','), 'x-app-version': env.appVersion };
  // M239: the installed binary's own version — the server's forced-update floor judges this, never the bundle's number.
  if (env.binaryVersion) headers['x-app-binary'] = env.binaryVersion;
  // M365-1: Android tells WhatsApp a code is coming BEFORE the request that asks for one, and tells the server it did.
  const autofill = waAutofillHeader(method, path);
  if (autofill) headers['x-wa-autofill'] = autofill;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;

  // The deadline covers the body too: React Native's fetch resolves once the whole answer has arrived.
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), options.timeoutMs ?? (method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS));
  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.params), {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    });
  } catch {
    // No connection, or no answer before the deadline.
    const failure = new ApiError(t('errors.network'), 0, 'network');
    if (controller.signal.aborted) TIMED_OUT.add(failure);
    throw failure;
  } finally {
    clearTimeout(deadline);
  }

  if (!response.ok) {
    let code = 'http_error';
    let message = t('errors.generic');
    let fields: FieldProblem[] = [];
    try {
      const body = (await response.json()) as { error?: { code?: string; message?: string; fields?: unknown } };
      code = body.error?.code ?? code;
      message = localMessage(code, body.error?.message) ?? message;
      fields = fieldProblems(body.error?.fields);
    } catch {
      // Non-JSON error body: keep the generic message.
    }
    // A rejected session token (expired or revoked) signs the user out everywhere.
    const expiredSession = response.status === 401 && token && token === currentToken && code !== 'bad_login';
    if (expiredSession) onUnauthorized?.();
    if (response.status === 426 || code === 'update_required') onUpdateRequired?.(message);
    throw new ApiError(message, response.status, code, fields);
  }

  try {
    return (await response.json()) as T;
  } catch {
    // A 2xx whose body is empty or not JSON (a proxy page, a cut connection): a typed error, never a raw SyntaxError.
    throw new ApiError(t('errors.generic'), response.status, 'bad_response');
  }
}

/**
 * The server and the hub write their messages in Arabic, and the server puts its own refusals in English for the
 * English app (M242). M253 (owner's screenshot, 2026-11-19: «Some of the details entered are not valid» for a
 * refusal that had an exact sentence): the server's English sentence comes FIRST — it says what is wrong; the
 * app's own text for the code is only the fallback, and an Arabic sentence is never shown in English.
 */
function localMessage(code: string, serverMessage: string | undefined): string | null {
  if (getLang() === 'ar') return serverMessage ?? tOptional(`errors.code.${code}`);
  if (serverMessage && !ARABIC_TEXT.test(serverMessage)) return serverMessage;
  return tOptional(`errors.code.${code}`);
}

export async function apiGet<T>(path: string, params?: Params): Promise<T> {
  return apiRequest<T>('GET', path, { params });
}

/** The text a screen shows for a failure. */
export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : t('errors.unexpected');
}
