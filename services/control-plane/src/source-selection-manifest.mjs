import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { convertAbsoluteFrame } from './composition-timing.mjs';

const fail=message=>{throw new HttpError(400,'invalid_source_selection_manifest',message);};
function object(value,keys,label){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!keys.includes(key)))fail(`${label} contains invalid or unknown fields.`);}
function integer(value,min,max,label){if(!Number.isSafeInteger(value)||value<min||value>max)fail(`${label} must be an exact integer in [${min}, ${max}].`);}
function text(value,max,label){if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u001f\u007f]/.test(value))fail(`${label} must be bounded plain text.`);}
function digest(value,label){if(!/^[a-f0-9]{64}$/.test(value??''))fail(`${label} must be a lowercase SHA-256.`);}
function uuid(value,label){try{requireUuid(value,label);}catch{fail(`${label} must be a UUID.`);}}
const purposes=['reference','transcription','literal_placement','transformation','waveform_conditioning','separation'];

/** Structural validation only. The normal Song writer verifies asset ownership,
 * immutable bytes and measured decode identity inside its existing transaction. */
export function validateSourceSelectionManifest(manifest){
 object(manifest,['schemaVersion','selections'],'sourceSelectionManifest');
 if(manifest.schemaVersion!==1||!Array.isArray(manifest.selections)||manifest.selections.length>256)fail('A version-1 manifest has at most 256 source selections.');
 const ids=new Set();
 for(const selection of manifest.selections){
  object(selection,['id','asset','range','preparation','intendedRole','requestedPreservation','disposition'],'selection');
  uuid(selection.id,'selection.id');if(ids.has(selection.id.toLowerCase()))fail('Selection IDs must be unique.');ids.add(selection.id.toLowerCase());
  object(selection.asset,['assetId','sha256','decoded'],'selection.asset');uuid(selection.asset.assetId,'assetId');digest(selection.asset.sha256,'asset.sha256');
  const decoded=selection.asset.decoded;object(decoded,['frameCount','sampleRateHz','channels'],'asset.decoded');
  integer(decoded.frameCount,1,Number.MAX_SAFE_INTEGER,'decoded.frameCount');integer(decoded.sampleRateHz,1,768000,'decoded.sampleRateHz');integer(decoded.channels,1,64,'decoded.channels');
  object(selection.range,['startFrame','endFrame'],'selection.range');integer(selection.range.startFrame,0,decoded.frameCount-1,'range.startFrame');integer(selection.range.endFrame,selection.range.startFrame+1,decoded.frameCount,'range.endFrame');
  object(selection.preparation,['policy','version'],'selection.preparation');text(selection.preparation.policy,120,'preparation.policy');text(selection.preparation.version,120,'preparation.version');
  if(selection.intendedRole!==null)text(selection.intendedRole,160,'intendedRole');
  if(!['original_asset','selected_pcm','musical_direction'].includes(selection.requestedPreservation))fail('requestedPreservation must state original_asset, selected_pcm or musical_direction; this records intent, not an achieved proof.');
  object(selection.disposition,['kind','purpose','reason'],'selection.disposition');
  if(!['use','omit'].includes(selection.disposition.kind)||!purposes.includes(selection.disposition.purpose))fail('Choose explicit use or omission and a source purpose.');
  text(selection.disposition.reason,1000,'disposition.reason');
 }
 return structuredClone(manifest);
}

function checkedSelection(selection){return validateSourceSelectionManifest({schemaVersion:1,selections:[selection]}).selections[0];}

/** Frame mapping for rate conversion/crop only. It does not claim support for a
 * neural rewrite or arbitrary warp. Adjacent windows share rounded endpoints. */
export function mapSourceSelectionFrames(selection,{timelineSampleRateHz,timelineStartFrame=0}){
 selection=checkedSelection(selection);integer(timelineStartFrame,0,Number.MAX_SAFE_INTEGER,'timelineStartFrame');
 const rate=selection.asset.decoded.sampleRateHz;
 const start=convertAbsoluteFrame(selection.range.startFrame,rate,timelineSampleRateHz),end=convertAbsoluteFrame(selection.range.endFrame,rate,timelineSampleRateHz);
 if(!Number.isSafeInteger(timelineStartFrame+end-start))fail('Mapped source interval exceeds exact frame bounds.');
 return {selectionId:selection.id,sourceSampleRateHz:rate,timelineSampleRateHz,sourceStartFrame:selection.range.startFrame,sourceEndFrame:selection.range.endFrame,
  convertedSourceStartFrame:start,convertedSourceEndFrame:end,timelineStartFrame,timelineEndFrame:timelineStartFrame+end-start,rounding:'absolute_endpoint_nearest_ties_up'};
}

/** Exact analyzed windows plus explicit uncovered spans. Coverage alone never
 * establishes correct perception; edge uncertainty is retained for each window. */
export function sourceAnalysisCoverage(selection,windows){
 selection=checkedSelection(selection);
 if(!Array.isArray(windows)||windows.length<1||windows.length>256)fail('Analysis needs 1–256 bounded windows.');
 const normalized=windows.map(window=>{
  object(window,['sourceStartFrame','sourceEndFrame','preparedSampleRateHz','preparedFrameCount','preparedSha256','edgeUncertaintyFrames'],'analysis window');
  integer(window.sourceStartFrame,selection.range.startFrame,selection.range.endFrame-1,'window.sourceStartFrame');integer(window.sourceEndFrame,window.sourceStartFrame+1,selection.range.endFrame,'window.sourceEndFrame');
  integer(window.preparedSampleRateHz,1,768000,'window.preparedSampleRateHz');integer(window.preparedFrameCount,1,Number.MAX_SAFE_INTEGER,'window.preparedFrameCount');digest(window.preparedSha256,'window.preparedSha256');
  integer(window.edgeUncertaintyFrames,0,window.sourceEndFrame-window.sourceStartFrame,'window.edgeUncertaintyFrames');
  const rate=selection.asset.decoded.sampleRateHz;
  const expected=convertAbsoluteFrame(window.sourceEndFrame,rate,window.preparedSampleRateHz)-convertAbsoluteFrame(window.sourceStartFrame,rate,window.preparedSampleRateHz);
  if(expected!==window.preparedFrameCount)fail('Prepared frame count does not match declared absolute-endpoint rate conversion.');
  return structuredClone(window);
 }).sort((a,b)=>a.sourceStartFrame-b.sourceStartFrame||a.sourceEndFrame-b.sourceEndFrame);
 const uncovered=[];let cursor=selection.range.startFrame;
 for(const window of normalized){if(window.sourceStartFrame>cursor)uncovered.push({startFrame:cursor,endFrame:window.sourceStartFrame});cursor=Math.max(cursor,window.sourceEndFrame);}
 if(cursor<selection.range.endFrame)uncovered.push({startFrame:cursor,endFrame:selection.range.endFrame});
 return {schemaVersion:1,sourceFrameOrigin:'original_decoded_audio',windows:normalized,uncovered,completeCoverage:uncovered.length===0,perceptionQualified:false};
}

/** Reuse excludes wrapper role/disposition and selection IDs deliberately, but
 * includes every byte/window/preparation/prompt/model/runtime dependency. */
export function sourceAnalysisCacheKey(selection,analysis){
 selection=checkedSelection(selection);
 object(analysis,['windows','promptContractSha256','provider','model','runtimeSha256'],'analysis');
 digest(analysis.promptContractSha256,'promptContractSha256');digest(analysis.runtimeSha256,'runtimeSha256');text(analysis.provider,160,'provider');text(analysis.model,160,'model');
 const coverage=sourceAnalysisCoverage(selection,analysis.windows);
 return sha256Hex(stableJson({schemaVersion:1,originalSha256:selection.asset.sha256,decoded:selection.asset.decoded,range:selection.range,preparation:selection.preparation,
  windows:coverage.windows,promptContractSha256:analysis.promptContractSha256,provider:analysis.provider,model:analysis.model,runtimeSha256:analysis.runtimeSha256}));
}
