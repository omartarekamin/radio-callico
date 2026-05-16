const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, '..', 'data', 'app.db');

// Ensure data directory exists
const fs = require('fs');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);

// Enable WAL mode for better concurrent read performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS migrations (
    id     INTEGER PRIMARY KEY,
    name   TEXT NOT NULL UNIQUE,
    run_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS ratings (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    track_title  TEXT    NOT NULL,
    track_artist TEXT    NOT NULL DEFAULT '',
    user_id      TEXT    NOT NULL,
    rating       INTEGER NOT NULL CHECK (rating IN (1, -1)),
    rated_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE (track_title, track_artist, user_id)
  );
`);

module.exports = db;
