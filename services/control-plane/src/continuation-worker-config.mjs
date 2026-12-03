import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { CONTINUATION_ENGINE, continuationHash } from './continuation-contract.mjs';

/** A reviewed artifact can run its first explicitly configured private-Studio
 * acceptance without inventing a prior inference receipt. Observed runtime
 * qualification remains separate and is never inferred from this config. */
function continuationArtifactMatches(config) {
  const q = config?.qualification;
  return config?.device === 'cuda' && config.protocol === CONTINUATION_ENGINE.protocol
    && config.enginePin === continuationHash(CONTINUATION_ENGINE)
    && /^sha256:[a-f0-9]{64}$/.test(config.imageDigest ?? '')
    && ['engineSha256', 'runnerSha256'].every(key => /^[a-f0-9]{64}$/.test(config[key] ?? ''))
    && q?.operation === 'continue_recording' && q.protocol === config.protocol && q.backend === 'cuda' && q.enginePin === config.enginePin
    && ['imageDigest', 'engineSha256', 'runnerSha256'].every(key => q[key] === config[key]);
}
export function continuationRuntimeQualified(config) {
  const q = config?.qualification;
  return continuationArtifactMatches(config) && config.qualified === true && q.stage === 'runtime_verified'
    && /^[a-f0-9]{64}$/.test(q.receiptSha256 ?? '')
    && ['sourcePrefixValidated', 'newSemanticsValidated', 'fullOutputValidated', 'suffixValidated'].every(key => q[key] === true);
}
export function continuationDispatchAuthorized(config) {
  return continuationArtifactMatches(config) && (continuationRuntimeQualified(config)
    || config.executionMode === 'private_studio_acceptance' && config.artifactReviewed === true
      && config.qualification.stage === 'artifact_reviewed');
}
export function assertContinuationQualification(config) {
  if (!continuationDispatchAuthorized(config)) throw new Error('A separately reviewed continuation artifact and explicit acceptance mode or observed runtime receipt are required. Reconstruction readiness is insufficient.');
  return config;
}
/** Server-owned noncredential configuration. Loading never calls Azure. */
export async function loadContinuationWorkerConfig(env = process.env, { read = readFile } = {}) {
  const inline = env.CONTROL_CONTINUATION_RUNTIME_JSON, file = env.CONTROL_CONTINUATION_RUNTIME_FILE;
  if (inline && file) throw new Error('Use exactly one continuation runtime JSON source.');
  if (!inline && !file) throw new Error('A reviewed continuation runtime configuration is required.');
  const bytes = inline ? Buffer.from(inline) : await read(file);
  if (bytes.length > 65536) throw new Error('Continuation runtime configuration exceeds 64 KiB.');
  const config = assertContinuationQualification(JSON.parse(bytes));
  if (!/^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft\.App\/jobs\/[A-Za-z0-9-]+$/i.test(config.jobResourceId ?? '') || !config.jobTemplate) throw new Error('A reviewed existing continuation job and execution template are required.');
  for (const key of ['workRoot', 'ffmpegPath']) if (!path.isAbsolute(config[key] ?? '')) throw new Error(`An absolute continuation ${key} is required.`);
  if (config.attention !== undefined && !['eager', 'flash'].includes(config.attention) || config.threads !== undefined && (!Number.isSafeInteger(config.threads) || config.threads < 1 || config.threads > 64) || config.keepModels !== undefined && typeof config.keepModels !== 'boolean' || config.narSteps !== undefined && (!Number.isSafeInteger(config.narSteps) || config.narSteps < 1 || config.narSteps > 0xffffffff)) throw new Error('Invalid effective continuation device or runtime controls.');
  if (config.pollMs !== undefined && (!Number.isInteger(config.pollMs) || config.pollMs < 1000 || config.pollMs > 30000)) throw new Error('Continuation polling must be between one and thirty seconds.');
  return config;
}
