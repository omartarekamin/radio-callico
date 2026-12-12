# Technical spec — how this project is built

A single-page live radio player: an Express server that reverse-engineers track metadata out of the
audio stream, and a TypeScript browser client that plays the stream and shows what is playing.
Anonymous users can vote on tracks.

This document explains the construction of the system — modules, data layer, markup and styling,
asset pipeline, security, tests, client and delivery — with every claim pointing at the file that
proves it. The signature subsystem gets its own area spec: `docs/specs/metadata-pipeline.md`.

Two diagrams of the runtime and of the metadata flow already exist in `ARCHITECTURE.md:3`.

---

## 1. Shape of the system

Two processes, no shared code at runtime, HTTP only:

```
browser bundle  ──HTTP──▶  Express :3000  ──SQL──▶  SQLite (dev) / PostgreSQL (prod)
(src/client)               (src/)
```

- The server is created in `src/server.js:7` and listens on `PORT`, defaulting to 3000
  (`src/server.js:8`, `src/server.js:44`).
- The browser loads one script, the compiled bundle, from the static root
  (`public/index.html:101`).
- In production a third component, nginx, serves the static files and proxies `/api/` to the app
  container (`nginx/nginx.conf:29-36`), so page and API requests reach the browser through port 80
  (`docker-stack.yml:60-61`). The audio stream is the exception: it is fetched directly from
  CloudFront by the browser (`src/client/player.ts:3`).
- The app container can run two replicas (`docker-stack.yml:37`), which is only safe because
  database state is in PostgreSQL and per-replica state is limited to the metadata cache
  (`src/routes/metadata.js:15-17`).

---

## 2. Modules

There is no framework, no dependency-injection container and no build step for the server. Every
server module is CommonJS (`package.json:22`) with an explicit `module.exports`.

| File | Responsibility | Key exports |
| --- | --- | --- |
| `src/server.js` | App wiring: middleware order, cookie minting, health check, router mounting, boot sequence | — (side-effecting entry point) |
| `src/db.js` | Picks the database adapter from the environment | re-exports `pool`, `initDb` |
| `src/db/sqlite.js` | Development adapter over SQLite, exposed through an async API | `pool`, `initDb`, `createAdapter` |
| `src/db/pg.js` | Production adapter over a PostgreSQL pool | `pool`, `initDb`, `createPool` |
| `src/routes/metadata.js` | Poll loop, ID3v2 parsing, in-memory state, `GET /api/metadata` | `router`, `startPolling` |
| `src/routes/ratings.js` | `POST /api/ratings`, count/vote queries, router factory | `router`, `getRatingCounts`, `getUserVote`, `createRouter` |
| `src/client/player.ts` | Whole browser client: hls.js wiring, polling, rendering, voting | `RadioPlayer`, `escapeHtml` |
| `src/client/id3.ts` | Orphaned browser-side ID3 parser from an earlier design | `parseID3` (unused) |
| `public/index.html`, `public/css/style.css` | The only page and all styling | — |
| `tests/ratings.test.js`, `tests/client/player.test.ts` | The two test suites | — |

Order matters in `src/server.js`: cookie parser and body parsers are registered before routes
(`src/server.js:10-12`), the static mount comes before the API routes
(`src/server.js:13`), routers are mounted at their prefixes (`src/server.js:38-39`), and only then
does the process start listening, after `initDb()` resolves (`src/server.js:41-45`).

The health endpoint is mounted inline rather than in a router and probes the database with
`SELECT 1`, returning 503 on failure (`src/server.js:26-33`). It is the container health check
(`Dockerfile:40-41`).

---

## 3. Data layer (the "ORM" equivalent)

There is **no ORM, no model layer and no migration runner**. The equivalent of an ORM is a
two-adapter interface that presents the same async `query(text, params) → { rows }` shape.

Selection is a single ternary at require time (`src/db.js:1-4`): `DATABASE_URL` set → PostgreSQL,
otherwise SQLite. Nothing else in the codebase branches on the backend.

**SQLite adapter** (`src/db/sqlite.js:12-35`):

- synchronous `better-sqlite3` wrapped in `async` methods so callers are identical to PostgreSQL
  (`src/db/sqlite.js:20-32`)
- `$1`-style placeholders are rewritten to `?` on the way in (`src/db/sqlite.js:8-10`), which is why
  every query in the app can be written in PostgreSQL syntax
- statement routing by first keyword: DDL through `exec`, `SELECT`/`WITH` through `.all()`,
  everything else through `.run()` (`src/db/sqlite.js:23-31`)
- WAL mode and foreign keys enabled at construction (`src/db/sqlite.js:17-18`)

**PostgreSQL adapter** (`src/db/pg.js:1-17`): a `pg.Pool` capped at 10 connections
(`src/db/pg.js:3`), plus `createPool()` for tests (`src/db/pg.js:19-21`).

**Schema.** `initDb()` runs `CREATE TABLE IF NOT EXISTS` on boot — that is the whole migration
strategy (`README.md:214`). The DDL exists **twice**, once per adapter, and the two copies differ
by dialect: `SERIAL`/`TIMESTAMPTZ`/`NOW()` versus `INTEGER AUTOINCREMENT`/`TEXT`/`datetime('now')`
(`src/db/pg.js:5-17` versus `src/db/sqlite.js:37-49`). Any schema change must be made in both
files, or the dev and prod schemas silently diverge.

The only table is `ratings`, denormalised on purpose: `track_title` + `track_artist` are stored as
text, not as a foreign key to a tracks table (`src/db/sqlite.js:39-47`). There is no tracks table
to join against.

**Deduplication.** `UNIQUE (track_title, track_artist, user_id)` is the authoritative constraint
(`src/db/sqlite.js:46`, `src/db/pg.js:14`). The application layer then reads the existing vote and
chooses insert / delete / update (`src/routes/ratings.js:35-54`), which is what makes the endpoint
an idempotent toggle rather than a stream of duplicates.

**Query style.** All SQL is ANSI-compatible: `$n` placeholders, `CAST(... AS INTEGER)`,
`COALESCE`, `CURRENT_TIMESTAMP` (`src/routes/ratings.js:5-11`, `src/routes/ratings.js:45`). Counts
are computed in SQL, not in JavaScript (`src/routes/ratings.js:4-14`).

**Testability split.** `createRouter(pool)` accepts a pool so tests can inject an in-memory
database (`src/routes/ratings.js:3`), while a module-level singleton wires the real pool for
`src/server.js` (`src/routes/ratings.js:66-69`). The metadata route does not have this seam: it imports
the rating helpers directly (`src/routes/metadata.js:4`), so it is not injectable.

---

## 4. Views and the "inheritance" equivalent

There is **no template engine, no view layer and no template inheritance**. Rendering is split into
a static document and imperative DOM updates:

- One page, served statically: `express.static` on `public/` (`src/server.js:13`), with the markup
  in `public/index.html`.
- One stylesheet, linked from the page head (`public/index.html:7`), living in
  `public/css/style.css`.
- No client-side router, no second page, no server-rendered HTML. Any change to the page structure
  is an edit to `public/index.html`.

Because there is no templating, **the contract between markup and script is the set of element
ids**. `RadioPlayer` resolves sixteen ids in field initialisers (`src/client/player.ts:28-49`). A
missing id becomes `null`: the constructor dereferences `audio` and `volume` immediately, so those
two fail at construction (`src/client/player.ts:57`), while the rest fail later — when a poll or a
vote renders. Any markup edit must preserve:
`audio`, `play-btn`, `volume`, `status-dot`, `status-text`, `visualizer`, `live-badge`, `np-card`,
`np-title`, `np-artist`, `rating-row`, `btn-up`, `btn-down`, `count-up`, `count-down`,
`recent-list` — all declared in `public/index.html:9-102`, mirrored in the test fixture
`tests/client/player.test.ts:8-27`.

Where a template language would express variants, this project uses **CSS state classes and data
attributes toggled from TypeScript**:

| State | Toggled at | Styled at |
| --- | --- | --- |
| playing / paused icon | `src/client/player.ts:107-113` | `public/css/style.css:137-147` |
| visualiser animation | `src/client/player.ts:122` | `public/css/style.css:101-112` |
| live badge visibility | `src/client/player.ts:123` | `public/css/style.css:80` |
| stream status colour | `src/client/player.ts:119` | `public/css/style.css:208-210` |
| card "has track" animation | `src/client/player.ts:148-150` | `public/css/style.css:260-296` |
| own-vote highlight | `src/client/player.ts:194-195` | `public/css/style.css:395-396` |

The closest thing to inheritance is the cascade: a single `:root` block of design tokens
(`public/css/style.css:3-15`) consumed by every rule, so visual changes go through those variables
instead of per-component values. There is no preprocessor and no CSS import chain — everything is in
one plain stylesheet, `public/css/style.css`.

---

## 5. Asset pipeline

One bundle, one entry point, esbuild:

- `npm run build:client` bundles `src/client/player.ts` with `hls.js` into minified browser code at
  `public/js/player.js` (`package.json:7`).
- `npm run watch:client` is the same command in watch mode (`package.json:8`).
- `npm run dev` builds once, then runs both watchers concurrently — client bundler and server under
  `node --watch` (`package.json:10`, `package.json:9`).
- `npm start` rebuilds before running the server (`package.json:11`).

The output is a **gitignored build artifact** (`.gitignore:5`). It is not checked in, it is not a
source file, and editing it is pointless: the next build overwrites it. A fresh clone serves a page
whose script 404s until the bundle is built (`public/index.html:101`).

`hls.js` is bundled rather than loaded from a CDN (`src/client/player.ts:1`), so there is no runtime
third-party script.

In containers the artifact is produced twice for two different consumers: the `builder` stage
compiles it (`Dockerfile:19-21`), the nginx image copies the resulting `public/` directory
(`Dockerfile:47`), and the app image ships **only** `src/` plus production dependencies
(`Dockerfile:34-36`) — it does not serve static files at all in production.

TypeScript is type-checked separately from the build: esbuild does not check types, so
`npm run typecheck` runs `tsc --noEmit` (`package.json:12`) over `src/client` only
(`tsconfig.json:11`). Server-side JavaScript is not type-checked.

---

## 6. Security model

- **Identity** is an anonymous `uid` cookie, minted on first request with `crypto.randomUUID()`
  (`src/server.js:19`), marked `HttpOnly` and `SameSite=strict` with a one-year lifetime
  (`src/server.js:20`). Client JavaScript cannot read it, and the client never tries to
  (`src/client/player.ts:130-136`).
- **Authorisation** is implicit: a vote is attributed to the cookie only
  (`src/routes/ratings.js:28`). The request body cannot name a user, so there is no impersonation
  surface in the API.
- **Validation** is explicit and cheap: missing user id, missing title, and a rating that is not
  exactly `1` or `-1` each produce a 400 (`src/routes/ratings.js:29-33`). `artist` defaults to
  `''` (`src/routes/ratings.js:31`). The database repeats the rating rule as a `CHECK` constraint
  (`src/db/sqlite.js:44`).
- **SQL injection** is prevented by parameter binding in every query, including the count
  aggregation (`src/routes/ratings.js:5-11`), in both adapters.
- **XSS**: all interpolation into `innerHTML` passes through `escapeHtml()`, which handles `& < > "`
  (`src/client/player.ts:22-24`, applied at `src/client/player.ts:158-165`). The now-playing card
  uses `textContent` (`src/client/player.ts:144-145`). This is covered by tests
  (`tests/client/player.test.ts:31-40`).
- **Dependencies** are gated by an audit that fails on moderate-or-higher findings
  (`package.json:16`), run in its own CI job (`.github/workflows/ci.yml:48-49`). Note: the committed
  lockfile currently fails this gate — `npm run security` exits non-zero on the dev toolchain
  (Vite/esbuild advisories). Do not treat a red security job as caused by your change without
  re-running it on a clean tree.
- **Not present, by design**: accounts, sessions, CSRF tokens (`SameSite=strict` is the mitigation),
  rate limiting, and any per-IP throttling. The app is read-mostly and anonymous; if you add a
  state-changing endpoint beyond voting, you need to add those protections yourself.

---

## 7. Tests

Two suites, two runners, one command:

| Command | Runner | Scope |
| --- | --- | --- |
| `npm run test:server` | Node built-in test runner + supertest (`package.json:13`) | HTTP behaviour of the ratings API |
| `npm run test:client` | Vitest + jsdom (`package.json:14`) | DOM unit tests of `src/client/player.ts` |
| `npm test` | both, sequentially (`package.json:15`) | — |
| `npm run typecheck` | `tsc --noEmit` (`package.json:12`) | client types only |

**Server suite** (`tests/ratings.test.js:1-17`): it does not boot `src/server.js`. It builds a
throwaway Express app around `createRouter(adapter)` (`tests/ratings.test.js:10-17`), creates a
fresh `:memory:` SQLite adapter per test (`tests/ratings.test.js:23`), and closes it after
(`tests/ratings.test.js:28`). Authentication is simulated by setting the `uid` cookie directly
(`tests/ratings.test.js:41`). Coverage: validation errors, first vote, toggling off, switching
sides, per-user isolation, artist defaulting.

**Client suite** (`tests/client/player.test.ts:1-27`): jsdom environment configured in
`vitest.config.ts:3-7`, `hls.js` replaced by a stub (`tests/client/player.test.ts:4-6`), `fetch`
stubbed globally, and a DOM fixture that mirrors the real page ids
(`tests/client/player.test.ts:8-27`). Private methods are reached with `as any`
(`tests/client/player.test.ts:66`), which is the established idiom in this file — follow it rather
than widening the public API for tests.

**Untested**: the metadata pipeline, both database adapters directly, `src/server.js` wiring, and
the HLS path. CI runs typecheck, both suites, and the audit as two parallel jobs
(`.github/workflows/ci.yml:10-49`).

---

## 8. Web client

Single class, no framework (`src/client/player.ts:26-197`), instantiated on DOM ready
(`src/client/player.ts:199`).

- **Playback**: `Hls.isSupported()` → hls.js with low-latency mode and worker; otherwise native HLS
  via `canPlayType`; otherwise an error state (`src/client/player.ts:66-79`). Fatal errors are the
  only hls.js event consumed (`src/client/player.ts:71-73`) — there is no metadata event handling.
- **Polling**: immediate fetch then `setInterval` at 8 s (`src/client/player.ts:60-61`), interval
  constant at `src/client/player.ts:6`, endpoints relative so they work behind nginx
  (`src/client/player.ts:4-5`).
- **Rendering**: now-playing only re-renders on track change (`src/client/player.ts:138-154`);
  recent list is rebuilt wholesale each poll (`src/client/player.ts:156-165`).
- **Voting**: an in-flight flag plus disabled buttons prevent double submits
  (`src/client/player.ts:169-189`); the response is authoritative and applied directly
  (`src/client/player.ts:191-196`) — the client never guesses counts optimistically.
- **State**: three mutable fields — `playing`, `currentTrack`, `submitting`
  (`src/client/player.ts:52-54`).

---

## 9. Delivery

- **Dev, no Docker**: `npm run dev` (`README.md:76`), SQLite auto-selected, no DB setup
  (`README.md:79`).
- **Dev, Docker**: the `dev` stage runs the same watch commands inside the image
  (`Dockerfile:24-29`) with `src/`, `public/` and `data/` bind-mounted
  (`docker-compose.yml:21-25`).
- **Prod smoke test**: `prod` app image + nginx image + PostgreSQL 16, password supplied through
  `POSTGRES_PASSWORD` (`docker-compose.prod.yml:18`, `docker-compose.prod.yml:33-40`).
- **Prod swarm**: two app replicas with rolling updates and automatic rollback
  (`docker-stack.yml:37-50`), PostgreSQL pinned to the manager node that owns the volume
  (`docker-stack.yml:83-87`).
- **Edge**: nginx serves `/` from the baked-in `public/` directory and proxies `/api/` upstream
  (`nginx/nginx.conf:25-41`).

The production image deliberately omits dev dependencies, which is why `better-sqlite3` never
reaches production (`Dockerfile:8-10`, `package.json:30`).

---

## 10. Where the seams are

| Need | Edit |
| --- | --- |
| New HTTP endpoint | add a router module next to `src/routes/ratings.js`, mount it in `src/server.js:35-39` |
| New table | add DDL to **both** `initDb()` functions: `src/db/sqlite.js:37-49` and `src/db/pg.js:5-17` |
| New database backend | add an adapter exposing `pool`/`initDb` (and `createAdapter` if tests need it), then extend the selector `src/db.js:1-4` |
| New metadata field | see the checklist in `docs/specs/metadata-pipeline.md` |
| New UI state | class toggle in `src/client/player.ts` + rule in `public/css/style.css` |
| New page element | `public/index.html`, then the field in `src/client/player.ts:28-49` and the test fixture `tests/client/player.test.ts:8-27` |
