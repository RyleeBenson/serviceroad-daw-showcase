import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createCompositionEvidenceStore } from './composition-evidence-store.mjs';
import { createProductionJobStore } from './production-job-store.mjs';
import { createProductionJobs } from './production-jobs.mjs';

export const productionEvidence = createCompositionEvidenceStore({ namespace: 'production-provider-evidence', rootDirectory: fileURLToPath(new URL('../work/production-decision-evidence/', import.meta.url)), historicalReader: null });
let singleton;
export function configuredProductionJobs() {
  singleton ??= createProductionJobs({ evidence: productionEvidence, store: createProductionJobStore({ production: config.production, rootDirectory: path.resolve(process.env.CONTROL_PRODUCTION_SPOOL ?? 'work/production-jobs'), storageAccount: config.storageAccount, storageContainer: config.storageContainer, credential: azureCredential() }) });
  return singleton;
}
