import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildIntegrationApp, loginAndGetCookie, TEST_PASS, TEST_USER } from './setup.js';
import type { AlarmJson, CalendarEvent, EventJson } from '@dave/shared';

let app: FastifyInstance;
let cookie: string;
let calendarId: string;
let calendarUrl: string;

beforeAll(async () => {
  app = await buildIntegrationApp();
  cookie = await loginAndGetCookie(app);

  // Find the seeded calendar
  const calRes = await app.inject({ method: 'GET', url: '/api/calendars', headers: { cookie } });
  const cals = calRes.json() as Array<{ id: string; url: string }>;
  if (!cals.length) throw new Error('No calendars found — is the DAV server seeded?');
  calendarId = cals[0]!.id;
  calendarUrl = cals[0]!.url;
});

afterAll(async () => {
  await app.close();
});

function simpleEvent(uid: string, summary: string): EventJson {
  return {
    uid,
    summary,
    description: '',
    location: '',
    start: '2025-06-15T14:00:00.000Z',
    end: '2025-06-15T15:00:00.000Z',
    allDay: false,
    tzid: null,
    recurrenceRule: null,
    recurrenceId: null,
    alarms: [],
    attendees: [],
    calendarId,
    color: null,
  };
}

describe('events CRUD', () => {
  it('GET /api/calendars/:id/events returns an array for a date range', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/calendars/${calendarId}/events?start=2025-01-01T00:00:00Z&end=2025-12-31T00:00:00Z`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json())).toBe(true);
  });

  it('returns 400 when start/end query params are missing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(400);
  });

  it('full ETag lifecycle: create → update (correct etag) → stale 412 → delete', async () => {
    const uid = `event-integration-${Date.now()}`;

    // Create
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
      payload: { data: simpleEvent(uid, 'Integration Test Event') },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as CalendarEvent;
    expect(created.etag).toBeTruthy();
    const eventId = created.id;
    const etag1 = created.etag;

    // Update with correct etag
    const updateRes = await app.inject({
      method: 'PUT',
      url: `/api/events/${eventId}`,
      headers: { cookie },
      payload: {
        data: { ...simpleEvent(uid, 'Updated Event'), calendarId },
        etag: etag1,
      },
    });
    expect(updateRes.statusCode).toBe(200);
    const updated = updateRes.json() as CalendarEvent;
    const etag2 = updated.etag;
    expect(etag2).toBeTruthy();

    // Update with stale etag → 412
    const staleRes = await app.inject({
      method: 'PUT',
      url: `/api/events/${eventId}`,
      headers: { cookie },
      payload: {
        data: { ...simpleEvent(uid, 'Stale Update'), calendarId },
        etag: etag1,
      },
    });
    expect(staleRes.statusCode).toBe(412);

    // Delete with current etag
    const deleteRes = await app.inject({
      method: 'DELETE',
      url: `/api/events/${eventId}?etag=${encodeURIComponent(etag2)}&calendarId=${encodeURIComponent(calendarId)}`,
      headers: { cookie },
    });
    expect(deleteRes.statusCode).toBe(204);
  });
});

describe('events are edited in place on the server', () => {
  // Written straight to the server, as another client would: a Chicago weekly
  // series with its VTIMEZONE (DST rules), a deleted occurrence, an attendee and an
  // unknown property. Saving through DAVe must keep all of it. (No RDATE: Baikal's
  // time-range query skips a series that has both RRULE and RDATE, with or without
  // DAVe; the unit tests cover RDATE.)
  const davAuth = {
    authorization: `Basic ${Buffer.from(`${TEST_USER}:${TEST_PASS}`).toString('base64')}`,
  };
  const VTZ = [
    'BEGIN:VTIMEZONE',
    'TZID:America/Chicago',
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
  const seed = (uid: string) =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//integration//EN',
      ...VTZ,
      'BEGIN:VEVENT',
      `UID:${uid}`,
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:Weekly standup',
      'DTSTART;TZID=America/Chicago:20260105T090000',
      'DTEND;TZID=America/Chicago:20260105T093000',
      'RRULE:FREQ=WEEKLY;BYDAY=MO',
      'EXDATE;TZID=America/Chicago:20260112T090000',
      'ATTENDEE;CN=Bob;PARTSTAT=ACCEPTED:mailto:bob@example.com',
      'X-DAVE-PROBE:keep me',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');

  const objectUrl = (uid: string) => `${calendarUrl.replace(/\/?$/, '/')}${uid}.ics`;
  const readRaw = async (uid: string) => {
    const res = await fetch(objectUrl(uid), { headers: davAuth });
    expect(res.status).toBe(200);
    return (await res.text()).replace(/\r\n[ \t]/g, '');
  };
  const occurrences = async (day: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/calendars/${calendarId}/events?start=${day}T00:00:00Z&end=${day}T23:59:59Z`,
      headers: { cookie },
    });
    return res.json() as CalendarEvent[];
  };

  it('"edit all" keeps the zone, deleted occurrences, attendees and X- properties', async () => {
    const uid = `inplace-all-${Date.now()}`;
    const put = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: seed(uid),
    });
    expect(put.ok).toBe(true);

    const [jan19] = (await occurrences('2026-01-19')).filter((e) => e.data.uid === uid);
    const res = await app.inject({
      method: 'PUT',
      url: `/api/events/${jan19!.id}`,
      headers: { cookie },
      payload: {
        data: { ...jan19!.data, summary: 'Renamed standup' },
        etag: jan19!.etag,
        scope: 'all',
      },
    });
    expect(res.statusCode).toBe(200);

    const raw = await readRaw(uid);
    expect(raw).toContain('SUMMARY:Renamed standup');
    expect(raw).toContain('DTSTART;TZID=America/Chicago:20260105T090000');
    expect(raw).toContain('EXDATE;TZID=America/Chicago:20260112T090000');
    expect(raw).toContain('X-DAVE-PROBE:keep me');
    expect(raw).toMatch(/ATTENDEE;[^\r\n]*mailto:bob@example\.com/);
    expect(raw).toContain('BEGIN:DAYLIGHT');

    expect((await occurrences('2026-01-12')).filter((e) => e.data.uid === uid)).toEqual([]);
    const july = (await occurrences('2026-07-06')).filter((e) => e.data.uid === uid);
    expect(july.map((e) => e.data.start)).toEqual(['2026-07-06T14:00:00.000Z']); // 09:00 CDT

    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });

  it('"edit all" changing the zone keeps deleted and edited occurrences matched (#81)', async () => {
    const uid = `inplace-zone-${Date.now()}`;
    // Plus an edited occurrence: 26 January moved from 09:00 to 11:00 CST.
    const ics = seed(uid).replace(
      'END:VEVENT\r\nEND:VCALENDAR',
      [
        'END:VEVENT',
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'DTSTAMP:20260101T000000Z',
        'SUMMARY:Weekly standup (moved)',
        'RECURRENCE-ID;TZID=America/Chicago:20260126T090000',
        'DTSTART;TZID=America/Chicago:20260126T110000',
        'DTEND;TZID=America/Chicago:20260126T113000',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
    );
    const put = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: ics,
    });
    expect(put.ok).toBe(true);

    // The form keeps the wall time when the zone changes: 09:00 London is 09:00Z in January.
    const [jan19] = (await occurrences('2026-01-19')).filter((e) => e.data.uid === uid);
    const res = await app.inject({
      method: 'PUT',
      url: `/api/events/${jan19!.id}`,
      headers: { cookie },
      payload: {
        data: {
          ...jan19!.data,
          tzid: 'Europe/London',
          start: '2026-01-19T09:00:00.000Z',
          end: '2026-01-19T09:30:00.000Z',
        },
        etag: jan19!.etag,
        scope: 'all',
      },
    });
    expect(res.statusCode).toBe(200);

    const raw = await readRaw(uid);
    expect(raw).toContain('DTSTART;TZID=Europe/London:20260105T090000');
    expect(raw).toContain('EXDATE;TZID=Europe/London:20260112T090000');
    expect(raw).toContain('RECURRENCE-ID;TZID=Europe/London:20260126T090000');
    expect(raw).toContain('DTSTART;TZID=America/Chicago:20260126T110000');

    expect((await occurrences('2026-01-12')).filter((e) => e.data.uid === uid)).toEqual([]);
    const jan26 = (await occurrences('2026-01-26')).filter((e) => e.data.uid === uid);
    expect(jan26.map((e) => [e.data.start, e.data.recurrenceId])).toEqual([
      ['2026-01-26T17:00:00.000Z', '2026-01-26T09:00:00.000Z'],
    ]);
    const feb2 = (await occurrences('2026-02-02')).filter((e) => e.data.uid === uid);
    expect(feb2.map((e) => e.data.start)).toEqual(['2026-02-02T09:00:00.000Z']);

    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });

  it('a new zoned weekly event keeps its wall time across DST', async () => {
    const uid = `inplace-new-${Date.now()}`;
    const res = await app.inject({
      method: 'POST',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
      payload: {
        data: {
          ...simpleEvent(uid, 'New weekly'),
          start: '2026-01-05T15:00:00.000Z', // 09:00 CST
          end: '2026-01-05T15:30:00.000Z',
          tzid: 'America/Chicago',
          recurrenceRule: { freq: 'WEEKLY', raw: 'FREQ=WEEKLY;BYDAY=MO' },
        },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(await readRaw(uid)).toContain('BEGIN:DAYLIGHT');
    const july = (await occurrences('2026-07-06')).filter((e) => e.data.uid === uid);
    expect(july.map((e) => e.data.start)).toEqual(['2026-07-06T14:00:00.000Z']); // 09:00 CDT
    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });

  it("a zoned event before the zone's first change in range keeps its offset (#82)", async () => {
    // Buenos Aires had no change between 2004 and December 2007.
    const uid = `vtz-gap-${Date.now()}`;
    const res = await app.inject({
      method: 'POST',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
      payload: {
        data: {
          ...simpleEvent(uid, 'Before the first change'),
          start: '2005-06-15T15:00:00.000Z', // 12:00 in Buenos Aires
          end: '2005-06-15T16:00:00.000Z',
          tzid: 'America/Argentina/Buenos_Aires',
        },
      },
    });
    expect(res.statusCode).toBe(201);
    try {
      expect(await readRaw(uid)).toContain(
        'DTSTART;TZID=America/Argentina/Buenos_Aires:20050615T120000',
      );
      // The server places it by the VTIMEZONE too: a range around 15:00Z finds it.
      const found = await app.inject({
        method: 'GET',
        url: `/api/calendars/${calendarId}/events?start=2005-06-15T14:30:00Z&end=2005-06-15T15:30:00Z`,
        headers: { cookie },
      });
      const mine = (found.json() as CalendarEvent[]).filter((e) => e.data.uid === uid);
      expect(mine.map((e) => e.data.start)).toEqual(['2005-06-15T15:00:00.000Z']);
    } finally {
      await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
    }
  });

  it("an event moved to before its file's VTIMEZONE starts keeps its offset (#89)", async () => {
    // Created for 2025, its VTIMEZONE starts in 2024 and is kept on every save.
    const uid = `vtz-before-${Date.now()}`;
    const data = {
      ...simpleEvent(uid, 'Moved before the VTIMEZONE'),
      start: '2025-06-15T15:00:00.000Z',
      end: '2025-06-15T16:00:00.000Z',
      tzid: 'America/Argentina/Buenos_Aires',
    };
    const res = await app.inject({
      method: 'POST',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
      payload: { data },
    });
    expect(res.statusCode).toBe(201);
    try {
      const created = res.json() as CalendarEvent;
      const put = await app.inject({
        method: 'PUT',
        url: `/api/events/${created.id}`,
        headers: { cookie },
        payload: {
          data: {
            ...data,
            start: '2005-06-15T15:00:00.000Z', // 12:00 in Buenos Aires
            end: '2005-06-15T16:00:00.000Z',
            calendarId,
          },
          etag: created.etag,
        },
      });
      expect(put.statusCode).toBe(200);
      const raw = await readRaw(uid);
      expect(raw).toContain('DTSTART;TZID=America/Argentina/Buenos_Aires:20050615T120000');
      expect(raw.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1);
      // The server places it by the VTIMEZONE's first TZOFFSETFROM too.
      const found = await app.inject({
        method: 'GET',
        url: `/api/calendars/${calendarId}/events?start=2005-06-15T14:30:00Z&end=2005-06-15T15:30:00Z`,
        headers: { cookie },
      });
      const mine = (found.json() as CalendarEvent[]).filter((e) => e.data.uid === uid);
      expect(mine.map((e) => e.data.start)).toEqual(['2005-06-15T15:00:00.000Z']);
    } finally {
      await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
    }
  });

  it('editing a single event keeps its unknown properties', async () => {
    const uid = `inplace-one-${Date.now()}`;
    const ics = seed(uid)
      .split('\r\n')
      .filter((l) => !/^(RRULE:FREQ=WEEKLY|EXDATE)/.test(l))
      .join('\r\n');
    const put = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: ics,
    });
    expect(put.ok).toBe(true);
    const [ev] = (await occurrences('2026-01-05')).filter((e) => e.data.uid === uid);
    const res = await app.inject({
      method: 'PUT',
      url: `/api/events/${ev!.id}`,
      headers: { cookie },
      payload: {
        data: { ...ev!.data, start: '2026-07-06T14:00:00.000Z', end: '2026-07-06T14:30:00.000Z' },
        etag: ev!.etag,
      },
    });
    expect(res.statusCode).toBe(200);
    const raw = await readRaw(uid);
    expect(raw).toContain('DTSTART;TZID=America/Chicago:20260706T090000');
    expect(raw).toContain('X-DAVE-PROBE:keep me');
    expect(raw).toMatch(/ATTENDEE;[^\r\n]*mailto:bob@example\.com/);

    // A stale ETag is still refused.
    const stale = await app.inject({
      method: 'PUT',
      url: `/api/events/${ev!.id}`,
      headers: { cookie },
      payload: { data: ev!.data, etag: ev!.etag },
    });
    expect(stale.statusCode).toBe(412);
    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });

  it('saving an event another client deleted answers 412, not a server error', async () => {
    const uid = `inplace-gone-${Date.now()}`;
    const created = await app.inject({
      method: 'POST',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
      payload: { data: simpleEvent(uid, 'Soon gone') },
    });
    expect(created.statusCode).toBe(201);
    const { id, etag, data } = created.json() as { id: string; etag: string; data: EventJson };
    const del = await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
    expect(del.ok).toBe(true);

    const res = await app.inject({
      method: 'PUT',
      url: `/api/events/${id}`,
      headers: { cookie },
      payload: { data: { ...data, summary: 'Too late' }, etag },
    });
    expect(res.statusCode).toBe(412);
  });

  it('a save keeps alarms it did not change exactly as another client wrote them', async () => {
    const uid = `inplace-alarm-${Date.now()}`;
    const ics = seed(uid)
      .split('\r\n')
      .filter((l) => !/^(RRULE:FREQ=WEEKLY|EXDATE)/.test(l))
      .flatMap((l) =>
        l === 'END:VEVENT'
          ? [
              'BEGIN:VALARM',
              'ACTION:DISPLAY',
              'TRIGGER;RELATED=START:-PT15M',
              'DESCRIPTION:Weekly standup',
              'X-WR-ALARMUID:keep-this-alarm',
              'END:VALARM',
              l,
            ]
          : [l],
      )
      .join('\r\n');
    const put = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: ics,
    });
    expect(put.ok).toBe(true);
    const [ev] = (await occurrences('2026-01-05')).filter((e) => e.data.uid === uid);
    // As the form sends an untouched alarm whose text is the title: no text.
    const alarms = ev!.data.alarms.map((a) => ({ ...a, description: '' }));
    const res = await app.inject({
      method: 'PUT',
      url: `/api/events/${ev!.id}`,
      headers: { cookie },
      payload: { data: { ...ev!.data, location: 'Room 4', alarms }, etag: ev!.etag },
    });
    expect(res.statusCode).toBe(200);
    const raw = await readRaw(uid);
    expect(raw).toContain('LOCATION:Room 4');
    expect(raw).toContain('X-WR-ALARMUID:keep-this-alarm');
    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });

  it('an edited alarm keeps its sound, UID and X- properties', async () => {
    const uid = `inplace-alarm-edit-${Date.now()}`;
    const ics = seed(uid)
      .split('\r\n')
      .filter((l) => !/^(RRULE:FREQ=WEEKLY|EXDATE)/.test(l))
      .flatMap((l) =>
        l === 'END:VEVENT'
          ? [
              'BEGIN:VALARM',
              'UID:sound-alarm',
              'X-WR-ALARMUID:sound-alarm',
              'ACTION:AUDIO',
              'ATTACH;VALUE=URI:Chord',
              'TRIGGER:-PT15M',
              'ACKNOWLEDGED:20260101T000000Z',
              'END:VALARM',
              l,
            ]
          : [l],
      )
      .join('\r\n');
    const put = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: ics,
    });
    expect(put.ok).toBe(true);
    const [ev] = (await occurrences('2026-01-05')).filter((e) => e.data.uid === uid);
    const alarms = ev!.data.alarms.map((a) => ({ ...a, trigger: '-PT5M' }));
    const res = await app.inject({
      method: 'PUT',
      url: `/api/events/${ev!.id}`,
      headers: { cookie },
      payload: { data: { ...ev!.data, alarms }, etag: ev!.etag },
    });
    expect(res.statusCode).toBe(200);
    const raw = await readRaw(uid);
    expect(raw).not.toContain('TRIGGER:-PT15M');
    expect(raw).toMatch(/TRIGGER(;RELATED=START)?:-PT5M/);
    for (const line of [
      'UID:sound-alarm',
      'X-WR-ALARMUID:sound-alarm',
      'ACTION:AUDIO',
      'ATTACH:Chord',
      'ACKNOWLEDGED:20260101T000000Z',
    ]) {
      expect(raw).toContain(line);
    }
    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });

  it('one occurrence of an all-day series moved into a time slot replaces that day', async () => {
    const uid = `inplace-allday-${Date.now()}`;
    const put = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//integration//EN',
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'DTSTAMP:20260101T000000Z',
        'SUMMARY:Bins out',
        'DTSTART;VALUE=DATE:20260105',
        'DTEND;VALUE=DATE:20260106',
        'RRULE:FREQ=WEEKLY',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    });
    expect(put.ok).toBe(true);
    const [occ] = (await occurrences('2026-07-06')).filter((e) => e.data.uid === uid);
    const res = await app.inject({
      method: 'PUT',
      url: `/api/events/${occ!.id}`,
      headers: { cookie },
      payload: {
        data: {
          ...occ!.data,
          allDay: false,
          tzid: 'America/Chicago',
          start: '2026-07-06T13:00:00.000Z',
          end: '2026-07-06T14:00:00.000Z',
        },
        etag: occ!.etag,
        scope: 'this',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(await readRaw(uid)).toContain('RECURRENCE-ID;VALUE=DATE:20260706');
    const day = (await occurrences('2026-07-06')).filter((e) => e.data.uid === uid);
    expect(day.map((e) => [e.data.start, e.data.allDay])).toEqual([
      ['2026-07-06T13:00:00.000Z', false],
    ]);
    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });

  // "This and following" splits the series in two. The deleted and edited
  // occurrences after the split belong to the new series, and must line up with
  // its occurrences when the edit moves it (#47).
  it.each([
    [
      'at the same time',
      0,
      '2026-02-02T15:00:00.000Z',
      'EXDATE;TZID=America/Chicago:20260316T090000',
    ],
    [
      'an hour later',
      3_600_000,
      '2026-02-02T16:00:00.000Z',
      'EXDATE;TZID=America/Chicago:20260316T100000',
    ],
  ])(
    '"this and following" %s keeps the deleted and edited occurrences after the split',
    async (_, shift, feb2, exdate) => {
      const uid = `split-${shift}-${Date.now()}`;
      const body = seed(uid)
        .replace(
          'EXDATE;TZID=America/Chicago:20260112T090000',
          'EXDATE;TZID=America/Chicago:20260112T090000,20260316T090000',
        )
        .replace(
          'END:VEVENT\r\nEND:VCALENDAR',
          [
            'END:VEVENT',
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'DTSTAMP:20260101T000000Z',
            'SUMMARY:Standup (moved)',
            'RECURRENCE-ID;TZID=America/Chicago:20260706T090000',
            'DTSTART;TZID=America/Chicago:20260706T120000',
            'DTEND;TZID=America/Chicago:20260706T123000',
            'END:VEVENT',
            'END:VCALENDAR',
          ].join('\r\n'),
        );
      const put = await fetch(objectUrl(uid), {
        method: 'PUT',
        headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
        body,
      });
      expect(put.ok).toBe(true);

      const [occ] = (await occurrences('2026-02-02')).filter((e) => e.data.uid === uid);
      const res = await app.inject({
        method: 'PUT',
        url: `/api/events/${occ!.id}`,
        headers: { cookie },
        payload: {
          data: {
            ...occ!.data,
            summary: 'Standup v2',
            start: new Date(Date.parse(occ!.data.start) + shift).toISOString(),
            end: new Date(Date.parse(occ!.data.end) + shift).toISOString(),
          },
          etag: occ!.etag,
          scope: 'following',
        },
      });
      expect(res.statusCode).toBe(200);
      const newUid = (res.json() as { continuation: { id: string } }).continuation.id;

      const original = await readRaw(uid);
      expect(original).toContain('EXDATE;TZID=America/Chicago:20260112T090000');
      expect(original).not.toContain('20260316T090000');
      expect(original).not.toContain('RECURRENCE-ID');
      const continuation = await readRaw(newUid);
      expect(continuation).toContain(exdate);
      expect(continuation).toContain('X-DAVE-PROBE:keep me');
      expect(continuation.match(/^UID:.*$/gm)).toEqual([`UID:${newUid}`, `UID:${newUid}`]);

      const ours = (e: CalendarEvent) => e.data.uid === uid || e.data.uid === newUid;
      const on = async (day: string) =>
        (await occurrences(day)).filter(ours).map((e) => [e.data.start, e.data.summary]);
      expect(await on('2026-02-02')).toEqual([[feb2, 'Standup v2']]);
      expect(await on('2026-03-16')).toEqual([]);
      expect(await on('2026-07-06')).toEqual([['2026-07-06T17:00:00.000Z', 'Standup (moved)']]);

      await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
      await fetch(objectUrl(newUid), { method: 'DELETE', headers: davAuth });
    },
  );
});

describe('recurring event scoped operations', () => {
  it('creates a daily recurring event, deletes one occurrence, and verifies EXDATE added', async () => {
    const uid = `recur-event-${Date.now()}`;

    const createRes = await app.inject({
      method: 'POST',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
      payload: {
        data: {
          ...simpleEvent(uid, 'Daily Standup'),
          start: '2025-07-01T09:00:00.000Z',
          end: '2025-07-01T09:30:00.000Z',
          recurrenceRule: { freq: 'DAILY' as const, raw: 'FREQ=DAILY;COUNT=7' },
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as CalendarEvent;
    const eventId = created.id;
    const etag = created.etag;

    // Delete just the July 3 occurrence
    const scopedDelete = await app.inject({
      method: 'DELETE',
      url: `/api/events/${eventId}?etag=${encodeURIComponent(etag)}&calendarId=${encodeURIComponent(calendarId)}&scope=this&recurrenceId=${encodeURIComponent('2025-07-03T09:00:00.000Z')}`,
      headers: { cookie },
    });
    expect(scopedDelete.statusCode).toBe(204);

    // Clean up: delete the whole series
    // Re-fetch to get the current etag
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/calendars/${calendarId}/events?start=2025-07-01T00:00:00Z&end=2025-07-08T00:00:00Z`,
      headers: { cookie },
    });
    const events = (listRes.json() as CalendarEvent[]).filter((e) => e.data.uid === uid);
    if (events.length > 0) {
      const currentEtag = events[0]!.etag;
      await app.inject({
        method: 'DELETE',
        url: `/api/events/${eventId}?etag=${encodeURIComponent(currentEtag)}&calendarId=${encodeURIComponent(calendarId)}`,
        headers: { cookie },
      });
    }
  });
});

describe('event alarms', () => {
  // An absolute alarm used to come back from the parser in the iCalendar basic form,
  // which the next save turned into `TRIGGER:NaN-aNNaNTNN:aN`; Baikal answered 415
  // and Radicale 400, so the event could no longer be saved at all.
  it('an event with absolute, RELATED=END, NONE and AUDIO alarms saves again unchanged', async () => {
    const uid = `alarm-event-${Date.now()}`;
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
      payload: {
        data: {
          ...simpleEvent(uid, 'Alarm Event'),
          alarms: [
            { action: 'DISPLAY', trigger: '2025-06-15T13:00:00.000Z', description: 'abs' },
            { action: 'DISPLAY', trigger: '-PT5M', description: 'end', related: 'END' },
            // Apple's "no alert" placeholder and a sound alarm, both without a
            // DESCRIPTION: they must survive as themselves, not become DISPLAY.
            { action: 'NONE', trigger: '1976-04-01T00:55:45.000Z', description: '' },
            { action: 'AUDIO', trigger: '-PT10M', description: '', related: 'START' },
          ],
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as CalendarEvent;

    const fetchAlarms = async () => {
      const listRes = await app.inject({
        method: 'GET',
        url: `/api/calendars/${calendarId}/events?start=2025-06-15T00:00:00Z&end=2025-06-16T00:00:00Z`,
        headers: { cookie },
      });
      return (listRes.json() as CalendarEvent[]).find((e) => e.data.uid === uid)!;
    };
    const read = await fetchAlarms();
    const expected = [
      { action: 'DISPLAY', trigger: '2025-06-15T13:00:00.000Z', description: 'abs' },
      { action: 'DISPLAY', trigger: '-PT5M', description: 'end', related: 'END' },
      { action: 'NONE', trigger: '1976-04-01T00:55:45.000Z', description: '' },
      { action: 'AUDIO', trigger: '-PT10M', description: '', related: 'START' },
    ];
    // Each alarm also carries the opaque key of its VALARM (#41).
    const modelled = (alarms: AlarmJson[]) => alarms.map(({ key: _key, ...a }) => a);
    expect(read.data.alarms.every((a) => a.key)).toBe(true);
    expect(modelled(read.data.alarms)).toEqual(expected);

    // Save exactly what was read back, as the edit form and a drag do.
    const updateRes = await app.inject({
      method: 'PUT',
      url: `/api/events/${created.id}`,
      headers: { cookie },
      payload: { data: read.data, etag: read.etag },
    });
    expect(updateRes.statusCode).toBe(200);
    const after = await fetchAlarms();
    expect(modelled(after.data.alarms)).toEqual(expected);

    await app.inject({
      method: 'DELETE',
      url: `/api/events/${created.id}?etag=${encodeURIComponent(after.etag)}&calendarId=${encodeURIComponent(calendarId)}`,
      headers: { cookie },
    });
  });
});

describe('a write with an ETag another client has since changed', () => {
  // DAVe loads an occurrence, another client then edits the event on the server,
  // and the user acts on what DAVe loaded. Every path, scoped or not, has to answer
  // 412 and leave the server as the other client left it: no overwrite, no
  // continuation series, no copy in another calendar. Each test gets its own two
  // calendars, so "nothing else exists" is checkable and nothing outlives the test.
  const davAuth = {
    authorization: `Basic ${Buffer.from(`${TEST_USER}:${TEST_PASS}`).toString('base64')}`,
  };
  const UID = 'stale-etag-probe';
  const WEEKLY = 'RRULE:FREQ=WEEKLY';
  let src: { id: string; url: string };
  let dst: { id: string; url: string };

  const series = (summary: string, rrule: string) =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//integration//EN',
      'BEGIN:VEVENT',
      `UID:${UID}`,
      'DTSTAMP:20260101T000000Z',
      `SUMMARY:${summary}`,
      'DTSTART:20260105T150000Z',
      'DTEND:20260105T153000Z',
      ...(rrule ? [rrule] : []),
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  const objectUrl = () => `${src.url.replace(/\/?$/, '/')}${UID}.ics`;
  const putRaw = async (ics: string) => {
    const res = await fetch(objectUrl(), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: ics,
    });
    expect(res.ok).toBe(true);
  };
  const list = async (calId: string, day: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/calendars/${calId}/events?start=${day}T00:00:00Z&end=${day}T23:59:59Z`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as CalendarEvent[];
  };
  const createCalendar = async (displayName: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/calendars',
      headers: { cookie },
      payload: { displayName, color: '#00aa00', components: ['VEVENT'] },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as Array<{ id: string; url: string; displayName: string }>).find(
      (c) => c.displayName === displayName,
    )!;
  };

  /**
   * Loads the occurrence on `day` through DAVe, after which "another client" retitles
   * the event. Returns it carrying the ETag DAVe loaded, now stale.
   */
  const staleOccurrence = async (day: string, rrule = WEEKLY) => {
    await putRaw(series('Original', rrule));
    const [occ] = await list(src.id, day);
    expect(occ?.data.uid).toBe(UID);
    await putRaw(series('Changed elsewhere', rrule));
    return occ!;
  };

  /** The server copy is exactly what the other client wrote, and nothing new exists. */
  const expectUntouched = async (rrule = WEEKLY) => {
    const res = await fetch(objectUrl(), { headers: davAuth });
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).toContain('SUMMARY:Changed elsewhere');
    if (rrule) expect(raw).toContain(rrule);
    expect(raw).not.toMatch(/EXDATE|RECURRENCE-ID|UNTIL=/);
    for (const day of ['2026-01-05', '2026-01-19']) {
      expect((await list(src.id, day)).every((e) => e.data.uid === UID)).toBe(true);
      expect(await list(dst.id, day)).toEqual([]);
    }
  };

  const update = (occ: CalendarEvent, payload: Record<string, unknown>) =>
    app.inject({
      method: 'PUT',
      url: `/api/events/${occ.id}`,
      headers: { cookie },
      payload: { data: { ...occ.data, summary: 'Stale edit' }, etag: occ.etag, ...payload },
    });
  const moveTo = (occ: CalendarEvent, scope: string | undefined) =>
    update(occ, {
      data: { ...occ.data, summary: 'Moved', calendarId: dst.id },
      oldCalendarId: src.id,
      scope,
    });

  beforeEach(async () => {
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    src = await createCalendar(`Stale source ${tag}`);
    dst = await createCalendar(`Stale target ${tag}`);
  });

  afterEach(async () => {
    for (const cal of [src, dst]) {
      if (cal)
        await app.inject({
          method: 'DELETE',
          url: `/api/calendars/${cal.id}`,
          headers: { cookie },
        });
    }
  });

  it.each(['all', 'this', 'following'] as const)('a "%s" edit answers 412', async (scope) => {
    // The 19th, so "following" would truncate the series and start a new one.
    const occ = await staleOccurrence('2026-01-19');
    const res = await update(occ, { scope });
    expect(res.statusCode).toBe(412);
    await expectUntouched();
  });

  it.each(['this', 'following'] as const)('a "%s" delete answers 412', async (scope) => {
    const occ = await staleOccurrence('2026-01-19');
    const res = await app.inject({
      method: 'DELETE',
      url:
        `/api/events/${occ.id}?etag=${encodeURIComponent(occ.etag)}` +
        `&calendarId=${encodeURIComponent(src.id)}&scope=${scope}` +
        `&recurrenceId=${encodeURIComponent(occ.data.recurrenceId ?? occ.data.start)}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(412);
    await expectUntouched();
  });

  it.each([
    ['a single event', undefined, '', '2026-01-05'],
    ['"all" of a series', 'all', WEEKLY, '2026-01-19'],
    ['"following" of a series', 'following', WEEKLY, '2026-01-19'],
  ] as const)('a move of %s to another calendar answers 412', async (_, scope, rrule, day) => {
    const occ = await staleOccurrence(day, rrule);
    const res = await moveTo(occ, scope);
    expect(res.statusCode).toBe(412);
    await expectUntouched(rrule);
  });

  it.each([
    ['a single event', undefined, ''],
    ['"all" of a series', 'all', WEEKLY],
  ] as const)('a move of %s with a current ETag still goes through', async (_, scope, rrule) => {
    // A move compares the ETag the client listed (REPORT getetag) with the stored
    // copy's (GET's ETag header): if a server's two ever differed, every move
    // there would be refused as stale.
    await putRaw(series('Original', rrule));
    const [occ] = await list(src.id, '2026-01-05');
    const res = await moveTo(occ!, scope);
    expect(res.statusCode).toBe(200);
    expect((await list(dst.id, '2026-01-05')).map((e) => e.data.summary)).toEqual(['Moved']);
    expect(await list(src.id, '2026-01-05')).toEqual([]);
  });
});

describe('a "this and following" split whose second write fails', () => {
  // A split is two writes: the new series, then the truncated original. Whichever
  // one the server refuses, the original must keep every occurrence after the
  // split (#49). A calendar that doesn't exist refuses a write on every server.
  const davAuth = {
    authorization: `Basic ${Buffer.from(`${TEST_USER}:${TEST_PASS}`).toString('base64')}`,
  };
  const UID = 'split-failure-probe';
  let src: { id: string; url: string };
  let dst: { id: string; url: string };

  const objectUrl = () => `${src.url.replace(/\/?$/, '/')}${UID}.ics`;
  const list = async (calId: string, day: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/calendars/${calId}/events?start=${day}T00:00:00Z&end=${day}T23:59:59Z`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as CalendarEvent[];
  };
  const createCalendar = async (displayName: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/calendars',
      headers: { cookie },
      payload: { displayName, color: '#00aa00', components: ['VEVENT'] },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as Array<{ id: string; url: string; displayName: string }>).find(
      (c) => c.displayName === displayName,
    )!;
  };
  /** Seeds a weekly series from Jan 5 and loads its Jan 19 occurrence through DAVe. */
  const seededOccurrence = async () => {
    const put = await fetch(objectUrl(), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//integration//EN',
        'BEGIN:VEVENT',
        `UID:${UID}`,
        'DTSTAMP:20260101T000000Z',
        'SUMMARY:Weekly',
        'DTSTART:20260105T150000Z',
        'DTEND:20260105T153000Z',
        'RRULE:FREQ=WEEKLY',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    });
    expect(put.ok).toBe(true);
    const [occ] = await list(src.id, '2026-01-19');
    expect(occ?.data.uid).toBe(UID);
    return occ!;
  };
  const moveFollowing = (occ: CalendarEvent, toCalendarId: string) =>
    app.inject({
      method: 'PUT',
      url: `/api/events/${occ.id}`,
      headers: { cookie },
      payload: {
        data: { ...occ.data, summary: 'Moved', calendarId: toCalendarId },
        etag: occ.etag,
        oldCalendarId: src.id,
        scope: 'following',
      },
    });

  beforeEach(async () => {
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    src = await createCalendar(`Split source ${tag}`);
    dst = await createCalendar(`Split target ${tag}`);
  });

  afterEach(async () => {
    for (const cal of [src, dst]) {
      if (cal)
        await app.inject({
          method: 'DELETE',
          url: `/api/calendars/${cal.id}`,
          headers: { cookie },
        });
    }
  });

  it('a move into a calendar that refuses it leaves the series whole', async () => {
    const occ = await seededOccurrence();
    const res = await moveFollowing(occ, `no-such-calendar-${Date.now()}`);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);

    const raw = await (await fetch(objectUrl(), { headers: davAuth })).text();
    expect(raw).toContain('RRULE:FREQ=WEEKLY');
    expect(raw).not.toContain('UNTIL=');
    for (const day of ['2026-01-19', '2026-01-26']) {
      expect((await list(src.id, day)).map((e) => e.data.summary)).toEqual(['Weekly']);
    }
  });

  it('a move into a calendar that takes it splits the series there', async () => {
    // The control: the same move into a real calendar goes through.
    const occ = await seededOccurrence();
    const res = await moveFollowing(occ, dst.id);
    expect(res.statusCode).toBe(200);
    expect((await list(src.id, '2026-01-12')).map((e) => e.data.summary)).toEqual(['Weekly']);
    for (const day of ['2026-01-19', '2026-01-26']) {
      expect(await list(src.id, day)).toEqual([]);
      expect((await list(dst.id, day)).map((e) => e.data.summary)).toEqual(['Moved']);
    }
  });
});

describe('an end date on a timed series (#85)', () => {
  const davAuth = {
    authorization: `Basic ${Buffer.from(`${TEST_USER}:${TEST_PASS}`).toString('base64')}`,
  };
  const objectUrl = (uid: string) => `${calendarUrl.replace(/\/?$/, '/')}${uid}.ics`;
  const starts = async (uid: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/calendars/${calendarId}/events?start=2026-01-01T00:00:00Z&end=2026-03-01T00:00:00Z`,
      headers: { cookie },
    });
    return (res.json() as CalendarEvent[]).filter((e) => e.data.uid === uid);
  };

  it('keeps the occurrence on the last day, and moves with an "edit all"', async () => {
    const uid = `until-${Date.now()}`;
    const res = await app.inject({
      method: 'POST',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
      payload: {
        data: {
          ...simpleEvent(uid, 'Weekly until'),
          start: '2026-01-05T15:00:00.000Z', // Mondays 09:00 CST
          end: '2026-01-05T16:00:00.000Z',
          tzid: 'America/Chicago',
          // What the recurrence editor sends for "ends on Jan 26".
          recurrenceRule: { freq: 'WEEKLY', raw: 'FREQ=WEEKLY;UNTIL=20260126' },
        },
      },
    });
    expect(res.statusCode).toBe(201);
    try {
      const raw = (await (await fetch(objectUrl(uid), { headers: davAuth })).text()).replace(
        /\r\n[ \t]/g,
        '',
      );
      expect(raw).toContain('RRULE:FREQ=WEEKLY;UNTIL=20260127T055959Z');
      const before = await starts(uid);
      expect(before.map((e) => e.data.start).at(-1)).toBe('2026-01-26T15:00:00.000Z');
      expect(before[0]!.data.recurrenceRule?.until).toBe('2026-01-26');

      // "Edit all" from Jan 12: 09:00 → 16:00. The series still runs through Jan 26.
      const occ = before.find((e) => e.data.start.startsWith('2026-01-12'))!;
      const put = await app.inject({
        method: 'PUT',
        url: `/api/events/${occ.id}`,
        headers: { cookie },
        payload: {
          data: { ...occ.data, start: '2026-01-12T22:00:00.000Z', end: '2026-01-12T23:00:00.000Z' },
          etag: occ.etag,
          scope: 'all',
        },
      });
      expect(put.statusCode).toBe(200);
      expect((await starts(uid)).map((e) => e.data.start).at(-1)).toBe('2026-01-26T22:00:00.000Z');
    } finally {
      await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
    }
  });
});

describe('a series switched between all-day and timed (#84)', () => {
  // Written straight to the server, with a deleted and an edited occurrence. "Edit
  // all" switches the type; both must still match their occurrences, and the last
  // day must stay. (No RDATE: Baikal's time-range query skips a series that has
  // both RRULE and RDATE; the unit tests cover it.)
  const davAuth = {
    authorization: `Basic ${Buffer.from(`${TEST_USER}:${TEST_PASS}`).toString('base64')}`,
  };
  const objectUrl = (uid: string) => `${calendarUrl.replace(/\/?$/, '/')}${uid}.ics`;
  const VTZ = [
    'BEGIN:VTIMEZONE',
    'TZID:America/New_York',
    'BEGIN:DAYLIGHT',
    'TZOFFSETFROM:-0500',
    'TZOFFSETTO:-0400',
    'TZNAME:EDT',
    'DTSTART:19700308T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
    'END:DAYLIGHT',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:-0400',
    'TZOFFSETTO:-0500',
    'TZNAME:EST',
    'DTSTART:19701101T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];
  const seed = async (uid: string, master: string[], exception: string[], vtz: string[] = []) => {
    const body = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//integration//EN',
      ...vtz,
      'BEGIN:VEVENT',
      `UID:${uid}`,
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:Series',
      ...master,
      'END:VEVENT',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      'DTSTAMP:20260101T000000Z',
      'SUMMARY:moved',
      ...exception,
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const res = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body,
    });
    expect(res.ok).toBe(true);
  };
  const readRaw = async (uid: string) =>
    (await (await fetch(objectUrl(uid), { headers: davAuth })).text()).replace(/\r\n[ \t]/g, '');
  const list = async (uid: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/calendars/${calendarId}/events?start=2026-01-01T00:00:00Z&end=2026-02-01T00:00:00Z`,
      headers: { cookie },
    });
    return (res.json() as CalendarEvent[])
      .filter((e) => e.data.uid === uid)
      .sort((a, b) => a.data.start.localeCompare(b.data.start));
  };
  const editAll = async (occ: CalendarEvent, data: Partial<EventJson>) => {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/events/${occ.id}`,
      headers: { cookie },
      payload: { data: { ...occ.data, ...data }, etag: occ.etag, scope: 'all' },
    });
    expect(res.statusCode).toBe(200);
  };
  const summary = (events: CalendarEvent[]) =>
    events.map((e) => `${e.data.start}${e.data.summary === 'moved' ? ' (edited)' : ''}`);

  it('all-day made timed keeps deleted and edited occurrences, and the last day', async () => {
    const uid = `switch-timed-${Date.now()}`;
    await seed(
      uid,
      [
        'DTSTART;VALUE=DATE:20260105',
        'DTEND;VALUE=DATE:20260106',
        'RRULE:FREQ=DAILY;UNTIL=20260110',
        'EXDATE;VALUE=DATE:20260107',
      ],
      [
        'RECURRENCE-ID;VALUE=DATE:20260108',
        'DTSTART;VALUE=DATE:20260109',
        'DTEND;VALUE=DATE:20260110',
      ],
    );
    try {
      const jan6 = (await list(uid)).find((e) => e.data.start === '2026-01-06')!;
      await editAll(jan6, {
        allDay: false,
        tzid: 'America/New_York',
        start: '2026-01-06T14:00:00.000Z', // 09:00 EST
        end: '2026-01-06T15:00:00.000Z',
      });
      const raw = await readRaw(uid);
      expect(raw).toContain('DTSTART;TZID=America/New_York:20260105T090000');
      expect(raw).toContain('RRULE:FREQ=DAILY;UNTIL=20260111T045959Z');
      expect(raw).toContain('EXDATE;TZID=America/New_York:20260107T090000');
      expect(raw).toContain('RECURRENCE-ID;TZID=America/New_York:20260108T090000');
      expect(summary(await list(uid))).toEqual([
        '2026-01-05T14:00:00.000Z',
        '2026-01-06T14:00:00.000Z',
        '2026-01-09 (edited)',
        '2026-01-09T14:00:00.000Z',
        '2026-01-10T14:00:00.000Z',
      ]);
    } finally {
      await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
    }
  });

  it('timed made all-day keeps deleted and edited occurrences, and the last day', async () => {
    const uid = `switch-allday-${Date.now()}`;
    await seed(
      uid,
      [
        'DTSTART;TZID=America/New_York:20260105T090000',
        'DTEND;TZID=America/New_York:20260105T100000',
        'RRULE:FREQ=DAILY;UNTIL=20260111T045959Z',
        'EXDATE;TZID=America/New_York:20260107T090000',
      ],
      [
        'RECURRENCE-ID;TZID=America/New_York:20260108T090000',
        'DTSTART;TZID=America/New_York:20260109T130000',
        'DTEND;TZID=America/New_York:20260109T140000',
      ],
      VTZ,
    );
    try {
      const jan6 = (await list(uid)).find((e) => e.data.start === '2026-01-06T14:00:00.000Z')!;
      await editAll(jan6, { allDay: true, tzid: null, start: '2026-01-06', end: '2026-01-07' });
      const raw = await readRaw(uid);
      expect(raw).toContain('DTSTART;VALUE=DATE:20260105');
      expect(raw).toContain('RRULE:FREQ=DAILY;UNTIL=20260110');
      expect(raw).toContain('EXDATE;VALUE=DATE:20260107');
      expect(raw).toContain('RECURRENCE-ID;VALUE=DATE:20260108');
      expect(summary(await list(uid))).toEqual([
        '2026-01-05',
        '2026-01-06',
        '2026-01-09',
        '2026-01-09T18:00:00.000Z (edited)',
        '2026-01-10',
      ]);
    } finally {
      await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
    }
  });
});
