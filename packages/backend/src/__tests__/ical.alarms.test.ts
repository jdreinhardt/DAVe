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
      key: expect.stringMatching(/^h:/),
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

  it('marks an unparseable trigger as a client error, not a DAV failure', () => {
    let err: unknown;
    try {
      withAlarms([{ action: 'DISPLAY', trigger: 'not a date', description: '' }]);
    } catch (e) {
      err = e;
    }
    expect((err as { statusCode?: number }).statusCode).toBe(400);
  });

  it('fills an empty description with the current title', () => {
    const [ev] = parseIcalEvents(EVENT, 'cal');
    const out = serializeIcalEvent({
      ...ev!,
      summary: 'Standup',
      alarms: [{ action: 'DISPLAY', trigger: '-PT15M', description: '' }],
    });
    expect(out).toContain('DESCRIPTION:Standup');
  });
});

// Actions other than DISPLAY and EMAIL. Apple Calendar writes ACTION:NONE with a
// 1976 trigger to mean "no alert"; turning it into DISPLAY made a real alarm of it.
describe('VALARM actions', () => {
  const APPLE = cal(
    'BEGIN:VEVENT',
    'UID:ev-apple',
    'DTSTAMP:20260101T000000Z',
    'DTSTART:20260715T140000Z',
    'DTEND:20260715T150000Z',
    'SUMMARY:Meeting',
    'BEGIN:VALARM',
    'ACTION:NONE',
    'TRIGGER;VALUE=DATE-TIME:19760401T005545Z',
    'END:VALARM',
    'BEGIN:VALARM',
    'ACTION:AUDIO',
    'TRIGGER:-PT10M',
    'END:VALARM',
    'END:VEVENT',
  );

  it('keeps NONE and AUDIO as read', () => {
    const [ev] = parseIcalEvents(APPLE, 'cal');
    expect(ev!.alarms.map((a) => a.action)).toEqual(['NONE', 'AUDIO']);
  });

  it('writes them back without inventing a DESCRIPTION', () => {
    const [ev] = parseIcalEvents(APPLE, 'cal');
    const out = serializeIcalEvent(ev!).replace(/\r\n[ \t]/g, '');
    expect(out).toContain('ACTION:NONE');
    expect(out).toContain('ACTION:AUDIO');
    expect(out).not.toContain('ACTION:DISPLAY');
    expect(out).not.toContain('DESCRIPTION');
    expect(triggers(out)).toEqual([
      'TRIGGER;VALUE=DATE-TIME:19760401T005545Z',
      'TRIGGER;RELATED=START:-PT10M',
    ]);
  });

  it('reads an unknown action as DISPLAY', () => {
    const ics = EVENT.replace('ACTION:DISPLAY', 'ACTION:X-PROCEDURE');
    const [ev] = parseIcalEvents(ics, 'cal');
    expect(ev!.alarms[0]!.action).toBe('DISPLAY');
  });
});

describe('VALARM absolute trigger zones', () => {
  const withTrigger = (trigger: string) =>
    parseIcalEvents(EVENT.replace('TRIGGER;VALUE=DATE-TIME:20260715T130000Z', trigger), 'cal')[0]!
      .alarms[0]!.trigger;

  // The parser used to read these in the server's zone, so the alarm moved with TZ.
  const inServerZone = (fn: () => void) => {
    const saved = process.env.TZ;
    process.env.TZ = 'America/Denver';
    try {
      fn();
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  };

  it('honors a TZID naming an IANA zone', () => {
    inServerZone(() => {
      expect(withTrigger('TRIGGER;VALUE=DATE-TIME;TZID=Europe/Berlin:20260715T130000')).toBe(
        '2026-07-15T11:00:00.000Z',
      );
    });
  });

  it("honors a TZID the file's VTIMEZONE defines, even one Intl doesn't know", () => {
    const ics = EVENT.replace(
      'TRIGGER;VALUE=DATE-TIME:20260715T130000Z',
      'TRIGGER;VALUE=DATE-TIME;TZID=W. Europe Standard Time:20260715T130000',
    ).replace(
      'BEGIN:VEVENT',
      [
        'BEGIN:VTIMEZONE',
        'TZID:W. Europe Standard Time',
        'BEGIN:STANDARD',
        'DTSTART:16011028T030000',
        'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10',
        'TZOFFSETFROM:+0200',
        'TZOFFSETTO:+0100',
        'END:STANDARD',
        'BEGIN:DAYLIGHT',
        'DTSTART:16010325T020000',
        'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3',
        'TZOFFSETFROM:+0100',
        'TZOFFSETTO:+0200',
        'END:DAYLIGHT',
        'END:VTIMEZONE',
        'BEGIN:VEVENT',
      ].join('\r\n'),
    );
    inServerZone(() => {
      expect(parseIcalEvents(ics, 'cal')[0]!.alarms[0]!.trigger).toBe('2026-07-15T11:00:00.000Z');
    });
  });

  it('reads a floating time, or a TZID it does not know, as UTC', () => {
    inServerZone(() => {
      expect(withTrigger('TRIGGER;VALUE=DATE-TIME:20260715T130000')).toBe(
        '2026-07-15T13:00:00.000Z',
      );
      expect(
        withTrigger('TRIGGER;VALUE=DATE-TIME;TZID=W. Europe Standard Time:20260715T130000'),
      ).toBe('2026-07-15T13:00:00.000Z');
    });
  });
});

describe('VALARM without a trigger', () => {
  const NO_TRIGGER = EVENT.replace('TRIGGER;VALUE=DATE-TIME:20260715T130000Z\r\n', '');

  it('is dropped on parse, so the item still saves', () => {
    const [ev] = parseIcalEvents(NO_TRIGGER, 'cal');
    expect(ev!.alarms.map((a) => a.trigger)).toEqual(['-PT5M', '-PT15M']);
    expect(() => serializeIcalEvent(ev!)).not.toThrow();
  });
});
