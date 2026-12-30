// Search gives a task's due and a journal's DTSTART in the same form the task and
// journal routes do: "YYYY-MM-DD" for a DATE, an ISO instant for a DATE-TIME. It
// used to send a DATE as an instant at UTC midnight (the cache's ms value), which
// the client then showed as the previous day anywhere west of UTC.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { GlobalSearchResponse } from '@dave/shared';

vi.mock('../lib/dav.js', () => ({
  listCalendars: vi.fn(async () => []),
  fetchEventsForSearch: vi.fn(async () => []),
}));

import { buildApp, makeCacheDb, makeDb, TEST_SECRET } from './helpers.js';
import { searchRoutes } from '../routes/search.js';
import { createSession } from '../services/session.js';
import { COOKIE_NAME } from '../plugins/session.js';
import { parseEntry } from '../lib/entryParser.js';
import { upsertEntry } from '../db/cacheOps.js';
import type { CacheDbInstance } from '../db/cache.js';

const USER = 'alice';
const COL = 'http://dav.test/dav.php/calendars/alice/personal/';

const cal = (...body: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...body, 'END:VCALENDAR'].join('\r\n');

const ENTRIES: Record<string, string> = {
  t1: cal('BEGIN:VTODO', 'UID:t1', 'DTSTAMP:20261201T000000Z', 'SUMMARY:needle date task',
    'DUE;VALUE=DATE:20261222', 'END:VTODO'),
  t2: cal('BEGIN:VTODO', 'UID:t2', 'DTSTAMP:20261201T000000Z', 'SUMMARY:needle timed task',
    'DUE:20261223T020000Z', 'END:VTODO'),
  j1: cal('BEGIN:VJOURNAL', 'UID:j1', 'DTSTAMP:20261201T000000Z', 'SUMMARY:needle date journal',
    'DTSTART;VALUE=DATE:20261222', 'END:VJOURNAL'),
  j2: cal('BEGIN:VJOURNAL', 'UID:j2', 'DTSTAMP:20261201T000000Z', 'SUMMARY:needle timed journal',
    'DTSTART:20261223T020000Z', 'END:VJOURNAL'),
  n1: cal('BEGIN:VJOURNAL', 'UID:n1', 'DTSTAMP:20261201T000000Z', 'SUMMARY:needle note',
    'END:VJOURNAL'),
  // Recurring tasks without DUE (#46), found by "haystack".
  r1: cal('BEGIN:VTODO', 'UID:r1', 'DTSTAMP:20261201T000000Z', 'SUMMARY:haystack date start',
    'DTSTART;VALUE=DATE:20261220', 'RRULE:FREQ=WEEKLY', 'END:VTODO'),
  r2: cal('BEGIN:VTODO', 'UID:r2', 'DTSTAMP:20261201T000000Z', 'SUMMARY:haystack timed start',
    'DTSTART:20261223T020000Z', 'RRULE:FREQ=WEEKLY', 'END:VTODO'),
  r3: cal('BEGIN:VTODO', 'UID:r3', 'DTSTAMP:20261201T000000Z', 'SUMMARY:haystack no dates',
    'RRULE:FREQ=WEEKLY', 'END:VTODO'),
  r4: cal('BEGIN:VTODO', 'UID:r4', 'DTSTAMP:20261201T000000Z', 'SUMMARY:haystack completed',
    'DTSTART;VALUE=DATE:20261220', 'RRULE:FREQ=WEEKLY', 'STATUS:COMPLETED', 'END:VTODO'),
};

describe('search result dates', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let cacheDb: CacheDbInstance;
  let cookie: string;

  beforeEach(async () => {
    cacheDb = makeCacheDb();
    const db = makeDb();
    app = await buildApp(async (a, config) => {
      await a.register(searchRoutes, { cacheDb, config });
    }, db);
    const id = createSession(
      {
        username: USER, password: 'pw', displayName: 'Alice',
        principalUrl: 'http://dav.test/p/alice',
        calendarHomeUrl: 'http://dav.test/cal/alice/',
        addressBookHomeUrl: 'http://dav.test/ab/alice/',
      },
      TEST_SECRET,
      db,
    );
    cookie = `${COOKIE_NAME}=${id}`;
    for (const [uid, ics] of Object.entries(ENTRIES)) {
      upsertEntry(cacheDb, parseEntry(ics, `${COL}${uid}.ics`, COL, USER, '"e"')!);
    }
  });

  afterEach(async () => {
    await app.close();
  });

  it('a DATE is a plain date and a DATE-TIME an instant; a note has no date', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/search?q=needle', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as GlobalSearchResponse;
    const dates = (list: GlobalSearchResponse['tasks']) =>
      Object.fromEntries(list.map((r) => [r.uid, r.date]));
    expect(dates(body.tasks)).toEqual({ t1: '2026-12-22', t2: '2026-12-23T02:00:00.000Z' });
    expect(dates(body.journals)).toEqual({ j1: '2026-12-22', j2: '2026-12-23T02:00:00.000Z' });
    expect(dates(body.notes)).toEqual({ n1: null });
  });

  // The task list shows these due on their start, or today. Search shows the
  // start too, but not "today": among search results it would read as a real due.
  it('a recurring task without DUE shows its start; with no dates, nothing', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/search?q=haystack', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as GlobalSearchResponse;
    expect(Object.fromEntries(body.tasks.map((r) => [r.uid, r.date]))).toEqual({
      r1: '2026-12-20',
      r2: '2026-12-23T02:00:00.000Z',
      r3: null,
      r4: null,
    });
  });
});
