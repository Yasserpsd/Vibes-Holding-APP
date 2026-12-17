import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';

import { errorMessage } from '@/api/client';
import { meetApi, useMeeting, useMeetRefresh, type Meeting, type MeetingAnswer } from '@/api/meet';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { showAppDialog } from '@/components/AppDialog';
import { Chip } from '@/components/Chip';
import { GlassCard, GoldGradient } from '@/components/lux';
import { LockedNotice } from '@/components/LockedNotice';
import { FadeInView, PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { getLang, t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { addToCalendar, calendarAvailable } from '@/lib/calendar';
import { formatArabicDateTime, formatHijriDate, weekdayName } from '@/lib/format';
import { useScreenShield } from '@/lib/screenShield';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

const HALF_HOUR = 30 * 60_000;
const PICK_DAYS = 14;
const OFFER_SLOTS = 3;
/** The server takes a time an hour ahead at least; a minute more keeps a slow tap on the right side of it. */
const LEAD_MS = 61 * 60_000;
/** The hours the picker draws on the member's own clock; a suggested time outside them is drawn too. */
const FIRST_MINUTE = 8 * 60;
const LAST_MINUTE = 21 * 60 + 30;

const pad = (value: number): string => String(value).padStart(2, '0');
const clockOf = (ms: number): string => {
  const date = new Date(ms);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const localDay = (ms: number): string => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
/** «الأحد، 21 ديسمبر 2026 · 10:00» on the phone's own clock. */
const whenText = (iso: string): string => `${weekdayName(new Date(iso).getDay())}${getLang() === 'en' ? ', ' : '، '}${formatArabicDateTime(iso)}`;

/**
 * M365-8 «اقترح موعد»: the meeting of one accepted contact request. The member who sent the request offers three
 * times; the other one picks one of them or asks for other times; either may cancel. The chosen time goes to each
 * member's own calendar through the phone's new-event screen (M262's helper), and the server reminds both before it.
 * Every time on this screen is on the phone's own clock.
 */
export default function MeetingScreen() {
  // The directory's own rule (M357): no screenshot of a screen that names another member.
  useScreenShield('directory-meet');
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { status } = useAuth();
  const answer = useMeeting(id, status === 'signedIn');
  const refresh = useMeetRefresh();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === 'guest') {
    return (
      <Screen title={t('nav.directoryMeet')}>
        <LockedNotice text={t('directory.locked.guest')} guest />
      </Screen>
    );
  }
  if (!answer.data) {
    return (
      <Screen title={t('nav.directoryMeet')}>
        <StateView loading={status === 'loading' || answer.isLoading} error={answer.error} onRetry={() => void answer.refetch()} />
      </Screen>
    );
  }

  const data = answer.data;
  const meeting = data.meeting;
  const calendarEvent = (at: string) => ({ title: t('directory.meet.calendarTitle', { name: data.name }), start: at, end: new Date(Date.parse(at) + data.minutes * 60_000).toISOString(), notes: t('directory.meet.calendarNotes') });

  /** One step sent to the server; the screen then reads again. Returns whether it went through. */
  const run = async (step: () => Promise<MeetingAnswer>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await step();
      await refresh();
      return true;
    } catch (failure) {
      setError(errorMessage(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const pick = async (slot: string) => {
    // The member who chose is handed the phone's new-event screen at once; the other side finds the same button here.
    if ((await run(() => meetApi.pick(data.requestId, slot))) && calendarAvailable()) void addToCalendar(calendarEvent(slot));
  };

  const confirmCancel = () =>
    showAppDialog({
      title: t('directory.meet.cancelTitle'),
      message: t('directory.meet.cancelText', { name: data.name }),
      actions: [
        { label: t(meeting?.state === 'confirmed' ? 'directory.meet.cancel' : 'directory.meet.cancelOffer'), style: 'destructive', onPress: () => void run(() => meetApi.cancel(data.requestId)) },
        { label: t('directory.meet.keep'), style: 'cancel' },
      ],
    });

  return (
    <Screen title={t('nav.directoryMeet')}>
      {error ? <Notice tone="warning" text={error} /> : null}

      <GlassCard golden={meeting?.state === 'confirmed'} radius={radii.lg} style={styles.card}>
        <View style={styles.head}>
          <Text style={styles.name} numberOfLines={1}>
            {t('directory.meet.with', { name: data.name })}
          </Text>
          {meeting ? (
            <View style={[styles.pill, meeting.state === 'confirmed' && styles.pillDone]}>
              <Text style={[styles.pillText, meeting.state === 'confirmed' && styles.pillTextDone]} numberOfLines={1}>
                {t(`directory.meet.pill.${meeting.state}`)}
              </Text>
            </View>
          ) : null}
        </View>
        <Text style={styles.line}>{meeting ? statusLine(meeting, data.name) : t('directory.meet.none')}</Text>

        {meeting?.state === 'confirmed' && meeting.at ? (
          <View style={styles.when}>
            <Ionicons name="calendar-outline" size={20} color={colors.goldLightText} />
            <View style={styles.whenText}>
              <Text style={styles.whenMain}>{whenText(meeting.at)}</Text>
              {/* M365-13: the Hijri date beside the Gregorian one, as on events and bookings. */}
              {formatHijriDate(localDay(Date.parse(meeting.at))) ? <Text style={styles.whenSub}>{formatHijriDate(localDay(Date.parse(meeting.at)))}</Text> : null}
              <Text style={styles.whenSub}>{t('directory.meet.duration', { minutes: data.minutes })}</Text>
            </View>
          </View>
        ) : null}

        {/* The member who was offered the times: one button per time still ahead. */}
        {meeting?.canPick
          ? meeting.slots.map((slot) => (
              <View key={slot} style={styles.slotRow}>
                <Text style={styles.slotText}>{whenText(slot)}</Text>
                <AppButton label={t('directory.meet.choose')} loading={busy} onPress={() => void pick(slot)} />
              </View>
            ))
          : null}
        {/* The member who offered them reads what he sent. */}
        {meeting?.state === 'offered' && !meeting.canPick
          ? meeting.slots.map((slot) => (
              <Text key={slot} style={styles.slotText}>
                {whenText(slot)}
              </Text>
            ))
          : null}

        {meeting?.state === 'confirmed' && meeting.at && calendarAvailable() ? (
          <AppButton label={t('hq.addToCalendar')} icon="calendar-outline" onPress={() => void addToCalendar(calendarEvent(meeting.at as string))} />
        ) : null}
        {meeting?.canAskOther ? <AppButton label={t('directory.meet.otherTimes')} variant="outline" icon="refresh-outline" disabled={busy} onPress={() => void run(() => meetApi.otherTimes(data.requestId))} /> : null}
        {meeting?.canCancel ? (
          <PressScale onPress={confirmCancel} disabled={busy} style={styles.cancel}>
            <Text style={styles.cancelText}>{t(meeting.state === 'confirmed' ? 'directory.meet.cancel' : 'directory.meet.cancelOffer')}</Text>
          </PressScale>
        ) : null}
      </GlassCard>

      {data.canOffer ? <OfferPicker key={meeting?.updatedAt ?? 'new'} suggested={data.suggested} minutes={data.minutes} busy={busy} onSend={(slots) => void run(() => meetApi.offer(data.requestId, slots))} /> : null}

      <AppButton label={t('directory.requests.title')} variant="outline" icon="people-outline" onPress={() => router.replace('/directory/requests' as Href)} />
    </Screen>
  );
}

function statusLine(meeting: Meeting, name: string): string {
  const requester = meeting.role === 'requester';
  if (meeting.state === 'offered') return t(requester ? 'directory.meet.offeredRequester' : 'directory.meet.offeredListed', { name });
  if (meeting.state === 'reoffer') return t(requester ? 'directory.meet.reofferRequester' : 'directory.meet.reofferListed', { name });
  if (meeting.state === 'confirmed') return t('directory.meet.confirmed');
  if (meeting.state === 'cancelled') return meeting.cancelledByMe ? t('directory.meet.cancelledByMe') : t('directory.meet.cancelledByOther', { name });
  return t(meeting.state === 'past' ? 'directory.meet.past' : 'directory.meet.expired');
}

/**
 * The requester's picker: a day, then its times — three in all. A time the server marked as likely to suit both
 * members wears a gold outline; nothing else about the other member's hours reaches this screen.
 */
function OfferPicker({ suggested, minutes, busy, onSend }: { suggested: string[]; minutes: number; busy: boolean; onSend: (slots: string[]) => void }) {
  // The clock is read once, when the picker opens: the days and the times must not shift under the finger.
  const [opened] = useState(() => Date.now());
  const [dayIndex, setDayIndex] = useState(0);
  const [chosen, setChosen] = useState<number[]>([]);
  const [touched, setTouched] = useState(false);

  const gold = useMemo(() => new Set(suggested.map((instant) => Date.parse(instant))), [suggested]);
  const days = useMemo(() => {
    const start = new Date(opened);
    return Array.from({ length: PICK_DAYS }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
  }, [opened]);
  const day = days[dayIndex] ?? (days[0] as Date);
  const times = useMemo(() => {
    const out = new Set<number>();
    for (let minute = FIRST_MINUTE; minute <= LAST_MINUTE; minute += 30) out.add(new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(minute / 60), minute % 60).getTime());
    // A suggested time of this day outside the drawn hours (the other member lives on another clock).
    const key = localDay(day.getTime());
    for (const instant of gold) if (localDay(instant) === key && instant % HALF_HOUR === 0) out.add(instant);
    return [...out].sort((a, b) => a - b);
  }, [day, gold]);

  const toggle = (time: number) => {
    setTouched(true);
    setChosen((current) => (current.includes(time) ? current.filter((entry) => entry !== time) : current.length < OFFER_SLOTS ? [...current, time].sort((a, b) => a - b) : current));
  };

  return (
    <FadeInView>
      <GlassCard radius={radii.lg} style={styles.card}>
        <Text style={styles.name}>{t('directory.meet.pickTitle')}</Text>
        <Text style={styles.label}>{t('directory.meet.pickDay')}</Text>
        <View style={styles.chips}>
          {days.map((entry, index) => (
            <Chip key={entry.getTime()} label={`${weekdayName(entry.getDay())} ${entry.getDate()}`} selected={index === dayIndex} onPress={() => setDayIndex(index)} />
          ))}
        </View>
        <Text style={styles.label}>{t('directory.meet.pickTime')}</Text>
        <View style={styles.chips}>
          {times.map((time) => {
            const selected = chosen.includes(time);
            const early = time < opened + LEAD_MS;
            const full = !selected && chosen.length >= OFFER_SLOTS;
            return <TimeChip key={time} label={clockOf(time)} selected={selected} suggested={gold.has(time)} disabled={early || full} faded={early} onPress={() => toggle(time)} />;
          })}
        </View>
        {/* Said only once the member has touched a time (forms explain themselves on a tap), and only when a gold time exists. */}
        {touched && gold.size ? <Text style={styles.hint}>{t('directory.meet.legend')}</Text> : null}

        {chosen.length ? <Text style={styles.label}>{t('directory.meet.chosen', { count: chosen.length })}</Text> : null}
        {chosen.map((time) => (
          <View key={time} style={styles.chosenRow}>
            <Text style={styles.slotText}>{whenText(new Date(time).toISOString())}</Text>
            <PressScale onPress={() => toggle(time)} accessibilityLabel={t('directory.meet.remove')} hitSlop={10} style={styles.removeButton}>
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </PressScale>
          </View>
        ))}
        {chosen.length === OFFER_SLOTS ? <Text style={styles.hint}>{t('directory.meet.duration', { minutes })}</Text> : null}
        <AppButton label={t('directory.meet.send')} icon="paper-plane-outline" loading={busy} disabled={chosen.length !== OFFER_SLOTS} onPress={() => onSend(chosen.map((time) => new Date(time).toISOString()))} />
      </GlassCard>
    </FadeInView>
  );
}

function TimeChip({ label, selected, suggested, disabled, faded, onPress }: { label: string; selected: boolean; suggested: boolean; disabled: boolean; faded: boolean; onPress: () => void }) {
  const inner = (
    <Text style={[styles.timeText, selected && styles.timeTextSelected, faded && styles.timeTextFaded]} numberOfLines={1}>
      {label}
    </Text>
  );
  return (
    <PressScale onPress={onPress} disabled={disabled} accessibilityState={{ selected, disabled }} accessibilityLabel={label} hitSlop={4}>
      {selected ? <GoldGradient style={styles.time}>{inner}</GoldGradient> : <View style={[styles.time, styles.timePlain, suggested && !faded && styles.timeSuggested]}>{inner}</View>}
    </PressScale>
  );
}

const styles = themedStyles(() => ({
  card: { gap: spacing.sm, padding: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  name: { ...typography.subtitle, flex: 1, color: colors.textPrimary, textAlign: textStart },
  line: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
  pill: { paddingVertical: 3, paddingHorizontal: spacing.sm, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  pillDone: { borderColor: colors.success },
  pillText: { ...typography.caption, color: colors.goldLightText },
  pillTextDone: { color: colors.success },
  when: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  whenText: { flex: 1, gap: 2 },
  whenMain: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 25, color: colors.textPrimary, textAlign: textStart },
  whenSub: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  slotRow: { gap: spacing.xs, paddingVertical: spacing.xs },
  slotText: { ...typography.body, flex: 1, color: colors.textPrimary, textAlign: textStart },
  label: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  chosenRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  removeButton: { padding: spacing.xs },
  cancel: { alignSelf: 'center', paddingVertical: spacing.sm, paddingHorizontal: spacing.md },
  cancelText: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 22, color: colors.danger, textAlign: 'center' },
  time: { minWidth: 64, paddingVertical: 7, paddingHorizontal: spacing.sm, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center' },
  timePlain: { borderWidth: 1, borderColor: colors.borderGoldSoft },
  timeSuggested: { borderWidth: 1.5, borderColor: colors.gold, backgroundColor: colors.goldFaint },
  timeText: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 20, color: colors.textPrimary },
  timeTextSelected: { fontFamily: fonts.bold, color: colors.goldInk },
  timeTextFaded: { color: colors.textMuted },
}));
