const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });

async function initDb(p = pool) {
  await p.query(`
    CREATE TABLE IF NOT EXISTS ratings (
      id           SERIAL      PRIMARY KEY,
      track_title  TEXT        NOT NULL,
      track_artist TEXT        NOT NULL DEFAULT '',
      user_id      TEXT        NOT NULL,
      rating       INTEGER     NOT NULL CHECK (rating IN (1, -1)),
      rated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (track_title, track_artist, user_id)
    )
  `);
}

function createPool(connectionString) {
  return new Pool({ connectionString, max: 5 });
}

module.exports = { pool, initDb, createPool };
