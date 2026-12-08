import { RequestError } from '../auth/guard.js';
import type { AppLang } from '../lang.js';
import type { BriefEdit, BriefEditInput, BriefService, ProjectBrief } from './brief.js';
import type { PbBridge, PbProjectFields, PbProjectFull, PbProjectList, PbProjectRow, PbTerm, PbTermOption } from './bridge.js';
import type { ProjectsService } from './service.js';
import { normalizeForSearch } from './text.js';

/**
 * M340 (owner, 2026-12-08: «يظهر كل المشاريع في داشبورد… اعدل كل شئ في اي مشروع واقدر احذفه خالص… لازم ينحذف كمان من
 * الموقع»): the dashboard's «بنك المشاريع». Every read and write goes to the Projects Bank SITE through the bridge
 * (plugin 39.10) — the server keeps no copy of a project to edit, so the site, the app and the dashboard never differ.
 * The only thing kept here is the management's wording of the adviser's brief (`brief.ts`), which is not on the site.
 * Founder contact data and the pitch deck are answered to a dashboard Admin only; nothing here feeds an app route (rule 4).
 */
export type AdminProjectState = 'publish' | 'hidden' | 'trash';
export type AdminProjectRow = {
  id: number;
  state: AdminProjectState;
  number: string;
  title: string;
  titleEn: string;
  company: string;
  sectors: PbTerm[];
  stages: PbTerm[];
  golden: boolean;
  featuredOrder: number;
  hasPitch: boolean;
  views: number;
  image: string | null;
  url: string;
  modifiedAt: string;
  /** The app shows it now (it is in the feed snapshot). */
  inApp: boolean;
  /** The management typed over the adviser's brief. */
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
export type AdminProjectsQuery = { q?: string; sector?: string; stage?: string; state: AdminProjectState | 'all'; golden?: boolean; sort: 'recent' | 'number' | 'views'; page: number; limit: number };
export type AdminProjectsPage = { items: AdminProjectRow[]; total: number; page: number; limit: number; hasMore: boolean; counts: PbProjectList['counts']; sectors: PbTermOption[]; stages: PbTermOption[] };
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
  /** A new main picture as a data URL or bare base64. */
  image: string;
}>;
type BriefPart = { summary: string; strengths: string[]; risks: string[] };
export type AdminBriefLang = { auto: BriefPart; edit: BriefEdit | null; shown: BriefPart; source: ProjectBrief['source'] };
export type AdminBrief = { available: false } | { available: true; ar: AdminBriefLang; en: AdminBriefLang };

type Deps = { pb: PbBridge; projects: ProjectsService; brief: BriefService; publicUrl?: string };

const LIST_TTL_MS = 15_000;
const stateOf = (status: string): AdminProjectState => (status === 'publish' ? 'publish' : status === 'trash' ? 'trash' : 'hidden');
const part = (brief: ProjectBrief): BriefPart => ({ summary: brief.summary, strengths: brief.strengths, risks: brief.risks });

export class ProjectsAdminService {
  private cached: { at: number; list: PbProjectList } | null = null;

  constructor(private readonly deps: Deps) {}

  /** One bridge call serves every tab, filter and page for a few seconds; any write drops it. */
  private async everything(now = Date.now()): Promise<PbProjectList> {
    if (this.cached && now - this.cached.at < LIST_TTL_MS) return this.cached.list;
    const list = await this.deps.pb.projects('all');
    this.cached = { at: now, list };
    return list;
  }

  private row(raw: PbProjectRow, edited: Set<number>): AdminProjectRow {
    const inApp = raw.status === 'publish' && this.deps.projects.get(raw.id) !== null;
    // The site's pictures go through the server's own proxy when the app shows the project (images.ts says why);
    // `v` makes the browser drop its copy when the project changed.
    const proxied = inApp && this.deps.publicUrl && this.deps.projects.get(raw.id)?.image ? `${this.deps.publicUrl}/img/pb/${raw.id}?v=${encodeURIComponent(raw.modified)}` : null;
    return {
      id: raw.id,
      state: stateOf(raw.status),
      number: raw.number,
      title: raw.title,
      titleEn: raw.title_en,
      company: raw.company_name,
      sectors: raw.sectors,
      stages: raw.stages,
      golden: raw.golden,
      featuredOrder: raw.featured_order,
      hasPitch: raw.has_pitch,
      views: raw.views,
      image: proxied ?? (raw.image || null),
      url: raw.url,
      modifiedAt: raw.modified,
      inApp,
      briefEdited: edited.has(raw.id),
    };
  }

  private full(raw: PbProjectFull, edited: Set<number>): AdminProject {
    return {
      ...this.row(raw, edited),
      excerpt: raw.excerpt,
      excerptEn: raw.excerpt_en,
      details: raw.details,
      detailsEn: raw.details_en,
      companyEn: raw.company_name_en,
      founderName: raw.founder_name,
      founderNameEn: raw.founder_name_en,
      goldenPartnerUrl: raw.golden_partner_url,
      whatsapp: raw.whatsapp,
      email: raw.email,
      website: raw.website,
      pitch: raw.pitch ? { name: raw.pitch.name, url: raw.pitch.url } : null,
      thumbnail: raw.thumbnail,
      gallery: raw.gallery,
    };
  }

  async list(query: AdminProjectsQuery): Promise<AdminProjectsPage> {
    const list = await this.everything();
    const edited = new Set(await this.deps.brief.editedIds());
    let rows = list.items;
    if (query.state !== 'all') rows = rows.filter((row) => stateOf(row.status) === query.state);
    if (query.sector) rows = rows.filter((row) => row.sectors.some((term) => term.slug === query.sector));
    if (query.stage) rows = rows.filter((row) => row.stages.some((term) => term.slug === query.stage));
    if (query.golden !== undefined) rows = rows.filter((row) => row.golden === query.golden);
    if (query.q) {
      const terms = normalizeForSearch(query.q).split(' ').filter(Boolean);
      rows = rows.filter((row) => {
        const text = normalizeForSearch([row.number, row.title, row.title_en, row.company_name, ...row.sectors.map((term) => term.name), ...row.stages.map((term) => term.name)].join(' '));
        return terms.every((term) => text.includes(term));
      });
    }
    const sorted = [...rows];
    if (query.sort === 'number') sorted.sort((a, b) => (Number(b.number) || 0) - (Number(a.number) || 0) || b.id - a.id);
    else if (query.sort === 'views') sorted.sort((a, b) => b.views - a.views || b.id - a.id);
    else sorted.sort((a, b) => b.modified.localeCompare(a.modified) || b.id - a.id);
    const start = (query.page - 1) * query.limit;
    const items = sorted.slice(start, start + query.limit).map((row) => this.row(row, edited));
    return { items, total: sorted.length, page: query.page, limit: query.limit, hasMore: start + items.length < sorted.length, counts: list.counts, sectors: list.sectors, stages: list.stages };
  }

  async get(id: number): Promise<{ project: AdminProject; sectors: PbTermOption[]; stages: PbTermOption[] }> {
    const answer = await this.deps.pb.projectGet(id);
    return { project: this.full(answer.project, new Set(await this.deps.brief.editedIds())), sectors: answer.sectors, stages: answer.stages };
  }

  /** After a write: the list is read again, and the app's snapshot follows the site at once (not at the next timer). */
  private async changed(): Promise<void> {
    this.cached = null;
    await this.deps.projects.refreshFresh();
  }

  async update(id: number, input: AdminProjectInput, actor: string): Promise<{ project: AdminProject; notice: string | null }> {
    const fields: PbProjectFields = {};
    const copy = <K extends keyof PbProjectFields>(key: K, value: PbProjectFields[K] | undefined): void => {
      if (value !== undefined) fields[key] = value;
    };
    copy('title', input.title);
    copy('title_en', input.titleEn);
    copy('excerpt', input.excerpt);
    copy('excerpt_en', input.excerptEn);
    copy('details', input.details);
    copy('details_en', input.detailsEn);
    copy('company_name', input.company);
    copy('company_name_en', input.companyEn);
    copy('founder_name', input.founderName);
    copy('founder_name_en', input.founderNameEn);
    copy('number', input.number);
    copy('sectors', input.sectors);
    copy('stages', input.stages);
    copy('golden', input.golden);
    copy('featured_order', input.featuredOrder);
    copy('golden_partner_url', input.goldenPartnerUrl);
    copy('whatsapp', input.whatsapp);
    copy('email', input.email);
    copy('website', input.website);
    copy('gallery', input.gallery);
    if (input.published !== undefined) fields.status = input.published ? 'publish' : 'draft';
    if (input.removePitch) fields.pitch_remove = true;
    if (input.removeThumbnail) fields.thumbnail_remove = true;
    if (input.image) fields.image = { name: 'cover', data: input.image };
    if (!Object.keys(fields).length) throw new RequestError('bad_request', 'لا يوجد تعديل للحفظ', 400);
    const saved = await this.deps.pb.projectUpdate(id, fields, actor);
    await this.changed();
    return { project: this.full(saved.project, new Set(await this.deps.brief.editedIds())), notice: saved.gate ?? null };
  }

  async trash(id: number, actor: string): Promise<{ state: AdminProjectState }> {
    const answer = await this.deps.pb.projectTrash(id, actor);
    await this.changed();
    return { state: stateOf(answer.status) };
  }

  async restore(id: number, actor: string): Promise<{ state: AdminProjectState; notice: string | null }> {
    const answer = await this.deps.pb.projectRestore(id, actor);
    await this.changed();
    return { state: stateOf(answer.status), notice: answer.gate ?? null };
  }

  /** For good. The plugin refuses unless the project is already in the trash; its briefs and edits go with it. */
  async remove(id: number, actor: string): Promise<{ deleted: boolean }> {
    const answer = await this.deps.pb.projectDelete(id, actor);
    await this.deps.brief.forget(id);
    await this.changed();
    return { deleted: answer.deleted };
  }

  /** The adviser's brief of a project the app shows: what it wrote, what the management typed, what the member sees. */
  async brief(id: number, now = Date.now()): Promise<AdminBrief> {
    const project = this.deps.projects.get(id);
    if (!project) return { available: false };
    const all = this.deps.projects.all();
    const one = async (lang: AppLang): Promise<AdminBriefLang> => {
      const [auto, edit, shown] = [await this.deps.brief.auto(project, all, now, lang), await this.deps.brief.edit(id, lang), await this.deps.brief.brief(project, all, now, lang)];
      return { auto: part(auto), edit, shown: part(shown), source: auto.source };
    };
    return { available: true, ar: await one('ar'), en: await one('en') };
  }

  async saveBrief(id: number, lang: AppLang, input: BriefEditInput, actor: string): Promise<AdminBrief> {
    if (!this.deps.projects.get(id)) throw new RequestError('not_in_app', 'ملخص المستشار يُعدَّل لمشروع منشور يظهر في التطبيق', 409);
    await this.deps.brief.saveEdit(id, lang, input, actor);
    return this.brief(id);
  }
}
