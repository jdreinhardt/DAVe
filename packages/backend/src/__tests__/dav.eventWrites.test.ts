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

import {
  initDavBase,
  updateEvent,
  moveEvent,
  updateEventScoped,
  deleteEventScoped,
} from '../lib/dav.js';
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

// Scoped writes and moves read the stored copy first, then write. They must write
// with the ETag the client loaded, not the one they just read, or another client's
// change made in between is silently overwritten.
describe('scoped writes and moves against a copy changed elsewhere', () => {
  const SERIES = STORED.replace('SUMMARY:Standup', 'SUMMARY:Standup\r\nRRULE:FREQ=WEEKLY');
  const OLD_URL = 'http://dav.test/dav.php/cal/alice/home/e1.ics';
  const occurrence: EventJson = {
    ...data,
    calendarId: 'home',
    start: '2026-07-22T14:00:00.000Z',
    end: '2026-07-22T15:00:00.000Z',
    recurrenceRule: { freq: 'WEEKLY', raw: 'FREQ=WEEKLY' },
    recurrenceId: '2026-07-22T14:00:00.000Z',
  };
  const moved: EventJson = { ...occurrence, calendarId: 'work' };

  /**
   * A DAV server holding the series at OLD_URL with ETag `stored` (as sent on GET:
   * `getEtag`, null for none). It honours If-Match and If-None-Match like a real one.
   */
  function server(stored: string, getEtag: string | null = stored) {
    const objects = new Map<string, string>([[OLD_URL, stored]]);
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      const method = init?.method ?? 'GET';
      const current = objects.get(url);
      if (method === 'GET') {
        return current
          ? new Response(SERIES, { status: 200, headers: getEtag ? { ETag: getEtag } : {} })
          : new Response(null, { status: 404 });
      }
      const ifMatch = h.get('if-match');
      if (ifMatch !== null && ifMatch !== current) return new Response(null, { status: 412 });
      if (h.get('if-none-match') === '*' && current) return new Response(null, { status: 412 });
      if (method === 'DELETE') {
        objects.delete(url);
        return new Response(null, { status: 204 });
      }
      objects.set(url, '"v2"');
      return new Response(null, { status: 201, headers: { ETag: '"v2"' } });
    });
    return objects;
  }
  const writes = () =>
    fetchMock.mock.calls
      .filter((c) => ((c[1] as RequestInit | undefined)?.method ?? 'GET') !== 'GET')
      .map((c) => {
        const init = c[1] as RequestInit;
        return `${init.method} ${c[0]} ${new Headers(init.headers).get('if-match') ?? ''}`.trim();
      });

  it.each(['all', 'this', 'following'] as const)(
    'a "%s" edit writes with the client\'s ETag',
    async (scope) => {
      server('"newer"');
      await expect(
        updateEventScoped(session, 'home', 'e1', occurrence, '"old"', scope, testConfig),
      ).rejects.toMatchObject({ statusCode: 412 });
      // Refused at the first write: "following" never creates its continuation.
      expect(writes()).toEqual([`PUT ${OLD_URL} "old"`]);
    },
  );

  it.each(['this', 'following'] as const)(
    'a "%s" delete writes with the client\'s ETag',
    async (scope) => {
      server('"newer"');
      await expect(
        deleteEventScoped(
          session,
          'home',
          'e1',
          '"old"',
          scope,
          occurrence.start,
          false,
          testConfig,
        ),
      ).rejects.toMatchObject({ statusCode: 412 });
      expect(writes()).toEqual([`PUT ${OLD_URL} "old"`]);
    },
  );

  it.each([undefined, 'all', 'following'] as const)(
    'a stale move (scope %s) writes nothing to either calendar',
    async (scope) => {
      server('"newer"');
      await expect(
        moveEvent(session, 'home', 'e1', moved, '"old"', scope, testConfig),
      ).rejects.toMatchObject({ statusCode: 412 });
      expect(writes().filter((w) => w.startsWith('PUT') && !w.includes(OLD_URL))).toEqual([]);
      expect(writes().filter((w) => w.startsWith('DELETE'))).toEqual([]);
    },
  );

  it.each([undefined, 'all'] as const)('a current move (scope %s) moves', async (scope) => {
    const objects = server('"cur"');
    const res = await moveEvent(session, 'home', 'e1', moved, '"cur"', scope, testConfig);
    expect(res).toMatchObject({ calendarId: 'work', etag: '"v2"' });
    expect([...objects.keys()]).toEqual(['http://dav.test/dav.php/cal/alice/work/e1.ics']);
  });

  it('a weak ETag on the GET still matches the strong one the client listed', async () => {
    // A compressing proxy in front of the server marks the GET's ETag weak.
    server('"cur"', 'W/"cur"');
    await moveEvent(session, 'home', 'e1', moved, '"cur"', undefined, testConfig);
    expect(writes()).toEqual([
      'PUT http://dav.test/dav.php/cal/alice/work/e1.ics',
      `DELETE ${OLD_URL} "cur"`,
    ]);
  });

  it('a GET without an ETag leaves the check to the DELETE of the old copy', async () => {
    server('"cur"', null);
    await moveEvent(session, 'home', 'e1', moved, '"cur"', 'all', testConfig);
    expect(writes()).toContain(`DELETE ${OLD_URL} "cur"`);
  });

  it('a change that lands mid-move takes the new copy back out', async () => {
    // No ETag on GET, so only the DELETE can see the change; on a 412 the new copy goes.
    const objects = server('"newer"', null);
    await expect(
      moveEvent(session, 'home', 'e1', moved, '"old"', undefined, testConfig),
    ).rejects.toMatchObject({ statusCode: 412 });
    expect(writes()).toEqual([
      'PUT http://dav.test/dav.php/cal/alice/work/e1.ics',
      `DELETE ${OLD_URL} "old"`,
      'DELETE http://dav.test/dav.php/cal/alice/work/e1.ics "v2"',
    ]);
    expect([...objects.keys()]).toEqual([OLD_URL]);
  });

  it('keeps the new copy when the old one may already be gone', async () => {
    // A failed DELETE other than 412 may still have deleted the old copy server-side;
    // removing the new one then could lose the event entirely.
    server('"cur"');
    const serve = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      init?.method === 'DELETE' ? new Response(null, { status: 502 }) : serve(url, init),
    );
    await expect(
      moveEvent(session, 'home', 'e1', moved, '"cur"', 'all', testConfig),
    ).rejects.toMatchObject({ statusCode: 502 });
    expect(writes().filter((w) => w.startsWith('DELETE'))).toEqual([`DELETE ${OLD_URL} "cur"`]);
  });
});

// "This and following" cuts the original series at the occurrence's own start,
// whatever the edit did to it. Cutting at the edited start left an occurrence moved
// later in both series (#47).
describe('splitting a series', () => {
  const SERIES = STORED.replace(
    'SUMMARY:Standup',
    'SUMMARY:Standup\r\nRRULE:FREQ=WEEKLY\r\nEXDATE:20260805T140000Z',
  );
  const edit: EventJson = {
    ...data,
    calendarId: 'home',
    // The July 22 occurrence (14:00Z), moved an hour later.
    start: '2026-07-22T15:00:00.000Z',
    end: '2026-07-22T16:00:00.000Z',
    recurrenceRule: { freq: 'WEEKLY', raw: 'FREQ=WEEKLY' },
    recurrenceId: '2026-07-22T14:00:00.000Z',
  };

  function server() {
    const puts = new Map<string, string>();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(SERIES, { status: 200, headers: { ETag: '"cur"' } });
      }
      puts.set(url, String(init?.body).replace(/\r\n[ \t]/g, ''));
      return new Response(null, { status: 201, headers: { ETag: '"v2"' } });
    });
    return puts;
  }
  const OLD_URL = 'http://dav.test/dav.php/cal/alice/home/e1.ics';

  it.each([
    [
      'an edit',
      () => updateEventScoped(session, 'home', 'e1', edit, '"cur"', 'following', testConfig),
    ],
    [
      'a move',
      () =>
        moveEvent(
          session,
          'home',
          'e1',
          { ...edit, calendarId: 'work' },
          '"cur"',
          'following',
          testConfig,
        ),
    ],
  ])('%s ends the original before the occurrence and carries its EXDATE over', async (_, run) => {
    const puts = server();
    const res = (await run()) as Awaited<ReturnType<typeof updateEventScoped>> & {
      continuation?: { id: string; url: string };
    };
    expect(puts.get(OLD_URL)).toContain('RRULE:FREQ=WEEKLY;UNTIL=20260722T135959Z');
    const cont = puts.get(res.continuation!.url)!;
    expect(cont).toContain(`UID:${res.continuation!.id}`);
    expect(cont).toContain('DTSTART:20260722T150000Z');
    expect(cont).toContain('EXDATE:20260805T150000Z');
  });
});
