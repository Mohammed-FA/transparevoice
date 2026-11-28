import assert from 'node:assert';
import { splitAudio } from './split.js';
const sr = 16000, a = new Float32Array(sr * 75).fill(0.5);
a.fill(0, sr * 28, sr * 28.3); // quiet gap just before the 30s mark
const c = splitAudio(a);
assert.equal(c.reduce((s, x) => s + x.length, 0), a.length, 'no samples lost');
assert.ok(c.every(x => x.length <= sr * 30), 'chunks <= 30s');
assert.ok(Math.abs(c[0].length / sr - 28.15) < 0.15, 'cut lands in the quiet gap');
assert.equal(splitAudio(new Float32Array(sr * 5)).length, 1, 'short audio = 1 chunk');
console.log('split ok', c.map(x => (x.length / sr).toFixed(2)));
