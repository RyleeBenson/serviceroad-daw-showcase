import { gzipSync, gunzipSync } from 'node:zlib';

export const SQL_JSON_WIRE_MAX_BYTES = 512 * 1024 * 1024;

// Conservative zlib deflateBound expansion plus the fixed gzip header/trailer.
// Keep this separate from the uncompressed cap so valid incompressible payloads
// can round-trip without allowing unbounded compressed input.
export function sqlJsonWireMaxCompressedBytes(maxBytes = SQL_JSON_WIRE_MAX_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 2 || maxBytes > SQL_JSON_WIRE_MAX_BYTES) {
    throw new SqlJsonWireError('SQL JSON wire byte limit is outside the supported bounds.');
  }
  return maxBytes + Math.ceil(maxBytes / 8) + Math.ceil(maxBytes / 64) + 23;
}

export class SqlJsonWireError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'SqlJsonWireError';
  }
}

const utf16Decoder = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true });

export function encodeSqlJsonWireText(text, { maxBytes = SQL_JSON_WIRE_MAX_BYTES } = {}) {
  if (typeof text !== 'string') throw new SqlJsonWireError('SQL JSON wire input must be a string.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 2 || maxBytes > SQL_JSON_WIRE_MAX_BYTES) {
    throw new SqlJsonWireError('SQL JSON wire byte limit is outside the supported bounds.');
  }
  if (text.length * 2 > maxBytes) throw new SqlJsonWireError(`SQL JSON wire input exceeds the ${maxBytes}-byte uncompressed limit.`);
  const raw = Buffer.from(text, 'utf16le');
  if (raw.byteLength > maxBytes) throw new SqlJsonWireError(`SQL JSON wire input exceeds the ${maxBytes}-byte uncompressed limit.`);
  try {
    const decoded = utf16Decoder.decode(raw);
    if (decoded !== text) throw new SqlJsonWireError('SQL JSON wire input cannot be represented losslessly as UTF-16LE.');
  } catch (cause) {
    if (cause instanceof SqlJsonWireError) throw cause;
    throw new SqlJsonWireError('SQL JSON wire input contains invalid UTF-16 text.', { cause });
  }
  const gzip = gzipSync(raw);
  if (gzip.byteLength > sqlJsonWireMaxCompressedBytes(maxBytes)) {
    throw new SqlJsonWireError('SQL JSON wire output exceeds the bounded gzip size.');
  }
  return gzip;
}

export function decodeSqlJsonWireText(gzipBytes, { maxBytes = SQL_JSON_WIRE_MAX_BYTES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 2 || maxBytes > SQL_JSON_WIRE_MAX_BYTES) {
    throw new SqlJsonWireError('SQL JSON wire byte limit is outside the supported bounds.');
  }
  if (!(Buffer.isBuffer(gzipBytes) || gzipBytes instanceof Uint8Array)) {
    throw new SqlJsonWireError('SQL JSON wire payload must be a binary buffer.');
  }
  if (gzipBytes.byteLength === 0 || gzipBytes.byteLength > sqlJsonWireMaxCompressedBytes(maxBytes)) {
    throw new SqlJsonWireError('SQL JSON wire payload has an invalid compressed length.');
  }
  let raw;
  try {
    raw = gunzipSync(gzipBytes, { maxOutputLength: maxBytes });
  } catch (cause) {
    throw new SqlJsonWireError('SQL JSON wire payload is not a valid bounded gzip stream.', { cause });
  }
  if (raw.byteLength % 2 !== 0) throw new SqlJsonWireError('SQL JSON wire payload has an odd UTF-16LE byte length.');
  try {
    return utf16Decoder.decode(raw);
  } catch (cause) {
    throw new SqlJsonWireError('SQL JSON wire payload contains invalid UTF-16LE bytes.', { cause });
  }
}
