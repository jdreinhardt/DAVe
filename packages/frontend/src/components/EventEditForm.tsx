import { useState } from 'react';
import { Plus, Trash2, ChevronDown, ChevronUp } from 'lucide-react';
import type { AlarmAction, Calendar, EventJson, RecurrenceRule } from '@dave/shared';
import { RecurrenceEditor } from './RecurrenceEditor.js';
import { cn } from '../lib/utils';
import { useDateFormat } from '../hooks/useDateFormat';
import { DateInput, DateTimeInput, TimeInput } from './DatePicker';
import { TimeZonePicker } from './TimeZonePicker';
import { displayZone, wallTimeInZone, wallTimeToIso } from '../lib/timeZone';
import {
  alarmActionLabel,
  alarmToDraft,
  allDayDayChoices,
  allDayDayLabel,
  dayTimeToTiming,
  draftDayTime,
  draftToAlarm,
  followAllDay,
  formatAlarmTrigger,
  isAbsoluteTrigger,
  isPlaceholderAlarm,
  newAlarmDraft,
  showsAsDayTime,
  visibleAlarms,
} from '../lib/alarms';
import type { AlarmDraft, TriggerUnit } from '../lib/alarms';

// ── Types ─────────────────────────────────────────────────────────────────────

interface EventEditFormProps {
  initial: EventJson;
  calendars: Calendar[];
  selectedCalendarId: string;
  isNew: boolean;
  saving: boolean;
  onSave: (data: EventJson) => void;
  onDelete?: () => void;
  onCancel: () => void;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function emptyEventJson(
  calendarId: string,
  start: string,
  end: string,
  allDay: boolean,
): EventJson {
  return {
    uid: crypto.randomUUID(),
    summary: '',
    description: '',
    location: '',
    start,
    end,
    allDay,
    // New timed events are written in the zone the user sees them in.
    tzid: allDay ? null : displayZone(),
    recurrenceRule: null,
    recurrenceId: null,
    alarms: [],
    attendees: [],
    calendarId,
    color: null,
  };
}

// ── Date/time helpers ─────────────────────────────────────────────────────────

function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().substring(0, 10);
}

// ── Main component ────────────────────────────────────────────────────────────

export default function EventEditForm({
  initial,
  calendars,
  selectedCalendarId,
  isNew,
  saving,
  onSave,
  onDelete,
  onCancel,
}: EventEditFormProps) {
  const viewZone = useDateFormat().timeZone;
  const initTzid = initial.tzid ?? viewZone;

  const [summary, setSummary] = useState(initial.summary);
  const [description, setDescription] = useState(initial.description);
  const [location, setLocation] = useState(initial.location);
  const [allDay, setAllDay] = useState(initial.allDay);
  const [tzid, setTzid] = useState(initTzid);
  const [calendarId, setCalendarId] = useState(selectedCalendarId);
  const [summaryError, setSummaryError] = useState(false);
  // Auto-expand if the event has any non-default "more" content.
  const [showMore, setShowMore] = useState(
    () =>
      !!(
        initial.location ||
        initial.description ||
        visibleAlarms(initial.alarms).length ||
        initial.recurrenceRule ||
        (initial.tzid && initial.tzid !== viewZone)
      ),
  );

  const [startStr, setStartStr] = useState<string>(() => {
    if (initial.allDay) return initial.start.substring(0, 10);
    return wallTimeInZone(initial.start, initTzid);
  });
  const [endStr, setEndStr] = useState<string>(() => {
    if (initial.allDay) {
      const exc = initial.end || initial.start;
      const incl = addDays(exc.substring(0, 10), -1);
      return incl >= initial.start.substring(0, 10) ? incl : initial.start.substring(0, 10);
    }
    return wallTimeInZone(initial.end || initial.start, initTzid);
  });

  const [alarms, setAlarms] = useState<AlarmDraft[]>(() =>
    initial.alarms.map(alarmToDraft),
  );

  const [recurrenceRule, setRecurrenceRule] = useState<RecurrenceRule | null>(
    initial.recurrenceRule ?? null,
  );

  // ── Handlers ───────────────────────────────────────────────────────────────

  const handleAllDayToggle = (checked: boolean) => {
    setAllDay(checked);
    if (checked) {
      setStartStr(startStr.substring(0, 10));
      setEndStr(endStr.substring(0, 10));
    } else {
      setStartStr(startStr.substring(0, 10) + 'T09:00');
      setEndStr(endStr.substring(0, 10) + 'T10:00');
    }
    // A reminder just added with the default timing takes the other type's default.
    setAlarms((a) => a.map((al) => followAllDay(al, checked)));
  };

  const addAlarm = () => setAlarms((a) => [...a, newAlarmDraft('START', allDay)]);

  const updateAlarm = (i: number, patch: Partial<AlarmDraft>) =>
    setAlarms((a) => a.map((al, idx) => (idx === i ? { ...al, ...patch } : al)));

  const removeAlarm = (i: number) => setAlarms((a) => a.filter((_, idx) => idx !== i));

  // ── Submit ─────────────────────────────────────────────────────────────────

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!summary.trim()) {
      setSummaryError(true);
      return;
    }

    let start: string;
    let end: string;
    let resolvedTzid: string | null;

    if (allDay) {
      start = startStr.substring(0, 10);
      const inclEnd = endStr.substring(0, 10);
      end = addDays(inclEnd >= start ? inclEnd : start, 1);
      resolvedTzid = null;
    } else {
      start = wallTimeToIso(startStr, tzid);
      end = wallTimeToIso(endStr, tzid);
      // An existing event stored in UTC or floating time has no zone; the picker
      // only shows the view zone for it. Unless the user picks a zone, send none so
      // the server keeps the event's own form instead of rewriting it into ours.
      const zoneUntouched = !isNew && !initial.allDay && initial.tzid === null && tzid === initTzid;
      resolvedTzid = zoneUntouched ? null : tzid;
    }

    onSave({
      ...initial,
      uid: initial.uid || crypto.randomUUID(),
      calendarId,
      summary: summary.trim(),
      description,
      location,
      start,
      end,
      allDay,
      tzid: resolvedTzid,
      alarms: alarms.map((a) => draftToAlarm(a, initial.summary)),
      recurrenceRule,
    });
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const selectedCal = calendars.find((c) => c.id === calendarId) ?? calendars[0];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={onCancel}
    >
      <div
        className={cn(
          'bg-background rounded-lg shadow-xl border border-border',
          'w-full max-w-lg mx-4 flex flex-col max-h-[90vh]',
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-1.5 w-full rounded-t-lg shrink-0" style={{ backgroundColor: selectedCal?.color ?? '#0082C9' }} />

        <form onSubmit={handleSubmit} className="flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-5 space-y-4 min-h-0">

            {/* Calendar selector */}
            {calendars.length > 1 && (
              <FormSection title="Calendar">
                <select
                  value={calendarId}
                  onChange={(e) => setCalendarId(e.target.value)}
                  className={inputCls}
                >
                  {calendars.map((cal) => (
                    <option key={cal.id} value={cal.id}>{cal.displayName}</option>
                  ))}
                </select>
              </FormSection>
            )}

            {/* Title */}
            <FormSection title="Title">
              <input
                type="text"
                value={summary}
                onChange={(e) => { setSummary(e.target.value); setSummaryError(false); }}
                placeholder="Event title"
                className={cn(inputCls, summaryError && 'border-destructive ring-destructive')}
                autoFocus
              />
              {summaryError && <p className="text-xs text-destructive">Title is required</p>}
            </FormSection>

            {/* When */}
            <FormSection title="When">
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={allDay}
                  onChange={(e) => handleAllDayToggle(e.target.checked)}
                  className="rounded"
                />
                All day
              </label>

              <div className="grid grid-cols-2 gap-3 mt-1">
                <div>
                  <label className={labelCls}>Start</label>
                  {allDay ? (
                    <DateInput aria-label="Start" value={startStr} onChange={setStartStr} className={inputCls} required />
                  ) : (
                    <DateTimeInput aria-label="Start" value={startStr} onChange={setStartStr} className={inputCls} required />
                  )}
                </div>
                <div>
                  <label className={labelCls}>End{allDay ? ' (inclusive)' : ''}</label>
                  {allDay ? (
                    <DateInput aria-label="End" value={endStr} onChange={setEndStr} min={startStr} className={inputCls} required />
                  ) : (
                    <DateTimeInput aria-label="End" value={endStr} onChange={setEndStr} min={startStr} className={inputCls} required />
                  )}
                </div>
              </div>
            </FormSection>

            {/* More / Less toggle */}
            <button
              type="button"
              onClick={() => setShowMore((v) => !v)}
              className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground w-full"
            >
              {showMore ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              {showMore ? 'Less' : 'More options'}
            </button>

            {/* Expanded section */}
            {showMore && (
              <div className="space-y-4">
                {/* Timezone */}
                {!allDay && (
                  <FormSection title="Timezone">
                    <TimeZonePicker
                      value={tzid}
                      onChange={setTzid}
                      ariaLabel="Time zone"
                      className={inputCls}
                    />
                  </FormSection>
                )}

                {/* Location */}
                <FormSection title="Location">
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="Add a location"
                    className={inputCls}
                  />
                </FormSection>

                {/* Description */}
                <FormSection title="Description">
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Add a description"
                    rows={3}
                    className={cn(inputCls, 'resize-none')}
                  />
                </FormSection>

                {/* Recurrence */}
                <FormSection title="Repeat">
                  <RecurrenceEditor
                    value={recurrenceRule}
                    onChange={setRecurrenceRule}
                    dtstart={startStr}
                    disabled={!!initial.recurrenceId}
                  />
                  {initial.recurrenceId && (
                    <p className="text-xs text-muted-foreground">
                      Recurrence rule is on the master event. Use &ldquo;Edit all&rdquo; to modify it.
                    </p>
                  )}
                </FormSection>

                {/* Reminders */}
                <FormSection
                  title="Reminders"
                  action={
                    <button
                      type="button"
                      onClick={addAlarm}
                      className="flex items-center gap-1 text-xs text-primary hover:underline"
                    >
                      <Plus className="h-3 w-3" /> Add
                    </button>
                  }
                >
                  {visibleAlarms(alarms).length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      Reminders are fired by your other CalDAV clients (phone, desktop).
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
                        allDay={allDay}
                        onChange={(patch) => updateAlarm(i, patch)}
                        onRemove={() => removeAlarm(i)}
                      />
                    ),
                  )}
                </FormSection>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between gap-3 px-5 py-4 border-t border-border shrink-0">
            <div>
              {!isNew && onDelete && (
                <button
                  type="button"
                  onClick={onDelete}
                  className={cn(outlineBtnCls, 'text-destructive border-destructive hover:bg-destructive/10')}
                >
                  Delete
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={onCancel} className={outlineBtnCls}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className={cn(
                  'rounded-md px-3 py-1.5 text-sm font-medium',
                  'bg-primary text-primary-foreground hover:bg-primary/90',
                  'focus:outline-none focus:ring-2 focus:ring-ring',
                  'disabled:opacity-50 disabled:cursor-not-allowed',
                )}
              >
                {saving ? 'Saving…' : isNew ? 'Create' : 'Save'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Alarm row ─────────────────────────────────────────────────────────────────

function AlarmRow({
  alarm,
  allDay,
  onChange,
  onRemove,
}: {
  alarm: AlarmDraft;
  allDay: boolean;
  onChange: (patch: Partial<AlarmDraft>) => void;
  onRemove: () => void;
}) {
  const fmt = useDateFormat();
  // Triggers the editor can't represent (absolute, compound durations) are read-only.
  if (alarm.triggerType === 'fixed' && alarm.original) {
    const { trigger, related } = alarm.original;
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
        <span className="text-xs text-muted-foreground">
          {alarmActionLabel(alarm.action)}{' '}
          {isAbsoluteTrigger(trigger) ? 'at ' : ''}
          {formatAlarmTrigger(trigger, fmt, related, 'event', allDay)}
        </span>
        <button
          type="button"
          onClick={onRemove}
          className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive shrink-0"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  // Relative trigger (the only type users can create).
  const relatedTo = alarm.related === 'END' ? 'end' : 'start';
  const beforeLabel = `${alarm.before ? 'before' : 'after'} ${relatedTo}`;
  // On an all-day event a start-relative reminder is a time on a day near it (#70).
  const dayTime = showsAsDayTime(allDay, alarm.related, 'event');
  const { day, time } = draftDayTime(alarm);

  return (
    <div className="flex items-center gap-2 flex-wrap rounded-md border border-border px-3 py-2">
      <select
        value={alarm.action}
        onChange={(e) => onChange({ action: e.target.value as AlarmAction })}
        className={smallSelectCls}
      >
        <option value="DISPLAY">Notification</option>
        <option value="EMAIL">Email</option>
        {alarm.original?.action === 'AUDIO' && <option value="AUDIO">Sound</option>}
      </select>

      {dayTime ? (
        <>
          <TimeInput
            aria-label="Reminder"
            value={time}
            onChange={(t) => onChange(dayTimeToTiming(day, t))}
            className={cn(smallSelectCls, 'w-24')}
          />
          <select
            aria-label="Reminder day"
            value={day}
            onChange={(e) => onChange(dayTimeToTiming(Number(e.target.value), time))}
            className={smallSelectCls}
          >
            {allDayDayChoices(day).map((d) => (
              <option key={d} value={d}>
                {allDayDayLabel(d, 'event')}
              </option>
            ))}
          </select>
        </>
      ) : (
        <>
          <input
            type="number"
            min={1}
            value={alarm.n}
            onChange={(e) => onChange({ n: Math.max(1, parseInt(e.target.value) || 1) })}
            className={cn(smallSelectCls, 'w-16')}
          />

          <select
            value={alarm.unit}
            onChange={(e) => onChange({ unit: e.target.value as TriggerUnit })}
            className={smallSelectCls}
          >
            <option value="minutes">min</option>
            <option value="hours">hr</option>
            <option value="days">day(s)</option>
            <option value="weeks">week(s)</option>
          </select>

          <span className="text-xs text-muted-foreground">{beforeLabel}</span>
        </>
      )}

      <button
        type="button"
        onClick={onRemove}
        className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive shrink-0"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

// ── FormSection ───────────────────────────────────────────────────────────────

function FormSection({
  title,
  children,
  action,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </span>
        {action}
      </div>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const inputCls = [
  'w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground',
  'placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring',
].join(' ');

const labelCls = 'block text-xs text-muted-foreground mb-0.5';

const outlineBtnCls = [
  'rounded-md border border-input bg-background px-3 py-1.5 text-sm hover:bg-muted',
  'text-foreground focus:outline-none focus:ring-2 focus:ring-ring',
].join(' ');

const smallSelectCls = [
  'rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground',
  'focus:outline-none focus:ring-2 focus:ring-ring',
].join(' ');
