import type { FormDef, FormField } from '@/api/forms';
import type { StringKey } from '@/i18n';

/**
 * M345 (owner, 2026-12-08: شركاء النجاح «في 3 خطوات قصيرة بشريط تقدم»): the long registration form, one short
 * step at a time. The fields stay the server's own (the owner edits them from the dashboard); this only says
 * which step each one sits in. A field the app does not know yet — one the owner added later — finds its place
 * by its type: an attachment or a tick box closes the form, anything typed belongs to the project.
 */
export type FormStep = { title: StringKey; fields: FormField[] };

type Layout = { titles: [StringKey, StringKey, StringKey]; first: string[]; second: string[] };

const LAYOUTS: Record<string, Layout> = {
  'success-partners': {
    titles: ['form.steps.you', 'form.steps.project', 'form.steps.confirm'],
    first: ['firstName', 'lastName', 'country', 'city', 'whatsapp', 'email'],
    second: ['company', 'stage', 'sector', 'summary', 'website'],
  },
};

/** The steps of a form that has them, in order and never empty; null = the form shows on one sheet as before. */
export function stepsOf(form: Pick<FormDef, 'key' | 'fields'>): FormStep[] | null {
  const layout = LAYOUTS[form.key];
  if (!layout) return null;
  const groups: FormField[][] = [[], [], []];
  for (const field of form.fields) {
    const index = layout.first.includes(field.key) ? 0 : layout.second.includes(field.key) ? 1 : field.type === 'file' || field.type === 'agree' ? 2 : 1;
    groups[index]?.push(field);
  }
  const steps = groups.map((fields, index) => ({ title: layout.titles[index] ?? layout.titles[0], fields })).filter((step) => step.fields.length > 0);
  return steps.length > 1 ? steps : null;
}

/** The step a field sits in (0 when the form has no such field). */
export function stepOfField(steps: FormStep[], fieldKey: string): number {
  const index = steps.findIndex((step) => step.fields.some((field) => field.key === fieldKey));
  return index < 0 ? 0 : index;
}
