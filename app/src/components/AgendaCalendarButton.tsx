import { AppButton } from '@/components/AppButton';
import { env } from '@/config/env';
import { t } from '@/i18n';
import { agendaCalendarEvent, agendaEventLink } from '@/lib/agendaCalendar';
import { addToCalendar, calendarAvailable } from '@/lib/calendar';
import { formatEventDays } from '@/lib/format';

type Props = {
  event: { id: string; title: string; date: string; dates?: string[]; time: string; endTime: string; place: string };
  /** The member attends online: the entry says so instead of the venue. */
  online?: boolean;
};

/**
 * M365-12 «أضف إلى التقويم» on an agenda event — the HQ booking's button and hand-off. The notes carry the
 * event's own link (and every day of a multi-day one); the private online-attendance link never goes in.
 * Draws nothing on a binary without the calendar module.
 */
export function AgendaCalendarButton({ event, online = false }: Props) {
  if (!calendarAvailable()) return null;
  const add = () => {
    const link = t('agenda.calendarNotes', { link: agendaEventLink(event.id, env.isProduction) });
    const days = event.dates && event.dates.length > 1 ? `${formatEventDays(event.dates, event.date)}\n` : '';
    void addToCalendar(agendaCalendarEvent(event, { location: online ? t('agenda.attOnline') : event.place, notes: `${days}${link}`, now: Date.now() }));
  };
  return <AppButton label={t('hq.addToCalendar')} variant="outline" icon="calendar-outline" onPress={add} />;
}
