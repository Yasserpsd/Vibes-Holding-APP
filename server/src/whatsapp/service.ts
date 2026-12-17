import { COUNTRIES } from '../hub/phone.js';
import { ACCOUNT_WIDE, metaCode, refusalOf, type Refusal } from './reasons.js';
import { createHash, randomUUID } from 'node:crypto';

import type { FastifyBaseLogger } from 'fastify';

import type { Mailer } from '../mail/mailer.js';
import { riyadhDay, riyadhHour } from '../riyadh.js';
import type { KV } from '../store.js';
import { AUTOFILL_TEMPLATES, type AutofillSignal, type WaAutofillMode } from './autofill.js';
import { WhatsappError, type NewTemplate, type WaTemplate, type WhatsappClient } from './client.js';
import { maskPhone, normalizePhone } from './phone.js';
import { appLink } from '../legal/deeplink.js';
import { amountText, defaultScreen, firstName, LINKED_SUFFIX, UNLINKED_KINDS, nameFor, NOTICE_KINDS, NOTICE_TEMPLATES, pickTemplate, UTILITY_ONLY, VERIFY_TEMPLATE, planDelivery, PREFERRED_TEMPLATES, TEMPLATE_NAMES, toLang, urlButtonValue, WA_KINDS, type DeliveryPlan, type NoticeKind, type TemplateVars, type WaKind, type WaLang } from './templates.js';

/** What every send answers. `error` explains a fallback too (channel `email`/`none` + why WhatsApp was not used). */
export type WaResult = { channel: 'whatsapp' | 'email' | 'none'; messageId?: string; error?: string };

export type WaRecord = {
  id: string;
  to: string;
  kind: string;
  template: string | null;
  lang: string;
  waMessageId: string | null;
  status: string;
  error: string | null;
  /** The caller's own key (a payment id…): the same kind + ref is never sent twice. */
  ref: string | null;
  createdAt: string;
  updatedAt: string;
  /** M251: which try this is (0 = the first send) and the template's values, kept only for the kinds that are tried again. */
  attempt?: number;
  params?: string[];
  /** M312: the URL button's value (the in-app path), kept with params so a retry opens the same screen. */
  button?: string;
  /** M251: nothing more will be tried for this refused message (the e-mail went out, or could not). */
  closed?: boolean;
  mailed?: boolean;
};

/**
 * M251 (owner, 2026-11-18: «اجباري يوصل لكل الناس على واتس اب»): Meta drops some Marketing templates per recipient
 * (error 131049, its own frequency cap) although the send was accepted. Those are sent again after these waits, counted
 * from the refusal; when the last try is refused too, the same words go to the account's e-mail.
 */
export const RETRY_KINDS: ReadonlySet<string> = new Set(['admin_message']);
export const RETRY_DELAYS_MS: readonly number[] = [3_600_000, 6 * 3_600_000, 24 * 3_600_000];
/**
 * M252 (owner, 2026-11-18: «وصل 4 مرات ورا بعض… تذكير واحد فقط»): the first deploy retried EVERY old refusal, so a
 * member refused on four past messages got four notices at once. The notice is the same words whatever the message, so
 * one number hears ONE: a refusal is dropped once a later notice went to that number, only the newest refusal per number
 * is tried, a refusal left overdue longer than this is dropped, and nothing leaves at night (22:00–09:00 Riyadh).
 */
const RETRY_STALE_MS = 14 * 3_600_000;
const quietHour = (now: number): boolean => {
  const hour = new Date(now + 3 * 3_600_000).getUTCHours();
  return hour >= 22 || hour < 9;
};
const refusedByMeta = (record: WaRecord): boolean => record.status === 'failed' && /\b131049\b/.test(record.error ?? '');
/** The account id a management-message ref ends with (`post:<id>:<account>`); null on the older refs. */
const accountOfRef = (ref: string | null): number | null => {
  const last = Number((ref ?? '').split(':')[2]);
  return Number.isInteger(last) && last > 0 ? last : null;
};

export type WaDeliveryRow = { to: string; contactId: number | null; state: 'delivered' | 'sent' | 'retrying' | 'failed'; error: string | null; /** M342: why it did not arrive, as a name the dashboard words (null while it is on its way). */ reason: Refusal | null; attempt: number; mailed: boolean; at: string };
/** M269: `reached` lists the numbers the notice was delivered to (the owner: «اعرف مين وصله علي واتس اب»); `rows` stays the ones it did not reach yet. */
export type WaDelivery = { delivered: number; sent: number; retrying: number; failed: number; rows: WaDeliveryRow[]; reached: { to: string; contactId: number | null; at: string }[] };

export const WHATSAPP_LOG_KEY = 'whatsapp:messages';
/** M236: a broadcast to every account writes hundreds of records at once; the newest ones must not push the day's codes and receipts out. */
const KEEP_RECORDS = 2000;
const TEMPLATE_TTL_MS = 10 * 60_000;
/** Delivery states only move forward; `failed` can land at any time. */
const STATUS_ORDER: Record<string, number> = { accepted: 0, sent: 1, delivered: 2, read: 3 };

/**
 * M347 (owner, 2026-12-10): a number Meta answered «not on WhatsApp» (131026) is remembered for this long and left out
 * of notices, reminders and broadcasts — never of a sign-in / number code (the member may have just installed
 * WhatsApp). A message delivered to the number forgets it at once. Kept hashed, like the other number ledgers.
 */
export const NOT_ON_WHATSAPP_KEY = 'wa:not-on-whatsapp';
export const NOT_ON_WHATSAPP_DAYS = 30;
export const phoneKey = (phone: string): string => createHash('sha256').update(phone).digest('hex').slice(0, 32);
/** The kinds that respect the memory: every notice of the management and the reminders. Receipts, tickets, invoices and codes are always tried. */
const SKIP_UNREACHABLE: ReadonlySet<string> = new Set<string>([...NOTICE_KINDS, 'membership_reminder']);

/**
 * M347 (owner, 2026-12-10): Meta refuses EVERY message while the account's balance is unpaid (131042) — 14 of 16
 * undelivered codes in five days, and nobody knew until members complained. The first refusal tells the management
 * (`balanceAlert`), then at most once per BALANCE_ALERT_EVERY_MS while it lasts; a message delivered after the last
 * refusal closes the incident («عاد الإرسال»). Only what happens from now on counts: the log is never searched.
 */
export const BALANCE_KEY = 'wa:balance-alert';
export const BALANCE_ALERT_EVERY_MS = 6 * 3_600_000;
/** How long the dashboard keeps the notice after the last refusal, and «عاد الإرسال» after the recovery. */
export const BALANCE_RECENT_MS = 24 * 3_600_000;
type BalanceDoc = { firstAt: string | null; lastAt: string | null; count: number; alertedAt: string | null; recoveredAt: string | null; pushOwed?: boolean };
export type BalanceAlert = { /** The first refusal of this incident. */ since: string; lastRefusedAt: string; /** Messages refused in this incident so far. */ refused: number };
export type BalanceState = { state: 'ok' | 'refused' | 'recovered'; since: string | null; lastRefusedAt: string | null; refused: number; recoveredAt: string | null };
/** The management's phones are not woken at night: the app notification of an alert waits for 08:00 Riyadh (its e-mail leaves at once). */
const managementNight = (now: number): boolean => riyadhHour(now) >= 22 || riyadhHour(now) < 8;

export type SendInput = { phone: string | null | undefined; lang?: string | null; email?: string | null; ref?: string | null; /** M287: a template tried first, when Meta approved it in this language. */ template?: string | null; /** M312: the in-app path its button opens (default: defaultScreen). */ screen?: string | null };
export type WelcomeInput = SendInput & { name?: string | null };
export type ReceiptInput = SendInput & { amount: number; service: string; invoiceNo: number | string };
export type AffiliateLinkInput = SendInput & { name: string; code: string; link: string };
/** M205: the honorary membership notice; `email` receives the same words when WhatsApp cannot carry them. */
export type HonoraryInput = SendInput & { name?: string | null };
/** M204: the five member messages that left the e-mail for WhatsApp. No `email` here: the caller owns the mail (see `orMail`). */
export type MembershipInput = Omit<SendInput, 'email'> & { name?: string | null; until: string };
export type EventTicketInput = Omit<SendInput, 'email'> & { event: string; date: string; ticket: string };
export type VisitUpdateInput = Omit<SendInput, 'email'> & { status: string };
export type RequestUpdateInput = Omit<SendInput, 'email'> & { service: string; status: string };
export type InvoiceInput = Omit<SendInput, 'email'> & { invoiceNo: number | string; amount: number; currency?: string | null; service: string; link: string };
/** M365-1: `autofill` = the Android app did WhatsApp's handshake right before asking for this code. */
export type CodeInput = { phone: string | null | undefined; lang?: string | null; code: string; autofill?: AutofillSignal | null };

/** A number gets at most this many codes an hour on WhatsApp (owner, 2026-12-03: twenty — three refused sends locked a new customer out for an hour). */
const CODE_LIMIT_PER_HOUR = 20;

/** M365-1: the app signature hashes real installs sent with a handshake: `{ [hash]: first seen (ISO) }`. */
export const AUTOFILL_HASHES_KEY = 'whatsapp:autofill-hashes';

type Deps = {
  kv: KV;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
  /** null = no token on this server: WhatsApp is off and everything falls back. */
  client: WhatsappClient | null;
  /** WHATSAPP_ENABLED=0 switches it off even with a token. */
  enabled: boolean;
  mailer?: Mailer;
  now?: () => number;
  /**
   * M204 (owner: the e-mail of a message goes off only once its template is Active and a send was SEEN arriving): the
   * kinds whose member e-mail is switched off, from `WHATSAPP_MAIL_OFF`. Empty = every message still goes out both ways.
   */
  mailOff?: ReadonlySet<string>;
  /** M204: Meta reported a `code` message as failed; the owner of the code sends it another way. */
  onCodeFailed?: (messageId: string) => Promise<unknown>;
  /** M343: a member wrote to the club's number; the code steps look for their ready message in it. */
  onInbound?: (from: string, text: string) => Promise<unknown>;
  /** M251: the e-mail of an account (the hub's, rule 2), for the message WhatsApp refused on every try. */
  emailOf?: (contactId: number) => Promise<string | null>;
  /** M347: tells the management that Meta refuses the club's messages for an unpaid balance — by e-mail at once, in the app by day. WhatsApp itself cannot carry it. */
  balanceAlert?: { mail: (alert: BalanceAlert) => void; push: (alert: BalanceAlert) => Promise<unknown> };
  /** M365-1: `WA_CODE_AUTOFILL` — which Authentication template a code asked for after an Android handshake gets. Off = always copy-code. */
  codeAutofill?: WaAutofillMode;
};

export class WhatsappService {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly cache = new Map<string, { at: number; templates: WaTemplate[] }>();
  /** The e-mails held back because WhatsApp took the message; one is sent if Meta reports the message failed. */
  private readonly heldMail = new Map<string, { at: number; mail: () => void }>();
  /** M365-1: the app signature hashes this process has already looked at (the kept list is `AUTOFILL_HASHES_KEY`). */
  private readonly seenHashes = new Set<string>();
  /** M347: the two small ledgers (numbers not on WhatsApp, the unpaid-balance incident) are written one after the other. */
  private ledgers: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  /** M312: the screen a management message's button opens (the dashboard's choice on the post); set once the posts exist. */
  postLink: ((postId: string) => Promise<string | null>) | null = null;

  private ownNumberAsked: Promise<string | null> | null = null;

  /**
   * M343: the club's own WhatsApp number, read once from Meta (the phone id alone cannot be dialled). A failed read is
   * asked again on the next call; null = unknown, and the app then draws no ready-message button.
   */
  ownNumber(): Promise<string | null> {
    if (!this.enabled || !this.deps.client) return Promise.resolve(null);
    this.ownNumberAsked ??= this.deps.client.ownNumber().catch((error: unknown) => {
      this.ownNumberAsked = null;
      this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'the club WhatsApp number could not be read');
      return null;
    });
    return this.ownNumberAsked;
  }

  /** M343: a plain answer to a member who has just written to the club. False = it did not leave. Never throws. */
  async answer(to: string, text: string): Promise<boolean> {
    const phone = normalizePhone(`+${to.replace(/\D+/g, '')}`);
    if (!this.enabled || !this.deps.client || !phone) return false;
    try {
      await this.deps.client.sendText(phone, text);
      this.deps.log.info({ to: maskPhone(phone) }, 'whatsapp answer sent');
      return true;
    } catch (error) {
      this.deps.log.warn({ to: maskPhone(phone), err: error instanceof Error ? error.message : 'error' }, 'whatsapp answer refused');
      return false;
    }
  }

  get enabled(): boolean {
    return this.deps.enabled && this.deps.client !== null;
  }

  sendWelcome(input: WelcomeInput): Promise<WaResult> {
    return this.deliver('welcome', input, { name: input.name });
  }

  sendReceipt(input: ReceiptInput): Promise<WaResult> {
    return this.deliver('receipt', input, { amount: input.amount, service: input.service, invoiceNo: input.invoiceNo });
  }

  /** M202: an affiliate's short code and link (Utility template). `ref` keeps one send per code. */
  sendAffiliateLink(input: AffiliateLinkInput): Promise<WaResult> {
    return this.deliver('affiliate_link', input, { name: input.name, code: input.code, link: input.link });
  }

  /** M205: «منحكم العضوية الشرفية», or its end when `ended`; `ref` keeps one message per grant or revoke. */
  /** M260: the one reminder of a new account without a membership. WhatsApp only: there is no e-mail of it. */
  sendMembershipReminder(input: Omit<SendInput, 'email'> & { name?: string | null }): Promise<WaResult> {
    return this.deliver('membership_reminder', input, { name: firstName(input.name) });
  }

  sendHonorary(input: HonoraryInput, ended = false): Promise<WaResult> {
    return this.deliver(ended ? 'honorary_ended' : 'honorary', input, { name: firstName(input.name) });
  }

  /**
   * M235 (owner: «كل العمليات توصل واتس اب»): a short notice of what the administration did. `name` (when given) is the
   * template's first variable, `values` the rest in order. No e-mail of its own: the caller's mail goes out as before.
   */
  sendNotice(kind: NoticeKind, input: Omit<SendInput, 'email'> & { name?: string | null }, values: (string | number | null | undefined)[] = []): Promise<WaResult> {
    // M239: an Arabic-script name never opens an English notice, whoever the caller is.
    const greeting = input.name === undefined ? [] : [firstName(nameFor(input.name, toLang(input.lang))) || (toLang(input.lang) === 'en' ? 'Member' : 'عضونا')];
    return this.deliver(kind, input, { list: [...greeting, ...values] });
  }

  /** M204: «تم تفعيل عضويتك… سارية حتى {{2}}». */
  sendMembership(input: MembershipInput): Promise<WaResult> {
    return this.deliver('membership', input, { name: firstName(input.name), date: input.until });
  }

  /** M204: the confirmed booking of an event; `ticket` is the short number, never the entry secret. */
  sendEventTicket(input: EventTicketInput): Promise<WaResult> {
    return this.deliver('event_ticket', input, { event: input.event, date: input.date, ticket: input.ticket });
  }

  sendVisitUpdate(input: VisitUpdateInput): Promise<WaResult> {
    return this.deliver('visit_update', input, { status: input.status });
  }

  sendRequestUpdate(input: RequestUpdateInput): Promise<WaResult> {
    return this.deliver('request_update', input, { service: input.service, status: input.status });
  }

  /** M204: the invoice with its «عرض الفاتورة» button. The owner's one exception: its e-mail ALWAYS goes out too. */
  sendInvoice(input: InvoiceInput): Promise<WaResult> {
    const lang = toLang(input.lang);
    return this.deliver('invoice', input, { invoiceNo: input.invoiceNo, amount: input.amount, amountText: amountText(input.amount, input.currency, lang), service: input.service, buttonLink: input.link });
  }

  /**
   * M204: the activation on WhatsApp, then the royal e-mail by `orMail`. No number, no end date or WhatsApp off = the
   * e-mail alone, at once.
   */
  announceMembership(input: { phone: string | null | undefined; lang?: string | null; name?: string | null; expiresAt: string | null; ref: string }, mail: () => void): void {
    const end = input.expiresAt ? Date.parse(input.expiresAt) : NaN;
    if (!this.enabled || !String(input.phone ?? '').trim() || !Number.isFinite(end)) return mail();
    const until = new Intl.DateTimeFormat(toLang(input.lang) === 'en' ? 'en-GB' : 'ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Riyadh' }).format(new Date(end));
    void this.sendMembership({ phone: input.phone, lang: input.lang, name: input.name, until, ref: input.ref }).then((result) => this.orMail('membership', result, mail));
  }

  /** M204: holds the e-mail copy of a message WhatsApp took; it goes out by itself only if Meta reports that message failed. */
  holdMail(messageId: string, mail: () => void): void {
    this.heldMail.set(messageId, { at: (this.deps.now ?? Date.now)(), mail });
  }

  /**
   * M204: the member's e-mail next to a WhatsApp message. It is sent at once unless WhatsApp took the message AND this
   * kind's e-mail is switched off (`mailOff`); then it is held for an hour and goes out by itself only if Meta reports
   * the message failed (owner: «اي عملية متنفذتش واتس اب تتبعت ايميل»). Held in memory: a restart drops it.
   */
  orMail(kind: WaKind, result: WaResult | null | undefined, mail: () => void): void {
    const now = (this.deps.now ?? Date.now)();
    for (const [id, held] of this.heldMail) if (now - held.at > 3_600_000) this.heldMail.delete(id);
    if (result?.channel === 'whatsapp' && result.messageId && result.error !== 'already_sent' && this.deps.mailOff?.has(kind)) {
      this.heldMail.set(result.messageId, { at: now, mail });
      return;
    }
    if (result?.error === 'already_sent') return;
    mail();
  }

  /**
   * The sign-up and password codes (Authentication template, copy-code button). The code itself is never stored or logged:
   * the record keeps the kind and the number only. Never throws; the hub mails the same code, so a refusal here costs nothing.
   */
  async sendCode(input: CodeInput): Promise<WaResult> {
    try {
      const phone = normalizePhone(input.phone);
      const lang = toLang(input.lang);
      if (!this.enabled) return { channel: 'none', error: 'whatsapp_disabled' };
      if (!phone) return { channel: 'none', error: 'no_phone' };
      const since = (this.deps.now ?? Date.now)() - 3_600_000;
      const recent = (await this.records()).filter((record) => record.kind === 'code' && record.to === phone && Date.parse(record.createdAt) >= since);
      if (recent.length >= CODE_LIMIT_PER_HOUR) return { channel: 'none', error: 'rate_limited' };
      // M365-1: after an Android handshake the autofill template, when the switch is on and Meta approved it; else today's.
      const template = (await this.autofillTemplate(input.autofill, lang)) ?? pickTemplate(await this.templatesOf('code'), lang);
      if (!template) return { channel: 'none', error: 'template_not_found' };
      if (template.status !== 'APPROVED') return { channel: 'none', error: 'template_not_approved' };
      const plan = { use: 'whatsapp' as const, template: template.name, language: template.language, params: [input.code] };
      const sent = await this.sendPlanned(plan, { phone, kind: 'code', lang, ref: null }, input.code);
      return sent.messageId ? { channel: 'whatsapp', messageId: sent.messageId } : { channel: 'none', error: sent.error };
    } catch (error) {
      this.deps.log.error({ kind: 'code', err: error instanceof Error ? error.name : 'error' }, 'whatsapp code delivery crashed');
      return { channel: 'none', error: 'internal_error' };
    }
  }

  /** M365-1: what the app is told (`/api/auth/config`): `zero_tap` makes the code screen say the code fills itself. */
  get codeAutofill(): WaAutofillMode {
    return this.enabled ? (this.deps.codeAutofill ?? 'off') : 'off';
  }

  /**
   * M365-1: the Authentication template with the autofill button, for a code the Android app asked for right after
   * WhatsApp's handshake. Null = send the copy-code template as before: the switch is off, the request carried no
   * handshake (iPhone, an older binary, the hub's own sends), or Meta has not approved the template in this language.
   * `zero_tap` falls back to the one-tap template before copy-code. The send payload is the same for all three.
   */
  private async autofillTemplate(signal: AutofillSignal | null | undefined, lang: WaLang): Promise<WaTemplate | null> {
    if (!signal) return null;
    // Kept even while the switch is off: the hashes of real installs are what the template must list before it is filed.
    await this.noteHashes(signal.hashes);
    const mode = this.deps.codeAutofill ?? 'off';
    if (mode === 'off') return null;
    for (const name of mode === 'zero_tap' ? [AUTOFILL_TEMPLATES.zero_tap, AUTOFILL_TEMPLATES.one_tap] : [AUTOFILL_TEMPLATES.one_tap]) {
      const found = pickTemplate(await this.templatesOf('code', false, name).catch(() => []), lang);
      if (found?.status === 'APPROVED') return found;
    }
    return null;
  }

  /**
   * M365-1: the signature hashes the Android apps sent with their handshakes — public values (package + signing
   * certificate), kept so the template's `supported_apps` can be checked against real installs, the Play-signed one
   * above all. Each new one is logged once and kept with the day it was first seen (fifty at most). Never throws.
   */
  private async noteHashes(hashes: string[]): Promise<void> {
    const fresh = hashes.filter((hash) => !this.seenHashes.has(hash));
    if (!fresh.length) return;
    for (const hash of fresh) this.seenHashes.add(hash);
    try {
      const kept = (await this.deps.kv.get<Record<string, string>>(AUTOFILL_HASHES_KEY)) ?? {};
      const added = fresh.filter((hash) => !(hash in kept) && Object.keys(kept).length < 50);
      if (!added.length) return;
      for (const hash of added) {
        if (Object.keys(kept).length >= 50) break;
        kept[hash] = new Date((this.deps.now ?? Date.now)()).toISOString();
        this.deps.log.info({ hash }, 'whatsapp code autofill: an app signature hash seen for the first time');
      }
      await this.deps.kv.set(AUTOFILL_HASHES_KEY, kept);
    } catch {
      // A hash that could not be kept is only a missed note.
    }
  }

  /** M365-1, dashboard (`GET /api/admin/whatsapp`): the switch, and the hashes real installs have sent so far. */
  async autofillState(): Promise<{ mode: WaAutofillMode; templates: string[]; hashes: { hash: string; firstSeenAt: string }[] }> {
    const kept = (await this.deps.kv.get<Record<string, string>>(AUTOFILL_HASHES_KEY).catch(() => null)) ?? {};
    return { mode: this.codeAutofill, templates: Object.values(AUTOFILL_TEMPLATES), hashes: Object.entries(kept).map(([hash, firstSeenAt]) => ({ hash, firstSeenAt })) };
  }

  /** M251: the kind's newer template when Meta approved it in this language, else the kind's own. */
  private async pickFor(kind: WaKind, lang: WaLang, chosen?: string | null, linked = false): Promise<WaTemplate | null> {
    // M287: the caller's own choice first, then the kind's newer template, then the kind's own.
    // M312: each one's linked twin (with the «افتح في التطبيق» button) before it, when the message has a screen.
    const own = TEMPLATE_NAMES[kind];
    // M334: when the caller chose the kind's own plain template, the newer (Utility) one is tried before it.
    const preferred = PREFERRED_TEMPLATES[kind] ?? [];
    const order = chosen === own ? [...preferred, chosen] : [chosen, ...preferred];
    const names = [...order, linked ? own : null].flatMap((name) => (name ? (linked ? [name + LINKED_SUFFIX, name] : [name]) : []));
    for (const name of names) {
      if (!name) continue;
      const first = pickTemplate(await this.templatesOf(kind, false, name).catch(() => []), lang);
      // M287: a Utility-only template that Meta re-classed as Marketing is passed over.
      if (UTILITY_ONLY.has(name.endsWith(LINKED_SUFFIX) ? name.slice(0, -LINKED_SUFFIX.length) : name) && (first?.category ?? '').toUpperCase() !== 'UTILITY') continue;
      // M312: a twin is used only when it really carries the …/go/{{1}} button the sender fills.
      if (first && name.endsWith(LINKED_SUFFIX) && typeof urlButtonValue(first, appLink('inbox')) !== 'string') continue;
      if (first?.status === 'APPROVED') return first;
    }
    return pickTemplate(await this.templatesOf(kind), lang);
  }

  /** Approved or not, the templates of one kind as Meta lists them (cached ten minutes; stale copy when Meta is down). */
  private async templatesOf(kind: WaKind, fresh = false, name: string = TEMPLATE_NAMES[kind]): Promise<WaTemplate[]> {
    const client = this.deps.client;
    if (!client) return [];
    const now = (this.deps.now ?? Date.now)();
    const hit = this.cache.get(name);
    if (!fresh && hit && now - hit.at < TEMPLATE_TTL_MS) return hit.templates;
    try {
      const templates = await client.listTemplates(name);
      this.cache.set(name, { at: now, templates });
      return templates;
    } catch (error) {
      if (hit) return hit.templates;
      throw error;
    }
  }

  /**
   * Dashboard probe: sends one named template (any approved one, e.g. a Marketing template while the club_* ones are in
   * review) to ONE number, to prove the token, the phone id and the delivery webhook end to end. Admin route only; it is
   * billed by Meta like any template message. Never throws.
   */
  async sendProbe(input: { phone: string; template: string; language: string; params: string[] }): Promise<WaResult> {
    const client = this.deps.client;
    const phone = normalizePhone(input.phone);
    if (!this.enabled || !client) return { channel: 'none', error: 'whatsapp_disabled' };
    if (!phone) return { channel: 'none', error: 'no_phone' };
    const sent = await this.sendPlanned({ use: 'whatsapp', template: input.template, language: input.language, params: input.params }, { phone, kind: 'welcome', lang: toLang(input.language), ref: null });
    return sent.messageId ? { channel: 'whatsapp', messageId: sent.messageId } : { channel: 'none', error: sent.error };
  }

  /**
   * M204: files one new template with Meta for review (nothing is sent to anyone). A name + language Meta already
   * holds is left alone, so the local script can be run again after a partial failure. Never throws.
   */
  async createTemplate(input: NewTemplate): Promise<{ name: string; language: string; created: boolean; status: string; category: string | null; error?: string }> {
    const base = { name: input.name, language: input.language };
    const client = this.deps.client;
    if (!client) return { ...base, created: false, status: 'none', category: null, error: 'whatsapp_disabled' };
    try {
      const existing = (await client.listTemplates(input.name)).find((template) => template.language === input.language);
      if (existing) return { ...base, created: false, status: existing.status, category: existing.category ?? null, error: 'already_exists' };
      const made = await client.createTemplate(input);
      this.cache.delete(input.name);
      this.deps.log.info({ template: input.name, language: input.language, status: made.status }, 'whatsapp template filed with Meta');
      return { ...base, created: true, status: made.status, category: made.category };
    } catch (error) {
      const text = error instanceof Error ? error.message : 'error';
      this.deps.log.warn({ template: input.name, language: input.language, err: text }, 'whatsapp template creation failed');
      return { ...base, created: false, status: 'none', category: null, error: text };
    }
  }

  /** Dashboard view: both kinds with their live status and body text. Always asks Meta. */
  async templateOverview(): Promise<{ name: string; language: string; status: string; category: string | null; body: string }[]> {
    const rows: { name: string; language: string; status: string; category: string | null; body: string }[] = [];
    for (const kind of WA_KINDS) {
      // M287: the management message also shows its five typed notices.
      const extra = [...(PREFERRED_TEMPLATES[kind] ?? []), ...(kind === 'admin_message' ? [...Object.values(NOTICE_TEMPLATES), VERIFY_TEMPLATE] : [])].filter((name, index, all): name is string => Boolean(name) && name !== TEMPLATE_NAMES[kind] && all.indexOf(name) === index);
      const listed = [...(await this.templatesOf(kind, true))];
      // M312: each template's linked twin (the «افتح في التطبيق» button) too.
      const twins = UNLINKED_KINDS.has(kind) ? [] : [TEMPLATE_NAMES[kind], ...extra].map((name) => name + LINKED_SUFFIX);
      for (const name of [...extra, ...twins]) listed.push(...(await this.templatesOf(kind, true, name)));
      for (const template of listed) {
        const body = template.components.find((component) => component.type.toUpperCase() === 'BODY')?.text ?? '';
        rows.push({ name: template.name, language: template.language, status: template.status, category: template.category ?? null, body });
      }
    }
    return rows;
  }

  private async deliver(kind: WaKind, input: SendInput, given: TemplateVars): Promise<WaResult> {
    try {
      const lang = toLang(input.lang);
      // M239: the same rule for every template and its e-mail fallback — English texts carry no Arabic-script name.
      const named: TemplateVars = given.name == null ? given : { ...given, name: nameFor(given.name, lang) };
      // M312: the screen the message is about; its button opens it when the linked twin is approved.
      let screen = UNLINKED_KINDS.has(kind) ? null : (input.screen?.trim().replace(/^\/+/, '') || defaultScreen(kind, input.ref, input.template));
      if (!input.screen && kind === 'admin_message' && this.postLink && screen?.startsWith('posts/')) {
        const chosen = await this.postLink(screen.slice('posts/'.length)).catch(() => null);
        if (chosen) screen = chosen;
      }
      const vars: TemplateVars = screen ? { ...named, buttonLink: appLink(screen) } : named;
      const phone = normalizePhone(input.phone);
      const ref = input.ref?.trim() || null;
      if (ref) {
        const earlier = (await this.records()).find((record) => record.kind === kind && record.ref === ref && record.waMessageId && record.status !== 'failed');
        if (earlier) return { channel: 'whatsapp', ...(earlier.waMessageId ? { messageId: earlier.waMessageId } : {}), error: 'already_sent' };
      }

      // M347: Meta answered «not on WhatsApp» for this number inside the last 30 days — a notice or a reminder is not tried again.
      if (this.enabled && phone && SKIP_UNREACHABLE.has(kind) && (await this.notOnWhatsapp())(phone)) {
        return await this.fallback(kind, lang, vars, input.email, 'not_on_whatsapp', phone);
      }

      let template: WaTemplate | null | undefined = null;
      if (this.enabled && phone) {
        try {
          template = await this.pickFor(kind, lang, input.template, Boolean(screen));
        } catch (error) {
          this.deps.log.warn({ err: error, kind }, 'whatsapp template lookup failed');
          template = undefined;
        }
      }
      const plan = planDelivery({ enabled: this.enabled, phone, kind, lang, vars, template });

      let reason: string = plan.use === 'fallback' ? plan.reason : '';
      if (plan.use === 'whatsapp' && phone) {
        const sent = await this.sendPlanned(plan, { phone, kind, lang, ref }, plan.button);
        if (sent.messageId) return { channel: 'whatsapp', messageId: sent.messageId };
        reason = sent.error;
      }
      return await this.fallback(kind, lang, vars, input.email, reason, phone);
    } catch (error) {
      // The contract: a member's flow never fails because of a message.
      this.deps.log.error({ err: error, kind }, 'whatsapp delivery crashed');
      return { channel: 'none', error: 'internal_error' };
    }
  }

  private async sendPlanned(plan: Extract<DeliveryPlan, { use: 'whatsapp' }>, meta: { phone: string; kind: WaKind; lang: WaLang; ref: string | null; attempt?: number }, codeButton?: string): Promise<{ messageId?: string; error: string }> {
    const client = this.deps.client;
    if (!client) return { error: 'whatsapp_disabled' };
    // M251: a kind that is tried again keeps its values (a first name); a code is never stored.
    const again = RETRY_KINDS.has(meta.kind) ? { params: plan.params, attempt: meta.attempt ?? 0, ...(codeButton ? { button: codeButton } : {}) } : {};
    try {
      const messageId = await client.sendTemplate({ to: meta.phone, template: plan.template, language: plan.language, bodyParams: plan.params, ...(codeButton ? { codeButton } : {}) });
      await this.addRecord({ to: meta.phone, kind: meta.kind, template: plan.template, lang: plan.language, waMessageId: messageId, status: 'accepted', error: null, ref: meta.ref, ...again });
      this.deps.log.info({ kind: meta.kind, to: maskPhone(meta.phone), template: plan.template }, 'whatsapp template accepted by Meta');
      return { messageId, error: '' };
    } catch (error) {
      const said = error instanceof Error ? error.message : 'error';
      // Meta's wording does not always carry its number («Business eligibility payment issue»): the number the client
      // read from the answer goes in front, so the reason (and the unpaid-balance alert) never depends on the wording.
      const code = error instanceof WhatsappError && error.code ? String(error.code) : null;
      const text = code && metaCode(said) !== code ? `(#${code}) ${said}`.slice(0, 300) : said;
      this.deps.log.warn({ kind: meta.kind, to: maskPhone(meta.phone), err: text }, 'whatsapp send failed');
      await this.addRecord({ to: meta.phone, kind: meta.kind, template: plan.template, lang: plan.language, waMessageId: null, status: 'failed', error: text, ref: meta.ref, ...again }).catch(() => undefined);
      await this.noteRefusal(refusalOf(text), meta.phone);
      return { error: `meta_error: ${text}` };
    }
  }

  private async fallback(kind: WaKind, lang: WaLang, vars: TemplateVars, email: string | null | undefined, reason: string, phone: string | null): Promise<WaResult> {
    const address = email?.trim();
    const mail = fallbackMail(kind, lang, vars);
    if (!address || !this.deps.mailer || !mail) {
      this.deps.log.info({ kind, to: maskPhone(phone), reason }, 'whatsapp not sent and no e-mail fallback');
      return { channel: 'none', error: reason };
    }
    try {
      const sent = await this.deps.mailer.send({ to: [address], ...mail });
      if (sent) return { channel: 'email', error: reason };
      return { channel: 'none', error: `${reason}; mail_not_configured` };
    } catch (error) {
      this.deps.log.warn({ err: error, kind }, 'whatsapp fallback mail failed');
      return { channel: 'none', error: `${reason}; mail_failed` };
    }
  }

  // ---------- message log (kv) ----------

  private async records(): Promise<WaRecord[]> {
    return (await this.deps.kv.get<{ messages: WaRecord[] }>(WHATSAPP_LOG_KEY))?.messages ?? [];
  }

  private mutate<T>(fn: (records: WaRecord[]) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const records = await this.records();
      const result = fn(records);
      await this.deps.kv.set(WHATSAPP_LOG_KEY, { messages: records.slice(-KEEP_RECORDS) });
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private addRecord(input: Omit<WaRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<WaRecord> {
    const at = new Date((this.deps.now ?? Date.now)()).toISOString();
    const record: WaRecord = { id: randomUUID(), createdAt: at, updatedAt: at, ...input };
    return this.mutate((records) => {
      records.push(record);
      return record;
    });
  }

  /**
   * M343 «أكواد واتساب»: what Meta did with the codes of the last `days` days, counts only (no number leaves here).
   * The log keeps the newest records of every kind, so `logFrom` says how far back it really reaches.
   */
  async codeReport(days: number): Promise<{ logFrom: string | null; codes: { sent: number; delivered: number; read: number; failed: number; waiting: number }; reasons: { reason: Refusal; count: number }[]; countries: { dial: string; sent: number; delivered: number; failed: number }[]; inbound: number }> {
    const records = await this.records();
    const since = (this.deps.now ?? Date.now)() - days * 86_400_000;
    const inWindow = records.filter((record) => Date.parse(record.createdAt) >= since);
    const codes = { sent: 0, delivered: 0, read: 0, failed: 0, waiting: 0 };
    const reasons = new Map<Refusal, number>();
    const countries = new Map<string, { dial: string; sent: number; delivered: number; failed: number }>();
    for (const record of inWindow) {
      if (record.kind !== 'code') continue;
      const dial = dialOf(record.to);
      const country = countries.get(dial) ?? { dial, sent: 0, delivered: 0, failed: 0 };
      countries.set(dial, country);
      codes.sent += 1;
      country.sent += 1;
      if (record.status === 'failed') {
        codes.failed += 1;
        country.failed += 1;
        const reason = refusalOf(record.error);
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      } else if (record.status === 'delivered' || record.status === 'read') {
        codes.delivered += 1;
        country.delivered += 1;
        if (record.status === 'read') codes.read += 1;
      } else {
        codes.waiting += 1;
      }
    }
    return {
      logFrom: records[0]?.createdAt.slice(0, 10) ?? null,
      codes,
      reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
      countries: [...countries.values()].sort((a, b) => b.sent - a.sent).slice(0, 8),
      inbound: inWindow.filter((record) => record.kind === 'inbound').length,
    };
  }

  async recent(limit = 20): Promise<WaRecord[]> {
    return (await this.records()).slice(-limit).reverse();
  }

  /**
   * M251: one pass over the messages Meta refused with its frequency cap (131049). A refusal old enough is sent again
   * with the same template and values; after the last wait the account's e-mail gets the same words. Never throws.
   */
  async retryRefused(): Promise<{ retried: number; mailed: number }> {
    const out = { retried: 0, mailed: 0 };
    if (!this.enabled) return out;
    try {
      const now = (this.deps.now ?? Date.now)();
      const records = await this.records();
      // Only the newest record of one message to one number counts: an earlier try was already answered by a later one.
      const due = records.filter((record) => RETRY_KINDS.has(record.kind) && record.ref && record.template && !record.closed && refusedByMeta(record)
        && !records.some((other) => other !== record && other.kind === record.kind && other.ref === record.ref && other.to === record.to && other.createdAt > record.createdAt));
      // M252: one number, one notice — see RETRY_STALE_MS.
      const newest = new Map<string, WaRecord>();
      const dropped = new Set<string>();
      for (const record of due) {
        const told = records.some((other) => other.kind === record.kind && other.to === record.to && other.status !== 'failed' && other.createdAt > record.createdAt);
        const stale = now - Date.parse(record.updatedAt) > (RETRY_DELAYS_MS[record.attempt ?? 0] ?? 0) + RETRY_STALE_MS;
        const key = `${record.kind}|${record.to}`;
        const held = newest.get(key);
        if (told || stale) dropped.add(record.id);
        else if (!held) newest.set(key, record);
        else if (record.createdAt > held.createdAt) {
          dropped.add(held.id);
          newest.set(key, record);
        } else dropped.add(record.id);
      }
      if (dropped.size) {
        await this.mutate((all) => {
          for (const stored of all) if (dropped.has(stored.id)) stored.closed = true;
        });
      }
      for (const record of newest.values()) {
        const attempt = record.attempt ?? 0;
        const wait = RETRY_DELAYS_MS[attempt];
        if (wait === undefined) {
          const mailed = await this.mailRefused(record);
          await this.mutate((all) => {
            const stored = all.find((entry) => entry.id === record.id);
            if (stored) Object.assign(stored, { closed: true, mailed });
          });
          if (mailed) out.mailed += 1;
          continue;
        }
        if (now - Date.parse(record.updatedAt) < wait || quietHour(now)) continue;
        const lang = toLang(record.lang);
        const params = record.params ?? [lang === 'en' ? 'Member' : 'عضونا'];
        // The try leaves on the template the kind uses today (a refusal of the Marketing one is retried as Utility).
        const current = await this.pickFor(record.kind as WaKind, lang, null, Boolean(record.button)).catch(() => null);
        const using = current?.status === 'APPROVED' ? { template: current.name, language: current.language } : { template: record.template as string, language: record.lang };
        // M312: a linked template needs its button value; the plain one must not get one.
        const button = record.button && using.template.endsWith(LINKED_SUFFIX) ? record.button : undefined;
        const sent = await this.sendPlanned({ use: 'whatsapp', ...using, params }, { phone: record.to, kind: record.kind as WaKind, lang, ref: record.ref, attempt: attempt + 1 }, button);
        if (sent.messageId) out.retried += 1;
      }
      if (out.retried || out.mailed) this.deps.log.info(out, 'whatsapp refused messages tried again');
    } catch (error) {
      this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'whatsapp retry pass failed');
    }
    return out;
  }

  /** M251: the e-mail that stands in for a management-message notice WhatsApp never delivered. */
  private async mailRefused(record: WaRecord): Promise<boolean> {
    try {
      const contactId = accountOfRef(record.ref);
      const address = contactId && this.deps.emailOf ? (await this.deps.emailOf(contactId))?.trim() : '';
      if (!address || !this.deps.mailer) return false;
      const name = record.params?.[0] ?? '';
      const mail = toLang(record.lang) === 'en'
        ? { subject: 'A new message from the Investors Club management', text: `Hello${name ? ` ${name}` : ''},\n\nYou have a new message from the Investors Club management. You can read it in the Inbox in the app.` }
        : { subject: 'رسالة جديدة من إدارة Investors Club', text: `مرحبًا${name ? ` ${name}` : ''}،\n\nوصلتك رسالة جديدة من إدارة Investors Club. يمكنك الاطلاع عليها من بريد الوارد في التطبيق.` };
      return await this.deps.mailer.send({ to: [address], ...mail });
    } catch (error) {
      this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'whatsapp refused message could not be mailed');
      return false;
    }
  }

  /** M251: where one broadcast stands on WhatsApp, one row per number (its newest try), for the dashboard. */
  async deliveryOf(kind: string, ref: string): Promise<WaDelivery> {
    const latest = new Map<string, WaRecord>();
    for (const record of await this.records()) {
      // M269: a reminder is a later ref of the same message (`post:<id>:<account>:r<day>`) — the number keeps ONE row, its newest try.
      if (record.kind === kind && record.ref && (record.ref === ref || record.ref.startsWith(`${ref}:`))) latest.set(record.to, record);
    }
    const out: WaDelivery = { delivered: 0, sent: 0, retrying: 0, failed: 0, rows: [], reached: [] };
    for (const record of latest.values()) {
      const attempt = record.attempt ?? 0;
      const state = record.status === 'delivered' || record.status === 'read' ? 'delivered'
        : record.status !== 'failed' ? 'sent'
          : RETRY_KINDS.has(kind) && refusedByMeta(record) && !record.closed && attempt < RETRY_DELAYS_MS.length ? 'retrying' : 'failed';
      out[state] += 1;
      if (state === 'delivered') out.reached.push({ to: record.to, contactId: accountOfRef(record.ref), at: record.updatedAt });
      else out.rows.push({ to: record.to, contactId: accountOfRef(record.ref), state, error: record.error, reason: state === 'sent' ? null : refusalOf(record.error), attempt, mailed: record.mailed === true, at: record.updatedAt });
    }
    return out;
  }

  /**
   * M342: what the message log says before a send — the numbers whose NEWEST message Meta refused (and why), and
   * whether the newest message of the last day was refused for a reason that stops every message of the account
   * (an unpaid balance, a restricted account). A count for the dashboard: the senders do not read it.
   */
  async standing(now = (this.deps.now ?? Date.now)()): Promise<{ refused: Map<string, Refusal>; hold: Refusal | null }> {
    const newest = new Map<string, WaRecord>();
    let last: WaRecord | null = null;
    for (const record of await this.records()) {
      if (record.kind === 'inbound') continue;
      newest.set(record.to, record);
      last = record;
    }
    const refused = new Map<string, Refusal>();
    for (const [to, record] of newest) if (record.status === 'failed') refused.set(to, refusalOf(record.error));
    const reason = last && last.status === 'failed' && now - Date.parse(last.updatedAt) < 24 * 3_600_000 ? refusalOf(last.error) : null;
    return { refused, hold: reason && ACCOUNT_WIDE.has(reason) ? reason : null };
  }

  // ---------- M347: the numbers not on WhatsApp, and the unpaid-balance incident ----------

  private ledger<T>(work: () => Promise<T>): Promise<T> {
    const run = this.ledgers.then(work);
    this.ledgers = run.catch(() => undefined);
    return run;
  }

  /** The remembered numbers (hashed) still inside the 30 days; older notes are forgotten as they are read. */
  private async unreachable(now: number): Promise<Record<string, string>> {
    const stored = (await this.deps.kv.get<{ phones: Record<string, string> }>(NOT_ON_WHATSAPP_KEY))?.phones ?? {};
    const edge = now - NOT_ON_WHATSAPP_DAYS * 86_400_000;
    return Object.fromEntries(Object.entries(stored).filter(([, at]) => Date.parse(at) > edge));
  }

  /**
   * M347: «did Meta answer, inside the last 30 days, that this number is not on WhatsApp?» — one read answers a whole
   * send or a whole count. `phone` is the dialable form (`normalizePhone`). A ledger that cannot be read skips nobody.
   */
  async notOnWhatsapp(now = (this.deps.now ?? Date.now)()): Promise<(phone: string) => boolean> {
    try {
      const phones = await this.unreachable(now);
      return (phone) => Object.hasOwn(phones, phoneKey(phone));
    } catch {
      return () => false;
    }
  }

  /** What a refusal of Meta's leaves behind: the number is remembered (131026), or the management is told (131042). Never throws. */
  private async noteRefusal(reason: Refusal, phone: string, fresh = true): Promise<void> {
    try {
      const now = (this.deps.now ?? Date.now)();
      if (reason === 'not_on_whatsapp') {
        await this.ledger(async () => {
          const phones = await this.unreachable(now);
          phones[phoneKey(phone)] = new Date(now).toISOString();
          await this.deps.kv.set(NOT_ON_WHATSAPP_KEY, { phones });
        });
      }
      // A late report about a message of another day starts no alert.
      if (reason === 'unpaid_balance' && fresh) await this.balanceRefused(now);
    } catch (error) {
      this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'whatsapp refusal could not be noted');
    }
  }

  /** A message reached the number: it is on WhatsApp after all, and — when it was sent after the last balance refusal — sending is back. Never throws. */
  private async noteDelivered(phone: string, sentAt: string): Promise<void> {
    try {
      const now = (this.deps.now ?? Date.now)();
      await this.ledger(async () => {
        const phones = await this.unreachable(now);
        const key = phoneKey(phone);
        if (Object.hasOwn(phones, key)) {
          delete phones[key];
          await this.deps.kv.set(NOT_ON_WHATSAPP_KEY, { phones });
        }
        const doc = await this.deps.kv.get<BalanceDoc>(BALANCE_KEY);
        if (doc?.lastAt && !doc.recoveredAt && Date.parse(sentAt) > Date.parse(doc.lastAt)) {
          await this.deps.kv.set(BALANCE_KEY, { ...doc, recoveredAt: new Date(now).toISOString(), pushOwed: false } satisfies BalanceDoc);
          this.deps.log.info({ refused: doc.count }, 'whatsapp: a message was delivered after the unpaid-balance refusals — sending is back');
        }
      });
    } catch (error) {
      this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'whatsapp delivery could not be noted');
    }
  }

  private balanceRefused(now: number): Promise<void> {
    return this.ledger(async () => {
      const stamp = new Date(now).toISOString();
      const before = await this.deps.kv.get<BalanceDoc>(BALANCE_KEY);
      // The same incident while its last refusal is recent and nothing was delivered since; otherwise a new one starts.
      const open = before?.lastAt && !before.recoveredAt && now - Date.parse(before.lastAt) < BALANCE_RECENT_MS;
      const doc: BalanceDoc = open && before ? { ...before, lastAt: stamp, count: before.count + 1 } : { firstAt: stamp, lastAt: stamp, count: 1, alertedAt: before?.alertedAt ?? null, recoveredAt: null };
      // One alert per six hours at most, whatever happens in between.
      const due = !doc.alertedAt || now - Date.parse(doc.alertedAt) >= BALANCE_ALERT_EVERY_MS;
      if (due) Object.assign(doc, { alertedAt: stamp, pushOwed: managementNight(now) });
      await this.deps.kv.set(BALANCE_KEY, doc);
      if (!due) return;
      const alert: BalanceAlert = { since: doc.firstAt ?? stamp, lastRefusedAt: stamp, refused: doc.count };
      this.deps.log.warn({ refused: doc.count }, 'whatsapp: Meta refuses the messages for an unpaid balance — the management is told');
      try {
        this.deps.balanceAlert?.mail(alert);
      } catch (error) {
        this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'unpaid-balance mail failed');
      }
      if (!doc.pushOwed) void this.deps.balanceAlert?.push(alert).catch(() => undefined);
    });
  }

  /**
   * M347: an alert of the night still owes the management its app notification; it leaves once the day starts, once —
   * unless sending came back meanwhile or the refusal is no longer recent. The timer in app.ts asks every ten minutes.
   */
  async balanceTick(now = (this.deps.now ?? Date.now)()): Promise<boolean> {
    try {
      if (managementNight(now) || !(await this.deps.kv.get<BalanceDoc>(BALANCE_KEY))?.pushOwed) return false;
      const owed = await this.ledger(async () => {
        const doc = await this.deps.kv.get<BalanceDoc>(BALANCE_KEY);
        if (!doc?.pushOwed) return null;
        await this.deps.kv.set(BALANCE_KEY, { ...doc, pushOwed: false } satisfies BalanceDoc);
        return doc.lastAt && !doc.recoveredAt && now - Date.parse(doc.lastAt) < BALANCE_RECENT_MS ? doc : null;
      });
      if (!owed?.lastAt) return false;
      await this.deps.balanceAlert?.push({ since: owed.firstAt ?? owed.lastAt, lastRefusedAt: owed.lastAt, refused: owed.count });
      return true;
    } catch (error) {
      this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'unpaid-balance notification of the night failed');
      return false;
    }
  }

  /**
   * M347: what the dashboard's notice reads. `refused` while the last refusal is recent and nothing was delivered
   * since; `recovered` for a day after a later message arrived («عاد الإرسال»); `ok` otherwise. Dates and a count only.
   */
  async balanceState(now = (this.deps.now ?? Date.now)()): Promise<BalanceState> {
    const doc = await this.deps.kv.get<BalanceDoc>(BALANCE_KEY);
    const base = { since: doc?.firstAt ?? null, lastRefusedAt: doc?.lastAt ?? null, refused: doc?.count ?? 0, recoveredAt: doc?.recoveredAt ?? null };
    if (doc?.recoveredAt) return { ...base, state: now - Date.parse(doc.recoveredAt) < BALANCE_RECENT_MS ? 'recovered' : 'ok' };
    return { ...base, state: doc?.lastAt && now - Date.parse(doc.lastAt) < BALANCE_RECENT_MS ? 'refused' : 'ok' };
  }

  /**
   * M269 (owner, 2026-11-23: «حد ارسال يومي مرة واحدة بس علي واتس اب… حماية لرقم واتس اب»): the numbers and the
   * accounts this kind was already sent to in the Riyadh day of `now`. Every try counts, a refused one too — the
   * limit protects the number, so it errs on the side of silence.
   */
  async toldToday(kind: string, now = (this.deps.now ?? Date.now)()): Promise<{ phones: Set<string>; accounts: Set<number> }> {
    const today = riyadhDay(now);
    const out = { phones: new Set<string>(), accounts: new Set<number>() };
    for (const record of await this.records()) {
      if (record.kind !== kind || riyadhDay(Date.parse(record.createdAt)) !== today) continue;
      out.phones.add(record.to);
      const account = accountOfRef(record.ref);
      if (account) out.accounts.add(account);
    }
    return out;
  }

  /** Meta's webhook: per-message delivery states and the member's own replies (kept minimal). Never throws. */
  async ingestWebhook(body: unknown): Promise<{ statuses: number; inbound: number }> {
    const counts = { statuses: 0, inbound: 0 };
    try {
      const statuses: { id: string; status: string; error: string | null; to: string }[] = [];
      const inbound: { from: string; text: string }[] = [];
      for (const entry of asArray(asObject(body)?.entry)) {
        for (const change of asArray(asObject(entry)?.changes)) {
          const value = asObject(asObject(change)?.value);
          for (const raw of asArray(value?.statuses)) {
            const item = asObject(raw);
            if (typeof item?.id !== 'string' || typeof item.status !== 'string') continue;
            const first = asObject(asArray(item.errors)[0]);
            const error = first ? `${first.code ?? ''} ${String(first.title ?? first.message ?? '')}`.trim().slice(0, 300) : null;
            statuses.push({ id: item.id, status: item.status, error, to: String(item.recipient_id ?? '') });
          }
          for (const raw of asArray(value?.messages)) {
            const item = asObject(raw);
            if (typeof item?.from !== 'string') continue;
            const text = item.type === 'text' ? String(asObject(item.text)?.body ?? '').slice(0, 200) : `[${String(item.type ?? 'message')}]`;
            inbound.push({ from: item.from, text });
          }
        }
      }
      if (!statuses.length && !inbound.length) return counts;
      const at = new Date((this.deps.now ?? Date.now)()).toISOString();
      const failedCodes: string[] = [];
      // M347: what the reports say about a number (not on WhatsApp / reached) and about the account (unpaid balance), noted after the write.
      const noted: ({ refused: Refusal; to: string; fresh: boolean } | { reached: string; sentAt: string })[] = [];
      await this.mutate((records) => {
        for (const status of statuses) {
          const record = records.find((entry) => entry.waMessageId === status.id);
          if (!record) {
            this.deps.log.info({ status: status.status, to: maskPhone(status.to) }, 'whatsapp status for an unknown message');
            continue;
          }
          if (status.status === 'failed' && record.kind === 'code' && record.status !== 'failed') failedCodes.push(status.id);
          const held = this.heldMail.get(status.id);
          if (held && status.status !== 'sent') {
            this.heldMail.delete(status.id);
            // Delivered or read: the e-mail is not needed. Failed: it goes out now.
            if (status.status === 'failed') held.mail();
          }
          const forward = status.status === 'failed' || (STATUS_ORDER[status.status] ?? -1) > (STATUS_ORDER[record.status] ?? -1);
          // M347: a first failure is read for its reason; a first delivery clears what an older failure left.
          if (status.status === 'failed' && record.status !== 'failed') noted.push({ refused: refusalOf(status.error ?? record.error), to: record.to, fresh: Date.parse(at) - Date.parse(record.createdAt) < BALANCE_RECENT_MS });
          else if (forward && (status.status === 'delivered' || status.status === 'read') && record.status !== 'delivered') noted.push({ reached: record.to, sentAt: record.createdAt });
          if (forward) {
            record.status = status.status;
            record.updatedAt = at;
          }
          if (status.error) record.error = status.error;
          this.deps.log.info({ to: maskPhone(record.to), kind: record.kind, status: status.status, ...(status.error ? { error: status.error } : {}) }, 'whatsapp delivery status');
          counts.statuses += 1;
        }
        for (const item of inbound) {
          records.push({ id: randomUUID(), to: item.from, kind: 'inbound', template: null, lang: '', waMessageId: null, status: 'received', error: item.text, ref: null, createdAt: at, updatedAt: at });
          this.deps.log.info({ from: maskPhone(item.from) }, 'whatsapp inbound message');
          counts.inbound += 1;
        }
      });
      for (const item of noted) {
        if ('reached' in item) await this.noteDelivered(item.reached, item.sentAt);
        else await this.noteRefusal(item.refused, item.to, item.fresh);
      }
      for (const item of inbound) {
        await this.deps.onInbound?.(item.from, item.text).catch((error: unknown) => this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'an incoming message could not be matched to a code step'));
      }
      for (const messageId of failedCodes) {
        await this.deps.onCodeFailed?.(messageId).catch((error: unknown) => this.deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'undelivered code could not be re-sent'));
      }
    } catch (error) {
      this.deps.log.warn({ err: error }, 'whatsapp webhook could not be stored');
    }
    return counts;
  }
}

/** The country code a stored number starts with (the longest one the club's country list knows). */
const DIALS = [...new Set(COUNTRIES.map((country) => country.dial.replace(/\D+/g, '')).filter(Boolean))].sort((a, b) => b.length - a.length);
const dialOf = (phone: string): string => DIALS.find((dial) => phone.startsWith(dial)) ?? '';

const asObject = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The plain e-mail used when WhatsApp cannot carry the message (same facts as the templates). */
export function fallbackMail(kind: WaKind, lang: WaLang, vars: TemplateVars): { subject: string; text: string } | null {
  // M204: the five newer kinds have richer mails of their own, sent by their callers (`orMail`).
  if (NOTICE_KINDS.has(kind)) return null;
  if (kind === 'membership' || kind === 'membership_reminder' || kind === 'event_ticket' || kind === 'visit_update' || kind === 'request_update' || kind === 'invoice' || kind === 'code') return null;
  if (kind === 'welcome') {
    return lang === 'en'
      ? { subject: 'Welcome to Investors Club', text: `Welcome${vars.name ? `, ${vars.name}` : ''}. Your membership is active. Open the app to see what is waiting for you.` }
      : { subject: 'أهلاً بك في Investors Club', text: `أهلاً بك${vars.name ? ` يا ${vars.name}` : ''}. تم تفعيل عضويتك، افتح التطبيق لتتعرف على ما ينتظرك.` };
  }
  // M205: the same words as the two WhatsApp templates. The honorary membership belongs only to official partners in
  // the founding contract («عقد التأسيس») of a Vibes Ventures company, and both messages say so (owner, 2026-11-06).
  if (kind === 'honorary') {
    return lang === 'en'
      ? {
          subject: 'Your Honorary Membership of Investors Club',
          text: `Hello${vars.name ? ` ${vars.name}` : ''},\n\nWe are pleased to inform you that you have been granted Honorary Membership of Investors Club, as an official partner under the articles of association of one of the Vibes Ventures companies.\n\nIt has no end date for as long as your partnership stands, and every club benefit is available to you in the app.`,
        }
      : {
          subject: 'عضويتكم الشرفية في نادي المستثمرين',
          text: `مرحبًا${vars.name ? ` ${vars.name}` : ''}،\n\nيسرّنا إبلاغكم بمنحكم العضوية الشرفية في نادي المستثمرين، بصفتكم شريكًا رسميًا في عقد تأسيس إحدى شركات Vibes Ventures.\n\nعضويتكم سارية دون مدة محددة ما دامت شراكتكم قائمة، وجميع مزايا النادي متاحة لكم في التطبيق.`,
        };
  }
  if (kind === 'honorary_ended') {
    return lang === 'en'
      ? {
          subject: 'Your Honorary Membership of Investors Club has ended',
          text: `Hello${vars.name ? ` ${vars.name}` : ''},\n\nPlease note that Honorary Membership of Investors Club is reserved for official partners under the articles of association of the Vibes Ventures companies, and it has ended on your account as of today.\n\nAny active annual membership you hold is not affected. Thank you for your contribution; the club's administration is glad to answer any question.`,
        }
      : {
          subject: 'انتهاء العضوية الشرفية في نادي المستثمرين',
          text: `مرحبًا${vars.name ? ` ${vars.name}` : ''}،\n\nنفيدكم بأن العضوية الشرفية في نادي المستثمرين مخصّصة للشركاء الرسميين في عقود تأسيس شركات Vibes Ventures، وقد انتهى العمل بها في حسابكم اعتبارًا من اليوم.\n\nلا يؤثر ذلك في أي عضوية سنوية سارية لديكم. نشكر لكم ما قدّمتموه، ويسعد إدارة النادي الرد على أي استفسار.`,
        };
  }
  if (kind === 'affiliate_link') {
    return lang === 'en'
      ? { subject: 'Your Investors Club affiliate code', text: `Your code: ${vars.code ?? '-'}. Your link: ${vars.link ?? '-'}.` }
      : { subject: 'رمزك في برنامج ممثلي نادي المستثمرين', text: `رمزك: ${vars.code ?? '-'}. رابطك: ${vars.link ?? '-'}.` };
  }
  const amount = typeof vars.amount === 'number' ? vars.amount : 0;
  return lang === 'en'
    ? { subject: `Payment receipt — invoice ${vars.invoiceNo ?? ''}`.trim(), text: `We received your payment of ${amount} SAR for ${vars.service ?? 'your order'}. Invoice number: ${vars.invoiceNo ?? '-'}.` }
    : { subject: `إيصال دفع — فاتورة رقم ${vars.invoiceNo ?? ''}`.trim(), text: `استلمنا دفعتك بمبلغ ${amount} ريال لخدمة ${vars.service ?? 'طلبك'}. رقم الفاتورة: ${vars.invoiceNo ?? '-'}.` };
}
