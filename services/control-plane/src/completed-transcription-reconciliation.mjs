import { requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { audioTranscriptionAttemptIdentity } from './audio-transcription-identity.mjs';
import { createAudioTranscriptionAttempts } from './audio-transcription-attempts.mjs';
import { createConfiguredAudioTranscriptionRuntime } from './audio-transcription-runtime.mjs';
import { createTranscriptionJobStore } from './audio-transcription-job-store.mjs';
import { TRANSCRIPTION_JOB_ADMISSION_NAME, TRANSCRIPTION_JOB_TRANSPORT } from './audio-transcription-job-transport.mjs';
import { parseAudioTranscriptionResponse } from './audio-transcription-provider.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => stableJson(a) === stableJson(b);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const terminalStates = new Set(['Succeeded', 'Failed', 'Stopped']);
const fail = code => { throw Object.assign(new Error('Completed transcription admission needs exact saved execution reconciliation.'), { code }); };

async function readAdmission(store) {
  const record = await store.readVersioned(TRANSCRIPTION_JOB_ADMISSION_NAME, { maxBytes: 1024 * 1024 });
  if (!record) return { owner: null };
  let value;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(record.bytes)); }
  catch { fail('transcription_admission_invalid'); }
  if (!value || value.schemaVersion !== 1 || value.transport !== TRANSCRIPTION_JOB_TRANSPORT || !Object.hasOwn(value, 'owner')
    || Object.keys(value).some(key => !['schemaVersion', 'transport', 'owner'].includes(key))) fail('transcription_admission_invalid');
  if (value.owner === null) return { owner: null };
  const owner = value.owner;
  if (!owner || typeof owner !== 'object' || Array.isArray(owner)
    || Object.keys(owner).length !== 5 || Object.keys(owner).some(key => !['identity', 'inputSha256', 'claimNonce', 'manifestSha256', 'jobResourceId'].includes(key))
    || !digest(owner.inputSha256) || !digest(owner.manifestSha256)
    || typeof owner.jobResourceId !== 'string') fail('transcription_admission_invalid');
  let identity;
  try { identity = audioTranscriptionAttemptIdentity(owner.identity); }
  catch { fail('transcription_admission_invalid'); }
  if (!same(identity, owner.identity) || hash(identity) !== owner.inputSha256
    || owner.claimNonce !== requireUuid(owner.claimNonce, 'claimNonce')
    || identity.options?.transport !== TRANSCRIPTION_JOB_TRANSPORT) fail('transcription_admission_invalid');
  return { owner };
}

/** One bounded pass for the existing worker supervisor, never a new job queue.
 * Only an immutable completed result is eligible. Neither the existence of that
 * result nor an old terminal receipt is termination proof: the configured
 * transport observes ARM, then its normal recovery path rechecks and CAS-releases
 * the exact owner. This function has no dispatch, cancellation, parsing, source
 * attachment, musical action advancement or owner-expiry fallback. */
export async function reconcileCompletedTranscriptionAdmission({
  env = process.env,
  store,
  runtimeFactory = createConfiguredAudioTranscriptionRuntime,
  attemptsFactory = createAudioTranscriptionAttempts
} = {}) {
  if ((env.CONTROL_TRANSCRIPTION_TRANSPORT || 'http') !== TRANSCRIPTION_JOB_TRANSPORT) {
    return { status: 'not_configured', pending: false };
  }
  store ??= createTranscriptionJobStore();
  const before = await readAdmission(store);
  if (!before.owner) return { status: 'idle', pending: false };
  const owner = before.owner;
  // Dispatch may be false. No runtime field is reconstructed from the slot:
  // the old exact server-owned resource/provider/template pins must still match.
  if (owner.jobResourceId !== env.CONTROL_TRANSCRIPTION_JOB_RESOURCE_ID) fail('transcription_admission_configuration_mismatch');
  const runtime = await runtimeFactory(env, { store });
  if (!runtime.jobTransport?.configured || !runtime.provider?.identity
    || hash(runtime.provider.identity) !== owner.identity.providerConfigSha256
    || !same(runtime.provider.identity, owner.identity.options.providerIdentity)) fail('transcription_admission_configuration_mismatch');
  // No provider function is supplied; this helper cannot start an inference.
  const attempts = attemptsFactory({ jobTransport: runtime.jobTransport });
  const request = { songId: owner.identity.songId, requestId: owner.identity.requestId };
  let saved = await attempts.read({ ...request, identity: owner.identity, observeExecution: false });
  // A response that failed validation reads as unknown until its execution is observed;
  // observing is a read of ARM only and cannot start or repeat anything.
  if (saved.status !== 'completed') saved = await attempts.read({ ...request, identity: owner.identity });
  // A failed or cancelled attempt (e.g. a response that failed validation while its
  // job was still shutting down) also holds the slot until its run is terminal.
  // A response that came back but nobody collected (closed tab, direct API call) is
  // collected here exactly as the recover route does: parse the retained bytes, no inference.
  const finished = ['completed', 'failed', 'cancelled', 'response_available'].includes(saved.status);
  if (!finished) return { status: 'awaiting_completed_receipt', pending: true };
  if (!same(saved.identity, owner.identity)) fail('transcription_admission_attempt_mismatch');
  const observed = await runtime.jobTransport.observe(owner);
  if (observed.manifestSha256 !== owner.manifestSha256) fail('transcription_admission_manifest_mismatch');
  if (observed.terminalVerified !== true || observed.execution?.terminalVerified !== true
    || !terminalStates.has(observed.execution.status)) {
    return { status: 'awaiting_terminal_execution', pending: true, executionStatus: observed.execution?.status ?? 'Unknown' };
  }
  // Neither path calls a parser or provider. The transport checks ARM again
  // immediately before conditional release, so a stale observation or
  // concurrently replaced slot cannot authorize clearing another owner.
  if (saved.status === 'completed') await attempts.recoverResponse(request);
  else if (saved.status === 'response_available') await attempts.recoverResponse({ ...request, parse: (raw, identity) => parseAudioTranscriptionResponse(raw,
    { identity: identity.options.providerIdentity, preparedInput: { receipt: identity.options.preparation }, maxTokens: 5120 }) });
  else await runtime.jobTransport.reconcile(owner);
  const after = await readAdmission(store);
  if (!after.owner) return { status: 'released', pending: false, executionStatus: observed.execution.status };
  if (!same(after.owner, owner)) return { status: 'owner_changed', pending: true };
  // Existing UI lifecycle receipts describe terminal observation, not proof that
  // a CAS succeeded. Only the actual shared admission readback closes this pass.
  return { status: 'terminal_admission_still_owned', pending: true, executionStatus: observed.execution.status };
}
