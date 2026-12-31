// An RRULE end date (#85). The recurrence editor sends UNTIL as a day; on a timed
// series that has to become a DATE-TIME (RFC 5545 §3.3.10), and DAVe takes it as
// the end of that day in the series' zone, so the occurrences on the chosen last
// day are kept. ical.js reads a DATE UNTIL on a timed series as that day's
// midnight, which drops them, so rules DAVe wrote before are read the same way.
//
// The process zone is pinned to UTC, as in the Docker image.
import { describe, it, expect, vi } from 'vitest';
import type { EventJson, TaskJson } from '@dave/shared';

vi.hoisted(() => {
  process.env.TZ = 'UTC';
});

import {
  computeNextOccurrence,
  parseIcalEvents,
  parseVTodoToTaskJson,
  serializeIcalEvent,
  serializeIcalTask,
  updateMasterVevent,
} from '../lib/ical.js';
import { vtimezoneFromIntl } from '../lib/vtimezone.js';

const CHI = vtimezoneFromIntl('America/Chicago', 2025)!;

const cal = (...body: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...body, 'END:VCALENDAR'].join('\r\n');

/** The series' RRULE line (a VTIMEZONE has RRULEs of its own). */
const rrule = (ics: string) =>
  ics
    .slice(
      ics.indexOf('BEGIN:VEVENT') >= 0 ? ics.indexOf('BEGIN:VEVENT') : ics.indexOf('BEGIN:VTODO'),
    )
    .split('\r\n')
    .find((l) => l.startsWith('RRULE'));

const starts = (ics: string) =>
  parseIcalEvents(ics, 'c', '2026-01-01T00:00:00Z', '2026-03-01T00:00:00Z').map((e) => e.start);

function event(overrides: Partial<EventJson> = {}): EventJson {
  return {
    uid: 'u',
    summary: 's',
    description: '',
    location: '',
    // Mondays 09:00 in Chicago, from Jan 5.
    start: '2026-01-05T15:00:00.000Z',
    end: '2026-01-05T16:00:00.000Z',
    allDay: false,
    tzid: 'America/Chicago',
    recurrenceRule: { freq: 'WEEKLY', raw: 'FREQ=WEEKLY;UNTIL=20260126' },
    recurrenceId: null,
    alarms: [],
    attendees: [],
    calendarId: 'c',
    color: null,
    ...overrides,
  } as EventJson;
}

/** A Chicago 09:00 weekly series as another client (or DAVe before #85) wrote it. */
const storedSeries = (rule: string, start = 'DTSTART;TZID=America/Chicago:20260105T090000') =>
  cal(
    CHI,
    'BEGIN:VEVENT',
    'UID:l',
    'DTSTAMP:20260101T000000Z',
    start,
    start.replace('DTSTART', 'DTEND').replace('T090000', 'T100000'),
    `RRULE:${rule}`,
    'SUMMARY:l',
    'END:VEVENT',
  );

/** The occurrence on Jan 12, as the client sends it back for an "edit all". */
const jan12 = (ics: string) =>
  parseIcalEvents(ics, 'c', '2026-01-12T00:00:00Z', '2026-01-13T00:00:00Z')[0]!;

describe('an end date written on a timed event series', () => {
  it('is the end of that day in the series zone, so the last day is kept', () => {
    const ics = serializeIcalEvent(event());
    // 23:59:59 on Jan 26 in Chicago (CST, UTC-6).
    expect(rrule(ics)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260127T055959Z');
    expect(starts(ics)).toEqual([
      '2026-01-05T15:00:00.000Z',
      '2026-01-12T15:00:00.000Z',
      '2026-01-19T15:00:00.000Z',
      '2026-01-26T15:00:00.000Z',
    ]);
  });

  it('reads back as the day chosen', () => {
    const ics = serializeIcalEvent(event());
    expect(jan12(ics).recurrenceRule?.until).toBe('2026-01-26');
  });

  it('stays a DATE on an all-day series', () => {
    const ics = serializeIcalEvent(
      event({ start: '2026-01-05', end: '2026-01-06', allDay: true, tzid: null }),
    );
    expect(rrule(ics)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260126');
  });

  it('is floating on a floating series', () => {
    const stored = storedSeries('FREQ=WEEKLY;COUNT=10', 'DTSTART:20260105T090000');
    const out = updateMasterVevent(stored, {
      ...jan12(stored),
      recurrenceRule: { freq: 'WEEKLY', raw: 'FREQ=WEEKLY;UNTIL=20260126' },
    });
    expect(rrule(out)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260126T235959');
    expect(starts(out)).toHaveLength(4);
  });

  it('is the end of that day when a rule is changed on an existing series', () => {
    const stored = storedSeries('FREQ=WEEKLY;COUNT=10');
    const out = updateMasterVevent(stored, {
      ...jan12(stored),
      recurrenceRule: { freq: 'WEEKLY', raw: 'FREQ=WEEKLY;UNTIL=20260126' },
    });
    expect(rrule(out)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260127T055959Z');
    expect(starts(out)).toHaveLength(4);
  });
});

describe('a DATE UNTIL already stored on a timed series', () => {
  const stored = storedSeries('FREQ=WEEKLY;UNTIL=20260126');

  it('is read as the end of that day', () => {
    expect(starts(stored)).toHaveLength(4);
    expect(jan12(stored).recurrenceRule?.until).toBe('2026-01-26');
  });

  it('is left as it is by an edit that changes neither the rule nor the times', () => {
    const out = updateMasterVevent(stored, { ...jan12(stored), summary: 'renamed' });
    expect(rrule(out)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260126');
  });

  it('reads back as the rule stored, so an edit keeps the series exceptions', () => {
    // A rule that reads back changed counts as a new rule, which drops exceptions.
    const withException = stored.replace(
      'END:VCALENDAR',
      [
        'BEGIN:VEVENT',
        'UID:l',
        'DTSTAMP:20260101T000000Z',
        'RECURRENCE-ID;TZID=America/Chicago:20260119T090000',
        'DTSTART;TZID=America/Chicago:20260119T110000',
        'DTEND;TZID=America/Chicago:20260119T120000',
        'SUMMARY:moved',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
    );
    expect(jan12(withException).recurrenceRule?.raw).toBe('FREQ=WEEKLY;UNTIL=20260126');
    const out = updateMasterVevent(withException, { ...jan12(withException), summary: 'renamed' });
    expect(out).toContain('RECURRENCE-ID;TZID=America/Chicago:20260119T090000');
  });
});

describe('UNTIL on an "edit all" that moves the series', () => {
  it('keeps an end-of-day UNTIL at the end of its day when the time moves', () => {
    const stored = serializeIcalEvent(event());
    // 09:00 → 16:00 Chicago: still through Jan 26, not cut by a shifted UNTIL.
    const out = updateMasterVevent(stored, {
      ...jan12(stored),
      start: '2026-01-12T22:00:00.000Z',
      end: '2026-01-12T23:00:00.000Z',
    });
    expect(rrule(out)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260127T055959Z');
    expect(starts(out)).toHaveLength(4);
    expect(starts(out).at(-1)).toBe('2026-01-26T22:00:00.000Z');
  });

  it('moves an end-of-day UNTIL by the days the series moved', () => {
    const stored = serializeIcalEvent(event());
    const out = updateMasterVevent(stored, {
      ...jan12(stored),
      start: '2026-01-13T15:00:00.000Z',
      end: '2026-01-13T16:00:00.000Z',
    });
    expect(rrule(out)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260128T055959Z');
    expect(starts(out).at(-1)).toBe('2026-01-27T15:00:00.000Z');
  });

  it('moves an UNTIL on the last occurrence by the whole change', () => {
    // Another client's UNTIL, exactly the last start: 09:00 Jan 26 in Chicago.
    const stored = storedSeries('FREQ=WEEKLY;UNTIL=20260126T150000Z');
    const out = updateMasterVevent(stored, {
      ...jan12(stored),
      start: '2026-01-12T16:00:00.000Z',
      end: '2026-01-12T17:00:00.000Z',
    });
    expect(rrule(out)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260126T160000Z');
    expect(starts(out).at(-1)).toBe('2026-01-26T16:00:00.000Z');
  });

  it('keeps the end of the day on a zone change, in the new zone', () => {
    const stored = serializeIcalEvent(event());
    // Same 09:00, now in New York.
    const out = updateMasterVevent(stored, {
      ...jan12(stored),
      start: '2026-01-12T14:00:00.000Z',
      end: '2026-01-12T15:00:00.000Z',
      tzid: 'America/New_York',
    });
    expect(rrule(out)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260127T045959Z');
    expect(starts(out).at(-1)).toBe('2026-01-26T14:00:00.000Z');
  });

  it('turns a stored DATE UNTIL into the end of its day', () => {
    const stored = storedSeries('FREQ=WEEKLY;UNTIL=20260126');
    const out = updateMasterVevent(stored, {
      ...jan12(stored),
      start: '2026-01-12T16:00:00.000Z',
      end: '2026-01-12T17:00:00.000Z',
    });
    expect(rrule(out)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260127T055959Z');
    expect(starts(out)).toHaveLength(4);
  });

  it('moves a DATE UNTIL on an all-day series by the days moved', () => {
    const stored = serializeIcalEvent(
      event({ start: '2026-01-05', end: '2026-01-06', allDay: true, tzid: null }),
    );
    const occ = parseIcalEvents(stored, 'c', '2026-01-12T00:00:00Z', '2026-01-13T00:00:00Z')[0]!;
    const out = updateMasterVevent(stored, { ...occ, start: '2026-01-13', end: '2026-01-14' });
    expect(rrule(out)).toBe('RRULE:FREQ=WEEKLY;UNTIL=20260127');
  });
});

function task(overrides: Partial<TaskJson> = {}): TaskJson {
  return {
    uid: 't',
    summary: 't',
    description: '',
    status: 'NEEDS-ACTION',
    priority: null,
    dtstart: null,
    // 20:00 on Jan 8 in Chicago, written in UTC as DAVe writes a task.
    due: '2026-01-09T02:00:00.000Z',
    completed: null,
    percentComplete: null,
    lastModified: null,
    categories: [],
    relations: [],
    collectionUrl: '',
    alarms: [],
    rrule: 'FREQ=DAILY;UNTIL=20260110',
    ...overrides,
  };
}

const chicago = (iso: string) => ({ at: Date.parse(iso), timeZone: 'America/Chicago' });

describe('an end date written on a timed task series', () => {
  it("is the end of that day in the user's zone", () => {
    const ics = serializeIcalTask(task(), undefined, { timeZone: 'America/Chicago' });
    expect(rrule(ics)).toBe('RRULE:FREQ=DAILY;UNTIL=20260111T055959Z');
  });

  it('keeps the last day when the task rolls forward', () => {
    const ics = serializeIcalTask(task({ due: '2026-01-10T02:00:00.000Z' }), undefined, {
      timeZone: 'America/Chicago',
    });
    // Done on the evening of Jan 9: the next is 20:00 on Jan 10, the last day.
    expect(
      computeNextOccurrence(ics, null, '2026-01-10T02:00:00.000Z', chicago('2026-01-10T03:00:00Z'))
        ?.nextDue,
    ).toBe('2026-01-11T02:00:00.000Z');
  });

  it('does not touch an unchanged rule when the dates move', () => {
    // A task's dates move on every completion; its UNTIL must not move with them.
    const stored = serializeIcalTask(task(), undefined, { timeZone: 'America/Chicago' });
    const parsed = parseVTodoToTaskJson(stored)!.data;
    const out = serializeIcalTask({ ...parsed, due: '2026-01-10T02:00:00.000Z' }, stored, {
      timeZone: 'America/Chicago',
    });
    expect(rrule(out)).toBe('RRULE:FREQ=DAILY;UNTIL=20260111T055959Z');
  });

  it('stays a DATE on an all-day task', () => {
    const ics = serializeIcalTask(task({ due: '2026-01-08' }), undefined, {
      timeZone: 'America/Chicago',
    });
    expect(rrule(ics)).toBe('RRULE:FREQ=DAILY;UNTIL=20260110');
  });
});

describe('a DATE UNTIL already stored on a timed task', () => {
  it("is read as the end of that day in the user's zone", () => {
    const ics = cal(
      'BEGIN:VTODO',
      'UID:t',
      'DTSTAMP:20260101T000000Z',
      'DUE:20260110T020000Z',
      'RRULE:FREQ=DAILY;UNTIL=20260110',
      'SUMMARY:t',
      'END:VTODO',
    );
    expect(
      computeNextOccurrence(ics, null, '2026-01-10T02:00:00.000Z', chicago('2026-01-10T03:00:00Z'))
        ?.nextDue,
    ).toBe('2026-01-11T02:00:00.000Z');
  });
});
