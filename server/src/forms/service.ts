import { randomUUID } from 'node:crypto';

import { RequestError } from '../auth/guard.js';
import type { Me } from '../auth/service.js';
import type { AppLang } from '../lang.js';
import type { Notifier } from '../mail/notify.js';
import { formStatus, fromForm, type RequestStatus } from '../requests/model.js';
import type { MemberNotices } from '../requests/notices.js';
import type { KV } from '../store.js';
import { getFormsContent, isNoneAnswer, NONE_ANSWER, type FormDef, type FormFieldDef } from './content.js';
import { formFileKeyOf, type FormFiles } from './files.js';

/**
 * M16: submissions of the in-app registration forms (شركاء النجاح, the workshop). A submission is
 * validated against the form's own definition, kept for the dashboard list and mailed to the
 * management. Guests may send a public form (the web form is public too); a signed-in sender's
 * account data rides along.
 */
export const FORM_SUBMISSIONS_KEY = 'forms:submissions';
const MAX_SUBMISSIONS = 3000;
const MAX_TEXT = 300;
const MAX_LONG_TEXT = 2000;
export const AGREED = '1';
/** M360: what a link answer looks like — no spaces and a dot inside («example.com», «https://play.google.com/…»). */
const LINK_SHAPE = /^[^\s.]+(\.[^\s.]+)+$/u;

export type FormAnswer = { key: string; label: string; value: string };

export type FormSubmission = {
  id: string;
  formKey: string;
  formTitle: string;
  /** Null when a guest sent a public form. */
  contactId: number | null;
  name: string;
  phone: string;
  email: string;
  personaLabel: string;
  answers: FormAnswer[];
  createdAt: string;
  handled: boolean;
  handledBy: string | null;
  handledAt: string | null;
  /** M138: the finer status (`handled` stays for old rows and the toggle), the admin's note, the member's language. */
  status?: RequestStatus;
  adminNote?: string | null;
  lang?: AppLang;
};

export type MySubmission = Pick<FormSubmission, 'id' | 'formKey' | 'createdAt'> & { /** M291: still waiting for the management. */ open: boolean };

/** A request the management has not closed yet. */
const OPEN_STATUSES: ReadonlySet<RequestStatus> = new Set(['pending', 'in_progress']);

export function mySubmission(entry: FormSubmission): MySubmission {
  const { id, formKey, createdAt } = entry;
  return { id, formKey, createdAt, open: OPEN_STATUSES.has(formStatus(entry)) };
}

/** What one field accepts; selects accept the choice in either language (the app sends what it shows). */
function fieldProblem(field: FormFieldDef, raw: string, optionsOf: (field: FormFieldDef) => Set<string>): string | null {
  const value = raw.trim();
  // M360: a link field that takes «لا يوجد» says so when it is left empty or holds neither.
  if (field.orNone && field.type === 'text') {
    if (!value) return field.required ? `اكتب «${field.label}»، أو اكتب «${NONE_ANSWER}»` : null;
    if (isNoneAnswer(value)) return null;
    return value.length <= MAX_TEXT && LINK_SHAPE.test(value) ? null : `اكتب «${field.label}» كاملًا، أو اكتب «${NONE_ANSWER}»`;
  }
  // M324: a required attachment asks for the upload, not for typing.
  if (!value) return field.required ? (field.type === 'file' ? `ارفع «${field.label}» أولًا من زر الإرفاق` : `اكتب «${field.label}» أولًا`) : null;
  if (field.type === 'agree') return value === AGREED ? null : `وافق على «${field.label}» أولًا`;
  if (field.type === 'select') return optionsOf(field).has(value) ? null : `اختر قيمة من قائمة «${field.label}»`;
  // M193: the file itself is checked against the store in submit(); here only its link shape.
  if (field.type === 'file') return formFileKeyOf(value) ? null : `ارفع «${field.label}» من زر الإرفاق`;
  const max = field.type === 'textarea' ? MAX_LONG_TEXT : MAX_TEXT;
  return value.length > max ? `«${field.label}» أطول من المسموح` : null;
}

type Deps = { kv: KV; notifier: Notifier; notices?: MemberNotices };

export class FormsService {
  private chain: Promise<unknown> = Promise.resolve();
  private files: FormFiles | null = null;

  constructor(private readonly deps: Deps) {}

  /** M193: the attachment store (wired once the media store exists). */
  attachFiles(files: FormFiles): void {
    this.files = files;
  }

  /** «ملفاتي»: told of every attachment a signed-in member sent with a form (key, the field's label). */
  private keepInLibrary: ((contactId: number, key: string, label: string) => void) | null = null;

  attachLibrary(keep: (contactId: number, key: string, label: string) => void): void {
    this.keepInLibrary = keep;
  }

  private async load(): Promise<FormSubmission[]> {
    return (await this.deps.kv.get<{ submissions: FormSubmission[] }>(FORM_SUBMISSIONS_KEY))?.submissions ?? [];
  }

  private mutate<T>(change: (submissions: FormSubmission[]) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const submissions = await this.load();
      const result = change(submissions);
      submissions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      await this.deps.kv.set(FORM_SUBMISSIONS_KEY, { submissions: submissions.slice(0, MAX_SUBMISSIONS) });
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  async mine(contactId: number): Promise<FormSubmission[]> {
    return (await this.load()).filter((entry) => entry.contactId === contactId);
  }

  async list(): Promise<FormSubmission[]> {
    return this.load();
  }

  async submit(formKey: string, raw: Record<string, string>, me: Me | null, now = new Date(), lang: AppLang = 'ar'): Promise<FormSubmission> {
    const arabic = await getFormsContent(this.deps.kv, 'ar');
    const form = arabic.forms.find((entry) => entry.key === formKey);
    if (!form) throw new RequestError('not_found', 'هذا النموذج غير موجود', 404);
    if (form.access !== 'everyone' && !me) throw new RequestError('unauthorized', 'سجّل الدخول أولًا', 401);
    // M73: the «شخصية ومسيرة» application is for subscribed members only — the server is the gate, never the client.
    if (form.access === 'member' && me?.membership.status !== 'active') {
      throw new RequestError('members_only', 'هذا النموذج للأعضاء المشتركين فقط — فعّل عضويتك السنوية ثم قدّم', 403);
    }
    if (!form.open) throw new RequestError('closed', form.closedText || 'التسجيل مغلق حاليًا', 409);

    // The app of either language sends the choice it shows; both readings of the list are accepted.
    const english = await getFormsContent(this.deps.kv, 'en');
    const optionsOf = (field: FormFieldDef): Set<string> => {
      const twin = english.forms.find((entry) => entry.key === form.key)?.fields.find((entry) => entry.key === field.key);
      return new Set([...(field.options ?? []), ...(twin?.options ?? [])]);
    };
    // M360: a field tied to another answer (`showIf`) is in the form only while that answer says so. One that is out
    // is neither asked nor kept — an app that does not know the rule still shows it, and may send it ticked or filled.
    const twinForm = english.forms.find((entry) => entry.key === form.key);
    const inForm = (field: FormFieldDef): boolean => {
      const rule = field.showIf;
      const other = rule ? form.fields.find((entry) => entry.key === rule.key) : undefined;
      // A rule whose question the owner removed asks nothing: the field stays.
      if (!rule || !other) return true;
      const answer = (raw[other.key] ?? '').trim();
      if (rule.none) return isNoneAnswer(answer);
      if (rule.option === undefined) return true;
      const twin = twinForm?.fields.find((entry) => entry.key === other.key);
      return answer !== '' && [other.options?.[rule.option], twin?.options?.[rule.option]].includes(answer);
    };
    const out = new Set(form.fields.filter((field) => !inForm(field)).map((field) => field.key));
    for (const field of form.fields) {
      if (out.has(field.key)) continue;
      // M324: a required attachment is asked for only where attachments can be stored at all (production and test
      // both can); a server without the store keeps taking the form, as its own message below says.
      if (field.type === 'file' && !this.files && !(raw[field.key] ?? '').trim()) continue;
      const asked = field.requiredIfShown && !field.required ? { ...field, required: true } : field;
      const problem = fieldProblem(asked, raw[field.key] ?? '', optionsOf);
      // M253: the refusal names its field, so the app paints that field red and goes to it.
      if (problem) throw new RequestError('invalid_field', problem, 400, { field: field.key });
    }
    // M193: an attachment must really have arrived; its answer is kept as the canonical private link.
    const fileLinks = new Map<string, string>();
    for (const field of form.fields) {
      const value = (raw[field.key] ?? '').trim();
      if (field.type !== 'file' || !value || out.has(field.key)) continue;
      if (!this.files) throw new RequestError('uploads_unavailable', 'رفع الملفات غير متاح حاليًا، أرسل الطلب بدون الملف وستطلبه منك الإدارة', 503);
      await this.files.check(value, field.label);
      const fileKey = formFileKeyOf(value) ?? '';
      fileLinks.set(field.key, this.files.linkFor(fileKey));
      // Owner (2026-12-17): what a member uploads once stays in «ملفاتي» — also from a binary that does not ask for it.
      if (me && fileKey) this.keepInLibrary?.(me.id, fileKey, field.label);
    }

    const answers: FormAnswer[] = form.fields.map((field) => {
      // M360: a field out of the form answers nothing («لا» for a tick box), and «لا يوجد» is kept in one spelling.
      const sent = out.has(field.key) ? '' : (raw[field.key] ?? '').trim();
      const typed = field.orNone && isNoneAnswer(sent) ? NONE_ANSWER : sent;
      return {
        key: field.key,
        label: field.label,
        // M268: an OPTIONAL tick box left empty reads «لا» — it used to be recorded «نعم» whatever the member did
        // (every tick box was required until now, so the value was always true).
        value: field.type === 'agree' ? (sent === AGREED ? 'نعم' : 'لا') : (fileLinks.get(field.key) ?? typed),
      };
    });
    const byPrefill = (wanted: FormFieldDef['prefill']): string => {
      const field = form.fields.find((entry) => entry.prefill === wanted);
      return field ? (raw[field.key] ?? '').trim() : '';
    };
    const formName = [byPrefill('firstName'), byPrefill('lastName')].filter(Boolean).join(' ');
    const submission: FormSubmission = {
      id: randomUUID(),
      formKey: form.key,
      formTitle: form.title,
      contactId: me?.id ?? null,
      name: formName || me?.name || '',
      phone: byPrefill('phone') || me?.phone || '',
      email: byPrefill('email') || me?.email || '',
      personaLabel: me?.personaLabel ?? '',
      answers,
      createdAt: now.toISOString(),
      handled: false,
      handledBy: null,
      handledAt: null,
      status: 'pending',
      lang,
    };
    await this.mutate((submissions) => {
      // M291 `reopen`: only a request still waiting holds the next one back.
      const holds = (entry: FormSubmission): boolean => !form.reopen || OPEN_STATUSES.has(formStatus(entry));
      if (form.once && me && submissions.some((entry) => entry.contactId === me.id && entry.formKey === form.key && holds(entry))) {
        throw new RequestError('already_registered', 'سجّلنا طلبك في هذا النموذج من قبل، وستتواصل معك الإدارة', 409);
      }
      submissions.push(submission);
    });
    this.deps.notifier.formSubmitted(submission);
    // M138: the member's own receipt (guests get nothing — no account to follow it from).
    if (me) this.deps.notices?.received(fromForm(submission), { email: me.email, contactEmail: me.contactEmail, name: me.name, lang });
    return submission;
  }

  /** M138: the dashboard's status control; the member is mailed and pushed on a real change. */
  async setStatus(id: string, status: RequestStatus, adminName: string, note = '', now = new Date()): Promise<FormSubmission> {
    const { entry, changed } = await this.mutate((submissions) => {
      const entry = submissions.find((submission) => submission.id === id);
      if (!entry) throw new RequestError('not_found', 'هذا التسجيل غير موجود', 404);
      const changed = formStatus(entry) !== status;
      entry.status = status;
      entry.handled = status === 'done';
      entry.handledBy = status === 'pending' ? null : adminName;
      entry.handledAt = status === 'pending' ? null : now.toISOString();
      if (note.trim()) entry.adminNote = note.trim().slice(0, 300);
      return { entry, changed };
    });
    if (changed && entry.contactId !== null) this.deps.notices?.changed(fromForm(entry), { email: entry.email, name: entry.name, lang: entry.lang, phone: entry.phone });
    return entry;
  }

  /** The dashboard marks a submission answered (or back again); the name on the toggle is kept. */
  async setHandled(id: string, handled: boolean, adminName: string, now = new Date()): Promise<FormSubmission> {
    return this.setStatus(id, handled ? 'done' : 'pending', adminName, '', now);
  }

  /** The open forms and their titles, for the dashboard's filter chips. */
  async definitions(): Promise<Pick<FormDef, 'key' | 'title' | 'open'>[]> {
    const content = await getFormsContent(this.deps.kv, 'ar');
    return content.forms.map(({ key, title, open }) => ({ key, title, open }));
  }
}
