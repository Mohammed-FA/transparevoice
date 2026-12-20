import assert from 'node:assert';
import { readId3 } from './id3.js';

const be32 = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const safe = (n) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
const frame = (ver, id, body) => [...id].map((c) => c.charCodeAt(0)).concat(ver === 4 ? safe(body.length) : be32(body.length), [0, 0], body);
const tag = (ver, frames) => { const body = frames.flat(); return new Uint8Array([0x49, 0x44, 0x33, ver, 0, 0, ...safe(body.length + 20), ...body, ...new Array(20).fill(0)]).buffer; };
const utf8 = (s) => [3, ...new TextEncoder().encode(s)];
const utf16 = (s) => [1, 0xff, 0xfe, ...[...s].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])];

// v2.4, UTF-8 Arabic text and a cover
const img = [0xff, 0xd8, 0xff, 1, 2, 3];
const t4 = readId3(tag(4, [frame(4, 'TIT2', utf8('موسيقى هادئة')), frame(4, 'TPE1', utf8('فنان')), frame(4, 'APIC', [0, ...new TextEncoder().encode('image/jpeg'), 0, 3, 0, ...img])]));
assert.equal(t4.title, 'موسيقى هادئة');
assert.equal(t4.artist, 'فنان');
assert.equal(t4.cover.type, 'image/jpeg');
assert.deepEqual([...new Uint8Array(await t4.cover.arrayBuffer())], img, 'cover bytes after mime, type and description');

// v2.3, UTF-16 with BOM, UTF-16 cover description
const t3 = readId3(tag(3, [frame(3, 'TALB', utf16('Album')), frame(3, 'TIT2', utf16('Song')), frame(3, 'APIC', [1, ...new TextEncoder().encode('png'), 0, 3, 0x41, 0, 0, 0, 9, 9])]));
assert.equal(t3.album, 'Album');
assert.equal(t3.title, 'Song');
assert.equal(t3.cover.type, 'image/png');
assert.deepEqual([...new Uint8Array(await t3.cover.arrayBuffer())], [9, 9]);

assert.deepEqual(readId3(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]).buffer), {}, 'no tag');
assert.deepEqual(readId3(new ArrayBuffer(3)), {}, 'too short');
console.log('id3 ok');
