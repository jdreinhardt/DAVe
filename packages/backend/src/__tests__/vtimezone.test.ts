import { describe, it, expect } from 'vitest';
import type { EventJson } from '@dave/shared';
import { vtimezoneFromIntl } from '../lib/vtimezone.js';
import { parseIcalEvents, serializeIcalEvent } from '../lib/ical.js';

// The VTIMEZONEs DAVe writes for new events come from the runtime's zone data. A
// wrong rule puts every occurrence on the far side of a DST change an hour off, in
// DAVe and in every other client reading the file.

describe('vtimezoneFromIntl', () => {
  it('writes yearly weekday rules for a zone that has them', () => {
    expect(vtimezoneFromIntl('America/Chicago', 2025)!.split('\r\n')).toEqual([
      'BEGIN:VTIMEZONE',
      'TZID:America/Chicago',
      'BEGIN:DAYLIGHT',
      'TZOFFSETFROM:-0600',
      'TZOFFSETTO:-0500',
      'DTSTART:20250309T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
      'END:DAYLIGHT',
      'BEGIN:STANDARD',
      'TZOFFSETFROM:-0500',
      'TZOFFSETTO:-0600',
      'DTSTART:20251102T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
      'END:STANDARD',
      'END:VTIMEZONE',
    ]);
  });

  it('uses "last weekday" rules where those fit', () => {
    expect(vtimezoneFromIntl('Europe/Berlin', 2025)).toContain(
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
    );
  });

  it('writes one fixed offset for a zone without DST', () => {
    const v = vtimezoneFromIntl('Asia/Tokyo', 2025)!;
    expect(v).toContain('TZOFFSETTO:+0900');
    expect(v).not.toContain('DAYLIGHT');
  });

  it('returns null for a zone the runtime does not know', () => {
    expect(vtimezoneFromIntl('Not/AZone', 2025)).toBeNull();
  });

  // Every zone kind: weekday rules both hemispheres, half-hour and 45-minute
  // offsets, and zones whose dates aren't weekday-based (listed as RDATEs).
  const ZONES = [
    'America/Chicago',
    'Europe/London',
    'Europe/Dublin',
    'Australia/Sydney',
    'Australia/Lord_Howe',
    'Pacific/Chatham',
    'America/Santiago',
    'Africa/Casablanca',
    'Asia/Jerusalem',
    'Asia/Kolkata',
    'Asia/Tokyo',
  ];
  const wall = (ms: number, zone: string) => {
    const p: Record<string, string> = {};
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
    return `${p.year}${p.month}${p.day}T${p.hour}${p.minute}00`;
  };

  it.each(ZONES)(
    '%s: an event written with it reads back at the same instant for years',
    (zone) => {
      for (let year = 2026; year <= 2036; year++) {
        for (const month of [1, 4, 7, 10]) {
          const start = new Date(Date.UTC(year, month - 1, 15, 15, 30)).toISOString();
          const ev: EventJson = {
            uid: 'z',
            summary: 'z',
            description: '',
            location: '',
            start,
            end: start,
            allDay: false,
            tzid: zone,
            recurrenceRule: null,
            recurrenceId: null,
            alarms: [],
            attendees: [],
            calendarId: 'cal',
            color: null,
          };
          const ics = serializeIcalEvent(ev);
          const dtstart = ics.split('\r\n').find((l) => l.startsWith('DTSTART;TZID='));
          expect(dtstart).toBe(`DTSTART;TZID=${zone}:${wall(Date.parse(start), zone)}`);
          expect(parseIcalEvents(ics, 'cal')[0]!.start).toBe(start);
        }
      }
    },
  );
});
