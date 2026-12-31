import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, makeDb, TEST_SECRET } from './helpers.js';
import { replyDavError } from '../lib/davErrorReply.js';
import { createSession } from '../services/session.js';
import { COOKIE_NAME } from '../plugins/session.js';
import type { DbInstance } from '../db/index.js';

// Every write route answers a refused DAV write through replyDavError, so the same
// refusal reads the same in every view (#69).

let app: FastifyInstance;
let db: DbInstance;
let cookie: string;
let sessionId: string;
const logged = vi.fn();

/** A route that fails with `thrown`, answered as an event write. */
beforeEach(async () => {
  db = makeDb();
  logged.mockReset();
  app = await buildApp(async (a, _config, d) => {
    a.post<{ Body: { statusCode?: number; message?: string } }>('/fail', async (req, reply) => {
      const thrown = Object.assign(new Error(req.body.message ?? 'PUT failed'), {
        statusCode: req.body.statusCode,
      });
      const log = { ...a.log, error: logged } as unknown as typeof a.log;
      await replyDavError(thrown, req, reply, log, d, {
        item: 'event',
        collection: 'calendar',
        failed: 'Failed to communicate with the DAV server',
      });
      return reply;
    });
  }, db);
  sessionId = createSession(
    {
      username: 'alice',
      password: 'pw',
      displayName: 'Alice',
      principalUrl: 'http://dav.test/p/alice',
      calendarHomeUrl: 'http://dav.test/cal/alice/',
      addressBookHomeUrl: 'http://dav.test/ab/alice/',
    },
    TEST_SECRET,
    db,
  );
  cookie = `${COOKIE_NAME}=${sessionId}`;
});

afterEach(async () => {
  await app.close();
});

const fail = (payload: { statusCode?: number; message?: string }) =>
  app.inject({ method: 'POST', url: '/fail', headers: { cookie }, payload });

describe('replyDavError', () => {
  it.each([
    [400, 'Invalid request'],
    [403, "You don't have permission to change this calendar."],
    [404, 'This calendar no longer exists. Reload and try again.'],
    [409, 'An event with this UID already exists.'],
    [412, 'This event was changed or deleted elsewhere. Reload to see the latest version.'],
  ])('answers a %i with its own message, unlogged', async (statusCode, error) => {
    const res = await fail({ statusCode });
    expect(res.statusCode).toBe(statusCode);
    expect(res.json()).toEqual({ error, statusCode });
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([500, 502, 507, undefined])('answers %s as a logged 502', async (statusCode) => {
    const res = await fail({ statusCode });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: 'Failed to communicate with the DAV server',
      statusCode: 502,
    });
    expect(logged).toHaveBeenCalledOnce();
  });

  it.each([
    ['a 401', { statusCode: 401 }],
    ['an "unauthorized" error from tsdav', { message: 'Unauthorized' }],
  ])('ends the session on %s', async (_, payload) => {
    const res = await fail(payload);
    expect(res.statusCode).toBe(401);
    expect(res.cookies.find((c) => c.name === COOKIE_NAME)?.value).toBe('');
    expect(db.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId)).toBeUndefined();
  });
});
