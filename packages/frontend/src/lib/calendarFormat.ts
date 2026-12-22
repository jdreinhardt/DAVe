import type { FormatterInput } from '@fullcalendar/core';
import type { WeekStart, TimeFormat } from '@dave/shared';

/**
 * How the calendar views write dates and times.
 *
 * Dates follow the browser's language, as they do on every other page (those
 * call `toLocaleDateString(undefined, …)`) and in native date inputs. The
 * calendar used to be the exception: FullCalendar defaults to `en` and the
 * popups were pinned to `en-US`, so it showed 12/31 and a Sunday-first week no
 * matter what the browser asked for.
 *
 * Week start and clock follow the language too by default, but each can be
 * overridden: a language is a poor proxy for either (en-US users on a 24-hour
 * clock, Monday-first weeks in an English UI), and not every browser reports a
 * locale's first day of the week.
 */

const WEEK_START_DAY: Record<Exclude<WeekStart, 'auto'>, number> = {
  sunday: 0,
  monday: 1,
  saturday: 6,
};

interface WeekInfo {
  firstDay: number;
}

/**
 * The locale's first day of the week as a FullCalendar `firstDay`, or Sunday
 * (FullCalendar's own default) where the browser can't say. `getWeekInfo()` is
 * the standardized form and `weekInfo` the accessor some engines shipped first;
 * neither is in TypeScript's lib typings yet, and neither is universal, which
 * is why the explicit week-start choices exist.
 */
function localeFirstDay(locale: string): number {
  const loc = new Intl.Locale(locale) as Intl.Locale & {
    getWeekInfo?: () => WeekInfo;
    weekInfo?: WeekInfo;
  };
  const info = loc.getWeekInfo?.() ?? loc.weekInfo;
  // Intl counts 1 = Monday … 7 = Sunday; FullCalendar counts 0 = Sunday.
  return info ? info.firstDay % 7 : 0;
}

export interface CalendarFormat {
  /** BCP 47 tag for Intl and for FullCalendar's `locale`. */
  locale: string;
  /** FullCalendar `firstDay` (0 = Sunday). */
  firstDay: number;
  hour12: boolean;
}

export function calendarFormat(
  weekStart: WeekStart,
  timeFormat: TimeFormat,
  locale: string = navigator.language,
): CalendarFormat {
  return {
    locale,
    firstDay: weekStart === 'auto' ? localeFirstDay(locale) : WEEK_START_DAY[weekStart],
    hour12: timeFormat === 'auto' ? localeUses12Hour(locale) : timeFormat === '12h',
  };
}

function localeUses12Hour(locale: string): boolean {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12 === true;
}

/**
 * FullCalendar time formats for event tiles and the time-grid axis.
 *
 * Always explicit, even when the clock follows the locale: FullCalendar's
 * built-in defaults are shaped for a 12-hour clock (they drop zero minutes), so
 * a 24-hour locale would get a bare "13" on the axis. The 12-hour shapes are
 * those defaults ("3p" on tiles, "3pm" on the axis).
 */
export function fcTimeFormats(hour12: boolean): {
  eventTimeFormat: FormatterInput;
  slotLabelFormat: FormatterInput;
} {
  if (!hour12) {
    const h24: FormatterInput = { hour: '2-digit', minute: '2-digit', hour12: false };
    return { eventTimeFormat: h24, slotLabelFormat: h24 };
  }
  return {
    eventTimeFormat: { hour: 'numeric', minute: '2-digit', omitZeroMinute: true, meridiem: 'narrow', hour12: true },
    slotLabelFormat: { hour: 'numeric', minute: '2-digit', omitZeroMinute: true, meridiem: 'short', hour12: true },
  };
}

/** Full date for an all-day item, date plus time otherwise. */
export function formatEventTime(isoStr: string, allDay: boolean, fmt: CalendarFormat): string {
  if (allDay) {
    return new Intl.DateTimeFormat(fmt.locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(isoStr + 'T00:00:00'));
  }
  return new Intl.DateTimeFormat(fmt.locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    // hourCycle rather than hour12: `hour12: false` lets the engine pick h24 for
    // some locales, which renders midnight as 24:00.
    hourCycle: fmt.hour12 ? 'h12' : 'h23',
  }).format(new Date(isoStr));
}

/** Short date without a time, e.g. the end date of a recurrence. */
export function formatShortDate(dateStr: string, fmt: CalendarFormat): string {
  return new Intl.DateTimeFormat(fmt.locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(dateStr + 'T00:00:00'));
}
