// VTIMEZONE text for an IANA zone, built from the runtime's own zone data (Intl),
// so no tz database is bundled. ical.js has no zone data of its own: it converts a
// TZID time only through a VTIMEZONE in the same file, so a new zoned event needs a
// real one, with the zone's DST rules, or every occurrence on the other side of a
// DST change is an hour off.
//
// The rules are read from the zone's offset transitions around a reference year.
// A zone whose transitions follow "the nth (or last) weekday of a month" gets yearly
// RRULE observances, which hold indefinitely; one that doesn't (rules that changed,
// or dates that aren't weekday-based) gets each transition listed as an RDATE for
// the next few decades.

const DAY_MS = 86_400_000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const RDATE_YEARS = 30;
const CHECK_YEARS = 10;

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tzid: string): Intl.DateTimeFormat | null {
  let f = offsetFormatters.get(tzid);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: tzid,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
        hourCycle: 'h23',
      });
    } catch {
      return null;
    }
    offsetFormatters.set(tzid, f);
  }
  return f;
}

/** UTC offset of `tzid` at `ms`, in minutes east of UTC. */
function offsetAt(f: Intl.DateTimeFormat, ms: number): number {
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

interface Transition {
  ms: number; // first instant of the new offset
  from: number;
  to: number;
}

/** Offset changes in [startMs, endMs), found to the minute. */
function transitions(f: Intl.DateTimeFormat, startMs: number, endMs: number, step: number) {
  const out: Transition[] = [];
  let prevMs = startMs;
  let prev = offsetAt(f, prevMs);
  for (let ms = startMs + step; ms <= endMs; ms += step) {
    const cur = offsetAt(f, ms);
    if (cur !== prev) {
      let lo = prevMs;
      let hi = ms;
      while (hi - lo > 60_000) {
        const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000;
        if (offsetAt(f, mid) === prev) lo = mid;
        else hi = mid;
      }
      out.push({ ms: hi, from: prev, to: cur });
    }
    prevMs = ms;
    prev = cur;
  }
  return out;
}

/** Wall-clock fields of a transition, in the offset it changes from (RFC 5545 §3.6.5). */
function localFields(t: Transition) {
  const d = new Date(t.ms + t.from * 60_000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');

function icalLocal(t: Transition): string {
  const l = localFields(t);
  return `${pad(l.year, 4)}${pad(l.month)}${pad(l.day)}T${pad(l.hour)}${pad(l.minute)}${pad(l.second)}`;
}

function icalOffset(min: number): string {
  return `${min < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(min) / 60))}${pad(Math.abs(min) % 60)}`;
}

/** BYDAY for a transition: "2SU" or "-1SU", or null if neither describes it. */
function byDay(t: Transition, ordinal: 'nth' | 'last'): string {
  const l = localFields(t);
  const daysInMonth = new Date(Date.UTC(l.year, l.month, 0)).getUTCDate();
  const n = ordinal === 'nth' ? String(Math.ceil(l.day / 7)) : '-1';
  if (ordinal === 'last' && l.day + 7 <= daysInMonth) return '';
  return `${n}${WEEKDAYS[l.weekday]}`;
}

/** Does a yearly rule taken from `t` produce `next`, a later year's transition? */
function ruleFits(t: Transition, next: Transition, ordinal: 'nth' | 'last'): boolean {
  const a = localFields(t);
  const b = localFields(next);
  const rule = byDay(t, ordinal);
  return (
    rule !== '' &&
    rule === byDay(next, ordinal) &&
    a.month === b.month &&
    a.hour === b.hour &&
    a.minute === b.minute &&
    t.from === next.from &&
    t.to === next.to
  );
}

function observance(kind: 'STANDARD' | 'DAYLIGHT', from: number, to: number, body: string[]) {
  return [
    `BEGIN:${kind}`,
    `TZOFFSETFROM:${icalOffset(from)}`,
    `TZOFFSETTO:${icalOffset(to)}`,
    ...body,
    `END:${kind}`,
  ];
}

/**
 * A VTIMEZONE block (CRLF-joined) for `tzid`, valid from `fromYear` on, or null if
 * the runtime doesn't know the zone.
 */
export function vtimezoneFromIntl(tzid: string, fromYear: number): string | null {
  const key = `${tzid}@${fromYear}`;
  if (!generated.has(key)) generated.set(key, build(tzid, fromYear));
  return generated.get(key)!;
}

// Parsing a feed with many events that omit their VTIMEZONE asks for the same few
// zones over and over; zone data doesn't change while the process runs.
const generated = new Map<string, string | null>();

function build(tzid: string, fromYear: number): string | null {
  const f = formatterFor(tzid);
  if (!f) return null;

  const start = Date.UTC(fromYear, 0, 1);
  // A rule read from the first year must predict the next CHECK_YEARS - 1 years
  // too, or it is not trusted.
  const found = transitions(f, start, Date.UTC(fromYear + CHECK_YEARS, 0, 1), 7 * DAY_MS);
  const lines = ['BEGIN:VTIMEZONE', `TZID:${tzid}`];

  if (found.length === 0) {
    const off = offsetAt(f, start);
    lines.push(...observance('STANDARD', off, off, [`DTSTART:${pad(fromYear, 4)}0101T000000`]));
    lines.push('END:VTIMEZONE');
    return lines.join('\r\n');
  }

  const yearOf = (t: Transition) => localFields(t).year;
  const firstYear = found.filter((t) => yearOf(t) === yearOf(found[0]!));
  const yearly = firstYear.map((t) => {
    const later = found.filter((n) => yearOf(n) > yearOf(t) && n.from === t.from && n.to === t.to);
    if (later.length < CHECK_YEARS - 2) return null;
    for (const ordinal of ['nth', 'last'] as const) {
      if (later.every((n) => ruleFits(t, n, ordinal))) {
        return {
          t,
          rule: `FREQ=YEARLY;BYMONTH=${localFields(t).month};BYDAY=${byDay(t, ordinal)}`,
        };
      }
    }
    return null;
  });

  if (firstYear.length <= 2 && yearly.every((y) => y !== null)) {
    for (const y of yearly) {
      const { t, rule } = y!;
      const kind = t.to > t.from ? 'DAYLIGHT' : 'STANDARD';
      lines.push(...observance(kind, t.from, t.to, [`DTSTART:${icalLocal(t)}`, `RRULE:${rule}`]));
    }
  } else {
    // No weekday rule fits: list every transition for the next decades, grouped by
    // the offset change they make.
    const all = transitions(f, start, Date.UTC(fromYear + RDATE_YEARS, 0, 1), 7 * DAY_MS);
    const groups = new Map<string, Transition[]>();
    for (const t of all) {
      const key = `${t.from}/${t.to}`;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    for (const group of groups.values()) {
      const first = group[0]!;
      const kind = first.to > first.from ? 'DAYLIGHT' : 'STANDARD';
      // The onset is repeated as an RDATE: ical.js takes the transitions of an
      // RDATE observance from its RDATEs alone and would skip the first one.
      lines.push(
        ...observance(kind, first.from, first.to, [
          `DTSTART:${icalLocal(first)}`,
          ...group.map((t) => `RDATE:${icalLocal(t)}`),
        ]),
      );
    }
  }
  lines.push('END:VTIMEZONE');
  return lines.join('\r\n');
}
