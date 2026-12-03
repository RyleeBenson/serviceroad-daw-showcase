import { localAudioCommand, localAudioExitError } from './local-audio-capacity.mjs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { probeAndAnalyzeAudio } from './audio-dsp.mjs';
import { analyzeLunaScoreImagePage } from './music-reference-image.mjs';
import { stableJson } from './domain.mjs';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const audioRunnerPath = path.resolve(moduleDir, '../scripts/reference-analysis.py');
const pdfRunnerPath = path.resolve(moduleDir, '../scripts/reference-analysis-pdf.py');
const defaultPythonPath = path.resolve(moduleDir, '../work/reference-analysis-venv/bin/python');
const sourceShaPattern = /^[0-9a-f]{64}$/i;

function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function invalid(pathname, message) { throw new TypeError(`${pathname}: ${message}`); }

function capture(binary, args, { timeoutMs = 120_000, maxStdoutBytes = 2 * 1024 * 1024, maxStderrBytes = 64 * 1024, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const command = localAudioCommand(binary, args, { timeoutMs });
    const child = spawn(command.binary, command.args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    const stdout = [];
    const stderr = [];
    let stdoutLength = 0;
    let stderrLength = 0;
    let spawnError = null;
    let overflow = null;
    const timer = setTimeout(() => { overflow = new Error(`${path.basename(binary)} exceeded ${timeoutMs} ms.`); child.kill('SIGKILL'); }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', chunk => {
      stdoutLength += chunk.length;
      if (stdoutLength > maxStdoutBytes) { overflow = new Error(`${path.basename(binary)} stdout exceeded ${maxStdoutBytes} bytes.`); child.kill('SIGKILL'); return; }
      stdout.push(chunk);
    });
    child.stderr.on('data', chunk => {
      if (stderrLength < maxStderrBytes) {
        const saved = chunk.subarray(0, maxStderrBytes - stderrLength);
        stderr.push(saved);
        stderrLength += saved.length;
      }
    });
    child.once('error', error => { spawnError = error; });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (spawnError || overflow || code !== 0) {
        const detail = Buffer.concat(stderr).toString('utf8').trim();
        reject((!overflow && !spawnError && localAudioExitError(code, { binary, diagnostic: detail, signal })) || new Error(overflow?.message || spawnError?.message || `${path.basename(binary)} exited ${code ?? signal}${detail ? `: ${detail}` : ''}`, { cause: spawnError }));
        return;
      }
      resolve(Buffer.concat(stdout, stdoutLength));
    });
  });
}

function normalizeSource(snapshot, bytes) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) invalid('snapshot', 'must be a stored music-reference snapshot.');
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) invalid('bytes', 'must contain the linked original asset bytes.');
  const originalBytes = Buffer.from(bytes);
  const actualSha = sha256(originalBytes);
  const expectedSha = snapshot.sourceAsset?.sha256 || snapshot.originalSha256 || snapshot.sha256;
  if (typeof expectedSha !== 'string' || !sourceShaPattern.test(expectedSha) || expectedSha.toLowerCase() !== actualSha) {
    invalid('bytes', 'do not match the original asset SHA-256 in this snapshot.');
  }
  const source = {
    songId: snapshot.songId || snapshot.sourceAsset?.songId || null,
    assetId: snapshot.assetId || snapshot.sourceAsset?.assetId || null,
    sha256: actualSha,
    contentType: String(snapshot.contentType || snapshot.sourceAsset?.contentType || '').split(';')[0].trim().toLowerCase(),
    fileName: snapshot.fileName || snapshot.sourceAsset?.fileName || null,
  };
  const selection = snapshot.selection || (snapshot.startSample != null || snapshot.endSample != null
    ? { startSample: snapshot.startSample, endSample: snapshot.endSample, sampleRateHz: snapshot.sampleRateHz }
    : null);
  return { snapshot, originalBytes, actualSha, source, selection };
}

function normalizeSelection(selection) {
  if (!selection || typeof selection !== 'object') invalid('snapshot.selection', 'audio analysis requires explicit source sample bounds.');
  const startSample = String(selection.startSample);
  const endSample = String(selection.endSample);
  if (!/^(?:0|[1-9]\d*)$/.test(startSample) || !/^(?:0|[1-9]\d*)$/.test(endSample) || BigInt(endSample) <= BigInt(startSample)) {
    invalid('snapshot.selection', 'must contain a non-empty half-open sample range with exact integer bounds.');
  }
  if (BigInt(endSample) > BigInt(Number.MAX_SAFE_INTEGER)) invalid('snapshot.selection.endSample', 'exceeds the exact sample-index range supported by the local decoder.');
  if (!Number.isSafeInteger(selection.sampleRateHz) || selection.sampleRateHz < 1 || selection.sampleRateHz > 768_000) {
    invalid('snapshot.selection.sampleRateHz', 'must be an integer in [1,768000].');
  }
  return { startSample, endSample, sampleRateHz: selection.sampleRateHz };
}

async function analyzeAudioReference(sourceInfo, { ffmpegBinary, pythonBinary, timeoutMs } = {}) {
  if (!sourceInfo.source.contentType.startsWith('audio/')) invalid('snapshot.contentType', 'audio analysis requires an audio source asset.');
  const selection = normalizeSelection(sourceInfo.selection);
  const tempDir = await mkdtemp(path.join(tmpdir(), 'service-road-music-reference-'));
  const sourcePath = path.join(tempDir, 'source.bin');
  const slicePath = path.join(tempDir, 'selected-reference.wav');
  try {
    await writeFile(sourcePath, sourceInfo.originalBytes, { mode: 0o600, flag: 'wx' });
    const sourceAudio = await probeAndAnalyzeAudio(sourcePath, { maxBins: 1 });
    if (sourceAudio.sampleRateHz !== selection.sampleRateHz) invalid('snapshot.selection.sampleRateHz', `must match the source's decoded sample rate ${sourceAudio.sampleRateHz} Hz.`);
    if (BigInt(selection.endSample) > BigInt(sourceAudio.sampleCount)) invalid('snapshot.selection.endSample', 'extends beyond the decoded original source.');

    const ffmpeg = ffmpegBinary || process.env.SERVICE_ROAD_FFMPEG || 'ffmpeg';
    await capture(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-n',
      '-i', sourcePath,
      '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-af', `atrim=start_sample=${selection.startSample}:end_sample=${selection.endSample},asetpts=PTS-STARTPTS`,
      '-ac', '1', '-ar', '22050', '-c:a', 'pcm_s16le',
      '-fflags', '+bitexact', '-flags:a', '+bitexact', '-f', 'wav', slicePath
    ], { timeoutMs: timeoutMs ?? 120_000, maxStdoutBytes: 1024 });
    const slice = await probeAndAnalyzeAudio(slicePath, { maxBins: 1 });
    if (slice.sampleRateHz !== 22050 || slice.channels !== 1) invalid('analysisSlice', 'FFmpeg did not produce the expected mono 22050 Hz analysis input.');
    const sliceBytes = await readFile(slicePath);
    const sliceSha256 = sha256(sliceBytes);
    const python = pythonBinary || process.env.CONTROL_REFERENCE_ANALYSIS_PYTHON || defaultPythonPath;
    const runnerOutput = await capture(python, [
      audioRunnerPath,
      '--input', slicePath,
      '--source-sha256', sourceInfo.actualSha,
      '--slice-sha256', sliceSha256,
      '--source-start-sample', selection.startSample,
      '--source-end-sample', selection.endSample,
      '--source-sample-rate-hz', String(selection.sampleRateHz),
      '--source-offset-seconds', String(Number(selection.startSample) / selection.sampleRateHz)
    ], {
      timeoutMs: timeoutMs ?? 120_000,
      maxStdoutBytes: 5 * 1024 * 1024,
      // Concurrent librosa/Numba compilation can leave shared gufunc caches
      // that SIGSEGV on later loads. Keep compiled artifacts local to this
      // analysis, including when the parent supplies a shared NUMBA_CACHE_DIR.
      // The enclosing finally removes the cache on success, failure or timeout.
      env: { ...process.env, NUMBA_CACHE_DIR: path.join(tempDir, 'numba-cache'), PYTHONFAULTHANDLER: '1' }
    });
    let analysis;
    try { analysis = JSON.parse(runnerOutput.toString('utf8')); }
    catch (cause) { throw new Error('Local librosa runner returned invalid JSON.', { cause }); }
    if (analysis.sourceSha256 !== sourceInfo.actualSha || analysis.analysisInputSha256 !== sliceSha256) {
      invalid('analysis', 'local result source or decoded-slice hash does not match the verified inputs.');
    }
    const evidence = {
      algorithmVersion: analysis.analysisVersion,
      library: analysis.library,
      sourceSha256: sourceInfo.actualSha,
      sourceSelection: selection,
      originalDecodedSource: {
        sampleRateHz: sourceAudio.sampleRateHz,
        channels: sourceAudio.channels,
        sampleCount: String(sourceAudio.sampleCount),
        durationMs: sourceAudio.durationMs,
        ffmpegVersion: sourceAudio.ffmpegVersion
      },
      decodedSliceSha256: sliceSha256,
      decodedSlice: { sampleRateHz: slice.sampleRateHz, channels: slice.channels, sampleCount: String(slice.sampleCount), ffmpegVersion: slice.ffmpegVersion },
      output: analysis
    };
    const analysisEvidenceSha256 = sha256(Buffer.from(stableJson(evidence), 'utf8'));
    return {
      schemaVersion: 1,
      kind: 'music_reference_analysis',
      analysisType: 'audio_feature_guidance',
      source: sourceInfo.source,
      sourceSha256: sourceInfo.actualSha,
      selection,
      intendedRole: sourceInfo.snapshot.intendedRole || null,
      analysis,
      analysisEvidenceSha256,
      evidence,
      reviewState: 'needs_review'
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function rasterizePdf(originalBytes, { pythonBinary, tempDir } = {}) {
  const sourcePath = path.join(tempDir, 'source-score.pdf');
  const outputDirectory = path.join(tempDir, 'raster-pages');
  await writeFile(sourcePath, originalBytes, { mode: 0o600, flag: 'wx' });
  const python = pythonBinary || process.env.CONTROL_REFERENCE_ANALYSIS_PYTHON || defaultPythonPath;
  const output = await capture(python, [pdfRunnerPath, '--input', sourcePath, '--output-dir', outputDirectory], { timeoutMs: 120_000, maxStdoutBytes: 256 * 1024 });
  let parsed;
  try { parsed = JSON.parse(output.toString('utf8')); }
  catch (cause) { throw new Error('PDF rasterizer returned invalid JSON.', { cause }); }
  if (!Array.isArray(parsed.pages) || parsed.pages.length < 1 || parsed.pages.length > 24) invalid('PDF.pages', 'must contain 1 to 24 rasterized pages.');
  const pages = [];
  for (const page of parsed.pages) {
    const pageBytes = await readFile(page.path);
    if (sha256(pageBytes) !== page.sha256) invalid(`PDF.page[${page.pageNumber}]`, 'raster image hash does not match its evidence record.');
    pages.push({ pageNumber: page.pageNumber, imageBytes: pageBytes, imageSha256: page.sha256, width: page.width, height: page.height, dpi: page.dpi });
  }
  return pages;
}

async function analyzeScoreReference(sourceInfo, dependencies = {}) {
  const type = sourceInfo.source.contentType;
  if (type !== 'application/pdf' && !type.startsWith('image/')) invalid('snapshot.contentType', 'score analysis requires an image or PDF source asset.');
  const sourceBytes = sourceInfo.originalBytes;
  const tempDir = await mkdtemp(path.join(tmpdir(), 'service-road-score-reference-'));
  try {
    const pages = type === 'application/pdf'
      ? await rasterizePdf(sourceBytes, { pythonBinary: dependencies.pythonBinary, tempDir })
      : [{ pageNumber: 1, imageBytes: sourceBytes, imageSha256: sourceInfo.actualSha, width: null, height: null, dpi: null }];
    const results = [];
    for (const page of pages) {
      let result;
      try {
        result = await analyzeLunaScoreImagePage({
          imageBytes: page.imageBytes,
          contentType: type === 'application/pdf' ? 'image/png' : type,
          sourceSha256: sourceInfo.actualSha,
          pageNumber: page.pageNumber,
          pageImageSha256: page.imageSha256
        }, { invoke: dependencies.invokeLuna });
      } catch (error) {
        const providerEvidence = error.providerEvidence || error.details?.evidence || null;
        const partialEvidence = {
          sourceSha256: sourceInfo.actualSha,
          sourceContentType: type,
          completedPages: results,
          failedPage: page.pageNumber,
          providerEvidence,
          providerEvidenceSha256: error.providerEvidenceSha256 || null
        };
        error.referenceAnalysisEvidence = partialEvidence;
        error.referenceAnalysisEvidenceSha256 = sha256(Buffer.from(stableJson(partialEvidence), 'utf8'));
        throw error;
      }
      results.push({
        ...result,
        raster: { width: page.width, height: page.height, dpi: page.dpi },
        sourceLocation: { page: page.pageNumber, measures: result.extraction.measures.map(measure => measure.measureNumber) }
      });
    }
    const evidence = {
      sourceSha256: sourceInfo.actualSha,
      sourceContentType: type,
      pages: results.map(({ providerEvidence, ...page }) => ({ ...page, providerEvidence })),
      rasterizer: type === 'application/pdf' ? { name: 'PyMuPDF', scriptVersion: 'service-road-pdf-reference-v1', dpi: pages[0]?.dpi ?? 144 } : null
    };
    const analysisEvidenceSha256 = sha256(Buffer.from(stableJson(evidence), 'utf8'));
    return {
      schemaVersion: 1,
      kind: 'music_reference_analysis',
      analysisType: 'score_image_extraction',
      source: sourceInfo.source,
      sourceSha256: sourceInfo.actualSha,
      intendedRole: sourceInfo.snapshot.intendedRole || null,
      pages: results,
      analysisEvidenceSha256,
      evidence,
      reviewState: 'needs_review',
      claims: { exactSourcePreserved: true, exactScoreTranscribed: false, humanMusicalReviewRecorded: false }
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/** Analyze one already-stored immutable audio or score snapshot; never mutates bytes or source state. */
export async function analyzeMusicReference({ snapshot, bytes }, dependencies = {}) {
  const sourceInfo = normalizeSource(snapshot, bytes);
  if (snapshot.kind === 'audio') return analyzeAudioReference(sourceInfo, dependencies);
  if (snapshot.kind === 'score') return analyzeScoreReference(sourceInfo, dependencies);
  invalid('snapshot.kind', 'analysis accepts audio references or image/PDF score references only.');
}
