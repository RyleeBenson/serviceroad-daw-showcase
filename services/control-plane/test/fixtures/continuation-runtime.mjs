import { CONTINUATION_ENGINE, continuationHash } from '../../src/continuation-contract.mjs';
import { stableUuid } from '../../src/domain.mjs';
export function syntheticContinuationRuntime(patch = {}) {
  const config = { syntheticOnly: true, qualified: true, device: 'cuda', protocol: CONTINUATION_ENGINE.protocol, enginePin: continuationHash(CONTINUATION_ENGINE),
    imageDigest: `sha256:${'a'.repeat(64)}`, engineSha256: 'b'.repeat(64), runnerSha256: 'c'.repeat(64),
    jobResourceId: '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/private/providers/Microsoft.App/jobs/existing-job',
    jobTemplate: { containers: [{}] }, workRoot: '/tmp/synthetic-continuation', ffmpegPath: '/usr/bin/ffmpeg', pollMs: 5000 };
  config.qualification = { stage: 'runtime_verified', enginePin: config.enginePin, operation: 'continue_recording', protocol: config.protocol, backend: 'cuda', imageDigest: config.imageDigest,
    engineSha256: config.engineSha256, runnerSha256: config.runnerSha256, receiptSha256: 'd'.repeat(64),
    sourcePrefixValidated: true, newSemanticsValidated: true, fullOutputValidated: true, suffixValidated: true };
  return { ...config, ...patch };
}
export function syntheticContinuationRequest(assetId) {
  return { mode: 'continue_recording', sourceAssetId: assetId, sourceSha256: 'a'.repeat(64),
    sourceRegion: { startSample: 0, endSample: 1474496, sampleRateHz: 48000 }, sourceTakeId: null,
    transcriptionReferenceId: stableUuid('continuation-reference'), transcriptionContentHash: 'e'.repeat(64), transcriptionRequestId: stableUuid('continuation-transcription'),
    style: 'Instrumental piano', lyrics: '[instrumental]', seed: 7, conditioning: { mode: 'abc_prefix' }, extension: { durationSeconds: 30 }, generation: {} };
}
