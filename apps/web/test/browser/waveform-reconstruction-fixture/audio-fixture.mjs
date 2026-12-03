// Test data only. The synthetic mode is a transport/browser fixture, never model output.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export const FIXTURE_FRAMES = 1474496;
export const FIXTURE_RATE = 48000;
export const PRIVATE_G06_HASHES = Object.freeze({
  original: 'aa061cae25572dfbfcd9a6a67bd25f03d1bd584daf88e9bb14b21a845968fc9a',
  output: 'e810e40dd7999b0006fe2517d788039072b0a0fbf4939ce9d36f4ef238f9257a'
});
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** Generate sparse low-level marker impulses, not music. No network, files, or model. */
export function makeTransportWav(kind = 'input') {
  if (!['input','output'].includes(kind)) throw new Error('Unknown transport fixture kind.');
  const floating = kind === 'output', bits = floating ? 32 : 16, channels = 2, frameBytes = channels * bits / 8;
  const bytes = Buffer.alloc(44 + FIXTURE_FRAMES * frameBytes);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(floating ? 3 : 1, 20); bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(FIXTURE_RATE, 24); bytes.writeUInt32LE(FIXTURE_RATE * frameBytes, 28);
  bytes.writeUInt16LE(frameBytes, 32); bytes.writeUInt16LE(bits, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let frame = 0; frame < FIXTURE_FRAMES; frame += 24000) {
    const offset = 44 + frame * frameBytes;
    if (floating) { bytes.writeFloatLE(-1 / 128, offset); bytes.writeFloatLE(1 / 256, offset + 4); }
    else { bytes.writeInt16LE(512, offset); bytes.writeInt16LE(-256, offset + 2); }
  }
  return bytes;
}

/** Validate the actual RIFF data, then derive frame count/duration and interleaved channel peaks. */
export function inspectFixtureWav(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.toString('ascii',0,4) !== 'RIFF' || bytes.toString('ascii',8,12) !== 'WAVE' || bytes.readUInt32LE(4) + 8 !== bytes.length) throw new Error('Invalid fixture RIFF/WAVE size or signature.');
  let format, data;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const name = bytes.toString('ascii',offset,offset+4), length = bytes.readUInt32LE(offset+4), begin = offset+8;
    if (begin + length > bytes.length) throw new Error('Truncated fixture WAV chunk.');
    if (name === 'fmt ') {
      if (format || length < 16) throw new Error('Invalid fixture format chunk.');
      format = { code:bytes.readUInt16LE(begin), channels:bytes.readUInt16LE(begin+2), sampleRateHz:bytes.readUInt32LE(begin+4), byteRate:bytes.readUInt32LE(begin+8), frameBytes:bytes.readUInt16LE(begin+12), bits:bytes.readUInt16LE(begin+14) };
    }
    if (name === 'data') { if (data) throw new Error('Duplicate fixture data chunk.'); data = bytes.subarray(begin,begin+length); }
    offset = begin + length + (length % 2);
  }
  if (!format || !data || !((format.code===1 && format.bits===16)||(format.code===3 && format.bits===32)) || format.channels!==2 || format.sampleRateHz!==FIXTURE_RATE || format.frameBytes!==format.channels*format.bits/8 || format.byteRate!==format.sampleRateHz*format.frameBytes || data.length%format.frameBytes) throw new Error('Unsupported or inconsistent fixture PCM format.');
  const sampleCount = data.length / format.frameBytes;
  if (sampleCount !== FIXTURE_FRAMES) throw new Error('Fixture must contain exactly the documented frame count.');
  const samplesPerBin = Math.ceil(sampleCount / 100), minMax = [];
  for (let start=0; start<sampleCount; start+=samplesPerBin) {
    for (let channel=0; channel<format.channels; channel++) {
      let min=Infinity,max=-Infinity;
      for (let frame=start; frame<Math.min(sampleCount,start+samplesPerBin); frame++) {
        const offset=frame*format.frameBytes+channel*format.bits/8;
        const value=format.code===1?data.readInt16LE(offset)/32768:data.readFloatLE(offset);
        if (!Number.isFinite(value)) throw new Error('Fixture contains non-finite PCM.');
        min=Math.min(min,value); max=Math.max(max,value);
      }
      minMax.push(min,max);
    }
  }
  return { formatCode:format.code, bits:format.bits, channels:format.channels, sampleRateHz:format.sampleRateHz, sampleCount, durationMs:sampleCount/format.sampleRateHz*1000, byteCount:bytes.length, sha256:sha256(bytes), waveformLevels:[{samplesPerBin,minMax}] };
}

/** Explicit mode selection prevents CI from silently loading or substituting private audio. */
export async function loadWaveformFixture({ args = [], env = process.env, readBytes = readFile } = {}) {
  if (args.some(arg => arg !== '--synthetic-transport') || args.length > 1) throw new Error('Use --synthetic-transport, or provide both exact private G06 audio paths with no mode flag.');
  const synthetic = args.includes('--synthetic-transport');
  const originalPath = env.SERVICE_ROAD_WAVEFORM_ORIGINAL, outputPath = env.SERVICE_ROAD_WAVEFORM_RESULT;
  if (synthetic && (originalPath || outputPath)) throw new Error('Synthetic transport mode does not accept private audio paths. Unset both path variables before running CI transport tests.');
  if (!synthetic && (!originalPath || !outputPath)) throw new Error('Private G06 mode requires both SERVICE_ROAD_WAVEFORM_ORIGINAL and SERVICE_ROAD_WAVEFORM_RESULT. CI must explicitly use --synthetic-transport. No audio was loaded.');
  const original = synthetic ? makeTransportWav('input') : await readBytes(originalPath);
  const reconstruction = synthetic ? makeTransportWav('output') : await readBytes(outputPath);
  if (!synthetic && (sha256(original)!==PRIVATE_G06_HASHES.original || sha256(reconstruction)!==PRIVATE_G06_HASHES.output)) throw new Error('Private G06 audio SHA-256 mismatch. No synthetic fallback is allowed.');
  const originalInfo = inspectFixtureWav(original), outputInfo = inspectFixtureWav(reconstruction);
  if (originalInfo.formatCode!==1 || outputInfo.formatCode!==3) throw new Error('Expected PCM16 input and float32 output for this fixture contract.');
  return {
    mode:synthetic?'synthetic-transport':'private-g06', synthetic, original, reconstruction, originalInfo, outputInfo,
    sourceFilename:synthetic?'SYNTHETIC-TRANSPORT-ONLY-source.wav':'G06-Switchyard-Signal-Full-original.wav',
    style:synthetic?'Synthetic transport fixture only. Sparse non-musical marker impulses. No inference or musical quality claim.':'Electronic dance instrumental at 126 BPM with an identifiable synth hook, firm kick and bass separation, deliberate build and drop contrast, and a resolved DJ outro. No voices, chants, spoken words, or implied singer.',
    evidenceScope:synthetic?'Synthetic transport-only browser coverage. Deterministic PCM marker files and mocked jobs; no private G06 audio, engine inference, persistence acceptance or musical-quality evidence.':'Private G06 offline browser coverage. Exact retained audio hashes and mocked jobs; no live engine, persistence acceptance or new listening approval.'
  };
}
