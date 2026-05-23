# Radio Callico

A live radio web player with real-time track metadata, thumbs up/down ratings, and a recently-played history — built with Node.js, Express, and TypeScript.

## Features

- Streams live HLS audio via [hls.js](https://github.com/video-dev/hls.js/)
- Polls server-side for current track metadata every 8 seconds (ID3v2 tags extracted from `.ts` audio segments)
- Anonymous user identity via `HttpOnly` UUID cookie (no login required)
- Thumbs up / thumbs down ratings stored in the database; same button toggles the vote off
- Shows 5 most-recently-played tracks

## Tech stack

| Layer | Technology |
|-------|-----------|
| Server | Node.js, Express 5, `node --watch` (dev) |
| Database | **SQLite** (development) / **PostgreSQL 16** (production) |
| Web server | nginx 1.27 (production — static files + API proxy) |
| Client | TypeScript → esbuild → single bundle |
| Streaming | hls.js (browser), CloudFront HLS (server) |
| Container | Docker (multi-stage), Docker Swarm (prod) |

---

## Database strategy

| Environment | Driver | Why |
|-------------|--------|-----|
| Development | `better-sqlite3` (SQLite) | Zero config — no separate process, data lives in `data/app.db` |
| Production | `pg` (PostgreSQL) | Concurrent connections, enables multiple app replicas |

The adapter is selected automatically: when `DATABASE_URL` is set the app uses PostgreSQL; otherwise it falls back to SQLite. All SQL uses ANSI-compatible syntax (`$1`/`$2` placeholders, `CAST(... AS INTEGER)`, `CURRENT_TIMESTAMP`) so the same queries run on both databases.

---

## Running locally (no Docker)

### Prerequisites

- Node.js 20+
- npm

No database setup required — SQLite is used by default.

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

### Production (local, with PostgreSQL)

```bash
export DATABASE_URL=postgresql://user:pass@localhost:5432/radio
npm start
```

### Type-check only (no emit)

```bash
npm run typecheck
```

---

## Running with Docker

The project ships a multi-stage `Dockerfile` with three final targets:

| Target | Purpose |
|--------|---------|
| `dev` | Hot-reload development server; SQLite, no external database |
| `prod` | Minimal API-only Node.js runtime; reads `DATABASE_URL` for PostgreSQL |
| `nginx-prod` | nginx image — serves `public/` and proxies `/api/*` to the app |

### Development (hot-reload, SQLite)

```bash
docker compose up --build
```

A single `app` service starts. SQLite data is persisted in the `data` Docker volume.

Open [http://localhost:3000](http://localhost:3000).

### Local production smoke-test

Build and run the full three-service production stack (app + nginx + PostgreSQL):

```bash
POSTGRES_PASSWORD=secret docker compose -f docker-compose.prod.yml up --build
```

Open [http://localhost:80](http://localhost:80). nginx serves static files directly and proxies `/api/*` to the Node.js app.

### Production — Docker Swarm

```bash
# One-time swarm initialisation (skip if already a swarm manager)
docker swarm init

# Set a strong database password
export POSTGRES_PASSWORD=<strong-password>

# Build both production images
docker build --target prod       -t radio-station-app:latest   .
docker build --target nginx-prod -t radio-station-nginx:latest .

# Deploy (or re-deploy after a rebuild)
docker stack deploy -c docker-stack.yml radio-station
```

Useful Swarm commands:

```bash
docker stack ps    radio-station            # task status
docker service logs radio-station_app       # live app logs
docker service logs radio-station_nginx     # live nginx logs
docker stack rm    radio-station            # tear down (data volume preserved)
```

To use a private registry, set `REGISTRY` and `TAG` before building and deploying:

```bash
export REGISTRY=registry.example.com/
export TAG=1.2.3
docker build --target prod       -t ${REGISTRY}radio-station-app:${TAG}   .
docker build --target nginx-prod -t ${REGISTRY}radio-station-nginx:${TAG} .
docker push ${REGISTRY}radio-station-app:${TAG}
docker push ${REGISTRY}radio-station-nginx:${TAG}
docker stack deploy -c docker-stack.yml radio-station
```

### Docker design notes

- **SQLite in dev** — no postgres service in `docker-compose.yml`; the SQLite file is stored in the `data` named volume.
- **PostgreSQL in prod** — the `db` service is pinned to the Swarm manager node to ensure it always mounts the same `pgdata` volume.
- **nginx frontend** — serves pre-built static assets from its own image; proxies `/api/*` to the Node.js app over the internal Docker network.
- **Multi-replica app** — PostgreSQL supports concurrent connections, so the app service runs 2 replicas with rolling-update deploys (zero downtime).
- **Lean prod image** — `better-sqlite3` is a `devDependency` and is never installed in the production image; `npm ci --omit=dev` brings in only `pg` and the Express stack.
- **Health check** — the app image polls `GET /api/health` every 30 s (includes a live DB probe); Swarm restarts the task if it fails three times.
- **Persistent volumes** — both the SQLite `data` volume (dev) and the PostgreSQL `pgdata` volume (prod) survive `docker compose down` / `docker stack rm`.

---

## Tests

```bash
npm test                # server tests + client tests
npm run test:server
npm run test:client
make test               # same via Makefile
```

### Server tests (Node built-in test runner)

Integration tests for the ratings API using an **in-memory SQLite database** and `supertest`. No external services required — each test gets a fresh isolated database.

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

## Security scanning

Dependency vulnerabilities are checked with `npm audit` at the **moderate** severity threshold — the command exits non-zero if any moderate-or-higher vulnerability is found.

```bash
npm run security    # npm audit --audit-level=moderate
make security       # same via Makefile
```

Run this before every release, or rely on the CI job (see below) to catch regressions automatically.

---

## CI / GitHub Actions

Three workflows run in `.github/workflows/`:

| Workflow | Trigger | What it does |
|----------|---------|--------------|
| `ci.yml` | Push / PR to `main` | Runs type-check, unit tests, and security scan (two parallel jobs) |
| `claude-code-review.yml` | PR opened / updated | AI-assisted code review via Claude |
| `claude.yml` | `@claude` mention in issue or PR | On-demand Claude Code tasks |

### CI jobs (`ci.yml`)

**Unit Tests job** — installs deps, runs `npm run typecheck`, then `npm test` (server + client).

**Security Scan job** — installs deps, runs `npm run security`. The job fails and blocks merge if any moderate+ vulnerability is found in the dependency tree.

Both jobs run on `ubuntu-latest` with Node.js 22 and share no state, so they execute in parallel.

---

## Makefile

Convenience targets that wrap the npm scripts (requires `make`):

| Target | Equivalent |
|--------|-----------|
| `make test` | `npm test` |
| `make security` | `npm run security` |
| `make build` | `npm run build:client` |
| `make dev` | `npm run dev` |

---

## Project structure

```
src/
  server.js            # Express app, cookie middleware, static files
  db.js                # Adapter selector: SQLite (dev) or PostgreSQL (prod)
  db/
    sqlite.js          # SQLite adapter — wraps better-sqlite3 in async interface
    pg.js              # PostgreSQL adapter — thin wrapper over pg.Pool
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
nginx/
  nginx.conf           # nginx config: static files + /api/ proxy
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
| `GET` | `/api/health` | Liveness check (includes a DB connectivity probe) |

## Notes

- Tables are created automatically on first server startup via `initDb()` — no migration runner needed.
- In-memory state (current track, recent tracks) resets on server restart.
- After editing any file under `src/client/`, run `npm run build:client` (or keep `npm run dev` running) — the browser loads the compiled `public/js/player.js`.
- Set `POSTGRES_PASSWORD` before deploying to Swarm; the default (`changeme`) is not suitable for production.
