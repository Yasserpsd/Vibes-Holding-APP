import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

import type { KV } from '../store.js';
import { normalizePhone } from '../whatsapp/phone.js';
import { newToken } from './sessions.js';

/**
 * M203 (owner, 2026-11-06): WhatsApp is the proof of identity. A code step stands between a right
 * password (or a Google/Apple identity) and the session, and before a new number is saved.
 * `signin` = a member signing in; `number` = a signed-in member proving a new number; `signup` = M211: somebody with no
 * account yet proving the number he is about to register with.
 */
/** M259 adds `codelogin`: the code IS the sign-in (no password before it). WhatsApp only, like a number's proof. */
export type PhoneCodePurpose = 'signin' | 'number' | 'signup' | 'codelogin';
/**
 * M343 (owner, 2026-12-10: «واتس اب فقط زي ما اتفقنا»): every code travels on WhatsApp and nowhere else. `email` stays in
 * the type only for the bundles and callers that still read it; no step is born or turned to it any more.
 */
export type PhoneCodeVia = 'whatsapp' | 'email';

export type PhoneCodeStep = {
  purpose: PhoneCodePurpose;
  uuid: string;
  contactId: number;
  /** The number the code goes to, as the hub spells it. */
  phone: string;
  /** `number` only: what the hub stores once the code is right. */
  newPhone?: string;
  country?: string;
  /** The account's address: the code goes there only when WhatsApp did not carry it. */
  email: string;
  lang: string;
  via: PhoneCodeVia;
  codeHash: string;
  /** Set when the code was replaced from Meta's webhook, where the step's token is not known. */
  salt?: string;
  /** Meta's id of the WhatsApp message that carries the live code. */
  waMessageId?: string;
  /** Meta reported this number unreachable: no further code is paid for; the member's own message can still finish the step. */
  unreachable?: boolean;
  /** M343: Meta refused the send itself (no balance, a block); the step lives only for the member's own message. */
  unsent?: boolean;
  /** M343: the word the app puts in the ready WhatsApp message. Arriving FROM this number, it stands for the code. */
  replyWord?: string;
  /** M343: when that message arrived. */
  repliedAt?: string;
  codeExpiresAt: string;
  attempts: number;
  sends: number;
  lastSentAt: string;
  expiresAt: string;
};

/** Sends the code on one channel; `sent: false` = it did not leave. `messageId` = Meta's id, to follow its delivery. */
export type PhoneCodeSend = (via: PhoneCodeVia, step: Pick<PhoneCodeStep, 'phone' | 'email' | 'lang'>, code: string) => Promise<{ sent: boolean; messageId?: string }>;

/** M204: the dashboard vouched for this account's number; it signs in without the WhatsApp code. */
export type PhoneCodeWaiver = { by: string; at: string };

type PhoneCodeAccount = { windowStart: string; steps: number; wrong: number; liveKey: string | null };

export type PhoneCodeBegin = { ok: true; token: string; via: PhoneCodeVia; reply: string; sent: boolean; lang: string } | { ok: false; reason: 'cooldown'; waitSeconds: number } | { ok: false; reason: 'send_failed' };
export type PhoneCodeResend = { ok: true; via: PhoneCodeVia } | { ok: false; reason: 'gone' | 'too_many' | 'send_failed' } | { ok: false; reason: 'too_soon'; waitSeconds: number };
/** M211: a number proven before the account exists. The sign-up carries the token; it dies with the account's creation. */
export type PhoneProof = { phone: string; country: string; local: string; expiresAt: string };

/** M211: a first Google/Apple sign-in, held until its number is proven. The account does not exist yet. */
export type SocialSignup = { identity: { provider: string; sub: string; email: string; name: string }; lang: string; source: string; expiresAt: string };

/** M343: what the code screen asks every few seconds. `failed` = the code did not reach the number; `proven` = the member's own message arrived. */
export type PhoneCodeState = 'gone' | 'waiting' | 'failed' | 'proven';
/** M343: an incoming WhatsApp message against the live step of its number. Null = that number has no live step. */
export type PhoneCodeInbound = { matched: boolean; lang: string } | null;

/**
 * M343: what happened to the day's code steps, counts only. `unsent` = Meta refused the send; `undelivered` = Meta
 * accepted it and reported later that it did not arrive; `byMessage` = finished by the member's own WhatsApp message.
 */
export type PhoneCodeTally = { started: number; unsent: number; undelivered: number; finished: number; byMessage: number };
const NO_TALLY: PhoneCodeTally = { started: 0, unsent: 0, undelivered: 0, finished: 0, byMessage: 0 };

export type PhoneCodeCheck = { ok: true; step: PhoneCodeStep } | { ok: false; reason: 'gone' | 'locked' | 'code_expired' } | { ok: false; reason: 'bad_code'; attemptsLeft: number };

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
/** The step and the code live as long as the hub's sign-up window is short: ten minutes. */
export const PHONE_CODE_SECONDS = 10 * 60;
/** The gap before «إعادة الإرسال» on WhatsApp; each code is a paid message. */
export const PHONE_CODE_RESEND_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const MAX_SENDS = 4;
const ACCOUNT_WINDOW_MS = 60 * 60_000;
const MAX_STEPS_PER_WINDOW = 6;
const MAX_WRONG_PER_WINDOW = 10;
/** M211: time to finish the form after the number is proven. */
export const PHONE_PROOF_SECONDS = 30 * 60;

const keyFor = (token: string): string => `phone-code:${createHash('sha256').update(token).digest('hex')}`;
const accountKey = (contactId: number): string => `phone-code-account:${contactId}`;
const proofKey = (token: string): string => `phone-proof:${createHash('sha256').update(token).digest('hex')}`;
const socialSignupKey = (token: string): string => `social-signup:${createHash('sha256').update(token).digest('hex')}`;
const dailyKey = (): string => `phone-proof-day:${new Date().toISOString().slice(0, 10)}`;
const waiverKey = (contactId: number): string => `phone-code-waived:${contactId}`;
const replyKey = (digits: string): string => `phone-code-reply:${createHash('sha256').update(digits).digest('hex')}`;
const tallyKey = (day: string): string => `phone-code-tally:${day}`;
const messageKey = (messageId: string): string => `phone-code-message:${createHash('sha256').update(messageId).digest('hex')}`;
const hashCode = (token: string, code: string): string => createHash('sha256').update(`${token}:${code}`).digest('hex');

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Four digits standing alone in a message, whatever numerals the keyboard typed them in. */
function wordsOf(text: string): string[] {
  const latin = text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  return latin.match(/(?<!\d)\d{4}(?!\d)/g) ?? [];
}

/** `•••123`: what the app shows of a number. */
export function maskNumber(phone: string): string {
  return `•••${String(phone).replace(/\D+/g, '').slice(-3)}`;
}

/**
 * The code is kept hashed, works once and dies after five wrong tries. It travels on WhatsApp only (M343, owner,
 * 2026-12-10; the M204 e-mail fallback is closed). When it does not arrive, the member proves the number the other way
 * round: the app opens WhatsApp on the club's number with a ready message that carries the step's `replyWord`, and a
 * message with that word arriving FROM the step's number (`inbound`, fed by Meta's webhook) lets the word stand for
 * the code. That road needs no template, no balance and no delivery, and it is the stronger proof: Meta itself names
 * the sender. An admin can also vouch for a number (`waive`). An account has one live step and an hourly budget, so a
 * right password cannot buy endless paid messages. The code itself is never logged.
 */
export class PhoneCodeStore {
  /** The KV has no atomic counter: parallel guesses must not share one attempt. */
  private readonly busy = new Map<string, Promise<unknown>>();

  constructor(
    private readonly kv: KV,
    private readonly send: PhoneCodeSend,
  ) {}

  /**
   * `keepUnsent` (M343, a bundle that draws the ready-message button): when Meta refuses the send itself the step is
   * born all the same, marked `unsent`, so the member's own WhatsApp message can still finish it.
   */
  async begin({ keepUnsent, ...input }: Pick<PhoneCodeStep, 'purpose' | 'uuid' | 'contactId' | 'phone' | 'newPhone' | 'country' | 'email' | 'lang'> & { keepUnsent?: boolean }): Promise<PhoneCodeBegin> {
    return this.exclusive(accountKey(input.contactId), async () => {
      const account = await this.loadAccount(input.contactId);
      if (account.steps >= MAX_STEPS_PER_WINDOW || account.wrong >= MAX_WRONG_PER_WINDOW) {
        return { ok: false, reason: 'cooldown', waitSeconds: Math.max(1, Math.ceil((Date.parse(account.windowStart) + ACCOUNT_WINDOW_MS - Date.now()) / 1000)) };
      }
      if (account.liveKey) await this.drop(account.liveKey);
      const spent: PhoneCodeAccount = { ...account, steps: account.steps + 1, liveKey: null };
      await this.kv.set(accountKey(input.contactId), spent);
      const token = newToken();
      const code = this.newCode();
      const sent = await this.deliver(input, code);
      if (!sent && !keepUnsent) return { ok: false, reason: 'send_failed' };
      const via: PhoneCodeVia = 'whatsapp';
      // Never the code itself: a member who typed the word by mistake must not have guessed the code.
      let replyWord = this.newCode();
      while (replyWord === code) replyWord = this.newCode();
      const now = Date.now();
      if (sent?.messageId) await this.kv.set(messageKey(sent.messageId), { key: keyFor(token) });
      const digits = normalizePhone(input.phone);
      if (digits) await this.kv.set(replyKey(digits), { key: keyFor(token) });
      await this.kv.set(keyFor(token), {
        ...input,
        via,
        ...(sent?.messageId ? { waMessageId: sent.messageId } : {}),
        ...(sent ? {} : { unsent: true }),
        replyWord,
        codeHash: hashCode(token, code),
        codeExpiresAt: new Date(now + PHONE_CODE_SECONDS * 1000).toISOString(),
        attempts: 0,
        sends: 1,
        lastSentAt: new Date(now).toISOString(),
        expiresAt: new Date(now + PHONE_CODE_SECONDS * 1000).toISOString(),
      } satisfies PhoneCodeStep);
      await this.kv.set(accountKey(input.contactId), { ...spent, liveKey: keyFor(token) });
      await this.count(sent ? ['started'] : ['started', 'unsent']);
      return { ok: true, token, via, reply: replyWord, sent: sent !== null, lang: input.lang };
    });
  }

  /** A new code replaces the old one: WhatsApp again, unless Meta already reported the number unreachable. */
  async resend(token: string): Promise<PhoneCodeResend> {
    return this.exclusive(keyFor(token), async () => {
      const step = await this.load(token);
      if (!step) return { ok: false, reason: 'gone' };
      if (step.sends >= MAX_SENDS) return { ok: false, reason: 'too_many' };
      // The gap guards the paid channel.
      const waitMs = Date.parse(step.lastSentAt) + PHONE_CODE_RESEND_SECONDS * 1000 - Date.now();
      if (waitMs > 0) return { ok: false, reason: 'too_soon', waitSeconds: Math.ceil(waitMs / 1000) };
      const code = this.newCode();
      const sent = await this.deliver(step, code);
      if (!sent) return { ok: false, reason: 'send_failed' };
      const via: PhoneCodeVia = 'whatsapp';
      const now = Date.now();
      if (step.waMessageId) await this.kv.delete(messageKey(step.waMessageId));
      if (sent.messageId) await this.kv.set(messageKey(sent.messageId), { key: keyFor(token) });
      const { salt: _salt, waMessageId: _old, unsent: _unsent, ...kept } = step;
      await this.kv.set(keyFor(token), {
        ...kept,
        via,
        ...(sent.messageId ? { waMessageId: sent.messageId } : {}),
        codeHash: hashCode(token, code),
        codeExpiresAt: new Date(now + PHONE_CODE_SECONDS * 1000).toISOString(),
        expiresAt: new Date(now + PHONE_CODE_SECONDS * 1000).toISOString(),
        sends: step.sends + 1,
        lastSentAt: new Date(now).toISOString(),
      } satisfies PhoneCodeStep);
      return { ok: true, via };
    });
  }

  async check(token: string, code: string): Promise<PhoneCodeCheck> {
    return this.exclusive(keyFor(token), async () => {
      const step = await this.load(token);
      if (!step) return { ok: false, reason: 'gone' };
      if (Date.parse(step.codeExpiresAt) <= Date.now()) return { ok: false, reason: 'code_expired' };
      // M343: once the member's own message arrived from the number, the word the app holds stands for the code.
      const byMessage = Boolean(step.repliedAt && step.replyWord && code === step.replyWord);
      if (byMessage || sameHash(step.codeHash, hashCode(step.salt ?? token, code))) {
        await this.drop(keyFor(token));
        await this.updateAccount(step.contactId, (account) => ({ ...account, liveKey: null }));
        await this.count(byMessage ? ['finished', 'byMessage'] : ['finished']);
        return { ok: true, step };
      }
      const account = await this.updateAccount(step.contactId, (current) => ({ ...current, wrong: current.wrong + 1 }));
      const attempts = step.attempts + 1;
      if (attempts >= MAX_ATTEMPTS || account.wrong >= MAX_WRONG_PER_WINDOW) {
        await this.drop(keyFor(token));
        return { ok: false, reason: 'locked' };
      }
      await this.kv.set(keyFor(token), { ...step, attempts });
      return { ok: false, reason: 'bad_code', attemptsLeft: MAX_ATTEMPTS - attempts };
    });
  }

  /** The step's owner and target, for the routes that must compare them. Null when it is gone. */
  peek(token: string): Promise<PhoneCodeStep | null> {
    return this.load(token);
  }

  /**
   * Meta's webhook: the WhatsApp message with a live code was not delivered (no WhatsApp on the number, 131026…).
   * The step is marked `unreachable`: the screen says so at once (`state`), no second code is paid for, and the
   * member's own message stays open. True = a live step was marked.
   */
  async deliveryFailed(messageId: string): Promise<boolean> {
    const link = await this.kv.get<{ key: string }>(messageKey(messageId));
    if (!link) return false;
    await this.kv.delete(messageKey(messageId));
    return this.exclusive(link.key, async () => {
      const step = await this.kv.get<PhoneCodeStep>(link.key);
      if (!step || step.waMessageId !== messageId || Date.parse(step.expiresAt) <= Date.now()) return false;
      const { waMessageId: _old, ...kept } = step;
      await this.kv.set(link.key, { ...kept, unreachable: true } satisfies PhoneCodeStep);
      await this.count(['undelivered']);
      return true;
    });
  }

  /** The day's tally never breaks a step: a count that cannot be saved is dropped. */
  private async count(fields: (keyof PhoneCodeTally)[]): Promise<void> {
    const key = tallyKey(new Date().toISOString().slice(0, 10));
    await this.exclusive(key, async () => {
      const tally = { ...NO_TALLY, ...((await this.kv.get<PhoneCodeTally>(key)) ?? {}) };
      for (const field of fields) tally[field] += 1;
      await this.kv.set(key, tally);
    }).catch(() => undefined);
  }

  /** M343: the last `days` days added up, today included. `since` = the first of those days that has a tally. */
  async tally(days: number): Promise<PhoneCodeTally & { since: string | null }> {
    const sum = { ...NO_TALLY };
    let since: string | null = null;
    for (let back = days - 1; back >= 0; back -= 1) {
      const day = new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
      const tally = await this.kv.get<PhoneCodeTally>(tallyKey(day));
      if (!tally) continue;
      since ??= day;
      for (const field of Object.keys(NO_TALLY) as (keyof PhoneCodeTally)[]) sum[field] += tally[field] ?? 0;
    }
    return { ...sum, since };
  }

  /** M343: where the step stands, for the code screen. It never changes the step. */
  async state(token: string): Promise<PhoneCodeState> {
    const step = await this.load(token);
    if (!step) return 'gone';
    if (step.repliedAt) return 'proven';
    return step.unreachable || step.unsent ? 'failed' : 'waiting';
  }

  /**
   * M343: a WhatsApp message arrived from `from`. When that number has a live step and the message carries the step's
   * word, the step is proven: `check` then takes the word in the code's place. Any other message leaves it untouched,
   * so a member who happens to write to support cannot open somebody else's waiting step.
   */
  async inbound(from: string, text: string): Promise<PhoneCodeInbound> {
    const raw = from.replace(/\D+/g, '');
    const link = (await this.kv.get<{ key: string }>(replyKey(normalizePhone(`+${raw}`) ?? raw))) ?? (await this.kv.get<{ key: string }>(replyKey(raw)));
    if (!link) return null;
    return this.exclusive(link.key, async () => {
      const step = await this.kv.get<PhoneCodeStep>(link.key);
      if (!step?.replyWord || Date.parse(step.expiresAt) <= Date.now()) return null;
      if (!wordsOf(text).includes(step.replyWord)) return { matched: false, lang: step.lang };
      if (!step.repliedAt) await this.kv.set(link.key, { ...step, repliedAt: new Date().toISOString() } satisfies PhoneCodeStep);
      return { matched: true, lang: step.lang };
    });
  }

  /** WhatsApp only. Null = the code did not leave (Meta refused it, or already reported the number unreachable). */
  private async deliver(step: Pick<PhoneCodeStep, 'phone' | 'email' | 'lang' | 'unreachable'>, code: string): Promise<{ messageId?: string } | null> {
    if (step.unreachable) return null;
    const onWhatsapp = await this.send('whatsapp', step, code);
    return onWhatsapp.sent ? { ...(onWhatsapp.messageId ? { messageId: onWhatsapp.messageId } : {}) } : null;
  }

  /** Removes a step together with the links from its WhatsApp message and from its number. */
  private async drop(key: string): Promise<void> {
    const step = await this.kv.get<PhoneCodeStep>(key);
    if (step?.waMessageId) await this.kv.delete(messageKey(step.waMessageId));
    const digits = step ? normalizePhone(step.phone) : null;
    // A newer step of the same number owns the link by now; only the step's own link goes with it.
    if (digits && (await this.kv.get<{ key: string }>(replyKey(digits)))?.key === key) await this.kv.delete(replyKey(digits));
    await this.kv.delete(key);
  }

  /** M211: the code was right; this token stands for the number until the account is created. */
  async issueProof(proof: Omit<PhoneProof, 'expiresAt'>): Promise<string> {
    const token = newToken();
    await this.kv.set(proofKey(token), { ...proof, expiresAt: new Date(Date.now() + PHONE_PROOF_SECONDS * 1000).toISOString() } satisfies PhoneProof);
    return token;
  }

  async proof(token: string): Promise<PhoneProof | null> {
    if (!TOKEN_PATTERN.test(token)) return null;
    const proof = await this.kv.get<PhoneProof>(proofKey(token));
    if (!proof) return null;
    if (Date.parse(proof.expiresAt) > Date.now()) return proof;
    await this.kv.delete(proofKey(token));
    return null;
  }

  async dropProof(token: string): Promise<void> {
    await this.kv.delete(proofKey(token));
  }

  async holdSocialSignup(signup: Omit<SocialSignup, 'expiresAt'>): Promise<string> {
    const token = newToken();
    await this.kv.set(socialSignupKey(token), { ...signup, expiresAt: new Date(Date.now() + PHONE_PROOF_SECONDS * 1000).toISOString() } satisfies SocialSignup);
    return token;
  }

  async socialSignup(token: string): Promise<SocialSignup | null> {
    if (!TOKEN_PATTERN.test(token)) return null;
    const signup = await this.kv.get<SocialSignup>(socialSignupKey(token));
    if (!signup) return null;
    if (Date.parse(signup.expiresAt) > Date.now()) return signup;
    await this.kv.delete(socialSignupKey(token));
    return null;
  }

  async dropSocialSignup(token: string): Promise<void> {
    await this.kv.delete(socialSignupKey(token));
  }

  /**
   * M259: the codes of a password-less sign-in one account may ask for in a day. Each code is five guesses at four
   * digits (owner, 2026-11-19: «اعتمد 4 رموز فقط»), so the day's ceiling is what keeps guessing hopeless.
   */
  async spendCodeLogin(contactId: number, cap: number): Promise<boolean> {
    const key = `code-login-day:${contactId}:${new Date().toISOString().slice(0, 10)}`;
    return this.exclusive(key, async () => {
      const spent = (await this.kv.get<number>(key)) ?? 0;
      if (spent >= cap) return false;
      await this.kv.set(key, spent + 1);
      return true;
    });
  }

  /** M211: nobody is signed in when these codes leave, so the day has a ceiling. False = today's ceiling is reached. */
  async spendDaily(cap: number): Promise<boolean> {
    return this.exclusive(dailyKey(), async () => {
      const key = dailyKey();
      const spent = (await this.kv.get<number>(key)) ?? 0;
      if (spent >= cap) return false;
      await this.kv.set(key, spent + 1);
      return true;
    });
  }

  /** M204: a member the code cannot reach wrote to support; the admin who checked him vouches for the number. */
  async waive(contactId: number, by: string): Promise<PhoneCodeWaiver> {
    const waiver: PhoneCodeWaiver = { by, at: new Date().toISOString() };
    await this.kv.set(waiverKey(contactId), waiver);
    return waiver;
  }

  async unwaive(contactId: number): Promise<void> {
    await this.kv.delete(waiverKey(contactId));
  }

  async waiver(contactId: number): Promise<PhoneCodeWaiver | null> {
    return (await this.kv.get<PhoneCodeWaiver>(waiverKey(contactId))) ?? null;
  }

  private newCode(): string {
    return String(randomInt(1000, 10_000));
  }

  private async load(token: string): Promise<PhoneCodeStep | null> {
    if (!TOKEN_PATTERN.test(token)) return null;
    const step = await this.kv.get<PhoneCodeStep>(keyFor(token));
    if (!step) return null;
    if (Date.parse(step.expiresAt) <= Date.now()) {
      await this.kv.delete(keyFor(token));
      return null;
    }
    return step;
  }

  private async loadAccount(contactId: number): Promise<PhoneCodeAccount> {
    const account = await this.kv.get<PhoneCodeAccount>(accountKey(contactId));
    if (account && Date.now() - Date.parse(account.windowStart) < ACCOUNT_WINDOW_MS) return account;
    return { windowStart: new Date().toISOString(), steps: 0, wrong: 0, liveKey: account?.liveKey ?? null };
  }

  private async updateAccount(contactId: number, change: (account: PhoneCodeAccount) => PhoneCodeAccount): Promise<PhoneCodeAccount> {
    return this.exclusive(accountKey(contactId), async () => {
      const next = change(await this.loadAccount(contactId));
      await this.kv.set(accountKey(contactId), next);
      return next;
    });
  }

  private async exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.busy.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(work);
    this.busy.set(key, current);
    try {
      return await current;
    } finally {
      if (this.busy.get(key) === current) this.busy.delete(key);
    }
  }
}
