# Area spec — metadata pipeline

Covers how a currently-playing track is discovered, parsed, remembered and delivered to the
browser. This is the subsystem that makes the product work: everything else (player UI, votes,
deployment) is scaffolding around it.

Read this before touching `src/routes/metadata.js`, before changing the polling interval, or
before writing anything that parses bytes.

For the surrounding system see `docs/spec.md`.

---

## 1. Why the parsing happens on the server

The HLS stream does not publish track info in playlist tags. The metadata lives as raw ID3v2
frames inside the `.ts` audio segments, and the browser's HLS stack cannot surface them for this
stream configuration — see `README.md:7`. The client therefore never parses media; it only asks
the server what is playing, via a single JSON endpoint (`src/client/player.ts:4`).

The consequence for agents: **the browser bundle contains no ID3 code path**. `src/client/id3.ts`
is a leftover client-side parser from an earlier design and is imported by nothing
(`src/client/player.ts:1` imports only `hls.js`). Editing it changes no behaviour.

---

## 2. Inputs

| Constant | Value | Where |
| --- | --- | --- |
| Playlist | CloudFront `aac_hifi.m3u8` (AAC child playlist, not the FLAC/master one) | `src/routes/metadata.js:6` |
| Segment base | same host, `hls/` prefix | `src/routes/metadata.js:7` |
| Request headers | browser-like User-Agent + Referer (the CDN rejects generic clients) | `src/routes/metadata.js:8-11` |
| Poll interval | 8000 ms | `src/routes/metadata.js:12` |
| Fetch timeout | 8000 ms per request | `src/routes/metadata.js:34` |

`fetchBuffer()` (`src/routes/metadata.js:21-36`) is a minimal promise wrapper over `https.get`: it
rejects on a non-200 status instead of buffering an error page, and destroys the request on
timeout.

---

## 3. The poll loop

`poll()` (`src/routes/metadata.js:91-120`) runs every 8 seconds. Sequence:

1. Fetch the child playlist and split it into lines (`src/routes/metadata.js:93-94`).
2. Keep only lines ending in `.ts`, and take the **last** one as the newest segment
   (`src/routes/metadata.js:95-98`).
3. If that filename equals `lastSegment`, return immediately — no download, no parse
   (`src/routes/metadata.js:99`).
4. Record `lastSegment` **before** downloading (`src/routes/metadata.js:100`).
5. Download the segment and parse it (`src/routes/metadata.js:102-103`).
6. Ignore segments that yield no title (`src/routes/metadata.js:104`).

`startPolling()` (`src/routes/metadata.js:122-125`) calls `poll()` once immediately, then hands the
function to `setInterval`. It is invoked only after the database is ready, during boot
(`src/server.js:41-45`), so the poller never runs without a DB.

### Invariants that are easy to break

- **Advancing `lastSegment` before the download** means a failed segment fetch is never retried:
  the step is skipped until the playlist moves on (`src/routes/metadata.js:100-102`). This is
  deliberate — the loop prefers dropping one update over re-downloading — but do not "fix" it by
  moving the assignment without understanding the retry cost.
- **No overlap guard.** There is no in-flight flag around `poll()`; a fetch that runs long simply
  overlaps the next tick (`src/routes/metadata.js:122-125`). Adding a guard changes timing
  behaviour and should be paired with a test.
- Every error is swallowed by an empty `catch` (`src/routes/metadata.js:117-119`). Nothing is
  logged and nothing surfaces to the user, so a silently dead poller looks exactly like "the
  station is between tracks".

---

## 4. ID3v2 extraction

`parseID3()` (`src/routes/metadata.js:64-87`) does not assume the tag starts at byte 0 — it scans
the whole buffer for the magic bytes, then stops at the first tag that yields a title.

Header recognition (`src/routes/metadata.js:68-71`):

- bytes `0x49 0x44 0x33` ("ID3")
- version byte in the range 2–4 (`src/routes/metadata.js:69`)
- tag size read through the 7-bit synchsafe decoder `synchsafe()`
  (`src/routes/metadata.js:38-41`), giving `end = tagStart + size + 10`
  (`src/routes/metadata.js:71`)

Frame loop (`src/routes/metadata.js:73-82`):

- 4-byte ASCII frame id; a run of NUL bytes ends the tag (`src/routes/metadata.js:74-75`)
- frame size is **synchsafe for v2.4 and a plain big-endian `UInt32` for v2.2/v2.3**
  (`src/routes/metadata.js:76`) — using one decoding for both silently truncates frames
- frames that would run past the buffer are abandoned rather than parsed optimistically
  (`src/routes/metadata.js:78`)
- only `TIT2` (title) and `TPE1` (artist) are kept (`src/routes/metadata.js:79-80`)

Text decoding is `decodeText()` (`src/routes/metadata.js:43-62`), keyed on the frame's encoding
byte: `0` → latin1, `3` → utf8, anything else → UTF-16 with BOM detection and a little/big-endian
decision (`src/routes/metadata.js:48-53`). Trailing NUL padding is stripped
(`src/routes/metadata.js:48-49`).

`TPE1` can be **absent**: the live feed does report titles with no artist. The parser then returns
`{ title }` alone, and that is normal, not a bug (`src/routes/metadata.js:79-87`).

---

## 5. In-memory state

Three module-level variables, reset on every process restart (`src/routes/metadata.js:15-17`):

| Variable | Shape | Cap |
| --- | --- | --- |
| `currentTrack` | `{ title, artist }` | one |
| `recentTracks` | array of previous tracks | 5 (`src/routes/metadata.js:112`) |
| `lastSegment` | newest `.ts` filename seen | one |

Nothing is persisted. There is no `tracks` table and no history in the database — the only table is
`ratings` (`src/db/sqlite.js:37-49`). A restart therefore empties the "recently played" list while
votes survive, because votes are keyed by track title/artist text rather than by a track row.

Change detection (`src/routes/metadata.js:109`):

- Both fields are trimmed before comparison (`src/routes/metadata.js:106-107`), and the absent
  artist is coerced to `''` with `?? ''` (`src/routes/metadata.js:107`). Comparing an `undefined`
  artist against the stored `''` would fake a track change on every poll.
- The comparison is exact string equality, so a cosmetic change upstream (an extra space, a
  remaster suffix) counts as a new track and pushes the old one into history
  (`src/routes/metadata.js:109-113`). The live feed does contain titles with doubled internal
  spaces.
- The ring is `unshift` + truncate, oldest dropped (`src/routes/metadata.js:111-112`). Both server
  and client cap at 5 (`src/client/player.ts:7`); keep these in sync or the UI will silently
  receive fewer or more than it renders.

---

## 6. HTTP contract

`GET /api/metadata` is defined at `src/routes/metadata.js:129-141` and returns:

```json
{ "current": { "title": "...", "artist": "...", "ratings": { "up": 0, "down": 0, "userVote": null } },
  "recent": [ { "title": "...", "artist": "..." } ] }
```

Details that matter:

- The caller's identity is taken from the `uid` cookie, never from the request body or query
  (`src/routes/metadata.js:130`).
- Rating counts are only queried when a track is known; before the first successful poll the
  response is a zero-rating placeholder (`src/routes/metadata.js:133-138`).
- `userVote` is `null` for a voter who has not voted, and also for a caller with no cookie
  (`src/routes/metadata.js:136-137`).
- The enrichment functions come from the ratings module (`src/routes/metadata.js:4`), which builds
  its router against the process-wide pool at import time (`src/routes/ratings.js:66-67`). This
  module is therefore **not** injectable the way the ratings router is: you cannot point it at an
  in-memory database without changing that import.

---

## 7. How the client consumes it

`pollMetadata()` runs immediately and then every 8 s from the constructor
(`src/client/player.ts:60-61`, interval constant at `src/client/player.ts:6`).

- A non-OK response is ignored silently, as is a network failure (`src/client/player.ts:130-135`).
- The now-playing card is only rendered when a title is present, so the empty first payload
  leaves the placeholders intact (`src/client/player.ts:133`).
- Re-rendering is gated on a change of title/artist, which is what triggers the card animation
  (`src/client/player.ts:139-151`).
- The recent list is the only `innerHTML` path, and every interpolated value goes through
  `escapeHtml()` (`src/client/player.ts:158-165`); title/artist for the now-playing card use
  `textContent` (`src/client/player.ts:144-145`).
- An empty artist is displayed as "Unknown artist" (`src/client/player.ts:145`,
  `src/client/player.ts:162`).

Client and server poll independently: the client's 8 s cadence does not wait for a server poll, so
a new track can take up to roughly two intervals to appear. The interval is duplicated in two
files (`src/routes/metadata.js:12`, `src/client/player.ts:6`) and is deliberately not shared — the
two processes share no module.

---

## 8. Test status of this area

There are no tests for this subsystem. The two suites are the ratings API
(`tests/ratings.test.js:1-2`) and the player UI (`tests/client/player.test.ts:1-2`). Nothing
exercises `poll()`, `parseID3()` or the metadata route.

That is a structural limitation, not laziness: `src/routes/metadata.js:143` exports only
`{ router, startPolling }`, so `parseID3` and `decodeText` cannot be imported by a test as written.
If you change parsing logic, export the pure functions first and add byte-level fixtures — a
segment buffer is the only honest input for this code.

---

## 9. Changing this safely

- Parsing or decoding change → add a unit test over a real buffer before touching the frame loop
  (`src/routes/metadata.js:64-87`).
- New metadata field (e.g. album) → extend `parseID3` (`src/routes/metadata.js:79-80`), the state
  object and change test (`src/routes/metadata.js:109-115`), the response
  (`src/routes/metadata.js:140`), the client types and renderers
  (`src/client/player.ts:9-11`, `src/client/player.ts:138-154`).
- Interval change → update both `src/routes/metadata.js:12` and `src/client/player.ts:6`, and
  re-check the 8 s fetch timeout (`src/routes/metadata.js:34`), which must stay below the poll
  interval.
- History depth change → `src/routes/metadata.js:112` and `src/client/player.ts:7`.
- Upstream URL change → `src/routes/metadata.js:6-7` for the server and
  `src/client/player.ts:3` for playback; they are separate constants pointing at the same CDN.
