import { randomUUID } from 'node:crypto';

import type { AppLang } from '../lang.js';
import { MediaService } from '../media/service.js';
import type { KV } from '../store.js';

/**
 * M365-18 «نماذج العقود»: a library of contract templates (NDA, MoU…) the owner fills from the dashboard.
 * Every word and every file comes from the owner or his lawyer: the library ships empty, with no seed, and the
 * page's notice line stays empty until he writes it. The uploaded files are members' files: `/media/<key>`
 * refuses them and a signed-in account gets a short-lived link (see routes.ts).
 */
export const CONTRACTS_KEY = 'content:contracts';
export const CONTRACT_KINDS = ['nda', 'mou', 'other'] as const;
export type ContractKind = (typeof CONTRACT_KINDS)[number];

export type ContractTemplate = {
  id: string;
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
  kind: ContractKind;
  fileUrl: string;
  /** Null: English readers get the Arabic file. */
  fileUrlEn: string | null;
  order: number;
  visible: boolean;
  createdAt: string;
  updatedAt: string;
};

/** The owner's own notice line above the list; empty (nothing shows) until he writes one. */
export type ContractSettings = { note: string; noteEn: string };

export type ContractInput = {
  title: string;
  titleEn?: string;
  description?: string;
  descriptionEn?: string;
  kind?: ContractKind;
  fileUrl: string;
  fileUrlEn?: string | null;
  order?: number;
  visible?: boolean;
};

export type MemberContract = { id: string; title: string; description: string; kind: ContractKind };

type Doc = ContractSettings & { templates: ContractTemplate[] };

const pick = (lang: AppLang, ar: string, en: string) => (lang === 'en' && en ? en : ar);
const sorted = (templates: ContractTemplate[]) => [...templates].sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));

export class ContractsService {
  /** Every file the library holds: asked on each `/media/` request, so read once and dropped on each write. */
  private fileKeys: Promise<Set<string>> | null = null;

  constructor(private readonly kv: KV) {}

  private async doc(): Promise<Doc> {
    const stored = await this.kv.get<Partial<Doc>>(CONTRACTS_KEY);
    return { note: stored?.note ?? '', noteEn: stored?.noteEn ?? '', templates: stored?.templates ?? [] };
  }

  private async save(doc: Doc): Promise<void> {
    await this.kv.set(CONTRACTS_KEY, doc);
    this.fileKeys = null;
  }

  async list(): Promise<ContractTemplate[]> {
    return sorted((await this.doc()).templates);
  }

  async get(id: string): Promise<ContractTemplate | null> {
    return (await this.doc()).templates.find((template) => template.id === id) ?? null;
  }

  async settings(): Promise<ContractSettings> {
    const { note, noteEn } = await this.doc();
    return { note, noteEn };
  }

  async saveSettings(patch: Partial<ContractSettings>): Promise<ContractSettings> {
    const doc = await this.doc();
    const next = { ...doc, ...patch };
    await this.save(next);
    return { note: next.note, noteEn: next.noteEn };
  }

  async create(input: ContractInput, now = new Date()): Promise<ContractTemplate> {
    const doc = await this.doc();
    const template: ContractTemplate = {
      id: randomUUID(),
      title: input.title,
      titleEn: input.titleEn ?? '',
      description: input.description ?? '',
      descriptionEn: input.descriptionEn ?? '',
      kind: input.kind ?? 'other',
      fileUrl: input.fileUrl,
      fileUrlEn: input.fileUrlEn ?? null,
      order: input.order ?? Math.min(9999, Math.max(0, ...doc.templates.map((item) => item.order)) + 1),
      visible: input.visible ?? true,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    await this.save({ ...doc, templates: [...doc.templates, template] });
    return template;
  }

  async update(id: string, patch: Partial<ContractInput>, now = new Date()): Promise<ContractTemplate | null> {
    const doc = await this.doc();
    const current = doc.templates.find((template) => template.id === id);
    if (!current) return null;
    const next: ContractTemplate = { ...current, ...patch, updatedAt: now.toISOString() };
    await this.save({ ...doc, templates: doc.templates.map((template) => (template.id === id ? next : template)) });
    return next;
  }

  async remove(id: string): Promise<boolean> {
    const doc = await this.doc();
    const templates = doc.templates.filter((template) => template.id !== id);
    if (templates.length === doc.templates.length) return false;
    await this.save({ ...doc, templates });
    return true;
  }

  /** What a signed-in account sees: the visible templates in its language, without any file link. */
  async library(lang: AppLang): Promise<{ note: string; items: MemberContract[] }> {
    const doc = await this.doc();
    const items = sorted(doc.templates)
      .filter((template) => template.visible)
      .map((template) => ({
        id: template.id,
        title: pick(lang, template.title, template.titleEn),
        description: pick(lang, template.description, template.descriptionEn),
        kind: template.kind,
      }));
    return { note: pick(lang, doc.note, doc.noteEn), items };
  }

  /** The stored file behind a VISIBLE template in the reader's language; null for a hidden or unknown one. */
  async memberFile(id: string, lang: AppLang): Promise<{ title: string; fileUrl: string } | null> {
    const template = await this.get(id);
    if (!template?.visible) return null;
    const fileUrl = lang === 'en' && template.fileUrlEn ? template.fileUrlEn : template.fileUrl;
    return { title: pick(lang, template.title, template.titleEn), fileUrl };
  }

  /** True for any file of the library, hidden templates included: none of them leaves by the public link. */
  async holdsFile(key: string): Promise<boolean> {
    this.fileKeys ??= this.doc()
      .then((doc) => new Set(doc.templates.flatMap((template) => [template.fileUrl, template.fileUrlEn]).flatMap((url) => (url ? (MediaService.keyInPath(url) ?? []) : []))))
      .catch((error: unknown) => {
        this.fileKeys = null;
        throw error;
      });
    return (await this.fileKeys).has(key);
  }
}
