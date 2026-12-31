// Times near a DST change, written and read.
//
// Writing (#75): an instant written as wall time in its zone must be right near a
// change too. ical.js 2.2.1's convertToZone looks the target zone's offset up with
// a UTC time read as local time, which is an hour off for a few hours around each
// change: in New York from 21:00 to 01:59 on the Saturday night before it. These
// cases fail with convertToZone, so they also check an ical.js upgrade that fixes
// it (kewisch/ical.js@6c3534089) before instantInZone goes back to it.
//
// Reading (#77): a wall time in a repeated hour is its first occurrence, and one
// in a skipped hour takes the offset from before the gap (RFC 5545 §3.3.5).
// ical.js reads both the other way; lib/icaljs.ts replaces its lookup.
//
// The process zone is pinned to UTC, as in the Docker image.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import type { EventJson, NoteJson, TaskJson } from '@dave/shared';

vi.hoisted(() => {
  process.env.TZ = 'UTC';
});

import {
  addExdate,
  continuationIcs,
  instantInZone,
  parseDateStringsFromIcs,
  parseIcalEvents,
  parseVTodoToTaskJson,
  serializeIcalEvent,
  serializeIcalJournal,
  serializeIcalTask,
} from '../lib/ical.js';
import { vtimezoneFromIntl } from '../lib/vtimezone.js';
import { ICAL } from '../lib/icaljs.js';
import { parseEntry } from '../lib/entryParser.js';

const cal = (...body: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...body, 'END:VCALENDAR'].join('\r\n');

/** Unfolded lines of `name` (with any parameters) inside the first `comp`. */
function prop(ics: string, name: string, comp: string): string[] {
  const all = ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const start = all.indexOf(`BEGIN:${comp}`);
  const end = all.indexOf(`END:${comp}`);
  return all.slice(start, end).filter((l) => new RegExp(`^${name}[;:]`).test(l));
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** Wall time of `ms` in `zone` per Intl, as YYYYMMDDTHHMMSS. */
function intlWall(ms: number, zone: string): string {
  let fmt = formats.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formats.set(zone, fmt);
  }
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  return `${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function icalWall(t: any): string {
  return String(t.toICALString()).replace(/Z$/, '');
}

/** An ICAL.Timezone from a VTIMEZONE's lines. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function zoneFrom(vtimezone: string): any {
  const vcal = new ICAL.Component(ICAL.parse(cal(vtimezone)));
  return new ICAL.Timezone(vcal.getFirstSubcomponent('vtimezone'));
}

const NY_VTZ = vtimezoneFromIntl('America/New_York', 2025)!;

// Saturday 7 March 2026, 23:00 in New York (EST), the night before spring-forward.
const SAT_2300_NY = '2026-03-08T04:00:00.000Z';

describe('instantInZone', () => {
  // Around every 2026 change, every 15 minutes from 3 hours before to 3 hours after.
  // Lord Howe changes by 30 minutes, Adak is the furthest-west US zone.
  const zones = [
    'America/New_York',
    'America/Los_Angeles',
    'America/Adak',
    'Europe/Berlin',
    'Australia/Sydney',
    'Australia/Lord_Howe',
  ];
  for (const zone of zones) {
    it(`gives Intl's wall time around each 2026 DST change in ${zone}`, () => {
      const tz = zoneFrom(vtimezoneFromIntl(zone, 2025)!);
      const offset = (ms: number) =>
        Date.parse(
          intlWall(ms, zone).replace(
            /(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/,
            '$1-$2-$3T$4:$5:$6Z',
          ),
        ) - ms;
      const wrong: string[] = [];
      let changes = 0;
      for (let h = Date.UTC(2026, 0, 1); h < Date.UTC(2027, 0, 1); h += 1800e3) {
        if (offset(h) === offset(h + 1800e3)) continue;
        changes++;
        for (let ms = h - 3 * 3600e3; ms <= h + 3 * 3600e3; ms += 15 * 60e3) {
          const got = icalWall(instantInZone(new Date(ms), tz));
          if (got !== intlWall(ms, zone)) wrong.push(`${new Date(ms).toISOString()} → ${got}`);
        }
      }
      expect(changes).toBe(2);
      expect(wrong).toEqual([]);
    });
  }

  it('takes the first 01:30 after fall-back for an instant in the first one', () => {
    const tz = zoneFrom(NY_VTZ);
    // 05:30Z is 01:30 EDT, the first; 06:30Z is 01:30 EST, the second.
    expect(icalWall(instantInZone(new Date('2026-11-01T05:30:00Z'), tz))).toBe('20261101T013000');
    expect(icalWall(instantInZone(new Date('2026-11-01T06:30:00Z'), tz))).toBe('20261101T013000');
  });

  it('labels the result with the zone, so it reads back as the same instant', () => {
    const tz = zoneFrom(NY_VTZ);
    const t = instantInZone(new Date(SAT_2300_NY), tz);
    expect(t.zone).toBe(tz);
    expect((t.toJSDate() as Date).toISOString()).toBe(SAT_2300_NY);
  });
});

describe('events near a DST change', () => {
  const NEW: EventJson = {
    uid: 'n1',
    summary: 'late',
    description: '',
    location: '',
    start: SAT_2300_NY,
    end: '2026-03-08T05:00:00.000Z',
    allDay: false,
    tzid: 'America/New_York',
    recurrenceRule: null,
    recurrenceId: null,
    alarms: [],
    attendees: [],
    calendarId: 'cal',
    color: null,
  };

  it('a new event at 23:00 New York the night before spring-forward stays at 23:00', () => {
    const out = serializeIcalEvent(NEW);
    expect(prop(out, 'DTSTART', 'VEVENT')).toEqual([
      'DTSTART;TZID=America/New_York:20260307T230000',
    ]);
    expect(prop(out, 'DTEND', 'VEVENT')).toEqual(['DTEND;TZID=America/New_York:20260308T000000']);
    expect(parseIcalEvents(out, 'cal')[0]!.start).toBe(SAT_2300_NY);
  });

  it('01:00Z on the day Berlin springs forward is 03:00 there', () => {
    const out = serializeIcalEvent({
      ...NEW,
      start: '2026-03-29T01:00:00.000Z',
      end: '2026-03-29T02:00:00.000Z',
      tzid: 'Europe/Berlin',
    });
    expect(prop(out, 'DTSTART', 'VEVENT')).toEqual(['DTSTART;TZID=Europe/Berlin:20260329T030000']);
  });

  // A weekly Saturday 23:00 New York series across spring-forward.
  const SERIES = cal(
    NY_VTZ,
    'BEGIN:VEVENT',
    'UID:w',
    'DTSTAMP:20260101T000000Z',
    'DTSTART;TZID=America/New_York:20260221T230000',
    'DTEND;TZID=America/New_York:20260221T233000',
    'RRULE:FREQ=WEEKLY;COUNT=8',
    'SUMMARY:late call',
    'END:VEVENT',
  );
  const starts = (ics: string) =>
    parseIcalEvents(ics, 'cal', '2026-02-01T00:00:00Z', '2026-05-01T00:00:00Z').map((e) => e.start);

  it('deleting the Saturday 23:00 occurrence before spring-forward removes that one', () => {
    const out = addExdate(SERIES, SAT_2300_NY, false);
    expect(prop(out, 'EXDATE', 'VEVENT')).toEqual(['EXDATE;TZID=America/New_York:20260307T230000']);
    expect(starts(out)).not.toContain(SAT_2300_NY);
    expect(starts(out)).toHaveLength(7);
  });

  it('a series split at that occurrence keeps every later one at Saturday 23:00', () => {
    const occ = parseIcalEvents(SERIES, 'cal', '2026-03-01T00:00:00Z', '2026-03-15T00:00:00Z').find(
      (e) => e.start === SAT_2300_NY,
    )!;
    const split = continuationIcs(SERIES, { ...occ, uid: 'w2', summary: 'renamed' })!;
    expect(prop(split.ics, 'DTSTART', 'VEVENT')).toEqual([
      'DTSTART;TZID=America/New_York:20260307T230000',
    ]);
    // 04:00Z is 23:00 EST; after the change, 03:00Z is 23:00 EDT.
    expect(starts(split.ics)).toEqual([
      SAT_2300_NY,
      '2026-03-15T03:00:00.000Z',
      '2026-03-22T03:00:00.000Z',
      '2026-03-29T03:00:00.000Z',
      '2026-04-05T03:00:00.000Z',
      '2026-04-12T03:00:00.000Z',
    ]);
  });
});

describe('tasks and journals near a DST change', () => {
  /** A task due in `tzid`, with `vtimezone` in the file when given. */
  const todo = (tzid: string, vtimezone?: string) =>
    cal(
      ...(vtimezone ? [vtimezone] : []),
      'BEGIN:VTODO',
      'UID:t1',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:late task',
      `DUE;TZID=${tzid}:20260301T090000`,
      'END:VTODO',
    );
  const moved = (ics: string, due: string): TaskJson => ({
    ...parseVTodoToTaskJson(ics)!.data,
    ...parseDateStringsFromIcs(ics),
    due,
  });

  it('a task due moved to 23:00 New York the night before spring-forward stays at 23:00', () => {
    const ics = todo('America/New_York', NY_VTZ);
    expect(prop(serializeIcalTask(moved(ics, SAT_2300_NY), ics), 'DUE', 'VTODO')).toEqual([
      'DUE;TZID=America/New_York:20260307T230000',
    ]);
  });

  it('so does one whose TZID has no VTIMEZONE in the file', () => {
    const ics = todo('America/New_York');
    expect(prop(serializeIcalTask(moved(ics, SAT_2300_NY), ics), 'DUE', 'VTODO')).toEqual([
      'DUE;TZID=America/New_York:20260307T230000',
    ]);
  });

  it("follows the file's VTIMEZONE for a TZID Intl doesn't know", () => {
    const outlook = NY_VTZ.replace('TZID:America/New_York', 'TZID:Eastern Standard Time');
    const ics = todo('Eastern Standard Time', outlook);
    expect(prop(serializeIcalTask(moved(ics, SAT_2300_NY), ics), 'DUE', 'VTODO')).toEqual([
      'DUE;TZID=Eastern Standard Time:20260307T230000',
    ]);
  });

  it('a journal moved to 23:00 New York the night before spring-forward stays at 23:00', () => {
    const ics = cal(
      NY_VTZ,
      'BEGIN:VJOURNAL',
      'UID:j1',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:evening',
      'DTSTART;TZID=America/New_York:20260301T200000',
      'END:VJOURNAL',
    );
    const entry: NoteJson = {
      uid: 'j1',
      summary: 'evening',
      description: '',
      dtstart: SAT_2300_NY,
      lastModified: null,
      categories: [],
      relations: [],
      collectionUrl: '/c/',
    };
    expect(prop(serializeIcalJournal(entry, ics), 'DTSTART', 'VJOURNAL')).toEqual([
      'DTSTART;TZID=America/New_York:20260307T230000',
    ]);
  });
});

describe('reading a wall time near a DST change', () => {
  /** The instant a TZID wall time in New York is read as, through parseIcalEvents. */
  const readNy = (wall: string, vtimezone = NY_VTZ) =>
    parseIcalEvents(
      cal(
        vtimezone,
        'BEGIN:VEVENT',
        'UID:r',
        'DTSTAMP:20260101T000000Z',
        `DTSTART;TZID=America/New_York:${wall}`,
        'SUMMARY:r',
        'END:VEVENT',
      ),
      'cal',
    )[0]!.start;

  it("reads RFC 5545 §3.3.5's own examples as it says", () => {
    const vtz = vtimezoneFromIntl('America/New_York', 2006)!;
    // The first of the two 01:30s: 01:30 EDT.
    expect(readNy('20071104T013000', vtz)).toBe('2007-11-04T05:30:00.000Z');
    // In the gap: the offset from before it, so 03:30 EDT.
    expect(readNy('20070311T023000', vtz)).toBe('2007-03-11T07:30:00.000Z');
  });

  it('reads the hours either side of each change as before', () => {
    expect(readNy('20261101T003000')).toBe('2026-11-01T04:30:00.000Z');
    expect(readNy('20261101T020000')).toBe('2026-11-01T07:00:00.000Z');
    expect(readNy('20260308T013000')).toBe('2026-03-08T06:30:00.000Z');
    expect(readNy('20260308T030000')).toBe('2026-03-08T07:00:00.000Z');
  });

  it('puts the spring occurrence of a daily 02:30 series at 03:30, after the gap', () => {
    const ics = cal(
      NY_VTZ,
      'BEGIN:VEVENT',
      'UID:d',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=America/New_York:20260307T023000',
      'RRULE:FREQ=DAILY;COUNT=3',
      'SUMMARY:early',
      'END:VEVENT',
    );
    const starts = parseIcalEvents(ics, 'cal', '2026-03-01T00:00:00Z', '2026-03-15T00:00:00Z').map(
      (e) => e.start,
    );
    expect(starts).toEqual([
      '2026-03-07T07:30:00.000Z', // 02:30 EST
      '2026-03-08T07:30:00.000Z', // 02:30 doesn't exist: 03:30 EDT
      '2026-03-09T06:30:00.000Z', // 02:30 EDT
    ]);
  });

  it('handles a 30-minute change (Lord Howe), and the southern hemisphere', () => {
    const tz = zoneFrom(vtimezoneFromIntl('Australia/Lord_Howe', 2025)!);
    const read = (wall: string) => {
      const t = ICAL.Time.fromDateTimeString(
        wall.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/, '$1-$2-$3T$4:$5:$6'),
      );
      t.zone = tz;
      return (t.toJSDate() as Date).toISOString();
    };
    // 5 April 2026, 02:00 (+11) back to 01:30 (+10:30): the first 01:45 is +11.
    expect(read('20260405T014500')).toBe('2026-04-04T14:45:00.000Z');
    // 4 October 2026, 02:00 (+10:30) on to 02:30 (+11): 02:15 is read at +10:30.
    expect(read('20261004T021500')).toBe('2026-10-03T15:45:00.000Z');
  });

  // RFC 5545 wants an absolute TRIGGER in UTC, but some clients write a TZID; it
  // must land where the event's own times in that zone do, or the alarm fires an
  // hour early or late.
  for (const [label, wall, at] of [
    ['skipped', '20260308T023000', '2026-03-08T07:30:00.000Z'],
    ['repeated', '20261101T013000', '2026-11-01T05:30:00.000Z'],
  ] as const) {
    for (const vtimezone of [NY_VTZ, null]) {
      const where = vtimezone ? 'from the file' : 'a TZID with no VTIMEZONE';
      it(`reads a TZID alarm trigger in the ${label} hour as DTSTART is read (${where})`, () => {
        const ics = cal(
          ...(vtimezone ? [vtimezone] : []),
          'BEGIN:VEVENT',
          'UID:a',
          'DTSTAMP:20260101T000000Z',
          `DTSTART;TZID=America/New_York:${wall}`,
          'SUMMARY:a',
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          'DESCRIPTION:a',
          `TRIGGER;VALUE=DATE-TIME;TZID=America/New_York:${wall}`,
          'END:VALARM',
          'END:VEVENT',
        );
        const [ev] = parseIcalEvents(ics, 'cal');
        expect(ev!.start).toBe(at);
        expect(ev!.alarms[0]!.trigger).toBe(at);
      });
    }
  }

  it('leaves UTC and floating times alone', () => {
    const ics = cal(
      'BEGIN:VEVENT',
      'UID:u',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20261101T013000Z',
      'DTEND:20261101T023000',
      'SUMMARY:u',
      'END:VEVENT',
    );
    const [ev] = parseIcalEvents(ics, 'cal');
    expect(ev!.start).toBe('2026-11-01T01:30:00.000Z');
    // Floating is read in the process zone, pinned to UTC here.
    expect(ev!.end).toBe('2026-11-01T02:30:00.000Z');
  });

  it('caches the same reading for tasks: parseEntry and the API dates agree', () => {
    const ics = cal(
      NY_VTZ,
      'BEGIN:VTODO',
      'UID:t',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:t',
      'DTSTART;TZID=America/New_York:20260308T023000',
      'DUE;TZID=America/New_York:20261101T013000',
      'END:VTODO',
    );
    const entry = parseEntry(ics, '/c/t.ics', '/c/', 'u', '"e"')!;
    expect(new Date(entry.dtstart!).toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect(new Date(entry.due!).toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(parseDateStringsFromIcs(ics)).toEqual({
      dtstart: '2026-03-08T07:30:00.000Z',
      due: '2026-11-01T05:30:00.000Z',
    });
  });

  // What DAVe writes, it reads back as the same instant, except an instant in the
  // second of two repeated hours: its wall time is the first's (RFC 5545 §3.3.5).
  for (const zone of [
    'America/New_York',
    'Europe/Berlin',
    'Australia/Sydney',
    'Australia/Lord_Howe',
  ]) {
    it(`reads back what it writes around each 2026 change in ${zone}`, () => {
      const tz = zoneFrom(vtimezoneFromIntl(zone, 2025)!);
      const wrong: string[] = [];
      for (let ms = Date.UTC(2026, 0, 1); ms < Date.UTC(2027, 0, 1); ms += 15 * 60e3) {
        const back = (instantInZone(new Date(ms), tz).toJSDate() as Date).getTime();
        if (back === ms) continue;
        const firstOfTwo = back < ms && intlWall(back, zone) === intlWall(ms, zone);
        if (!firstOfTwo)
          wrong.push(`${new Date(ms).toISOString()} → ${new Date(back).toISOString()}`);
      }
      expect(wrong).toEqual([]);
    });
  }
});

// A time before a VTIMEZONE's first change has no offset of its own in the file
// (#89). Other clients take that change's TZOFFSETFROM; ical.js takes 0, so DAVe
// wrote and read it at UTC+0. An event's existing VTIMEZONE is kept on every save,
// so moving one to a year before it starts landed there.
describe("a time before the file's VTIMEZONE starts", () => {
  const event = (start: string, tzid: string): EventJson => ({
    uid: 'early',
    summary: 'early',
    description: '',
    location: '',
    start,
    end: start,
    allDay: false,
    tzid,
    recurrenceRule: null,
    recurrenceId: null,
    alarms: [],
    attendees: [],
    calendarId: 'cal',
    color: null,
  });

  /** Create an event for June 2025 in `tzid`, then move it to `start`. */
  const moved = (start: string, tzid: string) => {
    const created = serializeIcalEvent(event('2025-06-15T15:00:00.000Z', tzid));
    const out = serializeIcalEvent(event(start, tzid), created);
    return {
      dtstart: prop(out, 'DTSTART', 'VEVENT')[0],
      read: parseIcalEvents(out, 'cal')[0]!.start,
    };
  };

  it.each([
    // The VTIMEZONEs generated for 2025 start on 1 January 2024.
    ['America/Argentina/Buenos_Aires', '2005-06-15T15:00:00.000Z', '20050615T120000'],
    ['America/New_York', '2010-01-15T15:00:00.000Z', '20100115T100000'],
  ])(
    '%s: an event moved to before it is written at the offset it starts with',
    (tzid, start, local) => {
      expect(moved(start, tzid)).toEqual({ dtstart: `DTSTART;TZID=${tzid}:${local}`, read: start });
    },
  );

  // Apple's VTIMEZONE for New York starts with the 2007 rules.
  const APPLE_NY = [
    'BEGIN:VTIMEZONE',
    'TZID:America/New_York',
    'BEGIN:DAYLIGHT',
    'TZOFFSETFROM:-0500',
    'TZOFFSETTO:-0400',
    'DTSTART:20070311T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
    'END:DAYLIGHT',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:-0400',
    'TZOFFSETTO:-0500',
    'DTSTART:20071104T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
    'END:STANDARD',
    'END:VTIMEZONE',
  ].join('\r\n');

  const readApple = (wall: string) =>
    parseIcalEvents(
      cal(
        APPLE_NY,
        'BEGIN:VEVENT',
        'UID:a',
        'DTSTAMP:20260101T000000Z',
        `DTSTART;TZID=America/New_York:${wall}`,
        'SUMMARY:a',
        'END:VEVENT',
      ),
      'cal',
    )[0]!.start;

  it("reads another client's file at its first change's TZOFFSETFROM", () => {
    expect(readApple('20050115T100000')).toBe('2005-01-15T15:00:00.000Z');
    // The file says nothing about 2005's summer time, so July is read at -0500 too,
    // as other clients read it: an hour from the real EDT.
    expect(readApple('20050715T100000')).toBe('2005-07-15T15:00:00.000Z');
    // From its first change on, the file's own rules.
    expect(readApple('20070715T100000')).toBe('2007-07-15T14:00:00.000Z');
  });

  it("writes a time before another client's VTIMEZONE at that offset too", () => {
    const stored = cal(
      APPLE_NY,
      'BEGIN:VEVENT',
      'UID:early',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=America/New_York:20250615T100000',
      'SUMMARY:early',
      'END:VEVENT',
    );
    const out = serializeIcalEvent(event('2005-01-15T15:00:00.000Z', 'America/New_York'), stored);
    expect(prop(out, 'DTSTART', 'VEVENT')).toEqual([
      'DTSTART;TZID=America/New_York:20050115T100000',
    ]);
    expect(out).not.toContain('DTSTART:20240101');
  });

  /** The UTC offset Intl gives `zone` at `ms`, in minutes. */
  const intlOffset = (ms: number, zone: string) => {
    const w = intlWall(ms, zone);
    const local = Date.UTC(
      +w.slice(0, 4),
      +w.slice(4, 6) - 1,
      +w.slice(6, 8),
      +w.slice(9, 11),
      +w.slice(11, 13),
    );
    return Math.round((local - Math.floor(ms / 60e3) * 60e3) / 60e3);
  };

  // Every zone: an event created for 2025 and moved to 2010 reads back as the same
  // instant, and is at its real wall time wherever the offset then matches the one
  // the VTIMEZONE starts with (1 January 2024). Elsewhere (a summer date, or a zone
  // that changed its offset since) the file can't say, so only the read-back holds.
  it.each(Intl.supportedValuesOf('timeZone'))('%s: moved to 2010', (tzid) => {
    const startOffset = intlOffset(Date.UTC(2024, 0, 1, 12), tzid);
    for (const month of [1, 7]) {
      const ms = Date.UTC(2010, month - 1, 15, 15, 30);
      const start = new Date(ms).toISOString();
      const { dtstart, read } = moved(start, tzid);
      expect(read).toBe(start);
      if (intlOffset(ms, tzid) === startOffset) {
        expect(dtstart).toBe(`DTSTART;TZID=${tzid}:${intlWall(ms, tzid)}`);
      }
    }
  });
});

describe('loading ical.js', () => {
  it('goes through lib/icaljs.ts everywhere, so no module reads with the unfixed lookup', () => {
    const src = join(import.meta.dirname, '..');
    const direct: string[] = [];
    const walk = (dir: string) => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name !== '__tests__') walk(path);
        } else if (/\.ts$/.test(ent.name) && !path.endsWith(join('lib', 'icaljs.ts'))) {
          if (/['"]ical\.js['"]/.test(readFileSync(path, 'utf8'))) direct.push(path);
        }
      }
    };
    walk(src);
    expect(direct).toEqual([]);
  });

  it('installs the RFC 5545 lookup on the ical.js module every require gets', async () => {
    const { createRequire } = await import('node:module');
    const required = createRequire(import.meta.url)('ical.js');
    expect(required).toBe(ICAL);
    expect(required.Timezone.prototype.utcOffset.name).toBe('utcOffset');
    const tz = zoneFrom(NY_VTZ);
    const t = required.Time.fromDateTimeString('2026-11-01T01:30:00');
    t.zone = tz;
    expect((t.toJSDate() as Date).toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });
});
