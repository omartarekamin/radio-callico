# System Architecture

Two diagrams, each provided in Mermaid and ASCII-markdown formats.

---

## Diagram 1 — Deployment Architecture

> Shows every runtime component and how they connect in production (Docker Swarm).

### Mermaid

```mermaid
graph TD
    subgraph Browser["Browser"]
        HLS["hls.js\nAudio Player"]
        PT["player.ts\nUI + polls /api/metadata every 8 s\nPOST /api/ratings"]
    end

    subgraph CDN["CloudFront CDN"]
        STREAM["live.m3u8\n(HLS master)"]
        AAC["aac_hifi.m3u8\n(AAC child playlist)"]
        TS["*.ts audio segments\n(carry ID3v2 tags)"]
    end

    subgraph Docker["Docker Swarm — Production"]
        subgraph nginx["nginx  :80"]
            STATIC["Serve /public/*\n(HTML · CSS · JS)"]
            PROXY["Reverse proxy\n/api/*  →  app:3000"]
        end

        subgraph app["Node.js / Express  :3000  ×2 replicas"]
            CK["Cookie Middleware\nuid = UUID  HttpOnly  SameSite=strict"]
            M["GET /api/metadata"]
            R["POST /api/ratings"]
            H["GET /api/health"]
            POLL["Metadata Poll Loop\nsetInterval 8 s"]
            MEM["In-Memory State\ncurrentTrack · recentTracks · lastSegment"]
        end

        subgraph db["PostgreSQL 16  ×1  manager node"]
            TBL[("ratings\ntrack_title · track_artist\nuser_id · rating · rated_at\nUNIQUE(title, artist, user_id)")]
        end
    end

    HLS -- "HLS stream  HTTPS" --> STREAM
    PT -- "HTTP :80" --> nginx
    STATIC -- "static files" --> PT
    PROXY --> app
    POLL -- "1  GET aac_hifi.m3u8" --> AAC
    POLL -- "2  GET latest .ts  ~170 KB" --> TS
    POLL -- "parse ID3v2 TIT2 + TPE1" --> MEM
    M -- "read" --> MEM
    M -- "getRatingCounts\ngetUserVote" --> TBL
    R -- "INSERT / UPDATE / DELETE" --> TBL
    H -- "SELECT 1" --> TBL
```

---

### ASCII Markdown

```
DEPLOYMENT ARCHITECTURE
═══════════════════════

┌──────────────────────────────────────────────────────────────────┐
│  BROWSER                                                         │
│                                                                  │
│  ┌───────────────────┐    ┌───────────────────────────────────┐  │
│  │  hls.js           │    │  player.ts                        │  │
│  │  Audio Player     │    │  · polls GET /api/metadata  (8 s) │  │
│  └─────────┬─────────┘    │  · POST /api/ratings on vote      │  │
│            │              └──────────────────┬────────────────┘  │
└────────────┼─────────────────────────────────┼──────────────────┘
             │ HLS stream (HTTPS)              │ HTTP :80
             ▼                                 ▼
┌──────────────────────┐    ┌──────────────────────────────────────────┐
│  CloudFront CDN      │    │  Docker Swarm — Production               │
│  ─────────────────── │    │                                          │
│  live.m3u8           │    │  ┌──────────────────────────────────┐   │
│  aac_hifi.m3u8  ◀────┼────┼──│  nginx  :80                      │   │
│  *.ts segments  ─────┼────┼─▶│  · /         → static files      │◀──┼── Browser
│  (ID3v2 inside)      │    │  │  · /api/*    → proxy → :3000     │───┼──▶ Browser
└──────────────────────┘    │  └─────────────────────────────────┘   │
  ↑ server-side poll         │                    │ proxy              │
  └ every 8 s                │                    ▼                   │
                             │  ┌──────────────────────────────────┐  │
                             │  │  Node.js / Express  :3000  ×2    │  │
                             │  │  ─────────────────────────────── │  │
                             │  │  Cookie MW → uid UUID (HttpOnly) │  │
                             │  │                                  │  │
                             │  │  GET  /api/metadata              │  │
                             │  │  POST /api/ratings               │  │
                             │  │  GET  /api/health                │  │
                             │  │                                  │  │
                             │  │  In-Memory State                 │  │
                             │  │  · currentTrack  {title, artist} │  │
                             │  │  · recentTracks  [ ... ×5 max ]  │  │
                             │  │  · lastSegment   "seg-###.ts"    │  │
                             │  └────────────────┬─────────────────┘  │
                             │                   │ SQL                 │
                             │  ┌────────────────▼─────────────────┐  │
                             │  │  PostgreSQL 16  ×1  manager node  │  │
                             │  │  ─────────────────────────────── │  │
                             │  │  ratings                         │  │
                             │  │  · track_title, track_artist     │  │
                             │  │  · user_id, rating, rated_at     │  │
                             │  │  · UNIQUE(title, artist, user_id)│  │
                             │  └──────────────────────────────────┘  │
                             └──────────────────────────────────────────┘
```

---

## Diagram 2 — Metadata Pipeline

> Shows the step-by-step flow by which a playing track is discovered, stored,
> and delivered to the browser — including ratings enrichment.

### Mermaid

```mermaid
sequenceDiagram
    participant CF  as CloudFront CDN
    participant PL  as Poll Loop (server, 8 s)
    participant MEM as In-Memory State
    participant API as GET /api/metadata
    participant DB  as PostgreSQL
    participant BR  as Browser (player.ts)

    loop Every 8 seconds
        PL  ->>  CF  : GET aac_hifi.m3u8
        CF  -->> PL  : playlist text (list of *.ts filenames)

        alt Latest segment filename is new
            PL  ->>  CF  : GET <latest>.ts  (~170 KB)
            CF  -->> PL  : raw audio bytes

            Note over PL: Scan bytes for ID3v2 header<br/>magic 0x49 0x44 0x33, version 2–4<br/>extract TIT2 → title<br/>extract TPE1 → artist

            alt Title or artist changed
                PL  ->>  MEM : push currentTrack → recentTracks (cap 5)
                PL  ->>  MEM : set currentTrack = { title, artist }
                Note over MEM: console.log "Now playing: …"
            end
        end
    end

    BR  ->>  API : GET /api/metadata  Cookie: uid=<uuid>
    API ->>  MEM : read currentTrack + recentTracks
    API ->>  DB  : getRatingCounts(title, artist)
    API ->>  DB  : getUserVote(title, artist, uid)
    DB  -->> API : { up, down } · userVote
    API -->> BR  : { current: { title, artist,<br/>ratings: { up, down, userVote } },<br/>recent: [ ...×5 ] }
    Note over BR: Render track title, artist,<br/>thumbs-up / thumbs-down counts,<br/>and user's own vote state
```

---

### ASCII Markdown

```
METADATA PIPELINE
═════════════════

  CloudFront CDN                Node.js Server                   Browser
  ──────────────                ──────────────                   ───────

                   ┌─────────────────────────────────────┐
                   │  Poll Loop  setInterval(poll, 8000)  │
                   └──────────────────┬──────────────────┘
                                      │
  ┌─────────────────┐                 │ ① GET aac_hifi.m3u8
  │  aac_hifi.m3u8  │◀────────────────┤
  │  (AAC playlist) │─────────────────▶ playlist text (*.ts filenames)
  └─────────────────┘                 │
                                      │ ② filename unchanged? → skip
                                      │   filename new? → continue
  ┌─────────────────┐                 │
  │  <latest>.ts    │◀────────────────┤ ③ GET <latest>.ts
  │  ~170 KB        │─────────────────▶ raw audio bytes
  │  audio + ID3v2  │                 │
  └─────────────────┘                 │ ④ scan bytes for ID3v2
                                      │    header magic: 49 44 33
                                      │    TIT2 frame  → title
                                      │    TPE1 frame  → artist
                                      │
                                      │ ⑤ title or artist changed?
                                      │    YES:
                                      │      push old → recentTracks (cap 5)
                                      │      set currentTrack = {title, artist}
                                      ▼
                   ┌──────────────────────────────────────┐
                   │  In-Memory State                     │
                   │  · currentTrack  { title, artist }   │
                   │  · recentTracks  [ t-1, t-2, ... ]   │
                   │  · lastSegment   "seg-042.ts"         │
                   └──────────────────┬───────────────────┘
                                      │
                                      │                  ⑥ GET /api/metadata
                                      │                  ←───────────────────
                                      │                  Cookie: uid=<uuid>
                   ┌──────────────────▼───────────────────┐
                   │  GET /api/metadata                   │
                   │                                      │
                   │  read currentTrack   ←── In-Memory   │
                   │  read recentTracks   ←── In-Memory   │
                   │  getRatingCounts()   ←── PostgreSQL  │
                   │  getUserVote(uid)    ←── PostgreSQL  │
                   └──────────────────┬───────────────────┘
                                      │
                                      │ ⑦ response JSON
                                      ├──────────────────▶  { current: {
                                      │                         title,
                                      │                         artist,
                                      │                         ratings: {
                                      │                           up, down,
                                      │                           userVote
                                      │                         }
                                      │                       },
                                      │                       recent: [ ...×5 ] }
                                      │
                                      │                  ⑧ render UI
                                      │                     track name + artist
                                      │                     👍 count  👎 count
                                      │                     user's vote state
```
