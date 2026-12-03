#!/usr/bin/env node
/** Offline: derive a CONTROL_RENDERER_JOB_CONFIG_JSON for another renderer Job.
 *
 * Usage:
 *   az rest --method get --url "https://management.azure.com<JOB_ID>?api-version=2025-07-01" > job.json
 *   node infra/azure/retarget-renderer-job.mjs current-config.json job.json > new-config.json
 *
 * Inputs are the currently deployed renderer config (same image/runtime/model pins) and a
 * fresh ARM readback of the target Job. Output: {config, policyRenderer} where `config` is
 * the new CONTROL_RENDERER_JOB_CONFIG_JSON object and `policyRenderer` lists the three
 * financial policy `renderer` fields that must change. Never calls Azure, never starts a Job.
 */
import { readFileSync } from 'node:fs';
import { configuredRendererJob } from '../../services/control-plane/src/renderer-job-config.mjs';
import { reviewedJobProjection } from '../../services/control-plane/src/renderer-job-transport.mjs';
import { hashJson, validateJobResourceId } from '../../services/control-plane/src/renderer-job-protocol.mjs';

export function retarget(current, readback) {
  const base = configuredRendererJob({ CONTROL_RENDERER_JOB_CONFIG_JSON: JSON.stringify(current) });
  if (!base) throw new Error('Current renderer configuration is missing.');
  const jobResourceId = validateJobResourceId(readback?.id);
  const reviewedJob = reviewedJobProjection(readback);
  const executionTemplate = structuredClone(base.executionTemplate);
  const env = executionTemplate.containers[0].env.find(item => item.name === 'RENDERER_JOB_RESOURCE_ID');
  env.value = jobResourceId;
  const config = { ...base, jobResourceId, reviewedJob, reviewedJobSha256: hashJson(reviewedJob), executionTemplate };
  // Re-run the actual runtime validator on the result.
  configuredRendererJob({ CONTROL_RENDERER_JOB_CONFIG_JSON: JSON.stringify(config) });
  return { config, policyRenderer: { jobResourceId, executionTemplateSha256: hashJson(executionTemplate), sharedJobReadbackSha256: config.reviewedJobSha256 } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [currentPath, readbackPath] = process.argv.slice(2);
  if (!currentPath || !readbackPath) { console.error('Usage: retarget-renderer-job.mjs current-config.json job-readback.json'); process.exit(2); }
  const result = retarget(JSON.parse(readFileSync(currentPath, 'utf8')), JSON.parse(readFileSync(readbackPath, 'utf8')));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
