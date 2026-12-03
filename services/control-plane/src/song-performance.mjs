import {HttpError,stableJson} from './domain.mjs';

const fail=message=>{throw new HttpError(400,'invalid_performance',message);};
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/.test(value);
function keys(value,allowed,label){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))fail(`${label} has an invalid shape.`);
}
function parameter(value,depth=0){
 if(depth>4)fail('Performance parameter nesting exceeds four levels.');
 if(value===null||typeof value==='boolean')return;
 if(typeof value==='number'){if(!Number.isFinite(value))fail('Performance parameters must be finite.');return;}
 if(typeof value==='string'){if(value.length>1024)fail('Performance parameter text is too long.');return;}
 if(Array.isArray(value)){if(value.length>128)fail('Performance parameter arrays are too long.');for(const v of value)parameter(v,depth+1);return;}
 if(value&&typeof value==='object'){
  if(Object.keys(value).length>128)fail('Too many performance parameters.');
  for(const [k,v] of Object.entries(value)){if(!id(k)||['__proto__','prototype','constructor'].includes(k))fail('Invalid performance parameter name.');parameter(v,depth+1);}return;
 }
 fail('Unsupported performance parameter type.');
}

/** Versioned optional child of the existing immutable Plan document.
 * Stored bindings describe intent; only runtime admission can qualify them. */
export function validateSongPerformance(value,composition){
 keys(value,['schemaVersion','sampleRateHz','partBindings'],'Performance');
 if(value.schemaVersion!==1)fail('Unsupported performance schema version.');
 if(composition?.schemaVersion!==3)fail('Performance bindings require a rational composition.');
 if(![44100,48000,88200,96000].includes(value.sampleRateHz))fail('Choose a supported performance sample rate.');
 if(!Array.isArray(value.partBindings)||value.partBindings.length>64)fail('Performance bindings must be a bounded list.');
 const seen=new Set(),parts=new Set(composition.parts.map(p=>p.id));
 for(const binding of value.partBindings){
  keys(binding,['partId','profileId','profileSha256','sampleManifestSha256','engineId','engineVersion','parameters'],'Part binding');
  if(!parts.has(binding.partId)||seen.has(binding.partId))fail('Each binding must identify a unique part in this composition.');seen.add(binding.partId);
  for(const k of ['profileId','engineId','engineVersion'])if(!id(binding[k]))fail(`A stable ${k} is required.`);
  for(const k of ['profileSha256','sampleManifestSha256'])if(!hash(binding[k]))fail(`A pinned ${k} is required.`);
  if(!binding.parameters||typeof binding.parameters!=='object'||Array.isArray(binding.parameters))fail('Part parameters must be an object.');
  parameter(binding.parameters);
 }
 if(Buffer.byteLength(stableJson(value),'utf8')>128*1024)fail('Performance state exceeds its saved size limit.');
 return structuredClone(value);
}

export function performanceQualificationMatches(profile){
 const q=profile.qualification;
 const identity=hash(profile.profileSha256)&&hash(profile.sampleManifestSha256)&&typeof profile.engineVersion==='string'&&q?.profileSha256===profile.profileSha256&&q.sampleManifestSha256===profile.sampleManifestSha256&&q.engineVersion===profile.engineVersion;
 if(!identity)return false;
 if(profile.id?.startsWith('source.sample.')){
  const source=profile.sourceProfile,review=source?.review;
  const mode=review ? q.state==='review_audition_admitted'&&q.kind==='owned_source_review_v1'
   &&review.state==='review_required'&&(source.constraints?.kind==='one_shot'?review.rootHypothesis===null:review.rootHypothesis?.confirmed===false)
   &&hash(review.authority?.authoritySha256)&&['preview_only','selected_source'].includes(profile.sourceReviewAccess?.kind)
   &&profile.sourceReviewAccess.authoritySha256===review.authority.authoritySha256
   :q.state==='source_admitted'&&q.kind==='owned_source_sample_v1'&&profile.sourceReviewAccess===undefined;
  return mode&&hash(profile.sourceSampleDefinitionSha256)&&q.sourceDefinitionSha256===profile.sourceSampleDefinitionSha256
   &&source?.definitionSha256===profile.sourceSampleDefinitionSha256&&source.profileId===profile.id
   &&hash(q.runtimeQualificationSha256)&&q.runtimeQualificationSha256===profile.runtimeIdentity?.sourceRuntimeQualificationSha256
   &&q.runtimeQualificationSha256===source.runtimeQualificationSha256;
 }
 return q.state==='passed'&&profile.sourceSampleDefinitionSha256===undefined;
}

/** Immutable identity must match the installed, independently qualified profile.
 * No claimed capability or qualification from the saved Song is trusted here. */
export function admitPartPerformance({performance,partId,profiles}){
 const binding=performance.partBindings.find(p=>p.partId===partId);
 if(!binding)throw new HttpError(409,'performer_unassigned','Choose an instrument for this part before rendering it.');
 const profile=profiles.find(p=>p.id===binding.profileId);
 if(!profile||profile.available!==true)throw new HttpError(409,'performer_unavailable','The selected performer is not installed and available.');
 for(const k of ['profileSha256','sampleManifestSha256','engineId','engineVersion'])if(profile[k]!==binding[k])throw new HttpError(409,'performer_identity_changed','The performer identity changed; select and qualify its current version.');
 if(!performanceQualificationMatches(profile))throw new HttpError(409,'performer_unqualified','This exact performer and asset set has not passed qualification.');
 if(!profile.sampleRates?.includes(performance.sampleRateHz))throw new HttpError(409,'performer_rate_unsupported','The performer is not qualified at this sample rate.');
 for(const [name,value] of Object.entries(binding.parameters)){
  const rule=profile.parameterSchema?.[name];
  const valid=rule&&(rule.type==='number'?typeof value==='number'&&Number.isFinite(value)&&Number.isFinite(rule.min)&&Number.isFinite(rule.max)&&value>=rule.min&&value<=rule.max&&(!rule.integer||Number.isInteger(value))
   :rule.type==='boolean'?typeof value==='boolean'
   :rule.type==='enum'?Array.isArray(rule.values)&&rule.values.includes(value):false);
  if(!valid)throw new HttpError(409,'performer_parameter_unsupported',`The selected profile does not qualify parameter ${name} with this value.`);
 }
 return {binding:structuredClone(binding),profile:structuredClone(profile)};
}

/** A profile's measured isolated-sampler capacity is a trusted runtime gate.
 * It cannot be raised by a saved Song, prompt, or client-authored schedule. */
export function admitPerformanceLanes(profile,schedule){
 const maximum=profile.qualification?.maxIsolatedLanes;
 if(!Number.isInteger(maximum)||maximum<1||maximum>8)throw new HttpError(409,'performer_resources_unqualified','This performer has no qualified isolated-sampler capacity on the installed runtime.');
 if(!Array.isArray(schedule.lanes)||schedule.lanes.length>maximum)throw new HttpError(409,'performer_resource_limit','This instrument setup cannot yet render all the overlapping notes in this part. The score is preserved; choose a setup qualified for this part.');
 return {maxIsolatedLanes:maximum,usedIsolatedLanes:schedule.lanes.length};
}

export function admitQueuedPerformance(claim,profiles){
 const profile=profiles.find(p=>p.id===claim.manifest.profileId);
 if(!profile?.available||!performanceQualificationMatches(profile)||profile.profileSha256!==claim.manifest.profileSha256||profile.sampleManifestSha256!==claim.job.sampleManifestSha256)throw new HttpError(409,'performer_runtime_unqualified','The queued performer is not qualified in the currently installed catalog.');
 return admitPerformanceLanes(profile,claim.job.schedule);
}
