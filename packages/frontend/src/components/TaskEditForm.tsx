import { useState, useEffect, useRef } from 'react';
import { Plus, Trash2, ChevronDown, ChevronUp } from 'lucide-react';
import type { AlarmAction, Calendar, Task, TaskJson, RecurrenceRule } from '@dave/shared';
import { cn } from '../lib/utils';
import { useDateFormat } from '../hooks/useDateFormat';
import { dateOnly } from '../lib/calendarLayers';
import { todayInZone, wallTimeInZone, wallTimeToIso } from '../lib/timeZone';
import { RecurrenceEditor } from './RecurrenceEditor.js';
import { DateInput, DateTimeInput, TimeInput } from './DatePicker';
import {
  alarmActionLabel,
  alarmToDraft,
  allDayDayChoices,
  allDayDayLabel,
  anchorProblem,
  dayTimeToTiming,
  defaultTaskAnchor,
  draftDayTime,
  draftToAlarm,
  followAllDay,
  formatAlarmTrigger,
  isAbsoluteTrigger,
  isPlaceholderAlarm,
  newAlarmDraft,
  taskAnchorChoices,
  taskAnchorDate,
  visibleAlarms,
} from '../lib/alarms';
import type { AlarmAnchor, AlarmDraft, TaskDates, TriggerUnit } from '../lib/alarms';

// ── Types ─────────────────────────────────────────────────────────────────────

interface TaskEditFormProps {
  initial: TaskJson;
  calendars: Calendar[]; // VTODO-capable calendars
  isNew: boolean;
  saving: boolean;
  onSave: (data: TaskJson) => void;
  onDelete?: () => void;
  onCancel: () => void;
  /** All tasks visible to the user, used to populate the parent-task selector. */
  allTasks?: Task[];
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function emptyTaskJson(collectionUrl: string): TaskJson {
  return {
    uid: crypto.randomUUID(),
    summary: '',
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
    collectionUrl,
    alarms: [],
    rrule: null,
  };
}

function parseCategoryInput(raw: string): string[] {
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

// ── Priority helpers ──────────────────────────────────────────────────────────

function priorityLabel(p: number): string {
  if (p >= 1 && p <= 3) return 'High';
  if (p >= 4 && p <= 6) return 'Medium';
  if (p >= 7 && p <= 9) return 'Low';
  return '';
}

function priorityColor(p: number): string {
  if (p >= 1 && p <= 3) return 'text-red-600 dark:text-red-400';
  if (p >= 4 && p <= 6) return 'text-amber-600 dark:text-amber-400';
  if (p >= 7 && p <= 9) return 'text-green-600 dark:text-green-400';
  return '';
}

// ── Date helpers ──────────────────────────────────────────────────────────────

// RFC 5545 §3.8.2.3: DUE takes DTSTART's value type. One "All day" setting covers
// both fields, so the form can't save a date start with a timed due or the reverse.
// A field holds 'YYYY-MM-DD' when all-day, else wall time 'YYYY-MM-DDTHH:mm' in the
// display zone.

// Times a date gets when it becomes timed: the start comes first on a one-day task.
const START_TIME = '09:00';
const DUE_TIME = '12:00';

function isDatetime(iso: string | null): boolean {
  return iso !== null && iso.includes('T');
}

/**
 * `value` as a field of the given kind. Going back to timed on the stored day
 * restores the stored time rather than the default.
 */
function retypeField(value: string, allDay: boolean, stored: string | null, time: string): string {
  if (!value) return '';
  const day = value.slice(0, 10);
  if (allDay) return day;
  if (value.includes('T')) return value;
  if (stored && isDatetime(stored) && dateOnly(stored) === day) return wallTimeInZone(stored);
  return `${day}T${time}`;
}

/** A stored date as a field. Timed if either of the task's dates is. */
function initialField(stored: string | null, allDay: boolean, time: string): string {
  if (!stored) return '';
  return retypeField(isDatetime(stored) ? wallTimeInZone(stored) : stored, allDay, stored, time);
}

/** A field as the API date to save. An unchanged time keeps its stored value exactly. */
function fieldToIso(value: string, stored: string | null): string | null {
  if (!value) return null;
  if (!value.includes('T')) return value;
  if (stored && isDatetime(stored) && wallTimeInZone(stored) === value) return stored;
  return wallTimeToIso(value) || null;
}

// ── Recurrence helpers ────────────────────────────────────────────────────────

function rruleStringToRule(raw: string | null): RecurrenceRule | null {
  if (!raw) return null;
  const freq = raw.match(/FREQ=(\w+)/)?.[1]?.toUpperCase();
  if (!freq || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null;
  const rule: RecurrenceRule = { freq: freq as RecurrenceRule['freq'], raw };
  const interval = raw.match(/INTERVAL=(\d+)/)?.[1];
  if (interval) rule.interval = parseInt(interval);
  const count = raw.match(/COUNT=(\d+)/)?.[1];
  if (count) rule.count = parseInt(count);
  const untilMatch = raw.match(/UNTIL=(\d{8})/)?.[1];
  if (untilMatch) rule.until = `${untilMatch.slice(0, 4)}-${untilMatch.slice(4, 6)}-${untilMatch.slice(6, 8)}`;
  const byday = raw.match(/BYDAY=([^;]+)/)?.[1];
  if (byday) rule.byDay = byday.split(',');
  return rule;
}

// ── Main component ────────────────────────────────────────────────────────────

const dateInputCls = 'w-full rounded-md border border-input px-3 py-2 text-sm bg-background';
const checkboxLabelCls =
  'flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none';

/** One date field on its own line, labelled only when Start and Due are both shown. */
function DateRow({ label, children }: { label: string | null; children: React.ReactNode }) {
  if (!label) return <>{children}</>;
  return (
    <div className="flex items-center gap-2">
      <span className="w-10 shrink-0 text-xs text-muted-foreground">{label}</span>
      <div className="flex-1 min-w-0">{children}</div>
    </div>
  );
}

export default function TaskEditForm({
  initial,
  calendars,
  isNew,
  saving,
  onSave,
  onDelete,
  onCancel,
  allTasks,
}: TaskEditFormProps) {
  const [summary, setSummary] = useState(initial.summary);
  const [summaryError, setSummaryError] = useState(false);
  const [description, setDescription] = useState(initial.description);
  const [status, setStatus] = useState<string>(initial.status ?? 'NEEDS-ACTION');
  const [hasPriority, setHasPriority] = useState(initial.priority != null);
  const [priority, setPriority] = useState<number>(initial.priority ?? 5);
  const [allDay, setAllDay] = useState(
    () => !isDatetime(initial.dtstart) && !isDatetime(initial.due),
  );
  // Start stays out of the way unless the task has one or the user asks for it.
  const [hasStart, setHasStart] = useState(() => !!initial.dtstart);
  const [startStr, setStartStr] = useState(() => initialField(initial.dtstart, allDay, START_TIME));
  const [dueStr, setDueStr] = useState(() => initialField(initial.due, allDay, DUE_TIME));
  const [dateError, setDateError] = useState(false);
  const [percentComplete, setPercentComplete] = useState<number>(initial.percentComplete ?? 0);
  const [categoryStr, setCategoryStr] = useState(initial.categories.join(', '));
  const [collectionUrl, setCollectionUrl] = useState(initial.collectionUrl);
  const [alarms, setAlarms] = useState<AlarmDraft[]>(() => (initial.alarms ?? []).map(alarmToDraft));
  const [showMore, setShowMore] = useState(
    () =>
      !!(visibleAlarms(initial.alarms ?? []).length || initial.rrule || initial.percentComplete),
  );
  const [parentUid, setParentUid] = useState<string>(
    () => initial.relations.find((r) => r.reltype === 'PARENT')?.relatedUid ?? '',
  );
  const [rruleState, setRruleState] = useState<RecurrenceRule | null>(
    () => rruleStringToRule(initial.rrule),
  );
  // The start as saved: none while "Specify start" is off. The field keeps its
  // value meanwhile, so turning it back on restores it.
  const start = hasStart ? startStr : '';

  // Track previous rruleState to detect when recurrence is first enabled
  const prevRruleRef = useRef(rruleState);

  useEffect(() => {
    const wasNull = prevRruleRef.current === null;
    const isNowSet = rruleState !== null;
    prevRruleRef.current = rruleState;
    // When recurrence is first enabled on a task with no dates, give it today as
    // its due to recur from, as the server does for a new one (#62). A start is
    // enough on its own: a due equal to it would break RFC 5545 §3.8.2.3 (#65).
    if (wasNull && isNowSet && !dueStr && !start) {
      const today = todayInZone();
      setDueStr(allDay ? today : `${today}T${DUE_TIME}`);
    }
  }, [rruleState, dueStr, start, allDay]);

  // Both fields share a format, so they compare as strings.
  const dueBeforeStart = !!(start && dueStr && dueStr < start);
  // A repeat with neither date has nothing to recur from (#62). A task another
  // client stored that way can still be saved as it is.
  const repeatNeedsDate =
    rruleState !== null &&
    !start &&
    !dueStr &&
    !!(initial.dtstart || initial.due || !initial.rrule);

  // The dates a reminder can count from, as the form has them and as loaded.
  const dates: TaskDates = { start: !!start, due: !!dueStr };
  const loadedDates: TaskDates = { start: !!initial.dtstart, due: !!initial.due };
  const newAlarmAnchor = defaultTaskAnchor(dates);

  // ── Handlers ─────────────────────────────────────────────────────────────

  const addAlarm = () => {
    if (newAlarmAnchor) setAlarms((a) => [...a, newAlarmDraft(newAlarmAnchor, allDay)]);
  };

  const removeAlarm = (i: number) => setAlarms((a) => a.filter((_, idx) => idx !== i));

  const updateAlarm = (i: number, patch: Partial<AlarmDraft>) =>
    setAlarms((a) => a.map((al, idx) => (idx === i ? { ...al, ...patch } : al)));

  const changeHasStart = (next: boolean) => {
    setHasStart(next);
    // A start being added begins at the due date.
    if (next && !startStr) setStartStr(dueStr);
  };

  const changeAllDay = (next: boolean) => {
    setAllDay(next);
    setStartStr((v) => retypeField(v, next, initial.dtstart, START_TIME));
    setDueStr((v) => retypeField(v, next, initial.due, DUE_TIME));
    // A reminder just added with the default timing takes the other type's default.
    setAlarms((a) => a.map((al) => followAllDay(al, next)));
  };

  const handleSubmit = () => {
    if (!summary.trim()) {
      setSummaryError(true);
      return;
    }
    setSummaryError(false);

    if (dueBeforeStart || repeatNeedsDate) {
      setDateError(true);
      return;
    }

    if (alarms.some((a) => anchorProblem(a, dates, loadedDates) === 'block')) {
      // The reminders, with the error on each, are in the "More options" section.
      setShowMore(true);
      return;
    }

    // Rebuild relations: keep all non-PARENT entries, then add PARENT if selected.
    const nonParentRelations = initial.relations.filter((r) => r.reltype !== 'PARENT');
    const relations = parentUid
      ? [...nonParentRelations, { relatedUid: parentUid, reltype: 'PARENT' }]
      : nonParentRelations;

    const data: TaskJson = {
      ...initial,
      summary: summary.trim(),
      description: description.trim(),
      status: status || 'NEEDS-ACTION',
      priority: hasPriority ? priority : null,
      dtstart: fieldToIso(start, initial.dtstart),
      due: fieldToIso(dueStr, initial.due),
      completed: initial.completed, // completion timestamp managed by backend applyCompletion
      percentComplete: percentComplete || null,
      categories: parseCategoryInput(categoryStr),
      relations,
      collectionUrl,
      alarms: alarms.map((a) => draftToAlarm(a, initial.summary)),
      rrule: rruleState?.raw ?? null,
    };

    onSave(data);
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      {/* Summary */}
      <div>
        <label className="block text-sm font-medium mb-1">
          Title <span className="text-red-500">*</span>
        </label>
        <input
          type="text"
          value={summary}
          onChange={(e) => { setSummary(e.target.value); if (e.target.value.trim()) setSummaryError(false); }}
          placeholder="Task title"
          className={cn(
            'w-full rounded-md border px-3 py-2 text-sm bg-background',
            summaryError ? 'border-red-500' : 'border-input',
          )}
          autoFocus={isNew}
        />
        {summaryError && <p className="text-xs text-red-500 mt-1">Title is required</p>}
      </div>

      {/* Status */}
      <div>
        <label className="block text-sm font-medium mb-1">Status</label>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="w-full rounded-md border border-input px-3 py-2 text-sm bg-background"
        >
          <option value="NEEDS-ACTION">Not started</option>
          <option value="IN-PROCESS">In progress</option>
          <option value="CANCELLED">Cancelled</option>
          {initial.status === 'COMPLETED' && <option value="COMPLETED">Completed</option>}
        </select>
      </div>

      {/* Calendar */}
      {calendars.length > 1 && (
        <div>
          <label className="block text-sm font-medium mb-1">List</label>
          <select
            value={collectionUrl}
            onChange={(e) => {
              setCollectionUrl(e.target.value);
              setParentUid(''); // parent must be in the same collection
            }}
            className="w-full rounded-md border border-input px-3 py-2 text-sm bg-background"
          >
            {calendars.map((cal) => (
              <option key={cal.url} value={cal.url}>{cal.displayName}</option>
            ))}
          </select>
        </div>
      )}

      {/* Parent task */}
      {allTasks && allTasks.length > 0 && (
        <div>
          <label className="block text-sm font-medium mb-1">Parent task</label>
          <select
            value={parentUid}
            onChange={(e) => setParentUid(e.target.value)}
            className="w-full rounded-md border border-input px-3 py-2 text-sm bg-background"
          >
            <option value="">(No parent)</option>
            {allTasks
              .filter((t) => t.uid !== initial.uid && t.collectionUrl === collectionUrl)
              .map((t) => (
                <option key={t.uid} value={t.uid}>
                  {t.data.summary || '(no title)'}
                </option>
              ))}
          </select>
        </div>
      )}

      {/* Dates */}
      <div>
        <div className="flex items-center justify-between gap-3 mb-1">
          <span className="text-sm font-medium">{hasStart ? 'Dates' : 'Due date'}</span>
          <div className="flex items-center gap-3">
            <label className={checkboxLabelCls}>
              <input
                type="checkbox"
                checked={hasStart}
                onChange={(e) => changeHasStart(e.target.checked)}
                className="rounded"
              />
              Specify start
            </label>
            <label className={checkboxLabelCls}>
              <input
                type="checkbox"
                checked={allDay}
                onChange={(e) => changeAllDay(e.target.checked)}
                className="rounded"
              />
              All day
            </label>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          {hasStart && (
            <DateRow label="Start">
              {allDay ? (
                <DateInput
                  aria-label="Start date"
                  value={startStr}
                  onChange={setStartStr}
                  className={dateInputCls}
                />
              ) : (
                <DateTimeInput
                  aria-label="Start date"
                  value={startStr}
                  onChange={setStartStr}
                  className={dateInputCls}
                />
              )}
            </DateRow>
          )}
          <DateRow label={hasStart ? 'Due' : null}>
            {allDay ? (
              <DateInput
                aria-label="Due"
                value={dueStr}
                onChange={setDueStr}
                min={start || undefined}
                className={cn(
                  dateInputCls,
                  dateError && (dueBeforeStart || repeatNeedsDate) && 'border-red-500',
                )}
              />
            ) : (
              <DateTimeInput
                aria-label="Due"
                value={dueStr}
                onChange={setDueStr}
                min={start || undefined}
                className={cn(
                  dateInputCls,
                  dateError && (dueBeforeStart || repeatNeedsDate) && 'border-red-500',
                )}
              />
            )}
          </DateRow>
        </div>
        {dateError && dueBeforeStart && (
          <p role="alert" className="text-xs text-red-500 mt-1">
            The due date can&apos;t be before the start.
          </p>
        )}
        {dateError && repeatNeedsDate && (
          <p role="alert" className="text-xs text-red-500 mt-1">
            A repeating task needs a due date.
          </p>
        )}
      </div>

      {/* Categories */}
      <div>
        <label className="block text-sm font-medium mb-1">Tags</label>
        <input
          type="text"
          value={categoryStr}
          onChange={(e) => setCategoryStr(e.target.value)}
          placeholder="work, personal, urgent"
          className="w-full rounded-md border border-input px-3 py-2 text-sm bg-background"
        />
        <p className="text-xs text-muted-foreground mt-1">Comma-separated</p>
      </div>

      {/* Description */}
      <div>
        <label className="block text-sm font-medium mb-1">Notes</label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={4}
          placeholder="Add notes…"
          className="w-full rounded-md border border-input px-3 py-2 text-sm bg-background resize-y"
        />
      </div>

      {/* Priority */}
      <div>
        <div className="flex items-center gap-2 mb-1">
          <label className="text-sm font-medium">Priority</label>
          <button
            type="button"
            onClick={() => setHasPriority((v) => !v)}
            className="text-xs text-muted-foreground underline"
          >
            {hasPriority ? 'Clear' : 'Set priority'}
          </button>
        </div>
        {hasPriority && (
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={1}
              max={9}
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
              className="flex-1"
            />
            <span className={cn('text-sm font-medium w-16', priorityColor(priority))}>
              {priorityLabel(priority)} ({priority})
            </span>
          </div>
        )}
      </div>

      {/* More section toggle */}
      <button
        type="button"
        onClick={() => setShowMore((v) => !v)}
        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        {showMore ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        {showMore ? 'Fewer options' : 'More options'}
      </button>

      {showMore && (
        <div className="flex flex-col gap-4 border-l pl-4 ml-1 border-border">
          {/* Percent complete */}
          <div>
            <label className="block text-sm font-medium mb-1">
              Progress — {percentComplete}%
            </label>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={percentComplete}
              onChange={(e) => setPercentComplete(Number(e.target.value))}
              className="w-full"
            />
          </div>

          {/* Recurrence */}
          <div>
            <label className="block text-sm font-medium mb-1">Repeat</label>
            <RecurrenceEditor
              value={rruleState}
              onChange={setRruleState}
              dtstart={start.slice(0, 10) || dueStr.slice(0, 10) || todayInZone()}
            />
          </div>

          {/* Alarms */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-medium">Reminders</label>
              <button
                type="button"
                onClick={addAlarm}
                disabled={!newAlarmAnchor}
                className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50 disabled:hover:text-muted-foreground"
              >
                <Plus size={12} /> Add reminder
              </button>
            </div>
            {!newAlarmAnchor && (
              <p className="text-xs text-muted-foreground mb-2">
                Set a due or start date to add a reminder.
              </p>
            )}
            {alarms.map((alarm, i) =>
              // Placeholders stay in state (they're saved back) but aren't shown.
              isPlaceholderAlarm(alarm) ? null : (
                <AlarmRow
                  // Index key: stateless controlled rows; no id, may repeat.
                  // eslint-disable-next-line @eslint-react/no-array-index-key
                  key={i}
                  alarm={alarm}
                  dates={dates}
                  allDay={allDay}
                  problem={anchorProblem(alarm, dates, loadedDates)}
                  onChange={(patch) => updateAlarm(i, patch)}
                  onRemove={() => removeAlarm(i)}
                />
              ),
            )}
          </div>
        </div>
      )}

      {/* Action buttons */}
      <div className="flex items-center justify-between pt-2 border-t border-border mt-2">
        <div className="flex gap-2">
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              disabled={saving}
              className="px-3 py-1.5 text-sm rounded-md border border-destructive text-destructive hover:bg-destructive/10 disabled:opacity-50"
            >
              Delete
            </button>
          )}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="px-3 py-1.5 text-sm rounded-md border border-input hover:bg-muted disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={saving}
            className="px-3 py-1.5 text-sm rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {saving ? 'Saving…' : isNew ? 'Create task' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── AlarmRow sub-component ────────────────────────────────────────────────────

function AlarmRow({
  alarm,
  dates,
  allDay,
  problem,
  onChange,
  onRemove,
}: {
  alarm: AlarmDraft;
  dates: TaskDates;
  allDay: boolean;
  problem: 'block' | 'warn' | null;
  onChange: (patch: Partial<AlarmDraft>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="mb-2">
      <AlarmRowFields
        alarm={alarm}
        dates={dates}
        allDay={allDay}
        onChange={onChange}
        onRemove={onRemove}
      />
      {problem && <AnchorProblem alarm={alarm} dates={dates} problem={problem} />}
    </div>
  );
}

function AlarmRowFields({
  alarm,
  dates,
  allDay,
  onChange,
  onRemove,
}: {
  alarm: AlarmDraft;
  dates: TaskDates;
  allDay: boolean;
  onChange: (patch: Partial<AlarmDraft>) => void;
  onRemove: () => void;
}) {
  const fmt = useDateFormat();
  // Triggers the editor can't represent (absolute, compound durations) are read-only.
  if (alarm.triggerType === 'fixed' && alarm.original) {
    const { trigger, related } = alarm.original;
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className="flex-1">
          {alarm.action === 'DISPLAY' ? '' : `${alarmActionLabel(alarm.action)}: `}
          {isAbsoluteTrigger(trigger)
            ? `At ${formatAlarmTrigger(trigger, fmt)} (fixed time)`
            : formatAlarmTrigger(trigger, fmt, related, 'task', allDay)}
        </span>
        <button
          type="button"
          onClick={onRemove}
          aria-label="Remove reminder"
          className="text-destructive hover:text-destructive/80"
        >
          <Trash2 size={14} />
        </button>
      </div>
    );
  }

  // On an all-day date the reminder is a time on a day near it (#54); the
  // anchor select then names just the date, as the day select says before/after.
  const { day, time } = draftDayTime(alarm);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {allDay ? (
        <>
          <TimeInput
            aria-label="Reminder"
            value={time}
            onChange={(t) => onChange(dayTimeToTiming(day, t))}
            className="w-28 rounded-md border border-input px-2 py-1 text-sm bg-background"
          />
          <select
            aria-label="Reminder day"
            value={day}
            onChange={(e) => onChange(dayTimeToTiming(Number(e.target.value), time))}
            className="rounded-md border border-input px-2 py-1 text-sm bg-background"
          >
            {allDayDayChoices(day).map((d) => (
              <option key={d} value={d}>
                {allDayDayLabel(d)}
              </option>
            ))}
          </select>
        </>
      ) : (
        <>
          <input
            type="number"
            min={1}
            max={999}
            value={alarm.n}
            onChange={(e) => onChange({ n: Math.max(1, parseInt(e.target.value) || 1) })}
            className="w-16 rounded-md border border-input px-2 py-1 text-sm bg-background"
          />
          <select
            value={alarm.unit}
            onChange={(e) => onChange({ unit: e.target.value as TriggerUnit })}
            className="rounded-md border border-input px-2 py-1 text-sm bg-background"
          >
            <option value="minutes">min</option>
            <option value="hours">hours</option>
            <option value="days">days</option>
            <option value="weeks">weeks</option>
          </select>
        </>
      )}
      <select
        aria-label="Counts from"
        value={alarm.related}
        onChange={(e) => onChange({ related: e.target.value as AlarmAnchor })}
        className="rounded-md border border-input px-2 py-1 text-sm bg-background"
      >
        {taskAnchorChoices(alarm.related, dates).map((a) => (
          <option key={a} value={a}>
            {`${allDay ? '' : alarm.before ? 'before ' : 'after '}${a === 'END' ? 'due' : 'start'}`}
          </option>
        ))}
      </select>
      <select
        value={alarm.action}
        onChange={(e) => onChange({ action: e.target.value as AlarmAction })}
        className="rounded-md border border-input px-2 py-1 text-sm bg-background"
      >
        <option value="DISPLAY">Notification</option>
        <option value="EMAIL">Email</option>
        {alarm.original?.action === 'AUDIO' && <option value="AUDIO">Sound</option>}
      </select>
      <button
        type="button"
        onClick={onRemove}
        aria-label="Remove reminder"
        className="text-destructive hover:text-destructive/80 ml-auto"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

/** Why a reminder has no date to count from, and how to fix it. */
function AnchorProblem({
  alarm,
  dates,
  problem,
}: {
  alarm: AlarmDraft;
  dates: TaskDates;
  problem: 'block' | 'warn';
}) {
  const date = taskAnchorDate(alarm.related);
  if (problem === 'warn') {
    return (
      <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
        Counts from the {date}, which this task doesn&apos;t have, so other apps may ignore it.
      </p>
    );
  }
  const other: AlarmAnchor = alarm.related === 'END' ? 'START' : 'END';
  const canSwitch = alarm.triggerType === 'relative' && (other === 'END' ? dates.due : dates.start);
  const fixes = canSwitch ? `, count from the ${taskAnchorDate(other)},` : ',';
  return (
    <p role="alert" className="text-xs text-red-500 mt-1">
      {`Counts from the ${date}, which is empty. Set a ${date}${fixes} or remove the reminder.`}
    </p>
  );
}
