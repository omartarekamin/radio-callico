const express  = require('express');
const https    = require('https');
const router   = express.Router();
const { getRatingCounts, getUserVote } = require('./ratings');

const PLAYLIST_URL = 'https://d3d4yli4hf5bmh.cloudfront.net/hls/aac_hifi.m3u8';
const SEGMENT_BASE = 'https://d3d4yli4hf5bmh.cloudfront.net/hls/';
const FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; radio-metadata/1.0)',
  'Referer':    'https://d3d4yli4hf5bmh.cloudfront.net/',
};
const POLL_INTERVAL_MS = 8_000;

// ── in-memory state ──────────────────────────────────────────────────────────
let currentTrack  = { title: '', artist: '' };
let recentTracks  = []; // max 5
let lastSegment   = '';

// ── helpers ──────────────────────────────────────────────────────────────────

function fetchBuffer(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: FETCH_HEADERS }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end',  () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(8000, () => { req.destroy(); reject(new Error('timeout')); });
  });
}

function synchsafe(buf, off) {
  return ((buf[off] & 0x7f) << 21) | ((buf[off+1] & 0x7f) << 14) |
         ((buf[off+2] & 0x7f) <<  7) |  (buf[off+3] & 0x7f);
}

function decodeText(buf, off, size) {
  if (size < 2) return '';
  const enc  = buf[off];
  const body = buf.slice(off + 1, off + size);
  try {
    if (enc === 0) return body.toString('latin1').replace(/\0+$/, '');
    if (enc === 3) return body.toString('utf8').replace(/\0+$/, '');
    // UTF-16 LE / BE
    const hasBOM = (body[0] === 0xFF && body[1] === 0xFE) || (body[0] === 0xFE && body[1] === 0xFF);
    const start  = hasBOM ? 2 : 0;
    const isLE   = enc === 1 && (!hasBOM || body[0] === 0xFF);
    let   str    = '';
    for (let i = start; i + 1 < body.length; i += 2) {
      const code = isLE ? (body[i] | (body[i+1] << 8)) : ((body[i] << 8) | body[i+1]);
      if (code === 0) break;
      str += String.fromCodePoint(code);
    }
    return str;
  } catch { return ''; }
}

function parseID3(buf) {
  const result = {};
  for (let i = 0; i < buf.length - 10; i++) {
    // Look for a valid ID3v2 header (version 2–4)
    if (buf[i] === 0x49 && buf[i+1] === 0x44 && buf[i+2] === 0x33 &&
        buf[i+3] >= 2 && buf[i+3] <= 4) {
      const ver  = buf[i + 3];
      const end  = i + synchsafe(buf, i + 6) + 10;
      let   off  = i + 10;
      while (off + 10 < end && off + 10 < buf.length) {
        const id = buf.slice(off, off + 4).toString('ascii');
        if (id === '\0\0\0\0') break;
        const sz = ver >= 4 ? synchsafe(buf, off + 4) : buf.readUInt32BE(off + 4);
        off += 10;
        if (sz <= 0 || off + sz > buf.length) break;
        if (id === 'TIT2') result.title  = decodeText(buf, off, sz);
        if (id === 'TPE1') result.artist = decodeText(buf, off, sz);
        off += sz;
      }
      if (result.title) break;
    }
  }
  return result;
}

// ── polling loop ─────────────────────────────────────────────────────────────

async function poll() {
  try {
    const plBuf = await fetchBuffer(PLAYLIST_URL);
    const lines  = plBuf.toString('utf8').split(/\r?\n/).map(l => l.trim());
    const segs   = lines.filter(l => l.endsWith('.ts'));
    if (segs.length === 0) return;

    const latest = segs[segs.length - 1];
    if (latest === lastSegment) return; // no new segment yet
    lastSegment = latest;

    const segBuf = await fetchBuffer(SEGMENT_BASE + latest);
    const info   = parseID3(segBuf);
    if (!info.title) return;

    const title  = info.title.trim();
    const artist = (info.artist ?? '').trim();

    if (title !== currentTrack.title || artist !== currentTrack.artist) {
      if (currentTrack.title) {
        recentTracks.unshift({ ...currentTrack });
        if (recentTracks.length > 5) recentTracks.length = 5;
      }
      currentTrack = { title, artist };
      console.log(`[metadata] Now playing: "${title}" — ${artist}`);
    }
  } catch (err) {
    // transient errors (expired segments, network blips) are expected
  }
}

function startPolling() {
  poll(); // immediate first fetch
  setInterval(poll, POLL_INTERVAL_MS);
}

// ── route ────────────────────────────────────────────────────────────────────

router.get('/', async (req, res) => {
  const userId = req.cookies?.uid;
  const cur    = currentTrack;

  let ratings = { up: 0, down: 0, userVote: null };
  if (cur.title) {
    const counts   = await getRatingCounts(cur.title, cur.artist);
    const userVote = userId ? await getUserVote(cur.title, cur.artist, userId) : null;
    ratings = { up: counts.up, down: counts.down, userVote: userVote?.rating ?? null };
  }

  res.json({ current: { ...cur, ratings }, recent: recentTracks });
});

module.exports = { router, startPolling };
