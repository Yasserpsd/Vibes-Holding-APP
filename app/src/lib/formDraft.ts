import { loadLargeSetting, saveLargeSetting } from '@/lib/deviceStore';

/**
 * M345 (owner, 2026-12-08, the 1.5.0 «رحلة الطلب»): what a member typed into a long registration form, kept on
 * his own phone — he leaves the screen, or the system closes the app behind him, and he comes back to the step he
 * was on with every answer in place. One draft per form AND per account (a second account on the same phone never
 * reads the first one's words); it goes the moment the request is sent, and after a month untouched.
 */
const PREFIX = 'investorsclub.form.draft';
const FRESH_MS = 30 * 24 * 60 * 60_000;
const MAX_VALUE = 2000;

export type FormDraft = { step: number; answers: Record<string, string> };

/** Only letters, digits, `.`, `-` and `_` are safe in a device-store key. */
const keyOf = (formKey: string, accountId: number): string => `${PREFIX}.${formKey.replace(/[^A-Za-z0-9._-]/g, '_')}.${accountId}`;

export async function loadFormDraft(formKey: string, accountId: number): Promise<FormDraft | null> {
  try {
    const raw = await loadLargeSetting(keyOf(formKey, accountId));
    if (!raw) return null;
    const stored = JSON.parse(raw) as { at?: unknown; step?: unknown; answers?: unknown };
    if (typeof stored.at !== 'number' || Date.now() - stored.at > FRESH_MS || !stored.answers || typeof stored.answers !== 'object') {
      clearFormDraft(formKey, accountId);
      return null;
    }
    const answers: Record<string, string> = {};
    for (const [field, value] of Object.entries(stored.answers as Record<string, unknown>)) {
      if (typeof value === 'string') answers[field] = value.slice(0, MAX_VALUE);
    }
    return { step: typeof stored.step === 'number' && stored.step > 0 ? Math.floor(stored.step) : 0, answers };
  } catch {
    return null;
  }
}

export function saveFormDraft(formKey: string, accountId: number, draft: FormDraft): void {
  void saveLargeSetting(keyOf(formKey, accountId), JSON.stringify({ at: Date.now(), step: draft.step, answers: draft.answers })).catch(() => undefined);
}

export function clearFormDraft(formKey: string, accountId: number): void {
  void saveLargeSetting(keyOf(formKey, accountId), null).catch(() => undefined);
}
