import { describe, it, expect } from 'vitest';
import { computeNextOccurrence, rollForwardTask, type CompletionMoment } from '../lib/ical.js';
import type { TaskJson } from '@dave/shared';

function makeIcs(lines: string[]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    'BEGIN:VTODO',
    ...lines,
    'END:VTODO',
    'END:VCALENDAR',
  ].join('\r\n');
}

// Completed at midday UTC on `date`.
function on(date: string): CompletionMoment {
  return { at: Date.parse(`${date}T12:00:00Z`), timeZone: 'UTC' };
}

function baseTask(overrides: Partial<TaskJson> = {}): TaskJson {
  return {
    uid: 'test-uid',
    summary: 'Recurring task',
    description: '',
    status: 'COMPLETED',
    priority: null,
    dtstart: '2024-01-01',
    due: null,
    completed: '2024-01-01T12:00:00.000Z',
    percentComplete: 100,
    lastModified: null,
    categories: [],
    relations: [],
    collectionUrl: 'https://dav.example.com/cal/',
    alarms: [],
    rrule: 'FREQ=DAILY',
    ...overrides,
  };
}

// ── computeNextOccurrence ─────────────────────────────────────────────────────

describe('computeNextOccurrence', () => {
  it('returns next day for a daily task', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY',
    ]);
    const result = computeNextOccurrence(ics, null, null);
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBe('2024-01-02');
  });

  it('returns next week for a weekly task', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=WEEKLY',
    ]);
    const result = computeNextOccurrence(ics, null, null);
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBe('2024-01-08');
  });

  it('returns next month for a monthly task', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240115',
      'RRULE:FREQ=MONTHLY',
    ]);
    const result = computeNextOccurrence(ics, null, null);
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBe('2024-02-15');
  });

  it('returns null when COUNT=1 (only one occurrence)', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY;COUNT=1',
    ]);
    const result = computeNextOccurrence(ics, null, null);
    expect(result).toBeNull();
  });

  it('returns next when COUNT=2', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY;COUNT=2',
    ]);
    const result = computeNextOccurrence(ics, null, null);
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBe('2024-01-02');
  });

  it('returns null when UNTIL has already passed (is equal to DTSTART)', () => {
    // UNTIL=DTSTART means DTSTART is the only occurrence.
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY;UNTIL=20240101',
    ]);
    const result = computeNextOccurrence(ics, null, null);
    expect(result).toBeNull();
  });

  it('returns next when UNTIL is in the future', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY;UNTIL=20241231',
    ]);
    const result = computeNextOccurrence(ics, null, null);
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBe('2024-01-02');
  });

  it('preserves DTSTART→DUE offset on roll-forward', () => {
    // DTSTART=Mon Jan 1, DUE=Wed Jan 3 (delta = 2 days)
    // Next DTSTART = Jan 8; next DUE should be Jan 10
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'DUE;VALUE=DATE:20240103',
      'RRULE:FREQ=WEEKLY',
    ]);
    const result = computeNextOccurrence(ics, null, '2024-01-03');
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBe('2024-01-08');
    expect(result!.nextDue).toBe('2024-01-10');
  });

  it('handles DUE-only task (no DTSTART)', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DUE;VALUE=DATE:20240101',
      'RRULE:FREQ=WEEKLY',
    ]);
    const result = computeNextOccurrence(ics, null, '2024-01-01');
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBeNull();
    expect(result!.nextDue).toBe('2024-01-08');
  });

  it('returns null for DUE-only task with COUNT=1', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DUE;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY;COUNT=1',
    ]);
    const result = computeNextOccurrence(ics, null, '2024-01-01');
    expect(result).toBeNull();
  });

  it('returns null when rawIcs has no RRULE', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
    ]);
    const result = computeNextOccurrence(ics, null, null);
    expect(result).toBeNull();
  });

  it('returns null for malformed ICS', () => {
    const result = computeNextOccurrence('NOT ICS', null, null);
    expect(result).toBeNull();
  });
});

// ── rollForwardTask ───────────────────────────────────────────────────────────

describe('rollForwardTask', () => {
  it('advances DTSTART and resets status on roll-forward', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY',
    ]);
    const task = baseTask({ dtstart: '2024-01-01', rrule: 'FREQ=DAILY' });
    const rolled = rollForwardTask(task, ics);
    expect(rolled).not.toBeNull();
    expect(rolled!.dtstart).toBe('2024-01-02');
    expect(rolled!.status).toBe('NEEDS-ACTION');
    expect(rolled!.percentComplete).toBe(0);
    expect(rolled!.completed).toBeNull();
  });

  it('returns null for task without RRULE', () => {
    const ics = makeIcs(['UID:test-uid', 'DTSTART;VALUE=DATE:20240101']);
    const task = baseTask({ rrule: null });
    expect(rollForwardTask(task, ics)).toBeNull();
  });

  it('returns null when COUNT=1 (last occurrence)', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY;COUNT=1',
    ]);
    const task = baseTask({ rrule: 'FREQ=DAILY;COUNT=1' });
    expect(rollForwardTask(task, ics)).toBeNull();
  });

  it('decrements COUNT on each roll-forward', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY;COUNT=3',
    ]);
    const task = baseTask({ dtstart: '2024-01-01', rrule: 'FREQ=DAILY;COUNT=3' });
    const rolled = rollForwardTask(task, ics);
    expect(rolled).not.toBeNull();
    expect(rolled!.rrule).toBe('FREQ=DAILY;COUNT=2');
    expect(rolled!.dtstart).toBe('2024-01-02');
  });

  it('second roll-forward from COUNT=2 returns null (last occurrence)', () => {
    // Simulate the second completion: task now has DTSTART=Jan2, COUNT=2
    const ics2 = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240102',
      'RRULE:FREQ=DAILY;COUNT=2',
    ]);
    const task2 = baseTask({ dtstart: '2024-01-02', rrule: 'FREQ=DAILY;COUNT=2' });
    const rolled2 = rollForwardTask(task2, ics2);
    expect(rolled2).not.toBeNull();
    expect(rolled2!.rrule).toBe('FREQ=DAILY;COUNT=1');
    expect(rolled2!.dtstart).toBe('2024-01-03');

    // Third completion: COUNT=1, no more
    const ics3 = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240103',
      'RRULE:FREQ=DAILY;COUNT=1',
    ]);
    const task3 = baseTask({ dtstart: '2024-01-03', rrule: 'FREQ=DAILY;COUNT=1' });
    expect(rollForwardTask(task3, ics3)).toBeNull();
  });

  it('does not modify COUNT when UNTIL is used', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY;UNTIL=20241231',
    ]);
    const task = baseTask({ dtstart: '2024-01-01', rrule: 'FREQ=DAILY;UNTIL=20241231' });
    const rolled = rollForwardTask(task, ics);
    expect(rolled).not.toBeNull();
    expect(rolled!.rrule).toBe('FREQ=DAILY;UNTIL=20241231');
  });

  it('preserves DUE offset', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'DUE;VALUE=DATE:20240103',
      'RRULE:FREQ=WEEKLY',
    ]);
    const task = baseTask({
      dtstart: '2024-01-01',
      due: '2024-01-03',
      rrule: 'FREQ=WEEKLY',
    });
    const rolled = rollForwardTask(task, ics);
    expect(rolled).not.toBeNull();
    expect(rolled!.dtstart).toBe('2024-01-08');
    expect(rolled!.due).toBe('2024-01-10');
  });

  // A DUE equal to DTSTART breaks RFC 5545 §3.8.2.3, and the user never set one (#65).
  it('rolls a task with a start and no due forward without adding a due', () => {
    const ics = makeIcs(['UID:test-uid', 'DTSTART;VALUE=DATE:20240101', 'RRULE:FREQ=WEEKLY']);
    const task = baseTask({ dtstart: '2024-01-01', due: null, rrule: 'FREQ=WEEKLY' });
    const rolled = rollForwardTask(task, ics);
    expect(rolled!.dtstart).toBe('2024-01-08');
    expect(rolled!.due).toBeNull();
  });

  it('handles DST transition (spring forward) without losing a day', () => {
    // Weekly task crossing the US spring-forward (2024-03-10 in America/New_York).
    // All-day tasks should not be affected by DST at all.
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240304',
      'RRULE:FREQ=WEEKLY',
    ]);
    const task = baseTask({ dtstart: '2024-03-04', rrule: 'FREQ=WEEKLY' });
    const rolled = rollForwardTask(task, ics);
    expect(rolled).not.toBeNull();
    // Should be exactly 7 days later, not 6 or 8.
    expect(rolled!.dtstart).toBe('2024-03-11');
  });

  it('preserves all other task fields on roll-forward', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY',
    ]);
    const task = baseTask({
      summary: 'Take medication',
      description: 'One pill per day',
      priority: 1,
      categories: ['health'],
      rrule: 'FREQ=DAILY',
    });
    const rolled = rollForwardTask(task, ics)!;
    expect(rolled.summary).toBe('Take medication');
    expect(rolled.description).toBe('One pill per day');
    expect(rolled.priority).toBe(1);
    expect(rolled.categories).toEqual(['health']);
    expect(rolled.rrule).toBe('FREQ=DAILY');
  });

  it('skips past overdue occurrences when completed today', () => {
    // Daily task anchored 3 days ago; completing it today should land tomorrow.
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY',
    ]);
    const task = baseTask({ dtstart: '2024-01-01', rrule: 'FREQ=DAILY' });
    // Completing on 2024-01-04 (3 days after anchor): next should be 2024-01-05.
    const rolled = rollForwardTask(task, ics, on('2024-01-04'));
    expect(rolled).not.toBeNull();
    expect(rolled!.dtstart).toBe('2024-01-05');
  });

  it('still advances by one when completed on its DTSTART (normal case)', () => {
    // Completing a task on its due date: next should still be +1 period.
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY',
    ]);
    const task = baseTask({ dtstart: '2024-01-01', rrule: 'FREQ=DAILY' });
    const rolled = rollForwardTask(task, ics, on('2024-01-01'));
    expect(rolled).not.toBeNull();
    expect(rolled!.dtstart).toBe('2024-01-02');
  });
});

// ── computeNextOccurrence on completion ──────────────────────────────────────────

describe('computeNextOccurrence on completion', () => {
  it('skips to the first day after the completion day when that is later', () => {
    // Daily task anchored 2024-01-01, completed on 2024-01-05 → next = 2024-01-06.
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=DAILY',
    ]);
    const result = computeNextOccurrence(ics, null, null, on('2024-01-05'));
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBe('2024-01-06');
  });

  it('advances one step from the anchor when completed before it', () => {
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240105',
      'RRULE:FREQ=DAILY',
    ]);
    const result = computeNextOccurrence(ics, null, null, on('2024-01-01'));
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBe('2024-01-06');
  });

  it('a weekly task completed late lands on the next occurrence after that day', () => {
    // Weekly task anchored on Monday 2024-01-01, completed on Sunday 2024-01-07
    // → the next Monday, 2024-01-08.
    const ics = makeIcs([
      'UID:test-uid',
      'DTSTART;VALUE=DATE:20240101',
      'RRULE:FREQ=WEEKLY',
    ]);
    const result = computeNextOccurrence(ics, null, null, on('2024-01-07'));
    expect(result).not.toBeNull();
    expect(result!.nextDtstart).toBe('2024-01-08');
  });
});

// A floating time means that wall-clock time wherever the user is, so the
// cut-off reads it in the user's zone. Results stay in the existing floating
// convention, an instant in the server process's zone, so read them back with
// local getters.
describe('computeNextOccurrence: floating times on completion', () => {
  const CHICAGO = 'America/Chicago';

  function floatingDaily(due: string): string {
    return makeIcs(['UID:test-uid', `DUE:${due}`, 'RRULE:FREQ=DAILY']);
  }

  function nextLocal(ics: string, due: Date, at: string): [number, number] {
    const result = computeNextOccurrence(ics, null, due.toISOString(), {
      at: Date.parse(at),
      timeZone: CHICAGO,
    });
    const next = new Date(result!.nextDue!);
    return [next.getDate(), next.getHours()];
  }

  it('an evening occurrence today is next, read in the user\'s zone', () => {
    // Daily at 20:00 floating, due the 20th, completed at 19:00 CST on the 22nd
    // (01:00 UTC on the 23rd, after 20:00 read as UTC).
    const ics = floatingDaily('20261220T200000');
    expect(nextLocal(ics, new Date(2026, 11, 20, 20), '2026-12-23T01:00:00Z')).toEqual([22, 20]);
  });

  it('on the day DST starts, 09:00 counts as started from 09:00 CDT', () => {
    const ics = floatingDaily('20260306T090000');
    const due = new Date(2026, 2, 6, 9);
    // 08:30 CDT: today's 09:00 is still ahead.
    expect(nextLocal(ics, due, '2026-03-08T13:30:00Z')).toEqual([8, 9]);
    // 09:30 CDT (still before 09:00 at the CST offset): it has started.
    expect(nextLocal(ics, due, '2026-03-08T14:30:00Z')).toEqual([9, 9]);
  });
});
