const Database = require('better-sqlite3');
const path     = require('path');
const fs       = require('fs');

const DEFAULT_PATH = path.join(__dirname, '..', '..', 'data', 'app.db');

// Convert pg-style $1,$2,... placeholders to SQLite positional ?
function toSqlite(text) {
  return text.replace(/\$\d+/g, '?');
}

class SqliteAdapter {
  constructor(dbPath) {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this._db = new Database(dbPath);
    this._db.pragma('journal_mode = WAL');
    this._db.pragma('foreign_keys = ON');
  }

  // Unified async interface matching pg Pool.query(text, params)
  async query(text, params = []) {
    const sql = toSqlite(text);
    if (/^\s*(CREATE|DROP|ALTER)\b/i.test(text)) {
      this._db.exec(sql);
      return { rows: [] };
    }
    if (/^\s*(SELECT|WITH)\b/i.test(text)) {
      return { rows: this._db.prepare(sql).all(...params) };
    }
    this._db.prepare(sql).run(...params);
    return { rows: [] };
  }

  close() { this._db.close(); }
}

async function initDb(adapter = pool) {
  await adapter.query(`
    CREATE TABLE IF NOT EXISTS ratings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      track_title  TEXT    NOT NULL,
      track_artist TEXT    NOT NULL DEFAULT '',
      user_id      TEXT    NOT NULL,
      rating       INTEGER NOT NULL CHECK (rating IN (1, -1)),
      rated_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE (track_title, track_artist, user_id)
    )
  `);
}

function createAdapter(dbPath = DEFAULT_PATH) {
  return new SqliteAdapter(dbPath);
}

const pool = createAdapter();

module.exports = { pool, initDb, createAdapter };
