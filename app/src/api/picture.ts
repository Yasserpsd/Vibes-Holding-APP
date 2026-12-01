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
  /** The library, the faces of his country first. */
  library: { id: string; url: string; thumb: string }[];
};

export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;

export const pictureApi = {
  /** '' = back to the face of his country. */
  choose: (avatar: string) => apiRequest<MyPicture>('PUT', '/api/me/picture', { body: { avatar } }),
  upload: (contentType: string, data: string) => apiRequest<MyPicture>('POST', '/api/me/picture/photo', { body: { contentType, data } }),
  removePhoto: () => apiRequest<MyPicture>('DELETE', '/api/me/picture/photo'),
};

export function useMyPicture(enabled: boolean) {
  return useQuery({ queryKey: ['picture', 'me'], queryFn: () => apiGet<MyPicture>('/api/me/picture'), enabled, staleTime: 5 * 60_000 });
}

/** After a change: his own picture and every directory answer that may carry it. */
export function usePictureRefresh() {
  const queryClient = useQueryClient();
  return (next?: MyPicture) => {
    if (next) queryClient.setQueryData(['picture', 'me'], next);
    return queryClient.invalidateQueries({ queryKey: ['directory'] });
  };
}

/** 🇸🇦 from `sa`: the two regional-indicator letters of an iso2 code; '' for anything else. */
export function flagOf(country: string | undefined): string {
  if (!country || !/^[a-z]{2}$/i.test(country)) return '';
  return [...country.toUpperCase()].map((letter) => String.fromCodePoint(0x1f1e6 + letter.charCodeAt(0) - 65)).join('');
}
