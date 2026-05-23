# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev          # build client once, then watch both client TS and server in parallel
npm run build:client # compile src/client/player.ts → public/js/player.js (esbuild, bundled)
npm run typecheck    # tsc --noEmit (type-check only, esbuild does not type-check)
npm start            # production: build client then start server
npm test             # run server + client tests
npm run test:server  # integration tests (Node built-in test runner + supertest, in-memory SQLite)
npm run test:client  # unit tests (Vitest + jsdom)
npm run security     # npm audit --audit-level=moderate
```

**Always run `npm run build:client` (or keep `npm run dev` running) after editing any file under `src/client/`. The compiled `public/js/player.js` is what the browser loads — editing the TypeScript source has no effect until it is compiled.**

The server auto-restarts on changes to server-side files via `node --watch`.

## Architecture

### Two-process boundary

The project is split into a Node.js/Express server (`src/`) and a browser client (`src/client/`). They share no runtime — communication is HTTP only.

```
Browser                          Express server (port 3000)
──────────────────────           ──────────────────────────────────
hls.js  →  CloudFront HLS        GET /api/metadata   (polls every 8s)
player.ts polls /api/metadata    POST /api/ratings
           every 8s              GET /api/health
```

### Metadata pipeline

The HLS stream (`live.m3u8`) does **not** embed track info in `EXTINF` tags. Track metadata lives as ID3v2 frames near the end of each `.ts` audio segment. The browser-side `hls.js` event `FRAG_PARSING_METADATA` does **not** fire for this stream because the TS program map does not declare a timed-metadata PID.

Instead, `src/routes/metadata.js` runs a server-side polling loop:
1. Every 8 seconds, fetch `aac_hifi.m3u8` (the AAC child playlist).
2. If the last segment filename changed, download that segment (~170 KB).
3. Scan the raw bytes for a valid ID3v2 header (magic `49 44 33`, version byte 2–4).
4. Extract `TIT2` (title) and `TPE1` (artist) text frames.
5. Normalize both to trimmed strings before comparing — `info.artist` is `undefined` when `TPE1` is absent, which must not be compared directly against the stored `''`.
6. On genuine change: push old track to `recentTracks` (capped at 5), update `currentTrack`.

State (`currentTrack`, `recentTracks`, `lastSegment`) is **in-memory only** — it resets on server restart.

### User identity & ratings

Anonymous users are identified by a `uid` cookie (UUID, `HttpOnly`, `SameSite=strict`, 1-year TTL) minted in `src/server.js` middleware on first request. The cookie is invisible to client JS; the user's vote is returned in API responses instead.

Ratings are stored in the database. The `UNIQUE (track_title, track_artist, user_id)` constraint is the authoritative deduplication — the application layer then handles insert/update/delete semantics (same button = remove vote, opposite button = switch vote).

### Database

`src/db.js` selects the adapter at startup: when `DATABASE_URL` is set it uses `pg` (PostgreSQL); otherwise it uses `better-sqlite3` (SQLite, dev only). All SQL uses ANSI-compatible syntax (`$1`/`$2` placeholders, `CAST(... AS INTEGER)`, `CURRENT_TIMESTAMP`) so queries run unchanged on both backends.

Each adapter exposes `initDb()`, which creates all tables via `CREATE TABLE IF NOT EXISTS` — there is no migration runner. Add new tables to the `initDb()` call in the relevant adapter file (`src/db/sqlite.js` or `src/db/pg.js`).

Tables: `ratings`. (`migrations` table is an unused placeholder.)

### Client TypeScript

`src/client/player.ts` is the single entry point. esbuild bundles it with `hls.js` into `public/js/player.js`. `src/client/id3.ts` exists but is no longer imported — ID3 parsing moved to the server. `tsconfig.json` covers only `src/client/**` (DOM lib, strict mode).

### Static assets

`public/` is served as static files by Express. All CSS is in `public/css/style.css` (no preprocessor). The HTML is a single page (`public/index.html`).

## API reference

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/metadata` | Current track + ratings + 5 recent tracks. Reads `uid` cookie to include `userVote`. |
| `POST` | `/api/ratings` | Body: `{ title, artist, rating: 1\|-1 }`. Idempotent toggle: same vote removes it, opposite switches it. |
| `GET` | `/api/health` | Liveness check. |

## Key constants

| Location | Constant | Value |
|----------|----------|-------|
| `metadata.js` | `PLAYLIST_URL` | `aac_hifi.m3u8` child playlist (AAC, not FLAC) |
| `metadata.js` | `POLL_INTERVAL_MS` | `8000` ms |
| `player.ts` | `STREAM_URL` | `live.m3u8` master playlist |
| `player.ts` | `POLL_MS` | `8000` ms (client-side metadata poll) |
| `player.ts` | `MAX_RECENT` | `5` |
