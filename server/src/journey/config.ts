import { z } from 'zod';

import type { AppLang } from '../lang.js';
import type { KV } from '../store.js';

/**
 * M341 «تجربة العضو» (owner, 2026-12-08: «كله ممتاز نفذ»): the wording and the switches of the two features, kept in
 * one document the dashboard edits — the steps card of the home («أكمل تجربتك في النادي») and the one-tap satisfaction
 * question («كيف كانت تجربتك؟»). Marketing content is never hardcoded in the app: the app draws what this sends.
 */
export const JOURNEY_CONFIG_KEY = 'journey:config';

export type Bi = { ar: string; en: string };

/** The four facts the server knows how to check. The dashboard edits their words, order and on/off — never the fact. */
export const STEP_KEYS = ['profile', 'interests', 'booking', 'advisor'] as const;
export type StepKey = (typeof STEP_KEYS)[number];

/** The existing screen each step opens. */
export const STEP_ROUTES: Record<StepKey, string> = {
  profile: '/profile-edit',
  interests: '/news/interests',
  booking: '/agenda',
  advisor: '/advisor',
};

export const STEP_ICONS: Record<StepKey, string> = {
  profile: 'person-circle-outline',
  interests: 'pricetags-outline',
  booking: 'calendar-outline',
  advisor: 'chatbubble-ellipses-outline',
};

export type ChecklistStep = { key: StepKey; on: boolean; title: Bi; hint: Bi };

export type ChecklistConfig = {
  enabled: boolean;
  /** The card leaves the home this many days after the member first could see it. */
  days: number;
  title: Bi;
  subtitle: Bi;
  steps: ChecklistStep[];
};

export type SatisfactionConfig = {
  enabled: boolean;
  /** A subject is asked about for this many days after it ended, then never. */
  days: number;
  question: Bi;
  noteHint: Bi;
  thanks: Bi;
};

export type JourneyConfig = { checklist: ChecklistConfig; satisfaction: SatisfactionConfig };

export const DEFAULT_JOURNEY: JourneyConfig = {
  checklist: {
    enabled: true,
    days: 21,
    title: { ar: 'أكمل تجربتك في النادي', en: 'Complete your club experience' },
    subtitle: { ar: 'خطوات قصيرة لتستفيد من عضويتك كاملة.', en: 'A few short steps to get the most out of your membership.' },
    steps: [
      { key: 'profile', on: true, title: { ar: 'أكمل ملفك الشخصي', en: 'Complete your profile' }, hint: { ar: 'أضف وظيفتك وشركتك ونبذة عنك.', en: 'Add your role, your company and a short bio.' } },
      { key: 'interests', on: true, title: { ar: 'اختر اهتماماتك', en: 'Choose your interests' }, hint: { ar: 'لتصلك الأخبار والمشاريع التي تناسبك.', en: 'So the news and projects you see match what you care about.' } },
      { key: 'booking', on: true, title: { ar: 'احجز أول لقاء', en: 'Book your first meetup' }, hint: { ar: 'تصفّح الفعاليات القادمة واحجز مقعدك.', en: 'Browse the upcoming events and reserve your seat.' } },
      { key: 'advisor', on: true, title: { ar: 'جرّب المستشار', en: 'Try the advisor' }, hint: { ar: 'اطرح عليه سؤالك الأول عن النادي أو عن مشروعك.', en: 'Ask your first question about the club or your project.' } },
    ],
  },
  satisfaction: {
    enabled: true,
    days: 14,
    question: { ar: 'كيف كانت تجربتك؟', en: 'How was your experience?' },
    noteHint: { ar: 'ملاحظة قصيرة (اختياري)', en: 'A short note (optional)' },
    thanks: { ar: 'شكرًا لك، رأيك يصل إلى الإدارة مباشرة.', en: 'Thank you. Your feedback goes straight to the management.' },
  },
};

/** The fixed words around the two cards (buttons, labels): sent with every answer so the app holds no copy of its own. */
export const JOURNEY_CHROME: Record<'hide' | 'send' | 'skip' | 'progress' | 'meetup' | 'service' | 'yourMeetup' | 'yourRequest', Bi> = {
  hide: { ar: 'إخفاء', en: 'Hide' },
  send: { ar: 'إرسال', en: 'Send' },
  skip: { ar: 'تخطٍّ', en: 'Skip' },
  progress: { ar: '{done} من {total}', en: '{done} of {total}' },
  meetup: { ar: 'لقاء', en: 'Meetup' },
  service: { ar: 'خدمة', en: 'Service' },
  yourMeetup: { ar: 'اللقاء الذي حضرته', en: 'The meetup you attended' },
  yourRequest: { ar: 'طلبك الأخير', en: 'Your recent request' },
};

export const pick = (text: Bi, lang: AppLang): string => (lang === 'en' ? text.en : text.ar);

const bi = (max: number) => z.object({ ar: z.string().trim().min(1).max(max), en: z.string().trim().min(1).max(max) });

/** The dashboard saves the WHOLE document (no defaults here: a field that was not sent is a refusal, never a reset). */
export const journeyConfigSchema = z.object({
  checklist: z.object({
    enabled: z.boolean(),
    days: z.number().int().min(1).max(365),
    title: bi(80),
    subtitle: bi(160),
    steps: z
      .array(z.object({ key: z.enum(STEP_KEYS), on: z.boolean(), title: bi(60), hint: bi(140) }))
      .length(STEP_KEYS.length)
      .refine((steps) => new Set(steps.map((step) => step.key)).size === STEP_KEYS.length, { message: 'كل خطوة تظهر مرة واحدة فقط' }),
  }),
  satisfaction: z.object({
    enabled: z.boolean(),
    days: z.number().int().min(1).max(90),
    question: bi(80),
    noteHint: bi(80),
    thanks: bi(160),
  }),
});

const isBi = (value: unknown): value is Bi => {
  const text = value as Partial<Bi> | null;
  return Boolean(text && typeof text.ar === 'string' && text.ar.trim() && typeof text.en === 'string' && text.en.trim());
};

/** A stored document from an older shape keeps what it has; whatever is missing reads as the default. */
export function mergeJourney(stored: Partial<JourneyConfig> | null): JourneyConfig {
  const base = DEFAULT_JOURNEY;
  const checklist = (stored?.checklist ?? {}) as Partial<ChecklistConfig>;
  const satisfaction = (stored?.satisfaction ?? {}) as Partial<SatisfactionConfig>;
  const storedSteps = Array.isArray(checklist.steps) ? checklist.steps.filter((step) => STEP_KEYS.includes(step?.key)) : [];
  const order = [...new Set([...storedSteps.map((step) => step.key), ...STEP_KEYS])];
  const steps = order.map((key): ChecklistStep => {
    const fallback = base.checklist.steps.find((step) => step.key === key) as ChecklistStep;
    const mine = storedSteps.find((step) => step.key === key);
    return { key, on: typeof mine?.on === 'boolean' ? mine.on : fallback.on, title: isBi(mine?.title) ? mine.title : fallback.title, hint: isBi(mine?.hint) ? mine.hint : fallback.hint };
  });
  const days = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback);
  return {
    checklist: {
      enabled: typeof checklist.enabled === 'boolean' ? checklist.enabled : base.checklist.enabled,
      days: days(checklist.days, base.checklist.days),
      title: isBi(checklist.title) ? checklist.title : base.checklist.title,
      subtitle: isBi(checklist.subtitle) ? checklist.subtitle : base.checklist.subtitle,
      steps,
    },
    satisfaction: {
      enabled: typeof satisfaction.enabled === 'boolean' ? satisfaction.enabled : base.satisfaction.enabled,
      days: days(satisfaction.days, base.satisfaction.days),
      question: isBi(satisfaction.question) ? satisfaction.question : base.satisfaction.question,
      noteHint: isBi(satisfaction.noteHint) ? satisfaction.noteHint : base.satisfaction.noteHint,
      thanks: isBi(satisfaction.thanks) ? satisfaction.thanks : base.satisfaction.thanks,
    },
  };
}

export class JourneyConfigStore {
  constructor(private readonly kv: KV) {}

  async load(): Promise<JourneyConfig> {
    return mergeJourney(await this.kv.get<Partial<JourneyConfig>>(JOURNEY_CONFIG_KEY));
  }

  async save(config: JourneyConfig): Promise<JourneyConfig> {
    await this.kv.set(JOURNEY_CONFIG_KEY, config);
    return this.load();
  }
}
