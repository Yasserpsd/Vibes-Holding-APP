import { useQuery, useQueryClient } from '@tanstack/react-query';
import { requireOptionalNativeModule } from 'expo';

import { apiGet, apiRequest } from './client';
import { sendToUploadTicket, UploadCancelledError, type UploadFormFileOptions, type UploadTicket } from './forms';

export { fileForField, kindForLabel } from '@/lib/fileShelf';

/**
 * M365-17 «ملفاتي» — mirrors server/src/files: the member's own documents, uploaded once and attached to any form
 * with a file field in one tap. Attaching gives the form its own copy, so deleting a document here never touches a
 * request already sent.
 *
 * Owner (2026-12-17: «لو حد رفع مرة اي ملفات تكون متخزنه اوتوماتيك في ملفاتي… وابلكيشن اوتوماتيك يملي الحاجات دي»): a file
 * uploaded in a form is kept here by itself (`keepUpload`), on the shelf its field names, and a form's file field
 * fills itself from that shelf (`fileForField`). The member's own picture is kept by the server.
 */
export const FILE_KINDS = ['cr', 'deck', 'articles', 'photo', 'other'] as const;
export type FileKind = (typeof FILE_KINDS)[number];
export type LibraryFile = { id: string; kind: FileKind; label: string; filename: string; contentType: string; size: number; createdAt: string };

/** The types the server takes (server/src/files/library.ts = the form attachments), by extension for pickers that send no type. */
export const LIBRARY_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
};
export const LIBRARY_MAX_BYTES = 25 * 1024 * 1024;

/**
 * The document picker is native (in the store binaries since M151). It is looked up by name first: requiring a
 * package whose native module is missing is fatal in a release build. Without it the page lists, opens, renames,
 * deletes and attaches the documents already uploaded; only the upload button is hidden.
 */
export const documentPicker = requireOptionalNativeModule('ExpoDocumentPicker')
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('expo-document-picker') as typeof import('expo-document-picker'))
  : null;

export type PickedDocument = { uri: string; name: string; size: number; mimeType: string };
/** `null` = the member closed the picker; `'badType'` / `'tooBig'` = refused before any byte leaves the phone. */
export async function pickDocument(): Promise<PickedDocument | 'badType' | 'tooBig' | null> {
  if (!documentPicker) return null;
  const result = await documentPicker.getDocumentAsync({ type: [...new Set(Object.values(LIBRARY_TYPES))], copyToCacheDirectory: true, multiple: false });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  const name = (asset.name || 'file').trim().slice(0, 120);
  const extension = (name.split('.').pop() ?? '').toLowerCase();
  const mimeType = asset.mimeType && Object.values(LIBRARY_TYPES).includes(asset.mimeType) ? asset.mimeType : LIBRARY_TYPES[extension];
  if (!mimeType) return 'badType';
  if ((asset.size ?? 0) > LIBRARY_MAX_BYTES) return 'tooBig';
  return { uri: asset.uri, name, size: asset.size ?? 1, mimeType };
}

export const filesApi = {
  list: () => apiGet<{ files: LibraryFile[] }>('/api/me/files'),
  rename: (id: string, change: { label?: string; kind?: FileKind }) => apiRequest<{ file: LibraryFile }>('PATCH', `/api/me/files/${encodeURIComponent(id)}`, { body: change }),
  remove: (id: string) => apiRequest<{ ok: true }>('DELETE', `/api/me/files/${encodeURIComponent(id)}`),
  /** A 10-minute link the in-app browser opens (it cannot send the session). */
  link: (id: string) => apiRequest<{ url: string; expiresAt: string }>('POST', `/api/me/files/${encodeURIComponent(id)}/link`, { body: {} }),
  /** One tap in a form: the answer is the form's own copy, exactly like a fresh upload. */
  /** A file just uploaded in a form joins the library (null = nothing kept: a full library, the same document twice…). */
  keepUpload: (formKey: string, field: string, url: string, filename: string) =>
    apiRequest<{ file: LibraryFile | null; added: boolean }>('POST', '/api/me/files/import', { body: { form: formKey, field, url, filename } }),
  attach: (id: string, formKey: string) => apiRequest<{ url: string; name: string; size: number }>('POST', `/api/me/files/${encodeURIComponent(id)}/attach`, { body: { form: formKey } }),
};

/** Ticket → bytes straight to the store → confirm (the server checks the real type and drops a mismatch). */
export async function uploadToLibrary(file: PickedDocument, kind: FileKind, options: UploadFormFileOptions = {}): Promise<LibraryFile> {
  if (options.signal?.aborted) throw new UploadCancelledError();
  const started = await apiRequest<{ file: LibraryFile; upload: UploadTicket }>('POST', '/api/me/files/upload', {
    body: { filename: file.name, contentType: file.mimeType, size: file.size, kind },
  });
  await sendToUploadTicket(started.upload, file, options);
  if (options.signal?.aborted) throw new UploadCancelledError();
  return (await apiRequest<{ file: LibraryFile }>('POST', `/api/me/files/${encodeURIComponent(started.file.id)}/confirm`, { body: {} })).file;
}

const KEY = ['files', 'mine'] as const;

export function useMyFiles(enabled: boolean) {
  return useQuery({ queryKey: KEY, queryFn: async () => (await filesApi.list()).files, enabled, staleTime: 60_000 });
}

export function useFilesRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: KEY });
}

/**
 * «12.4 MB» / «830 KB» — Latin digits and units in both languages. The left-to-right marks around it keep the number
 * and its unit together inside an Arabic line (without them Android shows «KB 1»).
 */
export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `\u200E${(bytes / (1024 * 1024)).toFixed(1)} MB\u200E`;
  return `\u200E${Math.max(1, Math.round(bytes / 1024))} KB\u200E`;
}

export function fileIcon(contentType: string): 'document-text-outline' | 'image-outline' | 'easel-outline' | 'document-outline' {
  if (contentType.startsWith('image/')) return 'image-outline';
  if (contentType === 'application/pdf') return 'document-text-outline';
  if (contentType.includes('powerpoint') || contentType.includes('presentation')) return 'easel-outline';
  return 'document-outline';
}
