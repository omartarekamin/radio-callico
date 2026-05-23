import Hls from 'hls.js';

const STREAM_URL   = 'https://d3d4yli4hf5bmh.cloudfront.net/hls/live.m3u8';
const METADATA_URL = '/api/metadata';
const RATINGS_URL  = '/api/ratings';
const POLL_MS      = 8_000;
const MAX_RECENT   = 5;

interface TrackInfo  { title: string; artist: string; }
interface RatingData { up: number; down: number; userVote: 1 | -1 | null; }
interface TrackWithRatings extends TrackInfo { ratings?: RatingData; }

type Status = 'idle' | 'buffering' | 'live' | 'error';

const STATUS_LABELS: Record<Status, string> = {
  idle:      'Ready to play',
  buffering: 'Buffering…',
  live:      'Live',
  error:     'Stream unavailable',
};

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export class RadioPlayer {
  // ── player controls ─────────────────────────────────────────────────────────
  private readonly audio      = document.getElementById('audio')        as HTMLAudioElement;
  private readonly playBtn    = document.getElementById('play-btn')     as HTMLButtonElement;
  private readonly volSlider  = document.getElementById('volume')       as HTMLInputElement;
  private readonly statusDot  = document.getElementById('status-dot')  as HTMLElement;
  private readonly statusText = document.getElementById('status-text') as HTMLElement;
  private readonly visualizer = document.getElementById('visualizer')  as HTMLElement;
  private readonly liveBadge  = document.getElementById('live-badge')  as HTMLElement;

  // ── now playing ─────────────────────────────────────────────────────────────
  private readonly npCard     = document.getElementById('np-card')     as HTMLElement;
  private readonly npTitle    = document.getElementById('np-title')    as HTMLElement;
  private readonly npArtist   = document.getElementById('np-artist')   as HTMLElement;

  // ── ratings ──────────────────────────────────────────────────────────────────
  private readonly ratingRow  = document.getElementById('rating-row')  as HTMLElement;
  private readonly btnUp      = document.getElementById('btn-up')      as HTMLButtonElement;
  private readonly btnDown    = document.getElementById('btn-down')    as HTMLButtonElement;
  private readonly countUp    = document.getElementById('count-up')    as HTMLElement;
  private readonly countDown  = document.getElementById('count-down')  as HTMLElement;

  // ── recently played ─────────────────────────────────────────────────────────
  private readonly recentList = document.getElementById('recent-list') as HTMLElement;

  // ── state ────────────────────────────────────────────────────────────────────
  private playing      = false;
  private currentTrack: TrackInfo | null = null;
  private submitting   = false;

  constructor() {
    this.audio.volume = Number(this.volSlider.value) / 100;
    this.setupHls();
    this.bindEvents();
    this.pollMetadata();
    setInterval(() => this.pollMetadata(), POLL_MS);
  }

  // ── HLS setup ───────────────────────────────────────────────────────────────

  private setupHls(): void {
    if (Hls.isSupported()) {
      const hls = new Hls({ lowLatencyMode: true, enableWorker: true });
      hls.loadSource(STREAM_URL);
      hls.attachMedia(this.audio);
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (data.fatal) this.setStatus('error');
      });
    } else if (this.audio.canPlayType('application/vnd.apple.mpegurl')) {
      this.audio.src = STREAM_URL;
    } else {
      this.setStatus('error');
    }
  }

  // ── event bindings ───────────────────────────────────────────────────────────

  private bindEvents(): void {
    this.playBtn.addEventListener('click', () => this.toggle());

    this.volSlider.addEventListener('input', () => {
      const pct = Number(this.volSlider.value);
      this.audio.volume = pct / 100;
      this.volSlider.style.setProperty('--fill', `${pct}%`);
    });

    this.audio.addEventListener('waiting', () => this.setStatus('buffering'));
    this.audio.addEventListener('playing', () => this.setStatus('live'));
    this.audio.addEventListener('pause',   () => this.setStatus('idle'));
    this.audio.addEventListener('error',   () => this.setStatus('error'));

    this.btnUp.addEventListener('click',   () => this.submitRating(1));
    this.btnDown.addEventListener('click', () => this.submitRating(-1));
  }

  // ── playback ─────────────────────────────────────────────────────────────────

  private toggle(): void {
    if (this.playing) {
      this.audio.pause();
      this.playing = false;
      this.playBtn.classList.remove('is-playing');
      this.visualizer.classList.remove('is-active');
      this.liveBadge.classList.remove('visible');
    } else {
      this.audio.play().catch(() => this.setStatus('error'));
      this.playing = true;
      this.playBtn.classList.add('is-playing');
      this.setStatus('buffering');
    }
  }

  private setStatus(status: Status): void {
    this.statusDot.dataset['status'] = status;
    this.statusText.textContent      = STATUS_LABELS[status];
    const isLive = status === 'live';
    this.visualizer.classList.toggle('is-active', isLive);
    this.liveBadge.classList.toggle('visible', isLive);
  }

  // ── metadata polling ─────────────────────────────────────────────────────────

  private async pollMetadata(): Promise<void> {
    try {
      const res  = await fetch(METADATA_URL);
      if (!res.ok) return;
      const data = await res.json() as { current: TrackWithRatings; recent: TrackInfo[] };
      if (data.current?.title) this.renderNowPlaying(data.current);
      this.renderRecent(data.recent ?? []);
    } catch { /* ignore transient errors */ }
  }

  private renderNowPlaying(track: TrackWithRatings): void {
    const trackChanged = track.title !== this.currentTrack?.title ||
                         track.artist !== this.currentTrack?.artist;

    if (trackChanged) {
      this.currentTrack = { title: track.title, artist: track.artist };
      this.npTitle.textContent  = track.title;
      this.npArtist.textContent = track.artist || 'Unknown artist';
      this.ratingRow.removeAttribute('hidden');

      this.npCard.classList.remove('has-track');
      void this.npCard.offsetWidth;
      this.npCard.classList.add('has-track');
    }

    if (track.ratings) this.applyRatingUI(track.ratings);
  }

  private renderRecent(tracks: TrackInfo[]): void {
    if (tracks.length === 0) return;
    this.recentList.innerHTML = tracks.slice(0, MAX_RECENT).map(t => `
      <li class="recent-item">
        <span class="recent-title">${escapeHtml(t.title)}</span>
        <span class="recent-sep" aria-hidden="true">·</span>
        <span class="recent-artist">${escapeHtml(t.artist || 'Unknown artist')}</span>
      </li>
    `).join('');
  }

  // ── ratings ──────────────────────────────────────────────────────────────────

  private async submitRating(vote: 1 | -1): Promise<void> {
    if (!this.currentTrack || this.submitting) return;
    this.submitting = true;
    this.btnUp.disabled   = true;
    this.btnDown.disabled = true;

    try {
      const res = await fetch(RATINGS_URL, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ title: this.currentTrack.title, artist: this.currentTrack.artist, rating: vote }),
      });
      if (!res.ok) return;
      const data = await res.json() as RatingData;
      this.applyRatingUI(data);
    } catch { /* ignore */ } finally {
      this.submitting = false;
      this.btnUp.disabled   = false;
      this.btnDown.disabled = false;
    }
  }

  private applyRatingUI({ up, down, userVote }: RatingData): void {
    this.countUp.textContent   = String(up);
    this.countDown.textContent = String(down);
    this.btnUp.classList.toggle('voted-up',    userVote === 1);
    this.btnDown.classList.toggle('voted-down', userVote === -1);
  }
}

document.addEventListener('DOMContentLoaded', () => new RadioPlayer());
