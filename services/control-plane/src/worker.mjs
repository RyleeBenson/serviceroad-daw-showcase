import { configuredBoundedRendererRoute, executeBoundedRendererClaim } from './renderer-job-execution.mjs';
import { createGenerationResponseEvidence, generationResponseBinding, retainAndParseGenerationResponse } from './generation-response-evidence.mjs';
import { createCoproducerProposalSupervisor } from './coproducer-proposal-supervisor.mjs';
import { assertProviderDispatchEnabled, providerDispatchEnabled, composerDispatchEnabled } from './provider-dispatch.mjs';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { performance } from 'node:perf_hooks';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { config, requireBlobConfig } from './config.mjs';
import { HttpError, newId, parseRendererResponse, rendererRequest, sha256Hex } from './domain.mjs';
import { persistAsset } from './asset-store.mjs';
import { assessRendererOutcomeEvidence, assertRendererSnapshot } from './renderer-snapshot.mjs';
import { acquireWorkerLease, claimNextJob, completeJob, failJob, releaseWorkerLease, renewWorkerLease, setJobRunning } from './repository.mjs';
import { inspectRenderedWav } from './rendered-audio.mjs';
import { createPerformanceWorkerSupervisor } from './performance-worker-supervisor.mjs';
import { createWaveformWorkerSupervisor } from './waveform-worker-supervisor.mjs';
import { createContinuationWorkerSupervisor } from './continuation-worker-supervisor.mjs';
import { createProductionWorkerSupervisor } from './production-worker-supervisor.mjs';
import { createArrangementRenderWorkerSupervisor } from './arrangement-render-worker-supervisor.mjs';
import { createConversationAudioSupervisor } from './conversation-audio-supervisor.mjs';

function logConversationAudioError(error, context = {}) {
  // Only bounded identifier/code tokens enter this log. Never serialize errors,
  // action inputs, outputs, prompts, or arbitrary provider/repository details.
  const token = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : null;
  const fields = [];
  for (const [key, value] of [['song_id', context.songId], ['action_id', context.actionId], ['notice_id', context.noticeId]]) {
    const safe = token(value);
    if (safe) fields.push(`${key}=${safe}`);
  }
  if (['contextual_part', 'recorded_passage_replacement', 'production_stages', 'delegated_composition', 'audio_plan'].includes(context.actionType)) fields.push(`action_type=${context.actionType}`);
  if (['advance', 'record'].includes(context.phase)) fields.push(`phase=${context.phase}`);
  process.stderr.write(`conversation_audio_worker_error=${token(error?.code) || 'conversation_audio_worker_failed'}${fields.length ? ` ${fields.join(' ')}` : ''}\n`);
}

const generationResponseEvidence = createGenerationResponseEvidence();
const workerId = `${hostname()}:${process.pid}:${newId()}`;
const performanceCoordinator = createPerformanceWorkerSupervisor({ shutdownMs: Math.max(1000, config.workerShutdownMs - 2000) });
const waveformCoordinator = createWaveformWorkerSupervisor({ shutdownMs: Math.max(1000, config.workerShutdownMs - 2000) });
const continuationCoordinator = createContinuationWorkerSupervisor({ shutdownMs: Math.max(1000, config.workerShutdownMs - 2000) });
const productionCoordinator = createProductionWorkerSupervisor({ shutdownMs: Math.max(1000, config.workerShutdownMs - 2000), onError: error => process.stderr.write(`producer_worker_error=${String(error?.code || 'production_worker_failed')}\n`) });
const arrangementCoordinator = createArrangementRenderWorkerSupervisor({ shutdownMs: Math.max(1000, config.workerShutdownMs - 2000) });
const conversationCoordinator = createConversationAudioSupervisor({
  shutdownMs: Math.max(1000, config.workerShutdownMs - 2000),
  notifyWorker: async () => { void pump(); return { state: 'acknowledged' }; },
  onError: logConversationAudioError
});
const coproducerCoordinator = createCoproducerProposalSupervisor({ shutdownMs: Math.max(1000, config.workerShutdownMs - 2000),
  notifyWorker: async () => { void pump(); conversationCoordinator.wake(); return { state: 'acknowledged' }; },
  onError: error => process.stderr.write(`coproducer_worker_error=${/^[a-z0-9_]{1,160}$/.test(error?.code ?? '') ? error.code : 'coproducer_worker_failed'}\n`) });
const lockPath = path.resolve('.runtime', 'worker.lock');
let lockHandle;
let isPumping = false;
let pumpAgain = false;
let stopping = false;
let leaseLost = false;
let workerLease;
let notifyServer;
let activeClaim;
let activeInferenceAbort;
let renewalInProgress = false;
let shuttingDown = false;
let leaseRenewTimer;
let pumpRetryTimer;
let pumpRetryDelayMs = 1000;

async function holdSingleWorkerLock() {
  await mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  try {
    lockHandle = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const contents = await readFile(lockPath, 'utf8').catch(() => '');
    const pid = Number(contents.trim().split(/\s+/)[0]);
    let active = false;
    if (Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); active = true; }
      catch (probeError) { if (probeError.code === 'EPERM') active = true; }
    }
    if (active) throw new Error(`Another Service Road worker is active (pid ${pid}).`);
    await rm(lockPath, { force: true });
    lockHandle = await open(lockPath, 'wx', 0o600);
  }
  await lockHandle.writeFile(`${process.pid} ${workerId}\n`);
  await lockHandle.sync();
}

async function releaseWorkerLock() {
  await lockHandle?.close().catch(() => {});
  lockHandle = undefined;
  await rm(lockPath, { force: true }).catch(() => {});
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function startLeaseRenewal() {
  if (leaseRenewTimer || !workerLease || stopping) return;
  leaseRenewTimer = setInterval(() => void renewLease(), Math.floor(config.workerLeaseMs / 3));
  leaseRenewTimer.unref?.();
}

function schedulePumpRetry() {
  if (stopping || !providerDispatchEnabled() || pumpRetryTimer) return;
  const delay = pumpRetryDelayMs;
  pumpRetryDelayMs = Math.min(config.workerRetryMaxMs, pumpRetryDelayMs * 2);
  pumpRetryTimer = setTimeout(() => {
    pumpRetryTimer = undefined;
    void pump();
  }, delay);
  pumpRetryTimer.unref?.();
}

async function rendererJson(url, init = {}) {
  assertProviderDispatchEnabled();
  if (!config.rendererUrl) throw new HttpError(503, 'renderer_not_configured', 'CONTROL_RENDERER_URL is required before work can run.');
  const { responseEvidence, ...fetchInit } = init;
  const response = await fetch(`${config.rendererUrl}${url}`, {
    ...fetchInit,
    signal: init.signal || AbortSignal.timeout(15000),
    headers: { accept: 'application/json', ...(init.headers || {}) }
  });
  if (responseEvidence) {
    const data = await retainAndParseGenerationResponse(response, responseEvidence, generationResponseEvidence);
    return { response, data };
  }
  const text = await response.text();
  if (text.length > 64 * 1024 * 1024) throw new Error('Renderer response exceeded the 64 MiB limit.');
  let data;
  try { data = text ? JSON.parse(text) : null; }
  catch { throw new Error(`Renderer ${url} returned invalid JSON (HTTP ${response.status}).`); }
  return { response, data };
}

async function waitRendererReady() {
  const deadline = Date.now() + config.rendererReadyTimeoutMs;
  let last = 'renderer did not report ready';
  while (Date.now() < deadline && !stopping) {
    try {
      const health = await rendererJson('/health');
      if (!health.response.ok || health.data?.status !== 'ok' || Number(health.data?.models) < 1) {
        last = `health status=${health.data?.status || health.response.status}, models=${health.data?.models ?? 'unknown'}`;
      } else {
        const modelResponse = await rendererJson('/v1/models?include_session_options=true');
        const models = Array.isArray(modelResponse.data?.data) ? modelResponse.data.data : [];
        const q4 = models.find(model => model.id === config.rendererModelId && model.family === 'yue2' && model.loaded === true && JSON.stringify(model.session_options || {}).includes('yue2-3b-q4_0.gguf'));
        if (modelResponse.response.ok && q4) return { health: health.data, model: q4, readyAt: new Date() };
        last = 'pinned YuE2 Q4 model is not loaded';
      }
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await sleep(5000);
  }
  throw new HttpError(503, 'renderer_not_ready', `Renderer did not become ready: ${last}`);
}

async function saveResultAssets(claim, parsed) {
  const common = { generationId: claim.generation.id, generationAttemptId: claim.attemptId, source: parsed.jobProvenance ? 'bounded-t4-renderer-job' : 't4-renderer', ...(parsed.jobProvenance ? { rendererJob: parsed.jobProvenance } : {}) };
  const decodedOutputs = [];
  for (const output of parsed.audioOutputs) {
    decodedOutputs.push(await inspectRenderedWav(output.bytes, {
      sampleRateClaim: output.sampleRate,
      channelsClaim: output.channels
    }));
  }
  const receipt = await persistAsset({
    bytes: parsed.receiptBytes,
    contentType: 'application/json',
    metadata: { role: 'effective_generation_receipt', schemaVersion: parsed.receipt.schema_version },
    provenance: { ...common, rendererRevision: parsed.receipt.renderer_revision, imageDigest: parsed.receipt.image_digest }
  });
  const score = parsed.scoreBytes ? await persistAsset({
    bytes: parsed.scoreBytes,
    contentType: 'text/x-abc; charset=utf-8',
    metadata: { role: 'generated_score', format: 'abc' },
    provenance: { ...common, source: 'generated' }
  }) : null;
  const takes = [];
  for (const [index, output] of parsed.audioOutputs.entries()) {
    const audioMeta = decodedOutputs[index];
    const audio = await persistAsset({
      bytes: output.bytes,
      contentType: 'audio/wav',
      durationMs: audioMeta.durationMs,
      sampleRateHz: audioMeta.sampleRateHz,
      channels: audioMeta.channels,
      metadata: {
        role: 'generated_audio', outputId: output.id, container: 'RIFF/WAVE',
        decodedSampleCount: audioMeta.sampleCount,
        decodeEvidence: { decoder: audioMeta.decoder, version: audioMeta.decoderVersion, sampleRateHz: audioMeta.sampleRateHz, channels: audioMeta.channels }
      },
      provenance: { ...common, rendererRevision: parsed.receipt.renderer_revision, imageDigest: parsed.receipt.image_digest }
    });
    takes.push({
      takeId: newId(),
      scoreId: score ? newId() : null,
      audioAssetId: audio.asset.id,
      scoreAssetId: score?.asset.id || null,
      receiptAssetId: receipt.asset.id,
      name: parsed.audioOutputs.length === 1 ? 'Main take' : `Take ${index + 1}: ${output.id}`
    });
  }
  const wallMs = Number(parsed.timing?.wall_ms ?? parsed.timing?.wall_time_ms ?? parsed.timing?.total_ms ?? 0) || null;
  const audioDurationMs = decodedOutputs[0].durationMs;
  const reportedRtf = Number(parsed.timing?.rtf);
  const rtf = Number.isFinite(reportedRtf) && reportedRtf > 0
    ? reportedRtf
    : wallMs && audioDurationMs ? Number((wallMs / audioDurationMs).toFixed(6)) : null;
  const outcomeEvidence = assessRendererOutcomeEvidence({
    jobStatus: 'succeeded',
    audioOutputCount: parsed.audioOutputs.length,
    audioDurationMs,
    generatedAbcTruncated: parsed.generatedAbcTruncated,
    semanticTruncated: null
  });
  outcomeEvidence.audio.decodeEvidence = {
    method: 'ffmpeg-stream-decode',
    outputs: parsed.audioOutputs.map((output, index) => {
      const { sampleRateHz, channels, sampleCount, durationMs, decoder, decoderVersion } = decodedOutputs[index];
      return { outputId: output.id, sampleRateHz, channels, sampleCount, durationMs, decoder, decoderVersion };
    })
  };
  return {
    takes,
    receipt: parsed.receipt,
    outcomeEvidence,
    wallMs,
    audioDurationMs,
    rtf,
    completedAt: new Date()
  };
}

async function runClaim(claim) {
  let inferencePosted = false;
  try {
    // This comparison must happen before /health or /models: either request can
    // wake a scaled-to-zero GPU container.
    assertRendererSnapshot(claim, {
      modelId: config.rendererModelId,
      backend: 'cuda',
      revision: config.rendererRevision,
      imageDigest: config.rendererImageDigest
    });
    // The bounded route never probes the old HTTP app or scales it up.
    if (configuredBoundedRendererRoute()) {
      if (stopping || leaseLost) throw new HttpError(503, 'worker_stopping', 'Worker stopped before renderer Job dispatch.');
      await setJobRunning(claim);
      if (stopping || leaseLost) throw new HttpError(503, 'worker_stopping', 'Worker stopped before renderer Job dispatch.');
      activeInferenceAbort = new AbortController();
      const parsed = await executeBoundedRendererClaim(claim, {
        signal: activeInferenceAbort.signal,
        onDispatch: view => { inferencePosted = !['not_started', 'not_dispatched'].includes(view.status); }
      });
      const stored = await saveResultAssets(claim, parsed);
      stored.outcomeEvidence.rendererJob = parsed.jobProvenance;
      await completeJob(claim, stored);
      process.stdout.write(`generation_succeeded id=${claim.generation.id} takes=${stored.takes.length}\n`);
      return;
    }
    const ready = await waitRendererReady();
    const submitted = rendererRequest(claim.generation.id, claim.generation.request, config.rendererModelId);
    const submittedHash = submitted.submitted_request_sha256;
    if (submittedHash !== claim.generation.submittedRequestHash) {
      throw new Error('Stored submitted request hash differs from the worker request that would be sent.');
    }
    if (stopping || leaseLost) throw new HttpError(503, 'worker_stopping', 'Worker stopped before renderer dispatch.');
    await setJobRunning(claim);
    if (stopping || leaseLost) throw new HttpError(503, 'worker_stopping', 'Worker stopped before renderer dispatch.');
    const responseEvidence = generationResponseBinding(claim);
    await generationResponseEvidence.start(responseEvidence);
    if (stopping || leaseLost) throw new HttpError(503, 'worker_stopping', 'Worker stopped before renderer dispatch.');
    inferencePosted = true;
    activeInferenceAbort = new AbortController();
    const { response, data } = await rendererJson('/v1/tasks/run', {
      method: 'POST',
      responseEvidence,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(submitted),
      signal: AbortSignal.any([activeInferenceAbort.signal, AbortSignal.timeout(12 * 60 * 1000)])
    });
    if (!response.ok) {
      const error = new HttpError(response.status, 'renderer_request_failed', `Renderer returned HTTP ${response.status}.`);
      error.inferencePosted = inferencePosted;
      throw error;
    }
    const parsed = parseRendererResponse(data, {
      submittedRequestSha256: submittedHash,
      modelId: config.rendererModelId,
      revision: config.rendererRevision,
      digest: config.rendererImageDigest,
      request: claim.generation.request,
      generationId: claim.generation.id
    });
    const stored = await saveResultAssets(claim, parsed);
    stored.readyAt = ready.readyAt;
    await completeJob(claim, stored);
    process.stdout.write(`generation_succeeded id=${claim.generation.id} takes=${stored.takes.length}\n`);
  } catch (error) {
    // Once the renderer POST may have reached the server, no HTTP status proves
    // that inference did not start. Quarantine every such outcome; never turn a
    // renderer-side 4xx/5xx or dropped response into permission to run again.
    const unknown = inferencePosted || error?.inferencePosted === true;
    const code = unknown ? 'outcome_unknown' : error instanceof HttpError ? error.code : 'worker_error';
    const message = error instanceof Error ? error.message : String(error);
    try {
      await failJob(claim, { code, message, outcomeUnknown: unknown });
    } catch (persistenceError) {
      const errorToThrow = persistenceError instanceof Error ? persistenceError : new Error(String(persistenceError));
      errorToThrow.requiresLeaseReconciliation = true;
      throw errorToThrow;
    }
    process.stderr.write(`generation_failed id=${claim.generation.id} code=${code} outcome_unknown=${unknown}\n`);
  } finally {
    activeInferenceAbort = undefined;
  }
}

async function pump() {
  if (stopping || !providerDispatchEnabled()) return;
  if (pumpRetryTimer) {
    clearTimeout(pumpRetryTimer);
    pumpRetryTimer = undefined;
  }
  if (isPumping) {
    pumpAgain = true;
    return;
  }
  isPumping = true;
  let failed = false;
  try {
    if (!workerLease) {
      assertProviderDispatchEnabled();
      workerLease = await acquireWorkerLease(workerId, config.workerLeaseMs);
      workerLease.renewDeadlineMonotonic = performance.now() + workerLease.remainingMs;
      leaseLost = false;
      if (workerLease.quarantinedJobs) process.stderr.write(`interrupted_jobs_quarantined=${workerLease.quarantinedJobs}\n`);
      startLeaseRenewal();
    }
    do {
      pumpAgain = false;
      if (stopping) break;
      assertProviderDispatchEnabled();
      let claim;
      try { claim = await claimNextJob(workerLease); }
      catch (cause) {
        // COMMIT may have succeeded even if its acknowledgement was lost. A
        // second empty scan under this same lease cannot prove there is no
        // starting_renderer row owned by us. Reacquire through fenced SQL
        // reconciliation before another scan; never blindly resubmit an attempt.
        const error = cause instanceof Error ? cause : new Error('Worker claim result is uncertain.');
        if (error.code !== 'worker_lease_lost') error.requiresLeaseReconciliation = true;
        throw error;
      }
      if (claim) {
        activeClaim = claim;
        try { await runClaim(claim); }
        finally { activeClaim = undefined; }
        pumpAgain = true;
      }
    } while (pumpAgain && !stopping);
  } catch (error) {
    failed = true;
    if (error?.requiresLeaseReconciliation) {
      clearInterval(leaseRenewTimer);
      leaseRenewTimer = undefined;
      while (renewalInProgress) await sleep(10);
      const uncertainLease = workerLease;
      workerLease = undefined;
      leaseLost = true;
      if (uncertainLease) {
        try { await releaseWorkerLease(uncertainLease); }
        catch (releaseError) {
          process.stderr.write(`worker_uncertain_lease_release_error=${String(releaseError?.code || releaseError?.message || 'unknown')}\n`);
        }
      }
    } else if (error?.code === 'worker_lease_lost') {
      workerLease = undefined;
      clearInterval(leaseRenewTimer);
      leaseRenewTimer = undefined;
    }
    process.stderr.write(`worker_queue_error=${String(error?.code || error?.message || 'unknown')}\n`);
  } finally {
    if (!stopping && !failed && !activeClaim && !pumpAgain && workerLease) {
      clearInterval(leaseRenewTimer);
      leaseRenewTimer = undefined;
      while (renewalInProgress) await sleep(10);
      const idleLease = workerLease;
      if (idleLease) {
        try {
          const released = await releaseWorkerLease(idleLease);
          if (workerLease === idleLease) workerLease = undefined;
          if (!released) failed = true;
        } catch (error) {
          failed = true;
          process.stderr.write(`worker_idle_lease_release_error=${String(error?.code || error?.message || 'unknown')}\n`);
          startLeaseRenewal();
        }
      }
    }
    isPumping = false;
    if (!failed) pumpRetryDelayMs = 1000;
    if (pumpAgain && !stopping && !failed) {
      pumpAgain = false;
      void pump();
    } else if (failed && !stopping) {
      pumpAgain = false;
      schedulePumpRetry();
    }
    // A successful empty scan and released lease is idle: no SQL polling.
    // New commits, API recovery kicks and worker restart wake this pump.
  }
}

function startNotifyServer() {
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/healthz') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ok', dispatchDisabled: !providerDispatchEnabled(), composerDispatchDisabled: !composerDispatchEnabled(), coproducerCoordinator: coproducerCoordinator.status(), pumping: isPumping, retryPending: Boolean(pumpRetryTimer), performanceCoordinator: performanceCoordinator.status(), waveformCoordinator: waveformCoordinator.status(), continuationCoordinator: continuationCoordinator.status(), productionCoordinator: productionCoordinator.status(), conversationCoordinator: conversationCoordinator.status() }));
      return;
    }
    if (request.method === 'POST' && request.url === '/notify') {
      request.resume();
      if (stopping || (!providerDispatchEnabled() && !composerDispatchEnabled())) {
        response.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ accepted: false, code: stopping ? 'worker_stopping' : 'provider_dispatch_disabled' }));
        return;
      }
      void pump();
      conversationCoordinator.wake();
      coproducerCoordinator.wake();
      response.writeHead(202, { 'content-type': 'application/json' }).end('{"accepted":true}');
      return;
    }
    response.writeHead(404).end();
  });
  server.listen(config.workerPort, config.workerHost, () => process.stdout.write(`worker_notify_listening=${config.workerHost}:${config.workerPort}\n`));
  return server;
}

async function renewLease() {
  if (renewalInProgress || !workerLease) return;
  const lease = workerLease;
  renewalInProgress = true;
  try {
    const renewed = await renewWorkerLease(lease, config.workerLeaseMs);
    if (!renewed) {
      if (workerLease === lease) workerLease = undefined;
      clearInterval(leaseRenewTimer);
      leaseRenewTimer = undefined;
      leaseLost = true;
      activeInferenceAbort?.abort(new Error('Service Road worker lease was taken over.'));
      schedulePumpRetry();
      return;
    }
    lease.expiresAt = renewed.expiresAt;
    lease.renewDeadlineMonotonic = performance.now() + renewed.remainingMs;
  } catch (error) {
    process.stderr.write(`worker_lease_renewal_error=${String(error?.code || error?.message || 'unknown')}\n`);
    if (performance.now() >= lease.renewDeadlineMonotonic) {
      if (workerLease === lease) workerLease = undefined;
      clearInterval(leaseRenewTimer);
      leaseRenewTimer = undefined;
      leaseLost = true;
      activeInferenceAbort?.abort(new Error('Service Road worker lease expired.'));
      schedulePumpRetry();
    }
  } finally {
    renewalInProgress = false;
  }
}

await holdSingleWorkerLock();
try {
  if (providerDispatchEnabled() || composerDispatchEnabled()) requireBlobConfig();
} catch (error) {
  await releaseWorkerLock();
  throw error;
}
if (providerDispatchEnabled() && !config.rendererUrl) process.stderr.write('renderer_url_unset=1; queued generations will fail admission at execution until configured.\n');
notifyServer = startNotifyServer();
void waveformCoordinator.start();
void continuationCoordinator.start();
void performanceCoordinator.start();
productionCoordinator.start();
arrangementCoordinator.start();
conversationCoordinator.start();
coproducerCoordinator.start();
process.stdout.write(`worker_started id=${workerId}\n`);
void pump();

async function shutdown(forceLeaseExpiry = false) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopping = true;
  const waveformStopped = waveformCoordinator.stop();
  const continuationStopped = continuationCoordinator.stop();
  const performanceStopped = performanceCoordinator.stop();
  const productionStopped = productionCoordinator.stop();
  const arrangementStopped = arrangementCoordinator.stop();
  const conversationStopped = conversationCoordinator.stop();
  const coproducerStopped = coproducerCoordinator.stop();
  clearTimeout(pumpRetryTimer);
  pumpRetryTimer = undefined;
  notifyServer?.close();
  activeInferenceAbort?.abort(new Error('Service Road worker is shutting down; renderer outcome must be reconciled.'));
  const deadline = performance.now() + config.workerShutdownMs;
  while ((isPumping || renewalInProgress) && performance.now() < deadline) await sleep(25);
  clearInterval(leaseRenewTimer);
  if (!forceLeaseExpiry && !leaseLost && !activeClaim && workerLease) {
    await releaseWorkerLease(workerLease).catch(error => process.stderr.write(`worker_lease_release_error=${String(error?.code || error?.message || 'unknown')}\n`));
  }
  await releaseWorkerLock();
  await waveformStopped;
  await continuationStopped;
  await performanceStopped;
  await productionStopped;
  await arrangementStopped;
  await conversationStopped;
  await coproducerStopped;
  process.exit(0);
}
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
