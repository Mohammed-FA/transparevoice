// Reads title, artist, album and cover art from an MP3's ID3v2.3 / v2.4 tag. Returns {} when the file has no tag.
// shortcut: ignores ID3v2.2, unsynchronised and compressed frames (all rare); add them if tags go missing.
const decoders = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'];

function decode(enc, bytes) {
  // UTF-16 with a big-endian byte order mark must be read as BE; TextDecoder('utf-16') assumes LE
  const name = enc === 1 && bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : decoders[enc] || decoders[0];
  return new TextDecoder(name).decode(bytes).split('\0')[0].trim(); // v2.4 may hold several \0-separated values: keep the first
}

export function readId3(buffer) {
  const b = new Uint8Array(buffer);
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return {}; // "ID3"
  const ver = b[3];
  if (ver !== 3 && ver !== 4) return {};
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const syncsafe = (i) => ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f);
  const end = Math.min(b.length, 10 + syncsafe(6));
  let p = 10;
  if (b[5] & 0x40) p += ver === 4 ? syncsafe(10) : dv.getUint32(10) + 4; // skip the extended header

  const out = {};
  while (p + 10 <= end) {
    const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break; // reached the padding
    const size = ver === 4 ? syncsafe(p + 4) : dv.getUint32(p + 4);
    const d = b.subarray(p + 10, Math.min(end, p + 10 + size));
    p += 10 + size;
    if (!d.length) continue;
    if (id === 'TIT2') out.title = decode(d[0], d.subarray(1));
    else if (id === 'TPE1') out.artist = decode(d[0], d.subarray(1));
    else if (id === 'TALB') out.album = decode(d[0], d.subarray(1));
    else if (id === 'APIC' && !out.cover) {
      const enc = d[0];
      let i = d.indexOf(0, 1);
      if (i < 0) continue;
      const mime = decode(0, d.subarray(1, i)).toLowerCase() || 'image/jpeg';
      i += 2; // the mime's \0, then the picture type byte
      if (enc === 1 || enc === 2) { while (i + 1 < d.length && (d[i] || d[i + 1])) i += 2; i += 2; } // UTF-16 description ends with \0\0
      else { while (i < d.length && d[i]) i++; i++; }
      if (i < d.length) out.cover = new Blob([d.slice(i)], { type: mime.includes('/') ? mime : 'image/' + mime });
    }
  }
  for (const k of ['title', 'artist', 'album']) if (!out[k]) delete out[k];
  return out;
}
