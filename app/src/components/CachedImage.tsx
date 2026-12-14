import { requireOptionalNativeModule } from 'expo';
import { Image, type ImageProps } from 'react-native';

/**
 * A remote picture that the phone keeps on disk (owner, 2026-12-10: «كل شئ يكون بيحمل بسرعة الضوء»).
 * React Native's `Image` leaves caching to the system, so pictures were downloaded again and again; `expo-image`
 * stores each one once (memory + disk) and the server's one-year header does the rest.
 *
 * The library is native and arrives with the 1.5.0 binaries. An older binary that receives this code in an update
 * has no such module — requiring it there is fatal — so it keeps the plain `Image` it always had.
 */
const expoImage = requireOptionalNativeModule('ExpoImage')
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('expo-image') as typeof import('expo-image'))
  : null;

/**
 * M363: a picture that comes from the network fades in; one already on the phone (memory or disk) is drawn at once —
 * the second open of any screen shows its pictures with no fade and no flash.
 */
const TRANSITION = { duration: 180, skipOnCacheHit: 'all' } as const;

const FIT = { cover: 'cover', contain: 'contain', stretch: 'fill', center: 'none', repeat: 'cover', none: 'none', 'scale-down': 'scale-down' } as const;

type Props = Pick<ImageProps, 'style' | 'resizeMode' | 'resizeMethod' | 'blurRadius' | 'accessible' | 'accessibilityLabel' | 'accessibilityIgnoresInvertColors' | 'onLayout' | 'testID'> & {
  source: { uri?: string | null };
  onError?: () => void;
  onLoad?: () => void;
  /** M363: the loaded picture's own size, in pixels (a banner sizes its box from it — no second download to measure). */
  onSize?: (width: number, height: number) => void;
};

export function CachedImage({ source, style, resizeMode, resizeMethod, blurRadius, onError, onLoad, onSize, ...view }: Props) {
  const uri = source.uri || undefined;
  if (!expoImage) {
    return (
      <Image
        source={{ uri }}
        style={style}
        resizeMode={resizeMode}
        resizeMethod={resizeMethod}
        blurRadius={blurRadius}
        onError={onError}
        onLoad={(event) => {
          const loaded = event?.nativeEvent?.source;
          if (loaded) onSize?.(loaded.width, loaded.height);
          onLoad?.();
        }}
        {...view}
      />
    );
  }
  const ExpoImage = expoImage.Image;
  return (
    <ExpoImage
      source={uri ? { uri } : null}
      style={style}
      contentFit={FIT[resizeMode ?? 'cover']}
      cachePolicy="memory-disk"
      // A list reuses its rows: without this a recycled row shows the previous picture until the new one lands.
      recyclingKey={uri ?? null}
      blurRadius={blurRadius}
      transition={TRANSITION}
      onError={onError}
      onLoad={(event) => {
        if (event?.source) onSize?.(event.source.width, event.source.height);
        onLoad?.();
      }}
      {...view}
    />
  );
}

/** Starts a picture's download ahead of its row, into the same store the picture will be drawn from. */
export function prefetchImage(uri: string | null | undefined): void {
  if (!uri) return;
  if (expoImage) void expoImage.Image.prefetch(uri, 'memory-disk').catch(() => undefined);
  else void Image.prefetch(uri).catch(() => undefined);
}

/**
 * M363: downloads a list of pictures into the same store, a few at a time, and answers when all of them are done
 * (or failed — never throws). The launch prefetch (lib/prefetch.ts) waits on it so its batches never crowd the
 * pictures the member is looking at.
 */
export async function prefetchImages(uris: (string | null | undefined)[]): Promise<void> {
  const list = [...new Set(uris.filter((uri): uri is string => Boolean(uri)))];
  if (!list.length) return;
  try {
    if (expoImage) await expoImage.Image.prefetch(list, 'memory-disk');
    else await Promise.all(list.map((uri) => Image.prefetch(uri).catch(() => false)));
  } catch {
    // A picture that fails here is simply downloaded when its screen draws it.
  }
}

/**
 * M363: a picture's own size without a second download. React Native's `Image.getSize` fetched the file again
 * through its own pipeline; here the picture is brought into expo-image's store once and read from there.
 * Answers null when it cannot be measured. A binary without expo-image keeps `Image.getSize`.
 */
export async function measureImage(uri: string | null | undefined): Promise<{ width: number; height: number } | null> {
  if (!uri) return null;
  if (!expoImage) {
    return new Promise((resolve) => {
      Image.getSize(
        uri,
        (width, height) => resolve(width > 0 && height > 0 ? { width, height } : null),
        () => resolve(null),
      );
    });
  }
  try {
    await expoImage.Image.prefetch(uri, 'memory-disk');
    // A small copy is enough to read the shape; the reference is given back at once.
    const loaded = await expoImage.Image.loadAsync({ uri }, { maxWidth: 256, maxHeight: 256 });
    const size = loaded.width > 0 && loaded.height > 0 ? { width: loaded.width, height: loaded.height } : null;
    loaded.release();
    return size;
  } catch {
    return null;
  }
}

/**
 * M363 (CLAUDE.md rule 4 and the sign-out rule «nothing of the member stays on the device»): the pictures kept on
 * the phone include what the signed-in member saw — other members' photographs in the directory, unlocked projects.
 * Sign-out empties both stores. Never throws; a binary without expo-image has no store of its own to empty.
 */
export async function clearImageCaches(): Promise<void> {
  if (!expoImage) return;
  try {
    await Promise.all([expoImage.Image.clearMemoryCache(), expoImage.Image.clearDiskCache()]);
  } catch {
    // The system clears the app's cache folder on its own when it needs room.
  }
}
