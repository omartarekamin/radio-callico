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
| Container | Docker (multi-stage), Docker Swarm (prod) |

---

## Running locally (no Docker)

### Prerequisites

- Node.js 20+
- npm

### Install

```bash
git clone https://github.com/omartarekamin/radio-callico.git
cd radio-callico
npm install
```

### Development

```bash
npm run dev
```

Builds the client once, then watches both client TypeScript and server files in parallel. Server auto-restarts on changes. Open [http://localhost:3000](http://localhost:3000).

### Production

```bash
npm start
```

### Type-check only (no emit)

```bash
npm run typecheck
```

---

## Running with Docker

The project ships a multi-stage `Dockerfile` with two final targets — `dev` (hot-reload) and `prod` (minimal runtime) — plus three Compose/Stack files.

### Development (hot-reload)

```bash
docker compose up --build
```

Source files under `src/` and `public/` are bind-mounted from the host, so edits are reflected immediately without rebuilding the image:

- **Server** — `node --watch` restarts on any change under `src/`
- **Client** — esbuild `--watch` recompiles `player.ts` on every save

The `node_modules` volume keeps Linux-compiled native binaries (including `better-sqlite3`) separate from the host's Windows copy.

Open [http://localhost:3000](http://localhost:3000).

### Local production smoke-test

Build and run the slim production image locally before deploying:

```bash
docker compose -f docker-compose.prod.yml up --build
```

### Production — Docker Swarm

```bash
# One-time swarm initialisation (skip if already a swarm manager)
docker swarm init

# Build the production image
docker build --target prod -t radio-station:latest .

# Deploy (or re-deploy after a rebuild)
docker stack deploy -c docker-stack.yml radio-station
```

Useful Swarm commands:

```bash
docker stack ps   radio-station        # task status
docker service logs radio-station_app  # live logs
docker stack rm   radio-station        # tear down (data volume is preserved)
```

To use a private registry, set `REGISTRY` and `TAG` before deploying:

```bash
export REGISTRY=registry.example.com/
export TAG=1.2.3
docker build --target prod -t ${REGISTRY}radio-station:${TAG} .
docker push ${REGISTRY}radio-station:${TAG}
docker stack deploy -c docker-stack.yml radio-station
```

### Docker design notes

- **Single replica** — SQLite does not support concurrent writers; enforced via `replicas: 1` in the stack file.
- **`stop-first` update order** — ensures the running container releases the SQLite file lock before the new one starts.
- **Persistent `data` volume** — the database survives container restarts and image updates. `docker stack rm` does _not_ delete the volume.
- **Health check** — the production image polls `GET /api/health` every 30 s; Swarm will restart the task if it fails three times.

---

## Tests

The project has two test suites that can be run together or individually.

### Run all tests

```bash
npm test
```

### Server tests (Node built-in test runner)

Integration tests for the ratings API using an in-memory SQLite database and `supertest`. No external dependencies need to be running.

```bash
npm run test:server
```

Covers: input validation, first-time vote, idempotent toggle (same button removes vote), vote switching, and per-user isolation.

### Client tests (Vitest + jsdom)

Unit tests for the browser-side TypeScript (`src/client/player.ts`) running in a simulated DOM environment.

```bash
npm run test:client
```

Covers: `escapeHtml` XSS sanitisation, `RadioPlayer` UI state transitions (now-playing card, rating buttons, recent-track list rendering).

---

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
tests/
  ratings.test.js      # Server integration tests (node:test + supertest)
  client/
    player.test.ts     # Client unit tests (Vitest + jsdom)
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
