/**
 * Bridge v2 shapes as the server answers them (docs/BRIDGE_V2.md 1.3, 1.4 and 5.1). Hub data keeps the hub's
 * snake_case names; the server's own data is camelCase. Hub times are UTC `Y-m-d H:i:s`, day fields are Riyadh days.
 */
export type SectionError = { code: string; message: string };
export type Listed<T> = { ok: true; total: number; page: number; per_page: number; items: T[] };

export type AccountState = 'unpaid' | 'member' | 'expired' | 'lead';
/** The filters of the members list: the states plus the two roles and «all» (which leaves the leads out). */
/** M337: `member` = «أعضاء مدفوعون» (the annual payers only), `honorary` = «العضوية الشرفية». */
/** `unpaid_expired` (M342): «لم يدفع أبدًا» and «انتهت عضويتهم» held together — the two chips of the row that add up. */
export type AccountFilter = 'all' | 'registered' | 'unpaid' | 'member' | 'honorary' | 'expired' | 'unpaid_expired' | 'admin' | 'publisher' | 'lead';
/** M281 (owner, 2026-11-26): no «بدون فئة» — an account without a category is «محايد». */
export type PersonaFilter = 'all' | 'neutral' | 'entrepreneur' | 'investor' | 'partners';
/** Memberships ending within 7 / 30 days (paid, dated ones only — the same count as the home cards). */
export type EndsFilter = 'all' | '7' | '30';
/** Everything the members list is filtered by; it lives in the address (`#members?persona=investor`) so a reload and Back keep it. */
export type MembersView = { state: AccountFilter; persona: PersonaFilter; wa: WaFilter; ends: EndsFilter; /** M350: absent = «الكل». */ photo?: PhotoFilter };
/** M350 (owner, 2026-12-10): `own` = «رفعوا صورتهم» — the accounts whose own photo is up (never the club's default face). */
export type PhotoFilter = 'all' | 'own';
/** M350: a member's own uploaded photo. `at` = the upload time when it is known for sure; an older upload may only say «not after `notAfter`». */
export type OwnPhoto = { url: string; at: string | null; notAfter: string | null };
/** M210: WhatsApp-proven number or not (hub 2.28.4+). */
export type WaFilter = 'all' | 'yes' | 'no';

export type Account = {
  id: number;
  /** M350: sent beside every row of the members list — his own uploaded photo, null = none. Absent on an older server and outside that list. */
  ownPhoto?: OwnPhoto | null;
  name: string;
  email: string;
  phone: string;
  state: AccountState;
  role: string;
  persona: string;
  job_title: string;
  company: string;
  /** M69: «فرد / شركة» chosen at registration; absent/'' on a pre-2.18.0 hub (treated as فرد). */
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
  /** M205 (hub 2.28.0+): «عضوية شرفية» — no days, no end date; absent on an older hub. */
  /** M210 (hub 2.28.4+): 1 while the current number is the one that received a WhatsApp code; absent on an older hub. */
  phone_verified?: 0 | 1;
  honorary?: 0 | 1;
  honorary_since?: string;
  /** M271 (hub 2.33.0+): «عضوية شركاء النجاح» is running; `member_end` stays the effective end, `partner_end` its own. */
  partner?: 0 | 1;
  partner_since?: string;
  partner_end?: string;
  partner_left?: number | null;
  daily_limit: number;
  daily_left: number | null;
  intent: number;
  intent_label: string;
  has_password: 0 | 1;
};

/** Projects Bank «رصيد» counted in projects, not riyals. */
export type PbBeside = { left: number; used: number; granted: number };
export type PbBalance = PbBeside & { credits: number; period_start: string; unlocked: number[] };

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

export type Ticket = {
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

export type Lead = {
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

export type MemberEvent = {
  id: number;
  contact_id: number;
  kind: string;
  days: number;
  source: string;
  ref: string;
  actor_id: number;
  actor_name: string;
  note: string;
  created_at: string;
};

export type Thread = {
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
export type ThreadFilter = 'all' | 'waiting' | 'human' | 'unread';
export type ThreadMessage = { id: number; role: string; content: string; by: string; page_url: string; at: string };

export type MailStats = { pending: number; sent: number; failed: number };
export type MailItem = { id: number; to_email: string; subject: string; kind: string; status: string; attempts: number; created_at: string; sent_at: string | null };

export type StatsDay = {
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
  tz: string;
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
    members_honorary?: number;
    /** M271: Success Partners memberships running now. */
    members_partner?: number;
    admins: number;
    publishers: number;
    /** M112 (hub 2.19.0): persona counts among the accounts; an older hub sends none. */
    persona_investor?: number;
    persona_entrepreneur?: number;
    persona_neutral?: number;
  };
  today: Omit<StatsDay, 'day'>;
  expiring: { d7: number; d30: number; items: { id: number; name: string; phone: string; email: string; member_end: string; days_left: number }[] };
  series: StatsDay[];
  per_site: { host: string; name: string; conversations: number; messages: number }[];
  mail: MailStats;
  ai: { replies_today: number; members_today: number };
};

/** `count` = payments created that Riyadh day, `paid` and `cents` = paid that day. */
export type PaymentTotals = { count: number; cents: number; paid: number };
export type BridgeSide = { version: string | null; ok: boolean };

/** Never fails as a whole: a part that could not load is null with its entry in `errors`. */
/** One store on the downloads card: null numbers = the store has not answered (never a device count). */
export type StoreDownloads = { configured: boolean; installs: number | null; allTime: number | null; since: string | null; latest: string | null; error?: string; source?: 'console' };

/** M158 + M228: store downloads per store (range and all-time) and, as a separate unit, the signed-in devices. */
export type Downloads = {
  range: number;
  stores: { apple: StoreDownloads; google: StoreDownloads };
  installs: { total: number | null; allTime: number | null; complete: boolean };
  devices: { android: number; ios: number; total: number; accounts: { android: number; ios: number; total: number } };
  series: { day: string; android: number | null; ios: number | null }[];
  snapshotAt: string | null;
};

export type Home = {
  hub: HubStats | null;
  app: {
    payments: { series: ({ day: string } & PaymentTotals)[]; today: PaymentTotals; month: PaymentTotals };
    store: { series: { day: string; purchases: number; renewals: number }[] };
    push: { devices: number };
  };
  pb: { unlocksToday: number | null };
  bridge: { hub: BridgeSide; pb: BridgeSide };
  errors: { hub?: SectionError; pb?: SectionError };
};

/** M116: `interests` = the member's saved interests as ready Arabic labels (the «أخرى» text inlined). */
// M347: `lastActiveAt` = the app's real last activity (the member sheet's source), sent with every row of the list.
export type AccountRow = Account & { pb: PbBeside | null; interests?: string[]; lastActiveAt?: string | null };
export type AccountsResult = Listed<AccountRow> & { counts: Record<string, number>; pbError: SectionError | null };
export type MemberDetail = {
  ok: true;
  account: Account;
  memo: string;
  notes: string;
  sites: string[];
  payments: HubPayment[];
  tickets: Ticket[];
  leads: Lead[];
  events: MemberEvent[];
  pb: PbBalance | null;
  pbError: SectionError | null;
  /** M216: the member's own 30-day deletion request, executed from this sheet. Absent on an older server. */
  deletionRequest?: { requestedAt: string; dueAt: string; reason: string } | null;
  /** M353: the club's ban — the running one, and how many this account had before it. Absent on an older server. */
  ban?: { active: { permanent: boolean; startedAt: string; until: string | null; by: string; note: string } | null; earlier: number };
  /** M116: the member's interests as ready Arabic labels. */
  interests?: string[];
  /** M350: the picture the account wears — `own` = his uploaded photo with its date, else the club's face (`library` = he picked it, `auto` = by his country). Absent on an older server. */
  picture?: { url: string; source: 'photo' | 'library' | 'auto'; own: OwnPhoto | null } | null;
  /** M204: an admin vouched for this account's number (it signs in without the WhatsApp code). Absent on an older server. */
  phoneWaiver?: { by: string; at: string } | null;
  /** M336: the latest request of the member's live sessions (noted at most hourly). Absent on an older server. */
  lastActiveAt?: string | null;
  /** M275: the Projects Bank project a running Success Partner is tied to; null while he has none. */
  partnerProject?: ProjectRef | null;
};
export type ThreadDetail = { ok: true; account: Account; messages: ThreadMessage[]; has_more: boolean };

/** A service paid inside the app through Paymob (the server's own record, camelCase). */
export type AppPayment = {
  id: string;
  serviceKey: string;
  serviceTitle: string;
  /** The request's rows; M359: the row `option` names the priced choice the member picked (Pitch Deck: one language, or Arabic + English). */
  answers?: { key: string; label: string; value: string }[];
  amount: number;
  currency: string;
  memberPrice: boolean;
  status: 'created' | 'paid' | 'failed';
  provider: 'paymob' | 'moyasar' | 'mock' | 'code' | 'hub';
  transactionId: string | null;
  failureReason: string | null;
  createdAt: string;
  paidAt: string | null;
  failedAt: string | null;
  contactId: number;
  name: string;
  email: string;
  phone: string;
  orderId: string;
};

/** A store (Apple / Google) membership event as RevenueCat reported it. It carries no amount. */
export type StorePurchase = {
  id: string;
  type: string;
  contactId: number | null;
  productId: string;
  store: string;
  environment: string;
  purchasedAt: string | null;
  expiresAt: string | null;
  transactionId: string | null;
  days: number;
  receivedAt: string;
  activation: 'activated' | 'pending' | 'ignored' | 'skipped' | 'duplicate';
  reason: string | null;
  /** M286: the member's name from the hub (empty when it cannot be read), an Arabic note in place of the raw reason, sandbox or TEST traffic. */
  name: string;
  note: string | null;
  test: boolean;
};

/** «نصوص التطبيق» (mirrors server/src/appStrings/service.ts). */
export type WordingLang = 'ar' | 'en';
export type WordingEdit = { value: string; by: string; at: string };
export type WordingItem = { key: string; group: string; ar: string; en: string; arEdit: WordingEdit | null; enEdit: WordingEdit | null; placeholders: string[] };
export type WordingList = { groups: { key: string; label: string; count: number }[]; items: WordingItem[]; edited: Record<WordingLang, number> };

/** «محتوى التطبيق» (mirrors server/src/content/admin.ts): one text of one content block, in both languages. */
export type ContentItem = { block: string; path: string; ar: string; en: string; arEdit: WordingEdit | null; enEdit: WordingEdit | null };
export type ContentList = { blocks: { key: string; label: string; count: number }[]; items: ContentItem[]; edited: Record<WordingLang, number> };

/** M33 «الإحصائيات» (mirrors server/src/analytics): one Riyadh day of usage, and the club by category. */
export type AnalyticsEvents = { advisorMessages: number; pbUnlocks: number; newsReads: number; appOpens?: number };
/** M285: unique people over rolling windows ending today (a person counts once in a window). */
export type ActiveUsers = { today: number; week: number; prevWeek: number; month: number; prevMonth: number; period: number; /** M323: the 30-day figure split (absent on an older server). */ monthAccounts?: number; monthGuests?: number };
export type WindowSums = { week: number; prevWeek: number; month: number; prevMonth: number };
export type AnalyticsDay = { day: string; visitors: number; views: number; screens: Record<string, number>; events: AnalyticsEvents };
/** `partners` (M275) counts the Success Partners beside their categories; absent on an older server. */
export type Personas = { neutral: number; entrepreneur: number; investor: number; total: number; partners?: number };
/** M284 «خريطة الأعضاء» (mirrors server/src/dashboard/countries.ts): accounts by the country of their phone. */
export type CountryCount = { code: string; name: string; nameEn: string; flag: string; dial: string; total: number; members: number };
export type CountriesResult = { items: CountryCount[]; noPhone: number; unknown: number; total: number };
/** M284b: one country's accounts (`none` = without a phone), newest first. */
export type CountryAccounts = { code: string; items: AccountRow[] };
export type AnalyticsResult = {
  days: AnalyticsDay[];
  /** M285 (absent on an older server). */
  active?: ActiveUsers;
  views?: WindowSums;
  opens?: WindowSums;
  /** M285: every registered account by category; `personas` stays the paying members. */
  accounts?: Personas | null;
  personas: Personas | null;
  /** Projects Bank unlocks bucketed by day, from the bridge's own rows; null when the bridge is off. */
  pbDays: Record<string, number> | null;
  errors: { personas?: { code: string; message: string }; pb?: { code: string; message: string } };
};

/** M33 «القيم والأسعار» (mirrors server/src/content/values.ts). */
export type ValueKind = 'number' | 'url' | 'phone' | 'switch' | 'youtube';
export type ContentValue = { block: string; path: string; kind: ValueKind; value: number | string | boolean; seedValue: number | string | boolean | null; edit: { by: string; at: string } | null; /** M351: only on a video value — its English version, '' = the Arabic video is shown to English readers. */ en?: string };
export type ContentValues = { blocks: { key: string; label: string; count: number }[]; items: ContentValue[]; edited: number };

/** M34 «الأخبار» (mirrors server/src/news): one source with its last-poll health. */
export type NewsSourceStatus = { id: string; name: string; ok: boolean; count: number; stored: number; failed: number; error: string | null; at: string | null };
export type NewsSourceRow = {
  id: string;
  name: string;
  url: string;
  tier: 'official' | 'saudi' | 'global';
  tierLabel: string;
  lang: 'ar' | 'en';
  enabled: boolean;
  hint: string | null;
  saudiOnly?: boolean;
  status: NewsSourceStatus | null;
};
export type NewsSourcesResult = { sources: NewsSourceRow[]; updatedAt: string | null; lastError: string | null; running: boolean; visibleByLang: { ar: number; en: number }; classifier: string };

/** M275: a Projects Bank project as the dashboard names it: number, title and its public page in the bank. */
export type ProjectRef = { id: number; number: string | null; title: string; url?: string | null };
export type ProjectChoice = ProjectRef & { holder: { contactId: number; name: string } | null };
export type SuccessPartners = {
  partners: { contactId: number; name: string; phone: string; since: string; end: string; left: number | null; project: ProjectRef | null }[];
  projects: ProjectChoice[];
};

export type AuditAction = 'grant' | 'role' | 'pb_grant' | 'reply' | 'honorary' | 'partner' | 'partner_project' | 'delete' | 'persona' | 'ban';
export type AuditEntry = {
  id: string;
  at: string;
  actor: { id: number; name: string; email: string };
  action: AuditAction;
  contactId: number;
  params: Record<string, unknown>;
  note: string;
  result: 'ok' | 'error';
  error: string | null;
  requestId: string | null;
};

export type GrantAction = 'activate' | 'extend' | 'revoke';
/** Every write carries `confirm: true` and a per-tap `requestId`, so a double tap changes nothing twice. */
export type WriteMeta = { note: string; requestId: string };
