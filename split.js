// Split 16kHz audio into chunks of at most `len` seconds, cutting at the quietest
// 100ms window within the last `search` seconds so words aren't cut in half.
export function splitAudio(audio, sr = 16000, len = 30, search = 3) {
  const chunks = [];
  const win = Math.floor(0.1 * sr);
  let start = 0;
  while (audio.length - start > len * sr) {
    const end = start + len * sr;
    let best = end, min = Infinity;
    for (let s = end - search * sr; s + win <= end; s += win) {
      let e = 0;
      for (let i = s; i < s + win; i++) e += audio[i] * audio[i];
      if (e < min) { min = e; best = s + win / 2; }
    }
    chunks.push(audio.subarray(start, best));
    start = best;
  }
  chunks.push(audio.subarray(start));
  return chunks;
}

// Float32 samples -> 32kbps mono MP3 (8x smaller than WAV, so uploads are fast). Needs the lamejs global.
export function encodeMp3(s, sr = 16000) {
  const enc = new lamejs.Mp3Encoder(1, sr, 32);
  const pcm = Int16Array.from(s, x => Math.max(-1, Math.min(1, x)) * 0x7fff);
  const out = [];
  for (let i = 0; i < pcm.length; i += 1152) out.push(enc.encodeBuffer(pcm.subarray(i, i + 1152)));
  out.push(enc.flush());
  return new Blob(out, { type: 'audio/mpeg' });
}
