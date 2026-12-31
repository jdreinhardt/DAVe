// A save keeps what a VALARM carries beyond AlarmJson. Every alarm used to be
// rebuilt from AlarmJson (action, trigger, RELATED, description), which dropped an
// AUDIO alarm's sound (ATTACH), ACKNOWLEDGED (so a dismissed alarm fired again
// elsewhere), REPEAT/DURATION, UID and X- properties: always for tasks, and for
// events whenever that alarm was edited.
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import type { AlarmJson, TaskJson } from '@dave/shared';
import {
  parseAlarmsFromIcs,
  parseIcalEvents,
  parseVTodoToTaskJson,
  serializeIcalEvent,
  serializeIcalTask,
} from '../lib/ical.js';

// ical.js ships CommonJS only with no official TypeScript types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ICAL = createRequire(import.meta.url)('ical.js') as any;

const cal = (...body: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...body, 'END:VCALENDAR'].join('\r\n');

const ALARMS = [
  // Apple's sound alarm: a UID, its sound and X- properties.
  'BEGIN:VALARM',
  'UID:A1-SOUND',
  'X-WR-ALARMUID:A1-SOUND',
  'ACTION:AUDIO',
  'ATTACH;VALUE=URI:Chord',
  'TRIGGER;X-TEST-PARAM=keep:-PT15M',
  'X-APPLE-DEFAULT-ALARM:TRUE',
  'END:VALARM',
  // Dismissed (RFC 9074), no UID.
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'DESCRIPTION:Leave now',
  'TRIGGER;RELATED=START:-PT30M',
  'ACKNOWLEDGED:20260101T000000Z',
  'END:VALARM',
  // Repeating.
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'DESCRIPTION:Again',
  'TRIGGER:-PT1H',
  'REPEAT:2',
  'DURATION:PT5M',
  'END:VALARM',
  // Email, with what only EMAIL carries.
  'BEGIN:VALARM',
  'ACTION:EMAIL',
  'DESCRIPTION:Mail body',
  'SUMMARY:Mail subject',
  'ATTENDEE:mailto:someone@example.com',
  'TRIGGER:-P1D',
  'END:VALARM',
];

const EVENT = cal(
  'BEGIN:VEVENT',
  'UID:ev-fidelity',
  'DTSTAMP:20260101T000000Z',
  'DTSTART:20260715T140000Z',
  'DTEND:20260715T150000Z',
  'SUMMARY:Meeting',
  ...ALARMS,
  'END:VEVENT',
);

const TODO = cal(
  'BEGIN:VTODO',
  'UID:todo-fidelity',
  'DTSTAMP:20260101T000000Z',
  'DUE:20260715T150000Z',
  'SUMMARY:Task',
  ...ALARMS,
  'END:VTODO',
);

/** Each VALARM of the output as its unfolded lines. */
function valarms(ics: string): string[][] {
  const out: string[][] = [];
  let cur: string[] | null = null;
  for (const l of ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    if (l === 'BEGIN:VALARM') cur = [];
    else if (l === 'END:VALARM') {
      if (cur) out.push(cur);
      cur = null;
    } else if (cur) cur.push(l);
  }
  return out;
}

const sorted = (block: string[]) => [...block].sort();

/**
 * The stored VALARMs as ical.js writes them back. That is the text a kept alarm
 * comes out as: ical.js drops parameters that restate a property's default value
 * type, so `ATTACH;VALUE=URI:Chord` becomes the equivalent `ATTACH:Chord`.
 */
const STORED = valarms(new ICAL.Component(ICAL.parse(cal(...ALARMS))).toString());

// Both item types go through the same alarm code; run every case on each.
const kinds = [
  {
    name: 'event',
    read: () => parseIcalEvents(EVENT, 'cal')[0]!.alarms,
    save: (alarms: AlarmJson[], summary?: string) => {
      const ev = parseIcalEvents(EVENT, 'cal')[0]!;
      return serializeIcalEvent({ ...ev, alarms, summary: summary ?? ev.summary }, EVENT);
    },
  },
  {
    name: 'task',
    read: () => parseAlarmsFromIcs(TODO),
    save: (alarms: AlarmJson[], summary?: string) => {
      const task: TaskJson = parseVTodoToTaskJson(TODO)!.data;
      return serializeIcalTask({ ...task, alarms, summary: summary ?? task.summary }, TODO);
    },
  },
];

describe.each(kinds)('VALARM fidelity: $name', ({ name, read, save }) => {
  it('keeps every alarm exactly as stored on an unchanged save', () => {
    expect(valarms(save(read())).map(sorted)).toEqual(STORED.map(sorted));
  });

  it('keeps them when the client sends no keys', () => {
    const keyless = read().map(({ key: _key, ...a }) => a);
    expect(valarms(save(keyless)).map(sorted)).toEqual(STORED.map(sorted));
  });

  it("editing one alarm's trigger keeps the others identical", () => {
    const alarms = read();
    alarms[1] = { ...alarms[1]!, trigger: '-PT45M' };
    const out = valarms(save(alarms));
    expect(out).toHaveLength(4);
    expect(out[0]).toEqual(STORED[0]);
    expect(out[2]).toEqual(STORED[2]);
    expect(out[3]).toEqual(STORED[3]);
    expect(out[1]).toContain('TRIGGER;RELATED=START:-PT45M');
    expect(out[1]).toContain('ACKNOWLEDGED:20260101T000000Z');
  });

  it('an edited alarm keeps its UID, sound, X- properties and TRIGGER parameters', () => {
    const alarms = read();
    alarms[0] = { ...alarms[0]!, trigger: '-PT5M' };
    const out = valarms(save(alarms))[0]!;
    expect(sorted(out)).toEqual(
      sorted(
        STORED[0]!.map((l) => (l.startsWith('TRIGGER') ? 'TRIGGER;X-TEST-PARAM=keep:-PT5M' : l)),
      ),
    );
  });

  it('an edited repeating alarm keeps REPEAT and DURATION', () => {
    const alarms = read();
    alarms[2] = { ...alarms[2]!, description: 'Changed' };
    const out = valarms(save(alarms))[2]!;
    expect(out).toEqual(expect.arrayContaining(['REPEAT:2', 'DURATION:PT5M']));
    expect(out).toContain('DESCRIPTION:Changed');
    expect(out).toContain('TRIGGER:-PT1H');
  });

  it('switching to RELATED=END sets the parameter on the stored trigger', () => {
    const alarms = read();
    alarms[2] = { ...alarms[2]!, related: 'END' };
    expect(valarms(save(alarms))[2]).toContain('TRIGGER;RELATED=END:-PT1H');
  });

  it('an edited alarm moved to an absolute time is written in UTC', () => {
    const alarms = read();
    alarms[1] = { ...alarms[1]!, trigger: '2026-07-15T12:00:00.000Z' };
    const out = valarms(save(alarms))[1]!;
    expect(out).toContain('TRIGGER;VALUE=DATE-TIME:20260715T120000Z');
    expect(out.join('\n')).not.toContain('RELATED');
  });

  it("a changed action drops the old action's properties but keeps the rest", () => {
    const alarms = read();
    alarms[0] = { ...alarms[0]!, action: 'DISPLAY' };
    alarms[3] = { ...alarms[3]!, action: 'DISPLAY' };
    const [sound, , , email] = valarms(save(alarms));
    expect(sound).toContain('ACTION:DISPLAY');
    expect(sound).toContain('UID:A1-SOUND');
    expect(sound).toContain('X-WR-ALARMUID:A1-SOUND');
    expect(sound).toContain(`DESCRIPTION:${name === 'event' ? 'Meeting' : 'Task'}`);
    expect(sound!.some((l) => l.startsWith('ATTACH'))).toBe(false);
    expect(email!.some((l) => l.startsWith('ATTENDEE') || l.startsWith('SUMMARY'))).toBe(false);
    expect(email).toContain('DESCRIPTION:Mail body');
  });

  it('removing one alarm keeps the others identical', () => {
    const alarms = read();
    alarms.splice(1, 1);
    expect(valarms(save(alarms))).toEqual([STORED[0], STORED[2], STORED[3]]);
  });

  it('removing every alarm leaves none (#39)', () => {
    // A task's empty list used to be read as "alarms not sent" and kept them all.
    expect(valarms(save([]))).toEqual([]);
  });

  it('an edit next to a removal keeps each alarm on its own VALARM', () => {
    // Without keys, the edited alarm could only be matched by position and would
    // have taken the removed one's details.
    const alarms = read();
    const edited = { ...alarms[1]!, trigger: '-PT20M' };
    const out = valarms(save([edited, alarms[2]!, alarms[3]!]));
    expect(out[0]).toContain('ACKNOWLEDGED:20260101T000000Z');
    expect(out[0]!.some((l) => l.includes('A1-SOUND'))).toBe(false);
    expect(out.slice(1)).toEqual([STORED[2], STORED[3]]);
  });

  it('a new alarm is added without touching the stored ones', () => {
    const out = valarms(
      save([...read(), { action: 'DISPLAY', trigger: '-PT2M', description: 'New' }]),
    );
    expect(out.slice(0, 4)).toEqual(STORED);
    expect(out[4]).toEqual(['ACTION:DISPLAY', 'TRIGGER;RELATED=START:-PT2M', 'DESCRIPTION:New']);
  });

  it('a stale key falls back to matching by content', () => {
    const alarms = read().map((a) => ({ ...a, key: 'h:stale' }));
    expect(valarms(save(alarms)).map(sorted)).toEqual(STORED.map(sorted));
  });
});

describe('VALARM on a task save that leaves alarms out', () => {
  it('keeps the stored alarms untouched', () => {
    const task: Partial<TaskJson> = { ...parseVTodoToTaskJson(TODO)!.data, summary: 'Renamed' };
    delete task.alarms;
    const out = serializeIcalTask(task as TaskJson, TODO);
    expect(valarms(out).map(sorted)).toEqual(STORED.map(sorted));
  });
});

describe('VALARM keys', () => {
  it("is the alarm's UID when it has one, and a hash of its text otherwise", () => {
    const keys = parseAlarmsFromIcs(TODO).map((a) => a.key);
    expect(keys[0]).toBe('u:A1-SOUND');
    expect(keys.slice(1).every((k) => /^h:/.test(k ?? ''))).toBe(true);
    expect(new Set(keys).size).toBe(4);
  });

  it('is the same for an event and a task carrying the same VALARM', () => {
    expect(parseIcalEvents(EVENT, 'cal')[0]!.alarms.map((a) => a.key)).toEqual(
      parseAlarmsFromIcs(TODO).map((a) => a.key),
    );
  });
});

describe('VALARM text following the title', () => {
  const ICS = cal(
    'BEGIN:VTODO',
    'UID:todo-rename',
    'DTSTAMP:20260101T000000Z',
    'SUMMARY:Old title',
    'BEGIN:VALARM',
    'UID:RENAME-1',
    'ACTION:DISPLAY',
    'DESCRIPTION:Old title',
    'TRIGGER:-PT10M',
    'END:VALARM',
    'END:VTODO',
  );

  it('a rename updates the text in place and keeps the UID', () => {
    const task = parseVTodoToTaskJson(ICS)!.data;
    // The form sends an empty text for an alarm whose text was the title.
    const alarms = parseAlarmsFromIcs(ICS).map((a) => ({ ...a, description: '' }));
    const out = valarms(serializeIcalTask({ ...task, summary: 'New title', alarms }, ICS));
    expect(sorted(out[0]!)).toEqual(
      sorted(['UID:RENAME-1', 'ACTION:DISPLAY', 'DESCRIPTION:New title', 'TRIGGER:-PT10M']),
    );
  });
});
