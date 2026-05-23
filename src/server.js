const express      = require('express');
const path         = require('path');
const crypto       = require('crypto');
const cookieParser = require('cookie-parser');
const { pool, initDb } = require('./db');

const app  = express();
const PORT = process.env.PORT || 3000;

app.use(cookieParser());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// Assign a persistent anonymous user ID on first visit
const COOKIE_MAX_AGE = 365 * 24 * 60 * 60 * 1000; // 1 year
app.use((req, res, next) => {
  if (!req.cookies.uid) {
    const uid = crypto.randomUUID();
    res.cookie('uid', uid, { httpOnly: true, sameSite: 'strict', maxAge: COOKIE_MAX_AGE });
    req.cookies.uid = uid;
  }
  next();
});

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  } catch (err) {
    res.status(503).json({ status: 'error', detail: err.message });
  }
});

const { router: metadataRouter, startPolling } = require('./routes/metadata');
const { router: ratingsRouter }                = require('./routes/ratings');

app.use('/api/metadata', metadataRouter);
app.use('/api/ratings',  ratingsRouter);

initDb()
  .then(() => {
    startPolling();
    app.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
  })
  .catch(err => {
    console.error('Database initialization failed:', err);
    process.exit(1);
  });
