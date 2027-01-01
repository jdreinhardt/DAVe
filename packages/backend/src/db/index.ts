import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import type { Config } from '../config.js';

// Load node:sqlite via createRequire so bundlers preserve the "node:" prefix
// in the string literal instead of stripping it from the import statement.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: typeof DatabaseSyncType;
};

// Export the instance type so callers can annotate variables without importing
// from node:sqlite directly (those imports are type-erased at runtime, but
// explicitly centralising keeps things tidy).
export type DbInstance = InstanceType<typeof DatabaseSyncType>;

let _db: DbInstance | null = null;

export function getDb(config: Config): DbInstance {
  if (_db) return _db;

  fs.mkdirSync(config.DATA_DIR, { recursive: true });
  const dbPath = path.join(config.DATA_DIR, 'sessions.sqlite');

  _db = new DatabaseSync(dbPath);
  _db.exec('PRAGMA journal_mode = WAL');
  _db.exec('PRAGMA foreign_keys = ON');

  applySessionSchema(_db);

  return _db;
}

/**
 * Create the session-database tables on an already-open connection.
 *
 * Exported so tests build their database from the same definition the app uses.
 * They previously inlined their own copy of just the `sessions` table, which
 * meant any route touching `address_book_colors` or `user_settings` failed with
 * an opaque 502 that looked like a DAV error.
 */
export function applySessionSchema(db: DbInstance): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id               TEXT    PRIMARY KEY,
      data             TEXT    NOT NULL,
      created_at       INTEGER NOT NULL,
      last_activity_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_last_activity
      ON sessions(last_activity_at);

    CREATE TABLE IF NOT EXISTS user_settings (
      username         TEXT    PRIMARY KEY,
      contact_sort_by  TEXT    NOT NULL DEFAULT 'last',
      contact_sort_dir TEXT    NOT NULL DEFAULT 'asc',
      contact_subtitle TEXT    NOT NULL DEFAULT '',
      map_service      TEXT    NOT NULL DEFAULT 'osm',
      dark_mode        TEXT    NOT NULL DEFAULT 'system',
      task_layout      TEXT    NOT NULL DEFAULT 'list',
      notes_view       TEXT    NOT NULL DEFAULT 'list',
      journals_view    TEXT    NOT NULL DEFAULT 'timeline',
      calendar_task_date TEXT  NOT NULL DEFAULT 'due',
      calendar_show_tasks    TEXT NOT NULL DEFAULT 'on',
      calendar_show_journals TEXT NOT NULL DEFAULT 'on',
      calendar_default_view  TEXT NOT NULL DEFAULT 'dayGridMonth',
      week_start       TEXT    NOT NULL DEFAULT 'auto',
      time_format      TEXT    NOT NULL DEFAULT 'auto',
      time_zone        TEXT    NOT NULL DEFAULT 'auto',
      home_view        TEXT    NOT NULL DEFAULT 'contacts',
      contact_columns  TEXT    NOT NULL DEFAULT 'email,phone,organization',
      contact_quick_actions TEXT NOT NULL DEFAULT 'on',
      updated_at       INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS address_book_colors (
      username        TEXT NOT NULL,
      address_book_id TEXT NOT NULL,
      color           TEXT NOT NULL,
      PRIMARY KEY (username, address_book_id)
    );
  `);

  // Migrations: add newer user_settings columns to existing databases.
  const settingsCols = db.prepare("PRAGMA table_info(user_settings)").all() as { name: string }[];
  if (!settingsCols.some((c) => c.name === 'calendar_task_date')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN calendar_task_date TEXT NOT NULL DEFAULT 'due'");
  }
  if (!settingsCols.some((c) => c.name === 'calendar_show_tasks')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN calendar_show_tasks TEXT NOT NULL DEFAULT 'on'");
  }
  if (!settingsCols.some((c) => c.name === 'calendar_show_journals')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN calendar_show_journals TEXT NOT NULL DEFAULT 'on'");
  }
  if (!settingsCols.some((c) => c.name === 'calendar_default_view')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN calendar_default_view TEXT NOT NULL DEFAULT 'dayGridMonth'");
  }
  if (!settingsCols.some((c) => c.name === 'week_start')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN week_start TEXT NOT NULL DEFAULT 'auto'");
  }
  if (!settingsCols.some((c) => c.name === 'time_format')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN time_format TEXT NOT NULL DEFAULT 'auto'");
  }
  if (!settingsCols.some((c) => c.name === 'time_zone')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'auto'");
  }
  if (!settingsCols.some((c) => c.name === 'home_view')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN home_view TEXT NOT NULL DEFAULT 'contacts'");
  }
  if (!settingsCols.some((c) => c.name === 'contact_columns')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN contact_columns TEXT NOT NULL DEFAULT 'email,phone,organization'");
  }
  if (!settingsCols.some((c) => c.name === 'contact_quick_actions')) {
    db.exec("ALTER TABLE user_settings ADD COLUMN contact_quick_actions TEXT NOT NULL DEFAULT 'on'");
  }
}
