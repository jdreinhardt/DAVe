import { describe, it, expect } from 'vitest';
import type { Task, TaskJson, Note, NoteJson } from '@dave/shared';
import {
  dateOnly,
  applyNewDate,
  dateStrToUtc,
  addDaysToDateStr,
  daysBetween,
  journalQueryRange,
  taskToFcEvent,
  journalToFcEvent,
  computeTaskDrop,
  computeJournalDrop,
  shownDue,
  withShownDue,
  taskDropData,
} from '../lib/calendarLayers';

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeTaskData(partial: Partial<TaskJson> = {}): TaskJson {
  return {
    uid: 'task-1',
    summary: 'Task',
    description: '',
    status: 'NEEDS-ACTION',
    priority: null,
    dtstart: null,
    due: null,
    completed: null,
    percentComplete: null,
    lastModified: null,
    categories: [],
    relations: [],
    collectionUrl: 'https://dav.test/cal/work/',
    alarms: [],
    rrule: null,
    ...partial,
  };
}

function makeTask(partial: Partial<TaskJson> = {}, fallbackDue: string | null = null): Task {
  return {
    uid: 'task-1',
    etag: '"etag"',
    collectionUrl: 'https://dav.test/cal/work/',
    collectionId: 'work',
    data: makeTaskData(partial),
    fallbackDue,
  };
}

function makeNote(partial: Partial<NoteJson> = {}): Note {
  return {
    uid: 'journal-1',
    etag: '"etag"',
    collectionUrl: 'https://dav.test/cal/work/',
    collectionId: 'work',
    data: {
      uid: 'journal-1',
      summary: 'Journal',
      description: '',
      dtstart: '2024-01-15',
      lastModified: null,
      categories: [],
      relations: [],
      collectionUrl: 'https://dav.test/cal/work/',
      ...partial,
    },
  };
}

// ── Date primitives ─────────────────────────────────────────────────────────

describe('dateOnly', () => {
  it('takes the date portion of a date or datetime', () => {
    expect(dateOnly('2024-01-15')).toBe('2024-01-15');
    expect(dateOnly('2024-01-15T09:30:00')).toBe('2024-01-15');
    expect(dateOnly('2024-01-15T09:30:00Z')).toBe('2024-01-15');
  });
  // The suite runs in America/New_York (see vitest.config.ts).
  it('uses the local day, not the UTC day, for an instant', () => {
    expect(dateOnly('2024-01-16T01:00:00.000Z')).toBe('2024-01-15'); // 20:00 EST
    expect(dateOnly('2024-07-16T03:59:00.000Z')).toBe('2024-07-15'); // 23:59 EDT
    expect(dateOnly('2024-07-16T04:00:00.000Z')).toBe('2024-07-16'); // 00:00 EDT
    expect(dateOnly('2024-01-15T09:30:00+05:00')).toBe('2024-01-14'); // 23:30 EST
  });
});

describe('applyNewDate', () => {
  it('swaps a date-only value wholesale', () => {
    expect(applyNewDate('2024-01-15', '2024-02-20')).toBe('2024-02-20');
  });
  it('preserves the time component of a datetime', () => {
    expect(applyNewDate('2024-01-15T09:30:00', '2024-02-20')).toBe('2024-02-20T09:30:00');
  });
  it('moves an instant to the new local day', () => {
    expect(applyNewDate('2024-01-15T09:30:00Z', '2024-02-20')).toBe('2024-02-20T09:30:00.000Z');
    // 20:00 EST on the 15th, already the 16th in UTC, stays 20:00 on the 20th.
    expect(applyNewDate('2024-01-16T01:00:00.000Z', '2024-02-20')).toBe('2024-02-21T01:00:00.000Z');
    // 23:30 EST on the 14th.
    expect(applyNewDate('2024-01-15T09:30:00+05:00', '2024-02-20')).toBe('2024-02-21T04:30:00.000Z');
  });
  it('keeps the local time of day across a DST change', () => {
    // 20:00 EST (UTC-5) before the change, 20:00 EDT (UTC-4) after it.
    expect(applyNewDate('2024-03-09T01:00:00.000Z', '2024-03-12')).toBe('2024-03-13T00:00:00.000Z');
  });
});

describe('addDaysToDateStr (timezone-independent)', () => {
  it('adds within a month', () => {
    expect(addDaysToDateStr('2024-01-01', 1)).toBe('2024-01-02');
  });
  it('crosses a leap-day boundary', () => {
    expect(addDaysToDateStr('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDaysToDateStr('2024-02-29', 1)).toBe('2024-03-01');
  });
  it('crosses a year boundary', () => {
    expect(addDaysToDateStr('2024-12-31', 1)).toBe('2025-01-01');
  });
  it('is unaffected by DST transitions', () => {
    // US spring-forward (2024-03-10) and fall-back (2024-11-03)
    expect(addDaysToDateStr('2024-03-10', 1)).toBe('2024-03-11');
    expect(addDaysToDateStr('2024-11-03', 1)).toBe('2024-11-04');
  });
  it('subtracts with negative days', () => {
    expect(addDaysToDateStr('2024-01-01', -1)).toBe('2023-12-31');
  });
});

describe('daysBetween', () => {
  it('counts whole days forward and backward', () => {
    expect(daysBetween('2024-01-01', '2024-01-02')).toBe(1);
    expect(daysBetween('2024-01-05', '2024-01-01')).toBe(-4);
  });
  it('crosses month and DST boundaries correctly', () => {
    expect(daysBetween('2024-01-31', '2024-02-01')).toBe(1);
    expect(daysBetween('2024-03-09', '2024-03-11')).toBe(2); // spans US DST
  });
  it('round-trips with dateStrToUtc', () => {
    expect(dateStrToUtc('2024-01-02') - dateStrToUtc('2024-01-01')).toBe(86_400_000);
  });
});

describe('journalQueryRange', () => {
  // The API's bounds: from 00:00:00.000Z to 23:59:59.999Z, both inclusive.
  const covers = (range: { from: string; to: string }, instant: string) =>
    Date.parse(`${range.from}T00:00:00.000Z`) <= Date.parse(instant) &&
    Date.parse(instant) <= Date.parse(`${range.to}T23:59:59.999Z`);

  it('covers the whole grid from the easternmost to the westernmost zone', () => {
    // A grid showing 29 November to 9 January; the end day is exclusive.
    const range = journalQueryRange('2026-11-29', '2027-01-10');
    expect(covers(range, '2026-11-29T00:00:00+14:00')).toBe(true);
    expect(covers(range, '2027-01-09T23:59:59-12:00')).toBe(true);
  });
});

// ── taskToFcEvent ────────────────────────────────────────────────────────────

describe('taskToFcEvent', () => {
  it('drops CANCELLED tasks', () => {
    expect(taskToFcEvent(makeTask({ status: 'CANCELLED', due: '2024-01-15' }), '#fff', 'due')).toBeNull();
  });

  describe("basis 'due'", () => {
    it('places on the due date', () => {
      const ev = taskToFcEvent(makeTask({ due: '2024-01-15' }), '#abc', 'due');
      expect(ev).toMatchObject({ id: 'task::task-1', start: '2024-01-15', allDay: true });
      expect(ev?.end).toBeUndefined();
      expect(ev?.extendedProps?.componentType).toBe('task');
    });
    it('omits a task with no due date', () => {
      expect(taskToFcEvent(makeTask({ dtstart: '2024-01-10', due: null }), '#abc', 'due')).toBeNull();
    });
  });

  describe("basis 'dtstart'", () => {
    it('places on the start date', () => {
      const ev = taskToFcEvent(makeTask({ dtstart: '2024-01-10' }), '#abc', 'dtstart');
      expect(ev?.start).toBe('2024-01-10');
    });
    it('omits a task with no start date', () => {
      expect(taskToFcEvent(makeTask({ due: '2024-01-15', dtstart: null }), '#abc', 'dtstart')).toBeNull();
    });
  });

  describe("basis 'span'", () => {
    it('spans start→due with an exclusive end (due + 1 day)', () => {
      const ev = taskToFcEvent(makeTask({ dtstart: '2024-01-10', due: '2024-01-15' }), '#abc', 'span');
      expect(ev?.start).toBe('2024-01-10');
      expect(ev?.end).toBe('2024-01-16');
    });
    it('renders a single marker when only one date is present', () => {
      expect(taskToFcEvent(makeTask({ dtstart: '2024-01-10', due: null }), '#abc', 'span'))
        .toMatchObject({ start: '2024-01-10', end: undefined });
      expect(taskToFcEvent(makeTask({ dtstart: null, due: '2024-01-15' }), '#abc', 'span'))
        .toMatchObject({ start: '2024-01-15', end: undefined });
    });
    it('omits a task with neither date', () => {
      expect(taskToFcEvent(makeTask({ dtstart: null, due: null }), '#abc', 'span')).toBeNull();
    });
  });

  it('places an evening task on its local day, not the UTC one', () => {
    // 09:00 EST on the 10th until 20:00 EST on the 15th.
    const task = makeTask({ dtstart: '2024-01-10T14:00:00.000Z', due: '2024-01-16T01:00:00.000Z' });
    expect(taskToFcEvent(task, '#abc', 'due')?.start).toBe('2024-01-15');
    expect(taskToFcEvent(task, '#abc', 'span')).toMatchObject({
      start: '2024-01-10',
      end: '2024-01-16',
    });
  });

  it('falls back to a placeholder title', () => {
    const ev = taskToFcEvent(makeTask({ summary: '', due: '2024-01-15' }), '#abc', 'due');
    expect(ev?.title).toBe('(No title)');
  });

  it('places a recurring task without a DUE on its filled-in due', () => {
    const task = makeTask({ rrule: 'FREQ=DAILY', due: null }, '2024-01-15');
    expect(taskToFcEvent(task, '#abc', 'due')?.start).toBe('2024-01-15');
    expect(taskToFcEvent(task, '#abc', 'span')?.start).toBe('2024-01-15');
  });
});

// ── shownDue / withShownDue ──────────────────────────────────────────────────

describe('shownDue', () => {
  it('is the DUE when there is one, else the filled-in due', () => {
    expect(shownDue(makeTask({ due: '2024-01-15' }, null))).toBe('2024-01-15');
    expect(shownDue(makeTask({ due: null }, '2024-01-20'))).toBe('2024-01-20');
    expect(shownDue(makeTask({ due: null }, null))).toBeNull();
  });

  // An optimistic write replaces data but keeps the old fallbackDue; the new DUE wins.
  it('prefers a DUE over a stale filled-in due', () => {
    expect(shownDue(makeTask({ due: '2024-02-01' }, '2024-01-20'))).toBe('2024-02-01');
  });
});

describe('withShownDue', () => {
  it('fills a missing DUE with the filled-in due, leaving task.data alone', () => {
    const task = makeTask({ due: null }, '2024-01-20');
    expect(withShownDue(task).due).toBe('2024-01-20');
    expect(task.data.due).toBeNull();
  });

  it('is task.data itself when nothing is filled in', () => {
    const task = makeTask({ due: '2024-01-15' }, null);
    expect(withShownDue(task)).toBe(task.data);
  });
});

// ── journalToFcEvent ─────────────────────────────────────────────────────────

describe('journalToFcEvent', () => {
  it('places a dated journal on its DTSTART date', () => {
    const ev = journalToFcEvent(makeNote({ dtstart: '2024-01-15T08:00:00' }), '#123');
    expect(ev).toMatchObject({ id: 'journal::journal-1', start: '2024-01-15', allDay: true });
    expect(ev?.extendedProps?.componentType).toBe('journal');
  });
  it('places an evening journal on its local day', () => {
    const ev = journalToFcEvent(makeNote({ dtstart: '2024-01-16T01:00:00.000Z' }), '#123');
    expect(ev?.start).toBe('2024-01-15');
  });
  it('omits an undated (note) entry', () => {
    expect(journalToFcEvent(makeNote({ dtstart: null }), '#123')).toBeNull();
  });
  it('falls back to a placeholder title', () => {
    expect(journalToFcEvent(makeNote({ summary: '' }), '#123')?.title).toBe('(Untitled)');
  });
});

// ── computeTaskDrop ──────────────────────────────────────────────────────────

describe('computeTaskDrop', () => {
  // The filled-in due of a timed start is that start: a drag keeps its time.
  it('dragging a task shown by its filled-in due writes that due on the new day', () => {
    const task = makeTask(
      { rrule: 'FREQ=DAILY', dtstart: '2024-01-10T14:00:00', due: null },
      '2024-01-10T14:00:00',
    );
    expect(computeTaskDrop(withShownDue(task), 'due', '2024-02-20')!.due).toBe('2024-02-20T14:00:00');
  });
  it("basis 'due' sets the due date, preserving time-of-day", () => {
    expect(computeTaskDrop(makeTaskData({ due: '2024-01-15' }), 'due', '2024-02-20')!.due).toBe('2024-02-20');
    expect(computeTaskDrop(makeTaskData({ due: '2024-01-15T14:00:00' }), 'due', '2024-02-20')!.due)
      .toBe('2024-02-20T14:00:00');
  });
  it("basis 'due' fills in a due date when none existed", () => {
    expect(computeTaskDrop(makeTaskData({ due: null }), 'due', '2024-02-20')!.due).toBe('2024-02-20');
  });
  it("basis 'dtstart' sets the start date", () => {
    expect(computeTaskDrop(makeTaskData({ dtstart: '2024-01-10' }), 'dtstart', '2024-02-20')!.dtstart)
      .toBe('2024-02-20');
  });

  it("basis 'span' shifts both dates by the same delta, preserving the gap and times", () => {
    const out = computeTaskDrop(
      makeTaskData({ dtstart: '2024-01-10T09:00:00', due: '2024-01-15T17:00:00' }),
      'span',
      '2024-01-12', // dragged the start anchor +2 days
    )!;
    expect(out.dtstart).toBe('2024-01-12T09:00:00');
    expect(out.due).toBe('2024-01-17T17:00:00');
  });
  it('lands an evening task on the day it was dropped, in every basis', () => {
    const task = makeTask({ dtstart: '2024-01-11T01:00:00.000Z', due: '2024-01-16T01:00:00.000Z' });
    for (const basis of ['due', 'dtstart', 'span'] as const) {
      const data = computeTaskDrop(task.data, basis, '2024-02-20')!;
      expect(taskToFcEvent({ ...task, data }, '#abc', basis)?.start).toBe('2024-02-20');
    }
  });
  it("basis 'span' shifts a single-date task", () => {
    expect(computeTaskDrop(makeTaskData({ dtstart: '2024-01-10', due: null }), 'span', '2024-01-14')!.dtstart)
      .toBe('2024-01-14');
  });
  it("basis 'span' returns null when the task has no anchor date", () => {
    expect(computeTaskDrop(makeTaskData({ dtstart: null, due: null }), 'span', '2024-01-14')).toBeNull();
  });

  it('does not mutate the input', () => {
    const input = makeTaskData({ due: '2024-01-15' });
    computeTaskDrop(input, 'due', '2024-02-20');
    expect(input.due).toBe('2024-01-15');
  });
});

describe('taskDropData', () => {
  // A recurring task with a start and no due, placed at its start (#65).
  const START = '2024-01-10T14:00:00';
  const startOnly = () => makeTask({ rrule: 'FREQ=WEEKLY', dtstart: START, due: null }, START);

  it('a drop by start or span moves the start and adds no due', () => {
    for (const basis of ['dtstart', 'span'] as const) {
      const next = computeTaskDrop(taskDropData(startOnly(), basis), basis, '2024-01-12')!;
      expect(next.dtstart).toBe('2024-01-12T14:00:00');
      expect(next.due).toBeNull();
    }
  });

  it('a drop by due sets a due of the start\'s value type', () => {
    const next = computeTaskDrop(taskDropData(startOnly(), 'due'), 'due', '2024-01-12')!;
    expect(next.dtstart).toBe('2024-01-10T14:00:00');
    expect(next.due).toBe('2024-01-12T14:00:00');
  });

  it('a task with no dates moves by its filled-in due on any basis', () => {
    const undated = makeTask({ rrule: 'FREQ=WEEKLY' }, '2024-01-10');
    expect(computeTaskDrop(taskDropData(undated, 'span'), 'span', '2024-01-12')!.due).toBe(
      '2024-01-12',
    );
  });
});

// ── computeJournalDrop ───────────────────────────────────────────────────────

describe('computeJournalDrop', () => {
  it('moves DTSTART to the dropped day, preserving time', () => {
    expect(computeJournalDrop(makeNote({ dtstart: '2024-01-15' }).data, '2024-03-01').dtstart)
      .toBe('2024-03-01');
    expect(computeJournalDrop(makeNote({ dtstart: '2024-01-15T08:30:00' }).data, '2024-03-01').dtstart)
      .toBe('2024-03-01T08:30:00');
  });
  it('leaves an undated entry unchanged', () => {
    const data = makeNote({ dtstart: null }).data;
    expect(computeJournalDrop(data, '2024-03-01').dtstart).toBeNull();
  });
  it('does not mutate the input', () => {
    const data = makeNote({ dtstart: '2024-01-15' }).data;
    computeJournalDrop(data, '2024-03-01');
    expect(data.dtstart).toBe('2024-01-15');
  });
});
