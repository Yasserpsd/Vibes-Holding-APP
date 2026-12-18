import { useEffect, useState, type Ref } from 'react';
import { Platform, View, type KeyboardTypeOptions, type TextInput } from 'react-native';

import { authApi, useAuthConfig, type PhoneStepResult } from '@/api/auth';
import { errorMessage } from '@/api/client';
import { AppButton } from '@/components/AppButton';
import { FormField } from '@/components/FormField';
import { Notice } from '@/components/Notice';
import { t } from '@/i18n';
import { useCopiedCode } from '@/lib/copiedCode';
import { useReadyMessage } from '@/lib/readyMessage';
import { toAsciiDigits } from '@/lib/validation';
import { useWaAutofill } from '@/lib/waAutofill';
import { themedStyles } from '@/theme/styles';
import { spacing } from '@/theme/tokens';

/**
 * The keypad of every code field: on the iPhone the Western-digit pad, whatever numerals the keyboard is set to;
 * Android has no such pad, so there the fields fold Arabic-Indic and Persian digits themselves (`toAsciiDigits`).
 */
// The iOS value is in React Native's own types (TextInput.flow.js) and its native code, but missing from its .d.ts.
export const codeKeyboardType = (Platform.OS === 'ios' ? 'ascii-capable-number-pad' : 'number-pad') as KeyboardTypeOptions;

type Props = {
  step: PhoneStepResult;
  /** Sends the code to the right endpoint; a throw shows under the field and the member stays here. */
  onSubmit: (code: string) => Promise<void>;
  /** Back to the number field (the gate and the profile editor); a sign-in has no number to edit. */
  onBack?: () => void;
  /** M209: the confirm button's label (the popup says «تأكيد الرمز»); defaults to «تأكيد». */
  submitLabel?: string;
  /** M211: the line under an error; the sign-up has no e-mail fallback to promise. */
  helpText?: string;
  /** M227: the code input, so the sign-up can bring the cursor back to it. */
  inputRef?: Ref<TextInput>;
};

/**
 * M203 (owner, 2026-11-06): the one code screen of the WhatsApp proof, used by the sign-in, the completion
 * form and the profile editor. M204 (owner, 2026-11-06): no e-mail button; the server mails the code by itself only
 * when WhatsApp did not carry it (`via` then says `email`), and the support line stays under the error.
 * M343 (owner, 2026-12-10: «واتس اب فقط»): no e-mail at all. A code that is late, undelivered or never sent brings
 * «لم يصلك الرمز؟ أرسل لنا رسالة واتساب»: the member's own message proves the number and the step ends by itself.
 * M365-1 (Android, binaries from 2.0.0): the code WhatsApp hands back fills the field and finishes the step.
 */
export function PhoneCodeStep({ step, onSubmit, onBack, submitLabel, helpText, inputRef }: Props) {
  const [via, setVia] = useState(step.via);
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(step.resendAfter);
  // When the code on screen was sent: the screen opening, then every resend (a copy older than that is the old code).
  const [sentAt, setSentAt] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  // M343: the code never left (Meta refused the send) until a resend goes through.
  const [unsent, setUnsent] = useState(step.sent === false);
  const ready = useReadyMessage(step, async (word) => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(word);
    } catch (cause) {
      setError(errorMessage(cause));
      throw cause;
    } finally {
      setBusy(false);
    }
  });

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  const submit = async (value = code) => {
    if (busy) return;
    if (!/^\d{4}$/.test(value)) {
      setError(t('auth.verify.codeRequired'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
    } catch (cause) {
      // The four digits go with the failure: the next four typed or pasted finish the step again at once.
      setCode('');
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  // M365-1: the code WhatsApp handed to the app (one-tap «Autofill», or zero-tap by itself) is typed for the member.
  const autofill = useWaAutofill((digits) => {
    if (unsent || digits.length !== 4) return;
    setCode(digits);
    void submit(digits);
  });
  // 2026-12-18 (iPhone): «نسخ الرمز» in WhatsApp, back to the app, and the copied code finishes the step.
  // Only while the field is empty (never over what the member typed), within the code's lifetime, then like a typed code.
  useCopiedCode(
    4,
    !unsent && !busy && code.length === 0,
    (digits) => {
      setCode(digits);
      void submit(digits);
    },
    { sentAt, seconds: step.seconds },
  );
  // Meta's zero-tap terms: the member is told beforehand that the code fills itself. One-tap needs no line here.
  const zeroTap = useAuthConfig().data?.waAutofill === 'zero_tap';
  const fillsItself = autofill.expected && zeroTap;

  const resend = async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const result = await authApi.phoneResend(step.stepToken, 'whatsapp');
      setVia(result.via);
      setUnsent(false);
      setCode('');
      setCooldown(result.resendAfter);
      setSentAt(Date.now());
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSending(false);
    }
  };

  return (
    <View style={styles.wrap}>
      {unsent ? (
        <Notice tone="warning" text={t('phoneCode.notSent')} />
      ) : ready.failed ? (
        <Notice tone="warning" text={t('phoneCode.failed', { phone: `‎${step.phone}‎` })} />
      ) : (
        <Notice
          tone="success"
          text={via === 'whatsapp' ? t('phoneCode.sentWhatsapp', { phone: `‎${step.phone}‎` }) : t('phoneCode.sentEmail', { email: `‎${step.email}‎` })}
        />
      )}
      {fillsItself && !unsent && !ready.failed && via === 'whatsapp' ? <Notice tone="info" text={t('phoneCode.autofill')} /> : null}
      {unsent ? null : (
        <FormField
        label={t('auth.verify.code')}
        latin
        keyboardType={codeKeyboardType}
        textContentType="oneTimeCode"
        maxLength={4}
        value={code}
        autoFocus
        inputRef={inputRef}
        onChangeText={(value) => {
          // M203 (owner: seconds, not minutes): four digits typed or pasted from WhatsApp finish the step by themselves.
          // A keypad that types «١٢٣٤» fills the field like any other (2026-11-16).
          const digits = toAsciiDigits(value).replace(/\D/g, '').slice(0, 4);
          setCode(digits);
          if (digits.length === 4) void submit(digits);
        }}
        onSubmitEditing={() => void submit()}
        error={error}
      />
      )}
      {error ? <Notice tone="warning" text={ready.available ? t('phoneCode.helpReply') : (helpText ?? t('phoneCode.help'))} support /> : null}
      {unsent ? null : <AppButton label={submitLabel ?? t('auth.verify.submit')} icon="checkmark-circle-outline" loading={busy} onPress={() => void submit()} />}
      {ready.offered || (ready.available && error) ? (
        <AppButton
          label={t('phoneCode.replyButton')}
          variant={unsent || ready.failed ? undefined : 'outline'}
          icon="logo-whatsapp"
          loading={unsent && busy}
          onPress={() => void ready.open()}
        />
      ) : null}
      {ready.cannotOpen ? <Notice tone="warning" text={t('phoneCode.replyNoWhatsapp')} support /> : ready.opened ? <Notice tone="info" text={t('phoneCode.replyHint')} /> : null}
      <AppButton
        label={cooldown > 0 ? t('auth.verify.resendIn', { seconds: cooldown }) : t('phoneCode.resendWhatsapp')}
        variant="outline"
        icon="logo-whatsapp"
        disabled={cooldown > 0 || sending}
        onPress={() => void resend()}
      />
      {onBack ? <AppButton label={t('phoneCode.changeNumber')} variant="outline" icon="create-outline" onPress={onBack} /> : null}
    </View>
  );
}

const styles = themedStyles(() => ({
  wrap: { gap: spacing.sm },
}));
