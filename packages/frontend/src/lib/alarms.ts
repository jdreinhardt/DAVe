import type { AlarmAction, AlarmJson } from '@dave/shared';
import { formatDateTime, formatTimeText } from './dateFormat';
import type { DateFormat } from './dateFormat';

// Alarm editing shared by the event and task forms. The forms can create and edit
// "N units before the start" alarms, and on a task "N units before the due date"
// (on an all-day task or event, a time on a day near the date it counts from).
// Anything else the server returned (an absolute trigger, a compound duration like
// -PT1H30M) is kept as it came and shown read-only, so saving the form writes its
// trigger, action and description back unchanged. A NONE alarm (another client's
// "no alert" placeholder) isn't shown at all, but is still saved back.

export type TriggerUnit = 'minutes' | 'hours' | 'days' | 'weeks';

/** What a relative trigger counts from: the TRIGGER's RELATED parameter. */
export type AlarmAnchor = 'START' | 'END';

export interface AlarmDraft {
  action: AlarmAction;
  /** 'relative': editable N-units trigger. 'fixed': read-only, saved as `original`. */
  triggerType: 'relative' | 'fixed';
  n: number;
  unit: TriggerUnit;
  before: boolean;
  related: AlarmAnchor;
  description: string;
  original: AlarmJson | null;
}

/**
 * A new reminder: 15 minutes before a timed date, or 09:00 on the day of an
 * all-day one (see "All-day anchors" below).
 */
export function newAlarmDraft(related: AlarmAnchor = 'START', allDay = false): AlarmDraft {
  return {
    action: 'DISPLAY',
    triggerType: 'relative',
    ...defaultTiming(allDay),
    related,
    description: '',
    original: null,
  };
}

type Timing = Pick<AlarmDraft, 'n' | 'unit' | 'before'>;

function defaultTiming(allDay: boolean): Timing {
  return allDay
    ? dayTimeToTiming(0, ALL_DAY_DEFAULT_TIME)
    : { n: 15, unit: 'minutes', before: true };
}

/**
 * A new reminder the user hasn't touched, given the default for the task's other
 * date type, follows the all-day switch. Anything else is kept as it is.
 */
export function followAllDay(draft: AlarmDraft, allDay: boolean): AlarmDraft {
  if (draft.original || draft.triggerType !== 'relative') return draft;
  const was = defaultTiming(!allDay);
  if (draft.n !== was.n || draft.unit !== was.unit || draft.before !== was.before) return draft;
  return { ...draft, ...defaultTiming(allDay) };
}

// ── All-day anchors ──────────────────────────────────────────────────────────
//
// An all-day due or start (a DATE) counts from midnight at the start of its day,
// so "15 minutes before due" fires at 23:45 the night before (#54). On an
// all-day task the form shows a relative reminder as a time on a day relative to
// that date ("09:00 day of due", "21:00 day before due") and edits it that way.
// It is still stored as a duration from midnight (09:00 on the day is PT9H), so
// it moves with the date when the task is rescheduled, and other clients read it
// the same.

/** When a new reminder on an all-day date fires: 09:00 on the day. */
export const ALL_DAY_DEFAULT_TIME = '09:00';

const DAY_MINUTES = 24 * 60;
const WEEK_MINUTES = 7 * DAY_MINUTES;

/** A draft's trigger in minutes from its anchor, negative before it. */
function timingMinutes({ n, unit, before }: Timing): number {
  const per = { minutes: 1, hours: 60, days: DAY_MINUTES, weeks: WEEK_MINUTES }[unit];
  return (before ? -1 : 1) * n * per;
}

/**
 * A trigger offset from an all-day date's midnight as a day relative to that
 * date (0 the day of, -1 the day before) and an 'HH:mm' time on it.
 */
export function minutesToDayTime(minutes: number): { day: number; time: string } {
  const day = Math.floor(minutes / DAY_MINUTES);
  const rest = minutes - day * DAY_MINUTES;
  const hh = String(Math.floor(rest / 60)).padStart(2, '0');
  const mm = String(rest % 60).padStart(2, '0');
  return { day, time: `${hh}:${mm}` };
}

/** A draft's timing as a day and time, for the all-day editor. */
export function draftDayTime(draft: AlarmDraft): { day: number; time: string } {
  return minutesToDayTime(timingMinutes(draft));
}

/** The timing that fires at `time` on `day` (relative to an all-day date), in its largest unit. */
export function dayTimeToTiming(day: number, time: string): Timing {
  const [h, m] = time.split(':').map(Number);
  const minutes = day * DAY_MINUTES + (h ?? 0) * 60 + (m ?? 0);
  const abs = Math.abs(minutes);
  const before = minutes < 0;
  if (abs === 0) return { n: 0, unit: 'minutes', before };
  if (abs % WEEK_MINUTES === 0) return { n: abs / WEEK_MINUTES, unit: 'weeks', before };
  if (abs % DAY_MINUTES === 0) return { n: abs / DAY_MINUTES, unit: 'days', before };
  if (abs % 60 === 0) return { n: abs / 60, unit: 'hours', before };
  return { n: abs, unit: 'minutes', before };
}

/**
 * A day relative to an all-day date: "day of", "day before", "2 days before",
 * "day after". An event's reminder names no date after it, so its own day is
 * "on the day".
 */
export function allDayDayLabel(day: number, item: 'event' | 'task' = 'task'): string {
  if (day === 0) return item === 'event' ? 'on the day' : 'day of';
  const n = Math.abs(day);
  const side = day < 0 ? 'before' : 'after';
  return n === 1 ? `day ${side}` : `${n} days ${side}`;
}

/**
 * Is a reminder counting from `related` shown and edited as a time on a day? On
 * an all-day task both dates are days. On an all-day event only the start is:
 * DTEND is the midnight after the last day, so "09:00 day of end" would name the
 * wrong day, and an end-relative reminder (which DAVe never creates) keeps its
 * duration label.
 */
export function showsAsDayTime(
  allDay: boolean,
  related: AlarmAnchor | undefined,
  item: 'event' | 'task',
): boolean {
  return allDay && (item === 'task' || related !== 'END');
}

/** The days the all-day editor offers: the day of through a week before, plus the current one. */
export function allDayDayChoices(current: number): number[] {
  const days = [0, -1, -2, -3, -4, -5, -6, -7];
  if (!days.includes(current)) days.push(current);
  return days.sort((a, b) => b - a);
}

// ── Task alarm anchors ───────────────────────────────────────────────────────
//
// A task's relative alarm needs the date it counts from: RELATED=START needs a
// DTSTART and RELATED=END a DUE (RFC 5545 §3.8.6.3). Most tasks have only a due
// date, so a task alarm counts from that unless the task has none. Events always
// have a start and keep counting from it.

/** Which of a task's dates are set. */
export interface TaskDates {
  start: boolean;
  due: boolean;
}

/** What a new task alarm counts from: the due date, else the start; null with neither. */
export function defaultTaskAnchor(dates: TaskDates): AlarmAnchor | null {
  if (dates.due) return 'END';
  if (dates.start) return 'START';
  return null;
}

/** The anchors a task alarm can count from: the dates it has, plus the one it uses now. */
export function taskAnchorChoices(current: AlarmAnchor, dates: TaskDates): AlarmAnchor[] {
  return (['END', 'START'] as const).filter(
    (a) => a === current || (a === 'END' ? dates.due : dates.start),
  );
}

/** The form's name for an anchor's date. */
export function taskAnchorDate(anchor: AlarmAnchor): string {
  return anchor === 'END' ? 'due date' : 'start date';
}

/** Is this a relative alarm that counts from a date the task doesn't have? */
export function anchorMissing(draft: AlarmDraft, dates: TaskDates): boolean {
  if (isPlaceholderAlarm(draft)) return false;
  // A read-only (fixed) draft can still be relative: a compound duration.
  if (
    draft.triggerType === 'fixed' &&
    draft.original &&
    isAbsoluteTrigger(draft.original.trigger)
  ) {
    return false;
  }
  return draft.related === 'END' ? !dates.due : !dates.start;
}

/**
 * What to do about an alarm with no date to count from. 'block' (refuse the save)
 * when this edit made it so: the alarm is new, its timing was edited, or the date
 * it counts from was cleared. 'warn' when it came that way from the server
 * (another client wrote it): refusing an unrelated edit over it would leave the
 * user stuck, and the alarm is written back as it was.
 */
export function anchorProblem(
  draft: AlarmDraft,
  dates: TaskDates,
  loaded: TaskDates,
): 'block' | 'warn' | null {
  if (!anchorMissing(draft, dates)) return null;
  if (!draft.original) return 'block';
  const hadDate = draft.related === 'END' ? loaded.due : loaded.start;
  return hadDate || timingEdited(draft) ? 'block' : 'warn';
}

function timingEdited(draft: AlarmDraft): boolean {
  if (draft.triggerType === 'fixed' || !draft.original) return false;
  const was = alarmToDraft(draft.original);
  return (
    draft.n !== was.n ||
    draft.unit !== was.unit ||
    draft.before !== was.before ||
    draft.related !== was.related
  );
}

/** A NONE alarm: a placeholder meaning "no alert", hidden from every alarm list. */
export function isPlaceholderAlarm(alarm: { action: AlarmAction }): boolean {
  return alarm.action === 'NONE';
}

/** The alarms worth showing: everything but NONE placeholders. */
export function visibleAlarms<T extends { action: AlarmAction }>(alarms: readonly T[]): T[] {
  return alarms.filter((a) => !isPlaceholderAlarm(a));
}

export function alarmToDraft(alarm: AlarmJson): AlarmDraft {
  const parsed = isPlaceholderAlarm(alarm) ? null : parseSimpleDuration(alarm.trigger);
  return {
    action: alarm.action,
    triggerType: parsed ? 'relative' : 'fixed',
    n: parsed?.n ?? 15,
    unit: parsed?.unit ?? 'minutes',
    before: parsed?.before ?? true,
    related: alarm.related === 'END' ? 'END' : 'START',
    description: alarm.description,
    original: alarm,
  };
}

/**
 * The alarm to save. `previousTitle` is the item's title as it was loaded: an
 * alarm whose text is that title (which is what the serializer writes when an
 * alarm has none) is sent with no text, so the server fills in the current title
 * and a renamed item's alarms follow the rename. Text another client wrote is
 * kept as is.
 */
export function draftToAlarm(draft: AlarmDraft, previousTitle: string): AlarmJson {
  const description = followsTitle(draft.description, previousTitle) ? '' : draft.description;
  if (draft.triggerType === 'fixed' && draft.original) {
    return { ...draft.original, action: draft.action, description };
  }
  return {
    action: draft.action,
    trigger: durationToIso(draft.n, draft.unit, draft.before),
    description,
    related: draft.related,
    // An edited alarm keeps its key, so the server edits the VALARM it came from
    // and keeps what the form doesn't show (its sound, UID, X- properties).
    ...(draft.original?.key ? { key: draft.original.key } : {}),
  };
}

// Mirrors the backend's `description || title || 'Reminder'` default.
function followsTitle(description: string, previousTitle: string): boolean {
  const text = description.trim();
  return text !== '' && text === (previousTitle.trim() || 'Reminder');
}

/** The form's label for an action. */
export function alarmActionLabel(action: AlarmAction): string {
  switch (action) {
    case 'EMAIL':
      return 'Email';
    case 'AUDIO':
      return 'Sound';
    default:
      return 'Notification';
  }
}

function durationToIso(n: number, unit: TriggerUnit, before: boolean): string {
  const sign = before ? '-' : '';
  // Zero is a real trigger (at the date itself, or 00:00 on an all-day one).
  const abs = Math.max(0, n);
  switch (unit) {
    case 'minutes':
      return `${sign}PT${abs}M`;
    case 'hours':
      return `${sign}PT${abs}H`;
    case 'days':
      return `${sign}P${abs}D`;
    case 'weeks':
      return `${sign}P${abs}W`;
  }
}

/** A single-unit duration ("-PT15M", "P1D") the editor can show; null otherwise. */
export function parseSimpleDuration(
  trigger: string,
): { n: number; unit: TriggerUnit; before: boolean } | null {
  const before = trigger.startsWith('-');
  const raw = trigger.replace(/^[+-]/, '');
  if (!raw.startsWith('P')) return null;
  const w = raw.match(/^P(\d+)W$/);
  if (w) return { n: parseInt(w[1] ?? '1'), unit: 'weeks', before };
  const d = raw.match(/^P(\d+)D$/);
  if (d) return { n: parseInt(d[1] ?? '1'), unit: 'days', before };
  const h = raw.match(/^PT(\d+)H$/);
  if (h) return { n: parseInt(h[1] ?? '1'), unit: 'hours', before };
  const m = raw.match(/^PT(\d+)M$/);
  if (m) return { n: parseInt(m[1] ?? '15'), unit: 'minutes', before };
  return null;
}

/** True when the trigger is an absolute instant rather than a duration. */
export function isAbsoluteTrigger(trigger: string): boolean {
  return !/^[+-]?P/.test(trigger);
}

/**
 * A human label for any trigger: "15 minutes before", "1 hour before end", or the
 * date and time of an absolute one. A task's label always names the date it
 * counts from ("before due", "before start"), since a task may have either.
 * Counting from an all-day date (`allDay`; see `showsAsDayTime`), a relative
 * trigger reads as the time it fires: "9:00 AM day of due", "21:00 day before
 * due", or on an event "9:00 AM on the day".
 * Falls back to the raw text for a value it can't read rather than throwing
 * (formatting an Invalid Date throws a RangeError).
 */
export function formatAlarmTrigger(
  trigger: string,
  fmt: DateFormat,
  related?: AlarmAnchor,
  item: 'event' | 'task' = 'event',
  allDay = false,
): string {
  if (isAbsoluteTrigger(trigger)) {
    const at = new Date(trigger);
    return Number.isNaN(at.getTime()) ? trigger : formatDateTime(at, fmt);
  }

  const negative = trigger.startsWith('-');
  const raw = trigger.replace(/^[+-]/, '');
  const match = raw.match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!match) return trigger;

  const totalMinutes =
    parseInt(match[1] ?? '0') * 7 * 24 * 60 +
    parseInt(match[2] ?? '0') * 24 * 60 +
    parseInt(match[3] ?? '0') * 60 +
    parseInt(match[4] ?? '0') +
    Math.round(parseInt(match[5] ?? '0') / 60);

  const end = related === 'END';
  if (showsAsDayTime(allDay, related, item)) {
    const { day, time } = minutesToDayTime(negative ? -totalMinutes : totalMinutes);
    const anchor = item === 'task' ? (end ? ' due' : ' start') : '';
    return `${formatTimeText(time, fmt)} ${allDayDayLabel(day, item)}${anchor}`;
  }
  if (totalMinutes === 0) {
    if (item === 'task') return end ? 'At due time' : 'At start time';
    return end ? 'At end' : 'At time of event';
  }

  let label: string;
  if (totalMinutes % (7 * 24 * 60) === 0) {
    const n = totalMinutes / (7 * 24 * 60);
    label = `${n} ${n === 1 ? 'week' : 'weeks'}`;
  } else if (totalMinutes % (24 * 60) === 0) {
    const n = totalMinutes / (24 * 60);
    label = `${n} ${n === 1 ? 'day' : 'days'}`;
  } else if (totalMinutes % 60 === 0) {
    const n = totalMinutes / 60;
    label = `${n} ${n === 1 ? 'hour' : 'hours'}`;
  } else {
    label = `${totalMinutes} ${totalMinutes === 1 ? 'minute' : 'minutes'}`;
  }
  const anchor = item === 'task' ? (end ? ' due' : ' start') : end ? ' end' : '';
  return `${label} ${negative ? 'before' : 'after'}${anchor}`;
}
