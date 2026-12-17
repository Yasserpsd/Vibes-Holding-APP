import type { AccountFilter, AccountsResult, EndsFilter, Personas, PersonaFilter, WaFilter, AnalyticsResult, AppPayment, AuditEntry, ContentList, CountriesResult, CountryAccounts, ContentValues, Downloads, GrantAction, Home, HubPayment, Lead, Listed, MailItem, MailStats, MemberDetail, NewsSourceRow, NewsSourcesResult, StorePurchase, SuccessPartners, Thread, ThreadDetail, ThreadFilter, Ticket, WordingEdit, WordingLang, WordingList, WriteMeta } from './types';
import type { JourneyConfig, JourneyReport } from './journeyTypes';

// Public value: the TEST API. A production dashboard gets its URL from VITE_API_URL at build time.
const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? 'https://api-test.vibesholdingsa.com';
const TOKEN_KEY = 'club-admin-token';

export type Me = { id: number; name: string; email: string; isAdmin: boolean; isModerator: boolean };
export type LoginResult =
  | { pending: true; pendingToken: string; email: string; mailSent: boolean; text: string }
  | { pending: false; otp?: undefined; token: string; me: Me };
/** The password was right and the server e-mailed a short-lived code: the session starts after it (M18). */
export type OtpStep = { pending: false; otp: true; challengeToken: string; email: string; seconds: number; resendAfter: number };
/** M140: the account has an authenticator app; the session starts after its code (or a backup code). */
export type TotpStep = { pending: false; totp: true; stepToken: string; seconds: number };
/** M140: a dashboard account without an authenticator yet links one before its first session. */
export type TotpSetupStep = { pending: false; totpSetup: true; setupToken: string; secret: string; uri: string; seconds: number };
export type AdminLoginResult = LoginResult | OtpStep | TotpStep | TotpSetupStep;
export type TotpStatus = { enabled: boolean; enabledAt: string | null; backupLeft: number };
export type TotpSetup = { setupToken: string; secret: string; uri: string; seconds: number };

export type PostLink = { label: string; url: string };
/** An uploaded video: both values are `url`s the uploads endpoint returned. */
export type PostVideo = { url: string; poster: string | null };
/** M351: as stored — the video link is a YouTube id. */
export type PostEnglishMedia = { cover: string | null; square: string | null; youtubeId: string | null; video: PostVideo | null };
/** M243: one member who opened a management message. */
/** M274: one account of a message's audience — did he open it, and what he chose in its poll. */
export type PostFollowRow = { contactId: number; name: string; persona: string; opened: { first: string; last: string; count: number } | null; vote: string | null };
export type PostFollow = { rows: PostFollowRow[]; options: { id: string; label: string }[]; complete: boolean };
export type PostOpen = { contactId: number; name: string; persona: string; first: string; last: string; count: number };

/** M251: where a message's WhatsApp notice stands; `rows` lists only the numbers it has not reached yet. */
export type PostWhatsappRow = { to: string; contactId: number | null; state: 'sent' | 'retrying' | 'failed'; /** M342: why it did not arrive, as a name the dashboard words — never Meta's own answer. */ reason?: string | null; attempt: number; mailed: boolean; at: string; name?: string | null };
/** M269: `reached` = who the WhatsApp notice was delivered to, by name. */
export type PostWhatsapp = { delivered: number; sent: number; retrying: number; failed: number; rows: PostWhatsappRow[]; reached?: { to: string; contactId: number | null; at: string; name?: string | null }[]; /** M342: accounts of the audience WhatsApp was never asked to reach, each with its reason. */ missed?: { contactId: number; name: string | null; reason: string }[] };
/** M342: before a send or a reminder — how many accounts each channel really reaches now, and why it misses the others. Read, never typed. */
export type ReachSkip = { reason: string; count: number };
export type PostChannels = {
  audience: number | null;
  inbox: { reach: number | null; opened: number | null };
  whatsapp: { state: 'ready' | 'off' | 'night' | 'morning'; send: number | null; skipped: ReachSkip[]; doubtful: number; hold: string | null };
  push: { accounts: number; devices: number; skipped: ReachSkip[] };
  email: { fallback: number; none: number } | null;
};
/** M342: the members page's chips, counted for the selection held now (one answer for the four rows). */
export type AccountFacets = { total: number; state: Record<string, number>; persona: Record<string, number>; ends: Record<string, number>; wa: { yes: number; no: number } | null; /** M350: «رفعوا صورتهم» under the other rows' choices; absent on an older server. */ photo?: { own: number } };

export type Post = {
  id: string;
  title: string;
  body: string;
  links: PostLink[];
  /** M278: the cover members see; absent on older posts, whose first image stood in for it. */
  cover?: string | null;
  /** M349: the 1:1 picture of the app's list tile; absent or null = the app crops the cover. */
  square?: string | null;
  images: string[];
  youtubeId: string | null;
  /** Posts older than uploads have no `video` key at all: read a missing key as null. */
  video?: PostVideo | null;
  status: 'draft' | 'published';
  pinned: boolean;
  author: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  notifiedAt: string | null;
  /** M293: an unpublished message waiting for its time; `missed` = the time passed and nothing was published or sent. */
  schedule?: PostSchedule | null;
  /** M293: published on its schedule, but its WhatsApp notice could not start. */
  whatsappSkipped?: boolean;
  /** M347: first published at night (Riyadh) — its WhatsApp notice waits for 08:00; `missed` = it could not leave then. */
  whatsappHeld?: { at: string; state: 'waiting' | 'missed' } | null;
  /** M296: the newest WhatsApp reminder of a message for the accounts whose number is unproven, with its figures. */
  unverifiedRun?: PostUnverifiedRun;
  /** Posts stored before bridge v2 have neither key: they are plain posts. */
  kind?: PostKind;
  event?: PostEvent | null;
  /** M29: posts stored before it have no key and are for everyone. */
  audience?: PostAudience;
  /** M287: what the WhatsApp notice says this is; absent = by the kind (an event invites, the rest is a message). */
  notice?: PostNotice | null;
  /** M312: the app screen the WhatsApp notice's button opens; absent = the message itself. */
  linkTo?: string | null;
  /** M31: the poll behind a `kind: 'poll'` post, and its live counts as the admin list attaches them. */
  poll?: PostPoll | null;
  pollResults?: PollResults | null;
  /** M243: how many members opened the message in the app (signed-in members only, since M243). */
  opened?: number;
  /** M232: a popup's last day (a day or an exact time); null = until it is unpublished. */
  popup?: { until: string | null } | null;
  /** How the last hand-over to the hub went: the websites and the assistant hear a post through it. */
  hubSync?: PostHubSync;
  /** M43: the post's English — AI once, the owner's edit wins (`enAuto: false`). */
  en?: { title: string; body: string; place: string | null } | null;
  enAuto?: boolean;
  /** M351: the English reader's own cover, square picture and video; absent, null or an empty part = the Arabic one is shown. */
  enMedia?: PostEnglishMedia | null;
};
export type PostKind = 'post' | 'event' | 'poll' | 'popup';
/** M293: `at` is an exact moment (UTC as stored; the composer sends Riyadh time with `+03:00`); the notices that go out with it. */
/** M347: `refused` while the last unpaid-balance refusal is recent, `recovered` for a day after a later message is delivered. */
export type WhatsappBalance = { state: 'ok' | 'refused' | 'recovered'; since: string | null; lastRefusedAt: string | null; refused: number; recoveredAt: string | null };
export type PostSchedule = { at: string; push: boolean; whatsapp: boolean; state: 'pending' | 'missed'; reason?: 'late' | 'night' };
export type PostNotice = 'message' | 'meetup' | 'event' | 'opportunity' | 'update';
/** `date` is a day (`2026-10-05`) or an exact time (`2026-10-05T19:30:00+03:00`). */
export type PostEvent = { date: string; place: string; onlineUrl: string | null };
/** M31: a poll's stored shape, its editor input (existing options keep their id so votes survive), and its counts. */
export type PostPoll = { options: { id: string; label: string }[]; closesAt: string | null; resultsVisible: boolean };
export type PostPollInput = { options: { id?: string; label: string }[]; closesAt: string | null; resultsVisible: boolean };
export type PollResults = { options: { id: string; label: string; votes: number | null; percent?: number | null }[]; closesAt: string | null; closed: boolean; resultsVisible: boolean; totalVotes: number | null; myVote: string | null };
/** M29: everyone, one persona, or one member («رسالة Admin»). `name` is only the shown label. */
export type PostPersona = 'neutral' | 'entrepreneur' | 'investor';
/** M273: «مدفوع» = the annual membership is active now; `unpaid` = never paid or expired. Alone, or narrowing one category. M342: `never` and `expired` are its two halves, each an audience of its own. */
export type PostPaid = 'paid' | 'unpaid' | 'never' | 'expired';
export type PostReach = { /** M342 */ channels?: PostChannels | null; members: number | null; devices: number; /** M296: only for the «غير الموثّقين» audience; null when the registry cannot be read now. */ unverified?: PostUnverifiedCount | null };
/** M296: who a WhatsApp reminder for the unproven numbers would reach this minute — figures to read, never to type. */
export type PostUnverifiedCount = { accounts: number; ready: number; held: number; unreachable: number; days: number; night: boolean; whatsapp: boolean };
export type PostUnverifiedRun = { at: string; state: 'running' | 'done' | 'stopped'; sent: number; skipped: number; unreachable: number; failed: number };
/** M310: a category or «العضوية الشرفية»; a message may name several. */
export type PostGroup = PostPersona | 'honorary';
export type PostAudience = { type: 'all' } | { type: 'persona'; persona: PostPersona; paid?: PostPaid } | { type: 'paid'; paid: PostPaid } | { type: 'groups'; groups: PostGroup[]; paid?: PostPaid } | { type: 'partners' } | { type: 'unverified' } | { type: 'member'; contactId: number; name: string } | { type: 'members'; members: PostMember[] };
/** M238: one chosen member of a message's list. */
export type PostMember = { contactId: number; name: string };
export const MAX_AUDIENCE_MEMBERS = 50;
export type PostHubSync = { state: 'ok' | 'failed' | 'unsupported'; at: string; error: string | null; published: boolean };
/** `video` is the YouTube link or id, `videoFile` the uploaded video; a post may carry both. */
export type PostInput = { title: string; body: string; english?: { title: string; body: string } | null; /** M351: absent = an edit keeps the English media; an empty part = the Arabic one is shown. */ englishMedia?: { cover: string | null; square: string | null; video: string | null; videoFile: PostVideo | null } | null; links: PostLink[]; cover: string | null; /** M349: absent = an edit keeps the square picture, null removes it. */ square?: string | null; images: string[]; video: string | null; videoFile: PostVideo | null; status: 'draft' | 'published'; pinned: boolean; kind: PostKind; event: PostEvent | null; poll: PostPollInput | null; popup?: { until: string | null } | null; audience: PostAudience; notice?: PostNotice | null; /** M312 */ linkTo?: string | null; /** M293: on a draft — absent = keep the schedule it has, null = cancel it. */ schedule?: { at: string; push: boolean; whatsapp: boolean } | null };

/** M30: a member's request for his printed membership card, delivered to his door at no charge. */
/** M7/M109a: an HQ visit or office/meeting-room booking as the dashboard reviews it. */
export type HqVisit = {
  id: string;
  contactId: number;
  name: string;
  phone: string;
  email: string;
  date: string;
  time: string;
  endTime: string;
  purpose: string;
  note: string;
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
  createdAt: string;
  decidedAt: string | null;
  adminNote: string | null;
  /** M109a: the hours-wallet booking parts; a plain visit carries none. */
  space?: 'office' | 'meeting' | null;
  hours?: number | null;
  /** M294: a cancelled booking — the member himself, or the team from this dashboard. */
  cancelledBy?: 'member' | 'team';
  /** M294: still ahead (pending or confirmed, not started) — the team may cancel it. */
  cancellable?: boolean;
};

/** M294: one place in the waiting line of a full HQ time, as the dashboard lists it. */
export type HqWaiting = { id: string; contactId: number; name: string; phone: string; date: string; time: string; endTime: string; space: 'office' | 'meeting' | null; hours: number; place: number; state: 'waiting' | 'offered'; holdUntil: string | null; createdAt: string };

/** M109d: a member's «طلب تغيير الصفة» as the dashboard reviews it. */
export type PersonaChangeRequest = {
  id: string;
  contactId: number;
  name: string;
  email: string;
  from: string;
  to: string;
  note: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  adminNote: string | null;
};

/** M295: the members directory as the dashboard reads it — names of the chosen details, never the details. */
export type DirectoryAdmin = {
  members: { contactId: number; name: string; photo?: string; ownPhoto?: boolean; woman?: boolean; country?: string; vip?: boolean; personaLabel: string; jobTitle: string; headline: string; interests: string[]; share: { email: boolean }; joinedAt: string; visible: boolean; lapsed: boolean; paused?: boolean; hidden: boolean; hiddenBy: string | null; hiddenAt: string | null }[];
  requests: { id: string; fromId: number; fromName: string; fromCardNumber: string; toId: number; toName: string; toCardNumber: string; note: string; state: 'pending' | 'accepted' | 'declined'; createdAt: string; decidedAt: string | null; fromShared: string[]; toShared: string[]; introducedAt: string | null; introducedBy: string | null; pledgedAt?: string | null; review?: 'waiting' | 'approved' | 'rejected'; reviewedAt?: string | null; reviewedBy?: string | null }[];
  dailyLimit: number;
};

export type CardRequest = {
  id: string;
  contactId: number;
  cardNumber: string;
  name: string;
  phone: string;
  email: string;
  personaLabel: string;
  jobTitle: string;
  city: string;
  address: string;
  note: string;
  status: RequestStatus;
  createdAt: string;
  doneAt: string | null;
  doneBy: string | null;
  adminNote?: string | null;
  /** M163: a new copy after a delivered card; the member's own receipt mark from the app. */
  method?: 'pickup' | 'delivery';
  replacement?: boolean;
  memberConfirmedAt?: string | null;
};

/** M138: the status every member request moves through — mirrors server/src/requests/model.ts. */
export type RequestStatus = 'pending' | 'in_progress' | 'done' | 'rejected' | 'cancelled';

/** M138: a service request or golden interest on the ledger (the operations that had no store before). */
export type LedgerEntry = {
  id: string;
  kind: 'service' | 'golden';
  contactId: number;
  name: string;
  phone: string;
  email: string;
  lang: 'ar' | 'en';
  title: string;
  ref: string;
  rows: { label: string; labelEn: string; value: string }[];
  status: RequestStatus;
  createdAt: string;
  updatedAt: string | null;
  decidedBy: string | null;
  adminNote: string | null;
};

/** M32: one invited registration — mirrors server/src/invites/service.ts. */
export type InviteRecord = {
  id: string;
  inviteeId: number;
  inviteeName: string;
  inviteePhone: string;
  inviteeEmail: string;
  inviterId: number;
  inviterName: string;
  inviterNumber: string;
  code: string;
  createdAt: string;
  verifiedAt: string | null;
  activatedAt: string | null;
  gift: { note: string; doneAt: string; doneBy: string } | null;
};

export type InvitesConfig = { giftText: string; shareText: string };

/** M184: «برنامج ممثلي نادي المستثمرين» — mirrors server/src/affiliate/service.ts. */
export type AffiliateStatus = 'agreement' | 'pending' | 'approved' | 'rejected';

export type AffiliateStats = {
  commission: number;
  /** M186: whether the affiliate's own membership was active when last seen (350 vs 250 tier). */
  member: boolean;
  bonuses: number;
  referrals: number;
  paid: number;
  unpaid: number;
  earned: number;
  withdrawn: number;
  available: number;
};

export type AffiliateRow = {
  contactId: number;
  name: string;
  email: string;
  phone: string;
  code: string;
  /** M198 + M202: the short alias the member shares («FAR2»). */
  shortCode?: string;
  /** M202: aliases he shared before; they keep working. */
  oldCodes?: string[];
  status: AffiliateStatus;
  entityType: 'individual' | 'company';
  bankName: string;
  accountName: string;
  iban: string;
  city: string;
  address: string;
  heardFrom: string;
  heardFromNote: string;
  appliedAt: string;
  agreementSentAt: string;
  agreementAcceptedAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  adminNote: string | null;
  stats: AffiliateStats;
  /** M186: set when the counter ran out and waits for «تجديد الدورة». */
  renewalRequestedAt?: string | null;
  cycle: AffiliateCycleView | null;
};

/** M186: the performance-cycle counter — mirrors AffiliateCycleView on the server. */
export type AffiliateCycleView = {
  n: number;
  startAt: string;
  endAt: string;
  daysLeft: number;
  target: number;
  paid: number;
  bonus: number;
  achieved: boolean;
  bonusAt: string | null;
  state: 'running' | 'renewal';
};

export type AffiliatePayoutRow = {
  id: string;
  contactId: number;
  name: string;
  amount: number;
  bankName: string;
  accountName: string;
  iban: string;
  status: 'requested' | 'paid' | 'rejected';
  requestedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  adminNote: string | null;
};

export type AffiliateConfig = {
  commission: number;
  commissionMember: number;
  cycleDays: number;
  cycleTarget: number;
  cycleBonus: number;
  minPayoutPaid: number;
  agreementText: string;
  agreementTextEn: string;
  introText: string;
  introTextEn: string;
  /** M348: the guide video of the programme's page in the app — the server keeps a YouTube id and takes a full link; empty = no video. */
  guideVideo?: string;
  /** M351: the English version of the guide video; empty = the English app plays `guideVideo`. */
  guideVideoEn?: string;
  /** M364c: the guide as a club film (Bunny link); empty = none. Apps from the next build play it instead of YouTube. */
  guideFilm?: string;
  guideFilmEn?: string;
  shareText: string;
  heardOptions: string[];
  /** M195: the English labels, line by line in the same order (the English app shows these). */
  heardOptionsEn: string[];
  /** M194: the daily reminder push to affiliates with no paying member yet. */
  reminderEnabled: boolean;
  reminderTitle: string;
  reminderBody: string;
  reminderTitleEn: string;
  reminderBodyEn: string;
};

/** M36: «راسل الإدارة» — one thread per member; mirrors server/src/contact/service.ts. */
export type ContactMessage = {
  id: string;
  from: 'member' | 'admin';
  by: string | null;
  text: string;
  at: string;
};
export type ContactThread = {
  contactId: number;
  name: string;
  phone: string;
  email: string;
  personaLabel: string;
  cardNumber: string;
  messages: ContactMessage[];
  updatedAt: string;
};
export type ContactThreadSummary = {
  contactId: number;
  name: string;
  personaLabel: string;
  cardNumber: string;
  /** M241: false = the writer holds no active annual membership; absent on threads older than M241. */
  annual?: boolean;
  lastText: string;
  lastFrom: 'member' | 'admin';
  updatedAt: string;
  unread: number;
};

/** M11 «شخصية ومسيرة» — mirrors server/src/profiles/service.ts. */
export type ProfileLink = { label: string; url: string };
export type ProfileFields = {
  name: string;
  title: string;
  company: string;
  /** M73: the spotlight sections (absent on profiles stored before it). */
  specialty?: string;
  city?: string;
  bio: string;
  milestones: string[];
  achievements?: string[];
  benefit?: string[];
  seeking?: string;
  phone?: string;
  email?: string;
  links: ProfileLink[];
  photo: string | null;
};
export type ProfileStatus = 'pending' | 'approved' | 'rejected';
export type Profile = {
  id: string;
  contactId: number | null;
  memberNumber: string;
  status: ProfileStatus;
  fields: ProfileFields;
  /** A member's resubmission awaiting review while `fields` stays public. */
  draft: ProfileFields | null;
  note: string;
  order: number;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
};
export type ProfilesConfig = { intro: string };

/** M16: a registration-form submission — mirrors server/src/forms/service.ts. */
export type FormSubmission = {
  id: string;
  formKey: string;
  formTitle: string;
  contactId: number | null;
  name: string;
  phone: string;
  email: string;
  personaLabel: string;
  answers: { key: string; label: string; value: string }[];
  createdAt: string;
  handled: boolean;
  handledBy: string | null;
  handledAt: string | null;
  status?: RequestStatus;
  adminNote?: string | null;
};
export type FormInfo = { key: string; title: string; open: boolean };
export type NotifySettings = { recipients: string[]; source: 'dashboard' | 'env'; envRecipients: string[]; by: string | null; at: string | null };

/** M10: a workshop interest registration from «دليل المحايد» — mirrors server/src/workshops/service.ts. */
export type WorkshopRegistration = {
  id: string;
  workshopId: string;
  workshopTitle: string;
  contactId: number;
  name: string;
  phone: string;
  email: string;
  personaLabel: string;
  note: string;
  createdAt: string;
  status?: RequestStatus;
  decidedAt?: string | null;
  decidedBy?: string | null;
  adminNote?: string | null;
};

/** M41 «أجندة النادي» — mirrors server/src/agenda/service.ts. */
export type AgendaMode = 'hq' | 'online' | 'both';
export type AgendaEventInput = {
  title: string;
  blurb: string;
  date: string;
  /** M70: every day a multi-day workshop runs (the server sorts, dedupes and mirrors `date` = first day); [] or absent = single day. */
  dates?: string[];
  time: string;
  endTime: string;
  place: string;
  onlineUrl: string;
  /** M77: the big hero image above the event details (uploaded here, shown in the app). */
  imageUrl?: string | null;
  /** M167: the square card image — the cards outside the event page (home, agenda list, inbox); absent = the hero. */
  coverUrl?: string | null;
  /** M351: the English versions of the two pictures; null or absent = the Arabic one is shown to English readers. */
  imageUrlEn?: string | null;
  coverUrlEn?: string | null;
  mode: AgendaMode;
  feeSar: number;
  /** M182e: the pre-support list price, struck through in the app (0 = hidden). */
  originalFeeSar?: number;
  /** M107: the ACTIVE member's price (0 = ضمن العضوية). */
  memberFeeSar?: number;
  /** M107: the unified interest keys this event suits. */
  interests?: string[];
  open: boolean;
  /** M294: the in-person seats (0 or absent = no limit); a full event offers the waiting list. */
  seats?: number;
  /** M191: the workshop's recordings (Bunny Stream videos), playable in the app by active annual members only. */
  recordings?: AgendaRecording[];
  /** M192: the slides shown at the workshop (uploaded PDFs), members-only like the recordings. */
  files?: AgendaFile[];
};
export type AgendaRecording = { title: string; videoId: string; /** M192: the banner tile shown for this day in the app. */ image?: string | null };
export type AgendaFile = { title: string; url: string };
export type AgendaEvent = AgendaEventInput & {
  id: string;
  createdAt: string;
  updatedAt: string;
  counts: { hq: number; online: number; confirmed: number; awaitingPayment: number; /** M294 */ waiting?: number; /** M301: guest requests waiting for an answer. */ guestRequests?: number };
  /** M43: the event's English — AI once, the owner's edit wins (`enAuto: false`). */
  en?: { title: string; blurb: string; place: string | null } | null;
  enAuto?: boolean;
};
export type AgendaRegistration = {
  id: string;
  eventId: string;
  contactId: number;
  name: string;
  phone: string;
  email: string;
  personaLabel: string;
  attendance: 'hq' | 'online';
  member: boolean;
  paid: boolean;
  paymentId: string | null;
  createdAt: string;
  confirmedAt: string | null;
  /** M107: the discount code used and what was actually paid. */
  discountCode?: string | null;
  amountSar?: number;
  /** M301: the ticket was verified at the door. */
  attendedAt?: string | null;
};
/** M301: a member's request to bring a guest. `waiting` = approved, waits for a seat; `approved` = seated, the member holds the guest ticket. */
export type AgendaGuest = { id: string; hostId: number; hostName: string; hostPhone: string; name: string; phone: string; state: 'pending' | 'waiting' | 'approved' | 'declined' | 'cancelled'; createdAt: string; decidedAt: string | null; attendedAt: string | null; cancelledBy?: 'member' | 'booking' };
/** M294: the waiting line of a full event in order, and the bookings that were cancelled. */
export type AgendaWaiting = { id: string; contactId: number; name: string; phone: string; email: string; createdAt: string; place: number; state: 'waiting' | 'offered'; holdUntil: string | null };
export type AgendaCancelled = AgendaRegistration & { cancelledAt: string; cancelledBy: 'member' | 'team' };
export type AgendaSeats = { registrations: AgendaRegistration[]; waitlist?: AgendaWaiting[]; cancelled?: AgendaCancelled[]; seats?: { limit: number; taken: number }; /** M301 */ guests?: AgendaGuest[]; /** M301: the answers to the question after attending. */ feedback?: { asked: number; happy: number; unhappy: number } };

/** M176: the automatic monthly code (NOVDEAL…) — mirrors server/src/discounts/service.ts. */
export type MonthlyDiscountSettings = { enabled: boolean; percent: number; suffix: string };
export type ActiveMonthlyDiscount = { code: string; percent: number; endsAt: string };

/** M107 «أكواد الخصم» — mirrors server/src/discounts/service.ts. */
export type DiscountCode = {
  code: string;
  percent: number;
  maxUses: number;
  startsAt: string;
  endsAt: string;
  enabled: boolean;
  note: string;
  createdAt: string;
  updatedAt: string;
  used: number;
};
export type DiscountCodeInput = Pick<DiscountCode, 'code' | 'percent' | 'maxUses' | 'startsAt' | 'endsAt' | 'enabled' | 'note'>;
export type DiscountUse = {
  code: string;
  contactId: number;
  name: string;
  context: string;
  label: string;
  amountBefore: number;
  amountAfter: number;
  paymentId: string | null;
  at: string;
};

// M340 «بنك المشاريع»: every project of the site — edit, hide, trash, delete — and the advisor's summary lists.
export type ProjectTerm = { slug: string; name: string };
export type ProjectTermOption = ProjectTerm & { count: number };
export type AdminProjectState = 'publish' | 'hidden' | 'trash';
export type AdminProjectRow = {
  id: number;
  state: AdminProjectState;
  number: string;
  title: string;
  titleEn: string;
  company: string;
  sectors: ProjectTerm[];
  stages: ProjectTerm[];
  golden: boolean;
  featuredOrder: number;
  hasPitch: boolean;
  views: number;
  image: string | null;
  url: string;
  modifiedAt: string;
  /** In the app's own copy of the bank right now (a hidden or trashed project is not). */
  inApp: boolean;
  /** The advisor's summary, strengths or risks were written by hand. */
  briefEdited: boolean;
};
export type AdminProject = AdminProjectRow & {
  excerpt: string;
  excerptEn: string;
  details: string;
  detailsEn: string;
  companyEn: string;
  founderName: string;
  founderNameEn: string;
  goldenPartnerUrl: string;
  whatsapp: string;
  email: string;
  website: string;
  pitch: { name: string; url: string } | null;
  thumbnail: { id: number; url: string } | null;
  gallery: { id: number; url: string }[];
};
export type AdminProjectsQuery = { q?: string; sector?: string; stage?: string; state: AdminProjectState; golden?: boolean; sort: 'recent' | 'number' | 'views'; page: number; limit?: number };
export type AdminProjectsPage = {
  items: AdminProjectRow[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  counts: Record<AdminProjectState, number>;
  sectors: ProjectTermOption[];
  stages: ProjectTermOption[];
};
/** Only the keys sent change on the site. `image` is a data URL (JPEG / PNG / WebP, 4 MB at most). */
export type AdminProjectInput = Partial<{
  title: string;
  titleEn: string;
  excerpt: string;
  excerptEn: string;
  details: string;
  detailsEn: string;
  company: string;
  companyEn: string;
  founderName: string;
  founderNameEn: string;
  number: string;
  sectors: string[];
  stages: string[];
  golden: boolean;
  featuredOrder: number;
  goldenPartnerUrl: string;
  whatsapp: string;
  email: string;
  website: string;
  published: boolean;
  gallery: number[];
  removePitch: boolean;
  removeThumbnail: boolean;
  image: string;
}>;
export type AdminBriefPart = { summary: string; strengths: string[]; risks: string[] };
export type AdminBriefLang = {
  /** What the advisor wrote by itself. */
  auto: AdminBriefPart;
  /** The parts written by hand (an absent part follows the automatic text). */
  edit: { summary?: string; strengths?: string[]; risks?: string[]; by: string; at: string } | null;
  /** What the member sees. */
  shown: AdminBriefPart;
  source: 'ai' | 'rules';
};
export type AdminBrief = { available: false } | { available: true; ar: AdminBriefLang; en: AdminBriefLang };
/** A part set to null goes back to the automatic text; an absent part stays as it is. */
export type AdminBriefInput = { lang: 'ar' | 'en'; summary?: string | null; strengths?: string[] | null; risks?: string[] | null };

// M116 «تقييمات المشاريع»: stars + comments on the Projects Bank, fed by the app and by hand.
export type RatingRow = {
  projectId: number;
  title: string;
  number: string | null;
  /** What the app shows: the pinned value when set, else the average. */
  stars: number | null;
  average: number | null;
  count: number;
  hiddenCount: number;
  override: number | null;
  latestAt: string | null;
};
export type RatingCatalogEntry = { id: number; title: string; number: string | null };
export type RatingReview = {
  id: string;
  projectId: number;
  stars: number;
  comment: string;
  source: 'member' | 'manual';
  contactId: number | null;
  name: string;
  photoUrl: string;
  hidden: boolean;
  createdAt: string;
  updatedAt: string;
};
export type ManualReviewInput = { name: string; stars: number; comment: string; photoUrl: string };

/** M107 «الاهتمامات» — mirrors server/src/interests. */
export type InterestsReport = {
  total: number;
  counts: { key: string; label: string; count: number }[];
  others: { contactId: number; text: string; updatedAt: string }[];
};

/** M255 «أسباب تعثّر التسجيل» — mirrors server/src/auth/refusals.ts. Counts only. */
export type RefusalReport = {
  days: number;
  from: string;
  to: string;
  steps: { step: 'register' | 'login' | 'reset'; label: string; opened: number; passed: number; refused: number; reasons: { code: string; field: string; label: string; count: number; ios: number; android: number }[] }[];
};

/** M343 «أكواد واتساب» — mirrors GET /api/admin/auth/codes. Counts only. */
export type CodeReport = {
  days: number;
  on: boolean;
  /** The club's number is known, so the app can offer «أرسل لنا رسالة واتساب». */
  readyMessage: boolean;
  steps: { started: number; unsent: number; undelivered: number; finished: number; byMessage: number; since: string | null } | null;
  logFrom: string | null;
  codes: { sent: number; delivered: number; read: number; failed: number; waiting: number } | null;
  reasons: { reason: string; count: number }[];
  countries: { dial: string; name: string; nameEn: string; sent: number; delivered: number; failed: number }[];
  inbound: number;
};

/** M304 «مسار الاشتراك» — mirrors server/src/funnel/service.ts. Counts only. */
export type FunnelStepKey = 'opened' | 'number' | 'proved' | 'form' | 'membership' | 'bought';
export type FunnelReport = {
  days: number;
  from: string | null;
  to: string;
  since: string | null;
  clipped: boolean;
  steps: { key: FunnelStepKey; count: number; counted: 'people' | 'acts'; source: 'app' | 'server' | 'store'; onward: number | null }[];
  overall: number | null;
};
/** M304: taps per home banner (slot key → taps) for the banners standing in the slots now. */
export type BannerTaps = { days: number; from: string; to: string; taps: Record<string, number>; total: number };

/** M44 «روابط الدفع» — mirrors server/src/paylinks/service.ts. */
export type PayLinkKind = 'membership' | 'workshop' | 'other';
export type PayLink = {
  id: string;
  kind: PayLinkKind;
  label: string;
  amountSar: number;
  /** M108b: a permanent link mints a fresh invoice per visitor and never expires. */
  permanent?: boolean;
  days: number | null;
  contactId: number | null;
  contactName: string;
  customer: { name: string; phone: string; email: string };
  paymentId: string;
  checkoutUrl: string;
  createdBy: string;
  createdAt: string;
  paidAt: string | null;
  activation: 'auto' | 'done' | 'failed' | 'none';
  activationNote: string | null;
  status?: 'created' | 'paid' | 'failed';
};
export type PayLinkInput = {
  kind: PayLinkKind;
  label: string;
  amountSar: number;
  days: number;
  permanent?: boolean;
  customer: { name: string; phone: string; email: string };
};

export type UploadKind = 'image' | 'video' | 'document';
export type UploadLimits = { types: string[]; maxBytes: number };
/** `durable: false`: files sit on the server's temporary disk and vanish on the next deploy. */
export type UploadConfig = { images: UploadLimits; videos: UploadLimits; documents?: UploadLimits; durable: boolean; stream?: boolean };
/** Where the bytes go: a presigned multipart POST to the bucket, a raw PUT to the API's token URL, or (M189 4K video) Bunny Stream over TUS. */
export type UploadTarget =
  | { method: 'POST'; url: string; fields: Record<string, string> }
  | { method: 'PUT'; url: string; headers: Record<string, string> }
  | { method: 'TUS'; url: string; headers: Record<string, string> };
export type UploadTicket = { key: string; url: string; kind: UploadKind; upload: UploadTarget };
export type Uploaded = { url: string; kind: UploadKind; key: string };

/** Carries the server's own Arabic message so the page can show it as is. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

export const session = {
  get(): string | null {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set(token: string | null): void {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Private windows: the session then lasts until the tab closes.
    }
  },
};

/** M170: the daily project push as the server keeps it (`projectsBank/daily.ts`); `project` = today's pick title. */
export type DailyProjectState = { day: string | null; projectId: number | null; project?: string | null; pushedAt: string | null; reason: string | null; recentIds: number[]; enabled: boolean };

/** M344: what members answered a week after unlocking a project from the app (`projectsBank/unlockFollowUp.ts`); no member is named. */
export type ProjectFollowUpReport = { liveAt: string | null; unlocks: number; asked: number; yes: number; notYet: number; no: number; waiting: number; unanswered: number; projects: { projectId: number; title: string; asked: number; yes: number; notYet: number; no: number }[] };

async function call<T>(method: string, path: string, body?: unknown, token: string | null = session.get()): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ApiError('تعذر الاتصال بالخادم. تحقق من الإنترنت ثم حاول مرة أخرى.', 0, 'network');
  }
  const data = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!response.ok) {
    // M18/M140: a session that lacks the e-mailed code or the authenticator step is over — back to the sign-in page.
    if (response.status === 403 && token && (data?.error?.code === 'otp_required' || data?.error?.code === 'totp_required')) {
      session.set(null);
      window.location.reload();
    }
    throw new ApiError(data?.error?.message ?? 'حدث خطأ غير متوقع', response.status, data?.error?.code ?? 'error');
  }
  return data as T;
}

/** A query string from the set values only: the server's defaults cover the rest. */
function query(params: Record<string, string | number | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value !== null && value !== undefined && value !== '') search.set(name, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
}

type Paging = { q?: string; page?: number; perPage?: number };
const paging = ({ q, page, perPage }: Paging) => ({ q, page, per_page: perPage });

/** One id per tap: the server replays the first answer when the same write arrives twice. */
export function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`.padEnd(12, '0');
}

/** M326: mirrors server/src/push/visitors.ts. */
export type VisitorText = { title: string; body: string; titleEn: string; bodyEn: string };
export type VisitorSettings = { enabled: boolean; messages: VisitorText[] };
export type VisitorOverview = {
  visitors: number;
  byPlatform: { android: number; ios: number };
  joined: number;
  settings: VisitorSettings;
  stats: { sent: number[]; manual: number };
  stepHours: number[];
};

export const api = {
  // `remember` («تذكرني») rides on every step of the sign-in; the step that opens the session decides the e-mailed code's lifetime.
  login: async (login: string, password: string, remember = false): Promise<AdminLoginResult> => {
    try {
      return await call<AdminLoginResult>('POST', '/api/admin/auth/login', { login, password, remember }, null);
    } catch (failure) {
      // A server from before M18 has no such route (and no e-mailed code): sign in the old way.
      // A server that has the route never answers not_found here, so this cannot skip the code.
      if (failure instanceof ApiError && failure.status === 404 && failure.code === 'not_found') {
        return call<LoginResult>('POST', '/api/auth/login', { login, password }, null);
      }
      throw failure;
    }
  },
  otpVerify: (challengeToken: string, code: string, remember = false) => call<LoginResult>('POST', '/api/admin/auth/verify', { challengeToken, code, remember }, null),
  otpResend: (challengeToken: string) => call<{ seconds: number; resendAfter: number }>('POST', '/api/admin/auth/resend', { challengeToken }, null),
  // M140: the authenticator step of the dashboard sign-in, and the account's own authenticator settings.
  totpVerify: (stepToken: string, code: string, remember = false) => call<LoginResult>('POST', '/api/admin/auth/totp/verify', { stepToken, code, remember }, null),
  totpEnroll: (setupToken: string, code: string, remember = false) => call<LoginResult & { backupCodes: string[] }>('POST', '/api/admin/auth/totp/enroll', { setupToken, code, remember }, null),
  totpStatus: () => call<TotpStatus>('GET', '/api/me/totp'),
  totpSetup: (code?: string) => call<TotpSetup>('POST', '/api/me/totp/setup', code ? { code } : {}),
  totpConfirm: (setupToken: string, code: string) => call<{ backupCodes: string[] }>('POST', '/api/me/totp/confirm', { setupToken, code }),
  totpBackup: (code: string) => call<{ backupCodes: string[] }>('POST', '/api/me/totp/backup', { code }),
  verify: (pendingToken: string, code: string) => call<LoginResult>('POST', '/api/auth/verify', { pendingToken, code }, null),
  me: () => call<{ me: Me }>('GET', '/api/me?fresh=1'),
  logout: (token?: string) => call<unknown>('POST', '/api/auth/logout', {}, token),
  posts: () => call<{ posts: Post[]; devices: number }>('GET', '/api/admin/posts'),
  /** M243: the members who opened one message, latest first (admins only). */
  postFollow: (id: string) => call<PostFollow>('GET', `/api/admin/posts/${encodeURIComponent(id)}/follow`),
  postOpens: (id: string) => call<{ opens: PostOpen[]; whatsapp?: PostWhatsapp | null }>('GET', `/api/admin/posts/${encodeURIComponent(id)}/opens`),
  cardRequests: () => call<{ requests: CardRequest[] }>('GET', '/api/admin/card-requests'),
  cardRequestDone: (id: string) => call<{ request: CardRequest }>('POST', `/api/admin/card-requests/${id}/done`),
  cardRequestStatus: (id: string, status: RequestStatus, note = '') => call<{ request: CardRequest }>('POST', `/api/admin/card-requests/${id}/status`, { status, note }),
  // M295: the members directory and its introduction requests.
  directory: () => call<DirectoryAdmin>('GET', '/api/admin/directory'),
  /** M315: takes down a photo the member uploaded; his library face shows instead. */
  /** M315: which avatars the account is offered — the women's sheets or the men's. */
  setMemberPictureKind: (contactId: number, woman: boolean) => call<{ ok: true; woman: boolean }>('PUT', `/api/admin/members/${contactId}/picture/kind`, { woman }),
  removeMemberPicture: (contactId: number) => call<{ removed: boolean }>('DELETE', `/api/admin/members/${contactId}/picture`),
  directoryHide: (contactId: number, hidden: boolean) => call<DirectoryAdmin>('POST', `/api/admin/directory/members/${contactId}/hidden`, { hidden }),
  // M308: the team's gate — an approved request reaches the listed member, a rejected one is closed in silence.
  directoryReview: (id: string, approve: boolean) => call<DirectoryAdmin>('POST', `/api/admin/directory/requests/${id}/${approve ? 'approve' : 'reject'}`),
  directoryIntroduced: (id: string) => call<DirectoryAdmin>('POST', `/api/admin/directory/requests/${id}/introduced`),
  memberRequests: () => call<{ requests: LedgerEntry[] }>('GET', '/api/admin/requests'),
  memberRequestStatus: (id: string, status: RequestStatus, note = '') => call<{ request: LedgerEntry }>('POST', `/api/admin/requests/${id}/status`, { status, note }),
  workshopStatus: (id: string, status: RequestStatus, note = '') => call<{ registration: WorkshopRegistration }>('POST', `/api/admin/workshops/${id}/status`, { status, note }),
  formStatus: (id: string, status: RequestStatus, note = '') => call<{ submission: FormSubmission }>('POST', `/api/admin/forms/${id}/status`, { status, note }),
  contactThreads: () => call<{ threads: ContactThreadSummary[] }>('GET', '/api/admin/contact'),
  contactThread: (contactId: number) => call<{ thread: ContactThread }>('GET', `/api/admin/contact/${contactId}`),
  contactReply: (contactId: number, text: string) => call<{ message: ContactMessage }>('POST', `/api/admin/contact/${contactId}/reply`, { text }),
  affiliates: () => call<{ affiliates: AffiliateRow[]; payouts: AffiliatePayoutRow[]; config: AffiliateConfig }>('GET', '/api/admin/affiliates'),
  affiliateDecision: (contactId: number, status: 'approved' | 'rejected', note: string) =>
    call<{ affiliate: AffiliateRow }>('POST', `/api/admin/affiliates/${contactId}/decision`, { status, note }),
  affiliatePayoutDecision: (id: string, status: 'paid' | 'rejected', note: string) =>
    call<{ payout: AffiliatePayoutRow }>('POST', `/api/admin/affiliates/payouts/${id}/decision`, { status, note }),
  affiliateShortCode: (contactId: number, code: string) => call<{ affiliate: AffiliateRow }>('POST', `/api/admin/affiliates/${contactId}/code`, { code }),
  affiliateSendLinks: (contactId?: number, via: 'whatsapp' | 'email' = 'whatsapp') =>
    call<{ results: { contactId: number; name: string; code: string; channel: string; error: string | null }[] }>('POST', '/api/admin/affiliates/send-links', { via, ...(contactId === undefined ? {} : { contactId }) }),
  affiliateCycle: (contactId: number, input: { days: number; target: number; bonus: number }) =>
    call<{ affiliate: AffiliateRow }>('POST', `/api/admin/affiliates/${contactId}/cycle`, input),
  affiliateConfig: (input: Partial<AffiliateConfig>) => call<{ config: AffiliateConfig }>('POST', '/api/admin/affiliates/config', input),
  invites: () => call<{ invites: InviteRecord[]; config: InvitesConfig }>('GET', '/api/admin/invites'),
  inviteGift: (id: string, note: string) => call<{ invite: InviteRecord }>('POST', `/api/admin/invites/${id}/gift`, { note }),
  invitesConfig: (input: Partial<InvitesConfig>) => call<{ config: InvitesConfig }>('POST', '/api/admin/invites/config', input),
  /** M273: whom an audience reaches right now — accounts in the app (null: the hub did not answer) and devices with notifications. */
  postReach: (audience: PostAudience) => call<PostReach>('POST', '/api/admin/posts/reach', { audience }),
  // M342: what «إرسال تذكير» would do now for one message, per channel — nothing is sent.
  postRemindReach: (id: string) => call<{ opened: number; channels: PostChannels }>('GET', `/api/admin/posts/${encodeURIComponent(id)}/reach`),
  createPost: (input: PostInput) => call<{ post: Post }>('POST', '/api/admin/posts', input),
  updatePost: (id: string, input: PostInput) => call<{ post: Post }>('PUT', `/api/admin/posts/${id}`, input),
  deletePost: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/posts/${id}`),
  notifyPost: (id: string) => call<{ ok: boolean; sent: number; failed: number; dropped: number; whatsapp?: 'started' | 'night' | 'off'; opened?: number }>('POST', `/api/admin/posts/${id}/notify`),
  // M158: the downloads card and its «حدّث الآن».
  downloads: (days: number) => call<Downloads>('GET', `/api/admin/downloads?days=${days}`),
  downloadsSnapshot: (days: number) => call<Downloads>('POST', `/api/admin/downloads/snapshot?days=${days}`),
  home: (days: number) => call<Home>('GET', `/api/admin/home${query({ days })}`),
  accounts: (input: Paging & { state?: AccountFilter; persona?: PersonaFilter; wa?: WaFilter; ends?: EndsFilter; sort?: 'activity' | 'newest'; photo?: 'all' | 'own' }) =>
    call<AccountsResult>('GET', `/api/admin/accounts${query({ ...paging(input), state: input.state, persona: input.persona, wa: input.wa, ends: input.ends, sort: input.sort, photo: input.photo === 'own' ? 'own' : undefined })}`),
  // M342: every chip's number for the selection held now.
  accountFacets: (input: { q?: string; state?: AccountFilter; persona?: PersonaFilter; wa?: WaFilter; ends?: EndsFilter; photo?: 'all' | 'own' }) =>
    call<AccountFacets>('GET', `/api/admin/accounts/facets${query({ q: input.q, state: input.state, persona: input.persona, wa: input.wa, ends: input.ends, photo: input.photo === 'own' ? 'own' : undefined })}`),
  // M361 «تصدير إلى Excel»: the selection held on the members page (no filter = everything) as ONE workbook, read at the tap.
  exportExcel: async (input: { q?: string; state?: AccountFilter; persona?: PersonaFilter; wa?: WaFilter; ends?: EndsFilter; photo?: 'all' | 'own' }): Promise<{ blob: Blob; fileName: string }> => {
    const token = session.get();
    const filters = query({ q: input.q, state: input.state === 'all' ? undefined : input.state, persona: input.persona === 'all' ? undefined : input.persona, wa: input.wa === 'all' ? undefined : input.wa, ends: input.ends === 'all' ? undefined : input.ends, photo: input.photo === 'own' ? 'own' : undefined });
    let response: Response;
    try {
      response = await fetch(`${API_URL}/api/admin/export.xlsx${filters}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    } catch {
      throw new ApiError('تعذر الاتصال بالخادم. تحقق من الإنترنت ثم حاول مرة أخرى.', 0, 'network');
    }
    if (!response.ok) {
      const data = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      throw new ApiError(data?.error?.message ?? 'تعذّر تجهيز الملف الآن. أعد المحاولة بعد قليل.', response.status, data?.error?.code ?? 'error');
    }
    // The file's day is Riyadh's, like the server's own name for it.
    const day = new Date(Date.now() + 3 * 60 * 60_000).toISOString().slice(0, 10);
    return { blob: await response.blob(), fileName: `investors-club-${filters ? 'selection' : 'data'}-${day}.xlsx` };
  },
  // M86: the members-by-category counts behind the persona buttons.
  personas: (state: 'member' | 'all') => call<Personas>('GET', `/api/admin/personas?state=${state}`),
  // M284: accounts by the country of their phone (counts only).
  countries: () => call<CountriesResult>('GET', '/api/admin/countries'),
  countryAccounts: (code: string) => call<CountryAccounts>('GET', `/api/admin/countries/${encodeURIComponent(code)}`),
  account: (id: number) => call<MemberDetail>('GET', `/api/admin/accounts/${id}`),
  hubPayments: (input: Paging & { status?: 'all' | 'ok' | 'failed'; action?: string }) =>
    call<Listed<HubPayment> & { sum_cents_ok: number }>('GET', `/api/admin/hub-payments${query({ ...paging(input), status: input.status, action: input.action })}`),
  appPayments: () => call<{ payments: AppPayment[] }>('GET', '/api/admin/payments'),
  storePurchases: () => call<{ events: StorePurchase[] }>('GET', '/api/admin/membership/purchases'),
  tickets: (input: Paging) => call<Listed<Ticket>>('GET', `/api/admin/tickets${query(paging(input))}`),
  leads: (input: Paging & { ltype?: string }) => call<Listed<Lead>>('GET', `/api/admin/leads${query({ ...paging(input), ltype: input.ltype })}`),
  threads: (input: Paging & { filter?: ThreadFilter }) => call<Listed<Thread>>('GET', `/api/admin/threads${query({ ...paging(input), filter: input.filter })}`),
  thread: (id: number, before?: number) => call<ThreadDetail>('GET', `/api/admin/threads/${id}${query({ before })}`),
  reply: (id: number, text: string, requestId: string) => call<{ ok: true; message_id: number; already: boolean }>('POST', `/api/admin/threads/${id}/reply`, { text, requestId, confirm: true }),
  mail: () => call<{ ok: true; stats: MailStats; items: MailItem[] }>('GET', '/api/admin/mail'),
  grant: (id: number, input: { action: GrantAction; days: number | null } & WriteMeta) =>
    call<{ ok: true; already: boolean }>('POST', `/api/admin/accounts/${id}/grant`, { action: input.action, ...(input.days !== null ? { days: input.days } : {}), note: input.note, requestId: input.requestId, confirm: true }),
  // M205 «عضوية شرفية»: given and taken back by the administration only; no days.
  setPersona: (id: number, input: { persona: 'neutral' | 'entrepreneur' | 'investor' } & WriteMeta) => call<{ ok: true; already: boolean }>('POST', `/api/admin/accounts/${id}/persona`, { ...input, confirm: true }),
  deleteAccount: (id: number, input: { tellMember: boolean } & WriteMeta) => call<{ ok: true; already: boolean }>('POST', `/api/admin/accounts/${id}/delete`, { ...input, confirm: true }),
  // M353: the club's ban — 30 days, for good, or lifting the running one.
  ban: (id: number, input: { kind: 'days' | 'permanent' | 'lift' } & WriteMeta) => call<{ ok: true; already: boolean }>('POST', `/api/admin/accounts/${id}/ban`, { ...input, confirm: true }),
  honorary: (id: number, input: { on: boolean } & WriteMeta) => call<{ ok: true; already: boolean }>('POST', `/api/admin/accounts/${id}/honorary`, { ...input, confirm: true }),
  // M271 «عضوية شركاء النجاح»: the hub gives it for 360 days. M275: a grant names its Projects Bank project.
  partner: (id: number, input: { on: boolean; projectId?: number } & WriteMeta) => call<{ ok: true; already: boolean }>('POST', `/api/admin/accounts/${id}/partner`, { ...input, confirm: true }),
  setPartnerProject: (id: number, input: { projectId: number } & WriteMeta) => call<{ ok: true; already: boolean }>('POST', `/api/admin/accounts/${id}/partner-project`, { ...input, confirm: true }),
  successPartners: () => call<SuccessPartners>('GET', '/api/admin/success-partners'),
  setRole: (id: number, input: { role: 'member' | 'publisher' } & WriteMeta) => call<{ ok: true; already: boolean }>('POST', `/api/admin/accounts/${id}/role`, { ...input, confirm: true }),
  pbGrant: (id: number, input: { amount: number } & WriteMeta) => call<{ ok: true; already: boolean; granted: number; left: number }>('POST', `/api/admin/accounts/${id}/pb-grant`, { ...input, confirm: true }),
  phoneWaiver: (id: number, on: boolean) => call<{ phoneWaiver: { by: string; at: string } | null }>('POST', `/api/admin/accounts/${id}/phone-waiver`, { on, confirm: true }),
  audit: (limit = 100) => call<{ entries: AuditEntry[] }>('GET', `/api/admin/audit${query({ limit })}`),
  analytics: (days: number) => call<AnalyticsResult>('GET', `/api/admin/analytics${query({ days })}`),
  newsSources: () => call<NewsSourcesResult>('GET', '/api/admin/news/sources'),
  toggleNewsSource: (id: string, enabled: boolean) => call<{ ok: true; source: NewsSourceRow }>('POST', `/api/admin/news/sources/${id}`, { enabled }),
  refreshNews: () => call<{ ok: true; running: boolean }>('POST', '/api/admin/news/refresh', {}),
  // M170 «مشروع اليوم»: the day's AI-picked project push — state, the switch, send now.
  dailyProject: () => call<DailyProjectState>('GET', '/api/admin/projects/daily'),
  setDailyProject: (enabled: boolean) => call<DailyProjectState>('PUT', '/api/admin/projects/daily', { enabled }),
  projectsFollowUp: () => call<ProjectFollowUpReport>('GET', '/api/admin/projects/followup'),
  pushDailyProject: () => call<{ ok: true; projectId: number; title: string; reason: string | null; sent: number; failed: number }>('POST', '/api/admin/projects/push', {}),
  contentValues: () => call<ContentValues>('GET', '/api/admin/content/values'),
  /** `value: null` goes back to the seed's own value. */
  /** M351: `lang: 'en'` saves the English twin of a video value (empty = the Arabic video is shown); the answer then carries `en`. */
  saveContentValue: (input: { block: string; path: string; value: number | string | boolean | null; lang?: 'en' }) =>
    call<{ ok: true; value: number | string | boolean; edit: { by: string; at: string } | null; en?: string }>('PUT', '/api/admin/content/value', input),
  content: () => call<ContentList>('GET', '/api/admin/content'),
  /** `value: null` goes back to the block's own text. */
  saveContent: (input: { lang: WordingLang; block: string; path: string; value: string | null }) => call<{ ok: true; edit: WordingEdit | null }>('PUT', '/api/admin/content', input),
  strings: () => call<WordingList>('GET', '/api/admin/strings'),
  /** M282: English for the Arabic texts a page still shows in English mode (names in Latin letters); cached on the server. */
  english: (texts: string[]) => call<{ texts: string[] }>('POST', '/api/admin/english', { texts }),
  /** `value: null` goes back to the app's own text. */
  saveString: (input: { lang: WordingLang; key: string; value: string | null }) => call<{ ok: true; edit: WordingEdit | null }>('PUT', '/api/admin/strings', input),
  uploadsConfig: () => call<UploadConfig>('GET', '/api/admin/uploads/config'),
  /** M364: the owner's cover pictures for Bunny films, by Bunny video id. */
  streamCovers: () => call<{ covers: Record<string, { url: string; at: string }> }>('GET', '/api/admin/media/covers'),
  setStreamCover: (id: string, url: string) => call<{ ok: true }>('PUT', `/api/admin/media/stream/${encodeURIComponent(id)}/cover`, { url }),
  removeStreamCover: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/media/stream/${encodeURIComponent(id)}/cover`),
  uploadTicket: (file: { filename: string; contentType: string; size: number }) => call<UploadTicket>('POST', '/api/admin/uploads', file),
  profiles: () => call<{ profiles: Profile[]; config: ProfilesConfig }>('GET', '/api/admin/profiles'),
  createProfile: (input: { contactId: number | null; fields: ProfileFields }) => call<{ profile: Profile }>('POST', '/api/admin/profiles', input),
  updateProfile: (id: string, input: Partial<ProfileFields> & { order?: number }) => call<{ profile: Profile }>('PUT', `/api/admin/profiles/${id}`, input),
  decideProfile: (id: string, action: 'approve' | 'reject', note = '') => call<{ profile: Profile }>('POST', `/api/admin/profiles/${id}/decision`, { action, note }),
  // M7/M109a «حجوزات المقر»: approve confirms the slot (pass + push + hours deducted); reject frees it.
  hqVisits: (status?: 'pending' | 'confirmed' | 'rejected' | 'cancelled') => call<{ visits: HqVisit[] }>('GET', `/api/admin/hq/visits${status ? `?status=${status}` : ''}`),
  decideHqVisit: (id: string, status: 'confirmed' | 'rejected', note = '') => call<{ visit: HqVisit }>('POST', `/api/admin/hq/visits/${id}/decision`, { status, note }),
  // M294: the team cancels a booking that is still ahead; the waiting lines of the full times and the removal of a name.
  cancelHqVisit: (id: string, note = '') => call<{ visit: HqVisit }>('POST', `/api/admin/hq/visits/${id}/cancel`, { note }),
  hqWaitlist: () => call<{ waitlist: HqWaiting[] }>('GET', '/api/admin/hq/waitlist'),
  removeHqWaiting: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/hq/waitlist/${id}`),
  // M109d «طلبات تغيير الصفة»: approve applies the persona at the hub and pushes to the member.
  personaRequests: () => call<{ requests: PersonaChangeRequest[] }>('GET', '/api/admin/persona-requests'),
  decidePersonaRequest: (id: string, action: 'approve' | 'reject', note = '') =>
    call<{ request: PersonaChangeRequest }>('POST', `/api/admin/persona-requests/${id}/decision`, { action, note }),
  deleteProfile: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/profiles/${id}`),
  profilesConfig: (input: ProfilesConfig) => call<{ config: ProfilesConfig }>('PUT', '/api/admin/profiles/config', input),
  workshopRegistrations: () => call<{ registrations: WorkshopRegistration[] }>('GET', '/api/admin/workshops'),
  formSubmissions: () => call<{ submissions: FormSubmission[]; forms: FormInfo[] }>('GET', '/api/admin/forms'),
  formHandled: (id: string, handled: boolean) => call<{ submission: FormSubmission }>('POST', `/api/admin/forms/${id}/handled`, { handled }),
  // M322: what still waits for the team, per section (the counters beside the sections).
  attention: () => call<{ counts: Record<string, number>; total: number; at: string }>('GET', '/api/admin/attention'),
  // M347: is Meta refusing the club's WhatsApp messages for an unpaid balance right now (the red notice on every page).
  whatsappBalance: () => call<WhatsappBalance>('GET', '/api/admin/whatsapp/balance'),
  // M326 «زوار لم يسجّلوا»: the devices that opened the app without an account, their reminder and a message now.
  visitors: () => call<VisitorOverview>('GET', '/api/admin/push/visitors'),
  saveVisitors: (input: VisitorSettings) => call<VisitorOverview>('PUT', '/api/admin/push/visitors', input),
  sendVisitors: (input: VisitorText) => call<{ ok: true; sent: number; failed: number; dropped: number; devices: number }>('POST', '/api/admin/push/visitors/send', input),
  notifySettings: () => call<{ settings: NotifySettings }>('GET', '/api/admin/notify'),
  saveNotifySettings: (recipients: string[]) => call<{ settings: NotifySettings }>('PUT', '/api/admin/notify', { recipients }),
  resetNotifySettings: () => call<{ settings: NotifySettings }>('DELETE', '/api/admin/notify'),
  agenda: () => call<{ events: AgendaEvent[] }>('GET', '/api/admin/agenda'),
  createAgendaEvent: (input: AgendaEventInput & { english?: { title: string; blurb: string; place: string } | null }) => call<{ event: AgendaEvent }>('POST', '/api/admin/agenda', input),
  updateAgendaEvent: (id: string, input: Partial<AgendaEventInput> & { english?: { title: string; blurb: string; place: string } | null }) => call<{ event: AgendaEvent }>('PUT', `/api/admin/agenda/${id}`, input),
  deleteAgendaEvent: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/agenda/${id}`),
  agendaRegistrations: (id: string) => call<AgendaSeats>('GET', `/api/admin/agenda/${id}/registrations`),
  // M294: the team removes a confirmed booking, or takes a name out of the waiting line.
  removeAgendaRegistration: (id: string, rowId: string) => call<{ ok: true }>('DELETE', `/api/admin/agenda/${id}/registrations/${rowId}`),
  removeAgendaWaiting: (id: string, rowId: string) => call<{ ok: true }>('DELETE', `/api/admin/agenda/${id}/waitlist/${rowId}`),
  // M301: the team answers a member's guest request.
  decideAgendaGuest: (id: string, rowId: string, approve: boolean) => call<{ guest: AgendaGuest }>('POST', `/api/admin/agenda/${id}/guests/${rowId}/decision`, { approve }),
  notifyAgendaEvent: (id: string) => call<{ ok: true; sent: number; failed: number; dropped: number }>('POST', `/api/admin/agenda/${id}/notify`, {}),
  // M107 «أكواد الخصم» والاهتمامات.
  discounts: () => call<{ codes: DiscountCode[] }>('GET', '/api/admin/discounts'),
  discountMonthly: () => call<{ settings: MonthlyDiscountSettings; active: ActiveMonthlyDiscount | null }>('GET', '/api/admin/discount-monthly'),
  saveDiscountMonthly: (patch: Partial<MonthlyDiscountSettings>) =>
    call<{ settings: MonthlyDiscountSettings; active: ActiveMonthlyDiscount | null }>('PUT', '/api/admin/discount-monthly', patch),
  createDiscount: (input: DiscountCodeInput) => call<{ code: DiscountCode }>('POST', '/api/admin/discounts', input),
  updateDiscount: (code: string, patch: Partial<DiscountCodeInput>) => call<{ code: DiscountCode }>('PUT', `/api/admin/discounts/${encodeURIComponent(code)}`, patch),
  deleteDiscount: (code: string) => call<{ ok: true }>('DELETE', `/api/admin/discounts/${encodeURIComponent(code)}`),
  discountUses: (code: string) => call<{ uses: DiscountUse[] }>('GET', `/api/admin/discounts/${encodeURIComponent(code)}/uses`),
  // M340 «بنك المشاريع»: the site's own list through the bridge (plugin 39.10), so hidden and trashed projects are here too.
  projectsList: ({ golden, ...rest }: AdminProjectsQuery) => call<AdminProjectsPage>('GET', `/api/admin/projects${query({ ...rest, golden: golden ? '1' : undefined })}`),
  project: (id: number) => call<{ project: AdminProject; sectors: ProjectTermOption[]; stages: ProjectTermOption[] }>('GET', `/api/admin/projects/${id}`),
  saveProject: (id: number, input: AdminProjectInput) => call<{ project: AdminProject; notice: string | null }>('PUT', `/api/admin/projects/${id}`, input),
  trashProject: (id: number) => call<{ ok: true; state: AdminProjectState }>('POST', `/api/admin/projects/${id}/trash`),
  restoreProject: (id: number) => call<{ ok: true; state: AdminProjectState; notice: string | null }>('POST', `/api/admin/projects/${id}/restore`),
  deleteProject: (id: number) => call<{ ok: true; deleted: boolean }>('DELETE', `/api/admin/projects/${id}`),
  projectBrief: (id: number) => call<AdminBrief>('GET', `/api/admin/projects/${id}/brief`),
  saveProjectBrief: (id: number, input: AdminBriefInput) => call<AdminBrief>('PUT', `/api/admin/projects/${id}/brief`, input),
  // M116 «تقييمات المشاريع»
  ratings: () => call<{ rows: RatingRow[]; catalog: RatingCatalogEntry[] }>('GET', '/api/admin/ratings'),
  ratingReviews: (projectId: number) => call<{ reviews: RatingReview[]; summary: { stars: number | null; count: number } }>('GET', `/api/admin/ratings/${projectId}`),
  addRatingReview: (projectId: number, input: ManualReviewInput) => call<{ review: RatingReview }>('POST', `/api/admin/ratings/${projectId}/reviews`, input),
  updateRatingReview: (id: string, patch: Partial<ManualReviewInput> & { hidden?: boolean }) => call<{ review: RatingReview }>('PUT', `/api/admin/ratings/reviews/${encodeURIComponent(id)}`, patch),
  deleteRatingReview: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/ratings/reviews/${encodeURIComponent(id)}`),
  setRatingOverride: (projectId: number, stars: number | null) => call<{ ok: true; summary: { stars: number | null; count: number } }>('PUT', `/api/admin/ratings/${projectId}/override`, { stars }),
  interestsReport: () => call<InterestsReport>('GET', '/api/admin/interests'),
  // M341 «تجربة العضو»: the home steps card and the satisfaction answers.
  journey: () => call<JourneyReport>('GET', '/api/admin/journey'),
  saveJourney: (config: JourneyConfig) => call<{ config: JourneyConfig }>('PUT', '/api/admin/journey/config', config),
  authCodes: (days: number) => call<CodeReport>('GET', `/api/admin/auth/codes?days=${days}`),
  authRefusals: (days: number) => call<RefusalReport>('GET', `/api/admin/auth/refusals?days=${days}`),
  funnel: (days: number) => call<FunnelReport>('GET', `/api/admin/funnel?days=${days}`),
  bannerTaps: (days: number) => call<BannerTaps>('GET', `/api/admin/banner-taps?days=${days}`),
  paylinks: () => call<{ links: PayLink[] }>('GET', '/api/admin/paylinks'),
  createPaylink: (input: PayLinkInput) => call<{ link: PayLink }>('POST', '/api/admin/paylinks', input),
  // M87b «المستشار اليومي»: the daily-push template pools, their preview, and the mute count.
  companion: () => call<CompanionData>('GET', '/api/admin/companion'),
  saveCompanion: (templates: CompanionTemplates) => call<CompanionData & { ok: true }>('PUT', '/api/admin/companion', templates),
  resetCompanion: () => call<CompanionData & { ok: true }>('DELETE', '/api/admin/companion'),
  // M179: the advisor's market-move alerts — thresholds, cap, quiet hours, a test push to the admin.
  marketAlerts: () => call<MarketAlertsData>('GET', '/api/admin/market-alerts'),
  saveMarketAlerts: (settings: MarketAlertSettings) => call<{ ok: true; settings: MarketAlertSettings }>('PUT', '/api/admin/market-alerts', settings),
  testMarketAlert: () => call<{ ok: true; sent: number; message: { title: string; body: string } }>('POST', '/api/admin/market-alerts/test'),
  // M81 «صور التطبيق»: code-defined image slots the owner fills with uploads.
  contentImages: () => call<{ slots: ImageSlot[] }>('GET', '/api/admin/content/images'),
  saveContentImage: (key: string, url: string | null, lang: 'ar' | 'en' = 'ar') => call<{ ok: true; slot: ImageSlot }>('PUT', '/api/admin/content/image', { key, url, lang }),
  partners: () => call<{ settings: PartnersSettings; partners: Partner[] }>('GET', '/api/admin/partners'),
  createPartner: (input: PartnerInput) => call<{ partner: Partner }>('POST', '/api/admin/partners', input),
  updatePartner: (id: string, input: Partial<PartnerInput>) => call<{ partner: Partner }>('PUT', `/api/admin/partners/${id}`, input),
  deletePartner: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/partners/${id}`),
  savePartnersSettings: (input: Partial<PartnersSettings>) => call<{ settings: PartnersSettings }>('PUT', '/api/admin/partners/settings', input),
  promoLookup: (code: string) => call<{ promo: PromoRecord | null }>('GET', `/api/admin/partners/promo/${encodeURIComponent(code)}`),
  // M365-18 «نماذج العقود».
  contracts: () => call<ContractList>('GET', '/api/admin/contracts'),
  createContract: (input: ContractInput) => call<{ template: ContractTemplate }>('POST', '/api/admin/contracts', input),
  updateContract: (id: string, input: Partial<ContractInput>) => call<{ template: ContractTemplate }>('PUT', `/api/admin/contracts/${id}`, input),
  deleteContract: (id: string) => call<{ ok: true }>('DELETE', `/api/admin/contracts/${id}`),
  saveContractSettings: (input: Partial<ContractSettings>) => call<{ settings: ContractSettings }>('PUT', '/api/admin/contracts/settings', input),
};

/** M365-18 «نماذج العقود» — mirrors server/src/contracts/service.ts. */
export type ContractKind = 'nda' | 'mou' | 'other';
export type ContractInput = { title: string; titleEn?: string; description?: string; descriptionEn?: string; kind?: ContractKind; fileUrl: string; fileUrlEn?: string | null; order?: number; visible?: boolean };
/** `fileLink` / `fileLinkEn`: short-lived links to look at the stored files (the public link refuses them). */
export type ContractTemplate = Required<ContractInput> & { id: string; createdAt: string; updatedAt: string; fileLink: string | null; fileLinkEn: string | null };
export type ContractSettings = { note: string; noteEn: string };
export type ContractList = { templates: ContractTemplate[]; settings: ContractSettings };

/** M81 «صور التطبيق» — mirrors server/src/content/images.ts. */
/** M270: `urlEn` is the same slot's picture for the English app; `bilingual` slots carry words, so the English upload shows beside them. */
export type ImageSlot = { key: string; label: string; group: string; url: string | null; urlEn?: string | null; bilingual?: boolean };

/** M87b «المستشار اليومي» — mirrors server/src/companion/service.ts. */
export type CompanionPersona = 'investor' | 'entrepreneur' | 'neutral';
export type CompanionTemplate = { title: string; body: string };
export type CompanionTemplates = Record<CompanionPersona, CompanionTemplate[]>;
export type CompanionData = {
  templates: CompanionTemplates;
  edited: boolean;
  enabled: boolean;
  lastDay: string | null;
  mutedCount: number;
  preview: Record<CompanionPersona, CompanionTemplate>;
  placeholders: { key: string; label: string }[];
};

/** M179 — mirrors server/src/markets/alerts.ts. */
export type MarketGroup = 'stocks' | 'metals' | 'oil' | 'fx' | 'crypto';
export type MarketAlertSettings = { enabled: boolean; thresholds: Record<MarketGroup, number>; dailyCap: number; quietFrom: number; quietTo: number; /** M316: gold's own threshold; absent on an older server. */ goldPercent?: number; /** M316b: the calm daily gold line and its Riyadh hour. */ goldDaily?: boolean; goldDailyHour?: number };
export type MarketAlertsData = {
  settings: MarketAlertSettings;
  defaults: MarketAlertSettings;
  enabled: boolean;
  sentToday: string[];
  watching: { key: string; label: string; group: MarketGroup; changePct: number; threshold: number; delayedMin: number | null; crossed: boolean }[];
};

/** M68 «شركاؤنا» — mirrors server/src/partners/service.ts. */
export type Partner = {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  discount: string;
  discountEn: string;
  /** M123: the short headline on the card's gold ribbon; empty = no ribbon. */
  ribbon: string;
  ribbonEn: string;
  url: string;
  /** Owner (2026-10-25): a number here turns the card's button into a direct WhatsApp handover. */
  whatsapp: string;
  logoUrl: string | null;
  order: number;
  visible: boolean;
  createdAt: string;
  updatedAt: string;
};
export type PartnerInput = {
  name: string;
  nameEn?: string;
  description?: string;
  descriptionEn?: string;
  discount?: string;
  discountEn?: string;
  ribbon?: string;
  ribbonEn?: string;
  url: string;
  whatsapp?: string;
  logoUrl?: string | null;
  order?: number;
  visible?: boolean;
};
export type PartnersSettings = {
  title: string;
  titleEn: string;
  intro: string;
  introEn: string;
  codeTitle: string;
  codeTitleEn: string;
  codeHint: string;
  codeHintEn: string;
  membersOnlyText: string;
  membersOnlyTextEn: string;
};
export type PromoRecord = { code: string; contactId: number; name: string; persona: string; personaLabel: string; cardNumber: string; issuedAt: string };

const TRANSFER_FAILED = 'تعذر رفع الملف. تحقق من الإنترنت ثم حاول مرة أخرى.';
const cancelled = () => new ApiError('تم إلغاء الرفع.', 0, 'aborted');

/** The API's token URL answers errors in our JSON shape; the bucket answers XML, which falls back to the generic message. */
function transferError(xhr: XMLHttpRequest): ApiError {
  let message: string | undefined;
  try {
    message = (JSON.parse(xhr.responseText) as { error?: { message?: string } } | null)?.error?.message;
  } catch {
    // Not JSON.
  }
  return new ApiError(message ?? TRANSFER_FAILED, xhr.status, 'upload_failed');
}

const TUS_CHUNK = 50 * 1024 * 1024;
const TUS_RETRY_MS = [1000, 3000, 10000, 30000];

/** TUS metadata values are base64 of UTF-8 (Arabic file names included). */
function tusMeta(pairs: Record<string, string>): string {
  const base64 = (value: string) => btoa(Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(''));
  return Object.entries(pairs)
    .map(([name, value]) => `${name} ${base64(value)}`)
    .join(',');
}

/** One TUS request; answers the response headers that matter. Progress counts only this request's bytes. */
function tusRequest(method: 'POST' | 'PATCH' | 'HEAD', url: string, headers: Record<string, string>, body: Blob | null, signal?: AbortSignal, onSent?: (bytes: number) => void): Promise<{ location: string | null; offset: number }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.setRequestHeader('Tus-Resumable', '1.0.0');
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    if (onSent) xhr.upload.onprogress = (event) => onSent(event.loaded);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve({ location: xhr.getResponseHeader('Location'), offset: Number(xhr.getResponseHeader('Upload-Offset') ?? -1) })
        : reject(new ApiError(TRANSFER_FAILED, xhr.status, 'upload_failed'));
    xhr.onerror = () => reject(new ApiError(TRANSFER_FAILED, 0, 'network'));
    xhr.onabort = () => reject(cancelled());
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

/**
 * M189: big videos go to Bunny Stream in 50 MB pieces. A failed piece is retried after asking Bunny
 * how far it got, so a dropped connection on a 4K file costs one piece, not the whole upload.
 */
async function tusTransfer(target: Extract<UploadTarget, { method: 'TUS' }>, file: File, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  const created = await tusRequest('POST', target.url, { ...target.headers, 'Upload-Length': String(file.size), 'Upload-Metadata': tusMeta({ filetype: file.type, title: file.name }) }, null, signal);
  if (!created.location) throw new ApiError(TRANSFER_FAILED, 0, 'upload_failed');
  const location = new URL(created.location, target.url).toString();
  let offset = 0;
  let failures = 0;
  while (offset < file.size) {
    const start = offset;
    const piece = file.slice(start, Math.min(start + TUS_CHUNK, file.size));
    try {
      const sent = await tusRequest('PATCH', location, { ...target.headers, 'Upload-Offset': String(start), 'Content-Type': 'application/offset+octet-stream' }, piece, signal, (bytes) => onProgress?.((start + bytes) / file.size));
      offset = sent.offset >= 0 ? sent.offset : start + piece.size;
      failures = 0;
    } catch (error) {
      if (signal?.aborted || failures >= TUS_RETRY_MS.length) throw error;
      await new Promise((resume) => setTimeout(resume, TUS_RETRY_MS[failures]));
      failures += 1;
      offset = (await tusRequest('HEAD', location, target.headers, null, signal).catch(() => ({ offset: start }))).offset;
      if (offset < 0) offset = start;
    }
  }
}

/** Sends the bytes to the ticket's URL. XMLHttpRequest because fetch reports no upload progress. Never carries the Authorization header: the URL is the bucket, or holds its own token. */
function transfer(target: UploadTarget, file: File, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  if (target.method === 'TUS') return tusTransfer(target, file, onProgress, signal);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open(target.method, target.url);
    let body: FormData | File = file;
    if (target.method === 'POST') {
      // The bucket reads the policy fields before the file: fields in the given order, the file last.
      const form = new FormData();
      for (const [name, value] of Object.entries(target.fields)) form.append(name, value);
      form.append('file', file);
      body = form;
    } else {
      for (const [name, value] of Object.entries(target.headers)) xhr.setRequestHeader(name, value);
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(transferError(xhr)));
    xhr.onerror = () => reject(new ApiError(TRANSFER_FAILED, 0, 'network'));
    xhr.onabort = () => reject(cancelled());
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

/** Asks the API for an upload ticket, sends the file where the ticket says, and answers the stable URL to store in the post. `onProgress` gets 0 to 1. */
export async function uploadFile(file: File, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<Uploaded> {
  if (signal?.aborted) throw cancelled();
  const ticket = await api.uploadTicket({ filename: file.name, contentType: file.type, size: file.size });
  await transfer(ticket.upload, file, onProgress, signal);
  onProgress?.(1);
  return { url: ticket.url, kind: ticket.kind, key: ticket.key };
}
