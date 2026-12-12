# AGENTS.md

Operating instructions for coding agents working in this repository. Read this first, then
`docs/spec.md` for how the system is built, and `docs/specs/metadata-pipeline.md` for the subsystem
that carries all the risk.

**What this repo is:** a single-page live radio player. Express serves the page and a JSON API
(`src/server.js`); a TypeScript client plays an HLS stream and polls that API
(`src/client/player.ts`); votes are stored in SQLite in development or PostgreSQL in production
(`src/db.js:1-4`). Track metadata is parsed out of raw audio segments server-side
(`src/routes/metadata.js:64-87`).

Commands below follow `README.md:63-140`. Where this file disagrees with the README, this file is
the operational one — the README describes intent, the code describes reality.

---

## 1. Setup

```bash
npm ci
```

- `node_modules/` is not committed, so a fresh checkout has no `esbuild`, no `supertest`, no
  `vitest` and no `better-sqlite3`. The build script fails with "esbuild is not recognized" because
  the binary is not on PATH (`package.json:7`), and any server or test entry point throws
  `MODULE_NOT_FOUND` on its first dependency (`package.json:23-37`). Both look like a broken repo and
  are just a missing install.
- `npm ci` is preferred over `npm install` because the lockfile is committed
  (`package-lock.json`) and CI uses `npm ci` (`.github/workflows/ci.yml:24`).
- Node version: CI and the container stages pin Node 22 (`Dockerfile:4`, `Dockerfile:32`,
  `.github/workflows/ci.yml:20`). The README asks for Node 20+ (`README.md:67`). Prefer 22 to match
  CI.
- No database setup is needed for development: with no `DATABASE_URL`, the SQLite adapter creates
  `data/app.db` on first boot (`src/db.js:2-4`, `src/db/sqlite.js:5`, `src/db/sqlite.js:14-15`).
- There is no `.env` loader in the app. `process.env` is read directly (`src/db.js:2`,
  `src/server.js:8`), and `.env` files are gitignored (`.gitignore:10-13`). Export variables in the
  shell or pass them through the compose file. A `.env` file is only ever read by Compose's own
  `${VAR}` interpolation (`docker-compose.prod.yml:18`); the Node process never sees it.

---

## 2. Run it

Two entry points, pick one:

| Command | What it does | Use when |
| --- | --- | --- |
| `npm run dev` | builds the bundle once, then watches client and server in parallel (`package.json:10`) | you are iterating |
| `npm start` | builds the bundle, then runs the server once (`package.json:11`) | you want a stable instance to probe |

### Start it as a background task

`npm start` and `npm run dev` **never exit on their own**: the dev script holds two watchers open
(`package.json:10`, with the server watcher at `package.json:9`), and `npm start` keeps a listening
server alive (`src/server.js:44`). Running either in the foreground blocks the session forever.
Always start it as a background task:

```bash
npm start        # background task, not foreground
```

Then confirm it is actually serving before you test anything:

- the task output prints `Server running at http://localhost:3000`
  (`src/server.js:44`)
- `GET http://localhost:3000/api/health` returns `{"status":"ok"}`
  (`src/server.js:26-33`)

The health check is a real readiness signal, not just liveness: it runs `SELECT 1` and answers 503
if the database is unreachable (`src/server.js:28-32`). A 503 here means the DB wiring is broken,
not that the port is wrong.

### Stop it by stopping the task

When you are done, **stop that background task**. Do not leave it running, and do not start a
second copy:

- a second instance cannot bind port 3000 while the first holds it, so you get a startup error
  while the *old* process keeps serving the *old* bundle — a very confusing way to "test" a change
  you just made
- the server holds an open SQLite handle on `data/app.db` (`src/db/sqlite.js:15-18`)
- the poller keeps making outbound requests to the CDN every 8 s
  (`src/routes/metadata.js:122-125`)

After stopping, verify the port is free before restarting. The metadata poller also writes
`[metadata] Now playing: …` lines to the task output (`src/routes/metadata.js:115`), which is the
fastest way to confirm the pipeline is live.

Do not leave a server running at the end of a task, and do not describe an unverified endpoint as
working — probe it or say you did not.

---

## 3. Update it

The edit → rebuild → restart loop depends on which half you touched:

| You changed | What must happen |
| --- | --- |
| `src/**` server files | `node --watch` restarts automatically under `npm run dev` (`package.json:9`) |
| `src/client/**` | **rebuild required**: the browser loads the compiled bundle, not the TypeScript (`public/index.html:101`) |
| `public/index.html`, `public/css/style.css` | nothing — served statically (`src/server.js:13`); refresh the page |
| `tests/**` | nothing |

The single most common failure in this repo is editing `src/client/player.ts`, reloading, and
seeing no change. The page loads `public/js/player.js` (`public/index.html:101`), which is a
gitignored build artifact (`.gitignore:5`) produced by `npm run build:client` (`package.json:7`).
Under `npm run dev` the watcher handles it (`package.json:8`); under `npm start` the bundle is
rebuilt on launch (`package.json:11`). Never edit `public/js/player.js` directly.

Schema changes have their own rule: there is no migration runner. Add the DDL to **both**
`initDb()` functions — `src/db/sqlite.js:37-49` and `src/db/pg.js:5-17` — and keep the two dialects
compatible (`SERIAL` vs `AUTOINCREMENT`, `TIMESTAMPTZ` vs `TEXT`). `CREATE TABLE IF NOT EXISTS`
means an existing dev database will **not** pick up an added column: delete `data/app.db` to get a
fresh schema.

Server-side code is CommonJS (`package.json:22`); client code is ESM TypeScript compiled by esbuild
(`src/client/player.ts:1`). Do not introduce ESM `import` statements into `src/` server files.

---

## 4. Test it

```bash
npm run typecheck      # tsc --noEmit over src/client only (package.json:12, tsconfig.json:11)
npm run test:server    # node --test + supertest, in-memory SQLite (package.json:13)
npm run test:client    # vitest + jsdom (package.json:14)
npm test               # both, sequentially (package.json:15)
npm run security       # npm audit gate (package.json:16)
```

Observed on this checkout after `npm ci` (executed locally; the audit database moves over time):

| Gate | Status |
| --- | --- |
| `npm run typecheck` | clean |
| `npm run test:server` | 11 passing |
| `npm run test:client` | 16 passing |
| `npm run security` | **fails** — advisories in the dev toolchain (Vite/esbuild), unrelated to app code |

So: a red `npm run security` on an untouched tree is pre-existing. Do not "fix" it by upgrading
unrelated dependencies inside a feature change, and do not claim your change passed the audit.

`npm test` does **not** type-check; CI runs type-check as a separate step before the tests
(`.github/workflows/ci.yml:26-30`). Run both.

Test-writing conventions:

- Server tests never boot `src/server.js`. They build an app around `createRouter(adapter)` with a
  fresh `:memory:` adapter per test and close it afterwards
  (`tests/ratings.test.js:10-17`, `tests/ratings.test.js:23`, `tests/ratings.test.js:28`). The
  `uid` cookie is set directly to simulate a user (`tests/ratings.test.js:41`).
- Client tests need the DOM fixture that mirrors the real page ids
  (`tests/client/player.test.ts:8-27`), a stubbed `hls.js` (`tests/client/player.test.ts:4-6`) and a
  stubbed global `fetch`. Private members are exercised via `as any`
  (`tests/client/player.test.ts:66`) — that is the established idiom here.
- Do not point the server suite at PostgreSQL: `createAdapter` exists only in the SQLite adapter
  (`src/db/sqlite.js:51-55`), so with `DATABASE_URL` exported the suite loads the PostgreSQL adapter
  (`tests/ratings.test.js:7`) and then throws `createAdapter is not a function` in `beforeEach`
  (`tests/ratings.test.js:23`).

---

## 5. Where changes go

This repository is an application, not a platform: **there is no `addons/` directory, no vendored
framework module tree and no core to patch.** Everything at the top level is app code or
infrastructure: `src/` (server, adapters, routes, client), `public/` (page, styles, generated
bundle), `tests/`, `docs/`, `scripts/`, `nginx/`, `.github/workflows/` (CI), `.claude/` (agent
definitions — not product code), plus the deployment files `Dockerfile`, `docker-compose.yml`,
`docker-compose.prod.yml` and `docker-stack.yml`.

The rule that follows from this:

| Path | Policy |
| --- | --- |
| `src/`, `public/` (except the bundle), `tests/` | yours to change — this is the product |
| `public/js/player.js` | generated (`.gitignore:5`) — never hand-edit |
| `node_modules/` | third-party, never edit or patch in place — change `package.json` instead |
| `data/` | runtime state (`.gitignore:8`) — never commit, safe to delete locally |
| `Dockerfile`, `docker-compose*.yml`, `docker-stack.yml`, `nginx/nginx.conf`, `.github/workflows/**` | infrastructure — touch only when the task is about delivery, and keep the dev/prod/swarm variants consistent |
| `.claude/agent-memory/**` | agent memory, not application data — do not treat as source |

`ARCHITECTURE.md:3` and the `README.md` diagrams are documentation of the system; when behaviour
changes, they go stale silently — update them or note that you did not.

---

## 6. Mistakes agents trained on older versions of this repo make

This project changed shape several times (SQLite-only → dual adapter; client-side ID3 → server-side
ID3; single container → nginx + Swarm). If your priors come from an earlier revision, these are the
traps, in rough order of frequency.

1. **Parsing ID3 in the browser, or waiting for an hls.js metadata event.** Parsing is server-side
   (`src/routes/metadata.js:64-87`); the client consumes only the fatal-error event
   (`src/client/player.ts:71-73`). The browser's HLS stack cannot surface these tags for this stream
   configuration (`README.md:7`), which is the reason the server-side parser exists.
2. **Editing `src/client/id3.ts` and expecting behaviour to change.** It is orphaned — not imported
   by the client entry point (`src/client/player.ts:1`). It is a historical artefact
   (`src/client/id3.ts:29`).
3. **Expecting track info in the playlist's `EXTINF` tags.** The poller only filters `.ts` filenames
   out of the playlist and then parses the segment bytes (`src/routes/metadata.js:95-103`).
4. **Writing `?` placeholders, or dialect-specific SQL, in a query.** Use `$1`/`$2` and ANSI
   functions; the SQLite adapter rewrites placeholders itself
   (`src/routes/ratings.js:10`, `src/db/sqlite.js:8-10`).
5. **Adding a migrations runner or a `migrations` table.** There is no migration system; schema lives
   in two `CREATE TABLE IF NOT EXISTS` blocks (`src/db/sqlite.js:37-49`, `src/db/pg.js:5-17`,
   `README.md:214`).
6. **Adding a `tracks` table, or a foreign key from `ratings`.** Votes are denormalised on
   title/artist text with a unique constraint (`src/db/sqlite.js:39-47`); there is no track table to
   join to.
7. **Requiring `better-sqlite3` from anywhere outside the SQLite adapter.** It is a dev dependency
   (`package.json:30`) and never installed in the production image (`Dockerfile:8-10`). The adapter
   is only loaded when `DATABASE_URL` is unset (`src/db.js:1-4`) — a top-level require elsewhere
   breaks production.
8. **Assuming `createAdapter` exists in PostgreSQL mode, or running the tests with `DATABASE_URL`
   set.** PostgreSQL exports `createPool` (`src/db/pg.js:19-21`), and the test suite imports
   `createAdapter` (`tests/ratings.test.js:7`).
9. **Writing a `.env` file and expecting it to be read.** There is no dotenv dependency
   (`package.json:23-28`); configuration comes from real environment variables (`src/db.js:2`).
10. **Reading the user id from `document.cookie`.** The `uid` cookie is `HttpOnly`
    (`src/server.js:20`). The server returns the caller's own vote in API responses precisely because
    the client cannot read the cookie (`src/routes/metadata.js:136-137`).
11. **Expecting `POST /api/ratings` to return the full metadata payload.** It returns only
    `{ up, down, userVote }` (`src/routes/ratings.js:59`).
12. **Treating `artist` as required or always non-empty.** It defaults to `''`
    (`src/routes/ratings.js:31`), a segment can carry a title with no `TPE1` frame at all
    (`src/routes/metadata.js:79-87`), and the UI substitutes "Unknown artist"
    (`src/client/player.ts:145`).
13. **Assuming edits under `src/client/` take effect without a build.** The page loads the compiled
    bundle (`public/index.html:101`, `package.json:7`).
14. **Committing or hand-editing the bundle.** It is gitignored (`.gitignore:5`).
15. **Expecting the production app container to serve the page.** The `prod` stage copies only
    `src/` and production dependencies (`Dockerfile:34-36`); static files come from the nginx image
    (`Dockerfile:45-48`).
16. **Building push-based updates (SSE/WebSocket).** Both sides poll every 8 s
    (`src/routes/metadata.js:12`, `src/client/player.ts:6`), and the two intervals are independent.
17. **Assuming `npm test` covers type-checking.** It does not (`package.json:15`); CI runs
    `npm run typecheck` separately (`.github/workflows/ci.yml:26-30`).
18. **Assuming now-playing state is shared or durable.** `currentTrack`, `recentTracks` and
    `lastSegment` are module-level memory reset on restart (`src/routes/metadata.js:15-17`), and
    production runs two replicas that each keep their own copy (`docker-stack.yml:37`).
19. **Assuming production uses SQLite, or that `data/` is meaningful there.** The prod compose file
    sets `DATABASE_URL` (`docker-compose.prod.yml:18`); `data/` is gitignored local state
    (`.gitignore:8`).
20. **Adding a second page and expecting a router.** There is no client-side router and no template
    engine: one static document (`src/server.js:13`), one bundle
    (`public/index.html:101`).

---

## 7. Documentation in this repo

| File | Contents |
| --- | --- |
| `AGENTS.md` | this file — setup, run, update, test, pitfalls |
| `docs/spec.md` | how the project is built: modules, data layer, views, assets, security, tests, client, delivery |
| `docs/specs/metadata-pipeline.md` | area spec for the polling/ID3 pipeline |
| `README.md` | user-facing overview and deployment recipes |
| `ARCHITECTURE.md` | deployment and metadata-flow diagrams |
| `CLAUDE.md` | condensed guide for Claude Code, mirrors much of this file |

Every path cited in the two `docs/` files and in this file is verified by a script:

```bash
npm run check:docs     # node scripts/check-doc-paths.mjs
```

It extracts every inline code span and every relative Markdown link from `AGENTS.md`,
`docs/spec.md` and `docs/specs/*.md`, resolves it against the repo root (links against their own
directory), and exits non-zero if a cited path does not exist. Run it after editing any of those
documents. If you add a citation, cite a real path in backticks with no leading slash and no glob —
API routes such as `/api/ratings` are not paths and are ignored by the checker.
