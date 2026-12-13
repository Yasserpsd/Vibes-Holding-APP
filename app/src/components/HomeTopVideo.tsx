import { View } from 'react-native';

import { InlineVideo } from '@/components/InlineVideo';
import { t } from '@/i18n';

/** Bunny Stream's own still for a streamed film (the playlist's sibling); null for any other link. */
function posterOf(url: string): string | null {
  return /\/playlist\.m3u8(\?.*)?$/u.test(url) ? url.replace(/\/playlist\.m3u8(\?.*)?$/u, '/thumbnail.jpg') : null;
}

/**
 * M362 (owner, 2026-12-14: «اي رائد أعمال عايزه بمجرد ما يفتح حسابه يلاقي في وشه الفيديوهات دي بدل الصورة… بضغطة
 * واحدة يشغلها… تبقي ثابتة طول الوقت فوق», then the same for the neutral and the investor, set from the dashboard):
 * the persona's film at the top of the home, in the pictures' place. It plays in place with one tap (InlineVideo —
 * a Bunny stream or a YouTube link); the English app receives the English film from the server (M351 twin).
 */
export function HomeTopVideo({ url }: { url: string }) {
  return (
    <View>
      <InlineVideo url={url} poster={posterOf(url)} title={t('home.topVideoTitle')} />
    </View>
  );
}
