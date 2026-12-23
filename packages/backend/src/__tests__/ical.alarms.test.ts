import { describe, it, expect } from 'vitest';
import {
  parseIcalEvents,
  serializeIcalEvent,
  serializeIcalTask,
  parseAlarmsFromIcs,
  parseVTodoToTaskJson,
} from '../lib/ical.js';
import type { AlarmJson } from '@dave/shared';

// VALARM round-trip. Absolute triggers used to come back from the parser in the
// iCalendar basic form (20260715T130000Z), which the serializer then fed to
// `new Date()` and wrote as `NaN-aNNaNTNN:aN`; Baikal (415) and Radicale (400)
// rejected the PUT, so any save of an item with such an alarm failed.

const cal = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...lines, 'END:VCALENDAR'].join('\r\n');

const valarm = (trigger: string, description = 'Ping') => [
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  `DESCRIPTION:${description}`,
  trigger,
  'END:VALARM',
];

const EVENT = cal(
  'BEGIN:VEVENT',
  'UID:ev-alarm',
  'DTSTAMP:20260101T000000Z',
  'DTSTART:20260715T140000Z',
  'DTEND:20260715T150000Z',
  'SUMMARY:Meeting',
  ...valarm('TRIGGER;VALUE=DATE-TIME:20260715T130000Z'),
  ...valarm('TRIGGER;RELATED=END:-PT5M'),
  ...valarm('TRIGGER:-PT15M'),
  'END:VEVENT',
);

const TODO = cal(
  'BEGIN:VTODO',
  'UID:todo-alarm',
  'DTSTAMP:20260101T000000Z',
  'DUE:20261222T200000Z',
  'SUMMARY:Task',
  ...valarm('TRIGGER;VALUE=DATE-TIME:20261222T140000Z'),
  ...valarm('TRIGGER;RELATED=END:-PT1H'),
  'END:VTODO',
);

/** Unfolded TRIGGER lines of the output, in order. */
function triggers(ics: string): string[] {
  return ics
    .replace(/\r\n[ \t]/g, '')
    .split('\r\n')
    .filter((l) => l.startsWith('TRIGGER'));
}

describe('VALARM parse', () => {
  it('returns an absolute trigger as an ISO instant', () => {
    const [ev] = parseIcalEvents(EVENT, 'cal');
    expect(ev!.alarms[0]).toEqual({
      action: 'DISPLAY',
      trigger: '2026-07-15T13:00:00.000Z',
      description: 'Ping',
    });
  });

  it('returns RELATED for relative triggers, START when absent', () => {
    const [ev] = parseIcalEvents(EVENT, 'cal');
    expect(ev!.alarms.slice(1).map((a) => [a.trigger, a.related])).toEqual([
      ['-PT5M', 'END'],
      ['-PT15M', 'START'],
    ]);
  });

  it('parses task alarms the same way', () => {
    expect(parseAlarmsFromIcs(TODO).map((a) => [a.trigger, a.related])).toEqual([
      ['2026-12-22T14:00:00.000Z', undefined],
      ['-PT1H', 'END'],
    ]);
  });
});

describe('VALARM round-trip', () => {
  it('an event saved unchanged keeps an absolute and a RELATED=END alarm', () => {
    const [ev] = parseIcalEvents(EVENT, 'cal');
    expect(triggers(serializeIcalEvent(ev!))).toEqual([
      'TRIGGER;VALUE=DATE-TIME:20260715T130000Z',
      'TRIGGER;RELATED=END:-PT5M',
      'TRIGGER;RELATED=START:-PT15M',
    ]);
  });

  it('a task saved unchanged keeps an absolute and a RELATED=END alarm', () => {
    const task = { ...parseVTodoToTaskJson(TODO)!.data, alarms: parseAlarmsFromIcs(TODO) };
    expect(triggers(serializeIcalTask(task, TODO))).toEqual([
      'TRIGGER;VALUE=DATE-TIME:20261222T140000Z',
      'TRIGGER;RELATED=END:-PT1H',
    ]);
  });
});

describe('VALARM serialize', () => {
  const withAlarms = (alarms: AlarmJson[]) => {
    const [ev] = parseIcalEvents(EVENT, 'cal');
    return serializeIcalEvent({ ...ev!, alarms });
  };

  it('accepts an absolute trigger in the iCalendar basic form', () => {
    const out = withAlarms([{ action: 'DISPLAY', trigger: '20260715T130000Z', description: '' }]);
    expect(triggers(out)).toEqual(['TRIGGER;VALUE=DATE-TIME:20260715T130000Z']);
  });

  it('writes an absolute trigger given with an offset in UTC', () => {
    const out = withAlarms([
      { action: 'DISPLAY', trigger: '2026-07-15T08:00:00-05:00', description: '' },
    ]);
    expect(triggers(out)).toEqual(['TRIGGER;VALUE=DATE-TIME:20260715T130000Z']);
  });

  it('accepts a duration with an explicit + sign', () => {
    const out = withAlarms([{ action: 'DISPLAY', trigger: '+PT10M', description: '' }]);
    expect(triggers(out)).toEqual(['TRIGGER;RELATED=START:PT10M']);
  });

  it('refuses to write an unparseable trigger instead of corrupting the file', () => {
    expect(() =>
      withAlarms([{ action: 'DISPLAY', trigger: 'not a date', description: '' }]),
    ).toThrow('Invalid alarm trigger');
  });
});
