// An instant written as wall time in its zone must be right near a DST change too
// (#75). ical.js 2.2.1's convertToZone looks the target zone's offset up with a UTC
// time read as local time, which is an hour off for a few hours around each change:
// in New York from 21:00 to 01:59 on the Saturday night before it. These cases fail
// with convertToZone, so they also check an ical.js upgrade that fixes it
// (kewisch/ical.js@6c3534089) before instantInZone goes back to it.
//
// The process zone is pinned to UTC, as in the Docker image.
import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ICAL = createRequire(import.meta.url)('ical.js') as any;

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
