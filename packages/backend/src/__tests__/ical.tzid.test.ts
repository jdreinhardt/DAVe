// Tasks and journals keep their original TZID on save (AGENTS.md, "Timezones").
// Every write used to turn a `TZID=` time into UTC, leaving the VTIMEZONE orphaned,
// even when the save didn't touch the date.
//
// The process zone is pinned to UTC, as in the Docker image, so floating values
// are read the way production reads them.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { NoteJson, TaskJson } from '@dave/shared';

vi.hoisted(() => {
  process.env.TZ = 'UTC';
});

import {
  applyCompletion,
  completedCopyBaseIcs,
  parseDateStringsFromIcs,
  parseDtstartFromVJournalIcs,
  parseVTodoToTaskJson,
  rollForwardTask,
  serializeIcalJournal,
  serializeIcalTask,
} from '../lib/ical.js';

const CHI_VTZ = [
  'BEGIN:VTIMEZONE',
  'TZID:America/Chicago',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:-0600',
  'TZOFFSETTO:-0500',
  'TZNAME:CDT',
  'DTSTART:19700308T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0600',
  'TZNAME:CST',
  'DTSTART:19701101T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
];

const cal = (...body: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...body, 'END:VCALENDAR'].join('\r\n');

/** Unfolded lines of `name` (with any parameters) inside the first `comp`. */
function prop(ics: string, name: string, comp = 'VTODO'): string[] {
  const all = ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const start = all.indexOf(`BEGIN:${comp}`);
  const end = all.indexOf(`END:${comp}`);
  return all.slice(start, end).filter((l) => new RegExp(`^${name}[;:]`).test(l));
}

const TODO = cal(
  ...CHI_VTZ,
  'BEGIN:VTODO',
  'UID:t1',
  'DTSTAMP:20260101T000000Z',
  'SUMMARY:timed task',
  'DTSTART;TZID=America/Chicago:20261222T090000',
  'DUE;TZID=America/Chicago:20261222T200000',
  'X-DAVE-PROBE:keep me',
  'END:VTODO',
);

const JOURNAL = cal(
  ...CHI_VTZ,
  'BEGIN:VJOURNAL',
  'UID:j1',
  'DTSTAMP:20260101T000000Z',
  'SUMMARY:evening',
  'DTSTART;TZID=America/Chicago:20261222T200000',
  'END:VJOURNAL',
);

/** The TaskJson the API serves for an ICS, as the client would send it back. */
function taskFromApi(ics: string): TaskJson {
  const data = parseVTodoToTaskJson(ics)!.data;
  return { ...data, ...parseDateStringsFromIcs(ics) };
}

function journalFromApi(ics: string): NoteJson {
  return {
    uid: 'j1',
    summary: 'evening',
    description: '',
    dtstart: parseDtstartFromVJournalIcs(ics),
    lastModified: null,
    categories: [],
    relations: [],
    collectionUrl: '/c/',
  };
}

describe('task dates on save', () => {
  it('the API reads the TZID times as the right instants', () => {
    expect(parseDateStringsFromIcs(TODO)).toEqual({
      dtstart: '2026-12-22T15:00:00.000Z',
      due: '2026-12-23T02:00:00.000Z',
    });
  });

  it('a save that leaves the dates alone leaves DTSTART and DUE untouched', () => {
    const out = serializeIcalTask({ ...taskFromApi(TODO), summary: 'renamed' }, TODO);
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20261222T090000']);
    expect(prop(out, 'DUE')).toEqual(['DUE;TZID=America/Chicago:20261222T200000']);
    expect(prop(out, 'X-DAVE-PROBE')).toEqual(['X-DAVE-PROBE:keep me']);
  });

  it('a moved instant is written as wall time in the original zone, across DST', () => {
    // Drag DUE to 20:00 Chicago on 2027-07-01, which is CDT (UTC-5).
    const out = serializeIcalTask({ ...taskFromApi(TODO), due: '2027-07-02T01:00:00.000Z' }, TODO);
    expect(prop(out, 'DUE')).toEqual(['DUE;TZID=America/Chicago:20270701T200000']);
    expect(prop(out, 'TZID', 'VTIMEZONE')).toEqual(['TZID:America/Chicago']);
    expect(parseDateStringsFromIcs(out).due).toBe('2027-07-02T01:00:00.000Z');
  });

  it('a timed value made date-only becomes a plain DATE without its TZID', () => {
    const out = serializeIcalTask({ ...taskFromApi(TODO), dtstart: '2026-12-21' }, TODO);
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;VALUE=DATE:20261221']);
  });

  it('a floating time stays floating when it moves', () => {
    const ics = cal('BEGIN:VTODO', 'UID:f1', 'DTSTAMP:20260101T000000Z', 'SUMMARY:f',
      'DUE:20261222T090000', 'END:VTODO');
    const t = taskFromApi(ics);
    const nextDay = new Date(new Date(t.due!).getTime() + 86_400_000).toISOString();
    expect(prop(serializeIcalTask({ ...t, due: nextDay }, ics), 'DUE')).toEqual([
      'DUE:20261223T090000',
    ]);
  });

  it('a TZID without its VTIMEZONE keeps its TZID when it moves, and gains a VTIMEZONE', () => {
    const ics = cal(
      'BEGIN:VTODO',
      'UID:z1',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:z',
      'DUE;TZID=America/Chicago:20261222T090000',
      'END:VTODO',
    );
    const out = serializeIcalTask({ ...taskFromApi(ics), due: '2026-12-24T15:00:00.000Z' }, ics);
    expect(prop(out, 'DUE')).toEqual(['DUE;TZID=America/Chicago:20261224T090000']);
    expect(prop(out, 'TZID', 'VTIMEZONE')).toEqual(['TZID:America/Chicago']);
  });

  it('a TZID no zone database knows falls back to UTC when it moves', () => {
    const ics = cal(
      'BEGIN:VTODO',
      'UID:z2',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:z',
      'DUE;TZID=Not/AZone:20261222T090000',
      'END:VTODO',
    );
    const out = serializeIcalTask({ ...taskFromApi(ics), due: '2026-12-24T15:00:00.000Z' }, ics);
    expect(prop(out, 'DUE')).toEqual(['DUE:20261224T150000Z']);
  });

  it('a new value with no previous one is UTC, and a date is a DATE', () => {
    const out = serializeIcalTask({
      ...taskFromApi(TODO),
      uid: 'new',
      dtstart: '2026-12-22T15:00:00.000Z',
      due: '2026-12-24',
    });
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART:20261222T150000Z']);
    expect(prop(out, 'DUE')).toEqual(['DUE;VALUE=DATE:20261224']);
  });

  it('COMPLETED is always UTC (RFC 5545 §3.8.2.1)', () => {
    const done = applyCompletion({ ...taskFromApi(TODO), status: 'COMPLETED' });
    const out = serializeIcalTask(done, TODO);
    expect(prop(out, 'COMPLETED')[0]).toMatch(/^COMPLETED:\d{8}T\d{6}Z$/);
    expect(prop(out, 'DUE')).toEqual(['DUE;TZID=America/Chicago:20261222T200000']);
  });
});

describe('journal dates on save', () => {
  it('an unchanged timed DTSTART keeps its TZID', () => {
    const out = serializeIcalJournal(journalFromApi(JOURNAL), JOURNAL);
    expect(prop(out, 'DTSTART', 'VJOURNAL')).toEqual([
      'DTSTART;TZID=America/Chicago:20261222T200000',
    ]);
  });

  it('a dragged timed DTSTART moves within its zone', () => {
    const j = { ...journalFromApi(JOURNAL), dtstart: '2026-12-25T02:00:00.000Z' };
    expect(prop(serializeIcalJournal(j, JOURNAL), 'DTSTART', 'VJOURNAL')).toEqual([
      'DTSTART;TZID=America/Chicago:20261224T200000',
    ]);
  });

  it('a move built from the original ICS keeps its TZID', () => {
    const out = serializeIcalJournal({ ...journalFromApi(JOURNAL), uid: 'moved' }, JOURNAL);
    expect(prop(out, 'DTSTART', 'VJOURNAL')).toEqual([
      'DTSTART;TZID=America/Chicago:20261222T200000',
    ]);
    expect(prop(out, 'UID', 'VJOURNAL')).toEqual(['UID:moved']);
  });
});

describe('recurring roll-forward', () => {
  it('with DTSTART: the advanced DTSTART and DUE keep their TZID across DST', () => {
    const ics = cal(...CHI_VTZ, 'BEGIN:VTODO', 'UID:r1', 'DTSTAMP:20260101T000000Z',
      'SUMMARY:daily', 'DTSTART;TZID=America/Chicago:20260306T090000',
      'DUE;TZID=America/Chicago:20260306T100000', 'RRULE:FREQ=DAILY', 'END:VTODO');
    const t = { ...taskFromApi(ics), rrule: 'FREQ=DAILY', status: 'COMPLETED' as const };
    const rolled = rollForwardTask(t, ics, {
      at: Date.parse('2026-03-08T12:00:00Z'), // 07:00 CDT, before that day's 09:00
      timeZone: 'America/Chicago',
    })!;
    expect([rolled.dtstart, rolled.due]).toEqual([
      '2026-03-08T14:00:00.000Z', // 09:00 CDT
      '2026-03-08T15:00:00.000Z',
    ]);
    const out = serializeIcalTask(rolled, ics);
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20260308T090000']);
    expect(prop(out, 'DUE')).toEqual(['DUE;TZID=America/Chicago:20260308T100000']);
  });

  it('completed after 09:00 CDT on the day DST starts, rolls to the next day', () => {
    // 09:30 CDT is 14:30Z, still before 09:00 at the CST offset (15:00Z).
    const ics = cal(...CHI_VTZ, 'BEGIN:VTODO', 'UID:r1', 'DTSTAMP:20260101T000000Z',
      'SUMMARY:daily', 'DTSTART;TZID=America/Chicago:20260306T090000', 'RRULE:FREQ=DAILY',
      'END:VTODO');
    const t = { ...taskFromApi(ics), rrule: 'FREQ=DAILY', status: 'COMPLETED' as const };
    const rolled = rollForwardTask(t, ics, {
      at: Date.parse('2026-03-08T14:30:00Z'),
      timeZone: 'America/Chicago',
    })!;
    expect(rolled.dtstart).toBe('2026-03-09T14:00:00.000Z'); // 09:00 CDT on the 9th
  });

  it('DUE only: a daily 09:00 Chicago task stays at 09:00 local across DST', () => {
    const ics = cal(...CHI_VTZ, 'BEGIN:VTODO', 'UID:r2', 'DTSTAMP:20260101T000000Z',
      'SUMMARY:daily', 'DUE;TZID=America/Chicago:20260306T090000', 'RRULE:FREQ=DAILY',
      'END:VTODO');
    const t = { ...taskFromApi(ics), rrule: 'FREQ=DAILY', status: 'COMPLETED' as const };
    const rolled = rollForwardTask(t, ics, {
      at: Date.parse('2026-03-08T12:00:00Z'), // 07:00 CDT, before that day's 09:00
      timeZone: 'America/Chicago',
    })!;
    expect(rolled.due).toBe('2026-03-08T14:00:00.000Z'); // 09:00 CDT, not 10:00
    expect(prop(serializeIcalTask(rolled, ics), 'DUE')).toEqual([
      'DUE;TZID=America/Chicago:20260308T090000',
    ]);
  });
});

// RFC 7809 lets a server omit VTIMEZONEs for standard zones. ical.js resolves a
// TZID only through the file's own VTIMEZONE, so these times used to be read as
// floating, in the server's zone. The server zone here is Denver, so a reading
// in the server's zone can't pass for the file's (Berlin) or for UTC.
describe('a TZID without its VTIMEZONE (RFC 7809), server not in UTC', () => {
  beforeEach(() => {
    process.env.TZ = 'America/Denver';
  });
  afterEach(() => {
    process.env.TZ = 'UTC';
  });

  const BARE_TODO = cal(
    'BEGIN:VTODO',
    'UID:b1',
    'DTSTAMP:20270101T000000Z',
    'SUMMARY:bare',
    'DTSTART;TZID=Europe/Berlin:20270115T090000',
    'DUE;TZID=Europe/Berlin:20270115T170000',
    'END:VTODO',
  );
  const BARE_JOURNAL = cal(
    'BEGIN:VJOURNAL',
    'UID:j1',
    'DTSTAMP:20270101T000000Z',
    'SUMMARY:evening',
    'DTSTART;TZID=Europe/Berlin:20270115T200000',
    'END:VJOURNAL',
  );

  it('task dates are read in the TZID zone', () => {
    const expected = { dtstart: '2027-01-15T08:00:00.000Z', due: '2027-01-15T16:00:00.000Z' };
    expect(parseDateStringsFromIcs(BARE_TODO)).toEqual(expected);
    const { dtstart, due } = parseVTodoToTaskJson(BARE_TODO)!.data;
    expect({ dtstart, due }).toEqual(expected);
  });

  it('a journal DTSTART is read in the TZID zone', () => {
    expect(parseDtstartFromVJournalIcs(BARE_JOURNAL)).toBe('2027-01-15T19:00:00.000Z');
  });

  // Reading and writing have to agree: with only the read fixed, the save path
  // still saw the old instant, took the date as changed, and rewrote it as UTC.
  it('a save that leaves the dates alone leaves DTSTART and DUE untouched', () => {
    const out = serializeIcalTask({ ...taskFromApi(BARE_TODO), summary: 'renamed' }, BARE_TODO);
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=Europe/Berlin:20270115T090000']);
    expect(prop(out, 'DUE')).toEqual(['DUE;TZID=Europe/Berlin:20270115T170000']);
  });

  it('a moved task date keeps its TZID, with a VTIMEZONE added', () => {
    const t = { ...taskFromApi(BARE_TODO), due: '2027-01-15T17:00:00.000Z' };
    const out = serializeIcalTask(t, BARE_TODO);
    expect(prop(out, 'DUE')).toEqual(['DUE;TZID=Europe/Berlin:20270115T180000']);
    expect(prop(out, 'TZID', 'VTIMEZONE')).toEqual(['TZID:Europe/Berlin']);
  });

  it('a moved journal DTSTART keeps its TZID', () => {
    const j = { ...journalFromApi(BARE_JOURNAL), dtstart: '2027-01-15T20:00:00.000Z' };
    expect(prop(serializeIcalJournal(j, BARE_JOURNAL), 'DTSTART', 'VJOURNAL')).toEqual([
      'DTSTART;TZID=Europe/Berlin:20270115T210000',
    ]);
  });

  it('roll-forward keeps a daily 09:00 Berlin task at 09:00 local across DST', () => {
    const ics = cal(
      'BEGIN:VTODO',
      'UID:r3',
      'DTSTAMP:20270101T000000Z',
      'SUMMARY:daily',
      'DTSTART;TZID=Europe/Berlin:20270326T090000',
      'DUE;TZID=Europe/Berlin:20270326T100000',
      'RRULE:FREQ=DAILY',
      'END:VTODO',
    );
    const t = { ...taskFromApi(ics), rrule: 'FREQ=DAILY', status: 'COMPLETED' as const };
    const rolled = rollForwardTask(t, ics, {
      at: Date.parse('2027-03-28T05:00:00Z'), // 07:00 CEST, before that day's 09:00
      timeZone: 'Europe/Berlin',
    })!;
    expect([rolled.dtstart, rolled.due]).toEqual([
      '2027-03-28T07:00:00.000Z', // 09:00 CEST, the day DST starts
      '2027-03-28T08:00:00.000Z',
    ]);
    const out = serializeIcalTask(rolled, ics);
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=Europe/Berlin:20270328T090000']);
    expect(prop(out, 'DUE')).toEqual(['DUE;TZID=Europe/Berlin:20270328T100000']);
  });
});

describe('completedCopyBaseIcs', () => {
  it('drops recurrence and alarms but keeps zones and unknown properties', () => {
    const ics = cal(...CHI_VTZ, 'BEGIN:VTODO', 'UID:r3', 'DTSTAMP:20260101T000000Z',
      'SUMMARY:daily', 'DUE;TZID=America/Chicago:20261222T090000', 'RRULE:FREQ=DAILY',
      'EXDATE;TZID=America/Chicago:20261225T090000', 'X-DAVE-PROBE:keep me',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:x', 'TRIGGER:-PT5M', 'END:VALARM',
      'END:VTODO');
    const copy = serializeIcalTask(
      { ...taskFromApi(ics), uid: 'copy', rrule: null, recurringInstance: true, alarms: [] },
      completedCopyBaseIcs(ics),
    );
    expect(prop(copy, 'RRULE')).toEqual([]);
    expect(prop(copy, 'EXDATE')).toEqual([]);
    expect(copy).not.toContain('BEGIN:VALARM');
    expect(prop(copy, 'DUE')).toEqual(['DUE;TZID=America/Chicago:20261222T090000']);
    expect(prop(copy, 'X-DAVE-PROBE')).toEqual(['X-DAVE-PROBE:keep me']);
    expect(prop(copy, 'UID')).toEqual(['UID:copy']);
  });

  it('drops override instances, which would leave a second UID in the copy', () => {
    const ics = cal(...CHI_VTZ,
      'BEGIN:VTODO', 'UID:r4', 'DTSTAMP:20260101T000000Z', 'SUMMARY:daily',
      'DUE;TZID=America/Chicago:20261222T090000', 'RRULE:FREQ=DAILY', 'END:VTODO',
      'BEGIN:VTODO', 'UID:r4', 'DTSTAMP:20260101T000000Z', 'SUMMARY:moved one',
      'RECURRENCE-ID;TZID=America/Chicago:20261224T090000',
      'DUE;TZID=America/Chicago:20261224T100000', 'END:VTODO');
    const copy = serializeIcalTask(
      { ...taskFromApi(ics), uid: 'copy', rrule: null, recurringInstance: true, alarms: [] },
      completedCopyBaseIcs(ics),
    );
    expect(copy.match(/^BEGIN:VTODO/gm)).toHaveLength(1);
    expect(copy).not.toContain('RECURRENCE-ID');
    expect(copy.match(/^UID:.*$/gm)).toEqual(['UID:copy']);
    expect(prop(copy, 'DUE')).toEqual(['DUE;TZID=America/Chicago:20261222T090000']);
  });
});
