import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { escapeHtml, RadioPlayer } from '../../src/client/player';

vi.mock('hls.js', () => ({
  default: { isSupported: () => false, Events: { ERROR: 'hlsError' } },
}));

function setupDOM() {
  document.body.innerHTML = `
    <audio id="audio"></audio>
    <button id="play-btn"></button>
    <input  id="volume" type="range" value="80">
    <span   id="status-dot"  data-status="idle"></span>
    <span   id="status-text">Ready</span>
    <div    id="visualizer"></div>
    <div    id="live-badge"></div>
    <div    id="np-card"></div>
    <span   id="np-title"></span>
    <span   id="np-artist"></span>
    <div    id="rating-row" hidden></div>
    <button id="btn-up"></button>
    <button id="btn-down"></button>
    <span   id="count-up">0</span>
    <span   id="count-down">0</span>
    <ul     id="recent-list"></ul>
  `;
}

// ── escapeHtml ────────────────────────────────────────────────────────────────

describe('escapeHtml', () => {
  test('escapes &', () => expect(escapeHtml('a & b')).toBe('a &amp; b'));
  test('escapes <', () => expect(escapeHtml('<tag>')).toBe('&lt;tag&gt;'));
  test('escapes "', () => expect(escapeHtml('"hi"')).toBe('&quot;hi&quot;'));
  test('leaves safe strings unchanged', () => expect(escapeHtml('hello')).toBe('hello'));
  test('escapes all four in one string', () => {
    expect(escapeHtml('<a href="x&y">'))
      .toBe('&lt;a href=&quot;x&amp;y&quot;&gt;');
  });
});

// ── RadioPlayer ratings ───────────────────────────────────────────────────────

describe('RadioPlayer', () => {
  let player: RadioPlayer;

  beforeEach(() => {
    vi.useFakeTimers();
    setupDOM();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ current: null, recent: [] }),
    }));
    player = new RadioPlayer();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  // ── applyRatingUI ───────────────────────────────────────────────────────────

  describe('applyRatingUI', () => {
    test('sets up and down counts', () => {
      (player as any).applyRatingUI({ up: 5, down: 3, userVote: null });
      expect(document.getElementById('count-up')!.textContent).toBe('5');
      expect(document.getElementById('count-down')!.textContent).toBe('3');
    });

    test('adds voted-up class when userVote is 1', () => {
      (player as any).applyRatingUI({ up: 1, down: 0, userVote: 1 });
      expect(document.getElementById('btn-up')!.classList.contains('voted-up')).toBe(true);
      expect(document.getElementById('btn-down')!.classList.contains('voted-down')).toBe(false);
    });

    test('adds voted-down class when userVote is -1', () => {
      (player as any).applyRatingUI({ up: 0, down: 1, userVote: -1 });
      expect(document.getElementById('btn-up')!.classList.contains('voted-up')).toBe(false);
      expect(document.getElementById('btn-down')!.classList.contains('voted-down')).toBe(true);
    });

    test('clears both vote classes when userVote is null', () => {
      const btnUp   = document.getElementById('btn-up')!;
      const btnDown = document.getElementById('btn-down')!;
      btnUp.classList.add('voted-up');
      btnDown.classList.add('voted-down');
      (player as any).applyRatingUI({ up: 0, down: 0, userVote: null });
      expect(btnUp.classList.contains('voted-up')).toBe(false);
      expect(btnDown.classList.contains('voted-down')).toBe(false);
    });
  });

  // ── submitRating ────────────────────────────────────────────────────────────

  describe('submitRating', () => {
    beforeEach(() => {
      (player as any).currentTrack = { title: 'Test Song', artist: 'Test Artist' };
    });

    test('does nothing when currentTrack is null', async () => {
      (player as any).currentTrack = null;
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      await (player as any).submitRating(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('does nothing when already submitting', async () => {
      (player as any).submitting = true;
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      await (player as any).submitRating(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('disables buttons during request and re-enables after', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ up: 1, down: 0, userVote: 1 }),
      }));
      const btnUp   = document.getElementById('btn-up')   as HTMLButtonElement;
      const btnDown = document.getElementById('btn-down') as HTMLButtonElement;

      const promise = (player as any).submitRating(1);
      // Buttons are disabled synchronously before the first await inside submitRating
      expect(btnUp.disabled).toBe(true);
      expect(btnDown.disabled).toBe(true);

      await promise;
      expect(btnUp.disabled).toBe(false);
      expect(btnDown.disabled).toBe(false);
    });

    test('POSTs correct JSON body to /api/ratings', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ up: 1, down: 0, userVote: 1 }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await (player as any).submitRating(1);

      expect(fetchMock).toHaveBeenCalledWith('/api/ratings', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ title: 'Test Song', artist: 'Test Artist', rating: 1 }),
      });
    });

    test('POSTs rating -1 for downvote', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ up: 0, down: 1, userVote: -1 }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await (player as any).submitRating(-1);

      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.rating).toBe(-1);
    });

    test('applies rating UI from server response', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ up: 3, down: 1, userVote: 1 }),
      }));

      await (player as any).submitRating(1);

      expect(document.getElementById('count-up')!.textContent).toBe('3');
      expect(document.getElementById('count-down')!.textContent).toBe('1');
      expect(document.getElementById('btn-up')!.classList.contains('voted-up')).toBe(true);
    });

    test('does not apply UI when response is not ok', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
      const countUp = document.getElementById('count-up')!;
      countUp.textContent = '0';

      await (player as any).submitRating(1);

      expect(countUp.textContent).toBe('0');
    });
  });
});
