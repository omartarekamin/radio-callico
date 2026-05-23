# Radio Callico

**Generated entirely by [Claude Code](https://claude.ai/code)**

A production-grade live radio web player that streams HLS audio, displays real-time track metadata, and lets anonymous users rate tracks — all without requiring a login. Built end-to-end from binary stream parsing to Docker Swarm orchestration.

> **What makes this interesting:** The HLS stream carries no track info in its playlist tags. Metadata lives as raw ID3v2 frames inside `.ts` audio segments. This app reverse-engineers those binary frames server-side in real time — something hls.js can't do for this stream configuration.

---

## Architecture

```
Browser                            Node.js / Express (port 3000)
─────────────────────────          ─────────────────────────────────
hls.js → CloudFront HLS stream     GET /api/metadata  (polls every 8 s)
player.ts polls /api/metadata      POST /api/ratings
                                   GET /api/health

                              ↑
                         nginx 1.27
                   (static files + /api/* proxy)
                              ↑
                      PostgreSQL 16 (prod)
                      SQLite       (dev)
```

The server runs a background loop every 8 seconds: it fetches the AAC child playlist, detects segment changes, downloads the new segment (~170 KB), scans raw bytes for a valid ID3v2 header (`49 44 33`), and extracts `TIT2` / `TPE1` text frames. When the track genuinely changes, the old one is pushed to a 5-item history ring. No third-party metadata API — the ground truth is the stream itself.

---

## Tech Stack

| Layer       | Technology                                                                    |
| ----------- | ----------------------------------------------------------------------------- |
| Server      | Node.js 22, Express 5, `node --watch`                                         |
| Database    | **SQLite** (dev) / **PostgreSQL 16** (prod) — auto-selected by `DATABASE_URL` |
| Web server  | nginx 1.27 — static files + `/api/*` reverse proxy                            |
| Client      | TypeScript → esbuild → single browser bundle                                  |
| Streaming   | hls.js (browser-side HLS) + CloudFront CDN                                    |
| Containers  | Docker multi-stage build, Docker Swarm (prod)                                 |
| CI          | GitHub Actions — parallel test + security scan jobs                           |
| Code review | Claude Code AI review on every PR                                             |

---

## Engineering Highlights

**Dual-database adapter pattern** — `src/db.js` selects the driver at startup: `better-sqlite3` for local development (zero config, no process), `pg` for production (concurrent connections, horizontal scaling). All SQL uses ANSI-compatible syntax so the same queries run on both. The prod image never installs `better-sqlite3` (`npm ci --omit=dev`).

**Zero-downtime Swarm deploys** — `docker-stack.yml` runs 2 app replicas behind a rolling-update policy. Swarm kills one, waits for the replacement to pass the health check, then updates the next. Rollback triggers automatically on failure.

**HttpOnly UUID cookies for anonymous identity** — users get a persistent `uid` cookie on first request, minted server-side with `crypto.randomUUID()`. The cookie is invisible to client JS. Votes are returned in API responses keyed to the cookie, so users see their own ratings without any account system.

**Idempotent vote API** — `POST /api/ratings` uses a `UNIQUE (track_title, track_artist, user_id)` constraint as the authoritative deduplication layer. The application logic then handles three cases: insert (first vote), delete (same button pressed again), or update (switching sides). The client never needs to track optimistic state.

**Lean production image** — a multi-stage `Dockerfile` produces a minimal runtime layer. Native addons (`better-sqlite3`) never enter the prod image. The nginx image is a separate target that bakes in the compiled static assets — no volumes needed for static files in production.

**XSS sanitisation in the client** — `escapeHtml()` sanitises all track metadata before it touches `innerHTML`. Covered by Vitest unit tests running in a simulated DOM.

---

## Getting Started

### Prerequisites

- Node.js 20+, npm
- Docker (optional, for containerised runs)

### Run locally (no Docker)

```bash
git clone https://github.com/omartarekamin/radio-callico.git
cd radio-callico
npm install
npm run dev        # builds client, then watches both server and client
```

Open [http://localhost:3000](http://localhost:3000). SQLite is used automatically — no database setup required.

### Run with Docker (hot-reload dev)

```bash
docker compose up --build
```

Single service, SQLite, data persisted in the `data` Docker volume.

### Production smoke-test (nginx + PostgreSQL)

```bash
POSTGRES_PASSWORD=secret docker compose -f docker-compose.prod.yml up --build
```

Open [http://localhost:80](http://localhost:80). nginx serves static assets and proxies `/api/*` to the Node.js container.

### Production — Docker Swarm

```bash
docker swarm init

export POSTGRES_PASSWORD=<strong-password>

docker build --target prod       -t radio-station-app:latest   .
docker build --target nginx-prod -t radio-station-nginx:latest .

docker stack deploy -c docker-stack.yml radio-station
```

```bash
docker stack ps    radio-station          # task status
docker service logs radio-station_app    # live app logs
docker stack rm    radio-station         # tear down (data volume preserved)
```

---

## Tests

```bash
npm test               # server + client tests
npm run test:server    # integration tests (Node built-in test runner + supertest)
npm run test:client    # unit tests (Vitest + jsdom)
```

**Server integration tests** hit the ratings API through the full Express stack using an in-memory SQLite database. Each test gets a fresh isolated database. Covers: input validation, first-time vote, idempotent toggle, vote switching, and per-user isolation.

**Client unit tests** run in a simulated DOM via Vitest + jsdom. Covers: XSS sanitisation in `escapeHtml`, `RadioPlayer` UI state transitions (now-playing card, rating buttons, recent-track list rendering).

---

## Security

```bash
npm run security       # npm audit --audit-level=moderate
```

Exits non-zero on any moderate-or-higher vulnerability. Runs automatically in CI on every push and PR.

---

## CI / GitHub Actions

| Workflow                 | Trigger                          | What it does                                              |
| ------------------------ | -------------------------------- | --------------------------------------------------------- |
| `ci.yml`                 | Push / PR to `main`              | Type-check, unit tests, and security scan — parallel jobs |
| `claude-code-review.yml` | PR opened / updated              | AI code review via Claude                                 |
| `claude.yml`             | `@claude` mention in issue or PR | On-demand Claude Code tasks                               |

The test and security jobs share no state and run in parallel on `ubuntu-latest` with Node.js 22.

---

## API

| Method | Path            | Description                                                                        |
| ------ | --------------- | ---------------------------------------------------------------------------------- |
| `GET`  | `/api/metadata` | Current track, ratings, 5 recent tracks, and the caller's vote (from `uid` cookie) |
| `POST` | `/api/ratings`  | `{ title, artist, rating: 1\|-1 }` — idempotent toggle                             |
| `GET`  | `/api/health`   | Liveness check with live DB connectivity probe                                     |

---

## Project Structure

```
src/
  server.js          # Express app, cookie middleware, static files
  db.js              # Adapter selector: SQLite (dev) or PostgreSQL (prod)
  db/
    sqlite.js        # better-sqlite3 wrapped in async interface
    pg.js            # thin wrapper over pg.Pool
  routes/
    metadata.js      # HLS polling loop + ID3v2 binary extraction
    ratings.js       # POST /api/ratings — insert / update / delete logic
  client/
    player.ts        # Browser entry point (hls.js + UI + polling)
public/
  index.html
  css/style.css
  js/player.js       # Compiled output — do not edit directly
nginx/
  nginx.conf         # Static files + /api/ proxy config
tests/
  ratings.test.js    # Server integration tests
  client/
    player.test.ts   # Client unit tests
.github/workflows/
  ci.yml
  claude-code-review.yml
  claude.yml
Dockerfile
docker-compose.yml       # Dev stack
docker-compose.prod.yml  # Local prod smoke-test
docker-stack.yml         # Docker Swarm production stack
Makefile
```

---

## Makefile

| Target          | Equivalent             |
| --------------- | ---------------------- |
| `make test`     | `npm test`             |
| `make security` | `npm run security`     |
| `make build`    | `npm run build:client` |
| `make dev`      | `npm run dev`          |

---

## Notes

- Tables are created on first startup via `initDb()` — no migration runner.
- In-memory state (current track, recent tracks) resets on server restart.
- After editing files under `src/client/`, run `npm run build:client` — the browser loads the compiled `public/js/player.js`.
- Set `POSTGRES_PASSWORD` before Swarm deployment; the default (`changeme`) is not production-safe.
