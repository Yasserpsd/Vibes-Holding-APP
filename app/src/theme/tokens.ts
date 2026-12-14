// Design tokens — premium champagne gold on deep black, tuned to the official logo gradient.
// V2 (full visual overhaul): neon glows, gradients and glass surfaces, all core-RN so OTA-safe.
//
// M196 (owner, 2026-11-04: «اعمل وضع فاتح كمان»): two palettes behind ONE set of names. `colors`,
// `shadows` and `gradients` are mutable objects filled by applyTheme() before the first screen draws
// (theme/theme.ts); the dark palette is the V2 look unchanged, the light one is the navy-and-gold of
// the club's e-mails (see `brand` below). Screens keep reading `colors.x` — but only at render time
// or inside themedStyles() (theme/styles.ts), never in a module-scope constant.

const darkColors = {
  // Champagne gold scale sampled from the official logo (highlight → body → shadow).
  gold: '#D9A83C',
  goldLight: '#F2CE74',
  goldDark: '#A67C22',
  // The neon accent: brighter than the body gold, used for glows and active states.
  goldNeon: '#FFD865',
  // Ink for text sitting on gold surfaces (buttons, gold bubbles).
  goldInk: '#141005',
  // Review 2026-11-15: gold as a TEXT or ICON colour. Same as gold / goldLight in the dark; the light
  // palette swaps in a deeper gold (#7F6218: 5.7:1 on white, 4.6:1 on the gold wash) because #B8842A
  // and #D9A83C read at 3.3:1 and 2.2:1 there. Use these for small gold text, never as a fill.
  goldText: '#D9A83C',
  goldLightText: '#F2CE74',

  black: '#070708',
  surface: '#131316',
  surfaceElevated: '#1C1C21',
  border: '#28282E',

  white: '#FFFFFF',
  textPrimary: '#FFFFFF',
  textSecondary: '#B9B9C0',
  textMuted: '#86868E',
  // M128 (owner): placeholders only — barely-there gray so an empty field never looks prefilled.
  textFaint: '#55555E',

  // M196: text that sits ON a photo (over gradients.scrim) — the photo is dark in both themes.
  onPhoto: '#FFFFFF',
  onPhotoSoft: '#B9B9C0',
  onPhotoMuted: '#9B9BA3',
  onPhotoGold: '#F2CE74',

  // Translucent accents shared by the cards.
  goldSoft: 'rgba(217, 168, 60, 0.14)',
  goldFaint: 'rgba(217, 168, 60, 0.07)',
  // Hairline gold for premium card borders — visible but quiet.
  borderGold: 'rgba(230, 186, 84, 0.38)',
  borderGoldSoft: 'rgba(230, 186, 84, 0.18)',
  // Glass surface for overlays and floating bars.
  glass: 'rgba(22, 22, 26, 0.86)',
  overlay: 'rgba(5, 5, 6, 0.74)',
  /** M196: the welcome theatre wash — darkens the film in the dark, mists it in the light. */
  wash: 'rgba(7, 7, 8, 0.72)',

  success: '#34B27B',
  // WhatsApp's own brand green: the support line wears the real logo colours.
  whatsapp: '#25D366',
  warning: '#D9A21B',
  danger: '#E05252',
  // Review 2026-11-15: ink for text on a danger-red surface (the «عاجل» pill) — white in both themes.
  onDanger: '#FFFFFF',
  // Review 2026-11-15: the stage behind a video player — black in both themes.
  stage: '#000000',

  // M85 «paper» light zones (owner): ivory surfaces with ink text, breaking the single dark tone.
  paper: '#FAF7F0',
  paperCard: '#FFFFFF',
  paperInk: '#17130A',
  paperInkSoft: '#57503F',
  paperMuted: '#736B59',
  // M128: the paper fields' placeholder — same barely-there idea on the light surface.
  paperFaint: '#BDB6A6',
  paperBorder: '#E7E0D1',
  /** Gold dark enough to read on paper. */
  paperGold: '#8A6D1D',

  // M363 (owner, 2026-12-14: «التصميم جي من المستقبل»): the lit top edge of a card (a 1 px line, never a fill).
  highlight: 'rgba(255, 255, 255, 0.08)',
  /** M363: the same lit edge on a golden card. */
  highlightGold: 'rgba(255, 236, 170, 0.22)',
  /** M363: the ghost blocks of a skeleton (thumb, text bars) and the card they sit on. */
  skeleton: '#1F1F25',
  skeletonCard: '#121215',
} as const;

export type ColorTokens = { -readonly [K in keyof typeof darkColors]: string };

/**
 * M196 light palette: the same token names, so every screen renders in both. Ink is the club navy,
 * the gold goes one step deeper (#B8842A) so it still reads on white; the ivory «paper» zones stay.
 */
const lightColors: ColorTokens = {
  gold: '#B8842A',
  goldLight: '#D9A83C',
  goldDark: '#8A6D1D',
  goldNeon: '#C9922E',
  goldInk: '#141005',
  goldText: '#7F6218',
  goldLightText: '#7F6218',

  black: '#F4F6FA',
  surface: '#FFFFFF',
  surfaceElevated: '#EEF2F7',
  border: '#DCE3EE',

  white: '#FFFFFF',
  textPrimary: '#0D274A',
  textSecondary: '#3E5068',
  textMuted: '#5F6F86',
  textFaint: '#A9B4C4',

  // M196: text that sits ON a photo (over gradients.scrim) — the photo is dark in both themes.
  onPhoto: '#FFFFFF',
  onPhotoSoft: '#B9B9C0',
  onPhotoMuted: '#9B9BA3',
  onPhotoGold: '#F2CE74',

  goldSoft: 'rgba(184, 132, 42, 0.14)',
  goldFaint: 'rgba(184, 132, 42, 0.07)',
  borderGold: 'rgba(184, 132, 42, 0.45)',
  borderGoldSoft: 'rgba(184, 132, 42, 0.22)',
  glass: 'rgba(255, 255, 255, 0.92)',
  overlay: 'rgba(13, 39, 74, 0.55)',
  wash: 'rgba(244, 246, 250, 0.82)',

  success: '#177A53',
  whatsapp: '#25D366',
  warning: '#8F6A12',
  danger: '#D92D20',
  onDanger: '#FFFFFF',
  stage: '#000000',

  paper: '#FAF7F0',
  paperCard: '#FFFFFF',
  paperInk: '#17130A',
  paperInkSoft: '#57503F',
  paperMuted: '#736B59',
  paperFaint: '#BDB6A6',
  paperBorder: '#E7E0D1',
  paperGold: '#8A6D1D',

  highlight: 'rgba(255, 255, 255, 0.95)',
  highlightGold: 'rgba(255, 255, 255, 0.95)',
  skeleton: '#E3E9F1',
  skeletonCard: '#FFFFFF',
};

/** The active palette (dark until applyTheme() says otherwise). Mutated in place, never reassigned. */
export const colors: ColorTokens = { ...darkColors };

// M85: each service group wears its own soft accent on the light tiles (icon tint + CTA).
export const serviceAccents = {
  entrepreneur: { ink: '#8A6D1D', tint: '#F7EFD8' },
  member: { ink: '#0E7A5F', tint: '#E2F3EC' },
  discount: { ink: '#6D4FC2', tint: '#EDE8FA' },
} as const;

// Neon glows and depth shadows (RN boxShadow — works on iOS and Android with the new architecture).
const darkShadows = {
  /** Soft golden halo for hero surfaces and primary buttons. */
  glowGold: '0 0 24px rgba(255, 216, 101, 0.25)',
  /** Stronger halo for the moments that should feel electric (active tab, membership card). */
  glowGoldStrong: '0 0 34px rgba(255, 216, 101, 0.4)',
  /** Whisper of gold around bordered cards. */
  glowGoldFaint: '0 0 16px rgba(255, 216, 101, 0.14)',
  /** Depth without color: lifts floating elements off the black. */
  lift: '0 10px 30px rgba(0, 0, 0, 0.55)',
  // M363: depth with a lit top edge. RN boxShadow takes several shadows and `inset`; two tokens
  // join with ', ' (`${shadows.bevel}, ${shadows.glowGold}`).
  /** The standard card: a 1 px inner highlight along the top + soft depth below. */
  card: 'inset 0 1px 0 rgba(255, 255, 255, 0.07), 0 12px 28px rgba(0, 0, 0, 0.5)',
  /** The golden card: a warm inner highlight, a whisper of gold around it, depth below. */
  cardGold: 'inset 0 1px 0 rgba(255, 236, 170, 0.18), 0 0 18px rgba(255, 216, 101, 0.14), 0 12px 26px rgba(0, 0, 0, 0.45)',
  /** The metal bevel of a GOLD surface (button, gold bubble): light on the top edge, shade on the bottom. Inset only. */
  bevel: 'inset 0 1px 0 rgba(255, 250, 225, 0.65), inset 0 -2px 0 rgba(96, 66, 8, 0.32)',
  /** A floating bar at the bottom of the screen (tab bar, sticky action bar): shadow going UP + a lit top edge. */
  bar: 'inset 0 1px 0 rgba(255, 255, 255, 0.07), 0 -10px 28px rgba(0, 0, 0, 0.55)',
} as const;

export type ShadowTokens = { -readonly [K in keyof typeof darkShadows]: string };

/** M196: in the light the neon becomes quiet navy depth — a halo on white reads as dirt. */
const lightShadows: ShadowTokens = {
  glowGold: '0 6px 18px rgba(13, 39, 74, 0.10)',
  glowGoldStrong: '0 8px 24px rgba(184, 132, 42, 0.24)',
  glowGoldFaint: '0 4px 14px rgba(13, 39, 74, 0.08)',
  lift: '0 8px 24px rgba(13, 39, 74, 0.10)',
  card: 'inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 1px 2px rgba(13, 39, 74, 0.06), 0 10px 24px rgba(13, 39, 74, 0.08)',
  cardGold: 'inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 1px 2px rgba(184, 132, 42, 0.12), 0 10px 24px rgba(184, 132, 42, 0.14)',
  bevel: 'inset 0 1px 0 rgba(255, 250, 225, 0.7), inset 0 -2px 0 rgba(96, 66, 8, 0.28)',
  bar: 'inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 -8px 22px rgba(13, 39, 74, 0.09)',
};

export const shadows: ShadowTokens = { ...darkShadows };

// CSS gradients for experimental_backgroundImage (always pair with a backgroundColor fallback).
const darkGradients = {
  /** The brand gold, lit from the top-start corner like the logo. */
  gold: 'linear-gradient(135deg, #F7DA8A 0%, #E6BA54 38%, #C2912E 78%, #A67C22 100%)',
  /** Subtle vertical sheen that makes dark cards feel machined, not flat. */
  surface: 'linear-gradient(180deg, #1E1E24 0%, #131316 100%)',
  /** Barely-there golden wash for highlighted dark surfaces. */
  goldWash: 'linear-gradient(160deg, rgba(242, 206, 116, 0.16) 0%, rgba(242, 206, 116, 0.03) 55%, rgba(0, 0, 0, 0) 100%)',
  /** Screen backdrop: deep black with a faint golden dawn at the top. */
  screen: 'linear-gradient(180deg, #121014 0%, #070708 34%)',
  /** M96: bottom-up dark scrim that makes text readable on top of a photo. */
  scrim: 'linear-gradient(0deg, rgba(0, 0, 0, 0.92) 0%, rgba(0, 0, 0, 0.5) 45%, rgba(0, 0, 0, 0) 78%)',
  /** Review 2026-11-15: the lit filament under screen titles (GoldHairline). */
  hairline: 'linear-gradient(90deg, rgba(230, 186, 84, 0) 0%, rgba(242, 206, 116, 0.9) 50%, rgba(230, 186, 84, 0) 100%)',
  /** Review 2026-11-15: the light band that sweeps a golden card's rim (GoldSweep). */
  rim: 'linear-gradient(90deg, rgba(242, 206, 116, 0) 0%, rgba(242, 206, 116, 0) 38%, rgba(242, 206, 116, 0.95) 50%, rgba(242, 206, 116, 0) 62%, rgba(242, 206, 116, 0) 100%)',
  // M363 — the «aurora»: two soft lights behind the top of a screen (gold from the top, navy from the
  // side), fading to nothing. Draw it on a transparent, absolutely placed view about 360 pt tall; never
  // over a photo. `aurora` is the radial pair, `auroraLinear` the plain fallback (same feel, no ellipse).
  aurora: 'radial-gradient(85% 70% at 50% 0%, rgba(242, 206, 116, 0.15) 0%, rgba(242, 206, 116, 0.05) 45%, rgba(242, 206, 116, 0) 100%), radial-gradient(70% 80% at 100% 10%, rgba(46, 92, 160, 0.20) 0%, rgba(46, 92, 160, 0) 100%)',
  auroraLinear: 'linear-gradient(180deg, rgba(242, 206, 116, 0.10) 0%, rgba(46, 92, 160, 0.06) 45%, rgba(0, 0, 0, 0) 100%)',
  /** M363: the glass sheen — a diagonal light across the top-start corner of a card or bar. An overlay, never a fill. */
  sheen: 'linear-gradient(135deg, rgba(255, 255, 255, 0.09) 0%, rgba(255, 255, 255, 0.02) 36%, rgba(255, 255, 255, 0) 60%)',
  /** M363: the light band that sweeps the skeleton (one band, clipped by the ghost cards). */
  shimmer: 'linear-gradient(90deg, rgba(255, 255, 255, 0) 0%, rgba(255, 255, 255, 0.10) 50%, rgba(255, 255, 255, 0) 100%)',
  /** M363: the glass sheet of a floating bar or header (top a touch lighter than the bottom). Pair with colors.glass. */
  glass: 'linear-gradient(180deg, rgba(34, 34, 40, 0.94) 0%, rgba(16, 16, 19, 0.94) 100%)',
} as const;

export type GradientTokens = { -readonly [K in keyof typeof darkGradients]: string };

/** M196: the gold metal stays; the dark sheens become white-to-mist. The photo scrim is the same in both. */
const lightGradients: GradientTokens = {
  gold: darkGradients.gold,
  surface: 'linear-gradient(180deg, #FFFFFF 0%, #F7F9FC 100%)',
  goldWash: 'linear-gradient(160deg, rgba(184, 132, 42, 0.14) 0%, rgba(184, 132, 42, 0.03) 55%, rgba(255, 255, 255, 0) 100%)',
  screen: 'linear-gradient(180deg, #FFFFFF 0%, #F4F6FA 34%)',
  scrim: darkGradients.scrim,
  // The pale filament and rim light vanish on white: in the light they are the deeper gold.
  hairline: 'linear-gradient(90deg, rgba(184, 132, 42, 0) 0%, rgba(184, 132, 42, 0.85) 50%, rgba(184, 132, 42, 0) 100%)',
  rim: 'linear-gradient(90deg, rgba(184, 132, 42, 0) 0%, rgba(184, 132, 42, 0) 38%, rgba(184, 132, 42, 0.9) 50%, rgba(184, 132, 42, 0) 62%, rgba(184, 132, 42, 0) 100%)',
  aurora: 'radial-gradient(85% 70% at 50% 0%, rgba(217, 168, 60, 0.16) 0%, rgba(217, 168, 60, 0.05) 45%, rgba(217, 168, 60, 0) 100%), radial-gradient(70% 80% at 100% 10%, rgba(13, 39, 74, 0.08) 0%, rgba(13, 39, 74, 0) 100%)',
  auroraLinear: 'linear-gradient(180deg, rgba(217, 168, 60, 0.12) 0%, rgba(13, 39, 74, 0.04) 45%, rgba(255, 255, 255, 0) 100%)',
  sheen: 'linear-gradient(135deg, rgba(255, 255, 255, 0.95) 0%, rgba(255, 255, 255, 0.4) 36%, rgba(255, 255, 255, 0) 60%)',
  shimmer: 'linear-gradient(90deg, rgba(255, 255, 255, 0) 0%, rgba(255, 255, 255, 0.9) 50%, rgba(255, 255, 255, 0) 100%)',
  glass: 'linear-gradient(180deg, rgba(255, 255, 255, 0.97) 0%, rgba(246, 248, 252, 0.97) 100%)',
};

export const gradients: GradientTokens = { ...darkGradients };

export type ThemeName = 'dark' | 'light';

export const palettes: Record<ThemeName, { colors: ColorTokens; shadows: ShadowTokens; gradients: GradientTokens }> = {
  dark: { colors: { ...darkColors }, shadows: { ...darkShadows }, gradients: { ...darkGradients } },
  light: { colors: lightColors, shadows: lightShadows, gradients: lightGradients },
};

let activeTheme: ThemeName = 'dark';

/** The theme the token objects currently hold. */
export const getThemeName = (): ThemeName => activeTheme;

/** Fills `colors`, `shadows` and `gradients` with a palette, in place. Call before the first screen renders. */
export function applyTheme(name: ThemeName): void {
  activeTheme = name;
  Object.assign(colors, palettes[name].colors);
  Object.assign(shadows, palettes[name].shadows);
  Object.assign(gradients, palettes[name].gradients);
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

export const radii = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 28,
  pill: 999,
} as const;

// Font family names as registered by expo-font (see src/app/_layout.tsx).
export const fonts = {
  regular: 'IBMPlexSansArabic_400Regular',
  medium: 'IBMPlexSansArabic_500Medium',
  semiBold: 'IBMPlexSansArabic_600SemiBold',
  bold: 'IBMPlexSansArabic_700Bold',
} as const;

export const typography = {
  display: { fontFamily: fonts.bold, fontSize: 30, lineHeight: 44 },
  title: { fontFamily: fonts.bold, fontSize: 24, lineHeight: 36 },
  subtitle: { fontFamily: fonts.semiBold, fontSize: 18, lineHeight: 28 },
  body: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 26 },
  caption: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 20 },
  tabLabel: { fontFamily: fonts.medium, fontSize: 11, lineHeight: 14 },
  // M363: three extra steps between the existing ones (no letter-spacing: Arabic joins its letters).
  /** A card's or block's own heading — between subtitle (18) and title (24). */
  headline: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 30 },
  /** Buttons, chips, field labels, list-row titles — between caption (13) and body (16). */
  label: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 22 },
  /** Badges, counters, tiny meta — the smallest readable step. */
  micro: { fontFamily: fonts.medium, fontSize: 11, lineHeight: 16 },
} as const;

/**
 * M195 (owner, 2026-11-04): ONE brand identity for every form — the navy and gold of the club's own
 * e-mails (server/src/mail/royal.ts), nothing invented. The forms read this palette through
 * <FormCard tone="light" | "dark"> (components/form/FormTheme.tsx); the rest of the app keeps the
 * black-and-gold tokens above until the app-wide light mode (M196) lands.
 */
export const brand = {
  navy: '#0d274a',
  navyDeep: '#081a33',
  navySoft: '#1b3a63',
  gold: '#e7ad3f',
  goldDeep: '#b8842a',
  goldPale: '#fbf1dc',
  /** The error red the owner asked for (#D92D20) — the same in both tones. */
  danger: '#D92D20',
  dangerSoft: '#FEF3F2',
} as const;

export type FormTone = 'light' | 'dark';

export type FormPalette = {
  tone: FormTone;
  /** The sheet the form sits on, and the card around it. */
  bg: string;
  card: string;
  cardBorder: string;
  /** Text. */
  ink: string;
  inkSoft: string;
  muted: string;
  placeholder: string;
  /** Inputs (every field, the country row and the pickers share these). */
  field: string;
  fieldBorder: string;
  fieldFocus: string;
  /** Chips: quiet when unselected, navy (or gold on dark) when chosen. */
  chipBg: string;
  chipBorder: string;
  chipText: string;
  chipSelectedBg: string;
  chipSelectedBorder: string;
  chipSelectedText: string;
  /** The primary (gold) button. */
  buttonBg: string;
  buttonBorder: string;
  buttonText: string;
  /** Accents. */
  accent: string;
  danger: string;
  dangerBg: string;
  /** Info notice. */
  noticeBg: string;
  noticeBorder: string;
  noticeText: string;
};

export const formPalettes: Record<FormTone, FormPalette> = {
  light: {
    tone: 'light',
    bg: '#F4F6FA',
    card: '#FFFFFF',
    cardBorder: '#DCE3EE',
    ink: brand.navy,
    inkSoft: '#3E5068',
    muted: '#5F6F86',
    placeholder: '#A9B4C4',
    field: '#FFFFFF',
    fieldBorder: '#C9D3E0',
    fieldFocus: brand.gold,
    chipBg: '#FFFFFF',
    chipBorder: brand.gold,
    chipText: brand.navy,
    chipSelectedBg: brand.navy,
    chipSelectedBorder: brand.navy,
    chipSelectedText: brand.gold,
    buttonBg: brand.gold,
    buttonBorder: brand.goldDeep,
    buttonText: brand.navy,
    // Review 2026-11-15: a deeper gold for text and outlines on the white card (#b8842a read at 3.3:1).
    accent: '#8A6D1D',
    danger: brand.danger,
    dangerBg: brand.dangerSoft,
    noticeBg: brand.goldPale,
    noticeBorder: '#EBD8A8',
    noticeText: brand.navy,
  },
  dark: {
    tone: 'dark',
    bg: brand.navyDeep,
    card: brand.navy,
    cardBorder: brand.navySoft,
    ink: '#FFFFFF',
    inkSoft: '#D5DEEB',
    muted: '#9FB0C6',
    placeholder: '#6E829C',
    field: brand.navyDeep,
    fieldBorder: brand.navySoft,
    fieldFocus: brand.gold,
    chipBg: 'transparent',
    chipBorder: brand.gold,
    chipText: '#FFFFFF',
    chipSelectedBg: brand.gold,
    chipSelectedBorder: brand.gold,
    chipSelectedText: brand.navy,
    buttonBg: brand.gold,
    buttonBorder: brand.goldDeep,
    buttonText: brand.navy,
    accent: brand.gold,
    danger: '#FF6B61',
    dangerBg: 'rgba(217, 45, 32, 0.16)',
    noticeBg: 'rgba(231, 173, 63, 0.12)',
    noticeBorder: 'rgba(231, 173, 63, 0.4)',
    noticeText: '#F3E4B5',
  },
};
