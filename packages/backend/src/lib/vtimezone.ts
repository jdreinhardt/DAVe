// VTIMEZONE text for an IANA zone, built from the runtime's own zone data (Intl),
// so no tz database is bundled. ical.js has no zone data of its own: it converts a
// TZID time only through a VTIMEZONE in the same file, so a new zoned event needs a
// real one, with the zone's DST rules, or every occurrence on the other side of a
// DST change is an hour off.
//
// The rules are read from the zone's offset transitions. A zone whose transitions
// follow "the nth (or last) weekday of a month" gets yearly RRULE observances, which
// hold indefinitely. Those rules are always the zone's current ones: when the rules
// in force at the start year differ (the US changed its DST dates in 2007), the
// years before now are listed transition by transition and the yearly rules start
// this year, so the open-ended part of the VTIMEZONE is never a superseded rule.
// A zone whose dates aren't weekday-based gets each transition listed as an RDATE
// for the next few decades.
//
// Every VTIMEZONE starts with the offset in force at the start of its first year,
// so a date before the zone's first change in range has one too (#82). Without it
// the file has no offset there: ical.js reads UTC+0, other clients take the first
// change's TZOFFSETFROM, and the two disagree on the time.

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

const yearStart = (year: number) => Date.UTC(year, 0, 1);
const yearOf = (t: Transition) => localFields(t).year;

interface YearlyRule {
  t: Transition; // the first year's transition, the observance's DTSTART
  rule: string;
}

/**
 * Yearly rules, read from `firstYear`, that reproduce every transition in `found`
 * (which spans [firstYear, endYear)) and no others; [] for a zone with no
 * transitions at all; null when no weekday rule does.
 */
function yearlyRules(found: Transition[], firstYear: number, endYear: number): YearlyRule[] | null {
  if (found.length === 0) return [];
  const first = found.filter((t) => yearOf(t) === firstYear);
  const years = endYear - firstYear;
  if (first.length === 0 || first.length > 2 || found.length !== first.length * years) return null;
  const rules: YearlyRule[] = [];
  for (const t of first) {
    const later = found.filter((n) => yearOf(n) > firstYear && n.from === t.from && n.to === t.to);
    if (later.length !== years - 1) return null;
    const ordinal = (['nth', 'last'] as const).find((o) => later.every((n) => ruleFits(t, n, o)));
    if (!ordinal) return null;
    rules.push({
      t,
      rule: `FREQ=YEARLY;BYMONTH=${localFields(t).month};BYDAY=${byDay(t, ordinal)}`,
    });
  }
  return rules;
}

function kindOf(from: number, to: number): 'STANDARD' | 'DAYLIGHT' {
  return to > from ? 'DAYLIGHT' : 'STANDARD';
}

function ruleObservances(rules: YearlyRule[]): string[] {
  return rules.flatMap(({ t, rule }) =>
    observance(kindOf(t.from, t.to), t.from, t.to, [`DTSTART:${icalLocal(t)}`, `RRULE:${rule}`]),
  );
}

/** Each transition listed as an RDATE, grouped by the offset change it makes. */
function rdateObservances(list: Transition[]): string[] {
  const groups = new Map<string, Transition[]>();
  for (const t of list) {
    const key = `${t.from}/${t.to}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return [...groups.values()].flatMap((group) => {
    const first = group[0]!;
    // The onset is repeated as an RDATE: ical.js takes the transitions of an RDATE
    // observance from its RDATEs alone and would skip the first one.
    return observance(kindOf(first.from, first.to), first.from, first.to, [
      `DTSTART:${icalLocal(first)}`,
      ...group.map((t) => `RDATE:${icalLocal(t)}`),
    ]);
  });
}

/**
 * A constant offset from the start of `year`. DAYLIGHT when it is a zone's summer
 * time, that is when the change that ends it (`next`) lowers the offset.
 */
function fixedObservance(offset: number, year: number, next?: Transition): string[] {
  const kind = next && next.from === offset && next.to < offset ? 'DAYLIGHT' : 'STANDARD';
  return observance(kind, offset, offset, [`DTSTART:${pad(year, 4)}0101T000000`]);
}

function build(tzid: string, fromYear: number): string | null {
  const f = formatterFor(tzid);
  if (!f) return null;

  const nowYear = Math.max(fromYear, new Date().getUTCFullYear());
  // Rules must predict CHECK_YEARS past now, or they are not trusted.
  const checkEnd = nowYear + CHECK_YEARS;
  const scan = (from: number, to: number) =>
    transitions(f, yearStart(from), yearStart(to), 7 * DAY_MS);
  const whole = scan(fromYear, checkEnd);
  const lines = [
    'BEGIN:VTIMEZONE',
    `TZID:${tzid}`,
    // The offset from the start of the first year to the zone's first change in
    // range (#82). A zone with no change at all gets just this.
    ...fixedObservance(offsetAt(f, yearStart(fromYear)), fromYear, whole[0]),
  ];

  const sinceStart = yearlyRules(whole, fromYear, checkEnd);
  const current =
    sinceStart ??
    (fromYear < nowYear
      ? yearlyRules(
          whole.filter((t) => t.ms >= yearStart(nowYear)),
          nowYear,
          checkEnd,
        )
      : null);

  if (sinceStart) {
    // One set of rules from the start year on (or no transitions at all).
    if (sinceStart.length) lines.push(...ruleObservances(sinceStart));
  } else if (current) {
    // The rules changed since the start year: list the past, then today's rules.
    lines.push(...rdateObservances(whole.filter((t) => t.ms < yearStart(nowYear))));
    lines.push(
      ...(current.length
        ? ruleObservances(current)
        : fixedObservance(offsetAt(f, yearStart(nowYear)), nowYear)),
    );
  } else {
    // No weekday rule fits: list every transition for the next decades.
    lines.push(...rdateObservances(scan(fromYear, nowYear + RDATE_YEARS)));
  }
  lines.push('END:VTIMEZONE');
  return lines.join('\r\n');
}
