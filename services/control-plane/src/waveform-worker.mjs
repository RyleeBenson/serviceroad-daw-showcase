import { createSharedGpuSlotStore } from './shared-gpu-execution-slot.mjs';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { BlobServiceClient } from '@azure/storage-blob';
import { config, requireBlobConfig } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { configuredWaveformRuntime } from './waveform-runtime.mjs';
import { createWaveformTransferStore, createWaveformJobTransport } from './waveform-job-transport.mjs';
import { runWaveformJob } from './waveform-worker-core.mjs';
import { getAsset, importCompletedGeneration, getGenerationResult } from './repository.mjs';
import { getSongWaveformSource } from './audio-repository.mjs';
import { probeAndAnalyzeAudio } from './audio-dsp.mjs';
import { downloadBlob } from './blob.mjs';
import { persistAsset } from './asset-store.mjs';
import { retainWaveformResult, finalizeWaveformResult } from './waveform-result.mjs';
import { loadWaveformWorkerConfig } from './waveform-worker-config.mjs';

// Separate CPU coordinator process. Nothing runs from an HTTP request handler.
// Existing identity only; there is no signup, credential or infrastructure creation.
requireBlobConfig();
const runtime = await loadWaveformWorkerConfig();
const credential = azureCredential(), container = new BlobServiceClient(`https://${config.storageAccount}.blob.core.windows.net`, credential).getContainerClient(config.storageContainer);
const { jobs, financialBudget } = await configuredWaveformRuntime();
const transport = createWaveformJobTransport(runtime, { store: createWaveformTransferStore(container), slotStore: createSharedGpuSlotStore(container), credential, financialBudget,
  sourceDependencies: { getAsset, getSongWaveformSource, downloadBlob, analyzeAudio: probeAndAnalyzeAudio } });
const workerId = `${hostname()}:${process.pid}:${randomUUID()}`;
const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort(Object.assign(new Error('Waveform coordinator is stopping; remote work remains recoverable.'), { code: 'waveform_worker_shutdown' })));
let readiness = await transport.qualify();
await jobs.reportWorker({ workerId, runtime: readiness, ready: true });
process.send?.({ type: 'waveform-ready', workerId });
let reporting = false;
const timer = setInterval(async () => { if (reporting) return; reporting = true; try { await jobs.reportWorker({ workerId, runtime: readiness, ready: true }); } catch { process.send?.({ type: 'waveform-not-ready' }); controller.abort(Object.assign(new Error('Waveform ledger heartbeat was lost.'), { code: 'waveform_lease_lost' })); } finally { reporting = false; } }, 20000);
try {
  while (!controller.signal.aborted) {
    // Reconcile either lane's saved GPU owner even after its result was saved
    // or its coordinator restarted. Failure preserves ownership, never /start.
    await transport.reconcileGpuSlot().catch(() => {});
    const claim = await jobs.claim(workerId) ?? await jobs.claimRecovery(workerId);
    if (!claim) { await new Promise(resolve => setTimeout(resolve, 5000)); continue; }
    const result = await runWaveformJob({ jobs, claim, signal: controller.signal, execute: transport.execute,
      retainResult: (job, result) => retainWaveformResult(job, result, { persistAsset }),
      finalize: (job, retained) => finalizeWaveformResult(job, retained, { importCompletedGeneration, getGenerationResult, getAsset, getSongWaveformSource }) });
    process.stdout.write(`waveform_job=${claim.id} status=${result.status}\n`);
    if (result.status === 'recovery_required' && !controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 15000));
  }
} finally { clearInterval(timer); process.send?.({ type: 'waveform-not-ready' }); await jobs.reportWorker({ workerId, runtime: readiness, ready: false }).catch(() => {}); }

