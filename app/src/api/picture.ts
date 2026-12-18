import { useQuery, useQueryClient } from '@tanstack/react-query';

import { apiGet, apiRequest } from './client';

// Mirrors server/src/avatars (M315): the picture every account wears in the members directory — the member's own
// photo, a face he picked from the club's library, or a face of his country the server draws by itself.

export type PictureSource = 'photo' | 'library' | 'auto';
export type MyPicture = {
  url: string;
  source: PictureSource;
  /** The library face he wears or picked ('' while his own photo shows). */
  avatar: string;
  /** iso2 of the country his number names; '' unknown. */
  country: string;
  /** The account is offered the women's faces (else the men's). */
  woman?: boolean;
  /** The round flag picture of that country; '' unknown. */
  flag?: string;
  /** The library, the faces of his country first. */
  library: { id: string; url: string; thumb: string }[];
};

export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;

/**
 * M366: a picture he already has (his «الصورة الشخصية» in «ملفاتي», or his Google account's photo), offered with one
 * tap while he still wears a library face. `url` is for showing it only (a short-lived link of his own file, or
 * Google's); `photo` = he already wears his own photo.
 */
export type PictureCandidate = { from: 'files'; id: string; url: string } | { from: 'google'; url: string };
export type PictureSuggestion = { photo: boolean; candidate: PictureCandidate | null };

export const pictureApi = {
  /** '' = back to the face of his country. */
  choose: (avatar: string) => apiRequest<MyPicture>('PUT', '/api/me/picture', { body: { avatar } }),
  upload: (contentType: string, data: string) => apiRequest<MyPicture>('POST', '/api/me/picture/photo', { body: { contentType, data } }),
  removePhoto: () => apiRequest<MyPicture>('DELETE', '/api/me/picture/photo'),
  /** M366: the found picture becomes his photo. */
  use: (candidate: PictureCandidate) => apiRequest<MyPicture>('POST', '/api/me/picture/use', { body: candidate.from === 'files' ? { from: 'files', id: candidate.id } : { from: 'google' } }),
};

/** M366: the picture he may already have; an older server (404) or a failure simply offers none. */
export function usePictureSuggestion(enabled: boolean) {
  return useQuery({
    queryKey: ['picture', 'suggestion'],
    queryFn: async (): Promise<PictureSuggestion> => {
      try {
        return await apiGet<PictureSuggestion>('/api/me/picture/suggestion');
      } catch {
        return { photo: false, candidate: null };
      }
    },
    enabled,
    // The «ملفاتي» link lives ten minutes on the server.
    staleTime: 2 * 60_000,
    gcTime: 5 * 60_000,
  });
}

export function useMyPicture(enabled: boolean) {
  return useQuery({ queryKey: ['picture', 'me'], queryFn: () => apiGet<MyPicture>('/api/me/picture'), enabled, staleTime: 5 * 60_000 });
}

/** After a change: his own picture and every directory answer that may carry it. */
export function usePictureRefresh() {
  const queryClient = useQueryClient();
  return (next?: MyPicture) => {
    if (next) queryClient.setQueryData(['picture', 'me'], next);
    void queryClient.invalidateQueries({ queryKey: ['picture', 'suggestion'] });
    return queryClient.invalidateQueries({ queryKey: ['directory'] });
  };
}
