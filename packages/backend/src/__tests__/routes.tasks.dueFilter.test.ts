import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildApp, makeCacheDb, makeDb, TEST_SECRET } from './helpers.js';
import { tasksRoutes } from '../routes/tasks.js';
import { createSession } from '../services/session.js';
import { COOKIE_NAME } from '../plugins/session.js';
import { parseEntry } from '../lib/entryParser.js';
import { upsertEntry } from '../db/cacheOps.js';
import type { CacheDbInstance } from '../db/cache.js';
import type { TasksResponse } from '@dave/shared';

const USER = 'alice';
const COL = 'http://dav.test/dav.php/calendars/alice/tasks/';

function vtodo(uid: string, due: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    'BEGIN:VTODO',
    `UID:${uid}`,
    `SUMMARY:${uid}`,
    'DTSTAMP:20261201T000000Z',
    due,
    'END:VTODO',
    'END:VCALENDAR',
  ].join('\r\n');
}

// "Now" is 20:00 UTC on Dec 22: 15:00 that day in New York, but already
// 05:00 on Dec 23 in Tokyo.
const NOW = new Date('2026-12-22T20:00:00Z');

describe('GET /api/tasks due filters', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let cacheDb: CacheDbInstance;
  let cookie: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    cacheDb = makeCacheDb();
    for (const [uid, due] of [
      ['date-23', 'DUE;VALUE=DATE:20261223'], // the 23rd, wherever you are
      ['tokyo-morning-23', 'DUE:20261223T010000Z'], // 10:00 23rd Tokyo, 20:00 22nd NY
      ['tokyo-night-22', 'DUE:20261222T140000Z'], // 23:00 22nd Tokyo, 09:00 22nd NY
    ] as const) {
      const entry = parseEntry(vtodo(uid, due), `${COL}${uid}.ics`, COL, USER, '"e"');
      upsertEntry(cacheDb, entry!);
    }
    const db = makeDb();
    app = await buildApp(async (a, config) => {
      await a.register(tasksRoutes, { cacheDb, config, db });
    }, db);
    const id = createSession(
      {
        username: USER,
        password: 'pw',
        displayName: 'Alice',
        principalUrl: 'http://dav.test/p/alice',
        calendarHomeUrl: 'http://dav.test/cal/alice/',
        addressBookHomeUrl: 'http://dav.test/ab/alice/',
      },
      TEST_SECRET,
      db,
    );
    cookie = `${COOKIE_NAME}=${id}`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
  });

  async function uids(query: string): Promise<string[]> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/tasks?${query}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as TasksResponse).tasks.map((t) => t.uid).sort();
  }

  it('measures "today" in the zone the client sends', async () => {
    expect(await uids('due=today&tz=Asia/Tokyo')).toEqual(['date-23', 'tokyo-morning-23']);
    expect(await uids('due=today&tz=America/New_York')).toEqual([
      'tokyo-morning-23',
      'tokyo-night-22',
    ]);
  });

  it('falls back to UTC without a usable zone', async () => {
    expect(await uids('due=today')).toEqual(['tokyo-night-22']);
    expect(await uids('due=today&tz=Not/AZone')).toEqual(['tokyo-night-22']);
  });

  it('keeps a date-only DUE off the overdue list until its day has passed', async () => {
    expect(await uids('due=overdue&tz=Asia/Tokyo')).toEqual(['tokyo-night-22']);
    expect(await uids('due=this_week&tz=Asia/Tokyo')).toEqual(['date-23', 'tokyo-morning-23']);
  });
});

// An active recurring task without DUE is shown due on its start, or today (#61).
// The filters and the due-based sorts go by that date, not the empty DUE column.
describe('GET /api/tasks with recurring tasks shown by a filled-in due', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let cookie: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW); // 15:00 on Dec 22 in New York
    const cacheDb = makeCacheDb();
    for (const [uid, ...props] of [
      ['rec-undated', 'RRULE:FREQ=DAILY'], // shown due today
      ['rec-started', 'RRULE:FREQ=DAILY', 'DTSTART;VALUE=DATE:20261201'], // shown due Dec 1
      ['plain-undated', 'STATUS:NEEDS-ACTION'],
      ['date-30', 'DUE;VALUE=DATE:20261230'],
    ] as const) {
      const ics = vtodo(uid, props.join('\r\n'));
      upsertEntry(cacheDb, parseEntry(ics, `${COL}${uid}.ics`, COL, USER, '"e"')!);
    }
    const db = makeDb();
    app = await buildApp(async (a, config) => {
      await a.register(tasksRoutes, { cacheDb, config, db });
    }, db);
    const id = createSession(
      {
        username: USER,
        password: 'pw',
        displayName: 'Alice',
        principalUrl: 'http://dav.test/p/alice',
        calendarHomeUrl: 'http://dav.test/cal/alice/',
        addressBookHomeUrl: 'http://dav.test/ab/alice/',
      },
      TEST_SECRET,
      db,
    );
    cookie = `${COOKIE_NAME}=${id}`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
  });

  async function ordered(query: string): Promise<string[]> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/tasks?tz=America/New_York&${query}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as TasksResponse).tasks.map((t) => t.uid);
  }

  it('filters by the filled-in due', async () => {
    expect(await ordered('due=today')).toEqual(['rec-undated']);
    expect(await ordered('due=overdue')).toEqual(['rec-started']);
    expect(await ordered('due=this_week')).toEqual(['rec-undated']);
    expect(await ordered('due=no_due_date')).toEqual(['plain-undated']);
  });

  it('sorts by the filled-in due', async () => {
    expect(await ordered('')).toEqual(['rec-started', 'rec-undated', 'date-30', 'plain-undated']);
    expect(await ordered('sort=due&order=desc')).toEqual([
      'date-30',
      'rec-undated',
      'rec-started',
      'plain-undated',
    ]);
  });
});
