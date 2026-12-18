import Ionicons from '@expo/vector-icons/Ionicons';
import { requireOptionalNativeModule } from 'expo';
import { useEffect, useRef, useState } from 'react';
import { Linking, Share, Text, View } from 'react-native';

import { PressScale } from '@/components/motion';
import { env } from '@/config/env';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { postShareUrl } from '@/lib/deepLink';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, gradients, radii, shadows, spacing, typography } from '@/theme/tokens';

type ClipboardModule = typeof import('expo-clipboard');

// Native; in store binaries since M313. Still checked in the registry before requiring (see lib/referral.ts).
function loadClipboard(): ClipboardModule | null {
  if (!requireOptionalNativeModule('ExpoClipboard')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-clipboard') as ClipboardModule;
  } catch {
    return null;
  }
}

/** The platforms' own colours (their brand guides): LinkedIn blue, X black, WhatsApp green. */
const BRAND = { linkedin: '#0A66C2', x: '#000000', whatsapp: '#25D366' } as const;

export type ShareablePost = { id: string; title: string; body: string; kind?: string; audience?: 'all' | 'persona' | 'member' };

/**
 * M366 (owner, 2026-12-18): a message for one member or a chosen list («لك خصيصًا») and a poll never leave the app
 * (member-privacy-first); everything for everyone or for a category does. The server's `/go/posts/<id>` page applies
 * the same rule (server `posts/shareLanding.ts`).
 */
export function isShareable(post: ShareablePost): boolean {
  return post.kind !== 'poll' && post.audience !== 'member';
}

/** Plain text from the structured body (headings, bullets, emphasis marks dropped), cut on a word. */
export function plainExcerpt(body: string, max: number): string {
  const plain = body
    .replace(/^\s*(#{1,6}|[-*•▪◆●]|\d+[.)-])\s+/gm, '')
    .replace(/[*_`>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}

/** The structured body as the member reads it, for the copy: marks dropped, lines kept. */
function plainBody(body: string): string {
  return body
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*[-*▪◆●]\s+/gm, '• ')
    .replace(/[*_`]+/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const enc = encodeURIComponent;

async function open(url: string): Promise<boolean> {
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * M366 «مشاركة رسالة الإدارة» (owner, 2026-12-18: «لينكدان اول حاجه وبعدين اكس وبعدين واتس اب… بالايقونات الاصلية…
 * وفي بقي انه يعمل Copy»): one row under the message's picture — LinkedIn, X, WhatsApp, each with its own mark and
 * colour, then «نسخ». What travels: the title, a short excerpt and the message's `/go/posts/<id>` link (the app opens
 * it on the message; a phone without the app lands on its store; the platforms' previews read the server's og tags).
 * Nothing about the member who shares, and nothing records who shared.
 */
export function PostShareRow({ post }: { post: ShareablePost }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  if (!isShareable(post)) return null;

  const url = postShareUrl(post.id, env.apiBaseUrl);
  const title = post.title.trim();
  const via = t('posts.share.via');
  const shortText = [title, plainExcerpt(post.body, 160)].filter(Boolean).join('\n');

  const linkedIn = () => void open(`https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}`);
  // X counts the link as 23 characters of its 280: the title and a short excerpt fit beside it.
  const onX = () => void open(`https://x.com/intent/post?text=${enc([title, plainExcerpt(post.body, 110)].filter(Boolean).join('\n').slice(0, 230))}&url=${enc(url)}`);
  const whatsApp = async () => {
    const text = `${shortText}\n\n${via}\n${url}`;
    // The app when installed, else WhatsApp's web page, else the phone's own share sheet.
    if (await open(`whatsapp://send?text=${enc(text)}`)) return;
    if (await open(`https://wa.me/?text=${enc(text)}`)) return;
    void Share.share({ message: text }).catch(() => undefined);
  };
  const copy = async () => {
    const text = [title, plainBody(post.body), `${via}\n${url}`].filter(Boolean).join('\n\n');
    const clipboard = loadClipboard();
    if (!clipboard) {
      void Share.share({ message: text }).catch(() => undefined);
      return;
    }
    try {
      await clipboard.setStringAsync(text);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2200);
    } catch {
      void Share.share({ message: text }).catch(() => undefined);
    }
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.heading}>{t('posts.share.title')}</Text>
      <View style={styles.row}>
        <ShareButton label={t('posts.share.linkedin')} icon="logo-linkedin" color={BRAND.linkedin} onPress={linkedIn} />
        <ShareButton label={t('posts.share.x')} icon="logo-x" color={BRAND.x} onPress={onX} bordered />
        <ShareButton label={t('posts.share.whatsapp')} icon="logo-whatsapp" color={BRAND.whatsapp} onPress={() => void whatsApp()} />
        <ShareButton label={copied ? t('posts.share.copied') : t('posts.share.copy')} icon={copied ? 'checkmark' : 'copy-outline'} gold onPress={() => void copy()} />
      </View>
    </View>
  );
}

function ShareButton({ label, icon, color, gold, bordered, onPress }: { label: string; icon: keyof typeof Ionicons.glyphMap; color?: string; gold?: boolean; bordered?: boolean; onPress: () => void }) {
  return (
    <PressScale onPress={onPress} accessibilityLabel={label} wrapStyle={styles.cell} style={styles.button} glowRadius={radii.pill}>
      <View style={[styles.circle, gold ? styles.circleGold : { backgroundColor: color }, bordered && styles.circleBordered]}>
        <Ionicons name={icon} size={24} color={gold ? colors.goldInk : '#FFFFFF'} />
      </View>
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
    </PressScale>
  );
}

const styles = themedStyles(() => ({
  wrap: { gap: spacing.sm },
  heading: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  cell: { flex: 1 },
  button: { alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.xs },
  circle: { width: 52, height: 52, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', boxShadow: shadows.card },
  circleGold: { backgroundColor: colors.gold, experimental_backgroundImage: gradients.gold, boxShadow: shadows.glowGoldFaint },
  // X's black disc keeps its edge on the dark theme.
  circleBordered: { borderWidth: 1, borderColor: colors.border },
  label: { fontFamily: fonts.medium, fontSize: 12.5, lineHeight: 18, color: colors.textPrimary, textAlign: 'center' },
}));
