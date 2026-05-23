// Use PostgreSQL when DATABASE_URL is set (production), SQLite otherwise (development).
module.exports = process.env.DATABASE_URL
  ? require('./db/pg')
  : require('./db/sqlite');
