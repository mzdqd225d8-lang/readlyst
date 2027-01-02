import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';

mkdirSync(config.dataDir, { recursive: true });
const dbFile = join(config.dataDir, 'readlyst.db');
export const db = new DatabaseSync(dbFile);
// The database holds every service key and password in the clear, so keep it readable only by its owner.
// Best effort: some filesystems (e.g. a Windows bind mount) don't support chmod, and that's fine.
for (const file of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) {
  try { chmodSync(file, 0o600); } catch { /* unsupported or not created yet */ }
}

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS bookorbit_books (
    id INTEGER PRIMARY KEY, data TEXT NOT NULL, hardcover_id INTEGER, match_tried_at INTEGER
  );
  -- Matches made by hand. 0 means "not on Hardcover".
  CREATE TABLE IF NOT EXISTS match_choices (orbit_id INTEGER PRIMARY KEY, hardcover_id INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS plugins (
    id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL, base_url TEXT NOT NULL, credential TEXT NOT NULL,
    allow_private INTEGER NOT NULL, options TEXT NOT NULL, info TEXT NOT NULL, last_error TEXT
  );
  CREATE TABLE IF NOT EXISTS hardcover_books (
    id INTEGER PRIMARY KEY, shelf INTEGER NOT NULL, my_rating REAL, added_at TEXT, genres TEXT NOT NULL, card TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hardcover_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT,
    progress REAL,
    card TEXT NOT NULL,
    releases TEXT,
    release TEXT,
    client_ref TEXT,
    dock_name TEXT,
    grabbed_at INTEGER,
    next_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  -- What was found, suggested and changed for the genres of each BookOrbit book.
  CREATE TABLE IF NOT EXISTS genre_books (id INTEGER PRIMARY KEY, entry TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS follows (series_id INTEGER PRIMARY KEY, name TEXT NOT NULL, kinds TEXT NOT NULL, known TEXT NOT NULL, since TEXT NOT NULL);
`);

// Columns that came later than the first version.
const requestColumns = new Set((db.prepare('PRAGMA table_info(requests)').all() as { name: string }[]).map((c) => c.name));
for (const column of ['check_days', 'remind_at']) if (!requestColumns.has(column)) db.exec(`ALTER TABLE requests ADD COLUMN ${column} INTEGER`);
if (!requestColumns.has('notified')) db.exec('ALTER TABLE requests ADD COLUMN notified TEXT');

// WAL side files appear on the first write (above), so tighten them now that they exist.
for (const file of [`${dbFile}-wal`, `${dbFile}-shm`]) {
  try { chmodSync(file, 0o600); } catch { /* unsupported or absent */ }
}

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function cacheGet<T>(key: string, allowStale = false): T | undefined {
  const row = db.prepare('SELECT value, expires_at FROM cache WHERE key = ?').get(key) as { value: string; expires_at: number } | undefined;
  if (!row || (!allowStale && row.expires_at < Date.now())) return undefined;
  return JSON.parse(row.value) as T;
}

export function cacheSet(key: string, value: unknown, ttlMs: number): void {
  db.prepare('INSERT OR REPLACE INTO cache (key, value, expires_at) VALUES (?, ?, ?)').run(key, JSON.stringify(value), Date.now() + ttlMs);
}

export function cacheClear(prefix = ''): void {
  db.prepare('DELETE FROM cache WHERE substr(key, 1, ?) = ?').run(prefix.length, prefix);
}

/** Marks entries as old. They still serve as a fallback. */
export function cacheExpire(prefix: string): void {
  const now = Date.now() - 1;
  db.prepare('UPDATE cache SET expires_at = ? WHERE substr(key, 1, ?) = ? AND expires_at > ?').run(now, prefix.length, prefix, now);
}

/** Drops entries that expired over a week ago; recent ones stay as a fallback while a service is down. */
export function cachePrune(): void {
  db.prepare('DELETE FROM cache WHERE expires_at < ?').run(Date.now() - 7 * 864e5);
}
