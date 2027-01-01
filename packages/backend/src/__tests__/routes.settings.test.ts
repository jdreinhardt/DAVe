import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp, makeDb, TEST_SECRET } from './helpers.js';
import { settingsRoutes } from '../routes/settings.js';
import { createSession } from '../services/session.js';
import { COOKIE_NAME } from '../plugins/session.js';
import type { DbInstance } from '../db/index.js';
import type { SessionData } from '../services/session.js';

const SESSION_DATA: SessionData = {
  username: 'alice',
  password: 'hunter2',
  displayName: 'Alice',
  principalUrl: 'https://dav.test/principals/alice',
  calendarHomeUrl: 'https://dav.test/cal/alice/',
  addressBookHomeUrl: 'https://dav.test/ab/alice/',
};

const VALID_BODY = {
  contactSortBy: 'last',
  contactSortDir: 'asc',
  contactSubtitle: 'email',
  mapService: 'osm',
  darkMode: 'system',
  taskLayout: 'list',
  notesView: 'list',
  journalsView: 'timeline',
  calendarTaskDate: 'due',
  calendarShowTasks: 'on',
  calendarShowJournals: 'on',
  calendarDefaultView: 'dayGridMonth',
  homeView: 'contacts',
  updatedAt: 1000,
};

describe('PUT /api/settings validation', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let db: DbInstance;
  let cookie: string;

  beforeEach(async () => {
    // makeDb() applies the real session schema, user_settings included.
    db = makeDb();
    app = await buildApp(async (a) => {
      await a.register(settingsRoutes, { db });
    }, db);
    const id = createSession(SESSION_DATA, TEST_SECRET, db);
    cookie = `${COOKIE_NAME}=${id}`;
  });

  afterEach(async () => {
    await app.close();
  });

  it('rejects an out-of-enum value with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, darkMode: 'neon' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('strips unknown properties rather than persisting them', async () => {
    // additionalProperties:false makes Fastify's ajv drop unknown fields, so the
    // request succeeds but the injected key never reaches the (fixed-column) insert.
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, injected: 'x' },
    });
    expect(res.statusCode).toBe(204);

    const cols = db.prepare('PRAGMA table_info(user_settings)').all() as Array<{ name: string }>;
    expect(cols.map((c) => c.name)).not.toContain('injected');
  });

  it('accepts a valid body with 204', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: VALID_BODY,
    });
    expect(res.statusCode).toBe(204);
  });

  it('clamps a far-future updatedAt to roughly now', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, updatedAt: 4_102_444_800_000 }, // year 2100
    });
    expect(res.statusCode).toBe(204);

    const row = db
      .prepare('SELECT updated_at FROM user_settings WHERE username = ?')
      .get('alice') as { updated_at: number };
    // Stored timestamp must not be the year-2100 value — it is clamped to now+skew.
    expect(row.updated_at).toBeLessThan(Date.now() + 120_000);
  });

  it('rejects a homeView outside the known routes', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, homeView: 'settings' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('round-trips the calendar default view and home view', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, calendarDefaultView: 'timeGridWeek', homeView: 'tasks' },
    });
    expect(put.statusCode).toBe(204);

    const get = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(get.statusCode).toBe(200);
    expect(get.json()).toMatchObject({ calendarDefaultView: 'timeGridWeek', homeView: 'tasks' });
  });

  it('round-trips the week start and time format', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, weekStart: 'monday', timeFormat: '24h' },
    });
    expect(put.statusCode).toBe(204);

    const get = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(get.json()).toMatchObject({ weekStart: 'monday', timeFormat: '24h' });
  });

  it('defaults the calendar format settings for clients that do not send them', async () => {
    // An older tab still open after an upgrade pushes a body without these keys;
    // it must not be rejected, and must not store NULLs.
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: VALID_BODY,
    });
    expect(put.statusCode).toBe(204);

    const get = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(get.json()).toMatchObject({ weekStart: 'auto', timeFormat: 'auto', timeZone: 'auto' });
  });

  it('round-trips a time zone', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, timeZone: 'Asia/Tokyo' },
    });
    expect(put.statusCode).toBe(204);

    const get = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(get.json()).toMatchObject({ timeZone: 'Asia/Tokyo' });
  });

  it.each([
    ['a name the runtime does not know', 'Mars/Olympus_Mons'],
    ['an empty string', ''],
    ['a name with disallowed characters', "Europe/Berlin'; DROP TABLE"],
    ['an overlong name', `Etc/${'A'.repeat(80)}`],
  ])('rejects a time zone that is %s', async (_label, timeZone) => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, timeZone },
    });
    expect(res.statusCode).toBe(400);
  });

  it.each([
    ['weekStart', 'tuesday'],
    ['timeFormat', '24'],
    // Tags are a column but not a sort: a contact can have several.
    ['contactSortBy', 'categories'],
  ])('rejects an unknown %s', async (key, value) => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, [key]: value },
    });
    expect(res.statusCode).toBe(400);
  });

  it('round-trips the contact columns and a sort by one, and defaults them for clients that do not send them', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, contactSortBy: 'birthday', contactColumns: 'birthday,email' },
    });
    expect(put.statusCode).toBe(204);
    const get = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(get.json()).toMatchObject({ contactSortBy: 'birthday', contactColumns: 'birthday,email' });

    const older = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, updatedAt: 2000 },
    });
    expect(older.statusCode).toBe(204);
    const after = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(after.json()).toMatchObject({ contactColumns: 'email,phone,organization' });
  });

  it('accepts no contact columns at all', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, contactColumns: '' },
    });
    expect(res.statusCode).toBe(204);
  });

  it.each([
    ['an unknown field', 'email,shoeSize'],
    ['a trailing comma', 'email,'],
    ['spaces', 'email, phone'],
    ['SQL', "email'; DROP TABLE user_settings; --"],
  ])('rejects contact columns with %s', async (_label, contactColumns) => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, contactColumns },
    });
    expect(res.statusCode).toBe(400);
  });

  it('round-trips quick actions, and keeps them on for clients that do not send them', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, contactQuickActions: 'off' },
    });
    expect(put.statusCode).toBe(204);
    const get = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(get.json()).toMatchObject({ contactQuickActions: 'off' });

    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, updatedAt: 2000 },
    });
    const after = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(after.json()).toMatchObject({ contactQuickActions: 'on' });
  });

  it('rejects a quick actions value other than on or off', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { ...VALID_BODY, contactQuickActions: 'maybe' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('requires authentication', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: VALID_BODY,
    });
    expect(res.statusCode).toBe(401);
  });
});
