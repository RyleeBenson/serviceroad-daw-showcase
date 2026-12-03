import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { sha256Hex } from '../src/domain.mjs';
import { decodeSqlJsonWireText, encodeSqlJsonWireText, SqlJsonWireError, sqlJsonWireMaxCompressedBytes } from '../src/sql-json-wire.mjs';

test('SQL JSON wire preserves exact UTF-16LE JSON text including Unicode', () => {
  const text = '{"title":"café — 雪 — 𝄞 — 🎧","lyrics":"naïve"}';
  const encoded = encodeSqlJsonWireText(text);
  const decoded = decodeSqlJsonWireText(encoded);
  assert.equal(decoded, text);
  assert.equal(sha256Hex(Buffer.from(decoded, 'utf16le')), sha256Hex(Buffer.from(text, 'utf16le')));
  assert.deepEqual(JSON.parse(decoded), JSON.parse(text));
});

test('SQL JSON wire returns exact legacy JSON text without reserializing it', () => {
  const text = '{ "z": 1, "a": 2 }';
  const decoded = decodeSqlJsonWireText(encodeSqlJsonWireText(text));
  assert.equal(decoded, text);
  assert.notEqual(decoded, JSON.stringify(JSON.parse(text)));
});

test('SQL JSON wire rejects corrupted and non-gzip buffers', () => {
  assert.throws(() => decodeSqlJsonWireText(Buffer.from('not gzip')), SqlJsonWireError);
  const corrupted = gzipSync(Buffer.from('{}', 'utf16le'));
  corrupted[corrupted.length - 5] ^= 0xff;
  assert.throws(() => decodeSqlJsonWireText(corrupted), SqlJsonWireError);
});

test('SQL JSON wire rejects odd-length and malformed UTF-16LE', () => {
  assert.throws(() => decodeSqlJsonWireText(gzipSync(Buffer.from([0x7b]))), /odd UTF-16LE/);
  assert.throws(() => decodeSqlJsonWireText(gzipSync(Buffer.from([0x00, 0xd8]))), /invalid UTF-16LE/);
  assert.throws(() => encodeSqlJsonWireText('\ud800'), /invalid UTF-16/);
});

test('SQL JSON wire bounds decompression before allocating oversized output', () => {
  const encoded = gzipSync(Buffer.alloc(1024, 0x20));
  assert.throws(() => decodeSqlJsonWireText(encoded, { maxBytes: 128 }), /bounded gzip/);
  assert.throws(() => encodeSqlJsonWireText('a'.repeat(100), { maxBytes: 32 }), /uncompressed limit/);
});

test('SQL JSON wire round-trips high-entropy text when gzip framing exceeds the raw byte limit', () => {
  let seed = 0x12345678;
  const text = Array.from({ length: 128 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return String.fromCodePoint(0x4e00 + (seed % 0x5000));
  }).join('');
  const encoded = encodeSqlJsonWireText(text, { maxBytes: 256 });
  assert.equal(Buffer.byteLength(text, 'utf16le'), 256);
  assert.ok(encoded.byteLength > 256);
  assert.ok(encoded.byteLength <= sqlJsonWireMaxCompressedBytes(256));
  assert.equal(decodeSqlJsonWireText(encoded, { maxBytes: 256 }), text);
});

test('SQL JSON wire rejects compressed inputs beyond its bounded gzip ceiling', () => {
  const maxBytes = 128;
  const limit = sqlJsonWireMaxCompressedBytes(maxBytes);
  const smallGzip = gzipSync(Buffer.from('{}', 'utf16le'));
  const oversized = Buffer.concat([smallGzip, Buffer.alloc(limit - smallGzip.byteLength + 1)]);
  assert.equal(oversized.byteLength, limit + 1);
  assert.throws(() => decodeSqlJsonWireText(oversized, { maxBytes }), /compressed length/);
});
