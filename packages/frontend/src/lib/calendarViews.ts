import type { CalendarOptions } from '@fullcalendar/core';
import { addDaysToDateStr } from './calendarLayers';
import { dateInZone, todayInZone } from './timeZone';

/**
 * The Agenda view: a list of what's coming up, starting on a given day and
 * running two weeks. Prev/Next and Today move it by the same span. A custom
 * FullCalendar list view rather than listWeek/listMonth, so that it opens on
 * today instead of the start of a week or month.
 */
export const AGENDA_VIEW = 'listAgenda';
export const AGENDA_DAYS = 14;

export const CUSTOM_VIEWS: NonNullable<CalendarOptions['views']> = {
  [AGENDA_VIEW]: {
    type: 'list',
    duration: { days: AGENDA_DAYS },
    buttonText: 'Agenda',
    noEventsContent: 'Nothing scheduled in these two weeks',
    // "Tuesday, December 22", with "Today" / "Tomorrow" on the right. For a
    // custom span FullCalendar would otherwise show only the date, no weekday.
    listDayFormat: { weekday: 'long', month: 'long', day: 'numeric' },
    listDaySideFormat: (arg) => agendaDaySide(arg.date),
  },
};

/**
 * The right-hand label of an Agenda day heading: "Today", "Tomorrow", or
 * nothing. `date` is FullCalendar's formatting date (month counted from 0),
 * already in the calendar's zone.
 */
export function agendaDaySide(
  date: { year: number; month: number; day: number },
  today: string = todayInZone(),
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${date.year}-${pad(date.month + 1)}-${pad(date.day)}`;
  if (day === today) return 'Today';
  if (day === addDaysToDateStr(today, 1)) return 'Tomorrow';
  return '';
}

/**
 * The date to reopen the calendar on, from the one remembered when the user
 * left (an ISO instant, or '' for none).
 *
 * The grid views go back to where the user was. The Agenda is a list of
 * what's ahead, so a remembered start that has since passed would open on
 * stale days: it starts on today instead. A later start, where the user had
 * paged ahead, is kept.
 */
export function restoredCalendarDate(
  view: string,
  saved: string,
  zone?: string,
  now: Date = new Date(),
): string | undefined {
  if (!saved || Number.isNaN(Date.parse(saved))) return undefined;
  if (view === AGENDA_VIEW && dateInZone(saved, zone) < todayInZone(zone, now)) return undefined;
  return saved;
}
