import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';

import { RequestError } from '../auth/guard.js';
import { DAY_MS, hubTime } from '../riyadh.js';
import type { PublicProject } from './types.js';

/**
 * Projects Bank bridge (plugin 39.0, docs/BRIDGE_V2.md 2): `POST {PB_BRIDGE_URL}/{op}` with the header-only key.
 * PB keeps no balance and cannot ask the hub, so every member call carries the member's period as the hub reports it.
 * Founder contact data exists only in the answer of `unlock` for that member (CLAUDE.md rule 4): nothing here stores it.
 */
export type PbMember = { contact_id: number; member_end: string; member_days: number; name: string; email: string; phone: string };
export type PbBalanceLite = { credits: number; granted: number; used: number; left: number };
export type PbBalance = PbBalanceLite & { period_start: string; unlocked: number[] };
export type PbContact = { whatsapp: string; email: string; website: string; pitch_url: string };
export type PbUnlock = { already: boolean; left: number; contact: PbContact };
export type PbUnlockRow = { contact_id: number; pid: number; title: string; name: string; unlocked_at: string };
export type PbGrantInput = { contactId: number; amount: number; note: string; actor: string; member?: PbMember };

/**
 * M340 — project control from the dashboard (plugin 39.10, `inc/project-admin.php`). The list rows carry public fields only;
 * `PbProjectFull` adds the founder's contact data and the pitch deck for a dashboard Admin and never reaches the app (rule 4).
 */
export type PbTerm = { slug: string; name: string };
export type PbTermOption = PbTerm & { count: number };
export type PbProjectGroup = 'all' | 'publish' | 'hidden' | 'trash';
export type PbProjectRow = {
  id: number;
  status: string;
  number: string;
  title: string;
  title_en: string;
  company_name: string;
  sectors: PbTerm[];
  stages: PbTerm[];
  golden: boolean;
  featured_order: number;
  has_pitch: boolean;
  views: number;
  image: string;
  url: string;
  created: string;
  modified: string;
};
export type PbProjectFull = PbProjectRow & {
  excerpt: string;
  excerpt_en: string;
  details: string;
  details_en: string;
  company_name_en: string;
  founder_name: string;
  founder_name_en: string;
  golden_partner_url: string;
  whatsapp: string;
  email: string;
  website: string;
  pitch: { id: number; url: string; name: string } | null;
  thumbnail: { id: number; url: string } | null;
  gallery: { id: number; url: string }[];
};
export type PbProjectList = { items: PbProjectRow[]; counts: { publish: number; hidden: number; trash: number }; sectors: PbTermOption[]; stages: PbTermOption[] };
/** Only the fields that are present change on the site. */
export type PbProjectFields = Partial<{
  title: string;
  excerpt: string;
  status: 'publish' | 'draft';
  title_en: string;
  excerpt_en: string;
  details: string;
  details_en: string;
  company_name: string;
  company_name_en: string;
  founder_name: string;
  founder_name_en: string;
  number: string;
  golden: boolean;
  featured_order: number;
  golden_partner_url: string;
  whatsapp: string;
  email: string;
  website: string;
  sectors: string[];
  stages: string[];
  /** Remove or reorder only: attachment ids already in the project's gallery. */
  gallery: number[];
  pitch_remove: boolean;
  thumbnail_remove: boolean;
  /** A new main picture: base64 (JPEG / PNG / WebP). */
  image: { name: string; data: string };
}>;
export type PbProjectSaved = { project: PbProjectFull; /** The site's founder-membership gate kept the project unpublished, and why. */ gate?: string };

export interface PbBridge {
  readonly mode: 'live' | 'mock' | 'off';
  ping(): Promise<{ version: string }>;
  balance(member: PbMember): Promise<PbBalance>;
  /** At most 200 members per call; the answer is keyed by contact id. */
  balances(members: PbMember[]): Promise<Record<string, PbBalanceLite>>;
  unlock(member: PbMember, pid: number): Promise<PbUnlock>;
  grant(input: PbGrantInput): Promise<{ granted: number; left: number }>;
  unlocks(query: { page: number; perPage: number; contactId?: number }): Promise<{ total: number; items: PbUnlockRow[] }>;
  /** M340: every project of the site, whatever its state (published, hidden, trash). */
  projects(group: PbProjectGroup): Promise<PbProjectList>;
  projectGet(pid: number): Promise<{ project: PbProjectFull; sectors: PbTermOption[]; stages: PbTermOption[] }>;
  projectUpdate(pid: number, fields: PbProjectFields, actor: string): Promise<PbProjectSaved>;
  projectTrash(pid: number, actor: string): Promise<{ status: string; already: boolean }>;
  projectRestore(pid: number, actor: string): Promise<{ status: string; already: boolean; gate?: string }>;
  /** For good, and only for a project already in the trash. */
  projectDelete(pid: number, actor: string): Promise<{ deleted: boolean; files: number }>;
}

export const PB_BATCH = 200;
const TIMEOUT_MS = 15_000;
const NOT_SUPPORTED = 'حدّث إضافة بنك المشاريع إلى 39.0';
/** A plugin before 39.10 has the bridge but not the project ops: it answers `unknown_op`. */
const PROJECT_OPS_NOT_SUPPORTED = 'التحكم في المشاريع يحتاج إضافة بنك المشاريع 39.10 أو أحدث على الموقع — ارفع أحدث نسخة ثم أعد المحاولة';
const PROJECT_TIMEOUT_MS = 40_000;

const count = z.coerce.number().int();
const text = z.string().catch('');
const flag = z.coerce.boolean().catch(false);
const termSchema = z.object({ slug: text, name: text });
const termOptions = z.array(termSchema.extend({ count: count.catch(0) })).catch([]);
const projectRowSchema = z.object({
  id: count,
  status: text,
  number: z.coerce.string().catch(''),
  title: text,
  title_en: text,
  company_name: text,
  sectors: z.array(termSchema).catch([]),
  stages: z.array(termSchema).catch([]),
  golden: flag,
  featured_order: count.catch(0),
  has_pitch: flag,
  views: count.catch(0),
  image: text,
  url: text,
  created: text,
  modified: text,
});
const projectFullSchema = projectRowSchema.extend({
  excerpt: text,
  excerpt_en: text,
  details: text,
  details_en: text,
  company_name_en: text,
  founder_name: text,
  founder_name_en: text,
  golden_partner_url: text,
  whatsapp: text,
  email: text,
  website: text,
  pitch: z.object({ id: count, url: text, name: text }).nullable().catch(null),
  thumbnail: z.object({ id: count, url: text }).nullable().catch(null),
  gallery: z.array(z.object({ id: count, url: text })).catch([]),
});
const liteSchema = z.object({ credits: count, granted: count.catch(0), used: count, left: count });
const schemas = {
  ping: z.object({ version: z.coerce.string().max(40) }),
  balance: liteSchema.extend({ period_start: text, unlocked: z.array(count).catch([]) }),
  balances: z.object({ items: z.record(z.string(), liteSchema).catch({}) }),
  unlock: z.object({ already: z.coerce.boolean().catch(false), left: count, contact: z.object({ whatsapp: text, email: text, website: text, pitch_url: text }) }),
  grant: z.object({ granted: count, left: count }),
  unlocks: z.object({ total: count, items: z.array(z.object({ contact_id: count, pid: count, title: text, name: text, unlocked_at: text })).catch([]) }),
  projects: z.object({ items: z.array(projectRowSchema), counts: z.object({ publish: count.catch(0), hidden: count.catch(0), trash: count.catch(0) }), sectors: termOptions, stages: termOptions }),
  project_get: z.object({ project: projectFullSchema, sectors: termOptions, stages: termOptions }),
  project_update: z.object({ project: projectFullSchema, gate: z.string().optional() }),
  project_trash: z.object({ status: text, already: z.coerce.boolean().catch(false) }),
  project_restore: z.object({ status: text, already: z.coerce.boolean().catch(false), gate: z.string().optional() }),
  project_delete: z.object({ deleted: z.coerce.boolean(), files: count.catch(0) }),
};
type Op = keyof typeof schemas;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * WordPress may print a PHP notice around the JSON; the answer itself is still in there. The text is never kept or
 * logged, only its length.
 */
function parseAnswer(raw: string): { value: unknown; parsed: boolean; length: number } {
  const candidates = [raw, raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)];
  for (const candidate of candidates) {
    try {
      return { value: JSON.parse(candidate) as unknown, parsed: true, length: raw.length };
    } catch {
      // Not JSON: the next candidate, then handled by the caller.
    }
  }
  return { value: null, parsed: false, length: raw.length };
}

type LiveOptions = { url: string; key: string; log: FastifyBaseLogger; fetchImpl?: typeof fetch };

export class LivePbBridge implements PbBridge {
  readonly mode = 'live' as const;
  private readonly base: string;

  constructor(private readonly options: LiveOptions) {
    this.base = options.url.replace(/\/+$/, '');
  }

  private async call<K extends Op>(op: K, body: Record<string, unknown>, timeoutMs = TIMEOUT_MS): Promise<z.infer<(typeof schemas)[K]>> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${this.base}/${op}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8', accept: 'application/json', 'x-pb-bridge-key': this.options.key, 'user-agent': 'InvestorsClubServer/0.1' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      this.options.log.warn({ op, err: error }, 'Projects Bank bridge unreachable');
      throw new RequestError('pb_unreachable', 'تعذّر الاتصال ببنك المشاريع الآن، حاول بعد قليل', 502);
    }
    const answer = parseAnswer(await response.text());
    const json = answer.value;
    if (response.ok && isRecord(json) && json.ok === true) {
      const parsed = schemas[op].safeParse(json);
      if (parsed.success) return parsed.data as z.infer<(typeof schemas)[K]>;
      this.options.log.error({ op, issues: parsed.error.issues.slice(0, 3).map((issue) => ({ path: issue.path.join('.'), code: issue.code })) }, 'unexpected Projects Bank bridge answer');
      throw new RequestError('pb_error', 'استجابة غير متوقعة من بنك المشاريع', 502);
    }
    if (isRecord(json) && typeof json.code === 'string') {
      const data = isRecord(json.data) ? json.data : {};
      const status = typeof data.status === 'number' && data.status >= 400 ? data.status : response.status >= 400 ? response.status : 400;
      // A plugin older than 39.0 has no bridge routes at all.
      if (json.code === 'rest_no_route') throw new RequestError('pb_not_supported', NOT_SUPPORTED, 501);
      if (json.code === 'unknown_op' && op.startsWith('project')) throw new RequestError('pb_not_supported', PROJECT_OPS_NOT_SUPPORTED, 501);
      if (json.code === 'forbidden' || json.code === 'unauthorized' || json.code === 'rest_forbidden') {
        this.options.log.error({ op, status }, 'Projects Bank rejected the bridge key');
        throw new RequestError('pb_config', 'إعداد الربط ببنك المشاريع غير صحيح، أبلغ الإدارة', 502);
      }
      throw new RequestError(json.code, typeof json.message === 'string' && json.message ? json.message : 'تعذّر تنفيذ الطلب', status);
    }
    // Never the body: the answers of `unlock` and `project_get` are the founder's contact data (rule 4), and logs are kept.
    this.options.log.error({ op, status: response.status, length: answer.length, json: answer.parsed }, 'unexpected Projects Bank bridge answer');
    throw new RequestError('pb_error', 'استجابة غير متوقعة من بنك المشاريع', 502);
  }

  ping(): Promise<{ version: string }> {
    return this.call('ping', {});
  }

  balance(member: PbMember): Promise<PbBalance> {
    return this.call('balance', { member });
  }

  async balances(members: PbMember[]): Promise<Record<string, PbBalanceLite>> {
    if (!members.length) return {};
    return (await this.call('balances', { members: members.slice(0, PB_BATCH) })).items;
  }

  unlock(member: PbMember, pid: number): Promise<PbUnlock> {
    return this.call('unlock', { member, pid });
  }

  grant(input: PbGrantInput): Promise<{ granted: number; left: number }> {
    // `member` is an extra beside the contract's fields: it lets the plugin file the grant under the right membership year.
    return this.call('grant', { contact_id: input.contactId, amount: input.amount, note: input.note, actor: input.actor, ...(input.member ? { member: input.member } : {}) });
  }

  unlocks(query: { page: number; perPage: number; contactId?: number }): Promise<{ total: number; items: PbUnlockRow[] }> {
    return this.call('unlocks', { page: query.page, per_page: query.perPage, ...(query.contactId ? { contact_id: query.contactId } : {}) });
  }

  projects(group: PbProjectGroup): Promise<PbProjectList> {
    return this.call('projects', { status: group }, PROJECT_TIMEOUT_MS);
  }

  projectGet(pid: number): Promise<{ project: PbProjectFull; sectors: PbTermOption[]; stages: PbTermOption[] }> {
    return this.call('project_get', { pid });
  }

  async projectUpdate(pid: number, fields: PbProjectFields, actor: string): Promise<PbProjectSaved> {
    const answer = await this.call('project_update', { pid, fields, actor }, PROJECT_TIMEOUT_MS);
    return { project: answer.project, ...(answer.gate ? { gate: answer.gate } : {}) };
  }

  projectTrash(pid: number, actor: string): Promise<{ status: string; already: boolean }> {
    return this.call('project_trash', { pid, actor });
  }

  async projectRestore(pid: number, actor: string): Promise<{ status: string; already: boolean; gate?: string }> {
    const answer = await this.call('project_restore', { pid, actor });
    return { status: answer.status, already: answer.already, ...(answer.gate ? { gate: answer.gate } : {}) };
  }

  projectDelete(pid: number, actor: string): Promise<{ deleted: boolean; files: number }> {
    return this.call('project_delete', { pid, actor }, PROJECT_TIMEOUT_MS);
  }
}

/** The live hub without a bridge key: every call says so, and the callers show it per section. */
export class OffPbBridge implements PbBridge {
  readonly mode = 'off' as const;

  private fail(): never {
    throw new RequestError('pb_not_configured', 'ربط بنك المشاريع غير مفعّل على الخادم بعد', 501);
  }

  async ping(): Promise<{ version: string }> {
    return this.fail();
  }
  async balance(): Promise<PbBalance> {
    return this.fail();
  }
  async balances(): Promise<Record<string, PbBalanceLite>> {
    return this.fail();
  }
  async unlock(): Promise<PbUnlock> {
    return this.fail();
  }
  async grant(): Promise<{ granted: number; left: number }> {
    return this.fail();
  }
  async unlocks(): Promise<{ total: number; items: PbUnlockRow[] }> {
    return this.fail();
  }
  async projects(): Promise<PbProjectList> {
    return this.fail();
  }
  async projectGet(): Promise<{ project: PbProjectFull; sectors: PbTermOption[]; stages: PbTermOption[] }> {
    return this.fail();
  }
  async projectUpdate(): Promise<PbProjectSaved> {
    return this.fail();
  }
  async projectTrash(): Promise<{ status: string; already: boolean }> {
    return this.fail();
  }
  async projectRestore(): Promise<{ status: string; already: boolean; gate?: string }> {
    return this.fail();
  }
  async projectDelete(): Promise<{ deleted: boolean; files: number }> {
    return this.fail();
  }
}

export const MOCK_PB_VERSION = '39.0-mock';
const MOCK_CREDITS = 5;

type MockRow = { contactId: number; pid: number; title: string; name: string; at: number };
type MockGrant = { contactId: number; amount: number; at: number };
type MockOptions = { projects: { get(id: number): PublicProject | null; all?(): PublicProject[] }; demo?: boolean };

/**
 * In-memory stand-in (never in production): the plugin's rules over its own unlock and grant rows. The founder
 * contact data it answers is invented. `demo` gives the seeded hub members a believable usage for the dashboard.
 */
export class MockPbBridge implements PbBridge {
  readonly mode = 'mock' as const;
  private readonly rows: MockRow[] = [];
  private readonly grants: MockGrant[] = [];
  private readonly demoSeen = new Set<number>();
  /** M340: a project's state once the dashboard touched it; the feed snapshot itself never changes in the mock. */
  private readonly touched = new Map<number, PbProjectFull>();
  private readonly gone = new Set<number>();

  constructor(private readonly options: MockOptions) {}

  async ping(): Promise<{ version: string }> {
    return { version: MOCK_PB_VERSION };
  }

  private static periodStart(member: PbMember): number {
    const end = Date.parse(`${member.member_end}T00:00:00+03:00`);
    return Number.isNaN(end) || member.member_days <= 0 ? 0 : end - member.member_days * DAY_MS;
  }

  private static active(member: PbMember, now: number): boolean {
    // No end date = a member from the hub's pre-approval list, who never expires.
    if (!member.member_end) return member.member_days > 0;
    return Date.parse(`${member.member_end}T23:59:59+03:00`) >= now;
  }

  private demo(member: PbMember, now: number): void {
    if (!this.options.demo || this.demoSeen.has(member.contact_id)) return;
    this.demoSeen.add(member.contact_id);
    for (let index = 0; index < member.contact_id % 4; index += 1) {
      this.rows.push({ contactId: member.contact_id, pid: 900_000 + member.contact_id * 10 + index, title: `مشروع تجريبي ${index + 1}`, name: member.name, at: now - (index + 1) * 3 * DAY_MS });
    }
  }

  private lite(member: PbMember, now: number): PbBalanceLite {
    this.demo(member, now);
    const start = MockPbBridge.periodStart(member);
    const used = this.rows.filter((row) => row.contactId === member.contact_id && row.at >= start).length;
    const granted = this.grants.filter((grant) => grant.contactId === member.contact_id && grant.at >= start).reduce((sum, grant) => sum + grant.amount, 0);
    return { credits: MOCK_CREDITS, granted, used, left: Math.max(0, MOCK_CREDITS + granted - used) };
  }

  async balance(member: PbMember, now = Date.now()): Promise<PbBalance> {
    const start = MockPbBridge.periodStart(member);
    return { ...this.lite(member, now), period_start: start ? hubTime(start) : '', unlocked: this.rows.filter((row) => row.contactId === member.contact_id).map((row) => row.pid) };
  }

  async balances(members: PbMember[], now = Date.now()): Promise<Record<string, PbBalanceLite>> {
    return Object.fromEntries(members.slice(0, PB_BATCH).map((member) => [String(member.contact_id), this.lite(member, now)]));
  }

  async unlock(member: PbMember, pid: number, now = Date.now()): Promise<PbUnlock> {
    const project = this.options.projects.get(pid);
    if (!project) throw new RequestError('not_found', 'المشروع غير موجود', 404);
    if (!MockPbBridge.active(member, now)) throw new RequestError('not_member', 'هذه الميزة لأعضاء النادي المشتركين', 403);
    const contact: PbContact = {
      whatsapp: `+9665${String(10_000_000 + (pid % 89_999_999)).padStart(8, '0')}`,
      email: `founder${pid}@example.com`,
      website: `https://example.com/projects/${pid}`,
      pitch_url: project.hasPitchDeck && !project.isGolden ? `https://example.com/pitch/${pid}.pdf` : '',
    };
    const balance = this.lite(member, now);
    // Golden projects cost nothing and write no row.
    if (project.isGolden) return { already: false, left: balance.left, contact };
    if (this.rows.some((row) => row.contactId === member.contact_id && row.pid === pid)) return { already: true, left: balance.left, contact };
    if (balance.left <= 0) throw new RequestError('no_credit', 'انتهى رصيدك في بنك المشاريع لهذا العام', 402);
    this.rows.push({ contactId: member.contact_id, pid, title: project.title, name: member.name, at: now });
    return { already: false, left: balance.left - 1, contact };
  }

  async grant(input: PbGrantInput, now = Date.now()): Promise<{ granted: number; left: number }> {
    const member: PbMember = input.member ?? { contact_id: input.contactId, member_end: '', member_days: 0, name: '', email: '', phone: '' };
    const before = this.lite(member, now);
    // The allowance never drops below what the member already used.
    if (MOCK_CREDITS + before.granted + input.amount < before.used) throw new RequestError('below_used', 'لا يمكن خفض الرصيد إلى أقل مما استُخدم', 400);
    this.grants.push({ contactId: input.contactId, amount: input.amount, at: now });
    const after = this.lite(member, now);
    return { granted: after.granted, left: after.left };
  }

  async unlocks(query: { page: number; perPage: number; contactId?: number }): Promise<{ total: number; items: PbUnlockRow[] }> {
    const rows = this.rows.filter((row) => !query.contactId || row.contactId === query.contactId).sort((a, b) => b.at - a.at);
    const items = rows.slice((query.page - 1) * query.perPage, query.page * query.perPage).map((row) => ({ contact_id: row.contactId, pid: row.pid, title: row.title, name: row.name, unlocked_at: hubTime(row.at) }));
    return { total: rows.length, items };
  }

  private fromFeed(project: PublicProject): PbProjectFull {
    const pid = project.id;
    return {
      id: pid,
      status: 'publish',
      number: project.number ?? '',
      title: project.title,
      title_en: project.titleEn ?? '',
      company_name: project.companyName ?? '',
      sectors: project.sector ? [project.sector] : [],
      stages: project.stage ? [{ slug: project.stage.slug, name: project.stage.name }] : [],
      golden: project.isGolden,
      featured_order: project.featuredOrder ?? 0,
      has_pitch: project.hasPitchDeck,
      views: project.viewsCount,
      image: project.image ?? '',
      url: `https://example.com/projects/${pid}`,
      created: project.modifiedAt ?? '',
      modified: project.modifiedAt ?? '',
      excerpt: project.excerpt ?? '',
      excerpt_en: project.excerptEn ?? '',
      details: project.details ?? '',
      details_en: project.detailsEn ?? '',
      company_name_en: project.companyNameEn ?? '',
      founder_name: `مؤسس المشروع ${pid}`,
      founder_name_en: '',
      golden_partner_url: project.goldenPartnerUrl ?? '',
      // Invented, like the answer of `unlock`.
      whatsapp: `+9665${String(10_000_000 + (pid % 89_999_999)).padStart(8, '0')}`,
      email: `founder${pid}@example.com`,
      website: `https://example.com/projects/${pid}`,
      pitch: project.hasPitchDeck ? { id: pid * 10 + 9, url: `https://example.com/pitch/${pid}.pdf`, name: `pitch-${pid}.pdf` } : null,
      thumbnail: project.image ? { id: pid * 10, url: project.image } : null,
      gallery: project.gallery.map((url, index) => ({ id: pid * 10 + 1 + index, url })),
    };
  }

  private every(): PbProjectFull[] {
    const ids = new Set<number>([...(this.options.projects.all?.() ?? []).map((project) => project.id), ...this.touched.keys()]);
    return [...ids].flatMap((id) => this.one(id) ?? []).sort((a, b) => b.modified.localeCompare(a.modified) || b.id - a.id);
  }

  private one(pid: number): PbProjectFull | null {
    if (this.gone.has(pid)) return null;
    const touched = this.touched.get(pid);
    if (touched) return touched;
    const project = this.options.projects.get(pid);
    return project ? this.fromFeed(project) : null;
  }

  private need(pid: number): PbProjectFull {
    const project = this.one(pid);
    if (!project) throw new RequestError('not_found', 'المشروع غير موجود', 404);
    return project;
  }

  private terms(key: 'sectors' | 'stages'): PbTermOption[] {
    const map = new Map<string, PbTermOption>();
    for (const project of this.every()) {
      for (const term of project[key]) {
        const known = map.get(term.slug) ?? { ...term, count: 0 };
        if (project.status === 'publish') known.count += 1;
        map.set(term.slug, known);
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'));
  }

  async projects(group: PbProjectGroup): Promise<PbProjectList> {
    const all = this.every();
    const groupOf = (status: string): PbProjectGroup => (status === 'publish' ? 'publish' : status === 'trash' ? 'trash' : 'hidden');
    const counts = { publish: 0, hidden: 0, trash: 0 };
    for (const project of all) counts[groupOf(project.status) as 'publish' | 'hidden' | 'trash'] += 1;
    const items = all
      .filter((project) => group === 'all' || groupOf(project.status) === group)
      .map(({ id, status, number, title, title_en, company_name, sectors, stages, golden, featured_order, has_pitch, views, image, url, created, modified }) => ({ id, status, number, title, title_en, company_name, sectors, stages, golden, featured_order, has_pitch, views, image, url, created, modified }));
    return { items, counts, sectors: this.terms('sectors'), stages: this.terms('stages') };
  }

  async projectGet(pid: number): Promise<{ project: PbProjectFull; sectors: PbTermOption[]; stages: PbTermOption[] }> {
    return { project: this.need(pid), sectors: this.terms('sectors'), stages: this.terms('stages') };
  }

  /** The plugin's rules that the dashboard shows as messages: a title is required, a real e-mail, a number nobody else holds, known terms. */
  async projectUpdate(pid: number, fields: PbProjectFields, _actor: string, now = Date.now()): Promise<PbProjectSaved> {
    const current = this.need(pid);
    if (current.status === 'trash') throw new RequestError('in_trash', 'المشروع في المحذوفات — استرجعه أولًا ثم عدّله', 409);
    const { sectors, stages, gallery, pitch_remove: pitchRemove, thumbnail_remove: thumbnailRemove, image, number, title, email, ...plain } = fields;
    const next: PbProjectFull = { ...current, ...plain, modified: new Date(now).toISOString() };
    if (title !== undefined) {
      if (!title.trim()) throw new RequestError('bad_title', 'اسم المشروع مطلوب', 400);
      next.title = title.trim();
    }
    if (email !== undefined) {
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new RequestError('bad_email', 'بريد المؤسس غير صحيح', 400);
      next.email = email;
    }
    if (number !== undefined) {
      if (number && !/^[1-9]\d*$/.test(number)) throw new RequestError('bad_number', 'رقم المشروع غير صحيح', 400);
      if (number && this.every().some((other) => other.id !== pid && other.status !== 'trash' && other.number === number)) throw new RequestError('number_taken', 'رقم المشروع مستخدم في مشروع آخر', 409);
      next.number = number;
    }
    const pick = (key: 'sectors' | 'stages', slugs: string[], code: string, message: string): PbTerm[] =>
      slugs.map((slug) => {
        const term = this.terms(key).find((option) => option.slug === slug);
        if (!term) throw new RequestError(code, message, 400);
        return { slug: term.slug, name: term.name };
      });
    if (sectors) next.sectors = pick('sectors', sectors, 'bad_sector', 'القطاع غير موجود في الموقع');
    if (stages) next.stages = pick('stages', stages, 'bad_stage', 'المرحلة غير موجودة في الموقع');
    if (gallery) {
      if (gallery.some((id) => !current.gallery.some((picture) => picture.id === id))) throw new RequestError('bad_gallery', 'صورة ليست من صور هذا المشروع', 400);
      next.gallery = gallery.flatMap((id) => current.gallery.find((picture) => picture.id === id) ?? []);
    }
    if (pitchRemove) next.pitch = null;
    if (thumbnailRemove) next.thumbnail = null;
    if (image) {
      const data = image.data.includes('base64,') ? image.data : `data:image/jpeg;base64,${image.data}`;
      next.thumbnail = { id: now, url: data };
    }
    next.has_pitch = next.pitch !== null;
    next.image = next.thumbnail?.url ?? next.gallery[0]?.url ?? '';
    if (next.golden && !next.featured_order) next.featured_order = 10;
    next.url = next.status === 'publish' ? `https://example.com/projects/${pid}` : '';
    this.touched.set(pid, next);
    return { project: next };
  }

  /** The state a trashed project returns to. */
  private readonly beforeTrash = new Map<number, string>();

  async projectTrash(pid: number, _actor = ''): Promise<{ status: string; already: boolean }> {
    const current = this.need(pid);
    if (current.status === 'trash') return { status: 'trash', already: true };
    this.beforeTrash.set(pid, current.status);
    this.touched.set(pid, { ...current, status: 'trash', url: '' });
    return { status: 'trash', already: false };
  }

  async projectRestore(pid: number, _actor = ''): Promise<{ status: string; already: boolean; gate?: string }> {
    const current = this.need(pid);
    if (current.status !== 'trash') return { status: current.status, already: true };
    const status = this.beforeTrash.get(pid) ?? 'publish';
    this.touched.set(pid, { ...current, status, url: status === 'publish' ? `https://example.com/projects/${pid}` : '' });
    return { status, already: false };
  }

  async projectDelete(pid: number, _actor = ''): Promise<{ deleted: boolean; files: number }> {
    const current = this.need(pid);
    if (current.status !== 'trash') throw new RequestError('not_in_trash', 'الحذف النهائي لمشروع في المحذوفات فقط — انقله إلى المحذوفات أولًا', 409);
    this.gone.add(pid);
    this.touched.delete(pid);
    return { deleted: true, files: current.gallery.length + (current.pitch ? 1 : 0) };
  }
}
