import type {
  EventJson,
  AlarmAction,
  AlarmJson,
  AttendeeJson,
  RecurrenceRule,
  TaskJson,
  NoteJson,
} from '@dave/shared';
// crypto is available as a global in Node 19+; the import keeps older Node happy.
import { createHash, randomUUID } from 'node:crypto';
import { vtimezoneFromIntl } from './vtimezone.js';
import { addDays, dateInZone, isValidTimeZone, wallTime, wallTimeToMs } from './timeZone.js';
import { ICAL, utcOffsetOfUtcTime } from './icaljs.js';

/**
 * Parse a raw iCalendar text (one VCALENDAR block) into normalized EventJson
 * objects. Provide rangeStart/rangeEnd (ISO strings) to expand recurring events
 * within that window; without them, recurring events fall back to one entry.
 *
 * Skips VEVENTs that fail to parse rather than throwing.
 */
export function parseIcalEvents(
  icsText: string,
  calendarId: string,
  rangeStart?: string,
  rangeEnd?: string,
): EventJson[] {
  if (!icsText?.trim()) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let jcal: any;
  try {
    jcal = ICAL.parse(icsText);
  } catch {
    return [];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const comp = new ICAL.Component(jcal) as any;
  // Before any value is read: a TZID without its VTIMEZONE would otherwise be read
  // as floating time in the server's zone (UTC in the Docker image).
  addMissingTimezones(comp);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vevents: any[] = comp.getAllSubcomponents('vevent');
  if (vevents.length === 0) return [];

  // Separate the master VEVENT (no RECURRENCE-ID) from exception instances.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const master: any = vevents.find((v) => !v.hasProperty('recurrence-id'));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const exceptions: any[] = vevents.filter((v) => v.hasProperty('recurrence-id'));

  if (!master) {
    // Unusual: only exception instances, no master — return them as-is.
    return exceptions.flatMap((v) => { try { return [parseVEvent(v, calendarId)]; } catch { return []; } });
  }

  const masterEvent = new ICAL.Event(master);

  // Attach exception instances so getOccurrenceDetails returns the right data.
  for (const exc of exceptions) {
    try { masterEvent.relateException(new ICAL.Event(exc)); } catch { /* skip malformed */ }
  }

  if (!masterEvent.isRecurring()) {
    try { return [parseVEvent(master, calendarId)]; } catch { return []; }
  }

  // Recurring event: expand instances within the requested range.
  if (!rangeStart || !rangeEnd) {
    // No range — return just the base instance as a fallback.
    try { return [parseVEvent(master, calendarId)]; } catch { return []; }
  }

  // The rule as stored is what the client edits and sends back: a different raw
  // string would read as a changed rule and drop the series' exceptions. Only the
  // expansion reads a DATE UNTIL on a timed series as through that day (#85).
  const rule = parseRRule(master);
  readUntilAsEndOfDay(master, null);
  return expandRecurring(masterEvent, master, calendarId, rangeStart, rangeEnd, rule);
}

// ── Recurrence expansion ─────────────────────────────────────────────────────

function expandRecurring(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  masterEvent: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  masterVevent: any,
  calendarId: string,
  rangeStartStr: string,
  rangeEndStr: string,
  rule: RecurrenceRule | null,
): EventJson[] {
  const rangeStart = ICAL.Time.fromJSDate(new Date(rangeStartStr), true);
  const rangeEnd = ICAL.Time.fromJSDate(new Date(rangeEndStr), true);

  const expand = new ICAL.RecurExpansion({
    component: masterVevent,
    dtstart: masterEvent.startDate,
  });

  const results: EventJson[] = [];
  const MAX_INSTANCES = 500; // guard against runaway FREQ=SECONDLY etc.

  for (let i = 0; i < MAX_INSTANCES; i++) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nextTime: any = expand.next();
    if (!nextTime) break;
    if (nextTime.compare(rangeEnd) >= 0) break;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let occDetails: any;
    try {
      occDetails = masterEvent.getOccurrenceDetails(nextTime);
    } catch {
      continue;
    }

    // Skip occurrences that end before the range starts.
    const occEnd = occDetails.endDate ?? nextTime;
    if (occEnd.compare(rangeStart) <= 0) continue;

    try {
      results.push(occurrenceToEventJson(occDetails, masterVevent, calendarId, rule));
    } catch {
      // skip individual bad occurrences
    }
  }

  return results;
}

function occurrenceToEventJson(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  occDetails: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  masterVevent: any,
  calendarId: string,
  rule: RecurrenceRule | null,
): EventJson {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const item: any = occDetails.item; // ICAL.Event — exception instance or master
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vevent: any = item?.component ?? masterVevent;
  const startDate = occDetails.startDate;
  const endDate = occDetails.endDate ?? startDate;

  const dtstart = masterVevent.getFirstProperty('dtstart');
  const tzid: string | null = dtstart?.getParameter('tzid') ?? null;
  const allDay: boolean = startDate?.isDate ?? false;

  const start = allDay ? icaltimeToDateString(startDate) : startDate.toJSDate().toISOString();
  const end = allDay ? icaltimeToDateString(endDate) : endDate.toJSDate().toISOString();

  // The RECURRENCE-ID keeps the series' form even when this occurrence was made
  // all-day (or timed): a date for an all-day series, an instant otherwise. That is
  // how a later edit or delete finds the occurrence again.
  const rid = occDetails.recurrenceId;
  const recurrenceId = rid
    ? rid.isDate
      ? icaltimeToDateString(rid)
      : rid.toJSDate().toISOString()
    : null;

  const colorVal = vevent.getFirstPropertyValue('color') ?? null;

  return {
    uid: String(item?.uid ?? ''),
    summary: String(item?.summary ?? ''),
    description: String(item?.description ?? ''),
    location: String(item?.location ?? ''),
    start,
    end,
    allDay,
    tzid,
    recurrenceRule: rule,
    recurrenceId,
    alarms: parseAlarms(vevent),
    attendees: parseAttendees(vevent),
    calendarId,
    color: typeof colorVal === 'string' ? colorVal : null,
  };
}

// ── Single VEVENT parsing (non-recurring) ─────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseVEvent(vevent: any, calendarId: string): EventJson {
  const event = new ICAL.Event(vevent);

  const dtstart = vevent.getFirstProperty('dtstart');
  const tzid: string | null = dtstart?.getParameter('tzid') ?? null;
  const allDay: boolean = event.startDate?.isDate ?? false;

  let start: string;
  let end: string;

  if (allDay) {
    start = icaltimeToDateString(event.startDate);
    end = icaltimeToDateString(event.endDate ?? event.startDate);
  } else {
    start = event.startDate.toJSDate().toISOString();
    end = (event.endDate ?? event.startDate).toJSDate().toISOString();
  }

  const rawRecurrenceId = vevent.getFirstPropertyValue('recurrence-id');
  const recurrenceId = rawRecurrenceId != null ? String(rawRecurrenceId) : null;

  const colorVal = vevent.getFirstPropertyValue('color') ?? null;

  return {
    uid: String(event.uid ?? ''),
    summary: String(event.summary ?? ''),
    description: String(event.description ?? ''),
    location: String(event.location ?? ''),
    start,
    end,
    allDay,
    tzid,
    recurrenceRule: parseRRule(vevent),
    recurrenceId,
    alarms: parseAlarms(vevent),
    attendees: parseAttendees(vevent),
    calendarId,
    color: typeof colorVal === 'string' ? colorVal : null,
  };
}

// ── Shared helpers ────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function icaltimeToDateString(t: any): string {
  // ICAL.Time.toString() for a date-type value yields "YYYY-MM-DD".
  return String(t.toString()).substring(0, 10);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseAlarms(vevent: any): AlarmJson[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const valarms: any[] = vevent.getAllSubcomponents('valarm');
  return valarms.flatMap((valarm) => {
    try {
      const alarm = parseValarm(valarm);
      return alarm ? [alarm] : [];
    } catch {
      return [];
    }
  });
}

const ALARM_ACTIONS: readonly AlarmAction[] = ['DISPLAY', 'EMAIL', 'AUDIO', 'NONE'];

/**
 * One VALARM → AlarmJson, or null for a VALARM with no usable TRIGGER (invalid
 * per RFC 5545, and nothing could write it back). A relative trigger stays an ISO
 * 8601 duration and keeps its RELATED parameter; an absolute trigger
 * (VALUE=DATE-TIME) becomes an ISO instant, which both the forms and
 * serializeAlarm read. The action is kept as read, so an AUDIO alarm or a NONE
 * placeholder isn't turned into a notification on save.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseValarm(valarm: any): AlarmJson | null {
  const rawAction = String(valarm.getFirstPropertyValue('action') ?? 'DISPLAY').toUpperCase();
  const action = ALARM_ACTIONS.find((a) => a === rawAction) ?? 'DISPLAY';

  const triggerProp = valarm.getFirstProperty('trigger');
  const triggerVal = triggerProp?.getFirstValue();
  let trigger = '';
  let related: 'START' | 'END' | undefined;
  if (triggerVal instanceof ICAL.Time) {
    trigger = absoluteTriggerToIso(triggerVal, triggerProp.getParameter('tzid'), valarm);
  } else if (triggerVal != null && typeof triggerVal.toICALString === 'function') {
    trigger = String(triggerVal.toICALString());
    const rel = String(triggerProp.getParameter('related') ?? '').toUpperCase();
    related = rel === 'END' ? 'END' : 'START';
  } else if (triggerVal != null) {
    trigger = String(triggerVal);
  }

  if (!trigger) return null;

  const description = String(valarm.getFirstPropertyValue('description') ?? '');
  const key = alarmKey(valarm);
  return related
    ? { action, trigger, description, related, key }
    : { action, trigger, description, key };
}

/**
 * A stable id for a stored VALARM, so a save can find the component an alarm was
 * read from: its UID (RFC 9074) when it has one, otherwise a hash of its text.
 * The read and the save both work from the same stored copy (the server's for
 * events, the cache's for tasks), so the hash matches unless the item changed in
 * between, and then the ETag check refuses the save anyway.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function alarmKey(valarm: any): string {
  const uid = String(valarm.getFirstPropertyValue('uid') ?? '').trim();
  if (uid) return `u:${uid}`;
  const hash = createHash('sha256').update(String(valarm.toString())).digest('base64url');
  return `h:${hash.slice(0, 22)}`;
}

/**
 * An absolute trigger as a UTC ISO instant. RFC 5545 §3.8.6.3 requires UTC, but
 * some clients write a TZID or a floating time. A TZID is read in the same zone
 * as the item's own times: the file's VTIMEZONE, or Intl's rules for an IANA name
 * the file doesn't define, so a trigger in a DST change's repeated or skipped hour
 * resolves as DTSTART does (#77). A TZID neither knows, and a floating time, are
 * read as UTC: ical.js would read them in the server's own zone, so the alarm
 * would move with the host's TZ setting.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function absoluteTriggerToIso(t: any, tzid: unknown, valarm: any): string {
  const wall = {
    year: t.year,
    month: t.month,
    day: t.day,
    hour: t.hour,
    minute: t.minute,
    second: t.second,
  };
  const zone =
    typeof tzid === 'string' && tzid !== 'UTC' && t.zone?.tzid !== 'UTC'
      ? (fileZone(valarm, tzid) ?? intlZone(tzid, wall.year))
      : null;
  const ms = zone
    ? (new ICAL.Time({ ...wall, isDate: false }, zone).toJSDate() as Date).getTime()
    : Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return new Date(ms).toISOString();
}

/** The VTIMEZONE `tzid` in the file `comp` belongs to, as an ICAL.Timezone, or null. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fileZone(comp: any, tzid: string): any | null {
  let root = comp;
  while (root.parent) root = root.parent;
  return root.getTimeZoneByID?.(tzid) ?? null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const intlZones = new Map<string, any | null>();

/**
 * An IANA zone's rules from Intl as an ICAL.Timezone, without adding a VTIMEZONE
 * to any file (zoneFor does that, for writes), or null when Intl doesn't know it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function intlZone(tzid: string, year: number): any | null {
  const key = `${tzid}@${year}`;
  if (!intlZones.has(key)) {
    const text = isValidTimeZone(tzid) ? vtimezoneFromIntl(tzid, year - 1) : null;
    intlZones.set(
      key,
      text
        ? new ICAL.Timezone(
            new ICAL.Component(
              ICAL.parse(`BEGIN:VCALENDAR\r\n${text}\r\nEND:VCALENDAR`),
            ).getFirstSubcomponent('vtimezone'),
          )
        : null,
    );
  }
  return intlZones.get(key);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseAttendees(vevent: any): AttendeeJson[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props: any[] = vevent.getAllProperties('attendee');
  return props.flatMap((prop) => {
    try {
      const raw = String(prop.getFirstValue() ?? '');
      const email = raw.startsWith('mailto:') ? raw.slice(7) : raw;
      if (!email) return [];
      const name = String(prop.getParameter('cn') ?? '');
      const partstat = String(prop.getParameter('partstat') ?? 'NEEDS-ACTION').toUpperCase();
      const role = String(prop.getParameter('role') ?? 'REQ-PARTICIPANT').toUpperCase();
      return [{ email, name, partstat, role }];
    } catch {
      return [];
    }
  });
}

// ── Event writing ─────────────────────────────────────────────────────────────
//
// An event is edited in place: every write that has the server copy parses it and
// changes only what EventJson carries (title, description, location, times, RRULE,
// alarms, color). Everything else on the server copy survives a save: VTIMEZONEs
// with their DST rules, EXDATE and RDATE, attendees and organizer, X- properties.
// Rebuilding the VEVENT from EventJson dropped all of that, which brought deleted
// occurrences back and shifted a series by an hour across DST.

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Parse an ICS into its VCALENDAR, with a VTIMEZONE for every TZID it uses. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseVcalendar(rawIcs: string): any | null {
  try {
    const vcal = new ICAL.Component(ICAL.parse(rawIcs));
    if (vcal.name !== 'vcalendar') return null;
    addMissingTimezones(vcal);
    return vcal;
  } catch {
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function newVcalendar(): any {
  const vcal = new ICAL.Component(['vcalendar', [], []]);
  vcal.addPropertyWithValue('version', '2.0');
  vcal.addPropertyWithValue('prodid', '-//dave//EN');
  vcal.addPropertyWithValue('calscale', 'GREGORIAN');
  return vcal;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function masterVevent(vcal: any): any | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return vcal.getAllSubcomponents('vevent').find((v: any) => !v.hasProperty('recurrence-id'));
}

/**
 * The file's zone for `tzid`, adding a VTIMEZONE built from the runtime's zone data
 * when the file has none (RFC 7809 lets a server omit them). ical.js resolves a
 * TZID only through the file's own VTIMEZONE, and otherwise reads the time as
 * floating in the server process's zone. Null for a zone neither knows.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function zoneFor(vcal: any, tzid: string, year: number): any | null {
  const own = vcal.getTimeZoneByID(tzid);
  if (own) return own;
  const text = vtimezoneFromIntl(tzid, year - 1);
  if (!text) return null;
  const vtz = new ICAL.Component(ICAL.parse(`BEGIN:VCALENDAR\r\n${text}\r\nEND:VCALENDAR`))
    .getFirstSubcomponent('vtimezone');
  vcal.addSubcomponent(vtz);
  return vcal.getTimeZoneByID(tzid);
}

/**
 * Add a VTIMEZONE for each TZID the file uses but doesn't define, where Intl knows it.
 * Call it before any date value is read: ical.js resolves a TZID when it first reads
 * the value, so a value read earlier stays floating in the server process's zone.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function addMissingTimezones(vcal: any): void {
  const earliest = new Map<string, number>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const comp of vcal.getAllSubcomponents() as any[]) {
    if (comp.name === 'vtimezone') continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const prop of comp.getAllProperties() as any[]) {
      const tzid = prop.getParameter('tzid');
      if (typeof tzid !== 'string' || !tzid) continue;
      // jCal value, "YYYY-MM-DDTHH:MM:SS", read without hydrating it.
      const year = Number(String(prop.jCal[3] ?? '').slice(0, 4)) || new Date().getUTCFullYear();
      earliest.set(tzid, Math.min(earliest.get(tzid) ?? year, year));
    }
  }
  for (const [tzid, year] of earliest) {
    if (!vcal.getTimeZoneByID(tzid)) zoneFor(vcal, tzid, year);
  }
}

/**
 * `instant` as wall time in `zone`, by the zone's own rules (its VTIMEZONE).
 *
 * This stands in for `ICAL.Time#convertToZone`, which in ical.js 2.2.1 looks up the
 * target zone's offset with the UTC time as if it were local time, and so lands an
 * hour off for a few hours around each DST change (#75, kewisch/ical.js#847). The
 * lookup (`utcOffsetOfUtcTime` in icaljs.ts) is the one upstream fixed it with
 * (kewisch/ical.js@6c3534089). Once an ical.js release has that commit, this can go
 * back to `convertToZone`; the tests in ical.dst.test.ts check both.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function instantInZone(instant: Date, zone: any): any {
  const t = ICAL.Time.fromJSDate(instant, true);
  // convertToZone only relabels a time for these, and so does this.
  if (zone === ICAL.Timezone.utcTimezone || zone === ICAL.Timezone.localTimezone) {
    t.zone = zone;
    return t;
  }
  t.adjust(0, 0, 0, utcOffsetOfUtcTime(zone, t));
  t.zone = zone;
  return t;
}

interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/**
 * An RRULE UNTIL at wall time `wall` for a series whose DTSTART is `startProp`
 * (DUE for a task without one), in the form RFC 5545 §3.3.10 requires: floating
 * when DTSTART is floating, otherwise UTC. A wall time is read in DTSTART's zone; a
 * UTC DTSTART, or a TZID nothing can resolve, has none, so `dayZone` (the user's
 * zone, where the caller has it) or else UTC.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function untilAtWall(wall: Wall, startProp: any, dayZone: string | null): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const start: any = startProp.getFirstValue();
  const tzid = startProp.getParameter('tzid');
  const local = ICAL.Timezone.localTimezone;
  if (start.zone === local && !tzid) return new ICAL.Time({ ...wall, isDate: false }, local);
  if (start.zone !== local && start.zone !== ICAL.Timezone.utcTimezone) {
    const at = new ICAL.Time({ ...wall, isDate: false }, start.zone).toJSDate() as Date;
    return ICAL.Time.fromJSDate(at, true);
  }
  const ms =
    dayZone && dayZone !== 'UTC'
      ? wallTimeToMs(wall, dayZone)
      : Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return ICAL.Time.fromJSDate(new Date(ms), true);
}

/** The last second of a day: what an end date means for a timed series (#85). */
function endOfDay(year: number, month: number, day: number): Wall {
  return { year, month, day, hour: 23, minute: 59, second: 59 };
}

/**
 * `recur` with a DATE UNTIL turned into the DATE-TIME a timed series needs (RFC
 * 5545 §3.3.10): the end of that day in the series' zone, so the occurrences on
 * the chosen last day are kept (#85). ical.js reads a DATE UNTIL on a timed
 * series as that day's midnight, which drops them. Any other `recur` is returned
 * as it is. `startProp` is DTSTART, or DUE for a task without one.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function untilForStart(recur: any, startProp: any, dayZone: string | null): any {
  const until = recur?.until;
  const start = startProp?.getFirstValue();
  if (!until?.isDate || !(start instanceof ICAL.Time) || start.isDate) return recur;
  const fixed = recur.clone();
  fixed.until = untilAtWall(endOfDay(until.year, until.month, until.day), startProp, dayZone);
  return fixed;
}

/**
 * Read a component's DATE UNTIL as the end of that day where its series is timed
 * (untilForStart). For reading only: DAVe's recurrence editor wrote such rules
 * before #85, and they lost their last day. The stored copy keeps what it has.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readUntilAsEndOfDay(comp: any, dayZone: string | null): void {
  const startProp = comp.getFirstProperty('dtstart') ?? comp.getFirstProperty('due');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const prop of comp.getAllProperties('rrule') as any[]) {
    const recur = prop.getFirstValue();
    const fixed = untilForStart(recur, startProp, dayZone);
    if (fixed !== recur) prop.setValue(fixed);
  }
}

/**
 * A DATE-TIME property for `instant`: wall time in `tzid` when given (with a
 * VTIMEZONE), floating when `floating`, otherwise UTC.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function timedProperty(vcal: any, name: string, instant: Date, tzid: string | null, floating: boolean): any {
  const prop = new ICAL.Property(name);
  prop.resetType('date-time');
  const zone = tzid ? zoneFor(vcal, tzid, instant.getUTCFullYear()) : null;
  if (zone) {
    prop.setParameter('tzid', tzid);
    prop.setValue(instantInZone(instant, zone));
  } else {
    prop.setValue(ICAL.Time.fromJSDate(instant, !floating));
  }
  return prop;
}

/** How a property writes its times: as dates, in a zone, floating, or UTC. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function timeForm(prop: any): { date: boolean; tzid: string | null; floating: boolean } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const v: any = prop?.getFirstValue();
  if (!(v instanceof ICAL.Time)) return { date: false, tzid: null, floating: false };
  const tzid: string | null = v.isDate ? null : (prop.getParameter('tzid') ?? null);
  return {
    date: v.isDate,
    tzid,
    floating: !v.isDate && !tzid && v.zone === ICAL.Timezone.localTimezone,
  };
}

/**
 * Write DTSTART or DTEND, leaving it untouched when the value is unchanged. A timed
 * value is written in `tzid` when given; with `tzid` null it keeps the property's
 * own form (its TZID, floating, or UTC), and a new one is UTC.
 */
function setEventTime(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vcal: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vevent: any,
  name: 'dtstart' | 'dtend',
  value: string,
  allDay: boolean,
  tzid: string | null,
): void {
  const existing = vevent.getFirstProperty(name);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const old: any = existing?.getFirstValue();
  const oldTime = old instanceof ICAL.Time ? old : null;

  if (allDay) {
    const day = value.substring(0, 10);
    if (oldTime?.isDate && icaltimeToDateString(oldTime) === day) return;
    vevent.removeAllProperties(name);
    const prop = new ICAL.Property(name);
    prop.resetType('date');
    prop.setValue(ICAL.Time.fromDateString(day));
    vevent.addProperty(prop);
    return;
  }

  const instant = new Date(value);
  const form = timeForm(existing);
  const target = tzid ?? form.tzid;
  if (
    oldTime &&
    !oldTime.isDate &&
    target === form.tzid &&
    (oldTime.toJSDate() as Date).getTime() === instant.getTime()
  ) {
    return;
  }
  vevent.removeAllProperties(name);
  vevent.addProperty(timedProperty(vcal, name, instant, target, !target && form.floating));
}

/** A trigger's moment as a comparable key: seconds for a duration, ms for an instant. */
function triggerKey(trigger: string): string {
  const raw = trigger.trim();
  if (isDurationTrigger(raw)) {
    try {
      return `d${ICAL.Duration.fromString(raw.replace(/^\+/, '')).toSeconds()}`;
    } catch {
      return raw;
    }
  }
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? raw : `t${ms}`;
}

/** Do two alarms fire at the same moment: same trigger and, if relative, same RELATED? */
function sameTrigger(a: AlarmJson, b: AlarmJson): boolean {
  if (triggerKey(a.trigger) !== triggerKey(b.trigger)) return false;
  return !isDurationTrigger(b.trigger) || (a.related ?? 'START') === (b.related ?? 'START');
}

/**
 * Does `sent` (from the client) describe the stored alarm `stored` unchanged? The
 * client sends an empty text for an alarm whose text was the item's title, so the
 * text follows a rename (see draftToAlarm); that matches the stored text the
 * serializer would write again.
 */
function alarmUnchanged(
  stored: AlarmJson,
  sent: AlarmJson,
  oldSummary: string,
  newSummary: string,
): boolean {
  if (stored.action !== sent.action) return false;
  if (!sameTrigger(stored, sent)) return false;
  const storedText = stored.description.trim();
  if (sent.description.trim() === storedText) return true;
  if (sent.description.trim() !== '') return false;
  const titleText = (title: string) => title.trim() || 'Reminder';
  // What serializeAlarm would write for an empty text.
  const written = sent.action === 'DISPLAY' || sent.action === 'EMAIL' ? titleText(newSummary) : '';
  return (
    storedText === written || (oldSummary === newSummary && storedText === titleText(oldSummary))
  );
}

/**
 * Write the alarm list onto a VEVENT or VTODO, keeping each stored VALARM the
 * client still sends unchanged exactly as stored: its UID, ACKNOWLEDGED, ATTACH,
 * REPEAT/DURATION and X- properties are things AlarmJson doesn't carry. An edited
 * alarm changes only what AlarmJson models on its original VALARM (editAlarm).
 * Only new alarms are built from AlarmJson, and a stored alarm the list no longer
 * has is removed. Nothing is touched when nothing changed.
 *
 * A sent alarm finds its VALARM by `key` (alarmKey). One without a key, or whose
 * key no longer matches (an older client, an API caller), can still claim a
 * stored VALARM it describes unchanged.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyAlarms(comp: any, alarms: AlarmJson[], oldSummary: string, newSummary: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const stored = (comp.getAllSubcomponents('valarm') as any[]).map((valarm) => {
    let alarm: AlarmJson | null = null;
    try {
      alarm = parseValarm(valarm);
    } catch {
      // unreadable: treated as gone, like a triggerless one
    }
    return { comp: valarm, alarm, used: false };
  });
  type Stored = (typeof stored)[number] & { alarm: AlarmJson };
  const claim = (pred: (a: AlarmJson) => boolean): Stored | undefined => {
    const hit = stored.find((s) => !s.used && s.alarm && pred(s.alarm));
    if (hit) hit.used = true;
    return hit as Stored | undefined;
  };
  const unchanged = (was: AlarmJson, sent: AlarmJson) =>
    alarmUnchanged(was, sent, oldSummary, newSummary);

  // Keys first, so an alarm matched by content can't take another alarm's VALARM.
  const matched = alarms.map((sent) => (sent.key ? claim((a) => a.key === sent.key) : undefined));
  alarms.forEach((sent, i) => {
    matched[i] ??= claim((a) => unchanged(a, sent));
  });

  let edited = false;
  matched.forEach((m, i) => {
    const sent = alarms[i]!;
    if (m && !unchanged(m.alarm, sent)) {
      editAlarm(m.comp, m.alarm, sent, newSummary);
      edited = true;
    }
  });
  const untouched =
    !edited &&
    matched.length === stored.length &&
    matched.every((m, i) => m?.comp === stored[i]!.comp);
  if (untouched) return;

  comp.removeAllSubcomponents('valarm');
  alarms.forEach((alarm, i) => {
    const m = matched[i];
    if (m) comp.addSubcomponent(m.comp);
    else serializeAlarm(comp, alarm, newSummary);
  });
}

/**
 * Edit a stored VALARM to match `sent`, changing only what AlarmJson models:
 * ACTION, TRIGGER and DESCRIPTION, each only if it changed. UID, ACKNOWLEDGED,
 * REPEAT/DURATION, RELATED-TO, X- properties and the TRIGGER's other parameters
 * stay as they were.
 */
function editAlarm(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  valarm: any,
  stored: AlarmJson,
  sent: AlarmJson,
  summary: string,
): void {
  if (stored.action !== sent.action) {
    valarm.updatePropertyWithValue('action', sent.action);
    // ATTACH is a sound on AUDIO and a document on EMAIL, and DISPLAY takes none;
    // ATTENDEE and SUMMARY are EMAIL's (RFC 5545 §3.6.6). None of it means the
    // same thing under another action.
    valarm.removeAllProperties('attach');
    if (sent.action !== 'EMAIL') {
      valarm.removeAllProperties('attendee');
      valarm.removeAllProperties('summary');
    }
  }

  if (!sameTrigger(stored, sent)) {
    const prop = valarm.getFirstProperty('trigger');
    if (prop) setTrigger(prop, sent, { implicitStart: prop.getParameter('related') == null });
    else valarm.addProperty(setTrigger(new ICAL.Property('trigger'), sent));
  }

  setTextIfChanged(valarm, 'description', alarmDescription(sent, summary));
}

/**
 * Set a text property only if its value changed. A changed value keeps the
 * property's parameters (LANGUAGE and the like), except ALTREP, which points at
 * another rendering of the old text.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function setTextIfChanged(comp: any, name: string, value: string | null): void {
  const prop = comp.getFirstProperty(name);
  if (String(prop?.getFirstValue() ?? '') === (value ?? '')) return;
  if (!prop || !value) {
    setPropText(comp, name, value);
    return;
  }
  prop.setValue(value);
  prop.removeParameter('altrep');
}

/** Write what EventJson carries onto a VEVENT, leaving everything else as it was. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyEventToVevent(vcal: any, vevent: any, event: EventJson, isMaster: boolean): void {
  if (event.uid && vevent.getFirstPropertyValue('uid') !== event.uid) {
    vevent.updatePropertyWithValue('uid', event.uid);
  }
  const oldSummary = String(vevent.getFirstPropertyValue('summary') ?? '');
  vevent.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  if (vevent.hasProperty('last-modified')) {
    vevent.updatePropertyWithValue('last-modified', ICAL.Time.fromJSDate(new Date(), true));
  }

  setTextIfChanged(vevent, 'summary', event.summary || null);
  setTextIfChanged(vevent, 'description', event.description || null);
  setTextIfChanged(vevent, 'location', event.location || null);
  setTextIfChanged(vevent, 'color', event.color || null);

  const tzid = event.allDay ? null : event.tzid;
  setEventTime(vcal, vevent, 'dtstart', event.start, event.allDay, tzid);
  const end = event.end || event.start;
  if (vevent.hasProperty('duration') && !vevent.hasProperty('dtend')) {
    // Keep a DURATION-based event that way; update the length if it changed.
    const seconds = event.allDay
      ? Math.round((Date.parse(end.substring(0, 10)) - Date.parse(event.start.substring(0, 10))) / 1000)
      : Math.round((Date.parse(end) - Date.parse(event.start)) / 1000);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const old: any = vevent.getFirstPropertyValue('duration');
    if (!old || old.toSeconds() !== seconds) {
      vevent.updatePropertyWithValue('duration', ICAL.Duration.fromSeconds(seconds));
    }
  } else {
    setEventTime(vcal, vevent, 'dtend', end, event.allDay, tzid);
  }

  if (isMaster) {
    const newRule = event.recurrenceRule?.raw ?? '';
    const oldRule = String(vevent.getFirstPropertyValue('rrule')?.toString() ?? '');
    // A rule the client can't represent arrives as null; don't take that as "remove".
    const representable = !vevent.hasProperty('rrule') || parseRRule(vevent) !== null;
    if (newRule !== oldRule && (newRule || representable)) {
      vevent.removeAllProperties('rrule');
      if (newRule) {
        const rruleProp = new ICAL.Property('rrule');
        // DTSTART is already written: an end date the form sent as a day becomes
        // the end of that day in the event's zone (#85).
        const recur = ICAL.Recur.fromString(newRule);
        rruleProp.setValue(untilForStart(recur, vevent.getFirstProperty('dtstart'), null));
        vevent.addProperty(rruleProp);
      }
    }
  }

  applyAlarms(vevent, event.alarms, oldSummary, event.summary);
}

/**
 * Serialize an EventJson to a VCALENDAR for a PUT. With `rawIcs` (the server copy),
 * the matching VEVENT is edited in place: the master, or for an event with a
 * recurrenceId the exception for that occurrence, created from the master if there
 * is none yet. Without it, a new VCALENDAR is built, with a VTIMEZONE (DST rules
 * included) for a zoned event.
 */
export function serializeIcalEvent(event: EventJson, rawIcs?: string): string {
  const vcal = (rawIcs && parseVcalendar(rawIcs)) || newVcalendar();
  const master = masterVevent(vcal);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let vevent: any;
  if (event.recurrenceId) {
    vevent = findException(vcal, event.recurrenceId);
    if (!vevent) {
      vevent = master ? exceptionFromMaster(vcal, master, event) : newVevent(vcal, event);
      if (!master) setRecurrenceId(vcal, vevent, null, event.recurrenceId, event.allDay);
    }
  } else {
    vevent = master ?? newVevent(vcal, event);
  }
  applyEventToVevent(vcal, vevent, event, !event.recurrenceId);
  return vcal.toString();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function newVevent(vcal: any, event: EventJson): any {
  const vevent = new ICAL.Component('vevent');
  vevent.addPropertyWithValue('uid', event.uid || randomUUID());
  vcal.addSubcomponent(vevent);
  return vevent;
}

/**
 * The exception VEVENT for an occurrence, matched by instant (or day). The
 * recurrenceId is a date for an all-day series and an instant otherwise, whatever
 * the edited occurrence has become.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function findException(vcal: any, recurrenceId: string): any | undefined {
  const target = DATE_ONLY.test(recurrenceId)
    ? Date.parse(recurrenceId + 'T00:00:00Z')
    : Date.parse(recurrenceId);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return vcal.getAllSubcomponents('vevent').find((v: any) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rid: any = v.getFirstPropertyValue('recurrence-id');
    if (!rid) return false;
    const ms = rid.isDate
      ? Date.parse(icaltimeToDateString(rid) + 'T00:00:00Z')
      : (rid.toJSDate() as Date).getTime();
    return ms === target;
  });
}

/**
 * Write RECURRENCE-ID (or an EXDATE value) in the same form as the master's
 * DTSTART: a DATE, wall time in its zone, floating, or UTC. Clients that match an
 * exception to its occurrence by the literal value need the forms to agree. The
 * master decides DATE vs DATE-TIME, not the occurrence: one occurrence of an
 * all-day series moved into a time slot is still identified by its date. `allDay`
 * only matters when there is no master.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function occurrenceProperty(vcal: any, master: any, name: string, occurrence: string, allDay: boolean): any {
  const seriesIsDate = master?.hasProperty('dtstart')
    ? timeForm(master.getFirstProperty('dtstart')).date
    : allDay;
  if (seriesIsDate) {
    const prop = new ICAL.Property(name);
    prop.resetType('date');
    prop.setValue(ICAL.Time.fromDateString(occurrence.substring(0, 10)));
    return prop;
  }
  const form = timeForm(master?.getFirstProperty('dtstart'));
  return timedProperty(vcal, name, new Date(occurrence), form.tzid, form.floating);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function setRecurrenceId(vcal: any, vevent: any, master: any, recurrenceId: string, allDay: boolean) {
  vevent.removeAllProperties('recurrence-id');
  vevent.addProperty(occurrenceProperty(vcal, master, 'recurrence-id', recurrenceId, allDay));
}

/**
 * A new exception VEVENT for one occurrence: a copy of the master, so it keeps the
 * master's attendees, alarms and unknown properties, without the master's
 * recurrence. The caller then applies the occurrence's edits.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function exceptionFromMaster(vcal: any, master: any, event: EventJson): any {
  const exc = new ICAL.Component(JSON.parse(JSON.stringify(master.toJSON())));
  for (const name of ['rrule', 'rdate', 'exdate', 'exrule']) exc.removeAllProperties(name);
  setRecurrenceId(vcal, exc, master, event.recurrenceId!, event.allDay);
  vcal.addSubcomponent(exc);
  return exc;
}

// ── ICS mutation helpers (for recurring instance operations) ─────────────────

/**
 * Edit one occurrence of a recurring event (scope="this"): update its exception
 * VEVENT, or add one built from the master. Used for scope="this" edits.
 */
export function injectException(rawIcs: string, exception: EventJson): string {
  if (!exception.recurrenceId || !parseVcalendar(rawIcs)) return rawIcs;
  return serializeIcalEvent({ ...exception, recurrenceRule: null }, rawIcs);
}

/**
 * Add an EXDATE to the master VEVENT, excluding the given occurrence, in the same
 * form as the master's DTSTART. Used for scope="this" deletes.
 */
export function addExdate(rawIcs: string, occurrenceIso: string, allDay: boolean): string {
  const vcal = parseVcalendar(rawIcs);
  const master = vcal && masterVevent(vcal);
  if (!master) return rawIcs;
  master.addProperty(occurrenceProperty(vcal, master, 'exdate', occurrenceIso, allDay));
  return vcal.toString();
}

/**
 * Set UNTIL on the master RRULE to end the series before the given occurrence.
 * Used for scope="following" edits and deletes.
 * beforeIso is the original start (RECURRENCE-ID) of the first occurrence to be
 * cut, not where an edit moved it. The series' own DTSTART decides DATE vs
 * DATE-TIME; `allDay` only matters when there is none.
 *
 * ical.js's getFirstValue() returns a decoded copy, not a mutable reference, so
 * we cannot simply assign to rruleVal.until. Instead we manipulate the RRULE as
 * a string and replace the property with ICAL.Recur.fromString().
 */
export function truncateRrule(rawIcs: string, beforeIso: string, allDay: boolean): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let jcal: any;
  try { jcal = ICAL.parse(rawIcs); } catch { return rawIcs; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const comp = new ICAL.Component(jcal) as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const master: any = comp.getAllSubcomponents('vevent').find((v: any) => !v.hasProperty('recurrence-id'));
  if (!master) return rawIcs;

  const rruleProp = master.getFirstProperty('rrule');
  if (!rruleProp) return rawIcs;

  // Get the RRULE as a string (ICAL.Recur.toString() returns the rule text).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rruleVal: any = rruleProp.getFirstValue();
  const rawRrule: string = String(rruleVal?.toString?.() ?? '');
  if (!rawRrule) return rawIcs;

  // UNTIL must have DTSTART's value type (RFC 5545 §3.3.10), even when the edit
  // that splits an all-day series made the occurrence timed, or the reverse.
  const seriesAllDay: boolean = master.getFirstPropertyValue('dtstart')?.isDate ?? allDay;
  const cutDay = beforeIso.substring(0, 10);

  // Build the UNTIL value string (RFC 5545 §3.3.10).
  let untilStr: string;
  if (seriesAllDay) {
    const d = new Date(cutDay + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    untilStr = d.toISOString().substring(0, 10).replace(/-/g, ''); // YYYYMMDD
  } else {
    const d = new Date(new Date(beforeIso).getTime() - 1000); // 1 s before
    untilStr = [
      d.getUTCFullYear(),
      String(d.getUTCMonth() + 1).padStart(2, '0'),
      String(d.getUTCDate()).padStart(2, '0'),
      'T',
      String(d.getUTCHours()).padStart(2, '0'),
      String(d.getUTCMinutes()).padStart(2, '0'),
      String(d.getUTCSeconds()).padStart(2, '0'),
      'Z',
    ].join('');
  }

  // Strip any existing UNTIL/COUNT, append the new UNTIL.
  const newRrule = rawRrule
    .replace(/;?UNTIL=[^;]*/gi, '')
    .replace(/;?COUNT=\d+/gi, '')
    + `;UNTIL=${untilStr}`;

  // Replace the property (creates a fresh ICAL.Recur from the string).
  master.removeProperty('rrule');
  const newProp = new ICAL.Property('rrule');
  newProp.setValue(ICAL.Recur.fromString(newRrule));
  master.addProperty(newProp);

  // Drop exception VEVENTs, RDATEs and EXDATEs at or after the cut point: they
  // belong to the series that continues from there.
  const cutTime = seriesAllDay ? Date.parse(cutDay + 'T00:00:00Z') : new Date(beforeIso).getTime();
  dropOccurrenceDates(master, (ms) => ms >= cutTime);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const exceptions: any[] = comp.getAllSubcomponents('vevent').filter((v: any) => v.hasProperty('recurrence-id'));
  for (const exc of exceptions) {
    const rid = exc.getFirstPropertyValue('recurrence-id');
    if (rid && occurrenceMs(rid) >= cutTime) comp.removeSubcomponent(exc);
  }

  return comp.toString();
}

/**
 * Replace the master VEVENT's fields with eventData, in place (scope="all" edits).
 * Exception VEVENTs, EXDATEs, RDATEs, VTIMEZONEs and unknown properties are kept;
 * exceptions are cleared only if the RRULE changed, since they may no longer
 * correspond to valid occurrences.
 *
 * IMPORTANT: `event` carries times from whichever occurrence the user clicked,
 * not from the master. Replacing DTSTART with the occurrence's date would
 * silently delete all earlier occurrences, so the new DTSTART is the master's
 * original start shifted by the user's edit: `event.recurrenceId` holds the
 * clicked occurrence's original start, so (start − recurrenceId) is exactly
 * the time/date change the user made (zero when only other fields changed).
 * Duration changes are carried over via DTEND = new DTSTART + (end − start).
 * When the series moves, its EXDATEs and exceptions' RECURRENCE-IDs move with
 * it, so deleted and edited occurrences still line up with the new times.
 */
export function updateMasterVevent(rawIcs: string, event: EventJson): string {
  const vcal = parseVcalendar(rawIcs);
  const master = vcal && masterVevent(vcal);
  if (!master) return serializeIcalEvent({ ...event, recurrenceId: null });

  const oldRruleStr = String(master.getFirstPropertyValue('rrule')?.toString() ?? '');
  const rruleChanged = oldRruleStr !== (event.recurrenceRule?.raw ?? '');

  // ── Anchor start/end to the master's original DTSTART ────────────────────
  let anchoredEvent: EventJson = { ...event, recurrenceId: null };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const origStart: any = master.getFirstPropertyValue('dtstart');
  if (origStart) {
    if (event.allDay) {
      const origDateStr = icaltimeToDateString(origStart);
      const durationDays = Math.round(
        (new Date(event.end + 'T00:00:00Z').getTime() -
          new Date(event.start + 'T00:00:00Z').getTime()) / 86_400_000,
      );
      // Shift the original date by the user's edit (occurrence date → new date). A
      // timed series' occurrence is on its day in the series' zone (#84).
      const deltaDays = event.recurrenceId
        ? daysBetween(occurrenceDay(event.recurrenceId, origStart), event.start.substring(0, 10))
        : 0;
      const startD = new Date(origDateStr + 'T00:00:00Z');
      startD.setUTCDate(startD.getUTCDate() + deltaDays);
      const endD = new Date(startD);
      endD.setUTCDate(endD.getUTCDate() + durationDays);
      anchoredEvent = {
        ...anchoredEvent,
        start: startD.toISOString().substring(0, 10),
        end: endD.toISOString().substring(0, 10),
      };
    } else if (origStart.isDate) {
      // All-day made timed (#84): the original first day, moved by the days the
      // user moved the occurrence, at the time they chose, in the zone they chose.
      // Not through origStart.toJSDate(), which reads a DATE in the process zone.
      const zone = event.tzid ?? 'UTC';
      const startMs = Date.parse(event.start);
      const at = wallTime(startMs, zone);
      const newDay = dayString(at);
      const deltaDays = event.recurrenceId
        ? daysBetween(event.recurrenceId.substring(0, 10), newDay)
        : 0;
      const [year, month, day] = addDays(icaltimeToDateString(origStart), deltaDays)
        .split('-')
        .map(Number) as [number, number, number];
      const newStartMs = wallTimeToMs({ ...at, year, month, day }, zone);
      const durationMs = Date.parse(event.end) - startMs;
      anchoredEvent = {
        ...anchoredEvent,
        start: new Date(newStartMs).toISOString(),
        end: new Date(newStartMs + durationMs).toISOString(),
      };
    } else {
      // Shift the original instant by the user's edit; carry over duration (in ms).
      const origStartMs: number = origStart.toJSDate().getTime();
      const deltaMs = event.recurrenceId
        ? new Date(event.start).getTime() - new Date(event.recurrenceId).getTime()
        : 0;
      const durationMs = new Date(event.end).getTime() - new Date(event.start).getTime();
      const newStartMs = origStartMs + deltaMs;
      anchoredEvent = {
        ...anchoredEvent,
        start: new Date(newStartMs).toISOString(),
        end: new Date(newStartMs + durationMs).toISOString(),
      };
    }
  }

  if (rruleChanged) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const v of vcal.getAllSubcomponents('vevent') as any[]) {
      if (v !== master) vcal.removeSubcomponent(v);
    }
  }

  applyEventToVevent(vcal, master, anchoredEvent, true);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const newStartProp: any = master.getFirstProperty('dtstart');
  const newStart = newStartProp?.getFirstValue();
  if (!rruleChanged && origStart instanceof ICAL.Time && newStart instanceof ICAL.Time) {
    if (origStart.isDate === newStart.isDate) {
      rebaseOccurrenceRefs(vcal, master, origStart, newStartProp);
    } else {
      convertOccurrenceRefs(vcal, master, origStart, newStartProp);
    }
  }

  return vcal.toString();
}

/**
 * Keep EXDATEs and exception RECURRENCE-IDs pointing at their occurrences, and move
 * RDATEs with the series, after an "edit all" moved it from `origStart` to the
 * DTSTART `newStartProp`.
 *
 * An RRULE is expanded in wall time, in DTSTART's zone, so an occurrence's place
 * in the series is its wall time there. Each reference is read as wall time in the
 * original DTSTART's zone, moved by the change in DTSTART's wall time, and written
 * in the new DTSTART's form: its TZID, UTC or floating (#81). A time change within
 * one zone just shifts the wall time; a zone change that keeps 10:00 moves nothing
 * on the clock but rewrites every reference in the new zone, where it would
 * otherwise still name 10:00 in the old one.
 */
function rebaseOccurrenceRefs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vcal: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  master: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  origStart: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  newStartProp: any,
): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const newStart: any = newStartProp.getFirstValue();
  const shift = wallSeconds(newStart) - wallSeconds(origStart);
  const sameForm = newStart.isDate || zoneKey(newStart) === zoneKey(origStart);
  if (shift === 0 && sameForm) return;
  const newTzid: string | null = newStart.isDate
    ? null
    : (newStartProp.getParameter('tzid') ?? null);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rebase = (t: any): any => {
    // A reference of the other value type can't name an occurrence (RFC 5545
    // §3.8.4.4): leave it as it is.
    if (!(t instanceof ICAL.Time) || t.isDate !== origStart.isDate) return t;
    const wall = t.isDate || zoneKey(t) === zoneKey(origStart) ? t : wallIn(t, origStart.zone);
    const moved = new ICAL.Time(
      {
        year: wall.year,
        month: wall.month,
        day: wall.day,
        hour: wall.hour,
        minute: wall.minute,
        second: wall.second,
        isDate: wall.isDate,
      },
      newStart.isDate ? undefined : newStart.zone,
    );
    if (moved.isDate) moved.adjust(Math.round(shift / 86_400), 0, 0, 0);
    else moved.adjust(0, 0, 0, shift);
    return moved;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rewrite = (prop: any, values: any[]) => {
    if (!newStart.isDate && (prop.getParameter('tzid') ?? null) !== newTzid) {
      if (newTzid) prop.setParameter('tzid', newTzid);
      else prop.removeParameter('tzid');
    }
    // RECURRENCE-ID takes one value, and ical.js refuses setValues on it.
    if (prop.isMultiValue) prop.setValues(values);
    else prop.setValue(values[0]);
  };

  // An RDATE is an extra occurrence of the series, so it moves with it like the
  // rest; a PERIOD moves its start, and its end if it has one.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const movable = (v: any): boolean =>
    v instanceof ICAL.Period
      ? !origStart.isDate
      : v instanceof ICAL.Time && v.isDate === origStart.isDate;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const move = (v: any): any =>
    v instanceof ICAL.Period
      ? new ICAL.Period({
          start: rebase(v.start),
          ...(v.end ? { end: rebase(v.end) } : { duration: v.duration }),
        })
      : rebase(v);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dateLists: any[] = [
    ...master.getAllProperties('exdate'),
    ...master.getAllProperties('rdate'),
  ];
  for (const prop of dateLists) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const values: any[] = prop.getValues();
    // A property holds values of one form; if any can't be moved, none is.
    if (!values.every(movable)) continue;
    rewrite(prop, values.map(move));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const v of vcal.getAllSubcomponents('vevent') as any[]) {
    const prop = v.getFirstProperty('recurrence-id');
    const rid = prop?.getFirstValue();
    if (!(rid instanceof ICAL.Time) || rid.isDate !== origStart.isDate) continue;
    rewrite(prop, [rebase(rid)]);
  }

  // UNTIL moves too, or a series moved later loses its last occurrence (#85). An
  // end date at the end of a day (what DAVe writes) stays the end of its day,
  // moved by the days DTSTART moved; any other moves by the whole change.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const prop of master.getAllProperties('rrule') as any[]) {
    const recur = prop.getFirstValue();
    const until = recur?.until;
    if (!(until instanceof ICAL.Time)) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let moved: any;
    if (origStart.isDate) {
      if (!until.isDate) continue; // not of DTSTART's type (RFC 5545 §3.3.10): leave it
      moved = rebase(until);
    } else {
      // A DATE UNTIL here predates #85; it meant through the end of that day.
      const wall = until.isDate
        ? new ICAL.Time({ ...endOfDay(until.year, until.month, until.day), isDate: false })
        : zoneKey(until) === zoneKey(origStart)
          ? until.clone()
          : wallIn(until, origStart.zone);
      const atEndOfDay = wall.hour === 23 && wall.minute === 59 && wall.second === 59;
      const step = new ICAL.Time({ ...fields(wall), isDate: false });
      if (atEndOfDay) {
        const days = (wallSeconds(dayOf(newStart)) - wallSeconds(dayOf(origStart))) / 86_400;
        step.adjust(Math.round(days), 0, 0, 0);
      } else {
        step.adjust(0, 0, 0, shift);
      }
      moved = untilAtWall(fields(step), newStartProp, null);
    }
    const next = recur.clone();
    next.until = moved;
    prop.setValue(next);
  }
}

/**
 * Keep a series' references to its occurrences after an "edit all" switched it
 * between all-day and timed (#84). EXDATE, RDATE, RECURRENCE-ID and UNTIL must
 * have DTSTART's value type (RFC 5545 §3.3.10, §3.8.4.4), or they no longer name
 * an occurrence: deleted ones come back, edited ones are lost and the last day is
 * cut. Each is taken to its day (a timed one in the original DTSTART's zone),
 * moved by the days DTSTART moved, and written in the new type: a DATE, or that
 * day at the series' new time of day in its zone. A timed UNTIL is the end of its
 * day (#85). The edited occurrences keep their own times: the user's edits.
 */
function convertOccurrenceRefs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vcal: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  master: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  origStart: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  newStartProp: any,
): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const newStart: any = newStartProp.getFirstValue();
  const newTzid: string | null = newStart.isDate
    ? null
    : (newStartProp.getParameter('tzid') ?? null);
  const days = Math.round(
    (wallSeconds(dayOf(newStart)) - wallSeconds(dayOf(origStart))) / 86_400,
  );

  /** The day `t` names in the series as it was, moved with the series, as a DATE. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const movedDay = (t: any): any => {
    const wall = t.isDate || zoneKey(t) === zoneKey(origStart) ? t : wallIn(t, origStart.zone);
    const day = dayOf(wall);
    day.adjust(days, 0, 0, 0);
    return day;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const convert = (t: any): any => {
    const day = movedDay(t);
    if (newStart.isDate) return day;
    const { hour, minute, second } = newStart;
    return new ICAL.Time({ ...fields(day), hour, minute, second, isDate: false }, newStart.zone);
  };
  // A reference already of the new type was never one of the old series'
  // occurrences (RFC 5545 §3.8.4.4): it is left as it is. A PERIOD RDATE of a timed
  // series becomes its start's day.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const convertible = (v: any): boolean =>
    v instanceof ICAL.Period
      ? !origStart.isDate
      : v instanceof ICAL.Time && v.isDate === origStart.isDate;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rewrite = (prop: any, values: any[]) => {
    prop.resetType(newStart.isDate ? 'date' : 'date-time');
    if (newTzid) prop.setParameter('tzid', newTzid);
    else prop.removeParameter('tzid');
    // RECURRENCE-ID takes one value, and ical.js refuses setValues on it.
    if (prop.isMultiValue) prop.setValues(values);
    else prop.setValue(values[0]);
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dateLists: any[] = [
    ...master.getAllProperties('exdate'),
    ...master.getAllProperties('rdate'),
  ];
  for (const prop of dateLists) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const values: any[] = prop.getValues();
    if (!values.every(convertible)) continue;
    rewrite(
      prop,
      values.map((v) => convert(v instanceof ICAL.Period ? v.start : v)),
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const v of vcal.getAllSubcomponents('vevent') as any[]) {
    const prop = v.getFirstProperty('recurrence-id');
    const rid = prop?.getFirstValue();
    if (!(rid instanceof ICAL.Time) || rid.isDate !== origStart.isDate) continue;
    rewrite(prop, [convert(rid)]);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const prop of master.getAllProperties('rrule') as any[]) {
    const recur = prop.getFirstValue();
    const until = recur?.until;
    if (!(until instanceof ICAL.Time)) continue;
    const day = movedDay(until);
    const next = recur.clone();
    next.until = newStart.isDate
      ? day
      : untilAtWall(endOfDay(day.year, day.month, day.day), newStartProp, null);
    prop.setValue(next);
  }
}

/** The day ('YYYY-MM-DD') of a wall time. */
function dayString(w: { year: number; month: number; day: number }): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
}

/** Whole days from one 'YYYY-MM-DD' to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The day ('YYYY-MM-DD') an occurrence reference from the client names in a series
 * starting `seriesStart`: a date as it is, an instant on its day in the series'
 * zone (its wall date in UTC is a different day for an evening in the Americas).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function occurrenceDay(ref: string, seriesStart: any): string {
  if (DATE_ONLY.test(ref) || seriesStart.isDate) return ref.substring(0, 10);
  const at = ICAL.Time.fromJSDate(new Date(ref), true);
  const wall = zoneKey(seriesStart) === 'Z' ? at : wallIn(at, seriesStart.zone);
  return icaltimeToDateString(wall);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fields(t: any): Wall {
  const { year, month, day, hour, minute, second } = t;
  return { year, month, day, hour, minute, second };
}

/** The day a time falls on, by its wall clock, as a DATE. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function dayOf(t: any): any {
  return new ICAL.Time({ year: t.year, month: t.month, day: t.day, isDate: true });
}

/** A time's wall-clock fields as seconds, zone ignored, so two compare as clocks. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function wallSeconds(t: any): number {
  const h = t.isDate ? 0 : t.hour;
  const m = t.isDate ? 0 : t.minute;
  const sec = t.isDate ? 0 : t.second;
  return Date.UTC(t.year, t.month - 1, t.day, h, m, sec) / 1000;
}

/** Which zone a DATE-TIME is in, as a comparable key: UTC, floating or a TZID. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function zoneKey(t: any): string {
  if (t.zone === ICAL.Timezone.utcTimezone) return 'Z';
  if (!t.zone || t.zone === ICAL.Timezone.localTimezone) return 'floating';
  return `tz:${t.zone.tzid}`;
}

/**
 * The instant `t` names, as wall time in `zone`: a VTIMEZONE's zone, UTC, or
 * floating (ical.js reads floating in the process zone, so it compares there).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function wallIn(t: any, zone: any): any {
  const instant = t.toJSDate() as Date;
  if (zone === ICAL.Timezone.utcTimezone) return ICAL.Time.fromJSDate(instant, true);
  if (!zone || zone === ICAL.Timezone.localTimezone) return ICAL.Time.fromJSDate(instant, false);
  return instantInZone(instant, zone);
}

/**
 * The new series a "this and following" edit starts: the original series split at
 * the occurrence `event.recurrenceId` names, with `event`'s edits applied and
 * `event.uid` as its UID. `event.recurrenceId` must be that occurrence's original
 * start, as truncateRrule is given; `event.start` is where the edit put it.
 *
 * It is built as an "edit all" (updateMasterVevent) of the series rebased onto that
 * occurrence, so the occurrences after the split behave exactly as they would in an
 * "edit all": EXDATEs and edited occurrences move with a time change, in the
 * series' own zone, and the edited occurrences go if the rule changes. The ones
 * before the split stay with the original series. A COUNT is lowered by the
 * occurrences that stayed behind, so the two series together keep the original
 * number. The returned event carries that rule. Undefined when unparseable.
 */
export function continuationIcs(
  rawIcs: string,
  event: EventJson,
): { ics: string; event: EventJson } | undefined {
  const vcal = parseVcalendar(rawIcs);
  const master = vcal && masterVevent(vcal);
  const at = event.recurrenceId;
  if (!master || !at) return undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const origStart: any = master.getFirstPropertyValue('dtstart');
  const cut =
    origStart?.isDate || DATE_ONLY.test(at)
      ? Date.parse(at.substring(0, 10) + 'T00:00:00Z')
      : Date.parse(at);

  // The split occurrence itself becomes the new DTSTART, carrying the edit: an
  // exception or RDATE for it would only duplicate or override that.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const v of vcal.getAllSubcomponents('vevent') as any[]) {
    if (v === master) continue;
    const rid = v.getFirstPropertyValue('recurrence-id');
    if (!rid || occurrenceMs(rid) <= cut) vcal.removeSubcomponent(v);
    else v.updatePropertyWithValue('uid', event.uid);
  }
  dropOccurrenceDates(master, (ms) => ms <= cut);

  // COUNT counts from DTSTART (RFC 5545 §3.3.10), whatever EXDATE removes later.
  let rule = event.recurrenceRule;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recur: any = master.getFirstPropertyValue('rrule');
  if (rule && recur?.count && origStart && rule.raw === recur.toString()) {
    const it = recur.iterator(origStart);
    let before = 0;
    for (let t = it.next(); t && occurrenceMs(t) < cut; t = it.next()) before++;
    const left = recur.clone();
    left.count = Math.max(1, recur.count - before);
    master.updatePropertyWithValue('rrule', left);
    rule = { ...rule, count: left.count, raw: left.toString() };
  }

  // Start the series at the split occurrence, in its own form, so updateMasterVevent
  // measures the edit from there.
  const dtstart = occurrenceProperty(vcal, master, 'dtstart', at, event.allDay);
  master.removeAllProperties('dtstart');
  master.addProperty(dtstart);

  const next: EventJson = { ...event, recurrenceRule: rule };
  return {
    ics: updateMasterVevent(vcal.toString(), next),
    event: { ...next, recurrenceId: null },
  };
}

/** An occurrence reference as epoch ms: a DATE at UTC midnight, else its instant. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function occurrenceMs(t: any): number {
  return t.isDate
    ? Date.parse(icaltimeToDateString(t) + 'T00:00:00Z')
    : (t.toJSDate() as Date).getTime();
}

/** Remove EXDATE/RDATE values for which `drop(ms)` holds (DATE values at UTC midnight). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function dropOccurrenceDates(vevent: any, drop: (ms: number) => boolean): void {
  for (const name of ['exdate', 'rdate']) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const prop of vevent.getAllProperties(name) as any[]) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const keep = prop.getValues().filter((t: any) => {
        if (!(t instanceof ICAL.Time)) return true; // RDATE;VALUE=PERIOD: leave alone
        return !drop(occurrenceMs(t));
      });
      if (keep.length === 0) vevent.removeProperty(prop);
      else if (keep.length !== prop.getValues().length) prop.setValues(keep);
    }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializeAlarm(comp: any, alarm: AlarmJson, summary: string): void {
  const valarm = new ICAL.Component('valarm');
  valarm.addPropertyWithValue('action', alarm.action);
  valarm.addProperty(setTrigger(new ICAL.Property('trigger'), alarm));
  const description = alarmDescription(alarm, summary);
  if (description) valarm.addPropertyWithValue('description', description);
  comp.addSubcomponent(valarm);
}

/** Is this trigger an ISO 8601 duration (relative) rather than an instant? */
function isDurationTrigger(trigger: string): boolean {
  return /^[+-]?P/.test(trigger.trim());
}

/**
 * Set a TRIGGER property to an AlarmJson trigger, and return it. Parameters that
 * describe the old value (VALUE, RELATED, TZID) are reset; any others stay.
 * `implicitStart` leaves RELATED out for a start-relative trigger, for a stored
 * one that never had it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function setTrigger(prop: any, alarm: AlarmJson, opts: { implicitStart?: boolean } = {}): any {
  const raw = alarm.trigger.trim();

  if (isDurationTrigger(raw)) {
    // ISO 8601 duration (relative trigger). RELATED defaults to START (RFC 5545
    // §3.2.14), but an alarm read with RELATED=END must keep it: dropping it
    // moves the alarm by the item's length.
    const dur = ICAL.Duration.fromString(raw.replace(/^\+/, ''));
    prop.removeParameter('tzid');
    prop.resetType('duration');
    if (alarm.related === 'END') prop.setParameter('related', 'END');
    else if (opts.implicitStart) prop.removeParameter('related');
    else prop.setParameter('related', 'START');
    prop.setValue(dur);
    return prop;
  }

  // Absolute trigger: must be a UTC DATE-TIME (RFC 5545 §3.8.6.3). Accept an ISO
  // instant or the iCalendar basic form (20260715T130000Z) so a value that
  // reached the client in either shape saves; never write an unparseable one.
  const at = new Date(
    raw.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'),
  );
  if (Number.isNaN(at.getTime())) {
    // statusCode 400: the routes answer "Invalid request" rather than blaming
    // the DAV server for a value the client sent.
    throw Object.assign(new Error('Invalid alarm trigger'), { statusCode: 400 });
  }
  prop.removeParameter('tzid');
  prop.removeParameter('related');
  prop.resetType('date-time');
  prop.setValue(ICAL.Time.fromJSDate(at, true));
  return prop;
}

/**
 * The DESCRIPTION an alarm is written with, or null for none. DISPLAY and EMAIL
 * require one (RFC 5545 §3.6.6), so an empty text becomes the item's title;
 * AUDIO and NONE don't, so they only carry one they were read with.
 */
function alarmDescription(alarm: AlarmJson, summary: string): string | null {
  if (alarm.action === 'DISPLAY' || alarm.action === 'EMAIL') {
    return alarm.description || summary || 'Reminder';
  }
  return alarm.description || null;
}

/**
 * The last day an RRULE UNTIL allows, as YYYY-MM-DD: its date, read in the zone of
 * the series' DTSTART (`startProp`). A UTC UNTIL at the end of a day in that zone
 * (#85) is the next day in UTC; in the zone it is the day the user chose. Floating
 * is its own wall time; a series in UTC, or a TZID nothing resolves, reads in UTC.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function untilDay(until: any, startProp: any): string {
  if (until.isDate || until.zone !== ICAL.Timezone.utcTimezone) return icaltimeToDateString(until);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const zone: any = startProp?.getFirstValue()?.zone;
  const resolved =
    zone instanceof ICAL.Timezone &&
    zone !== ICAL.Timezone.utcTimezone &&
    zone !== ICAL.Timezone.localTimezone;
  const at = until.toJSDate() as Date;
  return resolved ? icaltimeToDateString(instantInZone(at, zone)) : at.toISOString().slice(0, 10);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseRRule(vevent: any): RecurrenceRule | null {
  const rruleProp = vevent.getFirstProperty('rrule');
  if (!rruleProp) return null;

  try {
    const rruleVal = rruleProp.getFirstValue();
    const raw: string = String(rruleVal?.toString?.() ?? '');
    const freq = String(rruleVal?.freq ?? '').toUpperCase();

    if (!(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const).includes(freq as RecurrenceRule['freq'])) {
      return null;
    }

    const until = rruleVal?.until;
    const untilStr: string | undefined =
      until instanceof ICAL.Time ? untilDay(until, vevent.getFirstProperty('dtstart')) : undefined;

    const parts = rruleVal?.parts ?? {};
    const byDay: string[] | undefined = Array.isArray(parts['BYDAY']) ? parts['BYDAY'] : undefined;
    const byMonthDay: number[] | undefined = Array.isArray(parts['BYMONTHDAY'])
      ? (parts['BYMONTHDAY'] as unknown[]).map(Number)
      : undefined;
    const byMonth: number[] | undefined = Array.isArray(parts['BYMONTH'])
      ? (parts['BYMONTH'] as unknown[]).map(Number)
      : undefined;

    return {
      freq: freq as RecurrenceRule['freq'],
      interval: typeof rruleVal?.interval === 'number' && rruleVal.interval > 1
        ? rruleVal.interval
        : undefined,
      count: typeof rruleVal?.count === 'number' ? rruleVal.count : undefined,
      until: untilStr,
      byDay,
      byMonthDay,
      byMonth,
      raw,
    };
  } catch {
    return null;
  }
}

// ── Task helpers ──────────────────────────────────────────────────────────────

/**
 * Enforce the three-property coherence rule for task completion (spec §5.6):
 * STATUS=COMPLETED ↔ PERCENT-COMPLETE=100 ↔ COMPLETED timestamp.
 * STATUS=CANCELLED clears COMPLETED but leaves PERCENT-COMPLETE alone.
 * Setting PERCENT-COMPLETE=100 on an otherwise non-complete task triggers completion.
 */
export function applyCompletion(data: TaskJson): TaskJson {
  const result = { ...data };

  // Percent-complete=100 implies completion regardless of status field.
  if (result.percentComplete === 100 && result.status !== 'CANCELLED') {
    result.status = 'COMPLETED';
  }

  if (result.status === 'COMPLETED') {
    result.percentComplete = 100;
    if (!result.completed) result.completed = new Date().toISOString();
  } else if (result.status === 'CANCELLED') {
    result.completed = null;
    // percent-complete left as-is per spec
  } else {
    // Any active status — clear completed timestamp and percent if they signal completion.
    if (result.percentComplete === 100) result.percentComplete = 0;
    result.completed = null;
  }

  return result;
}

/**
 * Parse a raw VTODO ICS string into a partial TaskJson plus its UID.
 * Used by the archive search to build ArchivedTask objects from raw ICS
 * without going through the SQLite cache.
 * The caller is responsible for setting collectionUrl on the returned data.
 */
export function parseVTodoToTaskJson(rawIcs: string): { uid: string; data: TaskJson } | null {
  if (!rawIcs?.trim()) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vcal = new ICAL.Component(ICAL.parse(rawIcs) as any) as any;
    addMissingTimezones(vcal);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vtodo: any = vcal.getFirstSubcomponent('vtodo');
    if (!vtodo) return null;

    const uid = vtodo.getFirstPropertyValue('uid') as string | null;
    if (!uid) return null;

    function dateValToIso(propName: string): string | null {
      const prop = vtodo.getFirstProperty(propName);
      if (!prop) return null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const val: any = prop.getFirstValue();
      if (!val) return null;
      if (val.isDate) {
        const y = String(val.year as number).padStart(4, '0');
        const mo = String(val.month as number).padStart(2, '0');
        const d = String(val.day as number).padStart(2, '0');
        return `${y}-${mo}-${d}`;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (val as any).toJSDate?.()?.toISOString() ?? null;
    }

    const categories: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const cp of vtodo.getAllProperties('categories') as any[]) {
      const vals = cp.getValues?.();
      if (Array.isArray(vals)) {
        for (const v of vals) {
          if (typeof v === 'string' && v.trim()) categories.push(v.trim());
        }
      }
    }

    const priority = vtodo.getFirstPropertyValue('priority') as number | null;
    const percentComplete = vtodo.getFirstPropertyValue('percent-complete') as number | null;

    const data: TaskJson = {
      uid,
      summary: String(vtodo.getFirstPropertyValue('summary') ?? ''),
      description: String(vtodo.getFirstPropertyValue('description') ?? ''),
      status: vtodo.getFirstPropertyValue('status') as string | null,
      priority: typeof priority === 'number' ? priority : null,
      dtstart: dateValToIso('dtstart'),
      due: dateValToIso('due'),
      completed: dateValToIso('completed'),
      percentComplete: typeof percentComplete === 'number' ? percentComplete : null,
      lastModified: dateValToIso('last-modified'),
      categories,
      relations: [],
      collectionUrl: '',  // set by caller
      alarms: [],
      rrule: null,
    };

    return { uid, data };
  } catch {
    return null;
  }
}

/**
 * Return a copy of a VTODO ICS with STATUS reset to NEEDS-ACTION,
 * PERCENT-COMPLETE set to 0, and the COMPLETED property removed.
 * Used when restoring an archived completed task to editable state.
 */
export function resetTaskToNeedsAction(rawIcs: string): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vcal = new ICAL.Component(ICAL.parse(rawIcs) as any) as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vtodo: any = vcal.getFirstSubcomponent('vtodo');
  if (!vtodo) throw new Error('No VTODO component in ICS');

  vtodo.updatePropertyWithValue('status', 'NEEDS-ACTION');
  vtodo.updatePropertyWithValue('percent-complete', 0);
  vtodo.removeProperty('completed');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const now: any = ICAL.Time.now();
  vtodo.updatePropertyWithValue('last-modified', now);
  vtodo.updatePropertyWithValue('dtstamp', now);

  return vcal.toString() as string;
}

/** The moment a task is completed, and the user's zone, which says what day it is. */
export interface CompletionMoment {
  at: number;
  timeZone: string;
}

/**
 * Compute the next occurrence of a recurring VTODO after its current DTSTART.
 *
 * Returns { nextDtstart, nextDue } where nextDue preserves the original
 * DTSTART→DUE duration. Returns null when no further occurrences exist
 * (COUNT exhausted or UNTIL passed).
 *
 * When the VTODO has no DTSTART (DUE-only), DUE is used as the expansion
 * anchor and nextDtstart is null in the return value. With neither, a completion
 * anchors it on the day it is completed, so the next occurrence still comes.
 *
 * completion (optional): when the task is being completed. The result is then
 * also the first occurrence that has not started by that moment, so completing
 * an overdue task skips every occurrence it has missed. A completion covers the
 * occurrence in progress: a date-only occurrence starts at midnight in the
 * user's zone, so completing on its day covers it, while a timed one later
 * today has not started and comes next. A floating time is read in that zone.
 */
export function computeNextOccurrence(
  rawIcs: string,
  currentDtstart: string | null,
  currentDue: string | null,
  completion?: CompletionMoment | null,
): { nextDtstart: string | null; nextDue: string | null } | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let vtodo: any;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vcal = new ICAL.Component(ICAL.parse(rawIcs) as any);
    addMissingTimezones(vcal);
    vtodo = vcal.getFirstSubcomponent('vtodo');
  } catch {
    return null;
  }
  if (!vtodo) return null;

  const rruleProp = vtodo.getFirstProperty('rrule');
  if (!rruleProp) return null;

  // Prefer DTSTART from the parsed ICS; fall back to the TaskJson value (handles
  // tasks created without an explicit DTSTART in the ICS).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let anchorTime: any = vtodo.getFirstPropertyValue('dtstart');
  if (!anchorTime && currentDtstart) {
    anchorTime = apiValueToTime(currentDtstart, null);
  }
  const usingDue = !anchorTime;

  if (usingDue) {
    // A task with neither date is anchored on the day it is completed, in the
    // user's zone: the day the task list shows such a task as due.
    const due = currentDue ?? (completion ? dateInZone(completion.at, completion.timeZone) : null);
    if (!due) return null;
    // Anchor on DUE in its own zone, not as a UTC instant: a daily 09:00 Chicago
    // task must stay at 09:00 local across a DST change, not drift by an hour.
    anchorTime = apiValueToTime(due, vtodo.getFirstPropertyValue('due'));
  }

  // Build an expansion component. For DUE-only tasks, create a minimal one
  // with an injected DTSTART so RecurExpansion has an anchor.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let expansionComp: any = vtodo;
  if (usingDue) {
    expansionComp = new ICAL.Component('vtodo');
    const dp = new ICAL.Property('dtstart');
    dp.resetType(anchorTime.isDate ? 'date' : 'date-time');
    dp.setValue(anchorTime);
    expansionComp.addProperty(dp);
    const newRruleProp = new ICAL.Property('rrule');
    newRruleProp.setValue(rruleProp.getFirstValue());
    expansionComp.addProperty(newRruleProp);
  }

  // A DATE UNTIL on a timed task means through that day, in the user's zone for a
  // task in UTC (#85). expansionComp is this function's own parsed copy.
  readUntilAsEndOfDay(expansionComp, completion?.timeZone ?? null);
  const expansion = new ICAL.RecurExpansion({
    component: expansionComp,
    dtstart: anchorTime,
  });

  // The first occurrence after the current one that, when completing, has not
  // started yet. Days and instants are compared separately: ical.js would
  // compare a date with an instant as UTC midnight, not the user's midnight.
  const today = completion ? dateInZone(completion.at, completion.timeZone) : null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const notStarted = (t: any): boolean => {
    if (!completion) return true;
    if (t.isDate) return icaltimeToDateString(t) > (today as string);
    if (t.zone !== ICAL.Timezone.localTimezone) {
      return (t.toJSDate() as Date).getTime() > completion.at;
    }
    // ical.js reads a floating time in the server's zone; it means the user's.
    const { year, month, day, hour, minute, second } = t;
    const wall = { year, month, day, hour, minute, second };
    return wallTimeToMs(wall, completion.timeZone) > completion.at;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let next: any = expansion.next();
  while (next && ((next.compare(anchorTime) as number) <= 0 || !notStarted(next))) {
    next = expansion.next();
  }

  if (!next) return null;

  const nextStr: string = next.isDate
    ? (next.toString() as string).substring(0, 10)
    : (next.toJSDate() as Date).toISOString();

  if (!usingDue) {
    const origDtstart: string = anchorTime.isDate
      ? (anchorTime.toString() as string).substring(0, 10)
      : (anchorTime.toJSDate() as Date).toISOString();
    const nextDue = currentDue ? applyDueDelta(nextStr, origDtstart, currentDue) : null;
    return { nextDtstart: nextStr, nextDue };
  }

  return { nextDtstart: null, nextDue: nextStr };
}

/**
 * An API date value ("YYYY-MM-DD" or ISO instant) as an ICAL.Time. When `like` is
 * the property's current value, it is returned as-is if it holds the same value,
 * and a different instant is expressed in its zone; otherwise a DATE-TIME is UTC.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function apiValueToTime(value: string, like: any): any {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    if (like instanceof ICAL.Time && like.isDate && icaltimeToDateString(like) === value) return like;
    return ICAL.Time.fromDateString(value);
  }
  const instant = new Date(value);
  if (like instanceof ICAL.Time && !like.isDate) {
    if ((like.toJSDate() as Date).getTime() === instant.getTime()) return like;
    // ical.js reads floating (and unresolvable TZID) times in the process zone, and
    // its convertToZone won't convert into that zone, so build it directly.
    if (like.zone === ICAL.Timezone.localTimezone) return ICAL.Time.fromJSDate(instant, false);
    return instantInZone(instant, like.zone);
  }
  return ICAL.Time.fromJSDate(instant, true);
}

// Shift origDue by the same delta that separates nextDtstart from origDtstart.
function applyDueDelta(nextDtstart: string, origDtstart: string, origDue: string): string {
  const isAllDay = /^\d{4}-\d{2}-\d{2}$/.test(origDtstart);
  if (isAllDay) {
    const startMs = new Date(origDtstart + 'T00:00:00Z').getTime();
    const dueMs = new Date(origDue + 'T00:00:00Z').getTime();
    const nextStartMs = new Date(nextDtstart + 'T00:00:00Z').getTime();
    return new Date(nextStartMs + (dueMs - startMs)).toISOString().substring(0, 10);
  }
  const deltaMs = new Date(origDue).getTime() - new Date(origDtstart).getTime();
  return new Date(new Date(nextDtstart).getTime() + deltaMs).toISOString();
}

// ── Route-level ICS parsing helpers ───────────────────────────────────────────
// These read a single cached ICS string and extract one or more properties.
// They live here so the iCalendar handling stays in one place.

// Re-parse dtstart from a VJOURNAL ICS to preserve DATE vs DATE-TIME distinction.
// The cache stores dtstart as Unix ms which loses the all-day flag.
export function parseDtstartFromVJournalIcs(rawIcs: string | null): string | null {
  if (!rawIcs) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jcal: any = ICAL.parse(rawIcs);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vcal = new ICAL.Component(jcal) as any;
    addMissingTimezones(vcal);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vjournal: any = vcal.getFirstSubcomponent('vjournal');
    if (!vjournal) return null;
    const prop = vjournal.getFirstProperty('dtstart');
    if (!prop) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const val: any = prop.getFirstValue();
    if (!val) return null;
    if (val.isDate) {
      const y = String(val.year as number).padStart(4, '0');
      const mo = String(val.month as number).padStart(2, '0');
      const d = String(val.day as number).padStart(2, '0');
      return `${y}-${mo}-${d}`;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jsDate: Date | undefined = (val as any).toJSDate?.();
    return jsDate ? jsDate.toISOString() : null;
  } catch {
    return null;
  }
}

// Re-parse dtstart and due from a VTODO ICS to preserve DATE vs DATE-TIME distinction.
export function parseDateStringsFromIcs(rawIcs: string | null): { dtstart: string | null; due: string | null } {
  if (!rawIcs) return { dtstart: null, due: null };
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jcal: any = ICAL.parse(rawIcs);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vcal = new ICAL.Component(jcal) as any;
    addMissingTimezones(vcal);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vtodo: any = vcal.getFirstSubcomponent('vtodo');
    if (!vtodo) return { dtstart: null, due: null };

    function propToStr(propName: string): string | null {
      const prop = vtodo.getFirstProperty(propName);
      if (!prop) return null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const val: any = prop.getFirstValue();
      if (!val) return null;
      if (val.isDate) {
        const y = String(val.year as number).padStart(4, '0');
        const mo = String(val.month as number).padStart(2, '0');
        const d = String(val.day as number).padStart(2, '0');
        return `${y}-${mo}-${d}`;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const jsDate: Date | undefined = (val as any).toJSDate?.();
      return jsDate ? jsDate.toISOString() : null;
    }

    return { dtstart: propToStr('dtstart'), due: propToStr('due') };
  } catch { return { dtstart: null, due: null }; }
}

export function parseAlarmsFromIcs(rawIcs: string | null): AlarmJson[] {
  if (!rawIcs) return [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jcal: any = ICAL.parse(rawIcs);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vcal = new ICAL.Component(jcal) as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vtodo: any = vcal.getFirstSubcomponent('vtodo');
    if (!vtodo) return [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const valarms: any[] = vtodo.getAllSubcomponents('valarm');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return valarms.flatMap((valarm: any) => {
      try {
        const alarm = parseValarm(valarm);
        return alarm ? [alarm] : [];
      } catch { return []; }
    });
  } catch { return []; }
}

export function parseRruleFromIcs(rawIcs: string | null): string | null {
  if (!rawIcs) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jcal: any = ICAL.parse(rawIcs);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vcal = new ICAL.Component(jcal) as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vtodo: any = vcal.getFirstSubcomponent('vtodo');
    if (!vtodo) return null;
    const rruleProp = vtodo.getFirstProperty('rrule');
    if (!rruleProp) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const val: any = rruleProp.getFirstValue();
    return val ? String(val.toString()) : null;
  } catch { return null; }
}

export function parseRecurringInstanceFromIcs(rawIcs: string | null): boolean {
  if (!rawIcs) return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jcal: any = ICAL.parse(rawIcs);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vcal = new ICAL.Component(jcal) as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vtodo: any = vcal.getFirstSubcomponent('vtodo');
    if (!vtodo) return false;
    const val = vtodo.getFirstPropertyValue('x-dave-recurring-instance');
    return String(val ?? '').toUpperCase() === 'TRUE';
  } catch { return false; }
}

// Decrement the COUNT in a raw RRULE string by 1 (floor 1).
// When no COUNT is present the string is returned unchanged.
function decrementCount(rrule: string): string {
  return rrule.replace(/COUNT=(\d+)/, (_, n) => `COUNT=${Math.max(1, parseInt(n) - 1)}`);
}

/**
 * If task has an RRULE and there is a next occurrence, return a copy of the
 * task rolled forward to that occurrence (per spec §5.5):
 * - DTSTART and DUE advanced to next occurrence
 * - STATUS reset to NEEDS-ACTION
 * - PERCENT-COMPLETE reset to 0, COMPLETED cleared
 * - COUNT decremented so future expansions don't over-count
 *
 * Returns null when there are no further occurrences; the caller should then
 * proceed with normal completion.
 */
export function rollForwardTask(
  task: TaskJson,
  rawIcs: string,
  completion?: CompletionMoment | null,
): TaskJson | null {
  if (!task.rrule) return null;

  const result = computeNextOccurrence(rawIcs, task.dtstart, task.due, completion);
  if (!result) return null;

  // A task without DUE rolls forward without one: a DUE equal to DTSTART breaks
  // RFC 5545 §3.8.2.3 (DUE must be later), and the list already shows such a
  // task by its start (Task.fallbackDue, #65).
  return {
    ...task,
    dtstart: result.nextDtstart,
    due: result.nextDue,
    rrule: decrementCount(task.rrule),
    status: 'NEEDS-ACTION',
    percentComplete: 0,
    completed: null,
  };
}

/**
 * The base for a recurring task's completed-occurrence copy: the task's own ICS
 * without its recurrence (RRULE, RDATE, EXDATE) or alarms, so the copy keeps the
 * original TZIDs and unknown properties but is a single, silent occurrence.
 * serializeIcalTask leaves an existing RRULE and VALARMs alone when TaskJson
 * omits them, so they have to go here. Overrides (further VTODOs with a
 * RECURRENCE-ID) go too: they belong to the live series, and they would keep the
 * original UID in a copy with a new one, which servers reject (RFC 4791 §4.1).
 * Returns undefined when unparseable.
 */
export function completedCopyBaseIcs(rawIcs: string | null): string | undefined {
  if (!rawIcs) return undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vcal: any = new ICAL.Component(ICAL.parse(rawIcs));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vtodo: any = vcal.getFirstSubcomponent('vtodo');
    if (!vtodo) return undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const other of vcal.getAllSubcomponents('vtodo') as any[]) {
      if (other !== vtodo) vcal.removeSubcomponent(other);
    }
    for (const name of ['rrule', 'rdate', 'exdate']) vtodo.removeAllProperties(name);
    vtodo.removeAllSubcomponents('valarm');
    return vcal.toString();
  } catch {
    return undefined;
  }
}

/**
 * Serialize a TaskJson into a VCALENDAR > VTODO ICS string.
 *
 * When rawIcs is provided (update path), the existing ICS is parsed and only
 * the managed properties are replaced — unknown X- properties and any other
 * fields we don't render are preserved verbatim (round-trip fidelity).
 *
 * When rawIcs is absent (create path), a fresh VCALENDAR is built.
 *
 * `opts.timeZone` is the user's zone: where a task in UTC has its days, for the
 * end of a recurrence's last day.
 */
export function serializeIcalTask(
  task: TaskJson,
  rawIcs?: string,
  opts: { timeZone?: string } = {},
): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let vcal: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let vtodo: any;

  if (rawIcs) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const jcal: any = ICAL.parse(rawIcs);
      vcal = new ICAL.Component(jcal);
      addMissingTimezones(vcal);
      vtodo = vcal.getFirstSubcomponent('vtodo');
    } catch {
      rawIcs = undefined; // fall through to create path
    }
  }

  if (!vtodo) {
    // Create path.
    vcal = new ICAL.Component(['vcalendar', [], []]);
    vcal.addPropertyWithValue('version', '2.0');
    vcal.addPropertyWithValue('prodid', '-//dave//EN');
    vcal.addPropertyWithValue('calscale', 'GREGORIAN');
    vtodo = new ICAL.Component('vtodo');
    vcal.addSubcomponent(vtodo);
  }

  const uid = task.uid || randomUUID();

  vtodo.removeAllProperties('uid');
  vtodo.addPropertyWithValue('uid', uid);

  // DTSTAMP — always refresh
  vtodo.removeAllProperties('dtstamp');
  vtodo.addPropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));

  // LAST-MODIFIED — always refresh
  vtodo.removeAllProperties('last-modified');
  vtodo.addPropertyWithValue('last-modified', ICAL.Time.fromJSDate(new Date(), true));

  const oldSummary = String(vtodo.getFirstPropertyValue('summary') ?? '');
  setPropText(vtodo, 'summary', task.summary);
  setPropText(vtodo, 'description', task.description || null);

  if (task.status) {
    setPropText(vtodo, 'status', task.status.toUpperCase());
  } else {
    vtodo.removeAllProperties('status');
  }

  if (task.priority != null) {
    vtodo.removeAllProperties('priority');
    vtodo.addPropertyWithValue('priority', task.priority);
  } else {
    vtodo.removeAllProperties('priority');
  }

  if (task.percentComplete != null) {
    vtodo.removeAllProperties('percent-complete');
    vtodo.addPropertyWithValue('percent-complete', task.percentComplete);
  } else {
    vtodo.removeAllProperties('percent-complete');
  }

  // DTSTART — date-only if the value is a date string (no T), otherwise datetime
  setDateOrDatetime(vtodo, 'dtstart', task.dtstart);
  setDateOrDatetime(vtodo, 'due', task.due);
  // RFC 5545 §3.8.2.1: COMPLETED is always UTC.
  setDateOrDatetime(vtodo, 'completed', task.completed, { utc: true });

  // CATEGORIES — one CATEGORIES property with all values
  vtodo.removeAllProperties('categories');
  if (task.categories.length > 0) {
    const catProp = new ICAL.Property('categories');
    catProp.setValues(task.categories);
    vtodo.addProperty(catProp);
  }

  // RELATED-TO — one property per relation
  vtodo.removeAllProperties('related-to');
  for (const rel of task.relations) {
    const relProp = new ICAL.Property('related-to');
    if (rel.reltype && rel.reltype !== 'UNKNOWN') {
      relProp.setParameter('reltype', rel.reltype);
    }
    relProp.setValue(rel.relatedUid);
    vtodo.addProperty(relProp);
  }

  // RRULE: left alone when the client didn't send one (null/undefined) or sent the
  // stored one back, so another client's exact UNTIL survives a save. A changed
  // rule's end date, sent as a day, becomes the end of that day (#85): in the
  // task's zone, or the user's for a task in UTC. DTSTART and DUE are written above.
  const oldRrule = String(vtodo.getFirstPropertyValue('rrule')?.toString() ?? '');
  if (task.rrule !== null && task.rrule !== undefined && task.rrule !== oldRrule) {
    vtodo.removeAllProperties('rrule');
    if (task.rrule) {
      const rruleProp = new ICAL.Property('rrule');
      const startProp = vtodo.getFirstProperty('dtstart') ?? vtodo.getFirstProperty('due');
      const recur = ICAL.Recur.fromString(task.rrule);
      rruleProp.setValue(untilForStart(recur, startProp, opts.timeZone ?? null));
      vtodo.addProperty(rruleProp);
    }
  }

  // VALARMs: the list sent is the task's whole alarm list, so an empty one
  // removes them all. List and single-task responses both carry the parsed
  // alarms, and every client write starts from one of them. Alarms the list
  // still carries keep their stored VALARM (see applyAlarms). Only a request
  // that leaves `alarms` out entirely keeps the stored VALARMs untouched.
  if (!rawIcs || Array.isArray(task.alarms)) {
    applyAlarms(vtodo, task.alarms ?? [], oldSummary, task.summary);
  }

  // Mark completed history copies of recurring tasks so they can be identified
  // in list views without ambiguity.
  vtodo.removeAllProperties('x-dave-recurring-instance');
  if (task.recurringInstance) {
    vtodo.addPropertyWithValue('x-dave-recurring-instance', 'TRUE');
  }

  return vcal.toString();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function setPropText(comp: any, propName: string, value: string | null): void {
  comp.removeAllProperties(propName);
  if (value != null && value !== '') {
    comp.addPropertyWithValue(propName, value);
  }
}

/**
 * Write a DATE ("YYYY-MM-DD") or DATE-TIME (an ISO instant) into `propName`,
 * keeping the form the property already had wherever possible, because the
 * original TZID must survive a save (AGENTS.md, "Timezones"):
 * - an unchanged value leaves the property untouched;
 * - a changed instant on a TZID property is written as wall time in that zone,
 *   TZID kept, when the file has its VTIMEZONE (the caller adds a missing one
 *   with addMissingTimezones);
 * - a changed instant on a floating property stays floating;
 * - otherwise a DATE, or UTC. `utc` forces UTC for properties that require it.
 */
function setDateOrDatetime(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  comp: any,
  propName: string,
  isoStr: string | null,
  opts: { utc?: boolean } = {},
): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const existing: any = comp.getFirstProperty(propName);
  if (!isoStr) {
    comp.removeAllProperties(propName);
    return;
  }
  const isDate = /^\d{4}-\d{2}-\d{2}$/.test(isoStr);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const old: any = existing?.getFirstValue();
  const oldIsTime = old instanceof ICAL.Time;

  // Same value as the server copy: leave the property as written (TZID, VTIMEZONE
  // reference, floating form, parameters). Most saves change no dates at all.
  if (oldIsTime) {
    const same = isDate
      ? old.isDate && icaltimeToDateString(old) === isoStr
      : !old.isDate && (old.toJSDate() as Date).getTime() === new Date(isoStr).getTime();
    if (same) return;
  }

  comp.removeAllProperties(propName);
  const prop = new ICAL.Property(propName);
  if (isDate) {
    prop.resetType('date');
    prop.setValue(ICAL.Time.fromDateString(isoStr));
    comp.addProperty(prop);
    return;
  }

  const instant = new Date(isoStr);
  prop.resetType('date-time');
  const tzid: string | null = oldIsTime && !old.isDate ? (existing.getParameter('tzid') ?? null) : null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const zone: any = tzid && !opts.utc ? comp.getTimeZoneByID(tzid) : null;
  if (zone) {
    // A zoned time moves within its own zone, as the file's VTIMEZONE defines it,
    // so it keeps following that zone's DST rules for clients that read it.
    prop.setParameter('tzid', tzid);
    prop.setValue(instantInZone(instant, zone));
  } else if (!opts.utc && oldIsTime && !old.isDate && !tzid && old.zone === ICAL.Timezone.localTimezone) {
    // Floating stays floating. ical.js read it as wall time in the process zone,
    // so writing the new instant back in that zone round-trips.
    prop.setValue(ICAL.Time.fromJSDate(instant, false));
  } else {
    // New, previously a DATE, UTC, or a TZID neither the file nor Intl knows (which we
    // can't convert into): UTC is always valid.
    prop.setValue(ICAL.Time.fromJSDate(instant, true));
  }
  comp.addProperty(prop);
}

/**
 * Serialize a NoteJson into a VCALENDAR > VJOURNAL ICS string.
 *
 * When rawIcs is provided (update path), the existing ICS is parsed and only
 * the managed properties are replaced — unknown X- properties are preserved
 * verbatim (round-trip fidelity, same principle as serializeIcalTask).
 *
 * When rawIcs is absent (create path), a fresh VCALENDAR is built.
 *
 * Notes have no DTSTART; journals have one. The presence of entry.dtstart is
 * the sole discriminator — do not set it to distinguish the two component types.
 */
export function serializeIcalJournal(entry: NoteJson, rawIcs?: string): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let vcal: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let vjournal: any;

  if (rawIcs) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const jcal: any = ICAL.parse(rawIcs);
      vcal = new ICAL.Component(jcal);
      addMissingTimezones(vcal);
      vjournal = vcal.getFirstSubcomponent('vjournal');
    } catch {
      // Unparseable: vjournal stays unset, so the create path below builds a fresh one.
    }
  }

  if (!vjournal) {
    vcal = new ICAL.Component(['vcalendar', [], []]);
    vcal.addPropertyWithValue('version', '2.0');
    vcal.addPropertyWithValue('prodid', '-//dave//EN');
    vcal.addPropertyWithValue('calscale', 'GREGORIAN');
    vjournal = new ICAL.Component('vjournal');
    vcal.addSubcomponent(vjournal);
  }

  const uid = entry.uid || randomUUID();

  vjournal.removeAllProperties('uid');
  vjournal.addPropertyWithValue('uid', uid);

  vjournal.removeAllProperties('dtstamp');
  vjournal.addPropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));

  vjournal.removeAllProperties('last-modified');
  vjournal.addPropertyWithValue('last-modified', ICAL.Time.fromJSDate(new Date(), true));

  setPropText(vjournal, 'summary', entry.summary);
  setPropText(vjournal, 'description', entry.description || null);

  // DTSTART — present for journals (dated), absent for notes (undated)
  setDateOrDatetime(vjournal, 'dtstart', entry.dtstart);

  // CATEGORIES — one CATEGORIES property with all values
  vjournal.removeAllProperties('categories');
  if (entry.categories.length > 0) {
    const catProp = new ICAL.Property('categories');
    catProp.setValues(entry.categories);
    vjournal.addProperty(catProp);
  }

  // RELATED-TO — one property per relation; preserve unknown reltypes
  vjournal.removeAllProperties('related-to');
  for (const rel of entry.relations) {
    const relProp = new ICAL.Property('related-to');
    if (rel.reltype && rel.reltype !== 'UNKNOWN') {
      relProp.setParameter('reltype', rel.reltype);
    }
    relProp.setValue(rel.relatedUid);
    vjournal.addProperty(relProp);
  }

  return vcal.toString();
}

