// Pure helpers for the Calendar view's task and journal overlay layers.
// Kept free of React / DOM so they can be unit-tested — the timezone-sensitive
// date math here is load-bearing (tile placement + drag-to-reschedule).

import type { EventInput } from '@fullcalendar/core';
import type { Task, TaskJson, Note, NoteJson, CalendarTaskDate } from '@dave/shared';
import { dateInZone, displayZone, hasZoneDesignator, moveToDateInZone } from './timeZone';

/** The calendar day a Date falls on in `zone` (default: the display zone), as 'YYYY-MM-DD'. */
export function localDateStr(date: Date, zone: string = displayZone()): string {
  return dateInZone(date, zone);
}

/**
 * The day ('YYYY-MM-DD') an ISO date or datetime falls on, as the user sees it.
 *
 * An all-day value names its day outright, and so does a floating datetime (no
 * zone designator), which is wall-clock time wherever the user is. A zoned
 * datetime arrives from the backend as a UTC instant, whose first ten characters
 * are the *UTC* day: tomorrow for a task due this evening in the Americas,
 * yesterday for one this morning in Asia. It is placed in the display zone.
 */
export function dateOnly(iso: string, zone: string = displayZone()): string {
  if (!iso.includes('T') || !hasZoneDesignator(iso)) return iso.substring(0, 10);
  return dateInZone(iso, zone);
}

/**
 * Move an ISO value to another day, preserving any time of day. The day and time
 * are both those of the display zone, matching dateOnly: 20:00 stays 20:00,
 * including across a DST change.
 */
export function applyNewDate(iso: string, newDateStr: string, zone: string = displayZone()): string {
  const tIdx = iso.indexOf('T');
  if (tIdx === -1) return newDateStr;
  // No zone designator means the string is already wall-clock time.
  if (!hasZoneDesignator(iso)) return newDateStr + iso.substring(tIdx);
  return moveToDateInZone(iso, newDateStr, zone);
}

/** Parse a 'YYYY-MM-DD' string to a UTC epoch (midnight), timezone-independent. */
export function dateStrToUtc(dateStr: string): number {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(5, 7));
  const d = Number(dateStr.slice(8, 10));
  return Date.UTC(y, m - 1, d);
}

/** Add (or subtract) whole days to a 'YYYY-MM-DD' string. */
export function addDaysToDateStr(dateStr: string, days: number): string {
  // Do the arithmetic in UTC so the returned calendar date never drifts by a day
  // in eastern-hemisphere timezones (a local parse + toISOString() would).
  const dt = new Date(dateStrToUtc(dateStr));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().substring(0, 10);
}

/** Whole-day difference between two 'YYYY-MM-DD' strings (to − from). */
export function daysBetween(fromDateStr: string, toDateStr: string): number {
  return Math.round((dateStrToUtc(toDateStr) - dateStrToUtc(fromDateStr)) / 86_400_000);
}

/**
 * The `from`/`to` of a journals query that covers a calendar grid, given its
 * local first day and exclusive end day.
 *
 * The API reads both as whole UTC days. East of UTC the grid's first local
 * morning is still the previous UTC day, so start one day early; FullCalendar
 * ignores anything outside the grid. `to` needs nothing: the exclusive end day
 * already reaches past the last local evening west of UTC.
 */
export function journalQueryRange(
  gridStart: string,
  gridEnd: string,
): { from: string; to: string } {
  return { from: addDaysToDateStr(dateOnly(gridStart), -1), to: dateOnly(gridEnd) };
}

/**
 * The due date a task is shown with: its DUE, or for an active recurring task
 * without one, the date the server fills in (Task.fallbackDue).
 */
export function shownDue(task: Task): string | null {
  return task.data.due ?? task.fallbackDue;
}

/**
 * The task's data with its shown due in place of a missing DUE, for the views
 * that place a task on a date and let it be dragged to another. Dragging picks a
 * date, so saving it as the DUE is right there. Every other write must send
 * task.data, or the filled-in date would be saved as the task's DUE.
 */
export function withShownDue(task: Task): TaskJson {
  const due = shownDue(task);
  return due === task.data.due ? task.data : { ...task.data, due };
}

/**
 * Map a task to a FullCalendar all-day input per the configured date basis, or
 * null when the task lacks the anchor date(s). CANCELLED tasks are dropped.
 */
export function taskToFcEvent(
  task: Task,
  color: string,
  basis: CalendarTaskDate,
  zone: string = displayZone(),
): EventInput | null {
  if (task.data.status === 'CANCELLED') return null;
  const { dtstart, due } = withShownDue(task);

  let start: string;
  let end: string | undefined;
  if (basis === 'due') {
    if (!due) return null;
    start = dateOnly(due, zone);
  } else if (basis === 'dtstart') {
    if (!dtstart) return null;
    start = dateOnly(dtstart, zone);
  } else {
    // span: bar from start to due when both present; single marker otherwise
    if (dtstart && due) {
      start = dateOnly(dtstart, zone);
      end = addDaysToDateStr(dateOnly(due, zone), 1); // FC all-day end is exclusive
    } else if (dtstart) {
      start = dateOnly(dtstart, zone);
    } else if (due) {
      start = dateOnly(due, zone);
    } else {
      return null;
    }
  }

  return {
    id: `task::${task.data.uid}`,
    title: task.data.summary || '(No title)',
    start,
    end,
    allDay: true,
    backgroundColor: color,
    borderColor: color,
    textColor: '#ffffff',
    durationEditable: false, // no resize for tasks in v1
    extendedProps: { componentType: 'task', task },
  };
}

/** Map a journal (dated VJOURNAL) to a FullCalendar all-day input, or null if undated. */
export function journalToFcEvent(
  journal: Note,
  color: string,
  zone: string = displayZone(),
): EventInput | null {
  if (!journal.data.dtstart) return null;
  return {
    id: `journal::${journal.uid}`,
    title: journal.data.summary || '(Untitled)',
    start: dateOnly(journal.data.dtstart, zone),
    allDay: true,
    backgroundColor: color,
    borderColor: color,
    textColor: '#ffffff',
    durationEditable: false,
    extendedProps: { componentType: 'journal', journal },
  };
}

/**
 * Compute the new task fields after dragging its tile to `newStart` ('YYYY-MM-DD'),
 * per the configured date basis. Returns null when a span task has no anchor date
 * (the caller should revert the drag). Never mutates the input; time-of-day on any
 * datetime value is preserved.
 */
export function computeTaskDrop(
  data: TaskJson,
  basis: CalendarTaskDate,
  newStart: string,
): TaskJson | null {
  const next: TaskJson = { ...data };
  if (basis === 'due') {
    next.due = applyNewDate(data.due ?? newStart, newStart);
  } else if (basis === 'dtstart') {
    next.dtstart = applyNewDate(data.dtstart ?? newStart, newStart);
  } else {
    // span: shift both dates by the delta applied to the dragged anchor.
    const anchor = data.dtstart ?? data.due;
    if (!anchor) return null;
    const delta = daysBetween(dateOnly(anchor), newStart);
    if (data.dtstart) next.dtstart = applyNewDate(data.dtstart, addDaysToDateStr(dateOnly(data.dtstart), delta));
    if (data.due) next.due = applyNewDate(data.due, addDaysToDateStr(dateOnly(data.due), delta));
  }
  return next;
}

/**
 * The data a calendar drop on `basis` starts from. A recurring task without DUE
 * is placed at its filled-in due, but a drop only carries that due into the write
 * when the task has no start, or when the drop sets the due itself (where it
 * gives the new due the start's value type). Otherwise a drop by the start would
 * write the old filled-in due, and one by the span a due equal to the new start,
 * which RFC 5545 §3.8.2.3 forbids (#65).
 */
export function taskDropData(task: Task, basis: CalendarTaskDate): TaskJson {
  return basis === 'due' || !task.data.dtstart ? withShownDue(task) : task.data;
}

/** Compute the new journal fields after dragging its tile to `newStart`. */
export function computeJournalDrop(data: NoteJson, newStart: string): NoteJson {
  if (!data.dtstart) return data;
  return { ...data, dtstart: applyNewDate(data.dtstart, newStart) };
}
