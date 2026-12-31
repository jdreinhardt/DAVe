// Day and wall-time arithmetic in a user's time zone. The server's own zone is
// irrelevant to what "today" means for the user, so every task request sends the
// display zone (`?tz=`) and every day boundary here is computed in that zone with
// Intl. Used for the date-relative task filters ("today", "this week"), the due
// filled in for a recurring task, and where a completed one rolls forward.

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function ymdFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

/** True when the runtime knows `name` as a time zone (an IANA name such as "Europe/Berlin"). */
export function isValidTimeZone(name: string): boolean {
  if (!name || name.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** The zone to use for a client-supplied name: the name if valid, else UTC. */
export function zoneOrUtc(name: string | undefined): string {
  return name && isValidTimeZone(name) ? name : 'UTC';
}

export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The wall-clock time of an instant in `timeZone`. */
export function wallTime(ms: number, timeZone: string): WallTime {
  const parts: Record<string, number> = {};
  for (const p of ymdFormatter(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 0,
    day: parts.day ?? 0,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

/** The calendar date ("YYYY-MM-DD") of an instant in `timeZone`. */
export function dateInZone(ms: number, timeZone: string): string {
  const w = wallTime(ms, timeZone);
  return `${String(w.year).padStart(4, '0')}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

function ymd(dateStr: string): [number, number, number] {
  const [y = 0, m = 1, d = 1] = dateStr.split('-').map(Number);
  return [y, m, d];
}

/** Adds whole days to a "YYYY-MM-DD" date. */
export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = ymd(dateStr);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().substring(0, 10);
}

// Offset of `timeZone` from UTC at instant `ms`, in ms (positive east of UTC).
function offsetAt(ms: number, timeZone: string): number {
  const w = wallTime(ms, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a wall-clock time in `timeZone` names. A time that a DST change
 * skips or repeats resolves to one of the instants either side of the gap.
 */
export function wallTimeToMs(w: WallTime, timeZone: string): number {
  const wall = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  // Two passes, as in startOfDayInZone: the offset at the first guess can differ
  // from the offset at the real instant when a transition falls between them.
  let ms = wall - offsetAt(wall, timeZone);
  ms = wall - offsetAt(ms, timeZone);
  return ms;
}

/** The instant `ms` moved to day `dateStr`, keeping its wall-clock time in `timeZone`. */
export function moveToDayInZone(ms: number, dateStr: string, timeZone: string): number {
  const [year, month, day] = ymd(dateStr);
  return wallTimeToMs({ ...wallTime(ms, timeZone), year, month, day }, timeZone);
}

/**
 * The instant the day `dateStr` starts in `timeZone`. Where a DST change skips
 * midnight, that is the first instant of the day that exists.
 */
export function startOfDayInZone(dateStr: string, timeZone: string): number {
  const [y, m, d] = ymd(dateStr);
  const wall = Date.UTC(y, m - 1, d);
  // Two passes: the offset at the first guess can differ from the offset at
  // the real midnight when a transition falls between them.
  let ms = wall - offsetAt(wall, timeZone);
  ms = wall - offsetAt(ms, timeZone);
  // A skipped midnight lands the guess on the previous day; the day then
  // starts at the transition, an hour (or so) later.
  if (dateInZone(ms, timeZone) !== dateStr) ms += 3_600_000;
  return ms;
}

export type DueFilter = 'overdue' | 'today' | 'this_week';

/**
 * A due-date filter, evaluated in the user's zone. `from`/`to` bound the
 * cached `due` column (Unix ms) loosely enough for an index range scan, and
 * `match` decides precisely from the task's DUE string.
 *
 * Two kinds of DUE need different rules. A timed DUE ("…T…Z") is an instant,
 * placed on a day by the user's zone. A date-only DUE ("YYYY-MM-DD") is a
 * calendar date that means the same day in every zone; the cache stores it as
 * that date's UTC midnight, so its ms value only lines up with the user's day
 * boundaries when the user happens to be on UTC.
 */
export function dueFilterWindow(
  filter: DueFilter,
  now: number,
  timeZone: string,
): { from: number | null; to: number; match: (due: string | null) => boolean } {
  const today = dateInZone(now, timeZone);
  const utcMidnight = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const isDateOnly = (due: string) => due.length === 10;

  switch (filter) {
    case 'overdue':
      return {
        from: null,
        to: Math.max(now, utcMidnight(today)),
        match: (due) => due !== null && (isDateOnly(due) ? due < today : Date.parse(due) < now),
      };
    case 'today': {
      const start = startOfDayInZone(today, timeZone);
      const end = startOfDayInZone(addDays(today, 1), timeZone);
      return {
        from: Math.min(start, utcMidnight(today)),
        to: Math.max(end, utcMidnight(addDays(today, 1))),
        match: (due) => {
          if (due === null) return false;
          if (isDateOnly(due)) return due === today;
          const ms = Date.parse(due);
          return ms >= start && ms < end;
        },
      };
    }
    case 'this_week': {
      // From now through the end of the 7th day after today.
      const last = addDays(today, 7);
      const end = startOfDayInZone(addDays(last, 1), timeZone);
      return {
        from: Math.min(now, utcMidnight(today)),
        to: Math.max(end, utcMidnight(addDays(last, 1))),
        match: (due) => {
          if (due === null) return false;
          if (isDateOnly(due)) return due >= today && due <= last;
          const ms = Date.parse(due);
          return ms >= now && ms < end;
        },
      };
    }
  }
}
