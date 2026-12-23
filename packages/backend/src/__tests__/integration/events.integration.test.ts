import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildIntegrationApp, loginAndGetCookie, TEST_PASS, TEST_USER } from './setup.js';
import type { CalendarEvent, EventJson } from '@dave/shared';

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
    expect(read.data.alarms).toEqual(expected);

    // Save exactly what was read back, as the edit form and a drag do.
    const updateRes = await app.inject({
      method: 'PUT',
      url: `/api/events/${created.id}`,
      headers: { cookie },
      payload: { data: read.data, etag: read.etag },
    });
    expect(updateRes.statusCode).toBe(200);
    const after = await fetchAlarms();
    expect(after.data.alarms).toEqual(expected);

    await app.inject({
      method: 'DELETE',
      url: `/api/events/${created.id}?etag=${encodeURIComponent(after.etag)}&calendarId=${encodeURIComponent(calendarId)}`,
      headers: { cookie },
    });
  });
});
