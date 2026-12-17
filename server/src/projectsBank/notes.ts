import type { KV } from '../store.js';

/**
 * M365-16 «ملاحظاتي»: one private note per member per project of the Projects Bank.
 *
 * Privacy is the whole feature: a note is read and written only by the account that wrote it (the routes take the
 * contact id from the session, never from the request), it travels with `Cache-Control: no-store`, it is never logged,
 * and it appears in no other answer — no project, list, dashboard, advisor context or export reads this file except
 * the off-site backup, which copies every stored document as it is. A deleted account loses its notes with its other
 * per-member data (`forgetContact`, called from the dashboard deletion — memory admin-delete-m216).
 *
 * Storage follows the server's one store (the `kv` table): one document per member, keyed `projectsBank:notes:<id>`,
 * holding that member's notes by project id. One document per member keeps two members' notes physically apart and
 * makes the deletion one `delete`.
 */
export const NOTES_KEY_PREFIX = 'projectsBank:notes:';
/** The longest note, in characters: a few paragraphs of the member's own thoughts. */
export const MAX_NOTE_CHARS = 2000;
/** How many projects one account keeps notes on. The bank has a few hundred projects; this only stops abuse. */
export const MAX_NOTES = 300;

export type ProjectNote = { text: string; updatedAt: string };
type NotesDoc = { byProject: Record<string, ProjectNote> };

export class NoteLimitError extends Error {
  constructor() {
    super('notes_full');
  }
}

/** Line breaks kept (one blank line at most), trailing spaces and control characters dropped. */
export function cleanNote(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export class ProjectNotesService {
  constructor(private readonly kv: KV) {}

  private key(contactId: number): string {
    return `${NOTES_KEY_PREFIX}${contactId}`;
  }

  private async load(contactId: number): Promise<NotesDoc> {
    return (await this.kv.get<NotesDoc>(this.key(contactId))) ?? { byProject: {} };
  }

  /** The member's note on one project, or null. */
  async get(contactId: number, projectId: number): Promise<ProjectNote | null> {
    return (await this.load(contactId)).byProject[String(projectId)] ?? null;
  }

  /** The projects this member wrote a note on (ids only — the marker on the «أتابعها» list). */
  async ids(contactId: number): Promise<number[]> {
    return Object.keys((await this.load(contactId)).byProject).map(Number).filter(Number.isInteger);
  }

  /** Saves the note; an empty text removes it. Returns what is stored now (null when nothing). */
  async set(contactId: number, projectId: number, input: string, now = Date.now()): Promise<ProjectNote | null> {
    const text = cleanNote(input).slice(0, MAX_NOTE_CHARS);
    const doc = await this.load(contactId);
    const id = String(projectId);
    if (!text) {
      if (!doc.byProject[id]) return null;
      delete doc.byProject[id];
      if (Object.keys(doc.byProject).length) await this.kv.set(this.key(contactId), doc);
      else await this.kv.delete(this.key(contactId));
      return null;
    }
    if (!doc.byProject[id] && Object.keys(doc.byProject).length >= MAX_NOTES) throw new NoteLimitError();
    const note = { text, updatedAt: new Date(now).toISOString() };
    doc.byProject[id] = note;
    await this.kv.set(this.key(contactId), doc);
    return note;
  }

  /** Account deletion: every note of the member goes. */
  async forgetContact(contactId: number): Promise<void> {
    await this.kv.delete(this.key(contactId));
  }
}
