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

const FIT = { cover: 'cover', contain: 'contain', stretch: 'fill', center: 'none', repeat: 'cover', none: 'none', 'scale-down': 'scale-down' } as const;

type Props = Pick<ImageProps, 'style' | 'resizeMode' | 'resizeMethod' | 'blurRadius' | 'accessible' | 'accessibilityLabel' | 'accessibilityIgnoresInvertColors' | 'onLayout' | 'testID'> & {
  source: { uri?: string | null };
  onError?: () => void;
  onLoad?: () => void;
};

export function CachedImage({ source, style, resizeMode, resizeMethod, blurRadius, onError, onLoad, ...view }: Props) {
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
        onLoad={onLoad}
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
      onError={onError}
      onLoad={onLoad}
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
