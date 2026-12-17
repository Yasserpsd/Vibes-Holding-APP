/**
 * Shapes returned by the vcmem.com hub (Vibes AI Assistant plugin, site-facing API
 * `POST /wp-json/vibes-ai/v1/hub/{op}` with header X-VAI-Site-Key). See docs/HUB_BRIDGE.md.
 */

/** `public_contact()` in the plugin: the account as the hub exposes it to tenant sites. */
export type HubContact = {
  id: number;
  /** Hub 2.28.2 (M206): who invited this account, 0 = nobody; absent on an older hub. */
  referred_by?: number;
  name: string;
  email: string;
  phone: string;
  stage: number;
  is_member: 0 | 1;
  member_left: number | null;
  member_days: number;
  member_end: string;
  member_expired: 0 | 1;
  daily_limit: number;
  daily_left: number | null;
  has_account: 0 | 1;
  verified: 0 | 1;
  role: string;
  is_admin: 0 | 1;
  job_title: string;
  persona: string;
  website: string;
  social: string;
  avatar: string;
  company: string;
  /** M69 (plugin 2.18.0): «فرد / شركة» chosen at registration; '' on pre-2.18.0 contacts (treated as individual). */
  member_type: 'individual' | 'company' | '';
  /** M147 (hub 2.21.3+): the stored interests labels («العقار، التقنية»); undefined on older hubs. */
  interests?: string;
  /** M156 (hub 2.26.0+): the real address of an Apple-relay account ('' until given); undefined on older hubs. */
  contact_email?: string;
  /** M203 (hub 2.27.0+): 1 while the current number is the one that received a WhatsApp code; undefined on older hubs. */
  phone_verified?: 0 | 1;
  /** M156 (hub 2.26.0+): the member's stored language ('ar' | 'en' | ''); undefined on older hubs. */
  lang?: string;
  /**
   * M205 (hub 2.28.0+): 1 = «عضوية شرفية», given and taken back by an admin only. It overrides the paid clock: the hub
   * answers is_member 1, member_left null and member_end '' while it is on. undefined on older hubs.
   */
  honorary?: 0 | 1;
  /** M205: the Riyadh day the honorary membership was given ('' when none). */
  honorary_since?: string;
  /** M271 (hub 2.33.0+): «عضوية شركاء النجاح» is running. is_member / member_end stay the effective ones; these four are its own period. */
  partner?: 0 | 1;
  partner_since?: string;
  partner_end?: string;
  partner_left?: number | null;
  city: string;
  bio: string;
  pending_pay: 0 | 1;
};

/** One row of the hub's `messages` table as `poll` / `history` return it (`history_rows()` / `op_poll()`). */
export type HubMessage = {
  id: number;
  /** user = the member, assistant = the AI, human = a staff reply from the hub console, system = hub notice. */
  role: string;
  content: string;
  /** Reply widgets chosen by the workflow (`expand_actions()`): quick_replies, link, open_page, card, video, prefill_form… */
  actions: unknown[];
  image?: string;
  audio?: string;
  /** M151 (hub 2.23.0): a PDF sent with the message. */
  file?: { url?: string; name?: string; size?: number };
  by?: string;
  at: string;
};

/** `gate_payload()`: why the hub refused to answer (membership, daily limit, rate, site cap, contact). */
export type HubGate = {
  type: string;
  text?: string;
  card?: unknown;
  mgmt?: string;
  needs_account?: 0 | 1;
  saudi?: 0 | 1;
  days?: number;
};

export type HubOp =
  | 'ping'
  | 'config'
  | 'register'
  | 'resend_code'
  | 'verify'
  | 'login'
  // Plugin 2.8.0 (M46): server-verified Google/Apple sign-in — find-or-create the contact by the verified e-mail.
  | 'social_login'
  | 'phone_check'
  // Plugin 2.31.0 (M259): sign-in by a WhatsApp code the app server sent and checked; `check: 1` only asks.
  | 'phone_login'
  // Plugin 2.36.0 (M365-2): passkeys. The hub keeps the public keys; `passkey_login` with `check: 1` hands one to verify.
  | 'passkey_add'
  | 'passkey_list'
  | 'passkey_remove'
  | 'passkey_login'
  | 'logout'
  | 'account'
  | 'profile'
  | 'reset_request'
  | 'reset_confirm'
  | 'delete_account'
  | 'activate_member'
  // Site-facing since 2.7.x («for other plugins on satellite sites»): membership state by phone/e-mail (M44 payment links).
  | 'member_status'
  | 'message'
  | 'poll'
  | 'history'
  // Bridge v2 (plugin 2.7.0, docs/BRIDGE_V2.md 1.3): privileged ops, only for the hub's trusted site.
  | 'admin_stats'
  | 'admin_accounts'
  | 'admin_member'
  | 'admin_payments'
  | 'admin_tickets'
  | 'admin_leads'
  | 'admin_threads'
  | 'admin_thread'
  | 'admin_reply'
  | 'admin_mail'
  | 'admin_grant'
  | 'admin_set_role'
  | 'admin_delete'
  | 'changes'
  | 'publish'
  | 'send_mail'
  // M132a (plugin 2.21.0): one recorded site payment by id, so a site payment gets the app's numbered invoice.
  | 'payment_get'
  | 'feed';

export type HubBody = Record<string, unknown>;

/** M365-2 (plugin 2.36.0): one passkey of an account as the hub lists it. Times are UTC `Y-m-d H:i:s`, '' = never used. */
export type HubPasskey = { id: number; cred_id: string; platform: string; label: string; transports: string; backed_up: 0 | 1; created_at: string; last_used_at: string };

/** Successful hub answers always carry ok:true; the other fields depend on the op. */
export type HubResponse = {
  ok: true;
  pending?: boolean;
  already?: boolean;
  mail_sent?: 0 | 1;
  /** Plugin 2.29.0 (M211): `register` opened the account on the proven number. */
  proven?: 1;
  /** Plugin 2.29.0 (M211) `phone_check`: an active account owns this number. */
  taken?: 0 | 1;
  /** `phone_login` with `check: 1` (M259): this number may sign in by code; whose account, and its language. */
  eligible?: 0 | 1;
  /** `phone_check` since plugin 2.34.0 (M272): a proven sign-up may arrive without an e-mail. */
  email_optional?: 0 | 1;
  contact_id?: number;
  lang?: string;
  /** `passkey_login` with `check: 1` (M365-2, plugin 2.36.0): the stored public key (base64url COSE) and its counter. */
  public_key?: string;
  counter?: number;
  /** `passkey_add` / `passkey_list` / `passkey_remove`: the account's own passkeys, without their public keys. */
  passkeys?: HubPasskey[];
  removed?: number;
  /** `register` since plugin 2.7.2: the invite code's owner as the hub resolved and stored him (M32); 0 = no referral. */
  referred_by?: number;
  referred_name?: string;
  /** `social_login` (M157): 1 when the hub just created the account (first sign-in with Google/Apple). */
  created?: 0 | 1 | boolean | string;
  /** `member_status` (M44): whether a contact matched the phone/e-mail. */
  found?: boolean;
  /** `member_status`: where the match came from — 'members_list' is a name on the paid-members list with no contact row (M242 reads it). */
  source?: string;
  sent?: boolean;
  /** `reset_request` since plugin 2.26.3 (M197): the inbox the code went to, masked, and the Apple/Google sign-up. */
  sent_to?: string;
  /** `reset_request` since plugin 2.27.0 (M203): 'whatsapp' or 'mail'. */
  sent_via?: string;
  /** `profile` with dry_run since plugin 2.27.0 (M203): the number as the hub would store it. */
  phone_norm?: string;
  phone_local?: string;
  provider?: string;
  text?: string;
  contact?: HubContact | null;
  /** `config`: `widget_config()` — bot name, welcome text, menu, membership card, link library… */
  config?: Record<string, unknown>;
  /** `message` */
  message_id?: number;
  waiting?: boolean;
  gated?: boolean;
  gate?: HubGate;
  human?: boolean;
  image_url?: string;
  audio_url?: string;
  /** M151 (hub 2.23.0): where the PDF was stored. */
  file_url?: string;
  transcript?: string;
  /** `poll` / `history` */
  messages?: HubMessage[];
  timeout?: boolean;
  cfg_rev?: number;
};

/** Bridge v2 shapes (docs/BRIDGE_V2.md 1.3 and 1.4). Times are UTC `Y-m-d H:i:s`; day fields are Riyadh days. */
export type HubAccountState = 'pending' | 'unpaid' | 'member' | 'expired' | 'lead';

export type HubAccount = {
  id: number;
  name: string;
  email: string;
  phone: string;
  state: HubAccountState;
  role: string;
  persona: string;
  job_title: string;
  company: string;
  /** M69: absent on a pre-2.18.0 hub. */
  member_type?: 'individual' | 'company' | '';
  city: string;
  created_at: string;
  verified_at: string | null;
  last_at: string | null;
  last_login_at: string | null;
  site: string;
  msg_count: number;
  is_member: 0 | 1;
  member_left: number | null;
  member_days: number;
  member_end: string;
  never_expires: 0 | 1;
  /** M205 (hub 2.28.0+): see HubContact; an honorary account also answers never_expires 1. */
  /** M210 (hub 2.28.4+): 1 while the current number is the one that received a WhatsApp code; absent on an older hub. */
  phone_verified?: 0 | 1;
  honorary?: 0 | 1;
  honorary_since?: string;
  /** M271 (hub 2.33.0+): «عضوية شركاء النجاح» is running. is_member / member_end stay the effective ones; these four are its own period. */
  partner?: 0 | 1;
  partner_since?: string;
  partner_end?: string;
  partner_left?: number | null;
  daily_limit: number;
  daily_left: number | null;
  intent: number;
  intent_label: string;
  has_password: 0 | 1;
  /** Plugin 2.7.2 (M32): the contact whose invite code this account registered with; 0 or absent = none. */
  referred_by?: number;
};

export type HubPayment = {
  id: number;
  txn_id: string;
  order_id: string;
  amount_cents: number;
  currency: string;
  success: 0 | 1;
  action: string;
  name: string;
  phone: string;
  email: string;
  contact_id: number;
  note: string;
  created_at: string;
};

export type HubTicket = {
  id: number;
  ref: string;
  contact_id: number;
  name: string;
  phone: string;
  email: string;
  event_title: string;
  event_date: string;
  event_place: string;
  source: string;
  checked_in: 0 | 1;
  created_at: string;
};

export type HubLead = {
  id: number;
  contact_id: number;
  name: string;
  phone: string;
  site: string;
  ltype: string;
  reason: string;
  company: string;
  notes: string;
  status: string;
  intent: number;
  intent_label: string;
  created_at: string;
};

export type HubEventKind = 'registered' | 'verified' | 'activated' | 'renewed' | 'revoked' | 'role' | 'deleted' | 'honorary' | 'honorary_revoked' | 'partner' | 'partner_revoked';

/** `admin_grant` actions; the honorary pair exists since hub 2.28.0 (M205), the partner pair since 2.33.0 (M271); neither takes days. */
export type HubGrantAction = 'activate' | 'extend' | 'revoke' | 'honorary' | 'honorary_revoke' | 'partner' | 'partner_revoke';

export type HubEvent = {
  id: number;
  contact_id: number;
  kind: HubEventKind;
  days: number;
  source: string;
  ref: string;
  actor_id: number;
  actor_name: string;
  note: string;
  created_at: string;
};

export type HubThread = {
  contact_id: number;
  name: string;
  phone: string;
  site: string;
  last_text: string;
  last_role: string;
  last_at: string;
  unread: number;
  waiting: 0 | 1;
  human: 0 | 1;
  is_member: 0 | 1;
  intent: number;
  intent_label: string;
};

export type HubThreadMessage = { id: number; role: string; content: string; by: string; page_url: string; at: string };

export type HubMailStats = { pending: number; sent: number; failed: number };
export type HubMailItem = { id: number; to_email: string; subject: string; kind: string; status: string; attempts: number; created_at: string; sent_at: string | null };

export type HubStatsDay = {
  day: string;
  signups: number;
  verified: number;
  activations: number;
  renewals: number;
  payments_count: number;
  payments_cents: number;
  conversations: number;
  messages: number;
  leads: number;
};

export type HubStats = {
  ok: true;
  generated_at: string;
  tz: 'Asia/Riyadh';
  days: number;
  totals: {
    contacts: number;
    leads: number;
    accounts: number;
    pending_email: number;
    unpaid: number;
    members_active: number;
    members_expired: number;
    members_no_expiry: number;
    /** M205 (hub 2.28.0+): honorary members, counted inside members_active and members_no_expiry too. */
    members_honorary?: number;
    /** M271 (hub 2.33.0+): Success Partners memberships running now, counted inside members_active too. */
    members_partner?: number;
    admins: number;
    publishers: number;
    /** M112 (hub 2.19.0): persona counts among the accounts; an older hub sends none. */
    persona_investor?: number;
    persona_entrepreneur?: number;
    persona_neutral?: number;
  };
  today: Omit<HubStatsDay, 'day'>;
  expiring: { d7: number; d30: number; items: { id: number; name: string; phone: string; email: string; member_end: string; days_left: number }[] };
  series: HubStatsDay[];
  per_site: { host: string; name: string; conversations: number; messages: number }[];
  mail: HubMailStats;
  ai: { replies_today: number; members_today: number };
};

export type HubChange = { id: number; host: string; site: string; url: string; title: string; kind: string; excerpt: string; updated_at: string };
export type HubFeedEvent = { date: string; place: string; online_url: string };
export type HubFeedItem = { key: string; kind: 'post' | 'event'; title: string; excerpt: string; url: string; image: string; event: HubFeedEvent | null; at: string };

type Listed<T> = { ok: true; total: number; page: number; per_page: number; items: T[] };

/** What every bridge v2 op answers, by op. `hubCall()` types the generic `call()` with it. */
export type HubResults = {
  ping: { ok: true; hub?: string; site?: string; time?: string; version?: string };
  admin_stats: HubStats;
  admin_accounts: Listed<HubAccount> & { counts: Record<string, number> };
  admin_member: { ok: true; account: HubAccount; memo: string; notes: string; sites: string[]; payments: HubPayment[]; tickets: HubTicket[]; leads: HubLead[]; events: HubEvent[] };
  admin_payments: Listed<HubPayment> & { sum_cents_ok: number };
  admin_tickets: Listed<HubTicket>;
  admin_leads: Listed<HubLead>;
  admin_threads: Listed<HubThread>;
  admin_thread: { ok: true; account: HubAccount; messages: HubThreadMessage[]; has_more: boolean };
  admin_reply: { ok: true; message_id: number };
  admin_mail: { ok: true; stats: HubMailStats; items: HubMailItem[] };
  /** M112: the hub sends a mail on the app's behalf (wp_mail there — HTTPS, no SMTP ports). */
  send_mail: { ok: true; sent: boolean; to: number };
  payment_get: { ok: true; payment: HubPayment & { lang?: string } };
  admin_grant: { ok: true; contact: HubContact; event: HubEvent };
  admin_set_role: { ok: true; contact: HubContact };
  /** M216 (hub 2.30.0): `email` + `lang` are read before the wipe, for the notice to the member; absent when `already`. */
  admin_delete: { ok: true; already: boolean; email?: string; lang?: string };
  activate_member: { ok: true; contact: HubContact; already: boolean };
  member_status: { ok: true; found?: boolean; is_member?: 0 | 1; source?: string; contact?: HubContact | null };
  changes: { ok: true; cursor: number; items: HubChange[] };
  publish: { ok: true; id: number };
  feed: { ok: true; items: HubFeedItem[] };
};

/** A hub error keeps the plugin's code and Arabic message so the app can show them as they are. */
export class HubError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'HubError';
  }
}

/** M151: a per-call override (a PDF upload needs longer than the 30 s default). */
export type HubCallOptions = { timeoutMs?: number };

export interface HubClient {
  readonly mode: 'live' | 'mock';
  call(op: HubOp, body: HubBody, options?: HubCallOptions): Promise<HubResponse>;
}

/** `call()` with the answer typed by op (bridge v2 ops answer fields the generic `HubResponse` does not list). */
export async function hubCall<K extends keyof HubResults>(hub: HubClient, op: K, body: HubBody): Promise<HubResults[K]> {
  return (await hub.call(op, body)) as unknown as HubResults[K];
}
