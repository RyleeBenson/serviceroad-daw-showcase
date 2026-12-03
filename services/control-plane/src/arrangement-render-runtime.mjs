import path from 'node:path';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createCompositionEvidenceStore } from './composition-evidence-store.mjs';
import { createProductionJobStore } from './production-job-store.mjs';
import { createProductionJobs } from './production-jobs.mjs';

// CPU rendering shares the existing bounded CAS and immutable-envelope storage
// implementation. It has its own lane and never enables provider dispatch.
export const arrangementRenderEvidence = createCompositionEvidenceStore({ namespace: 'arrangement-render-evidence', rootDirectory: path.resolve(process.env.CONTROL_ARRANGEMENT_RENDER_EVIDENCE ?? 'work/arrangement-render-evidence'), historicalReader: null });
let singleton;
export function configuredArrangementRenderJobs() {
  singleton ??= createProductionJobs({ evidence: arrangementRenderEvidence, store: createProductionJobStore({ namespace: 'arrangement-render-jobs', production: config.production, rootDirectory: path.resolve(process.env.CONTROL_ARRANGEMENT_RENDER_SPOOL ?? 'work/arrangement-render-jobs'), storageAccount: config.storageAccount, storageContainer: config.storageContainer, credential: azureCredential() }) });
  return singleton;
}

export function arrangementRenderEnabled(env = process.env) {
  const value = env.CONTROL_ARRANGEMENT_RENDER_ENABLED ?? 'false';
  if (!['true', 'false'].includes(value)) throw new Error('CONTROL_ARRANGEMENT_RENDER_ENABLED must be exactly true or false.');
  return value === 'true';
}
