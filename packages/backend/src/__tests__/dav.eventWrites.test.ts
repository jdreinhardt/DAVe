import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EventJson } from '@dave/shared';

// An event save reads the server copy before it writes (to edit it in place). A
// copy that is gone, or changed since the client loaded it, is a conflict the
// client is told to reload for (412), never a DAV failure (502).

// tsdav binds globalThis.fetch at module-init time, so the stub has to be
// installed before the import of ../lib/dav.js pulls tsdav in.
const { fetchMock } = vi.hoisted(() => {
  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  return { fetchMock };
});

import { initDavBase, updateEvent, moveEvent } from '../lib/dav.js';
import type { SessionData } from '../services/session.js';
import { testConfig } from './helpers.js';

const session: SessionData = {
  username: 'alice',
  password: 'pw',
  displayName: 'Alice',
  principalUrl: 'http://dav.test/dav.php/principals/alice',
  calendarHomeUrl: 'http://dav.test/dav.php/cal/alice/',
  addressBookHomeUrl: 'http://dav.test/dav.php/ab/alice/',
};

const STORED = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//x//EN',
  'BEGIN:VEVENT',
  'UID:e1',
  'DTSTAMP:20260101T000000Z',
  'DTSTART:20260715T140000Z',
  'DTEND:20260715T150000Z',
  'SUMMARY:Standup',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const data: EventJson = {
  uid: 'e1',
  summary: 'Renamed',
  description: '',
  location: '',
  start: '2026-07-15T14:00:00.000Z',
  end: '2026-07-15T15:00:00.000Z',
  allDay: false,
  tzid: null,
  recurrenceRule: null,
  recurrenceId: null,
  alarms: [],
  attendees: [],
  calendarId: 'work',
  color: null,
};

const methods = () =>
  fetchMock.mock.calls.map((c) => String((c[1] as RequestInit | undefined)?.method ?? 'GET'));

beforeEach(() => {
  initDavBase(testConfig);
  fetchMock.mockReset();
});

describe('event saves against a changed server copy', () => {
  it.each([404, 410])(
    'answers 412 when the event was deleted elsewhere (GET %i)',
    async (status) => {
      fetchMock.mockImplementation(async () => new Response(null, { status }));
      await expect(
        updateEvent(session, data.calendarId, 'e1', data, '"old"', testConfig),
      ).rejects.toMatchObject({ statusCode: 412 });
      expect(methods()).toEqual(['GET']);
    },
  );

  it('a move of a deleted event answers 412 and writes nothing', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 404 }));
    await expect(
      moveEvent(session, 'home', 'e1', data, '"old"', undefined, testConfig),
    ).rejects.toMatchObject({ statusCode: 412 });
    expect(methods()).toEqual(['GET']);
  });

  it("writes with the client's ETag, so a copy changed since it loaded is refused", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Response(null, { status: 412 })
        : new Response(STORED, { status: 200, headers: { ETag: '"newer"' } }),
    );
    await expect(
      updateEvent(session, data.calendarId, 'e1', data, '"old"', testConfig),
    ).rejects.toMatchObject({ statusCode: 412 });
    const put = fetchMock.mock.calls.find((c) => (c[1] as RequestInit).method === 'PUT')!;
    expect(new Headers((put[1] as RequestInit).headers).get('if-match')).toBe('"old"');
  });
});
