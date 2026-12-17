import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { hqApi, useHq, useHqSlots, useHqWallet, type HqSpace, type Slot } from '@/api/hq';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { FormField } from '@/components/FormField';
import { FormFailure, failureOf, type Failure } from '@/components/form/FormFailure';
import { LockedNotice } from '@/components/LockedNotice';
import { entranceDelay, FadeInView } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { isProfileGate, ProfileGateNotice } from '@/components/ProfileGate';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { VoiceFill } from '@/components/VoiceFill';
import { t, type StringKey } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatArabicDate, formatHijriDate, formatHours, formatNumber, formatRiyadhDateTime, weekdayName } from '@/lib/format';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, spacing, typography } from '@/theme/tokens';

/** M109a: the booking kinds — a plain visit, or an hours-wallet space (مكتب خاص / قاعة اجتماعات). */
const KINDS: { key: 'visit' | HqSpace; label: StringKey }[] = [
  { key: 'visit', label: 'hqBook.kindVisit' },
  { key: 'office', label: 'hqBook.kindOffice' },
  { key: 'meeting', label: 'hqBook.kindMeeting' },
];

/**
 * Book an HQ visit or an hours-wallet space: day, time slot, duration (spaces), purpose (visits)
 * and a note. NOTHING confirms itself — the club decides, the pass follows, and only a confirmed
 * booking deducts from the member's annual hours wallet.
 */
export default function BookVisitScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { status } = useAuth();
  const { data, isLoading, error, refetch } = useHq();
  // M261: the home and HQ cards open this screen on their own kind («احجز قاعة الاجتماعات» → meeting).
  // M262: «احجز الموعد نفسه مرة أخرى» also hands over the duration, the hour and the purpose of the old booking.
  // M294: the «a time is held for you» notification also hands over the day.
  const params = useLocalSearchParams<{ kind?: string; hours?: string; time?: string; purpose?: string; date?: string }>();
  const [kind, setKind] = useState<'visit' | HqSpace>(() => (params.kind === 'meeting' || params.kind === 'office' ? params.kind : 'visit'));
  const [hours, setHours] = useState(() => {
    const asked = Number(params.hours);
    return Number.isInteger(asked) && asked >= 1 && asked <= 12 ? asked : 1;
  });
  const [date, setDate] = useState<string | null>(() => (typeof params.date === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(params.date) ? params.date : null));
  const [time, setTime] = useState<string | null>(() => (typeof params.time === 'string' && /^\d{2}:\d{2}$/.test(params.time) ? params.time : null));
  const [pickedPurpose, setPurpose] = useState<string | null>(() => (typeof params.purpose === 'string' && params.purpose ? params.purpose : null));
  // A purpose handed over from an old booking counts only while the club still offers it (and in this language).
  const purpose = pickedPurpose && (data?.content.purposes ?? []).includes(pickedPurpose) ? pickedPurpose : null;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<Failure | null>(null);
  const [gated, setGated] = useState(false);
  // A day handed over by a notification counts only while it is still bookable.
  const selectedDate = (date && (!data || data.days.some((day) => day.date === date)) ? date : null) ?? data?.days[0]?.date ?? null;
  const space: HqSpace | null = kind === 'visit' ? null : kind;
  const slots = useHqSlots(selectedDate, space, hours);
  // M261 (owner: «يقترح عليا مواعيد… ناقص ادوس بس»): until the member picks an hour, the day's first free one is
  // already selected — derived, so a new day, kind or duration re-suggests by itself.
  const freeTimes = (slots.data?.slots ?? []).filter((slot) => slot.available).map((slot) => slot.time);
  const suggestedTime = freeTimes[0] ?? null;
  // An hour that came with a rebooking stands only if it is free on the chosen day.
  const selectedTime = time && (!slots.data || freeTimes.includes(time)) ? time : suggestedTime;
  // M109a: the live annual hours counter beside the space picker.
  const wallet = useHqWallet(status === 'signedIn' && data?.access === 'member');
  const walletTotal = wallet.data?.wallet.total ?? data?.content.walletHours ?? 24;
  const remaining = wallet.data?.wallet.remaining ?? walletTotal;
  const durations = Array.from({ length: Math.max(0, Math.min(remaining, 12)) }, (_, index) => index + 1);
  // M294: a FULL time he tapped (kept with its day, kind and duration, so another day never inherits it): the
  // waiting list is offered under the grid. A time held for him is simply available and books as usual.
  const gridKey = `${selectedDate ?? ''}|${kind}|${hours}`;
  const [waitPick, setWaitPick] = useState<{ key: string; time: string } | null>(null);
  const [waitBusy, setWaitBusy] = useState(false);
  const [waitError, setWaitError] = useState<string | null>(null);
  const [howOpen, setHowOpen] = useState(false);
  const waitSlot = waitPick?.key === gridKey ? ((slots.data?.slots ?? []).find((slot) => slot.time === waitPick.time && !slot.available) ?? null) : null;
  const pickedSlot = (slots.data?.slots ?? []).find((slot) => slot.time === selectedTime) ?? null;

  const toggleWait = async (slot: Slot) => {
    if (!selectedDate || waitBusy) return;
    setWaitBusy(true);
    setWaitError(null);
    try {
      if (slot.waitlist) await hqApi.leaveWaitlist(slot.waitlist.id);
      else await hqApi.joinWaitlist({ date: selectedDate, time: slot.time, ...(space ? { space, hours } : {}) });
      await queryClient.invalidateQueries({ queryKey: ['hq'] });
      void queryClient.invalidateQueries({ queryKey: ['requests'] });
    } catch (cause) {
      setWaitError(failureOf(cause).message);
      // The time may have just freed (or been taken): show the live grid.
      void slots.refetch();
    } finally {
      setWaitBusy(false);
    }
  };

  if (!data) {
    return (
      <Screen>
        <StateView loading={isLoading} error={error} onRetry={() => void refetch()} />
      </Screen>
    );
  }

  if (data.access !== 'member') {
    return (
      <Screen title={t('hqBook.title')}>
        <LockedNotice text={data.lockedText ?? data.content.memberOnlyText} guest={status !== 'signedIn'} />
      </Screen>
    );
  }

  const submit = async () => {
    const time = selectedTime;
    if (!selectedDate || !time || (!space && !purpose)) {
      setSubmitError({ message: t(space ? 'hqBook.incompleteSpace' : 'hqBook.incomplete'), code: 'local' });
      return;
    }
    setBusy(true);
    setSubmitError(null);
    setGated(false);
    try {
      // The server names the booking after its space; the picked purpose is for plain visits.
      await hqApi.book({ date: selectedDate, time, purpose: space ? '' : (purpose ?? ''), note, ...(space ? { space, hours } : {}) });
      await queryClient.invalidateQueries({ queryKey: ['hq'] });
      router.back();
    } catch (cause) {
      setSubmitError(failureOf(cause));
      setGated(isProfileGate(cause));
      // The slot may have just been taken by someone else: show the live availability, not the stale list.
      void slots.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    // M265: the title says what is being booked (it read «حجز زيارة» over a meeting-room booking).
    <Screen title={t(kind === 'meeting' ? 'hqBook.titleMeeting' : kind === 'office' ? 'hqBook.titleOffice' : 'hqBook.title')} subtitle={t('hqBook.subtitle')}>
      {/* M142: kind, duration, purpose and note by voice; the day and the slot stay a tap. */}
      <VoiceFill
        fields={[
          { key: 'kind', label: t('hqBook.kind'), type: 'select', options: KINDS.map((item) => t(item.label)), required: true },
          { key: 'hours', label: t('hqBook.duration'), type: 'number' },
          { key: 'purpose', label: t('hqBook.purpose'), type: 'select', options: data.content.purposes },
          { key: 'note', label: t('hqBook.note'), type: 'textarea' },
        ]}
        values={{ kind: t(KINDS.find((item) => item.key === kind)?.label ?? 'hqBook.kindVisit'), hours: String(hours), purpose: purpose ?? '', note }}
        onFill={(values) => {
          const pickedKind = KINDS.find((item) => t(item.label) === values.kind)?.key;
          if (pickedKind && pickedKind !== kind) {
            setKind(pickedKind);
            setTime(null);
          }
          const pickedHours = Number(values.hours);
          if (Number.isInteger(pickedHours) && durations.includes(pickedHours) && pickedHours !== hours) {
            setHours(pickedHours);
            setTime(null);
          }
          if (values.purpose && data.content.purposes.includes(values.purpose)) setPurpose(values.purpose);
          setNote(values.note ?? note);
        }}
      />
      {/* M109a: what is being booked — a visit, or one of the hours-wallet spaces. */}
      <FadeInView delay={entranceDelay(0)}>
        <Text style={styles.label}>{t('hqBook.kind')}</Text>
        <View style={styles.chips}>
          {KINDS.map((option) => (
            <Chip
              key={option.key}
              label={t(option.label)}
              selected={kind === option.key}
              onPress={() => {
                setKind(option.key);
                setTime(null);
                setHours(1);
              }}
            />
          ))}
        </View>
        {space ? (
          <View style={styles.walletBox}>
            <Text style={styles.walletLine}>{t('hq.walletLine', { left: formatNumber(remaining), total: formatNumber(walletTotal) })}</Text>
            <Text style={styles.walletHint}>{t('hqBook.walletHint')}</Text>
            {remaining === 0 ? <Notice tone="warning" text={t('hqBook.walletEmpty')} /> : null}
          </View>
        ) : null}
      </FadeInView>

      {space && durations.length ? (
        <FadeInView delay={entranceDelay(1)}>
          <Text style={styles.label}>{t('hqBook.duration')}</Text>
          <View style={styles.chips}>
            {durations.map((option) => (
              <Chip
                key={option}
                label={formatHours(option)}
                selected={hours === option}
                onPress={() => {
                  setHours(option);
                  setTime(null);
                }}
              />
            ))}
          </View>
        </FadeInView>
      ) : null}

      <FadeInView delay={entranceDelay(1)}>
        <Text style={styles.label}>{t('hqBook.day')}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
          {data.days.map((day) => (
            <Chip
              key={day.date}
              label={`${weekdayName(day.weekday)} ${formatArabicDate(day.date)}`}
              selected={day.date === selectedDate}
              onPress={() => {
                setDate(day.date);
                setTime(null);
              }}
            />
          ))}
        </ScrollView>
        {/* M365-13: the chips stay Gregorian (short); the chosen day's Hijri date reads under them. */}
        {selectedDate ? <Text style={styles.hint}>{formatHijriDate(selectedDate)}</Text> : null}
      </FadeInView>

      <FadeInView delay={entranceDelay(2)}>
        <Text style={styles.label}>{t('hqBook.time')}</Text>
        {selectedTime !== time && suggestedTime ? <Text style={[styles.hint, styles.suggested]}>{t('hqBook.suggested')}</Text> : null}
        {slots.data ? (
          <View style={styles.chips}>
            {slots.data.slots.map((slot) => (
              <Chip
                key={slot.time}
                label={
                  slot.available
                    ? t('hqBook.slot', { from: slot.time, to: slot.endTime })
                    : slot.waitlist
                      ? t('hqBook.slotWaiting', { time: slot.time, place: formatNumber(slot.waitlist.place) })
                      : t('hqBook.slotFull', { time: slot.time })
                }
                selected={slot.time === selectedTime || slot.time === waitSlot?.time}
                dimmed={!slot.available}
                onPress={() => {
                  if (slot.available) {
                    setTime(slot.time);
                    setWaitPick(null);
                  } else if (slot.waitable || slot.waitlist) {
                    // M294: a full time opens the waiting list under the grid.
                    setWaitPick({ key: gridKey, time: slot.time });
                    setWaitError(null);
                  }
                }}
              />
            ))}
          </View>
        ) : (
          <StateView loading={slots.isLoading} error={slots.error} onRetry={() => void slots.refetch()} />
        )}
        {waitSlot ? (
          <View style={styles.waitBox}>
            <Notice
              tone={waitSlot.waitlist ? 'info' : 'warning'}
              text={waitSlot.waitlist ? t('hqBook.waiting', { time: waitSlot.time, place: formatNumber(waitSlot.waitlist.place) }) : t('hqBook.fullPicked', { time: waitSlot.time })}
            />
            {waitError ? <Notice tone="warning" text={waitError} /> : null}
            <AppButton
              label={waitSlot.waitlist ? t('hqBook.leaveWaitlist') : t('hqBook.joinWaitlist')}
              icon={waitSlot.waitlist ? 'exit-outline' : 'hourglass-outline'}
              variant={waitSlot.waitlist ? 'outline' : 'primary'}
              loading={waitBusy}
              onPress={() => void toggleWait(waitSlot)}
            />
            <AppButton label={t('hqBook.waitHow')} icon={howOpen ? 'chevron-up-outline' : 'help-circle-outline'} variant="ghost" onPress={() => setHowOpen((open) => !open)} />
            {howOpen ? <Text style={styles.hint}>{t('hqBook.waitHowText')}</Text> : null}
          </View>
        ) : pickedSlot?.waitlist?.state === 'offered' && pickedSlot.waitlist.holdUntil ? (
          <View style={styles.waitBox}>
            <Notice tone="success" text={t('hqBook.held', { when: formatRiyadhDateTime(pickedSlot.waitlist.holdUntil) })} />
          </View>
        ) : null}
      </FadeInView>

      {!space ? (
        <FadeInView delay={entranceDelay(3)}>
          <Text style={styles.label}>{t('hqBook.purpose')}</Text>
          <View style={styles.chips}>
            {data.content.purposes.map((option) => (
              <Chip key={option} label={option} selected={option === purpose} onPress={() => setPurpose(option)} />
            ))}
          </View>
        </FadeInView>
      ) : null}

      <FadeInView delay={entranceDelay(4)}>
        <FormField label={t('hqBook.note')} value={note} onChangeText={setNote} multiline placeholder={t('hqBook.notePlaceholder')} />
      </FadeInView>

      {submitError ? (
        <FadeInView offset={8}>
          {/* M109i: the complete-profile refusal comes with its own door to the editor. */}
          {gated ? <ProfileGateNotice text={submitError.message} /> : <FormFailure failure={submitError} onRetry={() => void submit()} />}
        </FadeInView>
      ) : null}
      <FadeInView delay={entranceDelay(5)}>
        <AppButton label={busy ? t('hqBook.sending') : t('hqBook.submit')} icon="calendar-outline" loading={busy} onPress={() => (busy ? null : void submit())} />
        <Text style={[styles.hint, styles.hintSpace]}>{data.content.rules[0] ?? ''}</Text>
      </FadeInView>
    </Screen>
  );
}

const styles = themedStyles(() => ({
  label: { ...typography.subtitle, color: colors.gold, textAlign: textStart, marginBottom: spacing.sm },
  strip: { gap: spacing.xs, paddingVertical: spacing.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  // M109a: the live hours counter under the space picker.
  walletBox: { gap: spacing.xs, marginTop: spacing.sm },
  walletLine: { fontFamily: fonts.bold, fontSize: 14, lineHeight: 22, color: colors.goldLightText, textAlign: textStart },
  walletHint: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  hintSpace: { marginTop: spacing.md },
  suggested: { color: colors.goldText, marginBottom: spacing.sm },
  // M294: the waiting list of the full time he tapped, under the grid.
  waitBox: { gap: spacing.sm, marginTop: spacing.md },
}));
