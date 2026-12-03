import path from 'node:path';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { getSong, getAsset } from './repository.mjs';
import { getSongWaveformSource } from './audio-repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { createWaveformJobStore } from './waveform-job-store.mjs';
import { createWaveformJobs } from './waveform-jobs.mjs';
import { waveformCoordinatorReady } from './waveform-worker-supervisor.mjs';
import { createWaveformDispatchGuard } from './waveform-dispatch-guard.mjs';

let singleton;
export async function configuredWaveformRuntime(env = process.env) {
  if (singleton) return singleton;
  if (env.CONTROL_WAVEFORM_ENABLED !== undefined && !['true', 'false'].includes(env.CONTROL_WAVEFORM_ENABLED)) throw new Error('CONTROL_WAVEFORM_ENABLED must be true or false.');
  const store = createWaveformJobStore({ production: config.production, rootDirectory: path.resolve(env.CONTROL_WAVEFORM_SPOOL ?? 'work/waveform-jobs'),
    storageAccount: config.storageAccount, storageContainer: config.storageContainer, credential: azureCredential() });
  const financialBudget = createWaveformDispatchGuard({ getCostMetadata: () => env.CONTROL_WAVEFORM_BUDGET_POLICY_JSON, readJob: key => jobs.readFinancialJob(key) });
  const jobs = createWaveformJobs({ store, enabled: env.CONTROL_WAVEFORM_ENABLED === 'true', financialBudget, coordinatorReady: worker => waveformCoordinatorReady({ host: config.workerHost, port: config.workerPort, workerId: worker.workerId }) });
  singleton = { jobs, financialBudget, getSong, getAsset, getSongWaveformSource, getSongPlan, localDevelopment: !config.production };
  return singleton;
}


