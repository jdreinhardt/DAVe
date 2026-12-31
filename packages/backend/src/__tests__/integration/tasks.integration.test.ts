import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Task, TaskJson, TaskWriteResponse } from '@dave/shared';
import {
  buildIntegrationApp,
  getTestCacheDb,
  integrationConfig,
  loginAndGetCookie,
  TEST_PASS,
  TEST_USER,
} from './setup.js';
import { discoverAndValidate } from '../../lib/dav.js';
import { syncAllCollectionsForUser } from '../../services/cacheSync.js';
import type { SessionData } from '../../services/session.js';

let app: FastifyInstance;
let cookie: string;
let calendarUrl: string;
let session: SessionData;

const davAuth = {
  authorization: `Basic ${Buffer.from(`${TEST_USER}:${TEST_PASS}`).toString('base64')}`,
};

beforeAll(async () => {
  app = await buildIntegrationApp();
  cookie = await loginAndGetCookie(app);
  const calRes = await app.inject({ method: 'GET', url: '/api/calendars', headers: { cookie } });
  const cal = (calRes.json() as Array<{ url: string; components: string[] }>).find((c) =>
    c.components.includes('VTODO'),
  );
  if (!cal) throw new Error('No VTODO calendar found — is the DAV server seeded?');
  calendarUrl = cal.url;
  session = {
    username: TEST_USER,
    password: TEST_PASS,
    ...(await discoverAndValidate(TEST_USER, TEST_PASS, integrationConfig)),
  } as SessionData;
  // Seed the task cache, as the Tasks page does on first visit.
  const sync = await app.inject({ method: 'POST', url: '/api/sync/tasks', headers: { cookie } });
  expect(sync.statusCode).toBe(200);
});

afterAll(async () => {
  await app.close();
});

describe('task alarms keep what DAVe does not model (#41)', () => {
  // Written straight to the server, as Apple Reminders or another client would.
  // Every task save used to rebuild its VALARMs from AlarmJson, dropping the sound,
  // ACKNOWLEDGED, REPEAT/DURATION, UID and X- properties.
  const objectUrl = (uid: string) => `${calendarUrl.replace(/\/?$/, '/')}${uid}.ics`;
  const seed = (uid: string) =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//integration//EN',
      'BEGIN:VTODO',
      `UID:${uid}`,
      'DTSTAMP:20260101T000000Z',
      'DUE:20260715T150000Z',
      'SUMMARY:Pay rent',
      'BEGIN:VALARM',
      'UID:sound-alarm',
      'X-WR-ALARMUID:sound-alarm',
      'ACTION:AUDIO',
      'ATTACH;VALUE=URI:Chord',
      'TRIGGER:-PT15M',
      'END:VALARM',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Pay rent',
      'TRIGGER:-PT1H',
      'REPEAT:2',
      'DURATION:PT5M',
      'ACKNOWLEDGED:20260101T000000Z',
      'END:VALARM',
      'END:VTODO',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  const readRaw = async (uid: string) => {
    const res = await fetch(objectUrl(uid), { headers: davAuth });
    expect(res.status).toBe(200);
    return (await res.text()).replace(/\r\n[ \t]/g, '');
  };
  const load = async (uid: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/tasks/${uid}`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    return res.json() as Task;
  };
  const save = async (task: Task, data: TaskJson) => {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${task.uid}`,
      headers: { cookie },
      payload: { data, etag: task.etag },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as TaskWriteResponse;
  };

  it('an untouched alarm and an edited one both keep their details', async () => {
    const uid = `task-alarms-${Date.now()}`;
    const put = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: seed(uid),
    });
    expect(put.ok).toBe(true);
    // Pull it into the cache, as the background worker would.
    await syncAllCollectionsForUser(session, TEST_USER, getTestCacheDb(), integrationConfig);

    // Save with the alarms as loaded, as the edit form does for untouched ones.
    const loaded = await load(uid);
    expect(loaded.data.alarms.map((a) => a.action)).toEqual(['AUDIO', 'DISPLAY']);
    await save(loaded, { ...loaded.data, priority: 1 });
    let raw = await readRaw(uid);
    expect(raw).toContain('PRIORITY:1');
    for (const line of [
      'UID:sound-alarm',
      'X-WR-ALARMUID:sound-alarm',
      'ATTACH:Chord',
      'REPEAT:2',
      'DURATION:PT5M',
      'ACKNOWLEDGED:20260101T000000Z',
    ]) {
      expect(raw).toContain(line);
    }

    // Edit both alarms' triggers: each changes in place.
    const again = await load(uid);
    const [sound, display] = again.data.alarms;
    await save(again, {
      ...again.data,
      alarms: [
        { ...sound!, trigger: '-PT5M' },
        { ...display!, trigger: '-PT2H' },
      ],
    });
    raw = await readRaw(uid);
    expect(raw).not.toContain('TRIGGER:-PT15M');
    expect(raw).toMatch(/TRIGGER(;RELATED=START)?:-PT5M/);
    expect(raw).toMatch(/TRIGGER(;RELATED=START)?:-PT2H/);
    for (const line of [
      'UID:sound-alarm',
      'X-WR-ALARMUID:sound-alarm',
      'ATTACH:Chord',
      'REPEAT:2',
      'DURATION:PT5M',
      'ACKNOWLEDGED:20260101T000000Z',
    ]) {
      expect(raw).toContain(line);
    }

    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });

  // #39: an empty alarm list used to mean "not sent", so removing every alarm
  // kept them all. The list carries alarms, so writes from it can send them back.
  it('a status change made from list data keeps the alarms', async () => {
    const uid = `task-alarms-list-${Date.now()}`;
    const put = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: seed(uid),
    });
    expect(put.ok).toBe(true);
    await syncAllCollectionsForUser(session, TEST_USER, getTestCacheDb(), integrationConfig);

    const list = await app.inject({ method: 'GET', url: '/api/tasks?tz=UTC', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    const fromList = (list.json() as { tasks: Task[] }).tasks.find((t) => t.uid === uid)!;
    expect(fromList.data.alarms.map((a) => a.action)).toEqual(['AUDIO', 'DISPLAY']);
    await save(fromList, { ...fromList.data, status: 'IN-PROCESS' });

    const raw = await readRaw(uid);
    expect(raw).toContain('STATUS:IN-PROCESS');
    expect(raw.match(/BEGIN:VALARM/g)).toHaveLength(2);
    expect(raw).toContain('UID:sound-alarm');
    expect(raw).toContain('ACKNOWLEDGED:20260101T000000Z');

    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });

  it('saving an empty alarm list removes every alarm', async () => {
    const uid = `task-alarms-clear-${Date.now()}`;
    const put = await fetch(objectUrl(uid), {
      method: 'PUT',
      headers: { ...davAuth, 'content-type': 'text/calendar; charset=utf-8' },
      body: seed(uid),
    });
    expect(put.ok).toBe(true);
    await syncAllCollectionsForUser(session, TEST_USER, getTestCacheDb(), integrationConfig);

    const loaded = await load(uid);
    expect(loaded.data.alarms).toHaveLength(2);
    await save(loaded, { ...loaded.data, alarms: [] });

    expect(await readRaw(uid)).not.toContain('BEGIN:VALARM');
    expect((await load(uid)).data.alarms).toEqual([]);

    await fetch(objectUrl(uid), { method: 'DELETE', headers: davAuth });
  });
});

describe('an end date on a timed task series (#85)', () => {
  it("runs through the chosen day in the user's zone", async () => {
    const uid = `until-task-${Date.now()}`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks?tz=America%2FChicago',
      headers: { cookie },
      payload: {
        data: {
          uid,
          summary: 'Daily until',
          description: '',
          status: 'NEEDS-ACTION',
          priority: null,
          dtstart: null,
          due: '2026-01-09T02:00:00.000Z', // 20:00 on Jan 8 in Chicago
          completed: null,
          percentComplete: null,
          lastModified: null,
          categories: [],
          relations: [],
          collectionUrl: calendarUrl,
          alarms: [],
          // What the recurrence editor sends for "ends on Jan 10".
          rrule: 'FREQ=DAILY;UNTIL=20260110',
        } satisfies TaskJson,
      },
    });
    expect(res.statusCode).toBe(201);
    const created = res.json() as TaskWriteResponse;
    try {
      const raw = (await (await fetch(created.url, { headers: davAuth })).text()).replace(
        /\r\n[ \t]/g,
        '',
      );
      // The end of Jan 10 in Chicago (CST, UTC-6).
      expect(raw).toContain('RRULE:FREQ=DAILY;UNTIL=20260111T055959Z');
    } finally {
      await fetch(created.url, { method: 'DELETE', headers: davAuth });
    }
  });
});
