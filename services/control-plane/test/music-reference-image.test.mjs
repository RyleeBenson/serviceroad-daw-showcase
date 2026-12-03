import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeMusicReference } from '../src/music-reference-analysis.mjs';
import { analyzeLunaScoreImagePage, buildLunaImageScoreRequest } from '../src/music-reference-image.mjs';

const songId = '9ecbf29f-5a07-4d4a-bac0-ec266e473fdc';
const assetId = '135c832c-3f72-49aa-a466-c4396c80d246';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultPython = path.join(repoRoot, 'work', 'reference-analysis-venv', 'bin', 'python');
const python = process.env.CONTROL_REFERENCE_ANALYSIS_PYTHON || defaultPython;

function extraction(pageNumber) {
  return {
    pageNumber,
    status: 'partially_readable',
    measures: [{
      measureNumber: 4,
      staff: 'treble',
      bounds: { x: 0.1, y: 0.2, width: 0.7, height: 0.15 },
      ambiguity: 'Second accidental is faint.',
      events: [{
        kind: 'note', pitchName: 'C4', midi: 60, chordSymbol: null, midiPitches: [],
        startWholeNotes: { numerator: 0, denominator: 1 },
        durationWholeNotes: { numerator: 1, denominator: 8 },
        bounds: { x: 0.2, y: 0.22, width: 0.02, height: 0.02 },
        confidence: 0.76, ambiguity: null
      }]
    }],
    ambiguities: ['One accidental may be a natural sign.']
  };
}

function mockLuna(calls = []) {
  return async request => {
    calls.push(request);
    return { value: extraction(request.input.pageNumber), evidence: { providerRequestId: `mock-${request.input.pageNumber}`, output: extraction(request.input.pageNumber) } };
  };
}

function writeWav(seconds = 6, sampleRateHz = 22050) {
  const frameCount = seconds * sampleRateHz;
  const pcm = Buffer.alloc(frameCount * 2);
  for (let frame = 0; frame < frameCount; frame += 1) {
    const beatPhase = (frame / sampleRateHz) % 0.5;
    const envelope = beatPhase < 0.24 ? 0.55 : 0.03;
    const sample = Math.round(Math.sin(2 * Math.PI * 110 * frame / sampleRateHz) * envelope * 32767);
    pcm.writeInt16LE(sample, frame * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRateHz, 24); header.writeUInt32LE(sampleRateHz * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

test('Luna image request binds the original/page hashes and never invokes a provider itself', () => {
  const imageBytes = Buffer.from('fake png bytes');
  const request = buildLunaImageScoreRequest({ imageBytes, contentType: 'image/png', sourceSha256: 'a'.repeat(64), pageNumber: 3 });
  assert.equal(request.model, 'gpt-6-luna');
  assert.equal(request.reasoningEffort, 'max');
  assert.equal(request.store, false);
  assert.equal(request.input.pageNumber, 3);
  assert.equal(request.pageImageSha256, sha(imageBytes));
  assert.equal(request.content[1].type, 'input_image');
  assert.match(request.content[1].image_url, /^data:image\/png;base64,/);
  assert.match(request.instructions, /Do not infer or complete obscured notes/);
});

test('Luna score adapter preserves page/measure and source coordinates as review-required evidence', async () => {
  const imageBytes = Buffer.from('fake image bytes');
  const calls = [];
  const snapshot = { kind: 'score', songId, assetId, sha256: sha(imageBytes), contentType: 'image/png', fileName: 'page.png' };
  const result = await analyzeMusicReference({ snapshot, bytes: imageBytes }, { invokeLuna: mockLuna(calls) });
  assert.equal(calls.length, 1);
  assert.equal(result.kind, 'music_reference_analysis');
  assert.equal(result.sourceSha256, sha(imageBytes));
  assert.equal(result.pages[0].pageNumber, 1);
  assert.equal(result.pages[0].extraction.measures[0].measureNumber, 4);
  assert.deepEqual(result.pages[0].extraction.measures[0].events[0].sourceLocation, { page: 1, measure: 4, staff: 'treble' });
  assert.equal(result.pages[0].reviewState, 'needs_review');
  assert.equal(result.pages[0].claims.exactScoreTranscribed, false);
  assert.match(result.pages[0].providerEvidenceSha256, /^[0-9a-f]{64}$/);
  assert.match(result.analysisEvidenceSha256, /^[0-9a-f]{64}$/);
});

test('Luna score adapter rejects mismatched page identity and out-of-page coordinates', async () => {
  const imageBytes = Buffer.from('fake image bytes');
  const malformed = async () => ({ value: { ...extraction(2), pageNumber: 2 }, evidence: {} });
  await assert.rejects(analyzeLunaScorePageForTest(imageBytes, malformed), /pageNumber/);
  const badCoordinates = async () => {
    const value = extraction(1);
    value.measures[0].bounds.x = 0.8;
    value.measures[0].bounds.width = 0.4;
    return { value, evidence: {} };
  };
  await assert.rejects(analyzeLunaScorePageForTest(imageBytes, badCoordinates), /extends beyond/);
});

test('score analysis failures retain per-page provider evidence and a digest for recovery', async () => {
  const imageBytes = Buffer.from('fake image bytes');
  const snapshot = { kind: 'score', songId, assetId, sha256: sha(imageBytes), contentType: 'image/png' };
  const failure = async () => {
    const error = new Error('Invalid extracted coordinates.');
    error.details = { evidence: { providerRequestId: 'failed-page-evidence', output: { malformed: true } } };
    throw error;
  };
  await assert.rejects(analyzeMusicReference({ snapshot, bytes: imageBytes }, { invokeLuna: failure }), error => {
    assert.equal(error.referenceAnalysisEvidence.failedPage, 1);
    assert.equal(error.referenceAnalysisEvidence.providerEvidence.providerRequestId, 'failed-page-evidence');
    assert.match(error.referenceAnalysisEvidenceSha256, /^[0-9a-f]{64}$/);
    return true;
  });
});

async function analyzeLunaScorePageForTest(imageBytes, invoke) {
  return analyzeLunaScoreImagePage({ imageBytes, contentType: 'image/png', sourceSha256: 'b'.repeat(64), pageNumber: 1 }, { invoke });
}

test('PDF score analysis rasterizes each page and invokes Luna per page with retained evidence', async t => {
  const probe = spawnSync(python, ['-c', 'import fitz; print(fitz.VersionBind)'], { encoding: 'utf8' });
  if (process.env.CONTROL_REFERENCE_ANALYSIS_PYTHON) assert.equal(probe.status, 0, `Configured Python must run PyMuPDF: ${probe.stderr || probe.error || probe.signal}`);
  if (probe.status !== 0) { t.skip(`PyMuPDF is unavailable in the reference-analysis Python environment: ${probe.stderr?.trim() || probe.error?.message || 'unknown error'}`); return; }
  const pdfBytes = execFileSync(python, ['-c', 'import fitz,sys; d=fitz.open(); d.new_page(); d.new_page(); sys.stdout.buffer.write(d.tobytes())']);
  const calls = [];
  const snapshot = { kind: 'score', songId, assetId, sha256: sha(pdfBytes), contentType: 'application/pdf', fileName: 'score.pdf' };
  const result = await analyzeMusicReference({ snapshot, bytes: pdfBytes }, { invokeLuna: mockLuna(calls), pythonBinary: python });
  assert.equal(result.pages.length, 2);
  assert.equal(calls.length, 2);
  assert.deepEqual(result.pages.map(page => page.pageNumber), [1, 2]);
  assert.deepEqual(result.pages.map(page => page.sourceLocation.measures), [[4], [4]]);
  assert.ok(result.evidence.pages.every(page => page.providerEvidence.providerRequestId.startsWith('mock-')));
  assert.equal(result.reviewState, 'needs_review');
});

test('local audio analysis decodes and slices exact source samples without changing the original', async t => {
  const probe = spawnSync(python, ['-c', 'import librosa; assert librosa.__version__ == "1.0.0"'], { encoding: 'utf8' });
  if (process.env.CONTROL_REFERENCE_ANALYSIS_PYTHON) assert.equal(probe.status, 0, `Configured Python must run pinned librosa: ${probe.stderr || probe.error || probe.signal}`);
  if (probe.status !== 0) { t.skip(`Pinned librosa 1.0.0 is unavailable in the reference-analysis Python environment: ${probe.stderr?.trim() || probe.error?.message || 'unknown error'}`); return; }
  const bytes = writeWav();
  const originalHash = sha(bytes);
  const startSample = 2205;
  const endSample = 110250 + startSample;
  const snapshot = {
    kind: 'audio', songId, assetId, sha256: originalHash, contentType: 'audio/wav', fileName: 'tone.wav',
    startSample: String(startSample), endSample: String(endSample), sampleRateHz: 22050,
    intendedRole: 'groove reference'
  };
  const result = await analyzeMusicReference({ snapshot, bytes }, { pythonBinary: python });
  assert.equal(result.sourceSha256, originalHash);
  assert.deepEqual(result.selection, { startSample: String(startSample), endSample: String(endSample), sampleRateHz: 22050 });
  assert.equal(result.analysis.library.version, '1.0.0');
  assert.equal(result.analysis.sourceSha256, originalHash);
  assert.equal(result.analysis.claims.transcribedNotes, false);
  assert.equal(result.analysis.claims.transcribedLyrics, false);
  assert.match(result.analysisEvidenceSha256, /^[0-9a-f]{64}$/);
  assert.equal(sha(bytes), originalHash);
  assert.equal(result.reviewState, 'needs_review');
});
