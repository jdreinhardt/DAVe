import type { AlarmJson } from '@dave/shared';
import { formatDateTime } from './dateFormat';
import type { DateFormat } from './dateFormat';

// Alarm editing shared by the event and task forms. The forms can create and edit
// "N units before the start" alarms. Anything else the server returned (an absolute
// trigger, a compound duration like -PT1H30M) is kept as it came and shown
// read-only, so saving the form writes it back unchanged.

export type TriggerUnit = 'minutes' | 'hours' | 'days' | 'weeks';

export interface AlarmDraft {
  action: 'DISPLAY' | 'EMAIL';
  /** 'relative': editable N-units trigger. 'fixed': read-only, saved as `original`. */
  triggerType: 'relative' | 'fixed';
  n: number;
  unit: TriggerUnit;
  before: boolean;
  related: 'START' | 'END';
  description: string;
  original: AlarmJson | null;
}

export function newAlarmDraft(): AlarmDraft {
  return {
    action: 'DISPLAY',
    triggerType: 'relative',
    n: 15,
    unit: 'minutes',
    before: true,
    related: 'START',
    description: '',
    original: null,
  };
}

export function alarmToDraft(alarm: AlarmJson): AlarmDraft {
  const parsed = parseSimpleDuration(alarm.trigger);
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

export function draftToAlarm(draft: AlarmDraft): AlarmJson {
  if (draft.triggerType === 'fixed' && draft.original) {
    return { ...draft.original, action: draft.action };
  }
  return {
    action: draft.action,
    trigger: durationToIso(draft.n, draft.unit, draft.before),
    // Empty lets the serializer default it to the item's title.
    description: draft.description,
    related: draft.related,
  };
}

function durationToIso(n: number, unit: TriggerUnit, before: boolean): string {
  const sign = before ? '-' : '';
  const abs = Math.max(1, n);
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
 * date and time of an absolute one. Falls back to the raw text for a value it can't
 * read rather than throwing (formatting an Invalid Date throws a RangeError).
 */
export function formatAlarmTrigger(
  trigger: string,
  fmt: DateFormat,
  related?: 'START' | 'END',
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
  if (totalMinutes === 0) return end ? 'At end' : 'At time of event';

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
  return `${label} ${negative ? 'before' : 'after'}${end ? ' end' : ''}`;
}
