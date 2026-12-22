import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fastifyRateLimit from '@fastify/rate-limit';
import { buildApp, testConfig } from './helpers.js';
import { authRoutes } from '../routes/auth.js';
import { COOKIE_NAME } from '../plugins/session.js';
import { globalRateLimitOptions } from '../config.js';

vi.mock('../lib/dav.js', () => ({
  discoverAndValidate: vi.fn(),
  fetchAddressBooks: vi.fn(),
  fetchCalendars: vi.fn(),
  fetchContacts: vi.fn(),
  fetchRawContacts: vi.fn(),
  fetchEvents: vi.fn(),
  createContact: vi.fn(),
  updateContact: vi.fn(),
  deleteContact: vi.fn(),
  createEvent: vi.fn(),
  updateEvent: vi.fn(),
  deleteEvent: vi.fn(),
  createAddressBook: vi.fn(),
  updateAddressBook: vi.fn(),
  deleteAddressBook: vi.fn(),
  createCalendar: vi.fn(),
  updateCalendar: vi.fn(),
  deleteCalendar: vi.fn(),
  syncCollection: vi.fn(),
}));

import { discoverAndValidate } from '../lib/dav.js';

const DISCOVERY_RESULT = {
  displayName: 'Alice',
  principalUrl: 'https://dav.test/principals/alice',
  calendarHomeUrl: 'https://dav.test/cal/alice/',
  addressBookHomeUrl: 'https://dav.test/ab/alice/',
};

describe('POST /api/auth/login', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    vi.mocked(discoverAndValidate).mockReset();
    app = await buildApp(async (a, cfg, db) => {
      await a.register(authRoutes, { config: cfg, db });
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 400 when body is missing username', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'pass' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns 400 when body is missing password', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns 401 when discoverAndValidate throws 401', async () => {
    vi.mocked(discoverAndValidate).mockRejectedValueOnce(new Error('Request failed with status 401'));
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'wrong' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toContain('Incorrect username or password');
  });

  it('returns 502 on ECONNREFUSED', async () => {
    const err = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    vi.mocked(discoverAndValidate).mockRejectedValueOnce(err);
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'pass' },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain('DAV server');
  });

  it('returns 502 on unexpected DAV server response', async () => {
    vi.mocked(discoverAndValidate).mockRejectedValueOnce(new Error('Received HTML instead of XML'));
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'pass' },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain('responded unexpectedly');
  });

  it('returns 403 when the account has no home set, rather than blaming the server', async () => {
    vi.mocked(discoverAndValidate).mockRejectedValueOnce(new Error('cannot find homeUrl'));
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'pass' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toContain('no calendar or address book home');
  });

  it('returns 200 and sets a session cookie on success', async () => {
    vi.mocked(discoverAndValidate).mockResolvedValueOnce(DISCOVERY_RESULT);
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'pass' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    const setCookie = res.headers['set-cookie'];
    const cookieStr = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(cookieStr).toContain(COOKIE_NAME);
  });
});

describe('rate limiting', () => {
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;

  // Registers the limiter the way server.ts does, before the routes so their
  // route-level config takes effect, plus a plain route under the global cap.
  async function appWithGlobalCap(max: number) {
    app = await buildApp(async (a, cfg, db) => {
      await a.register(
        fastifyRateLimit,
        globalRateLimitOptions({ ...testConfig, RATE_LIMIT_MAX: max }),
      );
      await a.register(authRoutes, { config: cfg, db });
      a.get('/ping', async () => ({ ok: true }));
    });
    return app;
  }

  beforeEach(() => {
    vi.mocked(discoverAndValidate).mockReset();
    vi.mocked(discoverAndValidate).mockRejectedValue(new Error('Request failed with status 401'));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const login = (a: NonNullable<typeof app>) =>
    a.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'wrong' },
    });

  it('returns 429 once the per-route login limit (10/window) is exceeded', async () => {
    const a = await appWithGlobalCap(1000);
    // The first 10 attempts reach the handler and fail with 401.
    for (let i = 0; i < 10; i++) {
      expect((await login(a)).statusCode).toBe(401);
    }
    // The 11th is rejected by the limiter before reaching the handler.
    expect((await login(a)).statusCode).toBe(429);
  });

  // RATE_LIMIT_MAX is the operator's knob for the backstop only. Raising it must
  // never loosen the credential throttle.
  it('keeps the login limit at 10 however high RATE_LIMIT_MAX is set', async () => {
    const a = await appWithGlobalCap(1_000_000);
    for (let i = 0; i < 10; i++) {
      expect((await login(a)).statusCode).toBe(401);
    }
    expect((await login(a)).statusCode).toBe(429);
  });

  it('caps other routes at RATE_LIMIT_MAX per window', async () => {
    const a = await appWithGlobalCap(3);
    for (let i = 0; i < 3; i++) {
      expect((await a.inject({ method: 'GET', url: '/ping' })).statusCode).toBe(200);
    }
    expect((await a.inject({ method: 'GET', url: '/ping' })).statusCode).toBe(429);
  });
});

describe('POST /api/auth/logout', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    vi.mocked(discoverAndValidate).mockReset();
    app = await buildApp(async (a, cfg, db) => {
      await a.register(authRoutes, { config: cfg, db });
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 401 when no session cookie', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/logout' });
    expect(res.statusCode).toBe(401);
  });

  it('returns 204 and clears cookie with a valid session', async () => {
    // First, log in to get a session
    vi.mocked(discoverAndValidate).mockResolvedValueOnce(DISCOVERY_RESULT);
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'pass' },
    });
    const setCookie = loginRes.headers['set-cookie'];
    const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)!.split(';')[0]!;

    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie },
    });
    expect(logoutRes.statusCode).toBe(204);
  });
});
