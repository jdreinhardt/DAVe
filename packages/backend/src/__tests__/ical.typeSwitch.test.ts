// A recurring series switched between all-day and timed by "edit all" or a "this
// and following" split (#84). Its EXDATEs, RDATEs, exceptions' RECURRENCE-IDs and
// UNTIL must take DTSTART's new value type (RFC 5545 §3.3.10, §3.8.4.4), or
// deleted occurrences come back, edited ones are lost and the last day is cut.
// Edited occurrences are kept, with their own times as the user left them.
//
// The process zone is Chicago, not UTC: the new start must not depend on it.
import { describe, it, expect, vi } from 'vitest';
import type { EventJson } from '@dave/shared';

vi.hoisted(() => {
  process.env.TZ = 'America/Chicago';
});

import { continuationIcs, parseIcalEvents, updateMasterVevent } from '../lib/ical.js';
import { vtimezoneFromIntl } from '../lib/vtimezone.js';

const NY = vtimezoneFromIntl('America/New_York', 2025)!;

const cal = (...body: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...body, 'END:VCALENDAR'].join('\r\n');

/** The lines of the master VEVENT, or with `exception` of the edited occurrence. */
function vevent(ics: string, exception = false): string[] {
  const blocks = ics
    .replace(/\r\n[ \t]/g, '')
    .split('BEGIN:VEVENT')
    .slice(1)
    .map((b) => b.split('END:VEVENT')[0]!.split('\r\n').filter(Boolean));
  return blocks.find((b) => b.some((l) => l.startsWith('RECURRENCE-ID')) === exception)!;
}
const line = (lines: string[], name: string) => lines.find((l) => l.split(/[;:]/)[0] === name);

const occurrences = (ics: string) =>
  parseIcalEvents(ics, 'c', '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z').map(
    (e) => `${e.start}${e.summary === 'moved' ? ' (edited)' : ''}`,
  );

const occurrenceOn = (ics: string, from: string, to: string) =>
  parseIcalEvents(ics, 'c', from, to)[0]!;

// Daily all-day, Jan 5–10; Jan 7 deleted, Jan 8 moved to the 9th.
const ALL_DAY = cal(
  'BEGIN:VEVENT',
  'UID:a',
  'DTSTAMP:20260101T000000Z',
  'DTSTART;VALUE=DATE:20260105',
  'DTEND;VALUE=DATE:20260106',
  'RRULE:FREQ=DAILY;UNTIL=20260110',
  'EXDATE;VALUE=DATE:20260107',
  'SUMMARY:s',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:a',
  'DTSTAMP:20260101T000000Z',
  'RECURRENCE-ID;VALUE=DATE:20260108',
  'DTSTART;VALUE=DATE:20260109',
  'DTEND;VALUE=DATE:20260110',
  'SUMMARY:moved',
  'END:VEVENT',
);

// Daily 09:00 New York, Jan 5–10; Jan 7 deleted, Jan 8 moved to 13:00 on the 9th,
// an extra occurrence on Jan 15.
const TIMED = cal(
  NY,
  'BEGIN:VEVENT',
  'UID:b',
  'DTSTAMP:20260101T000000Z',
  'DTSTART;TZID=America/New_York:20260105T090000',
  'DTEND;TZID=America/New_York:20260105T100000',
  'RRULE:FREQ=DAILY;UNTIL=20260111T045959Z',
  'EXDATE;TZID=America/New_York:20260107T090000',
  'RDATE;TZID=America/New_York:20260115T090000',
  'SUMMARY:s',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:b',
  'DTSTAMP:20260101T000000Z',
  'RECURRENCE-ID;TZID=America/New_York:20260108T090000',
  'DTSTART;TZID=America/New_York:20260109T130000',
  'DTEND;TZID=America/New_York:20260109T140000',
  'SUMMARY:moved',
  'END:VEVENT',
);

/** The Jan 6 occurrence made timed, 09:00–10:00 in New York. */
function madeTimed(ics: string, tzid: string | null = 'America/New_York'): EventJson {
  const occ = occurrenceOn(ics, '2026-01-06T00:00:00Z', '2026-01-07T00:00:00Z');
  const [start, end] =
    tzid === null
      ? ['2026-01-06T09:00:00.000Z', '2026-01-06T10:00:00.000Z']
      : ['2026-01-06T14:00:00.000Z', '2026-01-06T15:00:00.000Z'];
  return { ...occ, allDay: false, tzid, start, end };
}

describe('an all-day series made timed', () => {
  const out = updateMasterVevent(ALL_DAY, madeTimed(ALL_DAY));

  it('starts on its first day at the chosen time, whatever the process zone', () => {
    expect(line(vevent(out), 'DTSTART')).toBe('DTSTART;TZID=America/New_York:20260105T090000');
    expect(line(vevent(out), 'DTEND')).toBe('DTEND;TZID=America/New_York:20260105T100000');
  });

  it('keeps its deleted and edited occurrences matched, and its last day', () => {
    expect(line(vevent(out), 'EXDATE')).toBe('EXDATE;TZID=America/New_York:20260107T090000');
    expect(line(vevent(out, true), 'RECURRENCE-ID')).toBe(
      'RECURRENCE-ID;TZID=America/New_York:20260108T090000',
    );
    // Through the end of Jan 10 in New York (#85).
    expect(line(vevent(out), 'RRULE')).toBe('RRULE:FREQ=DAILY;UNTIL=20260111T045959Z');
    expect(occurrences(out)).toEqual([
      '2026-01-05T14:00:00.000Z',
      '2026-01-06T14:00:00.000Z',
      '2026-01-09 (edited)',
      '2026-01-09T14:00:00.000Z',
      '2026-01-10T14:00:00.000Z',
    ]);
  });

  it('leaves the edited occurrence as the user made it', () => {
    expect(line(vevent(out, true), 'DTSTART')).toBe('DTSTART;VALUE=DATE:20260109');
  });

  it('is timed in UTC without a zone', () => {
    const utc = updateMasterVevent(ALL_DAY, madeTimed(ALL_DAY, null));
    expect(line(vevent(utc), 'DTSTART')).toBe('DTSTART:20260105T090000Z');
    expect(line(vevent(utc), 'EXDATE')).toBe('EXDATE:20260107T090000Z');
    expect(line(vevent(utc), 'RRULE')).toBe('RRULE:FREQ=DAILY;UNTIL=20260110T235959Z');
    expect(occurrences(utc)).toHaveLength(5);
  });

  it('moves with the day the occurrence was moved to', () => {
    // The Jan 6 occurrence made timed on Jan 7: the series starts a day later.
    const out2 = updateMasterVevent(ALL_DAY, {
      ...madeTimed(ALL_DAY),
      start: '2026-01-07T14:00:00.000Z',
      end: '2026-01-07T15:00:00.000Z',
    });
    expect(line(vevent(out2), 'DTSTART')).toBe('DTSTART;TZID=America/New_York:20260106T090000');
    expect(line(vevent(out2), 'EXDATE')).toBe('EXDATE;TZID=America/New_York:20260108T090000');
    expect(line(vevent(out2), 'RRULE')).toBe('RRULE:FREQ=DAILY;UNTIL=20260112T045959Z');
  });
});

describe('a timed series made all-day', () => {
  const occ = occurrenceOn(TIMED, '2026-01-06T00:00:00Z', '2026-01-07T00:00:00Z');
  const out = updateMasterVevent(TIMED, {
    ...occ,
    allDay: true,
    tzid: null,
    start: '2026-01-06',
    end: '2026-01-07',
  });

  it('keeps its deleted, extra and edited occurrences matched, and its last day', () => {
    const master = vevent(out);
    expect(line(master, 'DTSTART')).toBe('DTSTART;VALUE=DATE:20260105');
    expect(line(master, 'EXDATE')).toBe('EXDATE;VALUE=DATE:20260107');
    expect(line(master, 'RDATE')).toBe('RDATE;VALUE=DATE:20260115');
    expect(line(master, 'RRULE')).toBe('RRULE:FREQ=DAILY;UNTIL=20260110');
    expect(line(vevent(out, true), 'RECURRENCE-ID')).toBe('RECURRENCE-ID;VALUE=DATE:20260108');
    expect(occurrences(out)).toEqual([
      '2026-01-05',
      '2026-01-06',
      '2026-01-09T18:00:00.000Z (edited)',
      '2026-01-09',
      '2026-01-10',
      '2026-01-15',
    ]);
  });

  it('leaves the edited occurrence as the user made it', () => {
    expect(line(vevent(out, true), 'DTSTART')).toBe(
      'DTSTART;TZID=America/New_York:20260109T130000',
    );
  });

  it("takes an evening occurrence's day in the series' zone, not in UTC", () => {
    // 21:00 in New York is the next day in UTC.
    const evening = TIMED.replace(/T090000/g, 'T210000').replace(/T100000/g, 'T220000');
    const o = occurrenceOn(evening, '2026-01-07T00:00:00Z', '2026-01-08T00:00:00Z');
    expect(o.start).toBe('2026-01-07T02:00:00.000Z'); // Jan 6, 21:00 in New York
    const res = updateMasterVevent(evening, {
      ...o,
      allDay: true,
      tzid: null,
      start: '2026-01-06',
      end: '2026-01-07',
    });
    expect(line(vevent(res), 'DTSTART')).toBe('DTSTART;VALUE=DATE:20260105');
    expect(line(vevent(res), 'EXDATE')).toBe('EXDATE;VALUE=DATE:20260107');
  });

  it("takes a PERIOD RDATE's start day", () => {
    const period = TIMED.replace(
      'RDATE;TZID=America/New_York:20260115T090000',
      'RDATE;VALUE=PERIOD:20260115T140000Z/PT2H',
    );
    const o = occurrenceOn(period, '2026-01-06T00:00:00Z', '2026-01-07T00:00:00Z');
    const res = updateMasterVevent(period, {
      ...o,
      allDay: true,
      tzid: null,
      start: '2026-01-06',
      end: '2026-01-07',
    });
    expect(line(vevent(res), 'RDATE')).toBe('RDATE;VALUE=DATE:20260115');
  });
});

describe('a "this and following" split that switches the type', () => {
  it('all-day to timed: the new series keeps what follows the split', () => {
    const occ = occurrenceOn(ALL_DAY, '2026-01-06T00:00:00Z', '2026-01-07T00:00:00Z');
    const res = continuationIcs(ALL_DAY, {
      ...madeTimed(ALL_DAY),
      uid: 'new',
      recurrenceId: occ.recurrenceId,
    })!;
    expect(line(vevent(res.ics), 'DTSTART')).toBe('DTSTART;TZID=America/New_York:20260106T090000');
    expect(line(vevent(res.ics), 'EXDATE')).toBe('EXDATE;TZID=America/New_York:20260107T090000');
    expect(line(vevent(res.ics, true), 'RECURRENCE-ID')).toBe(
      'RECURRENCE-ID;TZID=America/New_York:20260108T090000',
    );
    expect(occurrences(res.ics)).toEqual([
      '2026-01-06T14:00:00.000Z',
      '2026-01-09 (edited)',
      '2026-01-09T14:00:00.000Z',
      '2026-01-10T14:00:00.000Z',
    ]);
  });

  it('timed to all-day: the new series starts on the split day in its zone', () => {
    const evening = cal(
      NY,
      'BEGIN:VEVENT',
      'UID:c',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;TZID=America/New_York:20260105T210000',
      'DTEND;TZID=America/New_York:20260105T220000',
      'RRULE:FREQ=DAILY;COUNT=8',
      'EXDATE;TZID=America/New_York:20260109T210000',
      'SUMMARY:s',
      'END:VEVENT',
    );
    // Jan 7 at 21:00 in New York: Jan 8 in UTC.
    const occ = occurrenceOn(evening, '2026-01-08T00:00:00Z', '2026-01-09T00:00:00Z');
    const res = continuationIcs(evening, {
      ...occ,
      uid: 'new',
      allDay: true,
      tzid: null,
      start: '2026-01-07',
      end: '2026-01-08',
    })!;
    expect(line(vevent(res.ics), 'DTSTART')).toBe('DTSTART;VALUE=DATE:20260107');
    expect(line(vevent(res.ics), 'EXDATE')).toBe('EXDATE;VALUE=DATE:20260109');
    // Two of the eight stayed with the original series.
    expect(line(vevent(res.ics), 'RRULE')).toBe('RRULE:FREQ=DAILY;COUNT=6');
  });
});
