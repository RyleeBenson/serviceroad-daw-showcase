import { assertComposerDispatchEnabled } from './provider-dispatch.mjs';
import { HttpError } from './domain.mjs';

// These pins describe the same recovered, approved inference target enforced by
// invokePhaseALuna. A similarly named deployment in another account is not proof.
const approvedTarget = Object.freeze({
  subscription: 'a4211249-b721-479a-be91-2df04ba5dfe8',
  resourceGroup: '<resource-group>',
  account: '<ai-resource>',
  deployment: 'serviceroad-coproducer-luna',
  endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1'
});

// Preserve only capability/rate metadata needed for complete-request evidence.
// sku.capacity is not itself TPM; retain actual ARM rateLimit records separately.
export function phaseADeploymentMetadata(value){
  const properties=value?.properties??value;
  const model=properties?.model;
  const rateLimits=Array.isArray(properties?.rateLimits)?properties.rateLimits.filter(item=>['request','token'].includes(item?.key)&&Number.isFinite(item.count)&&item.count>0&&Number.isFinite(item.renewalPeriod)&&item.renewalPeriod>0).map(item=>({key:item.key,count:item.count,renewalPeriod:item.renewalPeriod})):[];
  const sku=value?.sku;
  return {model:model?.name,version:model?.version,rateLimits,
    sku:sku&&typeof sku.name==='string'?{name:sku.name,...(Number.isFinite(sku.capacity)?{capacity:sku.capacity}:{})}:null};
}

export async function verifyManagedDeployment({ resourceId, endpoint, deployment, credential, fetchImpl = fetch }) {
  assertComposerDispatchEnabled();
  const resource = /^\/subscriptions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/resourceGroups\/([A-Za-z0-9_.()-]+)\/providers\/Microsoft\.CognitiveServices\/accounts\/([A-Za-z0-9-]+)\/deployments\/([A-Za-z0-9_.-]+)$/i.exec(resourceId || '');
  if (!resource || endpoint !== approvedTarget.endpoint || deployment !== approvedTarget.deployment ||
      resource[1].toLowerCase() !== approvedTarget.subscription ||
      resource[2].toLowerCase() !== approvedTarget.resourceGroup ||
      resource[3].toLowerCase() !== approvedTarget.account || resource[4] !== deployment) {
    // Reject configuration mismatches before obtaining credentials or contacting ARM.
    throw new HttpError(503, 'composer_verification_not_configured', 'The ARM resource and inference endpoint must identify the approved composer deployment.');
  }
  let metadata;
  try {
    const token = await credential.getToken('https://management.azure.com/.default');
    if (typeof token?.token !== 'string' || !token.token) throw new Error('token unavailable');
    const response = await fetchImpl(`https://management.azure.com${resourceId}?api-version=2024-10-01`, {
      headers: { authorization: `Bearer ${token.token}` }, redirect: 'error', signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error('verification denied');
    metadata = phaseADeploymentMetadata(await response.json());
  } catch {
    // Never reflect credential/service exception strings into logs or API output.
    throw new HttpError(503, 'composer_verification_unavailable', 'The managed identity could not verify the configured composer deployment.');
  }
  if (metadata?.model !== 'gpt-6-luna') throw new HttpError(502, 'composer_model_mismatch', 'The composer deployment no longer identifies GPT-6 Luna.');
  return { ...metadata, checkedAt: Date.now() };
}
