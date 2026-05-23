const express = require('express');

function createRouter(pool) {
  async function getRatingCounts(title, artist) {
    const { rows } = await pool.query(
      `SELECT
         CAST(COALESCE(SUM(CASE WHEN rating =  1 THEN 1 ELSE 0 END), 0) AS INTEGER) AS up,
         CAST(COALESCE(SUM(CASE WHEN rating = -1 THEN 1 ELSE 0 END), 0) AS INTEGER) AS down
       FROM ratings
       WHERE track_title = $1 AND track_artist = $2`,
      [title, artist]
    );
    return rows[0];
  }

  async function getUserVote(title, artist, userId) {
    const { rows } = await pool.query(
      'SELECT rating FROM ratings WHERE track_title = $1 AND track_artist = $2 AND user_id = $3',
      [title, artist, userId]
    );
    return rows[0] ?? null;
  }

  const router = express.Router();

  // POST /api/ratings  { title, artist, rating: 1 | -1 }
  router.post('/', async (req, res) => {
    const userId = req.cookies?.uid;
    if (!userId) return res.status(400).json({ error: 'missing user id' });

    const { title, artist = '', rating } = req.body;
    if (!title)                          return res.status(400).json({ error: 'title required' });
    if (rating !== 1 && rating !== -1)   return res.status(400).json({ error: 'rating must be 1 or -1' });

    const existing = await getUserVote(title, artist, userId);

    if (existing) {
      if (existing.rating === rating) {
        await pool.query(
          'DELETE FROM ratings WHERE track_title = $1 AND track_artist = $2 AND user_id = $3',
          [title, artist, userId]
        );
      } else {
        await pool.query(
          'UPDATE ratings SET rating = $1, rated_at = CURRENT_TIMESTAMP WHERE track_title = $2 AND track_artist = $3 AND user_id = $4',
          [rating, title, artist, userId]
        );
      }
    } else {
      await pool.query(
        'INSERT INTO ratings (track_title, track_artist, user_id, rating) VALUES ($1, $2, $3, $4)',
        [title, artist, userId, rating]
      );
    }

    const counts = await getRatingCounts(title, artist);
    const vote   = await getUserVote(title, artist, userId);

    res.json({ up: counts.up, down: counts.down, userVote: vote?.rating ?? null });
  });

  return { router, getRatingCounts, getUserVote };
}

// Production singleton — keeps existing import contracts intact
const { pool } = require('../db');
const { router, getRatingCounts, getUserVote } = createRouter(pool);

module.exports = { router, getRatingCounts, getUserVote, createRouter };
