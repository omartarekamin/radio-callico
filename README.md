# Radio Callico

A live radio web player with real-time track metadata, thumbs up/down ratings, and a recently-played history — built with Node.js, Express, SQLite, and TypeScript.

## Features

- Streams live HLS audio via [hls.js](https://github.com/video-dev/hls.js/)
- Polls server-side for current track metadata every 8 seconds (ID3v2 tags extracted from `.ts` audio segments)
- Anonymous user identity via `HttpOnly` UUID cookie (no login required)
- Thumbs up / thumbs down ratings stored in SQLite; same button toggles the vote off
- Shows 5 most-recently-played tracks

## Tech stack

| Layer | Technology |
|-------|-----------|
| Server | Node.js, Express 5, `node --watch` (dev) |
| Database | SQLite via `better-sqlite3` (WAL mode) |
| Client | TypeScript → esbuild → single bundle |
| Streaming | hls.js (browser), CloudFront HLS (server) |

## Getting started

### Prerequisites

- Node.js 20+
- npm

### Install

```bash
git clone https://github.com/omartarekamin/radio-callico.git
cd radio-callico
npm install
```

### Run in development

```bash
npm run dev
```

Builds the client once, then watches both client TypeScript and server files in parallel. Server auto-restarts on changes. Open [http://localhost:3000](http://localhost:3000).

### Run in production

```bash
npm start
```

### Type-check only (no emit)

```bash
npm run typecheck
```

## Project structure

```
src/
  server.js            # Express app, cookie middleware, static files
  db.js                # SQLite setup (opens data/app.db, creates tables)
  routes/
    metadata.js        # Server-side HLS polling loop + ID3 extraction
    ratings.js         # POST /api/ratings — vote insert/update/delete
  client/
    player.ts          # Browser entry point (hls.js + UI + polling)
    id3.ts             # Unused — ID3 parsing moved to server
public/
  index.html
  css/style.css
  js/player.js         # Compiled output (do not edit directly)
data/
  app.db               # SQLite database (created at runtime)
```

## API

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/metadata` | Current track, ratings, 5 recent tracks, and the caller's vote |
| `POST` | `/api/ratings` | Body: `{ title, artist, rating: 1\|-1 }`. Idempotent toggle. |
| `GET` | `/api/health` | Liveness check |

## Notes

- The database file (`data/app.db`) is created automatically on first run — no migrations needed.
- In-memory state (current track, recent tracks) resets on server restart.
- After editing any file under `src/client/`, run `npm run build:client` (or keep `npm run dev` running) — the browser loads the compiled `public/js/player.js`.
