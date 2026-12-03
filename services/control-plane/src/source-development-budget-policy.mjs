import {requireUuid,sha256Hex,stableJson} from './domain.mjs';

export const SOURCE_DEVELOPMENT_PROTOCOL='service-road-yue2-source-developed-v1';
export const taskBoundAggregatePolicy=policy=>[2,3].includes(policy?.schemaVersion);
const hash=value=>sha256Hex(stableJson(value));
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));

/** A separate immutable route allocation, never authority inherited from the
 * notation renderer or from reconstruction's historical qualification. */
export function validateSourceDevelopmentBudgetRoute(route,invalid=message=>{throw new TypeError(message);}) {
  const keys=['protocol','operation','admissionMode','jobResourceId','runtimeBinding','baseJobTemplateSha256','sharedJobReadbackSha256','sourceIdentitiesSha256','hardJobTimeoutSeconds','retentionSeconds','allocationTailAllowanceSeconds','allocationTailAccepted','rawNanoUsdPerReplicaSecond','headroomBasisPoints','reservationNanoUsd','rateEvidenceSha256','artifactReviewSha256'];
  if(!exact(route,keys)||route.protocol!==SOURCE_DEVELOPMENT_PROTOCOL||route.operation!=='source_developed_recording'||route.admissionMode!=='private_audition_candidate')invalid('source development requires its separate complete reviewed route.');
  if(!/^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft\.App\/jobs\/sr-waveform-probe-t4$/i.test(route.jobResourceId??''))invalid('source development must use the reviewed existing waveform Job.');
  for(const key of ['baseJobTemplateSha256','sharedJobReadbackSha256','sourceIdentitiesSha256','rateEvidenceSha256','artifactReviewSha256'])if(!digest(route[key]))invalid(`source development ${key} is unbound.`);
  const runtime=route.runtimeBinding;
  if(!exact(runtime,['imageDigest','engineSha256','semanticEngineSha256','templateSha256','hostManifestSha256','nativeSourceCommit','deadlineSeconds','threads','device','attention','narSteps'])
    ||!/^srdawcpua4211249wus3\.azurecr\.io\/[a-z0-9/_-]+@sha256:[a-f0-9]{64}$/.test(runtime?.imageDigest??'')
    ||!['engineSha256','semanticEngineSha256','templateSha256','hostManifestSha256'].every(key=>digest(runtime[key]))
    ||runtime.nativeSourceCommit!=='5e37b55d69b05ea6bb6518f31f22e2f2b61d6b8f'||runtime.device!=='cuda'||runtime.attention!=='eager'
    ||!integer(runtime.threads)||runtime.threads<1||runtime.threads>8||runtime.narSteps!==32)invalid('source development needs exact reviewed native binaries, models, CUDA allocation and eager runtime.');
  for(const key of ['hardJobTimeoutSeconds','retentionSeconds','allocationTailAllowanceSeconds','rawNanoUsdPerReplicaSecond','headroomBasisPoints','reservationNanoUsd'])if(!integer(route[key]))invalid(`source development ${key} must be exact nonnegative integer.`);
  if(route.hardJobTimeoutSeconds<120||route.hardJobTimeoutSeconds>2700||route.retentionSeconds<60||route.retentionSeconds>=route.hardJobTimeoutSeconds
    ||!integer(runtime.deadlineSeconds)||runtime.deadlineSeconds<1||runtime.deadlineSeconds+route.retentionSeconds>route.hardJobTimeoutSeconds
    ||route.allocationTailAllowanceSeconds<900||route.allocationTailAccepted!==true||route.rawNanoUsdPerReplicaSecond<433000||route.headroomBasisPoints<2000)invalid('source development runtime and conservative allocation tail/rate are not qualified.');
  const expected=sourceDevelopmentMaximumNanoUsd(route);
  if(route.reservationNanoUsd!==expected)invalid('source development reservation differs from its complete reviewed runtime/rate bound.');
  return route;
}

export function sourceDevelopmentMaximumNanoUsd(route) {
  const value=((BigInt(route.hardJobTimeoutSeconds)+BigInt(route.allocationTailAllowanceSeconds))*BigInt(route.rawNanoUsdPerReplicaSecond)*(10000n+BigInt(route.headroomBasisPoints))+9999n)/10000n;
  if(value>BigInt(Number.MAX_SAFE_INTEGER))throw new TypeError('Source development reservation overflow.');
  return Number(value);
}

/** Stable physical identity only: roles are independently retained elsewhere.
 * Derived region IDs and names cannot alter this whole-source cost binding. */
export function sourceDevelopmentSourceIdentitiesSha256(sources) {
  if(!Array.isArray(sources)||sources.length!==2)throw new TypeError('Exactly two complete source identities are required for this route.');
  const identities=sources.map(source=>{
    const value={assetId:requireUuid(source.assetId,'sourceAssetId'),sha256:source.sha256,startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz,sampleCount:source.sampleCount};
    if(!digest(value.sha256)||![value.startSample,value.endSample,value.sampleRateHz,value.sampleCount].every(integer)||value.startSample!==0||value.endSample!==value.sampleCount||value.sampleCount<1||value.sampleRateHz<1)throw new TypeError('Source development cost binding requires complete immutable input scopes.');
    return value;
  }).sort((a,b)=>a.assetId.localeCompare(b.assetId));
  if(identities[0].assetId===identities[1].assetId)throw new TypeError('Distinct primary and progression sources are required.');
  return hash(identities);
}

export function assertSourceDevelopmentPricedStep(record,step,policy,fail) {
  if(policy.schemaVersion!==3||!policy.sourceDevelopment||step.operation.admissionMode!=='private_audition_candidate')fail('source_development_route_unpriced',step.id);
  const sources=step.operation.semanticSourceUses?.map(use=>use.binding?.sourceIdentity);
  try {if(sourceDevelopmentSourceIdentitiesSha256(sources)!==policy.sourceDevelopment.sourceIdentitiesSha256)fail('source_development_sources_not_covered',step.id);}catch(error){if(error.code)throw error;fail('source_development_sources_not_covered',step.id);}
  if(!digest(step.operation.sourceUseObligationsSha256)||!record.sourceUseResolution)fail('source_development_obligations_unbound',step.id);
}
