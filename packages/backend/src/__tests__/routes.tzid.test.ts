// Moves and completed-occurrence copies are new objects on the server, but they
// must be built from the original ICS, not rebuilt from TaskJson/NoteJson: the
// rebuild dropped the TZID (and its VTIMEZONE) and every unknown property.
//
// The DAV layer is mocked; its create functions serialize exactly as dav.ts does,
// so the test sees what would be PUT.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { NoteJson, TaskJson } from '@dave/shared';

const puts = vi.hoisted(() => [] as string[]);

vi.mock('../services/collectionResolver.js', () => ({
  resolveCollectionUrl: vi.fn(async (_s: unknown, _u: string, url: string) => url),
  matchObjectUrl: vi.fn(),
}));
vi.mock('../lib/dav.js', async () => {
  const ical = await import('../lib/ical.js');
  const written = (col: string, uid: string, rawIcs: string) => {
    puts.push(rawIcs);
    return { uid, url: `${col}${uid}.ics`, etag: '"n"', collectionUrl: col, rawIcs };
  };
  return {
    createTask: vi.fn(async (_s: unknown, col: string, data: TaskJson, _c: unknown, base?: string) =>
      written(col, data.uid, ical.serializeIcalTask(data, base)),
    ),
    updateTask: vi.fn(
      async (_s: unknown, url: string, col: string, data: TaskJson, _e: string, raw: string) => ({
        ...written(col, data.uid, ical.serializeIcalTask(data, raw)),
        url,
      }),
    ),
    createJournal: vi.fn(
      async (_s: unknown, col: string, data: NoteJson, _c: unknown, base?: string) =>
        written(col, data.uid, ical.serializeIcalJournal(data, base)),
    ),
    updateJournal: vi.fn(),
    deleteJournal: vi.fn(),
    deleteTask: vi.fn(),
    createTaskRaw: vi.fn(),
    fetchArchivedCompletedTasks: vi.fn(),
    archiveSearchWindow: vi.fn(),
    restoreArchivedTask: vi.fn(),
  };
});

import { buildApp, makeCacheDb, makeDb, TEST_SECRET } from './helpers.js';
import { tasksRoutes } from '../routes/tasks.js';
import { journalsRoutes } from '../routes/journals.js';
import { createSession } from '../services/session.js';
import { COOKIE_NAME } from '../plugins/session.js';
import { parseEntry } from '../lib/entryParser.js';
import { upsertEntry } from '../db/cacheOps.js';
import { parseDateStringsFromIcs, parseDtstartFromVJournalIcs } from '../lib/ical.js';
import type { CacheDbInstance } from '../db/cache.js';

const USER = 'alice';
const COL = 'http://dav.test/dav.php/calendars/alice/tasks/';
const OTHER = 'http://dav.test/dav.php/calendars/alice/other/';

const VTZ = [
  'BEGIN:VTIMEZONE', 'TZID:America/Chicago',
  'BEGIN:STANDARD', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0600', 'TZNAME:CST',
  'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0600', 'TZOFFSETTO:-0500', 'TZNAME:CDT',
  'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'END:VTIMEZONE',
];
const cal = (...body: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...VTZ, ...body, 'END:VCALENDAR'].join(
    '\r\n',
  );

const TODO = cal(
  'BEGIN:VTODO', 'UID:r1', 'DTSTAMP:20261201T000000Z', 'SUMMARY:daily',
  'DUE;TZID=America/Chicago:20261222T090000', 'RRULE:FREQ=DAILY', 'X-DAVE-PROBE:keep me',
  'END:VTODO',
);
const JOURNAL = cal(
  'BEGIN:VJOURNAL', 'UID:j1', 'DTSTAMP:20261201T000000Z', 'SUMMARY:evening',
  'DTSTART;TZID=America/Chicago:20261222T200000', 'X-DAVE-PROBE:keep me', 'END:VJOURNAL',
);

function task(over: Partial<TaskJson>): TaskJson {
  return {
    uid: 'r1', summary: 'daily', description: '', status: 'NEEDS-ACTION', priority: null,
    dtstart: null, due: parseDateStringsFromIcs(TODO).due, completed: null,
    percentComplete: null, lastModified: null, categories: [], relations: [],
    collectionUrl: COL, alarms: [], rrule: 'FREQ=DAILY', ...over,
  };
}

/** Lines of `name` in the VTODO/VJOURNAL (not the VTIMEZONE, which has DTSTART and RRULE). */
function line(ics: string, name: string): string[] {
  const all = ics.replace(/\r\n[ \t]/g, '').split('\r\n');
  const start = all.findIndex((l) => /^BEGIN:V(TODO|JOURNAL)$/.test(l));
  return all.slice(start).filter((l) => l.startsWith(`${name};`) || l.startsWith(`${name}:`));
}

describe('moves and completed copies keep the original TZID', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let cacheDb: CacheDbInstance;
  let cookie: string;

  beforeEach(async () => {
    puts.length = 0;
    cacheDb = makeCacheDb();
    const db = makeDb();
    app = await buildApp(async (a, config) => {
      await a.register(tasksRoutes, { cacheDb, config, db });
      await a.register(journalsRoutes, { cacheDb, config, db });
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
    await app.close();
  });

  const put = async (url: string, data: TaskJson | NoteJson) => {
    const res = await app.inject({
      method: 'PUT', url, headers: { cookie }, payload: { data, etag: '"e"' },
    });
    expect(res.statusCode).toBe(200);
  };

  it('a task moved to another list', async () => {
    upsertEntry(cacheDb, parseEntry(TODO, `${COL}r1.ics`, COL, USER, '"e"')!);
    await put('/api/tasks/r1', task({ collectionUrl: OTHER }));
    expect(puts).toHaveLength(1);
    expect(line(puts[0]!, 'DUE')).toEqual(['DUE;TZID=America/Chicago:20261222T090000']);
    expect(line(puts[0]!, 'X-DAVE-PROBE')).toEqual(['X-DAVE-PROBE:keep me']);
  });

  it('the completed copy of a recurring task', async () => {
    upsertEntry(cacheDb, parseEntry(TODO, `${COL}r1.ics`, COL, USER, '"e"')!);
    await put('/api/tasks/r1', task({ status: 'COMPLETED' }));
    // The copy, then the rolled-forward task.
    expect(puts).toHaveLength(2);
    const copy = puts[0]!;
    expect(line(copy, 'X-DAVE-RECURRING-INSTANCE')).toEqual(['X-DAVE-RECURRING-INSTANCE:TRUE']);
    expect(line(copy, 'RRULE')).toEqual([]);
    expect(line(copy, 'DUE')).toEqual(['DUE;TZID=America/Chicago:20261222T090000']);
    expect(line(copy, 'X-DAVE-PROBE')).toEqual(['X-DAVE-PROBE:keep me']);
    expect(line(puts[1]!, 'RRULE')).toEqual(['RRULE:FREQ=DAILY']);
  });

  it('a journal moved to another collection', async () => {
    upsertEntry(cacheDb, parseEntry(JOURNAL, `${COL}j1.ics`, COL, USER, '"e"')!);
    const data: NoteJson = {
      uid: 'j1', summary: 'evening', description: '',
      dtstart: parseDtstartFromVJournalIcs(JOURNAL), lastModified: null,
      categories: [], relations: [], collectionUrl: OTHER,
    };
    await put('/api/journals/j1', data);
    expect(line(puts[0]!, 'DTSTART')).toEqual(['DTSTART;TZID=America/Chicago:20261222T200000']);
    expect(line(puts[0]!, 'X-DAVE-PROBE')).toEqual(['X-DAVE-PROBE:keep me']);
  });
});
