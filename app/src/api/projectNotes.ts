import { useQuery } from '@tanstack/react-query';

import { apiGet, apiRequest } from './client';

/**
 * M365-16 «ملاحظاتي»: the member's private note on a project. The server reads the account from the session only and
 * answers `no-store`; every cache key here carries the account, so a second account on the same phone never sees the
 * first one's note.
 */
export type ProjectNote = { text: string; updatedAt: string };

/** The server's own cap (server/src/projectsBank/notes.ts MAX_NOTE_CHARS). */
export const NOTE_MAX_CHARS = 2000;

export const projectNoteKey = (account: string, projectId: number) => ['project-note', account, projectId] as const;
export const notedProjectsKey = (account: string) => ['projects-noted', account] as const;

export function useProjectNote(account: string | null, projectId: number) {
  return useQuery({
    queryKey: projectNoteKey(account ?? '', projectId),
    queryFn: () => apiGet<{ note: ProjectNote | null }>(`/api/projects/${projectId}/note`),
    enabled: Boolean(account),
    // The note box owns the text once it is loaded: no refetch under the member's fingers.
    staleTime: Infinity,
    gcTime: 5 * 60_000,
  });
}

/** The projects this account wrote a note on — the small marker on the «أتابعها» list. */
export function useNotedProjects(account: string | null) {
  return useQuery({
    queryKey: notedProjectsKey(account ?? ''),
    queryFn: () => apiGet<{ ids: number[] }>('/api/projects/notes'),
    enabled: Boolean(account),
    staleTime: 60_000,
  });
}

export const projectNotesApi = {
  /** An empty text removes the note. */
  save: (projectId: number, text: string) => apiRequest<{ note: ProjectNote | null }>('PUT', `/api/projects/${projectId}/note`, { body: { text } }),
};
