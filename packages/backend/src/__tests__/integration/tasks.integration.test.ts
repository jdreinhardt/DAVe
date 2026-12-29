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
});
