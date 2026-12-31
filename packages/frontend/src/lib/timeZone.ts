import { DateTime, IANAZone } from 'luxon';
import type { TimeZoneSetting } from '@dave/shared';

/**
 * The zone the app shows times in, and the zone "today" is measured in.
 *
 * That is the browser's zone unless the user picks another in General settings
 * (someone travelling who wants their home calendar, or a machine with the
 * wrong zone set). Stored data is never rewritten into it: an event keeps its
 * own TZID, and only its display moves.
 *
 * The resolved zone lives here as module state, set by the Settings context, so
 * that plain helpers (calendarLayers, gantt, the date picker's "today") can
 * default to it without every caller threading it through. Components that
 * render from it should still depend on `useDateFormat().timeZone`, which
 * changes with the setting and re-renders them.
 */

export const BROWSER_ZONE: string = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

let current = BROWSER_ZONE;

export function isValidZone(name: string): boolean {
  return IANAZone.isValidZone(name);
}

/** The IANA zone a setting stands for; an unknown name falls back to the browser's. */
export function resolveTimeZone(setting: TimeZoneSetting): string {
  return setting !== 'auto' && isValidZone(setting) ? setting : BROWSER_ZONE;
}

export function setDisplayZone(setting: TimeZoneSetting): void {
  current = resolveTimeZone(setting);
}

export function displayZone(): string {
  return current;
}

function toDateTime(value: Date | number | string, zone: string): DateTime {
  if (typeof value === 'string') return DateTime.fromISO(value, { zone, setZone: false });
  return DateTime.fromMillis(typeof value === 'number' ? value : value.getTime(), { zone });
}

/** The calendar day ('YYYY-MM-DD') an instant falls on in `zone`. */
export function dateInZone(value: Date | number | string, zone: string = current): string {
  return toDateTime(value, zone).toISODate() ?? '';
}

export function todayInZone(zone: string = current, now: Date = new Date()): string {
  return dateInZone(now, zone);
}

/**
 * The end date ('YYYY-MM-DD') an RRULE's UNTIL names, or null without one. A UTC
 * UNTIL is the last instant of a timed series (written as the end of the chosen
 * day, #85), so its day is read in `zone`; a DATE or floating UNTIL is its own day.
 */
export function rruleUntilDate(rrule: string, zone: string = current): string | null {
  const m = rrule.match(/UNTIL=(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/i);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec, utc] = m;
  if (h && utc) return dateInZone(`${y}-${mo}-${d}T${h}:${mi}:${sec}Z`, zone);
  return `${y}-${mo}-${d}`;
}

/** True when an ISO datetime carries a zone ('Z' or an offset), i.e. names an instant. */
export function hasZoneDesignator(iso: string): boolean {
  return /(Z|[+-]\d{2}:?\d{2})$/i.test(iso);
}

/**
 * An ISO datetime as 'YYYY-MM-DDTHH:mm' wall time in `zone`, the date-time
 * input's value format. A floating value (no zone designator) is already wall
 * time and keeps its digits.
 */
export function wallTimeInZone(iso: string, zone: string = current): string {
  const dt = toDateTime(iso, zone);
  return dt.isValid ? dt.toFormat("yyyy-MM-dd'T'HH:mm") : '';
}

/**
 * The UTC instant ('…Z') of a 'YYYY-MM-DDTHH:mm' wall time in `zone`. A wall time
 * that a DST change skips moves forward by the gap, as clocks do.
 */
export function wallTimeToIso(local: string, zone: string = current): string {
  const dt = DateTime.fromISO(local, { zone });
  return dt.isValid ? dt.toUTC().toJSDate().toISOString() : '';
}

/**
 * Move an instant to another calendar day, keeping its wall time in `zone`:
 * 20:00 stays 20:00 in that zone, including across a DST change.
 */
export function moveToDateInZone(iso: string, newDateStr: string, zone: string = current): string {
  const [year, month, day] = newDateStr.split('-').map(Number);
  return toDateTime(iso, zone).set({ year, month, day }).toUTC().toJSDate().toISOString();
}

/** "UTC+09:00" / "UTC−05:00" / "UTC": the zone's offset at `at`. */
export function zoneOffsetLabel(zone: string, at: Date = new Date()): string {
  const offset = DateTime.fromJSDate(at, { zone }).offset;
  if (offset === 0) return 'UTC';
  const sign = offset > 0 ? '+' : '\u2212';
  const abs = Math.abs(offset);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

let zoneList: string[] | null = null;

/**
 * Every zone the browser knows, sorted, always including UTC and the browser's
 * own zone (older engines leave UTC out of `supportedValuesOf`).
 */
export function listTimeZones(): string[] {
  if (!zoneList) {
    let names: string[] = [];
    try {
      names = Intl.supportedValuesOf('timeZone');
    } catch {
      /* very old engine: fall back to the two we always offer */
    }
    zoneList = [...new Set([...names, 'UTC', BROWSER_ZONE])].sort();
  }
  return zoneList;
}

/** A zone name for display: "America/Argentina/Buenos_Aires" → "America/Argentina/Buenos Aires". */
export function zoneLabel(zone: string): string {
  return zone.replace(/_/g, ' ');
}
