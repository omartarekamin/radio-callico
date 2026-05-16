export interface TrackInfo {
  title:  string;
  artist: string;
}

function synchsafeToInt(b: Uint8Array, off: number): number {
  return ((b[off] & 0x7f) << 21) | ((b[off + 1] & 0x7f) << 14) |
         ((b[off + 2] & 0x7f) << 7)  |  (b[off + 3] & 0x7f);
}

function decodeTextFrame(bytes: Uint8Array, size: number): string {
  if (size < 2) return '';
  const enc  = bytes[0];
  const body = bytes.subarray(1, size);
  try {
    if (enc === 1) {
      const bom = (body[0] << 8) | body[1];
      const slice = (bom === 0xfffe || bom === 0xfeff) ? body.subarray(2) : body;
      return new TextDecoder(bom === 0xfeff ? 'utf-16be' : 'utf-16le').decode(slice).replace(/\0+$/, '');
    }
    if (enc === 2) return new TextDecoder('utf-16be').decode(body).replace(/\0+$/, '');
    if (enc === 3) return new TextDecoder('utf-8').decode(body).replace(/\0+$/, '');
    return new TextDecoder('latin1').decode(body).replace(/\0+$/, '');
  } catch {
    return '';
  }
}

export function parseID3(raw: Uint8Array): Partial<TrackInfo> {
  const result: Partial<TrackInfo> = {};

  // Must start with "ID3"
  if (raw.length < 10 || raw[0] !== 0x49 || raw[1] !== 0x44 || raw[2] !== 0x33) return result;

  const ver   = raw[3];
  const total = synchsafeToInt(raw, 6) + 10;
  let   off   = 10;

  while (off + 10 < total && off + 10 < raw.length) {
    const id = String.fromCharCode(raw[off], raw[off + 1], raw[off + 2], raw[off + 3]);
    if (id === '\0\0\0\0') break;

    const sz = ver >= 4
      ? synchsafeToInt(raw, off + 4)
      : ((raw[off + 4] << 24) | (raw[off + 5] << 16) | (raw[off + 6] << 8) | raw[off + 7]);

    off += 10;
    if (sz <= 0 || off + sz > raw.length) break;

    const frame = raw.subarray(off, off + sz);
    if (id === 'TIT2') result.title  = decodeTextFrame(frame, sz);
    if (id === 'TPE1') result.artist = decodeTextFrame(frame, sz);

    off += sz;
  }

  return result;
}
