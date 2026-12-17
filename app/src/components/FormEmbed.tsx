import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type Ref, type RefObject } from 'react';
import { Pressable, Text, View, type ScrollView } from 'react-native';

import { AGREED, fieldShown, isNoneAnswer, looksLikeLink, NONE_ANSWER, useFormDef, useMyFormSubmissions, useSubmitForm, type FormDef, type FormField as FormFieldDef } from '@/api/forms';
import type { Me } from '@/api/auth';
import { receiptHref } from '@/api/requests';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { ErrorSummary, FieldError, RequiredMark } from '@/components/form/FormParts';
import { useFormErrors } from '@/components/form/useFormErrors';
import { FormFailure, failureOf } from '@/components/form/FormFailure';
import { FormField } from '@/components/FormField';
import { FormFileField } from '@/components/FormFileField';
import { GlassCard } from '@/components/lux';
import { showMembershipGate } from '@/components/MembershipGate';
import { entranceDelay, FadeInView, GrowBar, PopIn } from '@/components/motion';
import { PaperCard, usePaper } from '@/components/paper';
import { Notice } from '@/components/Notice';
import { PreviousReply, RequestStateCard } from '@/components/request/RequestJourney';
import { StateView } from '@/components/StateView';
import { VoiceFill, type FillField } from '@/components/VoiceFill';
import { t } from '@/i18n';
import { arrowForward, textStart } from '@/i18n/direction';
import { clearFormDraft, loadFormDraft, saveFormDraft, type FormDraft } from '@/lib/formDraft';
import { stepOfField, stepsOf, type FormStep } from '@/lib/formSteps';
import { openLink } from '@/lib/openLink';
import { isEmail } from '@/lib/validation';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/**
 * M119: the M16 registration form as an embeddable block — the form screen renders it alone,
 * and a meetup page renders it under the meetup's video and pitch. The server defines the
 * fields and validates the answers; access gates (sign-in, membership, closed, already sent)
 * show their friendly face here.
 * The hosting screen may pass its ScrollView ref: a failed submit then scrolls to the first red field.
 */
/** M268: `ticks` = optional tick boxes that arrive already ticked (the choices made on the programme's service page). */
export function FormEmbed({ formKey, scrollRef, ticks }: { formKey: string | undefined; scrollRef?: RefObject<ScrollView | null>; ticks?: string[] }) {
  const router = useRouter();
  const { status, me } = useAuth();
  const { data, isLoading, error, refetch } = useFormDef(formKey);
  const signedIn = status === 'signedIn' && Boolean(me);
  const mine = useMyFormSubmissions(signedIn);

  if (!data) return <StateView loading={isLoading} error={error} onRetry={() => void refetch()} />;

  const { form } = data;
  // A once-only form waits for the member's own submissions, so the form never flashes before «already sent».
  if (form.once && signedIn && mine.isLoading) return <StateView loading />;
  // M345: the member's own request of a once-only form — while it waits (and, for a form that never reopens, after
  // the reply too) its state stands where the form was. A form that reopens loses its closed requests here (M338).
  const held = form.once ? (mine.data?.submissions.find((entry) => entry.formKey === form.key) ?? null) : null;
  // Before every other door: a request that waits is shown even when the registration has closed since.
  if (held) return <RequestStateCard kind="form" id={held.id} canReapply={Boolean(form.reopen)} />;

  if (!form.open) {
    return (
      <FadeInView>
        <Notice tone="warning" text={form.closedText} />
      </FadeInView>
    );
  }
  if (form.access !== 'everyone' && !signedIn) {
    return (
      <>
        {form.scopeNotice ? (
          <FadeInView>
            <Notice text={form.scopeNotice} />
          </FadeInView>
        ) : null}
        <FadeInView>
          <Notice tone="warning" text={t('form.guest')} />
        </FadeInView>
        <FadeInView delay={entranceDelay(1)}>
          <AppButton label={t('form.signIn')} icon="log-in-outline" onPress={() => router.push('/auth/login')} />
        </FadeInView>
      </>
    );
  }
  if (form.access === 'member' && me?.membership.status !== 'active') {
    // M73: the server refuses non-members anyway; this is the friendly face of that gate.
    return (
      <>
        <FadeInView>
          <Notice tone="warning" text={t('form.membersOnly')} />
        </FadeInView>
        <FadeInView delay={entranceDelay(1)}>
          {/* M120 (owner): the lock answers with the subscribe popup — price and pay in one tap. */}
          <AppButton label={t('gate.activateNow')} icon="star-outline" onPress={showMembershipGate} />
        </FadeInView>
      </>
    );
  }
  const steps = stepsOf(form);
  // Mounted once the account is known, so the fields start prefilled without an effect.
  return (
    <>
      {/* M170 (owner, 2026-10-31): a signed-in NON-MEMBER reads the condition before he fills the form —
          the page stays open to everyone, the project simply waits for the membership. Guests see nothing extra. */}
      {/* M354 (owner, 2026-12-12): «نتعامل فقط مع المشاريع داخل المملكة» — everyone reads it before the first field. */}
      {form.scopeNotice ? (
        <FadeInView>
          <Notice text={form.scopeNotice} />
        </FadeInView>
      ) : null}
      {form.nonMemberNotice && me && me.membership.status !== 'active' ? <MemberNotice text={form.nonMemberNotice} /> : null}
      {/* M345: the form opened again after the management answered — the answer stays one tap away. */}
      {signedIn && form.once && form.reopen ? <PreviousReply formKey={form.key} /> : null}
      {steps && me ? (
        <DraftedForm key={`${form.key}-${me.id}`} form={form} me={me} signedIn={signedIn} scrollRef={scrollRef} ticks={ticks} steps={steps} />
      ) : (
        <Form key={form.key} form={form} me={me} signedIn={signedIn} scrollRef={scrollRef} ticks={ticks} steps={steps} draft={null} />
      )}
    </>
  );
}

/** What the signed-in account already answers; the member can still edit every field. */
function prefillOf(field: FormFieldDef, me: Me | null): string {
  if (!me || !field.prefill) return '';
  if (field.prefill === 'phone') return me.phone;
  if (field.prefill === 'email') return me.email;
  const space = me.name.indexOf(' ');
  if (field.prefill === 'firstName') return space < 0 ? me.name : me.name.slice(0, space);
  return space < 0 ? '' : me.name.slice(space + 1);
}

type FormProps = {
  form: FormDef;
  me: Me | null;
  signedIn: boolean;
  scrollRef?: RefObject<ScrollView | null>;
  ticks?: string[];
  /** M345: the form's short steps (شركاء النجاح); null = one sheet, as every other form. */
  steps: FormStep[] | null;
  /** M345: what the member typed last time, read from his phone before the form mounts. */
  draft: FormDraft | null;
};

/** M345: the stepped form waits for its draft, so the fields start from it without an effect. */
function DraftedForm(props: Omit<FormProps, 'draft' | 'me'> & { me: Me }) {
  const { form, me } = props;
  const [draft, setDraft] = useState<FormDraft | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void loadFormDraft(form.key, me.id).then((stored) => {
      if (alive) setDraft(stored);
    });
    return () => {
      alive = false;
    };
  }, [form.key, me.id]);
  if (draft === undefined) return <StateView loading />;
  return <Form {...props} draft={draft} />;
}

/**
 * Where every field starts: the draft's value when there is one, else the account's own data.
 * Only an OPTIONAL tick box may arrive ticked (from the service page or the draft): a required agreement is
 * always the member's own tap in this sitting, so a draft never restores it.
 */
function startAnswers(form: FormDef, me: Me | null, ticks: string[] | undefined, draft: FormDraft | null): Record<string, string> {
  return Object.fromEntries(
    form.fields.map((field) => {
      const kept = draft?.answers[field.key];
      if (kept === undefined) return [field.key, field.type === 'agree' && !field.required && ticks?.includes(field.key) ? AGREED : prefillOf(field, me)];
      if (field.type === 'agree') return [field.key, !field.required && kept === AGREED ? AGREED : ''];
      // A choice that left the list since (the owner edited it, or the app changed language) is asked again.
      if (field.type === 'select') return [field.key, (field.options ?? []).includes(kept) ? kept : ''];
      return [field.key, kept];
    }),
  );
}

/**
 * M354: a phone number that is complete enough to judge and is not a Saudi one («+966…», «00966…», «05XXXXXXXX»,
 * «5XXXXXXXX»). A number still being typed says nothing.
 */
function fromAbroad(phone: string): boolean {
  const digits = phone.replace(/\D+/g, '').replace(/^00/, '');
  if (digits.length < 9) return false;
  return !(digits.startsWith('966') || /^05\d{8}$/.test(digits) || /^5\d{8}$/.test(digits));
}

/** M360: a question shown only on another answer is asked for whenever it is on the sheet (`requiredIfShown`). */
function isRequired(field: FormFieldDef): boolean {
  return field.required || Boolean(field.requiredIfShown);
}

/** The anchor of the step header: «التالي» brings the screen back to it. */
const STEP_TOP = '__step-top';

function Form({ form, me, signedIn, scrollRef, ticks, steps, draft }: FormProps) {
  const router = useRouter();
  const submit = useSubmitForm(form.key);
  const [answers, setAnswers] = useState<Record<string, string>>(() => startAnswers(form, me, ticks, draft));
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // M193: an attachment still on its way holds the submit button.
  // Several attachment fields can be busy at once (M365-17: a field fills itself from «ملفاتي»): the form waits for all.
  const [uploads, setUploads] = useState(0);
  const uploading = uploads > 0;
  const setUploading = (_busy: false) => setUploads(0);
  const trackUpload = useCallback((busy: boolean) => setUploads((count) => Math.max(0, count + (busy ? 1 : -1))), []);
  // The red-error discipline of every form (M195): the red field + its message, a summary on top, a scroll to the first one.
  const marks = useFormErrors<string>(scrollRef);
  // M345: the step on screen, and the draft that follows every change.
  const [step, setStep] = useState(() => (steps && draft ? Math.min(draft.step, steps.length - 1) : 0));
  const [restored, setRestored] = useState(Boolean(draft));
  const [dirty, setDirty] = useState(false);
  const draftOwner = steps && me ? me.id : null;
  const waiting = useRef<FormDraft | null>(null);
  const flushDraft = useCallback(() => {
    const latest = waiting.current;
    if (!latest || draftOwner === null) return;
    waiting.current = null;
    saveFormDraft(form.key, draftOwner, latest);
  }, [form.key, draftOwner]);
  // A pause in the typing writes the draft; leaving the screen writes what the pause had not yet.
  useEffect(() => {
    if (draftOwner === null || !dirty) return undefined;
    waiting.current = { step, answers };
    const timer = setTimeout(flushDraft, 500);
    return () => clearTimeout(timer);
  }, [answers, step, dirty, draftOwner, flushDraft]);
  useEffect(() => flushDraft, [flushDraft]);

  const allKeys = form.fields.map((field) => field.key);
  // M360: a question tied to another answer (the store links, the «build it for me» ticks) is on the sheet only
  // while that answer says so; it is neither checked nor sent while it is off.
  const inForm = (field: FormFieldDef) => fieldShown(field, form.fields, answers);
  const shown = (steps ? (steps[step]?.fields ?? form.fields) : form.fields).filter(inForm);
  const lastStep = !steps || step >= steps.length - 1;
  // M358: the last page of شركاء النجاح — its tick boxes are the two paths, each a card the member taps.
  const pathsStep = Boolean(steps?.[step]?.paths);
  const pathKeys = steps?.find((entry) => entry.paths)?.fields.map((field) => field.key) ?? [];

  const setAnswer = (fieldKey: string, value: string) => {
    setAnswers((current) => ({ ...current, [fieldKey]: value }));
    setDirty(true);
    marks.clear(fieldKey);
    // The line under the button described the old problem; the next submit writes a fresh one.
    setProblem(null);
  };

  /** What is wrong in these fields: the red line of each, and the first one as a sentence for the line by the button. */
  const problemsOf = (fields: FormFieldDef[]): { found: Record<string, string>; first: string | null } => {
    const found: Record<string, string> = {};
    let first: string | null = null;
    for (const field of fields) {
      if (!inForm(field)) continue;
      const value = (answers[field.key] ?? '').trim();
      const required = isRequired(field);
      let message: string | null = null;
      let sentence: string | null = null;
      if (required && !value && pathKeys.includes(field.key)) {
        // A path is named by its title (the label's first line), never by its whole text.
        message = t('form.paths.tap');
        sentence = t('form.paths.missing', { field: pathParts(field.label).title });
      } else if (required && !value) {
        message = field.type === 'agree' ? t('form.agree', { field: field.label }) : field.type === 'select' ? t('form.error.choose') : field.orNone ? t('form.error.linkOrNone') : t('form.error.required');
        sentence = field.type === 'agree' ? message : t('form.missing', { field: field.label });
      } else if (value && field.prefill === 'email' && !isEmail(value)) {
        message = t('form.error.email');
        sentence = message;
      } else if (value && field.orNone && !isNoneAnswer(value) && !looksLikeLink(value)) {
        // M360: a link field holds a link or «لا يوجد», nothing else.
        message = t('form.error.linkOrNone');
        sentence = t('form.missing', { field: field.label });
      }
      if (message) {
        found[field.key] = message;
        first ??= sentence;
      }
    }
    return { found, first };
  };

  const goToStep = (next: number) => {
    setStep(next);
    setDirty(true);
    setProblem(null);
    // The attachment field leaves the screen with its step, and its upload stops with it (FormFileField).
    setUploading(false);
    setTimeout(() => marks.scrollTo(STEP_TOP), 60);
  };

  const nextStep = () => {
    if (uploading) {
      setProblem(t('form.file.wait'));
      return;
    }
    const { found, first } = problemsOf(shown);
    if (marks.fail(found, shown.map((field) => field.key))) {
      setProblem(first);
      return;
    }
    goToStep(step + 1);
  };

  const startOver = () => {
    waiting.current = null;
    if (draftOwner !== null) clearFormDraft(form.key, draftOwner);
    setAnswers(startAnswers(form, me, ticks, null));
    setStep(0);
    setRestored(false);
    setDirty(false);
    setUploading(false);
    setProblem(null);
    marks.reset();
  };

  const send = () => {
    if (submit.isPending) return;
    if (uploading) {
      setProblem(t('form.file.wait'));
      return;
    }
    // The line under the button names the first problem, for a long form scrolled far from the red field.
    const { found, first } = problemsOf(form.fields);
    const firstKey = allKeys.find((key) => found[key]);
    // A problem on an earlier step: the form goes back to that step, then to the red field.
    if (steps && firstKey) setStep(stepOfField(steps, firstKey));
    if (marks.fail(found, allKeys)) {
      setProblem(first);
      return;
    }
    setProblem(null);
    // M360: a question that is off the sheet sends nothing (a tick made before the member said he has an app).
    const sending = Object.fromEntries(form.fields.map((field) => [field.key, inForm(field) ? (answers[field.key] ?? '') : '']));
    submit.mutate(sending, {
      onSuccess: ({ submission }) => {
        // M345: the request is with the management — the draft has done its work.
        waiting.current = null;
        if (draftOwner !== null) clearFormDraft(form.key, draftOwner);
        setDirty(false);
        setSent(true);
        if (signedIn) {
          // M345: a member's send opens its full receipt; behind it the form gives its place to the request's state.
          router.push(receiptHref('form', submission.id, { fresh: true }) as Href);
          return;
        }
        // A guest has no timeline: the confirmation sits at the top of the page; the long form had scrolled him down.
        scrollRef?.current?.scrollTo({ y: 0, animated: true });
      },
      // M253: a field the server refused turns red with the server's sentence, and the screen goes to it.
      onError: (cause) => {
        const taken = marks.fromServer(cause, allKeys);
        const firstTaken = allKeys.find((key) => taken.includes(key));
        if (steps && firstTaken) setStep(stepOfField(steps, firstTaken));
      },
    });
  };

  if (sent) {
    // V2: the confirmation lands with a golden pop — celebratory, but quiet.
    return (
      <>
        <FadeInView offset={12} style={styles.success}>
          <PopIn delay={120}>
            <Ionicons name="checkmark-circle" size={48} color={colors.gold} />
          </PopIn>
          <Text style={styles.successText}>{form.successText}</Text>
        </FadeInView>
        {form.memberNudge && me?.membership.status !== 'active' ? <MemberNotice title={t('form.nudgeTitle')} text={form.memberNudge} delay={200} /> : null}
      </>
    );
  }

  // M142: every field but the consent box can be spoken. A stepped form speaks the step on screen.
  const spoken = shown
    .filter((field) => field.type !== 'agree' && field.type !== 'file')
    .map(
      (field): FillField => ({
        key: field.key,
        label: field.label,
        type: field.type === 'select' ? 'select' : field.type === 'textarea' ? 'textarea' : field.prefill === 'phone' ? 'phone' : field.prefill === 'email' ? 'email' : 'text',
        options: field.options,
        required: isRequired(field),
      }),
    );

  return (
    // M85 (owner): the whole registration form sits on one paper sheet.
    <PaperCard pinned>
      {steps ? (
        // M345 (owner, 2026-12-08): «3 خطوات قصيرة بشريط تقدم» — where the member is, and how far.
        <View ref={marks.anchor(STEP_TOP)} collapsable={false} style={styles.stepHead}>
          <View style={styles.stepRow}>
            <Text style={styles.stepTitle}>{t(steps[step]?.title ?? 'form.steps.you')}</Text>
            <Text style={styles.stepCount}>{t('form.steps.count', { step: step + 1, total: steps.length })}</Text>
          </View>
          <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: steps.length, now: step + 1 }}>
            <GrowBar percent={((step + 1) / steps.length) * 100} color={colors.paperGold} trackColor={colors.paperBorder} height={6} />
          </View>
          {restored ? (
            <View style={styles.draftRow}>
              <Ionicons name="bookmark-outline" size={15} color={colors.paperGold} />
              <Text style={styles.draftText}>{t('form.draft.restored')}</Text>
              <Pressable accessibilityRole="button" hitSlop={8} onPress={startOver}>
                <Text style={styles.draftLink}>{t('form.draft.reset')}</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}
      <ErrorSummary count={marks.count} />
      {steps && !spoken.length ? null : (
        <VoiceFill
          fields={spoken}
          values={answers}
          onFill={(values) => {
            setAnswers((current) => ({ ...current, ...values }));
            setDirty(true);
          }}
        />
      )}
      {pathsStep && (form.pathsTitle || form.pathsNotice) ? (
        <FadeInView style={styles.pathsHead}>
          {form.pathsTitle ? <Text style={styles.pathsTitle}>{form.pathsTitle}</Text> : null}
          {form.pathsNotice ? <Text style={styles.pathsNotice}>{form.pathsNotice}</Text> : null}
        </FadeInView>
      ) : null}
      {shown.map((field, index) => (
        <FadeInView key={field.key} delay={entranceDelay(index)}>
          {pathsStep && field.type === 'agree' ? (
            <PathCard field={field} value={answers[field.key] ?? ''} onChange={(value) => setAnswer(field.key, value)} error={marks.errors[field.key]} anchorRef={marks.anchor(field.key)} />
          ) : field.type === 'file' ? (
            <View ref={marks.anchor(field.key)} collapsable={false} style={styles.fileBox}>
              <FormFileField
                formKey={form.key}
                fieldKey={field.key}
                label={field.label}
                required={field.required}
                signedIn={signedIn}
                value={answers[field.key] ?? ''}
                onChange={(value) => setAnswer(field.key, value)}
                onBusy={trackUpload}
              />
              {marks.errors[field.key] ? <FieldError text={marks.errors[field.key] ?? ''} /> : null}
            </View>
          ) : (
            <Field field={field} value={answers[field.key] ?? ''} onChange={(value) => setAnswer(field.key, value)} error={marks.errors[field.key]} anchorRef={marks.anchor(field.key)} />
          )}
          {/* M354 (owner: «لو رقمه من خارج السعودية تطلع له النوت دي… وهو بيكتب بياناته»). */}
          {form.abroadNotice && field.prefill === 'phone' && fromAbroad(answers[field.key] ?? '') ? (
            // On the paper sheet, in the sheet's own ink: the dark-theme notice colours do not read there.
            <View style={styles.abroad}>
              <Ionicons name="information-circle-outline" size={18} color={colors.paperGold} />
              <Text style={styles.abroadText}>{form.abroadNotice}</Text>
            </View>
          ) : null}
        </FadeInView>
      ))}
      {problem ? (
        <FadeInView offset={8}>
          <Notice tone="warning" text={problem} support />
        </FadeInView>
      ) : null}
      {submit.error ? (
        <FadeInView offset={8}>
          <FormFailure failure={failureOf(submit.error)} onRetry={send} />
        </FadeInView>
      ) : null}
      <FadeInView delay={entranceDelay(shown.length)} style={styles.buttons}>
        {lastStep ? (
          <AppButton label={form.submitLabel} icon="paper-plane-outline" loading={submit.isPending} disabled={uploading} onPress={send} />
        ) : (
          <AppButton label={t('form.steps.next')} icon={arrowForward()} onPress={nextStep} />
        )}
        {steps && step > 0 ? <AppButton label={t('form.steps.back')} variant="outline" onPress={() => (submit.isPending ? undefined : goToStep(step - 1))} /> : null}
      </FadeInView>
      {draftOwner !== null && dirty ? (
        <View style={styles.savedRow}>
          <Ionicons name="checkmark-done-outline" size={14} color={colors.paperMuted} />
          <Text style={styles.savedText}>{t('form.draft.saved')}</Text>
        </View>
      ) : null}
    </PaperCard>
  );
}

/**
 * The membership condition for a non-member, in the page itself (server text) with the subscribe door.
 * M170 (owner, 2026-10-31): nothing membership-related pops up by itself any more — the after-submission
 * popup of 2026-10-25 became this inline card; the store popup opens only when the member taps the button.
 */
export function MemberNotice({ title, text, delay = 0 }: { title?: string; text: string; delay?: number }) {
  return (
    <FadeInView delay={delay} offset={8}>
      <GlassCard golden radius={radii.lg} style={styles.notice}>
        {title ? <Text style={styles.noticeTitle}>{title}</Text> : null}
        <Notice tone="warning" text={text} />
        <AppButton label={t('gate.activateNow')} icon="ribbon-outline" onPress={showMembershipGate} />
      </GlassCard>
    </FadeInView>
  );
}

/** M358: a path's label is its title on the first line and its text under it (an older app shows both in one tick box). */
function pathParts(label: string): { title: string; body: string } {
  const [title = label, ...rest] = label.split('\n');
  return { title: title.trim(), body: rest.join('\n').trim() };
}

/**
 * M358 (owner, 2026-12-12: «لازم يكونوا كليكابل بحيث يضغط عليهم عشان يمشي الطلب»): one evaluation path on the form's
 * last page. The whole card is the tick — a tap says the member has read it, and the request waits for both.
 */
function PathCard({ field, value, onChange, error, anchorRef }: { field: FormFieldDef; value: string; onChange: (value: string) => void; error?: string; anchorRef: Ref<View> }) {
  const on = value === AGREED;
  const { title, body } = pathParts(field.label);
  return (
    <View ref={anchorRef} collapsable={false} style={styles.fileBox}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={title}
        style={[styles.path, on && styles.pathOn, error ? styles.agreeError : null]}
        onPress={() => onChange(on ? '' : AGREED)}
      >
        <View style={styles.agreeRow}>
          {on ? (
            <PopIn>
              <Ionicons name="checkmark-circle" size={26} color={colors.paperGold} />
            </PopIn>
          ) : (
            <Ionicons name="ellipse-outline" size={26} color={colors.paperMuted} />
          )}
          <Text style={styles.pathTitle}>{title}</Text>
        </View>
        {body ? <Text style={styles.pathBody}>{body}</Text> : null}
        <Text style={[styles.pathHint, on && styles.pathHintOn]}>{t(on ? 'form.paths.done' : 'form.paths.tap')}</Text>
      </Pressable>
      {error ? <FieldError text={error} /> : null}
    </View>
  );
}

function Field({ field, value, onChange, error, anchorRef }: { field: FormFieldDef; value: string; onChange: (value: string) => void; error?: string; anchorRef: Ref<View> }) {
  const paper = usePaper();
  if (field.type === 'agree') {
    const on = value === AGREED;
    return (
      <View ref={anchorRef} collapsable={false} style={styles.fileBox}>
        <View style={[styles.agree, paper && styles.paperAgree, on && paper && styles.paperAgreeOn, error ? styles.agreeError : null]}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            style={styles.agreeRow}
            onPress={() => onChange(on ? '' : AGREED)}
          >
            {on ? (
              <PopIn>
                <Ionicons name="checkbox" size={24} color={paper ? colors.paperGold : colors.gold} />
              </PopIn>
            ) : (
              <Ionicons name="square-outline" size={24} color={paper ? colors.paperMuted : colors.textMuted} />
            )}
            <Text style={[styles.agreeLabel, paper && styles.paperAgreeLabel]}>{field.label}</Text>
          </Pressable>
          {field.url ? <AppButton label={t('form.openAgreement')} variant="outline" icon="open-outline" onPress={() => void openLink(field.url ?? '')} /> : null}
        </View>
        {error ? <FieldError text={error} /> : null}
      </View>
    );
  }
  if (field.type === 'select') {
    return (
      <View ref={anchorRef} collapsable={false} style={styles.select}>
        <Text style={[styles.selectLabel, paper && styles.paperSelectLabel]}>
          {field.label}
          {isRequired(field) ? <RequiredMark /> : null}
        </Text>
        <View style={styles.chips}>
          {(field.options ?? []).map((option) => (
            <Chip key={option} label={option} selected={value === option} dimmed={Boolean(value)} paper={paper} onPress={() => onChange(value === option ? '' : option)} />
          ))}
        </View>
        {error ? <FieldError text={error} /> : null}
      </View>
    );
  }
  // Phone and e-mail are Latin whatever the form says: typed left-to-right inside the right-to-left form, with their own keyboard.
  const phone = field.prefill === 'phone';
  const email = field.prefill === 'email';
  const latin = Boolean(field.latin) || phone || email;
  if (field.orNone && field.type === 'text') {
    // M360 (owner, 2026-12-13: «يحط link… أو يدوس لا يوجد»): the button under the field answers it in one tap. While
    // «لا يوجد» stands the field gives its place to its label; a second tap brings it back, empty.
    const none = isNoneAnswer(value);
    return (
      <View ref={anchorRef} collapsable={false} style={styles.select}>
        {none ? (
          <Text style={[styles.selectLabel, paper && styles.paperSelectLabel]}>
            {field.label}
            {isRequired(field) ? <RequiredMark /> : null}
          </Text>
        ) : (
          <FormField
            label={field.label}
            required={isRequired(field)}
            value={value}
            onChangeText={onChange}
            placeholder={field.placeholder}
            latin
            error={error}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={300}
          />
        )}
        <View style={styles.chips}>
          <Chip label={t('form.none')} selected={none} paper={paper} onPress={() => onChange(none ? '' : NONE_ANSWER)} />
        </View>
      </View>
    );
  }
  return (
    <FormField
      label={field.label}
      required={isRequired(field)}
      value={value}
      onChangeText={onChange}
      placeholder={field.placeholder}
      multiline={field.type === 'textarea'}
      latin={latin}
      error={error}
      anchorRef={anchorRef}
      keyboardType={phone ? 'phone-pad' : email ? 'email-address' : undefined}
      textContentType={phone ? 'telephoneNumber' : email ? 'emailAddress' : undefined}
      autoComplete={phone ? 'tel' : email ? 'email' : undefined}
      autoCapitalize={latin ? 'none' : undefined}
      autoCorrect={latin ? false : undefined}
      maxLength={field.type === 'textarea' ? 2000 : 300}
    />
  );
}

const styles = themedStyles(() => ({
  select: { gap: spacing.xs },
  selectLabel: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  agree: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  // M85: the agreement box on paper.
  paperAgree: { backgroundColor: colors.paperCard, borderColor: colors.paperBorder },
  paperAgreeOn: { borderColor: colors.paperGold },
  agreeError: { borderColor: colors.danger },
  fileBox: { gap: spacing.xs },
  abroad: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    marginTop: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.paperGold,
    backgroundColor: colors.paperCard,
  },
  abroadText: { ...typography.caption, color: colors.paperInk, flex: 1, textAlign: textStart },
  paperAgreeLabel: { color: colors.paperInk },
  paperSelectLabel: { color: colors.paperInkSoft },
  agreeRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  agreeLabel: { ...typography.caption, color: colors.textPrimary, flex: 1, textAlign: textStart },
  success: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl },
  successText: { ...typography.body, color: colors.textPrimary, textAlign: 'center' },
  // M170: the inline membership condition (before the form, and after the success check).
  notice: { gap: spacing.sm, padding: spacing.md },
  // M345: the step header of a stepped form (on the paper sheet), its draft line and its buttons.
  stepHead: { gap: spacing.sm },
  stepRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.sm },
  stepTitle: { fontFamily: fonts.bold, fontSize: 18, lineHeight: 28, color: colors.paperInk, flexShrink: 1, textAlign: textStart },
  stepCount: { ...typography.caption, color: colors.paperMuted },
  draftRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  draftText: { ...typography.caption, color: colors.paperInkSoft, flexShrink: 1, textAlign: textStart },
  draftLink: { ...typography.caption, fontFamily: fonts.semiBold, color: colors.paperGold, textDecorationLine: 'underline' },
  buttons: { gap: spacing.sm },
  savedRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
  savedText: { ...typography.caption, color: colors.paperMuted, textAlign: 'center' },
  noticeTitle: { ...typography.subtitle, color: colors.gold, textAlign: textStart },
  // M358: the last page of شركاء النجاح — its heading, its notice and the two path cards (on the paper sheet).
  pathsHead: { gap: spacing.xs },
  pathsTitle: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 26, color: colors.paperInk, textAlign: textStart },
  pathsNotice: { ...typography.caption, color: colors.paperInkSoft, textAlign: textStart },
  path: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1.5,
    borderColor: colors.paperBorder,
    backgroundColor: colors.paperCard,
  },
  pathOn: { borderColor: colors.paperGold },
  pathTitle: { fontFamily: fonts.semiBold, fontSize: 15, lineHeight: 24, color: colors.paperInk, flex: 1, textAlign: textStart },
  pathBody: { ...typography.caption, color: colors.paperInkSoft, textAlign: textStart },
  pathHint: { ...typography.caption, fontFamily: fonts.semiBold, color: colors.paperGold, textAlign: textStart, textDecorationLine: 'underline' },
  pathHintOn: { textDecorationLine: 'none' },
}));
