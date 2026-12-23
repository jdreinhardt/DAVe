import type { FormatterInput } from '@fullcalendar/core';
import type { WeekStart, TimeFormat, TimeZoneSetting } from '@dave/shared';
import { addDaysToDateStr, dateStrToUtc } from './calendarLayers';
import { hasZoneDesignator, resolveTimeZone } from './timeZone';

/**
 * How the app writes and picks dates and times.
 *
 * Dates follow the browser's language, as native date inputs and
 * `toLocaleDateString(undefined, …)` do. The first day of the week and the clock
 * follow it too unless the user chooses otherwise in General settings: a
 * language is a poor proxy for either (en-US users on a 24-hour clock,
 * Monday-first weeks in an English UI), and not every browser reports a
 * locale's first day of the week.
 *
 * Times are shown in the user's time zone setting (the browser's by default).
 *
 * Anything that shows a time of day or lays out a week should take a
 * `DateFormat` (see `useDateFormat`) rather than call `toLocaleString()`, which
 * would ignore the user's clock and zone choices.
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
 * The locale's first day of the week (0 = Sunday), or Sunday where the browser
 * can't say. `getWeekInfo()` is the standardized form and `weekInfo` the
 * accessor some engines shipped first; neither is in TypeScript's lib typings
 * yet, and neither is universal (Firefox lacks both), which is why the explicit
 * week-start choices exist.
 */
export function localeFirstDay(locale: string): number {
  try {
    const loc = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => WeekInfo;
      weekInfo?: WeekInfo;
    };
    const info = loc.getWeekInfo?.() ?? loc.weekInfo;
    // Intl counts 1 = Monday … 7 = Sunday; we count 0 = Sunday.
    return info ? info.firstDay % 7 : 0;
  } catch {
    return 0;
  }
}

export function localeUses12Hour(locale: string): boolean {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12 === true;
}

/** The explicit week-start choice that matches a locale, for seeding the setting. */
export function weekStartForDay(day: number): Exclude<WeekStart, 'auto'> {
  if (day === 0) return 'sunday';
  if (day === 6) return 'saturday';
  // Monday, and the rare locales that start elsewhere (Friday in the Maldives):
  // Monday is the ISO default and the closest offered choice.
  return 'monday';
}

export interface DateFormat {
  /** BCP 47 tag for Intl and for FullCalendar's `locale`. */
  locale: string;
  /** First column of a week, 0 = Sunday (FullCalendar's `firstDay`). */
  firstDay: number;
  hour12: boolean;
  /** IANA zone times are shown in, and "today" is measured in. */
  timeZone: string;
}

// Every task row and popup resolves a format; the inputs have a handful of
// combinations, so build each one (and its Intl probes) once.
const resolved = new Map<string, DateFormat>();

export function resolveDateFormat(
  weekStart: WeekStart,
  timeFormat: TimeFormat,
  locale: string = navigator.language,
  timeZone: TimeZoneSetting = 'auto',
): DateFormat {
  const key = `${weekStart}|${timeFormat}|${locale}|${timeZone}`;
  let fmt = resolved.get(key);
  if (!fmt) {
    fmt = {
      locale,
      firstDay: weekStart === 'auto' ? localeFirstDay(locale) : WEEK_START_DAY[weekStart],
      hour12: timeFormat === 'auto' ? localeUses12Hour(locale) : timeFormat === '12h',
      timeZone: resolveTimeZone(timeZone),
    };
    resolved.set(key, fmt);
  }
  return fmt;
}

/**
 * The hour fields for Intl. `hourCycle` rather than `hour12`: `hour12: false`
 * lets the engine pick h24 for some locales, which renders midnight as 24:00.
 * Two-digit hours on the 24-hour clock ("09:05"), as the calendar axis and most
 * 24-hour conventions write them; engines disagree on padding otherwise.
 */
function hourOpts(fmt: DateFormat): Intl.DateTimeFormatOptions {
  return fmt.hour12
    ? { hour: 'numeric', minute: '2-digit', hourCycle: 'h12' }
    : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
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
    eventTimeFormat: {
      hour: 'numeric',
      minute: '2-digit',
      omitZeroMinute: true,
      meridiem: 'narrow',
      hour12: true,
    },
    slotLabelFormat: {
      hour: 'numeric',
      minute: '2-digit',
      omitZeroMinute: true,
      meridiem: 'short',
      hour12: true,
    },
  };
}

/**
 * The instant to format for an ISO datetime, and the zone to format it in. A
 * floating time (no 'Z' or offset) is wall-clock time in every zone, so it is
 * read and written as UTC to come out unchanged.
 */
function instantIn(isoStr: string, fmt: DateFormat): { date: Date; timeZone: string } {
  if (hasZoneDesignator(isoStr)) return { date: new Date(isoStr), timeZone: fmt.timeZone };
  return { date: new Date(`${isoStr}Z`), timeZone: 'UTC' };
}

/** A time of day, e.g. "3:30 PM" / "15:30". `timeZone` defaults to the display zone. */
export function formatTime(date: Date, fmt: DateFormat, timeZone: string = fmt.timeZone): string {
  return new Intl.DateTimeFormat(fmt.locale, { ...hourOpts(fmt), timeZone }).format(date);
}

/** Medium date plus time, e.g. "Dec 31, 2026, 3:30 PM". */
export function formatDateTime(date: Date, fmt: DateFormat): string {
  return new Intl.DateTimeFormat(fmt.locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...hourOpts(fmt),
    timeZone: fmt.timeZone,
  }).format(date);
}

/** A calendar date, e.g. "Dec 31, 2026"; an instant is dated in the display zone. */
export function formatDate(
  value: string | Date,
  fmt: DateFormat,
  opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' },
): string {
  if (typeof value === 'string' && !value.includes('T')) {
    return fmtDateStr(value.substring(0, 10), fmt.locale, opts);
  }
  const { date, timeZone } =
    typeof value === 'string' ? instantIn(value, fmt) : { date: value, timeZone: fmt.timeZone };
  return new Intl.DateTimeFormat(fmt.locale, { ...opts, timeZone }).format(date);
}

/**
 * A date-only value as a date; a timed value as its date and time of day, both in
 * the display zone. For items whose day matters most but may carry a time, like a
 * journal entry (RFC 5545 §3.6.3 allows a DATE-TIME DTSTART there).
 */
export function formatDateMaybeTime(
  value: string,
  fmt: DateFormat,
  opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' },
): string {
  return formatDate(value, fmt, value.includes('T') ? { ...opts, ...hourOpts(fmt) } : opts);
}

/** Full date for an all-day item, date plus time otherwise. */
export function formatEventTime(isoStr: string, allDay: boolean, fmt: DateFormat): string {
  if (allDay) {
    return fmtDateStr(isoStr.substring(0, 10), fmt.locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }
  const { date, timeZone } = instantIn(isoStr, fmt);
  return new Intl.DateTimeFormat(fmt.locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...hourOpts(fmt),
    timeZone,
  }).format(date);
}

/** Short date without a time, e.g. the end date of a recurrence. */
export function formatShortDate(dateStr: string, fmt: DateFormat): string {
  return fmtDateStr(dateStr.substring(0, 10), fmt.locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

// ── Date picker support ───────────────────────────────────────────────────────
//
// Dates are 'YYYY-MM-DD' strings and times 'HH:mm', the value formats of the
// native date and datetime-local inputs the picker stands in for, so call sites
// swap between the two without converting anything.

/** Format a 'YYYY-MM-DD' string with Intl, without the local-zone day shift. */
function fmtDateStr(dateStr: string, locale: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' }).format(
    new Date(dateStrToUtc(dateStr)),
  );
}

/** Day of the week of a 'YYYY-MM-DD' string, 0 = Sunday. */
export function dayOfWeek(dateStr: string): number {
  return new Date(dateStrToUtc(dateStr)).getUTCDay();
}

/** First day of the week containing `dateStr`. */
export function startOfWeek(dateStr: string, firstDay: number): string {
  return addDaysToDateStr(dateStr, -((dayOfWeek(dateStr) - firstDay + 7) % 7));
}

/** Shift by whole months, clamping the day (Jan 31 + 1 month = Feb 28). */
export function addMonthsToDateStr(dateStr: string, months: number): string {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(5, 7)) - 1 + months;
  const d = Number(dateStr.slice(8, 10));
  const first = new Date(Date.UTC(y, m, 1));
  const lastDay = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().substring(0, 10);
}

/** Six weeks of 'YYYY-MM-DD' strings covering the month of `dateStr`. */
export function monthGrid(dateStr: string, firstDay: number): string[][] {
  const start = startOfWeek(`${dateStr.substring(0, 7)}-01`, firstDay);
  // Always six rows, so the popover doesn't change height between months.
  return Array.from({ length: 6 }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => addDaysToDateStr(start, w * 7 + d)),
  );
}

/** Weekday column headings in grid order, short and full ("Mon", "Monday"). */
export function weekdayLabels(locale: string, firstDay: number): { short: string; long: string }[] {
  // 2023-01-01 was a Sunday.
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDaysToDateStr('2023-01-01', (firstDay + i) % 7);
    return {
      short: fmtDateStr(day, locale, { weekday: 'short' }),
      long: fmtDateStr(day, locale, { weekday: 'long' }),
    };
  });
}

/** "Tuesday, December 22, 2026": the accessible name of a day in the grid. */
export function formatLongDate(dateStr: string, locale: string): string {
  return fmtDateStr(dateStr, locale, { dateStyle: 'full' });
}

/** The day number as the locale writes it. */
export function formatDayNumber(dateStr: string, locale: string): string {
  return fmtDateStr(dateStr, locale, { day: 'numeric' });
}

/** Month names in calendar order, for the picker's month menu. */
export function monthNames(locale: string): string[] {
  return Array.from({ length: 12 }, (_, i) =>
    fmtDateStr(`2023-${String(i + 1).padStart(2, '0')}-01`, locale, { month: 'long' }),
  );
}

type DateField = 'year' | 'month' | 'day';

/** The order the locale writes numeric dates in, e.g. month/day/year for en-US. */
function numericDateParts(locale: string): Intl.DateTimeFormatPart[] {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'UTC',
  }).formatToParts(new Date(Date.UTC(2023, 0, 5)));
}

function fieldOrder(locale: string): DateField[] {
  return numericDateParts(locale)
    .map((p) => p.type)
    .filter((t): t is DateField => t === 'year' || t === 'month' || t === 'day');
}

/** A date as the picker's text field shows it, e.g. "12/22/2026" or "22.12.2026". */
export function formatDateText(dateStr: string, locale: string): string {
  if (!dateStr) return '';
  return fmtDateStr(dateStr, locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** The text field's placeholder in the locale's order, e.g. "mm/dd/yyyy". */
export function dateTextPlaceholder(locale: string): string {
  const hint: Record<string, string> = { year: 'yyyy', month: 'mm', day: 'dd' };
  return numericDateParts(locale)
    .map((p) => hint[p.type] ?? p.value)
    .join('');
}

function validDateStr(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1 || y > 9999) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // Feb 30 and friends
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Read a typed date in the locale's order ("12/22/2026" in en-US, "22.12.2026"
 * in de-DE), or as ISO "2026-12-22" anywhere. Any non-digit separates fields.
 * Two-digit years are taken as 20xx; leaving the year off means `fallbackYear`.
 * Returns 'YYYY-MM-DD', or null when the text isn't a real date.
 */
export function parseDateText(text: string, locale: string, fallbackYear: number): string | null {
  const groups = text.match(/\d+/g);
  if (!groups) return null;
  const nums = groups.map(Number);

  // A leading four-digit group can only be a year: read it as ISO order.
  if (groups.length === 3 && groups[0]!.length === 4) {
    return validDateStr(nums[0]!, nums[1]!, nums[2]!);
  }

  const order = fieldOrder(locale);
  const fields: Partial<Record<DateField, number>> = {};
  if (groups.length === 3) {
    order.forEach((f, i) => (fields[f] = nums[i]));
  } else if (groups.length === 2) {
    order.filter((f) => f !== 'year').forEach((f, i) => (fields[f] = nums[i]));
    fields.year = fallbackYear;
  } else {
    return null;
  }

  let year = fields.year!;
  const yearGroup = groups[order.indexOf('year')];
  if (groups.length === 3 && yearGroup !== undefined && yearGroup.length <= 2) year += 2000;
  return validDateStr(year, fields.month!, fields.day!);
}

/** An 'HH:mm' time as the time field shows it. */
export function formatTimeText(hhmm: string, fmt: DateFormat): string {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return new Intl.DateTimeFormat(fmt.locale, { ...hourOpts(fmt), timeZone: 'UTC' }).format(
    new Date(Date.UTC(2023, 0, 1, h, m)),
  );
}

/**
 * Read a typed time: "15:30", "3:30 pm", "3pm", "1530", "9.15", "3:30 p.m.".
 * Without am/pm, an hour of 13 or more is read as 24-hour. An hour from 1 to 12
 * keeps the half of the day of `previous` on the 12-hour clock (so retyping
 * "4:00" over "3:30 PM" stays in the afternoon) and is read as 24-hour otherwise.
 * Returns 'HH:mm', or null when the text isn't a time.
 */
export function parseTimeText(text: string, hour12: boolean, previous = ''): string | null {
  const match = text
    .trim()
    .toLowerCase()
    .match(/^(\d{1,2})(?:\s*[:.h]?\s*(\d{2}))?\s*(?:([ap])\.?\s*m?\.?)?$/);
  if (!match) return null;
  let h = Number(match[1]);
  const m = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3];
  if (m > 59) return null;

  if (meridiem) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (meridiem === 'p' ? 12 : 0);
  } else if (h > 23) {
    return null;
  } else if (hour12 && previous !== '' && h >= 1 && h <= 12) {
    const prevPm = Number(previous.substring(0, 2)) >= 12;
    h = (h % 12) + (prevPm ? 12 : 0);
  }
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Every `stepMinutes` through the day, as 'HH:mm', for the time field's list. */
export function timeOptions(stepMinutes = 30): string[] {
  const out: string[] = [];
  for (let t = 0; t < 24 * 60; t += stepMinutes) {
    out.push(`${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
  }
  return out;
}
