// "Today" for a recurring task is the user's day, from the zone the client sends
// (?tz=), not UTC's: creating one without a due date, and rolling a completed one
// forward. UTC's date is already tomorrow on a US evening, and still yesterday on
// a Tokyo morning. Without a zone, the server falls back to UTC.
//
// The DAV layer is mocked: createTask/updateTask serialize the TaskJson they
// are given, so the test sees exactly what would be PUT.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Task, TaskJson, TasksResponse, TaskWriteResponse } from '@dave/shared';

vi.mock('../services/collectionResolver.js', () => ({
  resolveCollectionUrl: vi.fn(async (_s: unknown, _u: string, url: string) => url),
  matchObjectUrl: vi.fn(),
}));
vi.mock('../lib/dav.js', async () => {
  const ical = await import('../lib/ical.js');
  return {
    createTask: vi.fn(async (_s: unknown, col: string, data: TaskJson) => ({
      uid: data.uid, url: `${col}${data.uid}.ics`, etag: '"n"', collectionUrl: col,
      rawIcs: ical.serializeIcalTask(data),
    })),
    updateTask: vi.fn(
      async (_s: unknown, url: string, col: string, data: TaskJson, _e: string, raw: string) => ({
        uid: data.uid, url, etag: '"u"', collectionUrl: col, rawIcs: ical.serializeIcalTask(data, raw),
      }),
    ),
    deleteTask: vi.fn(),
    createTaskRaw: vi.fn(),
    fetchArchivedCompletedTasks: vi.fn(),
    archiveSearchWindow: vi.fn(),
    restoreArchivedTask: vi.fn(),
  };
});

import { buildApp, makeCacheDb, makeDb, TEST_SECRET } from './helpers.js';
import { tasksRoutes } from '../routes/tasks.js';
import { createSession } from '../services/session.js';
import { COOKIE_NAME } from '../plugins/session.js';
import { parseEntry } from '../lib/entryParser.js';
import { upsertEntry } from '../db/cacheOps.js';
import type { CacheDbInstance } from '../db/cache.js';

const USER = 'alice';
const COL = 'http://dav.test/dav.php/calendars/alice/tasks/';

function task(over: Partial<TaskJson>): TaskJson {
  return {
    uid: 'r1', summary: 'daily', description: '', status: 'NEEDS-ACTION', priority: null,
    dtstart: null, due: null, completed: null, percentComplete: null, lastModified: null,
    categories: [], relations: [], collectionUrl: COL, alarms: [], rrule: 'FREQ=DAILY',
    ...over,
  };
}

describe('recurring tasks use the client\'s today', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let cacheDb: CacheDbInstance;
  let cookie: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    cacheDb = makeCacheDb();
    const db = makeDb();
    app = await buildApp(async (a, config) => {
      await a.register(tasksRoutes, { cacheDb, config, db });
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
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
  });

  async function create(data: TaskJson, tz = 'America/Chicago'): Promise<TaskJson> {
    const res = await app.inject({
      method: 'POST', url: `/api/tasks?tz=${tz}`, headers: { cookie }, payload: { data },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as TaskWriteResponse).data;
  }

  async function complete(
    ics: string,
    tz: string | null,
    over: Partial<TaskJson> = { due: '2026-12-22' },
  ): Promise<TaskJson> {
    upsertEntry(cacheDb, parseEntry(ics, `${COL}r1.ics`, COL, USER, '"e"')!);
    const data = task({ ...over, status: 'COMPLETED' });
    const res = await app.inject({
      method: 'PUT',
      url: tz ? `/api/tasks/r1?tz=${tz}` : '/api/tasks/r1',
      headers: { cookie },
      payload: { data, etag: '"e"' },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as TaskWriteResponse).data;
  }

  const DAILY_DUE_22 = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VTODO', 'UID:r1',
    'DTSTAMP:20261201T000000Z', 'SUMMARY:daily', 'DUE;VALUE=DATE:20261222', 'RRULE:FREQ=DAILY',
    'END:VTODO', 'END:VCALENDAR',
  ].join('\r\n');

  // 21:30 CST on Dec 22 = 03:30Z on Dec 23.
  it('create: a recurring task with no dates gets the local today as its due', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z'));
    expect((await create(task({}))).due).toBe('2026-12-22');
  });

  // A start today or later is the task's date; a DUE equal to it would break RFC
  // 5545 §3.8.2.3, which has DUE later than DTSTART (#65). "Today" is the user's:
  // this start is today in Chicago but yesterday in UTC, which would get a due.
  it('create: a start today in the user\'s zone gets no due', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z')); // 21:30 CST on the 22nd
    // 08:00 CST on the 22nd, the 22nd in UTC too, where it's already the 23rd.
    expect((await create(task({ dtstart: '2026-12-22T14:00:00.000Z' }))).due).toBeNull();
    expect((await create(task({ dtstart: '2026-12-22' }))).due).toBeNull();
  });

  it('create: a future start gets no due', async () => {
    vi.setSystemTime(new Date('2026-12-22T18:00:00Z')); // noon CST
    expect((await create(task({ dtstart: '2026-12-23T02:00:00.000Z' }))).due).toBeNull();
    expect((await create(task({ dtstart: '2026-12-30' }))).due).toBeNull();
  });

  it("create: a past timed start gives a due today at the start's local time", async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z')); // 21:30 CST on the 22nd
    // 09:00 CST on the 20th; due 09:00 CST on the 22nd (UTC's today is the 23rd).
    expect((await create(task({ dtstart: '2026-12-20T15:00:00.000Z' }))).due).toBe(
      '2026-12-22T15:00:00.000Z',
    );
  });

  it('create: a past timed start keeps its local time across a DST change', async () => {
    vi.setSystemTime(new Date('2026-12-22T18:00:00Z')); // noon CST
    // 09:00 CDT on Oct 30 (UTC−5) is still 09:00 on Dec 22, now CST (UTC−6).
    expect((await create(task({ dtstart: '2026-10-30T14:00:00.000Z' }))).due).toBe(
      '2026-12-22T15:00:00.000Z',
    );
  });

  it('create: a past date start gives today as its due', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z')); // 21:30 CST on the 22nd
    expect((await create(task({ dtstart: '2026-12-20' }))).due).toBe('2026-12-22');
  });

  it('create: without a zone, today is UTC\'s', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z'));
    const res = await app.inject({
      method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { data: task({}) },
    });
    expect((res.json() as TaskWriteResponse).data.due).toBe('2026-12-23');
  });

  // Completing a daily task due on the 22nd.
  it('complete at 21:30 CST on the 22nd: next due is the 23rd (west of UTC)', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z'));
    expect((await complete(DAILY_DUE_22, 'America/Chicago')).due).toBe('2026-12-23');
  });

  it('complete at 08:00 JST on the 23rd: next due is the 24th (east of UTC)', async () => {
    // A daily task due the 22nd, completed on the morning of the 23rd in Tokyo:
    // the 23rd is already today there, so the next open occurrence is the 24th.
    vi.setSystemTime(new Date('2026-12-22T23:00:00Z'));
    expect((await complete(DAILY_DUE_22, 'Asia/Tokyo')).due).toBe('2026-12-24');
  });

  // A task with neither date has nothing to roll from but the day it's completed.
  // The client used to send a filled-in due for it; now it sends the real none.
  it('complete a dateless task at 21:30 CST on the 22nd: next due is the 23rd', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z'));
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VTODO', 'UID:r1',
      'DTSTAMP:20261201T000000Z', 'SUMMARY:daily', 'RRULE:FREQ=DAILY', 'END:VTODO',
      'END:VCALENDAR',
    ].join('\r\n');
    const rolled = await complete(ics, 'America/Chicago', { due: null });
    expect(rolled.status).toBe('NEEDS-ACTION');
    expect(rolled.due).toBe('2026-12-23');
  });

  // A timed task rolls to the first occurrence that hasn't started yet, so one
  // later today is kept. The cut-off used to be UTC midnight of the user's date:
  // west of UTC that let last night's occurrence through, east of UTC it dropped
  // this morning's. Times are UTC in the ICS, which keeps a bare TZID (#44) out.
  function timedDaily(prop: string, rrule = 'FREQ=DAILY'): string {
    return [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VTODO', 'UID:r1',
      'DTSTAMP:20261201T000000Z', 'SUMMARY:daily', prop, `RRULE:${rrule}`,
      'END:VTODO', 'END:VCALENDAR',
    ].join('\r\n');
  }

  it('complete a timed task at 10:00 CST: tonight\'s 22:00 is next, not last night\'s', async () => {
    // Daily at 22:00 CST, due the 20th, completed at 10:00 CST on the 22nd.
    vi.setSystemTime(new Date('2026-12-22T16:00:00Z'));
    const rolled = await complete(timedDaily('DUE:20261221T040000Z'), 'America/Chicago', {
      due: '2026-12-21T04:00:00.000Z',
    });
    expect(rolled.due).toBe('2026-12-23T04:00:00.000Z'); // 22:00 CST on the 22nd
  });

  it('complete a timed task at 07:00 JST: this morning\'s 08:00 is next', async () => {
    // Daily at 08:00 JST, due the 22nd, completed at 07:00 JST on the 23rd.
    vi.setSystemTime(new Date('2026-12-22T22:00:00Z'));
    const rolled = await complete(timedDaily('DUE:20261221T230000Z'), 'Asia/Tokyo', {
      due: '2026-12-21T23:00:00.000Z',
    });
    expect(rolled.due).toBe('2026-12-22T23:00:00.000Z'); // 08:00 JST on the 23rd
  });

  it('complete a timed task in UTC: today\'s occurrence is next only until it starts', async () => {
    const ics = timedDaily('DUE:20261220T090000Z');
    const over = { due: '2026-12-20T09:00:00.000Z' };
    vi.setSystemTime(new Date('2026-12-22T08:00:00Z'));
    expect((await complete(ics, 'UTC', over)).due).toBe('2026-12-22T09:00:00.000Z');
    vi.setSystemTime(new Date('2026-12-22T10:00:00Z'));
    expect((await complete(ics, 'UTC', over)).due).toBe('2026-12-23T09:00:00.000Z');
  });

  it('complete a task that repeats during the day: the next slot today is next', async () => {
    // Daily at 09:00, 13:00 and 17:00 UTC, completed at 11:30.
    vi.setSystemTime(new Date('2026-12-22T11:30:00Z'));
    const rrule = 'FREQ=DAILY;BYHOUR=9,13,17';
    const ics = timedDaily('DTSTART:20261220T090000Z', rrule);
    const over = { dtstart: '2026-12-20T09:00:00.000Z', due: null, rrule };
    const rolled = await complete(ics, 'America/Chicago', over);
    expect(rolled.dtstart).toBe('2026-12-22T13:00:00.000Z');
  });

  it('list: a recurring task with a timed start and no due is shown due at its start', async () => {
    vi.setSystemTime(new Date('2026-12-22T18:00:00Z'));
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VTODO', 'UID:r1',
      'DTSTAMP:20261201T000000Z', 'SUMMARY:daily', 'DTSTART:20261223T020000Z', // 20:00 CST
      'RRULE:FREQ=DAILY', 'END:VTODO', 'END:VCALENDAR',
    ].join('\r\n');
    upsertEntry(cacheDb, parseEntry(ics, `${COL}r1.ics`, COL, USER, '"e"')!);
    const res = await app.inject({
      method: 'GET', url: '/api/tasks?tz=America/Chicago', headers: { cookie },
    });
    const listed = (res.json() as TasksResponse).tasks[0]!;
    expect(listed.fallbackDue).toBe('2026-12-23T02:00:00.000Z');
    expect(listed.data.due).toBeNull();
  });

  it('get one: a dateless recurring task is shown due on the local today', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z')); // 21:30 CST on the 22nd
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VTODO', 'UID:r1',
      'DTSTAMP:20261201T000000Z', 'SUMMARY:daily', 'RRULE:FREQ=DAILY', 'END:VTODO',
      'END:VCALENDAR',
    ].join('\r\n');
    upsertEntry(cacheDb, parseEntry(ics, `${COL}r1.ics`, COL, USER, '"e"')!);
    const res = await app.inject({
      method: 'GET', url: '/api/tasks/r1?tz=America/Chicago', headers: { cookie },
    });
    const got = res.json() as Task;
    expect(got.fallbackDue).toBe('2026-12-22');
    expect(got.data.due).toBeNull();
  });

  // The edit form, bulk edit, moves and drops all send back the data they loaded.
  // A due filled in there used to be saved as the task's DUE (#61).
  it('saving what GET gave keeps a dateless recurring task without a DUE', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z'));
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VTODO', 'UID:r1',
      'DTSTAMP:20261201T000000Z', 'SUMMARY:daily', 'RRULE:FREQ=DAILY', 'END:VTODO',
      'END:VCALENDAR',
    ].join('\r\n');
    upsertEntry(cacheDb, parseEntry(ics, `${COL}r1.ics`, COL, USER, '"e"')!);
    const got = await app.inject({
      method: 'GET', url: '/api/tasks/r1?tz=America/Chicago', headers: { cookie },
    });
    const data = { ...(got.json() as Task).data, summary: 'renamed' };
    const res = await app.inject({
      method: 'PUT', url: '/api/tasks/r1?tz=America/Chicago', headers: { cookie },
      payload: { data, etag: '"e"' },
    });
    expect(res.statusCode).toBe(200);
    const saved = res.json() as TaskWriteResponse;
    expect(saved.data.summary).toBe('renamed');
    expect(saved.data.due).toBeNull();
  });

  // A save that would leave a recurring task with no date gives it today as its
  // due, as create does (#62). The one above was stored dateless and stays so.
  async function save(ics: string, over: Partial<TaskJson>): Promise<TaskJson> {
    upsertEntry(cacheDb, parseEntry(ics, `${COL}r1.ics`, COL, USER, '"e"')!);
    const res = await app.inject({
      method: 'PUT', url: '/api/tasks/r1?tz=America/Chicago', headers: { cookie },
      payload: { data: task(over), etag: '"e"' },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as TaskWriteResponse).data;
  }

  it('clearing the dates of a recurring task gives it the local today as its due', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z')); // 21:30 CST on the 22nd
    expect((await save(DAILY_DUE_22, { dtstart: null, due: null })).due).toBe('2026-12-22');
  });

  it('adding a repeat to an undated task gives it the local today as its due', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z'));
    const undated = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VTODO', 'UID:r1',
      'DTSTAMP:20261201T000000Z', 'SUMMARY:daily', 'END:VTODO', 'END:VCALENDAR',
    ].join('\r\n');
    expect((await save(undated, { dtstart: null, due: null })).due).toBe('2026-12-22');
  });

  it('a recurring task saved with a start alone keeps no due', async () => {
    vi.setSystemTime(new Date('2026-12-23T03:30:00Z'));
    const saved = await save(DAILY_DUE_22, { dtstart: '2026-12-20', due: null });
    expect(saved.dtstart).toBe('2026-12-20');
    expect(saved.due).toBeNull();
  });
});
