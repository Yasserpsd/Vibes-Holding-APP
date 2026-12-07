import type { WaTemplate } from './client.js';

export type WaKind = 'welcome' | 'receipt' | 'code' | 'affiliate_link' | 'membership' | 'membership_reminder' | 'event_ticket' | 'visit_update' | 'request_update' | 'invoice' | 'honorary' | 'honorary_ended' | NoticeKind;
/** M235: short notices of what the administration did; every one is filled from `TemplateVars.list`, in order. */
export type NoticeKind = 'admin_message' | 'admin_reply' | 'pb_credit' | 'account_deleted' | 'affiliate_update' | 'payout_update' | 'affiliate_bonus' | 'affiliate_cycle';
export const NOTICE_KINDS: ReadonlySet<string> = new Set<NoticeKind>(['admin_message', 'admin_reply', 'pb_credit', 'account_deleted', 'affiliate_update', 'payout_update', 'affiliate_bonus', 'affiliate_cycle']);
export type WaLang = 'ar' | 'en';

/** The templates registered on the WABA (each exists in ar and en); `code` is the Authentication one. */
export const TEMPLATE_NAMES: Record<WaKind, string> = {
  welcome: 'club_welcome',
  receipt: 'club_receipt',
  code: 'club_login_code',
  affiliate_link: 'club_affiliate_link',
  // M204 (filed at Meta 2026-11-06, Utility, ar + en).
  membership: 'club_membership_active',
  // M260: one reminder to a new account without a membership (Marketing; wording in scripts/m260-wa-templates.json).
  membership_reminder: 'club_membership_reminder',
  event_ticket: 'club_event_ticket',
  visit_update: 'club_visit_update',
  request_update: 'club_request_update',
  invoice: 'club_invoice',
  // M205: «عضوية شرفية» given by the administration (Utility, ar + en; one variable: the first name).
  honorary: 'club_honorary_membership',
  // M205: the honorary membership was taken back (it belongs to partners in the Vibes Ventures companies only).
  honorary_ended: 'club_honorary_ended',
  // M235 (filed at Meta 2026-11-14, Utility, ar + en; wording in scripts/m235-wa-templates.json).
  // Meta re-classed club_admin_message as MARKETING the day it was filed (a message the management starts). M237: the
  // answer to the member's OWN message has its own template, filed as Utility.
  // M307 (owner, 2026-11-30: «امسح القديم تماما وخلي الجديد فقط»): ONE notice for a management message, his wording
  // («لديك إشعار جديد من نادي المستثمرين®…», scripts/m307-wa-templates.json, filed as Marketing so Meta does not
  // re-class it). club_admin_message and club_account_notice are no longer sent by anything.
  admin_message: 'club_inbox_notice',
  admin_reply: 'club_admin_reply',
  pb_credit: 'club_pb_credit',
  account_deleted: 'club_account_deleted',
  affiliate_update: 'club_affiliate_update',
  payout_update: 'club_payout_update',
  affiliate_bonus: 'club_affiliate_bonus',
  affiliate_cycle: 'club_affiliate_cycle',
};
export const WA_KINDS = Object.keys(TEMPLATE_NAMES) as WaKind[];

export type TemplateVars = {
  code?: string | null;
  name?: string | null;
  amount?: number | null;
  /** The amount as the member reads it, currency included (club_invoice has no currency word of its own). */
  amountText?: string | null;
  service?: string | null;
  invoiceNo?: number | string | null;
  link?: string | null;
  /** A day as the member reads it: the membership's end, the event's day. */
  date?: string | null;
  event?: string | null;
  ticket?: string | null;
  status?: string | null;
  /** The full address behind a template's URL button; the button's variable is what follows the template's fixed part. */
  buttonLink?: string | null;
  /** M235: the values of a notice kind, in the order its template numbers them. */
  list?: (string | number | null | undefined)[];
};

export type DeliveryPlan =
  | { use: 'whatsapp'; template: string; language: string; params: string[]; button?: string }
  | { use: 'fallback'; reason: 'whatsapp_disabled' | 'no_phone' | 'template_not_found' | 'template_not_approved' | 'template_mismatch' | 'template_lookup_failed' };

export function toLang(value: string | null | undefined): WaLang {
  return String(value ?? '').toLowerCase().startsWith('en') ? 'en' : 'ar';
}

/** Meta refuses empty parameters, newlines, tabs and long runs of spaces inside a parameter. */
export function cleanParam(value: string | number | null | undefined, fallback: string): string {
  const text = String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 200);
  return text || fallback;
}

export function formatAmount(amount: number | null | undefined): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '0';
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
}

const ARABIC_LETTERS = /[؀-ۿ]/;

/**
 * M239 (owner, 2026-11-14): an Arabic name never reaches an English text. The English form of a member's name
 * (the hub profile's English block) is used when the caller has it; an Arabic-script name otherwise gives nothing,
 * so the template's own «Member» default speaks. Arabic texts keep the name as it is.
 */
export function nameFor(name: string | null | undefined, lang: WaLang, nameEn?: string | null): string {
  const own = String(name ?? '').trim();
  if (lang !== 'en') return own;
  const english = String(nameEn ?? '').trim();
  if (english && !ARABIC_LETTERS.test(english)) return english;
  return ARABIC_LETTERS.test(own) ? '' : own;
}

/** The values for {{1}}, {{2}}… in the order the templates define them (receipt: amount SAR, service, invoice number). */
export function buildBodyParams(kind: WaKind, vars: TemplateVars, lang: WaLang): string[] {
  if (kind === 'code') return [cleanParam(vars.code, '-')];
  if (NOTICE_KINDS.has(kind)) return (vars.list ?? []).map((value) => cleanParam(value, '-'));
  if (kind === 'welcome' || kind === 'honorary' || kind === 'honorary_ended' || kind === 'membership_reminder') return [cleanParam(nameFor(vars.name, lang), lang === 'en' ? 'Member' : 'عضونا')];
  if (kind === 'affiliate_link') return [cleanParam(nameFor(vars.name, lang), lang === 'en' ? 'Member' : 'عضونا'), cleanParam(vars.code, '-'), cleanParam(vars.link, '-')];
  const service = cleanParam(vars.service, lang === 'en' ? 'Service' : 'خدمة');
  // M204, in the order the templates were filed.
  if (kind === 'membership') return [cleanParam(nameFor(vars.name, lang), lang === 'en' ? 'Member' : 'عضونا'), cleanParam(vars.date, '-')];
  if (kind === 'event_ticket') return [cleanParam(vars.event, lang === 'en' ? 'the event' : 'الفعالية'), cleanParam(vars.date, '-'), cleanParam(vars.ticket, '-')];
  if (kind === 'visit_update') return [cleanParam(vars.status, '-')];
  if (kind === 'request_update') return [service, cleanParam(vars.status, '-')];
  if (kind === 'invoice') return [cleanParam(vars.invoiceNo, '-'), cleanParam(vars.amountText, formatAmount(vars.amount)), service];
  return [formatAmount(vars.amount), service, cleanParam(vars.invoiceNo, '-')];
}

/** «أحمد» from «أحمد بن سالم»; a placeholder name («عضو رقم 12») gives nothing, so the template's own fallback speaks. */
export function firstName(name: string | null | undefined): string {
  const first = String(name ?? '').trim().split(/\s+/)[0] ?? '';
  return /\d/.test(String(name ?? '')) || first === 'عضو' || first === 'مستخدم' ? '' : first;
}

/** `150 ر.س` / `SAR 150`: club_invoice carries the currency inside its amount variable. */
export function amountText(amount: number, currency: string | null | undefined, lang: WaLang): string {
  const code = String(currency ?? 'SAR').toUpperCase() || 'SAR';
  if (lang === 'en') return `${code} ${formatAmount(amount)}`;
  return `${formatAmount(amount)} ${code === 'SAR' ? 'ر.س' : code}`;
}

/**
 * M251: a kind's newer template, used wherever Meta approved it in the member's language while the kind's own carries
 * the rest. Empty since M307: the old account notice (club_account_notice) is gone and no kind has a second template.
 * M334 (owner, 2026-12-07: «سجّله»): the plain management notice tries club_account_inbox first — the same news worded
 * as an account update and filed as UTILITY (scripts/m334-wa-templates.json), because Meta holds back Marketing
 * templates per member (131049, 130472, 131050: 121 of the 129 failures of the 2026-12-04 broadcast). It is
 * UTILITY_ONLY: if Meta re-classes it as Marketing it is passed over and club_inbox_notice goes out as before.
 */
export const ACCOUNT_INBOX_TEMPLATE = 'club_account_inbox';
/**
 * M334b (owner, 2026-12-07: «جرّب»): Meta kept club_account_inbox as Utility in English but re-classed the Arabic as
 * Marketing, so a second, plainer account alert is filed in Arabic only (scripts/m334b-wa-templates.json). The names are
 * tried in order; a Marketing one is passed over (UTILITY_ONLY), so each language takes the first Utility it has.
 */
export const INBOX_ALERT_TEMPLATE = 'club_inbox_alert';
export const PREFERRED_TEMPLATES: Partial<Record<WaKind, readonly string[]>> = { admin_message: [ACCOUNT_INBOX_TEMPLATE, INBOX_ALERT_TEMPLATE] };

/**
 * M287 (owner, 2026-11-29): the dashboard picks what the WhatsApp notice of a management message says — a message,
 * a meetup, an event, a partnership opportunity or an important update (scripts/m287-wa-templates.json). Until Meta
 * approves the chosen one in the member's language, the notice goes out on the plain one (club_inbox_notice, M307).
 */
export const NOTICE_TYPES = ['message', 'meetup', 'event', 'opportunity', 'update'] as const;
export type NoticeType = (typeof NOTICE_TYPES)[number];
export const NOTICE_TEMPLATES: Record<NoticeType, string> = {
  // M307: the plain message is the kind's own template (club_notice_message was deleted at Meta, 2026-11-29).
  message: TEMPLATE_NAMES.admin_message,
  meetup: 'club_notice_meetup',
  event: 'club_notice_event',
  opportunity: 'club_notice_opportunity',
  // Filed as Utility, Meta re-classed club_notice_update as Marketing (warning icon); deleted and filed again as Marketing.
  update: 'club_notice_important',
};

/**
 * M287: templates used only while Meta files them as UTILITY. Since M307 the plain management message is Marketing by
 * the owner's choice, so only the verify reminder is left here.
 */
export const UTILITY_ONLY: ReadonlySet<string> = new Set(['club_verify_number', 'club_account_inbox', 'club_inbox_alert']);

/**
 * M296b (owner, 2026-11-30: «نفذ»): the reminder to unverified accounts says what it wants — «يحتاج حسابك إلى توثيق رقم
 * جوالك» — on its own template (scripts/m296-wa-templates.json, filed as UTILITY). Until Meta approves it in the
 * member's language, or if Meta re-classes it as Marketing, the notice rides the plain one (club_inbox_notice, M307).
 */
export const VERIFY_TEMPLATE = 'club_verify_number';

/**
 * M312 (owner, 2026-12-01: «لما ابعت رسالة توديني مباشر علي التطبيق للجزء الخاص فيها»): every template has a twin
 * named `<name>_go` — the same body plus one URL button «افتح في التطبيق» → `https://api.vibesholdingsa.com/go/{{1}}`
 * (scripts/m312-wa-templates.json). The twin is used once Meta approved it in the member's language; until then the
 * plain one goes out as before, without a button.
 */
export const LINKED_SUFFIX = '_go';
/** A code has its own copy button, an invoice its own page, a deleted account has no app, the affiliate link is the message. */
export const UNLINKED_KINDS: ReadonlySet<string> = new Set<WaKind>(['code', 'invoice', 'account_deleted', 'affiliate_link']);
/** The paths a management message's button may open (dashboard choice, `post.linkTo`); the message itself when empty. */
export const POST_LINK_TARGETS = ['inbox', 'persona', 'membership', 'profile-edit', 'projects', 'advisor', 'agenda', 'meetups', 'workshops', 'services', 'hq', 'directory', 'card', 'affiliate', 'invite', 'contact', 'notification-settings', 'phone-confirm'] as const;

/** The in-app path a message opens when its caller gave none (same paths as the push of the same event). */
export function defaultScreen(kind: WaKind, ref: string | null | undefined, template?: string | null): string | null {
  if (UNLINKED_KINDS.has(kind)) return null;
  if (kind === 'admin_message') {
    if (template === VERIFY_TEMPLATE) return 'phone-confirm';
    const post = /^post:([A-Za-z0-9_-]+)/.exec(ref ?? '');
    return post ? `posts/${post[1]}` : 'inbox';
  }
  const screens: Partial<Record<WaKind, string>> = {
    welcome: 'home',
    receipt: 'payments',
    membership: 'membership',
    membership_reminder: 'membership',
    honorary: 'membership',
    honorary_ended: 'membership',
    event_ticket: 'agenda',
    visit_update: 'hq',
    request_update: 'requests',
    admin_reply: 'contact',
    pb_credit: 'projects',
    affiliate_update: 'affiliate',
    payout_update: 'affiliate',
    affiliate_bonus: 'affiliate',
    affiliate_cycle: 'affiliate',
  };
  return screens[kind] ?? null;
}

/** The template a post's notice asks for: the chosen type, else an event invites and anything else is a message. */
export function noticeTemplate(post: { kind?: string | null; notice?: NoticeType | null }): string {
  return NOTICE_TEMPLATES[post.notice ?? (post.kind === 'event' ? 'event' : 'message')];
}

/** The template of that language: an exact code first, then a regional one (en_US for en), APPROVED before the rest. */
export function pickTemplate(templates: WaTemplate[], lang: WaLang): WaTemplate | null {
  const matches = templates.filter((template) => template.language === lang || template.language.startsWith(`${lang}_`));
  const rank = (template: WaTemplate): number => (template.status === 'APPROVED' ? 0 : 2) + (template.language === lang ? 0 : 1);
  return [...matches].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

const PLACEHOLDER = /\{\{\s*(\d+)\s*\}\}/g;
const PLACEHOLDER_ONCE = /\{\{\s*\d+\s*\}\}/;

function highestIndex(text: string | undefined): number {
  let highest = 0;
  for (const match of (text ?? '').matchAll(PLACEHOLDER)) highest = Math.max(highest, Number(match[1]));
  return highest;
}

/**
 * Maps our values onto the template's real body: the body may use fewer variables than we hold (extra ones are dropped),
 * never more. A variable in the header or in a URL button, or named variables, are not filled by this sender.
 */
export function fitParams(template: WaTemplate, params: string[], options: { urlButton?: boolean } = {}): string[] | null {
  if (template.parameter_format && template.parameter_format.toUpperCase() === 'NAMED') return null;
  let needed = 0;
  for (const component of template.components) {
    const type = component.type.toUpperCase();
    if (type === 'BODY') needed = highestIndex(component.text);
    else if (type === 'HEADER' && (component.format ?? 'TEXT').toUpperCase() !== 'TEXT') return null;
    else if (type === 'HEADER' && highestIndex(component.text) > 0) return null;
    else if (type === 'BUTTONS' && !options.urlButton && (component.buttons ?? []).some((button) => highestIndex(button.url) > 0)) return null;
  }
  if (needed > params.length) return null;
  return params.slice(0, needed);
}

/**
 * M204 (club_invoice): the value of a template's one URL-button variable. The template fixes the address up to `{{1}}`
 * (`https://api.vibesholdingsa.com/pay/invoice/{{1}}`), so `link` must begin with that part: the TEST server's own links
 * do not, and then the template is not used at all rather than sending a member to a page that does not exist.
 * undefined = the template has no such button; null = it has one and `link` does not fit it.
 */
export function urlButtonValue(template: WaTemplate, link: string | null | undefined): string | null | undefined {
  const urls = template.components.filter((component) => component.type.toUpperCase() === 'BUTTONS').flatMap((component) => (component.buttons ?? []).map((button) => button.url ?? ''));
  const withVariable = urls.filter((url) => highestIndex(url) > 0);
  if (!withVariable.length) return undefined;
  const pattern = withVariable[0] ?? '';
  // The sender fills the first button only, and one variable only.
  if (withVariable.length > 1 || urls[0] !== pattern || highestIndex(pattern) > 1) return null;
  const fixed = pattern.slice(0, pattern.search(PLACEHOLDER_ONCE));
  const value = String(link ?? '');
  if (!value.startsWith(fixed) || pattern.replace(PLACEHOLDER_ONCE, '') !== fixed) return null;
  const rest = value.slice(fixed.length).trim();
  return rest && !/\s/.test(rest) ? rest : null;
}

/** The pure decision behind every send: WhatsApp when it can be done properly, otherwise the e-mail fallback with the reason. */
export function planDelivery(input: {
  enabled: boolean;
  phone: string | null;
  kind: WaKind;
  lang: WaLang;
  vars: TemplateVars;
  /** undefined = the lookup itself failed; null = no template of that language exists. */
  template: WaTemplate | null | undefined;
}): DeliveryPlan {
  if (!input.enabled) return { use: 'fallback', reason: 'whatsapp_disabled' };
  if (!input.phone) return { use: 'fallback', reason: 'no_phone' };
  if (input.template === undefined) return { use: 'fallback', reason: 'template_lookup_failed' };
  if (input.template === null) return { use: 'fallback', reason: 'template_not_found' };
  if (input.template.status !== 'APPROVED') return { use: 'fallback', reason: 'template_not_approved' };
  const button = urlButtonValue(input.template, input.vars.buttonLink);
  if (button === null) return { use: 'fallback', reason: 'template_mismatch' };
  const params = fitParams(input.template, buildBodyParams(input.kind, input.vars, input.lang), { urlButton: button !== undefined });
  if (!params) return { use: 'fallback', reason: 'template_mismatch' };
  return { use: 'whatsapp', template: input.template.name, language: input.template.language, params, ...(button ? { button } : {}) };
}
