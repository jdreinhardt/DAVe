import path from 'path';
import os from 'os';
import fs from 'fs';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import sessionPlugin from '../../plugins/session.js';
import { healthRoutes } from '../../routes/health.js';
import { authRoutes } from '../../routes/auth.js';
import { meRoutes } from '../../routes/me.js';
import { collectionsRoutes } from '../../routes/collections.js';
import { contactsRoutes } from '../../routes/contacts.js';
import { eventsRoutes } from '../../routes/events.js';
import { syncRoutes } from '../../routes/sync.js';
import { tasksRoutes } from '../../routes/tasks.js';
import { notesRoutes } from '../../routes/notes.js';
import { journalsRoutes } from '../../routes/journals.js';
import { applySessionSchema, type DbInstance } from '../../db/index.js';
import { applySchema } from '../../db/cache.js';
import type { CacheDbInstance } from '../../db/cache.js';
import { SyncWorker } from '../../workers/syncWorker.js';
import type { Config } from '../../config.js';
import { initDavBase } from '../../lib/dav.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: typeof DatabaseSyncType;
};

export const TEST_USER = process.env.TEST_USER ?? 'testuser';
export const TEST_PASS = process.env.TEST_PASS ?? 'testpass';

/**
 * Which server this run targets. Both stacks seed the same user and the same
 * two collections, so nothing below this line — and no test — should branch on
 * it. If a test ever needs to, that difference is a portability finding worth
 * surfacing rather than papering over.
 *
 * Note the two base URLs exercise genuinely different shapes: Baikal is served
 * from a path (`/dav.php`) while Radicale is served from the root.
 */
export type DavServer = 'baikal' | 'radicale';
export const DAV_SERVER: DavServer =
  (process.env.DAV_SERVER as DavServer | undefined) ?? 'baikal';

const DEFAULT_URLS: Record<DavServer, string> = {
  baikal: 'http://localhost:8801/dav.php',
  radicale: 'http://localhost:8802',
};

export const integrationConfig: Config = {
  DAV_BASE_URL: process.env.TEST_DAV_URL ?? DEFAULT_URLS[DAV_SERVER],
  SESSION_SECRET: 'integration-test-secret-32-chars!!',
  SESSION_TTL_HOURS: 1,
  PORT: 3001,
  BIND_ADDRESS: '0.0.0.0',
  TRUST_PROXY: false,
  TRUST_PROXY_IPS: 'loopback,uniquelocal',
  NODE_ENV: 'test',
  DATA_DIR: path.join(os.tmpdir(), 'dave-integration-test'),
  SYNC_INTERVAL_SECONDS: 60,
  MAX_CACHED_ENTRIES_PER_USER: 10000,
  RATE_LIMIT_MAX: 1000,
  COMPLETED_TASK_RETENTION_DAYS: 7,
  DAV_ARCHIVE_SEARCH_MAX_AGE_DAYS: 365,
  EVENT_SEARCH_RANGE_DAYS: 60,
  OIDC_SCOPES: 'openid profile email',
  OIDC_USERNAME_CLAIM: 'preferred_username',
  DAV_REMOTE_USER_HEADER: 'X-Remote-User',
  DAV_REMOTE_USER_SECRET_HEADER: 'X-Dave-Proxy-Secret',
};

/**
 * Where the header-trusting server lives: Radicale on 8803
 * (test/compose/radicale-oidc.yml) or Baikal on 8804
 * (test/compose/baikal-oidc.yml).
 *
 * Deliberately not a third `DavServer`: that type distinguishes *server shapes*
 * the whole suite must handle identically, and adding a value would make every
 * existing spec branch on an auth mode it has nothing to do with. The
 * remote-user suite opts in on its own instead, and skips when this is unset so
 * `test:integration:baikal` and `:radicale` keep working with two stacks up.
 */
export const DAV_OIDC_URL = process.env.DAV_OIDC_URL;

/**
 * The shared secret the stack's proxy demands, when it demands one (the Baikal
 * stack does, the Radicale one relies on network isolation alone). Set means the
 * suite also checks the proxy refuses requests without it.
 */
export const DAV_OIDC_SECRET = process.env.DAV_OIDC_SECRET || undefined;

export const remoteUserConfig: Config = {
  ...integrationConfig,
  DAV_BASE_URL: DAV_OIDC_URL ?? 'http://localhost:8803',
  DAV_REMOTE_USER_SECRET: DAV_OIDC_SECRET,
};

let _db: DbInstance | null = null;
let _cacheDb: CacheDbInstance | null = null;

export function getTestDb(): DbInstance {
  if (_db) return _db;
  fs.mkdirSync(integrationConfig.DATA_DIR, { recursive: true });
  const dbPath = path.join(integrationConfig.DATA_DIR, 'sessions.sqlite');
  _db = new DatabaseSync(dbPath);
  applySessionSchema(_db);
  return _db;
}

export function getTestCacheDb(): CacheDbInstance {
  if (_cacheDb) return _cacheDb;
  _cacheDb = new DatabaseSync(':memory:');
  applySchema(_cacheDb);
  return _cacheDb;
}

/**
 * Build the app against an explicit config.
 *
 * `initDavBase` pins the DAV origin in module scope, so one process must not
 * serve two base URLs — call this once per test file.
 */
export async function buildAppWithConfig(config: Config): Promise<FastifyInstance> {
  initDavBase(config);
  const db = getTestDb();
  const cacheDb = getTestCacheDb();
  const app = Fastify({ logger: false });
  await app.register(fastifyCookie);
  await app.register(sessionPlugin, { config, db });
  await app.register(healthRoutes);
  await app.register(authRoutes, { config, db });
  await app.register(meRoutes);
  await app.register(collectionsRoutes, { config, db });
  await app.register(contactsRoutes, { config, db });
  await app.register(eventsRoutes, { config, db });
  const syncWorker = new SyncWorker(db, cacheDb, config);
  await app.register(syncRoutes, { config, db, cacheDb, syncWorker });
  await app.register(tasksRoutes, { cacheDb, config, db });
  await app.register(notesRoutes, { cacheDb, config, db });
  await app.register(journalsRoutes, { cacheDb, config, db });
  await app.ready();
  return app;
}

export function buildIntegrationApp(): Promise<FastifyInstance> {
  return buildAppWithConfig(integrationConfig);
}

/** Log in as the test user and return the raw cookie string for inject calls. */
export async function loginAndGetCookie(app: FastifyInstance): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: TEST_USER, password: TEST_PASS },
  });
  if (res.statusCode !== 200) {
    throw new Error(
      `Integration login failed (${res.statusCode}): ${res.body}. ` +
      `Is the DAV server running at ${integrationConfig.DAV_BASE_URL} with Basic auth and seeded?`,
    );
  }
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!raw) throw new Error('No set-cookie header after login');
  return raw.split(';')[0]!; // 'dave_session=<value>'
}
