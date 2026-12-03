import { createSharedGpuSlotStore } from './shared-gpu-execution-slot.mjs';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { BlobServiceClient } from '@azure/storage-blob';
import { config, requireBlobConfig } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { configuredContinuationRuntime } from './continuation-runtime.mjs';
import { createContinuationTransferStore, createContinuationJobTransport } from './continuation-job-transport.mjs';
import { runContinuationJob } from './continuation-worker-core.mjs';
import { getAsset, getSongTakeAudioSource, importCompletedGeneration, getGenerationResult } from './repository.mjs';
import { listMusicReferences } from './phase-a-repository.mjs';
import { createAudioTranscriptionAttempts } from './audio-transcription-attempts.mjs';
import { getSongAudioSource } from './audio-repository.mjs';
import { probeAndAnalyzeAudio } from './audio-dsp.mjs';
import { downloadBlob } from './blob.mjs';
import { persistAsset } from './asset-store.mjs';
import { retainContinuationResult, finalizeContinuationResult } from './continuation-result.mjs';
import { loadContinuationWorkerConfig } from './continuation-worker-config.mjs';

// Separate CPU coordinator process. Nothing runs from an HTTP request handler.
// Existing identity only; there is no signup, credential or infrastructure creation.
requireBlobConfig();
const runtime = await loadContinuationWorkerConfig();
const credential = azureCredential(), container = new BlobServiceClient(`https://${config.storageAccount}.blob.core.windows.net`, credential).getContainerClient(config.storageContainer);
const { jobs } = await configuredContinuationRuntime();
const transport = createContinuationJobTransport(runtime, { store: createContinuationTransferStore(container), slotStore: createSharedGpuSlotStore(container), credential,
  sourceDependencies: { getAsset, getSongAudioSource, getSongTakeAudioSource, listMusicReferences, attempts: createAudioTranscriptionAttempts(), downloadBlob, analyzeAudio: probeAndAnalyzeAudio } });
const workerId = `${hostname()}:${process.pid}:${randomUUID()}`;
const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort(Object.assign(new Error('Continuation coordinator is stopping; remote work remains recoverable.'), { code: 'continuation_worker_shutdown' })));
let readiness = await transport.qualify();
await jobs.reportWorker({ workerId, runtime: readiness, ready: true });
process.send?.({ type: 'continuation-ready', workerId });
let reporting = false;
const timer = setInterval(async () => { if (reporting) return; reporting = true; try { await jobs.reportWorker({ workerId, runtime: readiness, ready: true }); } catch { process.send?.({ type: 'continuation-not-ready' }); controller.abort(Object.assign(new Error('Continuation ledger heartbeat was lost.'), { code: 'continuation_lease_lost' })); } finally { reporting = false; } }, 20000);
try {
  while (!controller.signal.aborted) {
    // Reconcile either lane's saved GPU owner even after its result was saved
    // or its coordinator restarted. Failure preserves ownership, never /start.
    await transport.reconcileGpuSlot().catch(() => {});
    const claim = await jobs.claim(workerId) ?? await jobs.claimSavedResultRecovery(workerId) ?? await jobs.claimRecovery(workerId);
    if (!claim) { await new Promise(resolve => setTimeout(resolve, 5000)); continue; }
    const result = await runContinuationJob({ jobs, claim, signal: controller.signal, execute: claim.recoveryMode === 'saved_result_only' ? undefined : transport.execute, restoreSavedResult: transport.loadSavedResult,
      retainResult: (job, result) => retainContinuationResult(job, result, { persistAsset }),
      finalize: (job, retained) => finalizeContinuationResult(job, retained, { importCompletedGeneration, getGenerationResult, getAsset, getSongAudioSource }) });
    process.stdout.write(`continuation_job=${claim.id} status=${result.status}\n`);
    if (result.status === 'recovery_required' && !controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 15000));
  }
} finally { clearInterval(timer); process.send?.({ type: 'continuation-not-ready' }); await jobs.reportWorker({ workerId, runtime: readiness, ready: false }).catch(() => {}); }
