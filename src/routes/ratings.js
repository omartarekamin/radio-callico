const express = require('express');

function createRouter(db) {
  const getRatingCounts = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN rating =  1 THEN 1 ELSE 0 END), 0) AS up,
      COALESCE(SUM(CASE WHEN rating = -1 THEN 1 ELSE 0 END), 0) AS down
    FROM ratings
    WHERE track_title = ? AND track_artist = ?
  `);

  const getUserVote = db.prepare(
    'SELECT rating FROM ratings WHERE track_title = ? AND track_artist = ? AND user_id = ?'
  );

  const insertRating = db.prepare(
    'INSERT INTO ratings (track_title, track_artist, user_id, rating) VALUES (?, ?, ?, ?)'
  );

  const updateRating = db.prepare(
    "UPDATE ratings SET rating = ?, rated_at = datetime('now') WHERE track_title = ? AND track_artist = ? AND user_id = ?"
  );

  const deleteRating = db.prepare(
    'DELETE FROM ratings WHERE track_title = ? AND track_artist = ? AND user_id = ?'
  );

  const router = express.Router();

  // POST /api/ratings  { title, artist, rating: 1 | -1 }
  router.post('/', (req, res) => {
    const userId = req.cookies?.uid;
    if (!userId) return res.status(400).json({ error: 'missing user id' });

    const { title, artist = '', rating } = req.body;
    if (!title)                          return res.status(400).json({ error: 'title required' });
    if (rating !== 1 && rating !== -1)   return res.status(400).json({ error: 'rating must be 1 or -1' });

    const existing = getUserVote.get(title, artist, userId);

    if (existing) {
      if (existing.rating === rating) {
        // Clicking the same button again removes the vote
        deleteRating.run(title, artist, userId);
      } else {
        // Switch from up to down or vice versa
        updateRating.run(rating, title, artist, userId);
      }
    } else {
      insertRating.run(title, artist, userId, rating);
    }

    const counts   = getRatingCounts.get(title, artist);
    const userVote = getUserVote.get(title, artist, userId);

    res.json({
      up:       counts.up,
      down:     counts.down,
      userVote: userVote?.rating ?? null,
    });
  });

  return { router, getRatingCounts, getUserVote };
}

// Production singleton — keeps existing import contracts intact
const db = require('../db');
const { router, getRatingCounts, getUserVote } = createRouter(db);

module.exports = { router, getRatingCounts, getUserVote, createRouter };
