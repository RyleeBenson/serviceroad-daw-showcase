// Installed byte identity and process-loader readiness only. No model inference,
// synthetic fixture, musical acceptance or historical qualification is claimed.
import { readFile, writeFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { sha256Hex } from '../src/domain.mjs';
import { STEM_MODEL, STEM_NATIVE_SOURCE_COMMIT, STEM_SIX_PATCH_SHA256, stemModelSpec } from '../src/stem-models.mjs';

const index = process.argv.indexOf('--root'), root = process.argv[index + 1];
if (index < 0 || !path.isAbsolute(root ?? '')) throw new Error('An absolute installed stem root is required.');
const cliPath = path.join(root, 'bin/audiocpp_cli'), modelPath = path.join(root, 'models/htdemucs-f16.gguf');
const [binary, model, sourceCommit] = await Promise.all([readFile(cliPath), readFile(modelPath), readFile(path.join(root, 'source/commit.txt'), 'utf8')]);
if (sha256Hex(model) !== STEM_MODEL.sha256 || model.length !== STEM_MODEL.bytes || sourceCommit.trim() !== STEM_NATIVE_SOURCE_COMMIT) throw new Error('Installed separator source/model identity mismatch.');
let patch;
try { patch = (await readFile(path.join(root, 'source/htdemucs-six.patch.sha256'), 'utf8')).trim(); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
if (patch !== undefined) {
  if (patch !== STEM_SIX_PATCH_SHA256 || sha256Hex(await readFile(path.join(root, 'source/htdemucs-six.patch'))) !== STEM_SIX_PATCH_SHA256) throw new Error('Installed separator native backport identity mismatch.');
  const six = stemModelSpec('htdemucs_6s').model, bytes = await readFile(path.join(root, 'models/htdemucs-6stems-f16.gguf'));
  if (sha256Hex(bytes) !== six.sha256 || bytes.length !== six.bytes) throw new Error('Installed six-stem model identity mismatch.');
}
const run = promisify(execFile);
const loader = await run('/usr/bin/ldd', [cliPath], { timeout: 10000, maxBuffer: 65536 });
if (/not found/.test(loader.stdout + loader.stderr)) throw new Error('The installed separator has unresolved shared-library dependencies.');
const toolIdentity = {};
for (const [name, binaryPath] of [['ffmpeg', '/usr/bin/ffmpeg'], ['ffprobe', '/usr/bin/ffprobe']]) {
  const bytes = await readFile(binaryPath); await stat(binaryPath);
  const result = await run(binaryPath, ['-version'], { timeout: 10000, maxBuffer: 65536 });
  toolIdentity[name] = { path: binaryPath, sha256: sha256Hex(bytes), version: result.stdout.split('\n')[0] };
}
const runtime = { schemaVersion: 1, version: 'audio.cpp-0.8.1-serviceroad-stems', backend: 'cpu', cliPath,
  cliSha256: sha256Hex(binary), modelPath, ffmpegPath: toolIdentity.ffmpeg.path, ffprobePath: toolIdentity.ffprobe.path,
  toolIdentity, sourceCommit: sourceCommit.trim(), model: STEM_MODEL,
  qualification: { state: 'packaged_provisional', policy: 'serviceroad-stem-provisional-v1',
    runtimeIdentityVerified: true, sharedLibrariesResolved: true, inferenceExecuted: false,
    allFourStemsValid: false, musicalAcceptance: 'unreviewed',
    priorEvidence: 'September 28 macOS Metal one-second synthetic inference is historical evidence only; it does not qualify this Linux CPU binary.',
    outputAdmission: 'Every actual call must produce four finite float WAVs with exact normalized frame equality and measured reconstruction evidence.' } };
const variants = patch === undefined ? [{ file: 'runtime.json', value: runtime }] : ['htdemucs', 'htdemucs_6s'].map(modelName => {
  const spec = stemModelSpec(modelName);
  return { file: modelName === 'htdemucs' ? 'runtime.json' : 'runtime-six.json', value: {
    ...runtime, version: 'audio.cpp-0.8.1-serviceroad-stem-variants', modelName, nativeFamily: spec.nativeFamily, stemNames: [...spec.names],
    sourcePatchSha256: patch, model: spec.model, modelPath: path.join(root, 'models', path.basename(spec.model.file)),
    qualification: { state: 'packaged_provisional', policy: 'serviceroad-stem-variants-provisional-v2',
      runtimeIdentityVerified: true, sharedLibrariesResolved: true, inferenceExecuted: false,
      musicalAcceptance: 'unreviewed',
      outputAdmission: `Every actual call must produce exactly ${spec.names.join(', ')} as finite float WAVs with exact normalized frame equality and all-${spec.names.length} measured reconstruction evidence.` }
  } };
});
for (const variant of variants) await writeFile(path.join(root, variant.file), JSON.stringify(variant.value, null, 2) + '\n', { flag: 'wx' });
process.stdout.write(JSON.stringify({ packaged: true, cliSha256: runtime.cliSha256,
  variants: variants.map(({ value }) => ({ modelName: value.modelName ?? 'htdemucs', modelSha256: value.model.sha256 })),
  inferenceExecuted: false, musicalAcceptance: 'unreviewed' }) + '\n');
