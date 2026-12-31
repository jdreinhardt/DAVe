import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import type { Config } from '../config.js';
import { cacheDbPath } from '../config.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: typeof DatabaseSyncType;
};

export type CacheDbInstance = InstanceType<typeof DatabaseSyncType>;

let _cacheDb: CacheDbInstance | null = null;

export function getCacheDb(config: Config): CacheDbInstance {
  if (_cacheDb) return _cacheDb;

  const dbPath = cacheDbPath(config);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  _cacheDb = new DatabaseSync(dbPath);
  applySchema(_cacheDb);
  return _cacheDb;
}

/**
 * Bump when parseEntry derives a cached column differently, so existing caches
 * are rebuilt rather than mixing old and new readings.
 * 1: a TZID with no VTIMEZONE in the file is read in that zone, not as floating.
 * 2: a wall time in the repeated or skipped hour of a DST change is read by RFC 5545.
 */
export const CACHE_VERSION = 2;

/** Apply the cache schema to any DatabaseSync instance (used in tests). */
export function applySchema(db: CacheDbInstance): void {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS entries (
      id               INTEGER PRIMARY KEY,
      user_id          TEXT    NOT NULL,
      collection_url   TEXT    NOT NULL,
      object_url       TEXT    NOT NULL,
      component_type   TEXT    NOT NULL,
      uid              TEXT    NOT NULL,
      etag             TEXT    NOT NULL,
      summary          TEXT    NOT NULL DEFAULT '',
      description      TEXT    NOT NULL DEFAULT '',
      status           TEXT,
      priority         INTEGER,
      dtstart          INTEGER,
      due              INTEGER,
      completed        INTEGER,
      percent_complete INTEGER,
      dtstart_present  INTEGER NOT NULL DEFAULT 0,
      last_modified    INTEGER,
      raw_ics          TEXT    NOT NULL,
      last_synced_at   INTEGER NOT NULL,
      UNIQUE(uid, user_id),
      UNIQUE(object_url, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_entries_user_type_status
      ON entries(user_id, component_type, status);
    CREATE INDEX IF NOT EXISTS idx_entries_user_due
      ON entries(user_id, due);
    CREATE INDEX IF NOT EXISTS idx_entries_user_type_dtstart
      ON entries(user_id, component_type, dtstart_present, dtstart);

    CREATE TABLE IF NOT EXISTS entry_categories (
      entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      category TEXT    NOT NULL,
      PRIMARY KEY(entry_id, category)
    );
    CREATE INDEX IF NOT EXISTS idx_entry_categories_entry
      ON entry_categories(entry_id);

    CREATE TABLE IF NOT EXISTS entry_relations (
      entry_id    INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      related_uid TEXT    NOT NULL,
      reltype     TEXT    NOT NULL,
      PRIMARY KEY(entry_id, related_uid, reltype)
    );
    CREATE INDEX IF NOT EXISTS idx_entry_relations_entry
      ON entry_relations(entry_id);

    CREATE TABLE IF NOT EXISTS collection_sync (
      user_id        TEXT    NOT NULL,
      collection_url TEXT    NOT NULL,
      sync_token     TEXT    NOT NULL,
      last_synced_at INTEGER NOT NULL,
      PRIMARY KEY(user_id, collection_url)
    );

    -- Which component types have had their initial bulk fetch for a collection.
    -- Separate from collection_sync because a sync token is collection-scoped
    -- while the initial fetch is per component type: a calendar advertising both
    -- VTODO and VJOURNAL needs one seeding pass for each. Keying the "already
    -- done" check on the collection alone let whichever type ran first claim the
    -- collection, so the other type's existing objects were never fetched.
    CREATE TABLE IF NOT EXISTS collection_seeded (
      user_id        TEXT    NOT NULL,
      collection_url TEXT    NOT NULL,
      component_type TEXT    NOT NULL,
      seeded_at      INTEGER NOT NULL,
      PRIMARY KEY(user_id, collection_url, component_type)
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
      summary,
      description,
      content=entries,
      content_rowid=id
    );

    CREATE TRIGGER IF NOT EXISTS entries_ai AFTER INSERT ON entries BEGIN
      INSERT INTO entries_fts(rowid, summary, description)
        VALUES (new.id, new.summary, new.description);
    END;

    CREATE TRIGGER IF NOT EXISTS entries_ad AFTER DELETE ON entries BEGIN
      INSERT INTO entries_fts(entries_fts, rowid, summary, description)
        VALUES ('delete', old.id, old.summary, old.description);
    END;

    CREATE TRIGGER IF NOT EXISTS entries_au AFTER UPDATE ON entries BEGIN
      INSERT INTO entries_fts(entries_fts, rowid, summary, description)
        VALUES ('delete', old.id, old.summary, old.description);
      INSERT INTO entries_fts(rowid, summary, description)
        VALUES (new.id, new.summary, new.description);
    END;
  `);

  // Migration: add last_modified column if it doesn't exist yet (existing databases).
  // The index is always created here (IF NOT EXISTS) so both fresh and migrated DBs get it.
  const cols = db.prepare("PRAGMA table_info(entries)").all() as { name: string }[];
  if (!cols.some((c) => c.name === 'last_modified')) {
    db.exec('ALTER TABLE entries ADD COLUMN last_modified INTEGER');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_entries_user_last_modified ON entries(user_id, last_modified)');

  // Rows parsed by an older build keep their old values until the object's ETag
  // changes, because sync only re-parses changed objects. When the parse changes,
  // drop every row and every collection's sync state: the cache is disposable,
  // and the next visit to Tasks, Notes or Journals re-seeds it from the server.
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as {
    user_version: number;
  };
  if (version < CACHE_VERSION) {
    db.exec(`
      BEGIN;
      DELETE FROM entries;
      DELETE FROM collection_sync;
      DELETE FROM collection_seeded;
      PRAGMA user_version = ${CACHE_VERSION};
      COMMIT;
    `);
  }
}
