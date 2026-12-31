/**
 * ical.js, loaded once for the backend, with its zone offset lookups made to follow
 * RFC 5545 §3.3.5. Import ICAL from here, never with require('ical.js') directly:
 * the fix below has to be in place before anything reads a time.
 *
 * ical.js keeps each zone's changes sorted and in UTC (`Timezone#changes`, filled
 * by `_ensureCoverage`). Both lookups here work from that list, as ical.js's own
 * fix for the write side does (kewisch/ical.js@6c3534089). Those are ical.js
 * internals; ical.dst.test.ts fails if they change.
 */
import { createRequire } from 'node:module';

const _req = createRequire(import.meta.url);
// ical.js ships CommonJS only with no official TypeScript types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const ICAL = _req('ical.js') as any;

/** A change's or time's fields as seconds on one scale, so they compare as numbers. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function seconds(t: any): number {
  return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second) / 1000;
}

interface ChangeTable {
  /** The change list's length when this was built: ical.js only appends to it. */
  length: number;
  /** When each change happens, in UTC. */
  utc: number[];
  /** The first local time that takes each change's offset (see `utcOffsetOfLocalTime`). */
  local: number[];
  /** The offset from each change on. */
  offset: number[];
  /** The offset before the first change: its TZOFFSETFROM, or 0 with no changes. */
  before: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tables = new WeakMap<any, ChangeTable>();

/** The zone's changes as sorted numbers, covering at least `year`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function changeTable(zone: any, year: number): ChangeTable {
  zone._ensureCoverage(year);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const changes: any[] = zone.changes;
  const cached = tables.get(zone);
  if (cached && cached.length === changes.length) return cached;
  const table: ChangeTable = {
    length: changes.length,
    utc: [],
    local: [],
    offset: [],
    before: changes[0]?.prevUtcOffset ?? 0,
  };
  for (const change of changes) {
    const at = seconds(change);
    table.utc.push(at);
    table.local.push(at + Math.max(change.utcOffset, change.prevUtcOffset));
    table.offset.push(change.utcOffset);
  }
  tables.set(zone, table);
  return table;
}

/** The offset of the last entry in `starts` at or before `at`, or `before` before the first. */
function offsetFrom(starts: number[], offsets: number[], before: number, at: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid]! <= at) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found < 0 ? before : offsets[found]!;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isFixedZero(zone: any): boolean {
  return zone === ICAL.Timezone.utcTimezone || zone === ICAL.Timezone.localTimezone;
}

/**
 * The UTC offset, in seconds, that `zone` has at the UTC time `utc`: that of the
 * last change at or before it. Before the first change, the offset that change
 * comes from (its TZOFFSETFROM), as other clients read it (#89). ical.js uses 0
 * there, so a time earlier than the file's VTIMEZONE was written and read at UTC+0,
 * hours from where every other client put it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function utcOffsetOfUtcTime(zone: any, utc: any): number {
  if (isFixedZero(zone)) return 0;
  const table = changeTable(zone, utc.year);
  return offsetFrom(table.utc, table.offset, table.before, seconds(utc));
}

/**
 * The UTC offset, in seconds, of the wall time `local` in `zone`, by RFC 5545
 * §3.3.5. Where a change repeats an hour, a wall time in it is the first
 * occurrence; where it skips one, a wall time in the gap takes the offset from
 * before the gap (TZID=America/New_York:20070311T023000 is 03:30 EDT). Both come to
 * the same rule: a wall time keeps the offset from before a change until the wall
 * clock reaches the change's moment in the later of the two offsets.
 *
 * ical.js 2.2.1 reads both the other way: the second occurrence (a TODO at that
 * spot, still on its main), and a gap time with the offset after the gap, which
 * puts it an hour before any time it could mean. Before the first change, the
 * offset that change comes from, as for `utcOffsetOfUtcTime`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function utcOffsetOfLocalTime(zone: any, local: any): number {
  if (isFixedZero(zone)) return 0;
  const table = changeTable(zone, local.year);
  return offsetFrom(table.local, table.offset, table.before, seconds(local));
}

// Every zoned read goes through Timezone#utcOffset (Time#toJSDate, toUnixTime,
// compare, and so recurrence expansion), so this is where the read is fixed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
ICAL.Timezone.prototype.utcOffset = function utcOffset(this: any, tt: any): number {
  return utcOffsetOfLocalTime(this, tt);
};
