import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildIntegrationApp, loginAndGetCookie, TEST_PASS, TEST_USER } from './setup.js';
import type { CalendarEvent, ContactJson, EventJson } from '@dave/shared';

// Baikal and Radicale answer the same refused write with different statuses (a
// new object in a collection that's gone: 404 vs 409; a DELETE of an object
// deleted elsewhere: 412 vs 404). DAVe has to tell the user the same thing on
// both (#69).

let app: FastifyInstance;
let cookie: string;

const davAuth = {
  authorization: `Basic ${Buffer.from(`${TEST_USER}:${TEST_PASS}`).toString('base64')}`,
};
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  app = await buildIntegrationApp();
  cookie = await loginAndGetCookie(app);
});

afterAll(async () => {
  await app.close();
});

const event = (calendarId: string): EventJson => ({
  uid: `write-errors-${tag()}`,
  summary: 'Probe',
  description: '',
  location: '',
  start: '2026-03-10T14:00:00.000Z',
  end: '2026-03-10T15:00:00.000Z',
  allDay: false,
  tzid: null,
  recurrenceRule: null,
  recurrenceId: null,
  alarms: [],
  attendees: [],
  calendarId,
  color: null,
});

describe('a write into a collection that no longer exists', () => {
  it('an event answers 404', async () => {
    const id = `gone-${tag()}`;
    const res = await app.inject({
      method: 'POST',
      url: `/api/calendars/${id}/events`,
      headers: { cookie },
      payload: { data: event(id) },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: expect.stringMatching(/calendar no longer exists/) });
  });

  it('a contact answers 404', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/addressbooks/gone-${tag()}/contacts`,
      headers: { cookie },
      payload: {
        data: {
          uid: '',
          version: '3.0',
          name: { prefix: '', given: '', middle: '', family: 'Probe', suffix: '' },
          fullName: 'Probe',
          nickname: '',
          organization: '',
          title: '',
          phones: [],
          emails: [],
          addresses: [],
          urls: [],
          birthday: null,
          anniversary: null,
          note: '',
          photo: null,
          customFields: [], categories: [],
        } satisfies ContactJson,
      },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({
      error: expect.stringMatching(/address book no longer exists/),
    });
  });

  // DAVe only writes tasks, notes and journals into collections it has synced, so
  // these need one it knows that another client then deleted.
  describe('a task, note or journal', () => {
    let collectionUrl: string;

    beforeAll(async () => {
      const displayName = `Write errors ${tag()}`;
      const created = await app.inject({
        method: 'POST',
        url: '/api/calendars',
        headers: { cookie },
        payload: { displayName, color: '#00aa00', components: ['VTODO', 'VJOURNAL'] },
      });
      expect(created.statusCode).toBe(201);
      collectionUrl = (created.json() as Array<{ url: string; displayName: string }>).find(
        (c) => c.displayName === displayName,
      )!.url;
      for (const kind of ['tasks', 'notes']) {
        const sync = await app.inject({
          method: 'POST',
          url: `/api/sync/${kind}`,
          headers: { cookie },
        });
        expect(sync.statusCode).toBe(200);
      }
      // Deleted by another client: DAVe's cache still lists it.
      const del = await fetch(collectionUrl, { method: 'DELETE', headers: davAuth });
      expect(del.ok).toBe(true);
    });

    it.each([
      ['tasks', {}],
      ['notes', {}],
      ['journals', { dtstart: '2026-03-10' }],
    ] as const)('in /api/%s answers 404', async (kind, extra) => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/${kind}`,
        headers: { cookie },
        payload: {
          data: {
            uid: '',
            summary: 'Probe',
            description: '',
            dtstart: null,
            due: null,
            status: null,
            priority: null,
            completed: null,
            percentComplete: null,
            lastModified: null,
            categories: [],
            relations: [],
            alarms: [],
            rrule: null,
            collectionUrl,
            ...extra,
          },
        },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: expect.stringMatching(/no longer exists/) });
    });
  });
});

describe('a write to an object another client deleted', () => {
  let calendarId: string;

  beforeAll(async () => {
    const res = await app.inject({ method: 'GET', url: '/api/calendars', headers: { cookie } });
    calendarId = (res.json() as Array<{ id: string }>)[0]!.id;
  });

  /** Creates an event through DAVe, then deletes it on the server directly. */
  const deletedElsewhere = async () => {
    const created = await app.inject({
      method: 'POST',
      url: `/api/calendars/${calendarId}/events`,
      headers: { cookie },
      payload: { data: event(calendarId) },
    });
    expect(created.statusCode).toBe(201);
    const ev = created.json() as CalendarEvent;
    const del = await fetch(ev.url, { method: 'DELETE', headers: davAuth });
    expect(del.ok).toBe(true);
    return ev;
  };

  it('a delete answers 412', async () => {
    const ev = await deletedElsewhere();
    const res = await app.inject({
      method: 'DELETE',
      url:
        `/api/events/${ev.id}?etag=${encodeURIComponent(ev.etag)}` +
        `&calendarId=${encodeURIComponent(calendarId)}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(412);
  });

  it('an edit answers 412', async () => {
    const ev = await deletedElsewhere();
    const res = await app.inject({
      method: 'PUT',
      url: `/api/events/${ev.id}`,
      headers: { cookie },
      payload: { data: { ...ev.data, summary: 'Edited' }, etag: ev.etag },
    });
    expect(res.statusCode).toBe(412);
  });
});
