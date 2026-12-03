import path from 'node:path';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { getSong, getAsset, getSongTakeAudioSource } from './repository.mjs';
import { getSongAudioSource } from './audio-repository.mjs';
import { listMusicReferences } from './phase-a-repository.mjs';
import { createAudioTranscriptionAttempts } from './audio-transcription-attempts.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { createContinuationJobStore } from './continuation-job-store.mjs';
import { createContinuationJobs } from './continuation-jobs.mjs';
import { continuationCoordinatorReady } from './continuation-worker-supervisor.mjs';

let singleton;
export async function configuredContinuationRuntime(env = process.env) {
  if (singleton) return singleton;
  if (env.CONTROL_CONTINUATION_ENABLED !== undefined && !['true', 'false'].includes(env.CONTROL_CONTINUATION_ENABLED)) throw new Error('CONTROL_CONTINUATION_ENABLED must be true or false.');
  const store = createContinuationJobStore({ production: config.production, rootDirectory: path.resolve(env.CONTROL_CONTINUATION_SPOOL ?? 'work/continuation-jobs'),
    storageAccount: config.storageAccount, storageContainer: config.storageContainer, credential: azureCredential() });
  const jobs = createContinuationJobs({ store, enabled: env.CONTROL_CONTINUATION_ENABLED === 'true', coordinatorReady: worker => continuationCoordinatorReady({ host: config.workerHost, port: config.workerPort, workerId: worker.workerId }) });
  const attempts = createAudioTranscriptionAttempts();
  let savedResultRecovery;
  async function recoveryService() {
    if (savedResultRecovery) return savedResultRecovery;
    const [{ BlobServiceClient }, { createContinuationTransferStore, createContinuationJobTransport }, { loadContinuationWorkerConfig },
      { createContinuationSavedResultRecovery }] = await Promise.all([import('@azure/storage-blob'), import('./continuation-job-transport.mjs'),
        import('./continuation-worker-config.mjs'), import('./continuation-saved-result-recovery.mjs')]);
    const runtime = await loadContinuationWorkerConfig(env), credential = azureCredential();
    const container = new BlobServiceClient(`https://${config.storageAccount}.blob.core.windows.net`, credential).getContainerClient(config.storageContainer);
    // Recovery only receives read methods; a defensive store prohibits any
    // incidental request or GPU-slot write from this API process.
    const transfer = createContinuationTransferStore(container), denied = () => { throw new Error('Saved-result inspection cannot mutate transport or GPU admission.'); };
    const transport = createContinuationJobTransport(runtime, { store: { read: transfer.read, create: denied },
      slotStore: { readVersioned: denied, compareAndSwap: denied, create: denied }, credential });
    savedResultRecovery = createContinuationSavedResultRecovery({ jobs, inspectSavedResult: transport.inspectSavedResult, loadSavedResult: transport.loadSavedResult, getAsset, getSongAudioSource });
    return savedResultRecovery;
  }
  const recovery = Object.fromEntries(['observe', 'check', 'recover'].map(name => [name, async (...args) => (await recoveryService())[name](...args)]));
  singleton = { jobs, recovery, getSong, getAsset, getSongAudioSource, getSongTakeAudioSource, getSongPlan, listMusicReferences,
    readTranscriptionAttempt: request => attempts.read(request), localDevelopment: !config.production };
  return singleton;
}
