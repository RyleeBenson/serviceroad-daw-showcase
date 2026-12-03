import { open } from 'node:fs/promises';

export function wavMetadata(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Audio artifact is not a RIFF/WAVE file.');
  }
  let offset = 12;
  let sampleRateHz = 0;
  let channels = 0;
  let byteRate = 0;
  let dataBytes = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > buffer.length) throw new Error('WAVE chunk exceeds the artifact length.');
    if (id === 'fmt ' && size >= 16) {
      channels = buffer.readUInt16LE(start + 2);
      sampleRateHz = buffer.readUInt32LE(start + 4);
      byteRate = buffer.readUInt32LE(start + 8);
    } else if (id === 'data') {
      dataBytes = size;
    }
    offset = start + size + (size & 1);
  }
  if (!channels || !sampleRateHz || !byteRate || !dataBytes) throw new Error('WAVE metadata is incomplete.');
  return { sampleRateHz, channels, durationMs: Number((dataBytes / byteRate * 1000).toFixed(3)) };
}

export async function wavMetadataFromFile(path) {
  const file = await open(path, 'r');
  try {
    const head = Buffer.alloc(12);
    const readHead = await file.read(head, 0, head.length, 0);
    if (readHead.bytesRead !== 12 || head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('Audio artifact is not a RIFF/WAVE file.');
    }
    let offset = 12;
    let sampleRateHz = 0;
    let channels = 0;
    let byteRate = 0;
    let dataBytes = 0;
    const chunk = Buffer.alloc(8);
    while (offset + 8 <= readHead.bytesRead + (await file.stat()).size) {
      const read = await file.read(chunk, 0, 8, offset);
      if (read.bytesRead !== 8) break;
      const id = chunk.toString('ascii', 0, 4);
      const size = chunk.readUInt32LE(4);
      const start = offset + 8;
      if (id === 'fmt ') {
        const fmt = Buffer.alloc(Math.min(size, 64));
        const fmtRead = await file.read(fmt, 0, fmt.length, start);
        if (fmtRead.bytesRead >= 16) {
          channels = fmt.readUInt16LE(2);
          sampleRateHz = fmt.readUInt32LE(4);
          byteRate = fmt.readUInt32LE(8);
        }
      } else if (id === 'data') {
        dataBytes = size;
      }
      offset = start + size + (size & 1);
      if (channels && sampleRateHz && byteRate && dataBytes) break;
    }
    if (!channels || !sampleRateHz || !byteRate || !dataBytes) throw new Error('WAVE metadata is incomplete.');
    return { sampleRateHz, channels, durationMs: Number((dataBytes / byteRate * 1000).toFixed(3)) };
  } finally {
    await file.close();
  }
}
