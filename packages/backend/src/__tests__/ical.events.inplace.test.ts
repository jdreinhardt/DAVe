// Events are edited in place: a save changes only what EventJson carries and keeps
// the rest of the server copy (VTIMEZONEs with their DST rules, EXDATE/RDATE,
// attendees, X- properties). Rebuilding from EventJson used to drop all of that:
// "edit all" brought deleted occurrences back, and a one-offset VTIMEZONE moved the
// series by an hour across DST.
//
// The process zone is pinned to UTC, as in the Docker image.
import { describe, it, expect, vi } from 'vitest';
import type { EventJson } from '@dave/shared';

vi.hoisted(() => {
  process.env.TZ = 'UTC';
});

import {
  addExdate,
  continuationBaseIcs,
  injectException,
  parseIcalEvents,
  serializeIcalEvent,
  truncateRrule,
  updateMasterVevent,
} from '../lib/ical.js';

const CHI_VTZ = [
  'BEGIN:VTIMEZONE',
  'TZID:America/Chicago',
  'X-LIC-LOCATION:America/Chicago',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:-0600',
  'TZOFFSETTO:-0500',
  'TZNAME:CDT',
  'DTSTART:19700308T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0600',
  'TZNAME:CST',
  'DTSTART:19701101T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
];

const cal = (...body: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...body, 'END:VCALENDAR'].join('\r\n');

/** Unfolded lines of the nth `comp` component. */
function lines(ics: string, comp = 'VEVENT', nth = 0): string[] {
  const all = ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out: string[][] = [];
  let cur: string[] | null = null;
  let depth = 0;
  for (const l of all) {
    if (l === `BEGIN:${comp}`) {
      cur = [];
      depth = 0;
    } else if (l === `END:${comp}` && depth === 0) {
      if (cur) out.push(cur);
      cur = null;
    } else if (cur) {
      if (l.startsWith('BEGIN:')) depth++;
      if (l.startsWith('END:')) depth--;
      cur.push(l);
    }
  }
  return out[nth] ?? [];
}
const prop = (ics: string, name: string, comp?: string, nth?: number) =>
  lines(ics, comp, nth).filter((l) => l.startsWith(name + ':') || l.startsWith(name + ';'));
const vtimezones = (ics: string) => ics.match(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE/g) ?? [];

const SINGLE = cal(
  ...CHI_VTZ,
  'BEGIN:VEVENT',
  'UID:ev2',
  'DTSTAMP:20260101T000000Z',
  'SUMMARY;LANGUAGE=en:Dentist',
  'DTSTART;TZID=America/Chicago:20260715T090000',
  'DTEND;TZID=America/Chicago:20260715T100000',
  'ORGANIZER;CN=Ann:mailto:ann@example.com',
  'ATTENDEE;CN=Bob;PARTSTAT=ACCEPTED:mailto:bob@example.com',
  'X-DAVE-PROBE:keep me',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'DESCRIPTION:Reminder',
  'TRIGGER:-PT15M',
  'X-WR-ALARMUID:abc',
  'END:VALARM',
  'END:VEVENT',
);

const RECURRING = cal(
  ...CHI_VTZ,
  'BEGIN:VEVENT',
  'UID:ev1',
  'DTSTAMP:20260101T000000Z',
  'SUMMARY:Weekly standup',
  'DTSTART;TZID=America/Chicago:20260105T090000',
  'DTEND;TZID=America/Chicago:20260105T093000',
  'RRULE:FREQ=WEEKLY;BYDAY=MO',
  'EXDATE;TZID=America/Chicago:20260112T090000',
  'RDATE;TZID=America/Chicago:20260108T090000',
  'X-DAVE-PROBE:keep me',
  'END:VEVENT',
  // A moved summer occurrence (09:00 -> 10:00 CDT).
  'BEGIN:VEVENT',
  'UID:ev1',
  'DTSTAMP:20260101T000000Z',
  'SUMMARY:Weekly standup (moved)',
  'RECURRENCE-ID;TZID=America/Chicago:20260706T090000',
  'DTSTART;TZID=America/Chicago:20260706T100000',
  'DTEND;TZID=America/Chicago:20260706T103000',
  'END:VEVENT',
);

const single = () => parseIcalEvents(SINGLE, 'cal')[0]!;
const occurrence = (ics: string, day: string) =>
  parseIcalEvents(ics, 'cal', `${day}T00:00:00Z`, `${day}T23:59:59Z`);

describe('editing a single event in place', () => {
  it('a title change keeps times, zones, attendees, alarms and unknown properties', () => {
    const out = serializeIcalEvent({ ...single(), summary: 'Dentist (moved)' }, SINGLE);
    expect(prop(out, 'SUMMARY')).toEqual(['SUMMARY;LANGUAGE=en:Dentist (moved)']);
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20260715T090000']);
    expect(prop(out, 'DTEND')).toEqual(['DTEND;TZID=America/Chicago:20260715T100000']);
    expect(vtimezones(out)).toEqual(vtimezones(SINGLE));
    expect(prop(out, 'ORGANIZER')).toEqual(['ORGANIZER;CN=Ann:mailto:ann@example.com']);
    expect(prop(out, 'ATTENDEE')).toHaveLength(1);
    expect(prop(out, 'X-DAVE-PROBE')).toEqual(['X-DAVE-PROBE:keep me']);
    expect(prop(out, 'X-WR-ALARMUID', 'VALARM')).toEqual(['X-WR-ALARMUID:abc']);
  });

  it('an unchanged summary keeps its parameters', () => {
    const out = serializeIcalEvent({ ...single(), location: 'Clinic' }, SINGLE);
    expect(prop(out, 'SUMMARY')).toEqual(['SUMMARY;LANGUAGE=en:Dentist']);
    expect(prop(out, 'LOCATION')).toEqual(['LOCATION:Clinic']);
  });

  it('a moved event keeps its TZID, at the right wall time across DST', () => {
    // 09:00 CST on 2026-12-15 is 15:00Z.
    const out = serializeIcalEvent(
      { ...single(), start: '2026-12-15T15:00:00.000Z', end: '2026-12-15T16:00:00.000Z' },
      SINGLE,
    );
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20261215T090000']);
    expect(parseIcalEvents(out, 'cal')[0]!.start).toBe('2026-12-15T15:00:00.000Z');
  });

  it('tzid null keeps the original zone', () => {
    const out = serializeIcalEvent({ ...single(), tzid: null }, SINGLE);
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20260715T090000']);
  });

  it('a new zone chosen in the form is written with a VTIMEZONE for it', () => {
    const out = serializeIcalEvent({ ...single(), tzid: 'Europe/Berlin' }, SINGLE);
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=Europe/Berlin:20260715T160000']);
    expect(vtimezones(out).some((v) => v.includes('TZID:Europe/Berlin'))).toBe(true);
    expect(parseIcalEvents(out, 'cal')[0]!.start).toBe('2026-07-15T14:00:00.000Z');
  });

  it('a UTC event stays UTC, and a floating one floating', () => {
    const utc = cal(
      'BEGIN:VEVENT',
      'UID:u1',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:u',
      'DTSTART:20260715T090000Z',
      'DTEND:20260715T100000Z',
      'END:VEVENT',
    );
    const u = parseIcalEvents(utc, 'cal')[0]!;
    expect(
      prop(
        serializeIcalEvent(
          { ...u, start: '2026-07-16T09:00:00.000Z', end: '2026-07-16T10:00:00.000Z' },
          utc,
        ),
        'DTSTART',
      ),
    ).toEqual(['DTSTART:20260716T090000Z']);

    const floating = cal(
      'BEGIN:VEVENT',
      'UID:f1',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:f',
      'DTSTART:20260715T090000',
      'DTEND:20260715T100000',
      'END:VEVENT',
    );
    const f = parseIcalEvents(floating, 'cal')[0]!;
    expect(prop(serializeIcalEvent({ ...f, summary: 'g' }, floating), 'DTSTART')).toEqual([
      'DTSTART:20260715T090000',
    ]);
    const moved = new Date(Date.parse(f.start) + 86_400_000).toISOString();
    const end = new Date(Date.parse(f.end) + 86_400_000).toISOString();
    expect(prop(serializeIcalEvent({ ...f, start: moved, end }, floating), 'DTSTART')).toEqual([
      'DTSTART:20260716T090000',
    ]);
  });

  it('a DURATION event keeps DURATION, updated when its length changes', () => {
    const ics = cal(
      'BEGIN:VEVENT',
      'UID:d1',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:d',
      'DTSTART:20260715T090000Z',
      'DURATION:PT1H',
      'END:VEVENT',
    );
    const ev = parseIcalEvents(ics, 'cal')[0]!;
    const same = serializeIcalEvent({ ...ev, summary: 'e' }, ics);
    expect([prop(same, 'DURATION'), prop(same, 'DTEND')]).toEqual([['DURATION:PT1H'], []]);
    const longer = serializeIcalEvent({ ...ev, end: '2026-07-15T11:00:00.000Z' }, ics);
    expect(prop(longer, 'DURATION')).toEqual(['DURATION:PT2H']);
  });

  it('a recurrence rule the client cannot represent is not removed', () => {
    const ics = cal(
      'BEGIN:VEVENT',
      'UID:h1',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:h',
      'DTSTART:20260715T090000Z',
      'DTEND:20260715T091500Z',
      'RRULE:FREQ=HOURLY;COUNT=3',
      'END:VEVENT',
    );
    const ev = parseIcalEvents(ics, 'cal')[0]!;
    expect(ev.recurrenceRule).toBeNull();
    expect(prop(serializeIcalEvent({ ...ev, summary: 'i' }, ics), 'RRULE')).toEqual([
      'RRULE:FREQ=HOURLY;COUNT=3',
    ]);
  });
});

describe('new events', () => {
  const NEW: EventJson = {
    uid: 'n1',
    summary: 'new',
    description: '',
    location: '',
    start: '2026-01-05T15:00:00.000Z',
    end: '2026-01-05T15:30:00.000Z',
    allDay: false,
    tzid: 'America/Chicago',
    recurrenceRule: { freq: 'WEEKLY', raw: 'FREQ=WEEKLY;BYDAY=MO' },
    recurrenceId: null,
    alarms: [],
    attendees: [],
    calendarId: 'cal',
    color: null,
  };

  it('get a VTIMEZONE with DST rules, so summer occurrences keep their wall time', () => {
    const out = serializeIcalEvent(NEW);
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20260105T090000']);
    expect(out).toContain('BEGIN:DAYLIGHT');
    expect(occurrence(out, '2026-07-06').map((e) => e.start)).toEqual(['2026-07-06T14:00:00.000Z']);
  });

  it('without a zone are UTC', () => {
    expect(prop(serializeIcalEvent({ ...NEW, tzid: null }), 'DTSTART')).toEqual([
      'DTSTART:20260105T150000Z',
    ]);
  });
});

describe('a TZID without its VTIMEZONE (RFC 7809)', () => {
  it('is read in that zone, not as UTC', () => {
    const ics = cal(
      'BEGIN:VEVENT',
      'UID:z1',
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:z',
      'DTSTART;TZID=America/Chicago:20260715T090000',
      'DTEND;TZID=America/Chicago:20260715T100000',
      'END:VEVENT',
    );
    expect(parseIcalEvents(ics, 'cal')[0]!.start).toBe('2026-07-15T14:00:00.000Z');
  });
});

describe('recurring events', () => {
  const jan19 = () => occurrence(RECURRING, '2026-01-19')[0]!;

  it('scope=all keeps the VTIMEZONE, EXDATE, RDATE and unknown properties', () => {
    const out = updateMasterVevent(RECURRING, { ...jan19(), summary: 'renamed' });
    expect(vtimezones(out)).toEqual(vtimezones(RECURRING));
    expect(prop(out, 'EXDATE')).toEqual(['EXDATE;TZID=America/Chicago:20260112T090000']);
    expect(prop(out, 'RDATE')).toEqual(['RDATE;TZID=America/Chicago:20260108T090000']);
    expect(prop(out, 'X-DAVE-PROBE')).toEqual(['X-DAVE-PROBE:keep me']);
    expect(prop(out, 'SUMMARY')).toEqual(['SUMMARY:renamed']);
  });

  it('scope=all: the deleted occurrence stays deleted and the summer exception stays put', () => {
    const out = updateMasterVevent(RECURRING, { ...jan19(), summary: 'renamed' });
    expect(occurrence(out, '2026-01-12')).toEqual([]);
    expect(occurrence(out, '2026-07-06').map((e) => e.start)).toEqual(['2026-07-06T15:00:00.000Z']);
    expect(occurrence(out, '2026-08-03').map((e) => e.start)).toEqual(['2026-08-03T14:00:00.000Z']);
  });

  it('scope=all moving the series an hour moves its EXDATEs and exceptions too', () => {
    const occ = jan19();
    const hour = 3_600_000;
    const out = updateMasterVevent(RECURRING, {
      ...occ,
      start: new Date(Date.parse(occ.start) + hour).toISOString(),
      end: new Date(Date.parse(occ.end) + hour).toISOString(),
    });
    expect(prop(out, 'DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20260105T100000']);
    expect(prop(out, 'EXDATE')).toEqual(['EXDATE;TZID=America/Chicago:20260112T100000']);
    expect(occurrence(out, '2026-01-12')).toEqual([]);
    // The July exception is still paired with its (now 10:00) occurrence: one entry.
    expect(occurrence(out, '2026-07-06').map((e) => e.start)).toEqual(['2026-07-06T15:00:00.000Z']);
    expect(occurrence(out, '2026-08-03').map((e) => e.start)).toEqual(['2026-08-03T15:00:00.000Z']);
  });

  it("scope=this adds an exception copied from the master, in the master's zone form", () => {
    const occ = occurrence(RECURRING, '2026-02-02')[0]!;
    const out = injectException(RECURRING, {
      ...occ,
      start: '2026-02-02T16:00:00.000Z',
      end: '2026-02-02T16:30:00.000Z',
    });
    const exc = (name: string) => prop(out, name, 'VEVENT', 2);
    expect(exc('RECURRENCE-ID')).toEqual(['RECURRENCE-ID;TZID=America/Chicago:20260202T090000']);
    expect(exc('DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20260202T100000']);
    expect(exc('X-DAVE-PROBE')).toEqual(['X-DAVE-PROBE:keep me']);
    expect(exc('RRULE')).toEqual([]);
    expect(occurrence(out, '2026-02-02').map((e) => e.start)).toEqual(['2026-02-02T16:00:00.000Z']);
  });

  it('scope=this on an existing exception edits it in place', () => {
    const occ = occurrence(RECURRING, '2026-07-06')[0]!;
    const out = injectException(RECURRING, { ...occ, summary: 'moved and renamed' });
    expect(out.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(prop(out, 'SUMMARY', 'VEVENT', 1)).toEqual(['SUMMARY:moved and renamed']);
  });

  it("deleting one occurrence writes its EXDATE in the master's zone form", () => {
    const out = addExdate(RECURRING, '2026-02-02T15:00:00.000Z', false);
    expect(prop(out, 'EXDATE')).toEqual([
      'EXDATE;TZID=America/Chicago:20260112T090000',
      'EXDATE;TZID=America/Chicago:20260202T090000',
    ]);
    expect(occurrence(out, '2026-02-02')).toEqual([]);
  });

  it('"this and following" splits RDATEs and EXDATEs between the two series', () => {
    const cut = '2026-01-10T15:00:00.000Z';
    const truncated = truncateRrule(RECURRING, cut, false);
    expect(prop(truncated, 'RDATE')).toEqual(['RDATE;TZID=America/Chicago:20260108T090000']);
    expect(prop(truncated, 'EXDATE')).toEqual([]);

    const base = continuationBaseIcs(RECURRING, cut, false)!;
    expect(base.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(prop(base, 'RDATE')).toEqual([]);
    expect(prop(base, 'EXDATE')).toEqual(['EXDATE;TZID=America/Chicago:20260112T090000']);
    expect(vtimezones(base)).toEqual(vtimezones(RECURRING));

    const next = serializeIcalEvent(
      {
        ...jan19(),
        uid: 'cont',
        recurrenceId: null,
        start: '2026-01-19T15:00:00.000Z',
        end: '2026-01-19T15:30:00.000Z',
      },
      base,
    );
    expect(prop(next, 'UID')).toEqual(['UID:cont']);
    expect(prop(next, 'X-DAVE-PROBE')).toEqual(['X-DAVE-PROBE:keep me']);
    expect(prop(next, 'DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20260119T090000']);
  });
});

describe('one occurrence changed between all-day and timed', () => {
  // The RECURRENCE-ID identifies the occurrence in the series' own form. Writing it
  // in the edited copy's form matches no occurrence: the edit vanished and the
  // original occurrence stayed.
  const ALL_DAY_SERIES = cal(
    'BEGIN:VEVENT',
    'UID:ad1',
    'DTSTAMP:20260101T000000Z',
    'SUMMARY:Bins out',
    'DTSTART;VALUE=DATE:20260105',
    'DTEND;VALUE=DATE:20260106',
    'RRULE:FREQ=WEEKLY',
    'END:VEVENT',
  );

  it('an all-day occurrence moved into a time slot keeps a DATE RECURRENCE-ID', () => {
    const occ = occurrence(ALL_DAY_SERIES, '2026-07-06')[0]!;
    const timed = {
      ...occ,
      allDay: false,
      tzid: 'America/Chicago',
      start: '2026-07-06T13:00:00.000Z',
      end: '2026-07-06T14:00:00.000Z',
    };
    const out = injectException(ALL_DAY_SERIES, timed);
    expect(prop(out, 'RECURRENCE-ID', 'VEVENT', 1)).toEqual(['RECURRENCE-ID;VALUE=DATE:20260706']);
    const day = occurrence(out, '2026-07-06');
    expect(day.map((e) => [e.start, e.allDay])).toEqual([['2026-07-06T13:00:00.000Z', false]]);

    // Editing that exception again finds it rather than adding a second one.
    const again = injectException(out, { ...day[0]!, summary: 'Bins out late' });
    expect(again.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(occurrence(again, '2026-07-06').map((e) => e.summary)).toEqual(['Bins out late']);
  });

  it('a timed occurrence made all-day keeps its zoned RECURRENCE-ID', () => {
    const occ = occurrence(RECURRING, '2026-02-02')[0]!;
    const out = injectException(RECURRING, {
      ...occ,
      allDay: true,
      tzid: null,
      start: '2026-02-02',
      end: '2026-02-03',
    });
    expect(prop(out, 'RECURRENCE-ID', 'VEVENT', 2)).toEqual([
      'RECURRENCE-ID;TZID=America/Chicago:20260202T090000',
    ]);
    const day = occurrence(out, '2026-02-02');
    expect(day.map((e) => [e.start, e.allDay])).toEqual([['2026-02-02', true]]);
    expect(day[0]!.recurrenceId).toBe(occ.recurrenceId);

    const again = injectException(out, { ...day[0]!, summary: 'Off sick' });
    expect(again.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(occurrence(again, '2026-02-02').map((e) => e.summary)).toEqual(['Off sick']);
  });

  it("deleting an occurrence writes the EXDATE in the series' form, whatever allDay says", () => {
    const out = addExdate(ALL_DAY_SERIES, '2026-07-06', false);
    expect(prop(out, 'EXDATE')).toEqual(['EXDATE;VALUE=DATE:20260706']);
    expect(occurrence(out, '2026-07-06')).toEqual([]);
  });
});

describe('alarms on save', () => {
  // VALARMs carry what AlarmJson doesn't (UID, ACKNOWLEDGED, ATTACH, X- props). An
  // alarm the user didn't touch is kept as stored, including when the client sends
  // an empty text for an alarm whose text was the title (so it follows renames).
  const WITH_ALARMS = cal(
    'BEGIN:VEVENT',
    'UID:al1',
    'DTSTAMP:20260101T000000Z',
    'SUMMARY:Standup',
    'DTSTART:20260715T140000Z',
    'DTEND:20260715T150000Z',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER;RELATED=START:-PT15M',
    'DESCRIPTION:Standup',
    'X-WR-ALARMUID:first',
    'END:VALARM',
    'BEGIN:VALARM',
    'ACTION:AUDIO',
    'TRIGGER:-PT1H',
    'ATTACH:Chord',
    'ACKNOWLEDGED:20260715T130000Z',
    'X-WR-ALARMUID:second',
    'END:VALARM',
    'END:VEVENT',
  );
  const valarms = (ics: string) =>
    ics.replace(/\r\n[ \t]/g, '').match(/BEGIN:VALARM[\s\S]*?END:VALARM/g) ?? [];
  // What the form sends for alarms it didn't change (lib/alarms.ts draftToAlarm).
  const asSent = (e: EventJson) => ({
    ...e,
    alarms: e.alarms.map((a) => ({
      ...a,
      description: a.description === e.summary ? '' : a.description,
    })),
  });
  const loaded = () => parseIcalEvents(WITH_ALARMS, 'cal')[0]!;

  it('an unchanged save keeps every VALARM exactly as stored', () => {
    const out = serializeIcalEvent({ ...asSent(loaded()), location: 'Room 4' }, WITH_ALARMS);
    expect(valarms(out)).toEqual(valarms(WITH_ALARMS));
  });

  it('a renamed event rewrites only the alarm whose text was its title', () => {
    const out = serializeIcalEvent({ ...asSent(loaded()), summary: 'Daily sync' }, WITH_ALARMS);
    const [first, second] = valarms(out);
    expect(first).toContain('DESCRIPTION:Daily sync');
    expect(second).toBe(valarms(WITH_ALARMS)[1]);
  });

  it('editing one alarm keeps the other as stored, and a removed one goes', () => {
    const e = asSent(loaded());
    const edited = serializeIcalEvent(
      { ...e, alarms: [{ ...e.alarms[0]!, trigger: '-PT30M' }, e.alarms[1]!] },
      WITH_ALARMS,
    );
    expect(valarms(edited)[0]).toContain('TRIGGER;RELATED=START:-PT30M');
    // Edited in place: the alarm keeps what the form doesn't show (#41).
    expect(valarms(edited)[0]).toContain('X-WR-ALARMUID:first');
    expect(valarms(edited)[1]).toBe(valarms(WITH_ALARMS)[1]);

    const removed = serializeIcalEvent({ ...e, alarms: [e.alarms[1]!] }, WITH_ALARMS);
    expect(valarms(removed)).toEqual([valarms(WITH_ALARMS)[1]]);
  });
});
