import {assertProductionStageReceiptBound} from './production-stage-limits.mjs';
import {productionHash} from './production-decision.mjs';
import {materializeProductionStageOperation,finalizeProductionStages,PRODUCTION_COMPILER_VERSION,PRODUCTION_STAGE_CAPABILITY_VERSION} from './production-compiler.mjs';

const supported=['edit_composition','place_original_audio','arrange_existing_assets'];
const profile={id:'bounded-production-stage-document',version:'3',compiler:PRODUCTION_COMPILER_VERSION,capabilityProofVersion:PRODUCTION_STAGE_CAPABILITY_VERSION,outputKind:'song_document',audioProduced:false,costAction:'none',sideEffects:'none'};
const capabilitiesFor=kind=>Object.freeze(kind==='edit_composition'?['canonical_composition']:['original_audio_placement','original_clip_arrangement']);
function produce(context){
 const result=materializeProductionStageOperation(context);
 assertProductionStageReceiptBound(context.operation,result.receipt);
 return {schemaVersion:1,kind:'song_document',document:result.afterDocument,receipt:result.receipt,audioProduced:false,assets:[]};
}
/** Existing pure bounded materializers. Recomputing a lost local result has no
 * provider side effect and is explicitly separate from dispatching a new child. */
export function createProductionStageExecutors(){
 return new Map(supported.map(kind=>[kind,Object.freeze({
  id:profile.id,version:profile.version,profileHash:productionHash({...profile,kind,capabilities:capabilitiesFor(kind)}),costAction:'none',sideEffects:'none',capabilities:capabilitiesFor(kind),
  preflight({source,decision,operation,stagedDocument}){
   // Full-graph admission runs before any stage execution. Source-dependent
   // command existence is checked again against the exact prior staged state.
   const preview=materializeProductionStageOperation({source,decision,operationId:operation.id,stagedDocument});
   assertProductionStageReceiptBound(operation,preview.receipt);
   return {previewDocument:preview.afterDocument,capabilityProof:preview.receipt.capabilityProof,effectiveRequest:{schemaVersion:1,kind:operation.kind,operationHash:productionHash(operation),parameters:structuredClone(operation.parameters),sourceRanges:structuredClone(operation.sourceRanges),targetScope:operation.destinationScope,compositionTargets:structuredClone(operation.compositionTargets),costAction:'none'}};
  },
  execute:produce,recover:produce,
  verify(context,result){return productionHash(produce(context))===productionHash(result);}
 })]));
}
export {finalizeProductionStages};

/** Durable audio adapters are registered server code. They delegate admission
 * and result discovery to the existing child services, keeping their pinned
 * IDs, runtime gates, exact source checks and unknown-outcome semantics.
 * No provider endpoint or model contract is introduced here.
 */
export function createProductionAudioStageExecutors({runtime={}}={}) {
 const descriptions = {
  generate_score_recording: { inputType: 'generation', consumes: 'canonical_native_score_and_optional_lyrics', waveformConditioned: false, exactScoreEnforced: false, isolation: 'unverified_requested_role' },
  generate_recording: { inputType: 'generation', consumes: 'text_and_optional_lyrics', waveformConditioned: false, exactScoreEnforced: false, isolation: 'unverified_requested_role' },
  generate_contextual_part: { inputType: 'contextual_part', consumes: 'saved_source_transcription_and_target_score', waveformConditioned: false, exactScoreEnforced: false, isolation: 'estimated_separation' },
  reconstruct_recording: { inputType: 'waveform', consumes: 'selected_original_waveform_codes', waveformConditioned: true, exactScoreEnforced: false, isolation: 'not_claimed' },
  transform_recording: { inputType: 'transform', consumes: 'selected_saved_waveform', waveformConditioned: false, exactScoreEnforced: false, isolation: 'preserves_source_category' }
 };
 return new Map(Object.entries(descriptions).map(([kind, behavior]) => {
  const identity = { id: `existing-durable-${kind}`, version: '1', outputKind: 'saved_audio_and_song_document',
   costAction: kind === 'transform_recording' ? 'existing_cpu_job' : 'existing_provider_admission',
   sideEffects: 'durable_child_only', behavior, runtimeIdentity: kind === 'transform_recording' ? null : { modelId:runtime.rendererModelId??null,revision:runtime.rendererRevision??null,imageDigest:runtime.rendererImageDigest??null } };
  return [kind, Object.freeze({ ...identity, profileHash: productionHash(identity),
   preflight({ action }) {
    if (action.kind !== kind || action.input?.type !== behavior.inputType || action.input.preparation || action.planScope) {
     throw new Error('The mixed stage requires a fully compiled supported child and unchanged saved source context.');
    }
    return { ...identity, actionHash: productionHash(action), inputHash: productionHash(action.input) };
   },
   async readiness() {
    if (kind !== 'transform_recording' && (runtime.providerDispatchEnabled !== true || !runtime.rendererUrl || !runtime.rendererRevision || !runtime.rendererImageDigest)) return {available:false,message:'The existing pinned music renderer is not enabled and configured.'};
    if (kind === 'generate_contextual_part') {
     const {stemCapability}=await import('./stem-runtime.mjs');
     const state=await stemCapability(); return {available:state.available===true,message:state.diagnostic??'The required estimated-part separator is unavailable.'};
    }
    if (kind === 'transform_recording') {
     const {dispatchAudioTransformRoute}=await import('./audio-transform-api.mjs');
     const result=await dispatchAudioTransformRoute({method:'GET',pathname:'/v1/audio-transform-capability'});
     return {available:result?.body?.available===true,message:result?.body?.diagnostic??'The bounded pitch/time runtime is unavailable.'};
    }
    if (kind === 'reconstruct_recording') {
     const {dispatchWaveformRoute}=await import('./waveform-api.mjs');
     const result=await dispatchWaveformRoute({method:'GET',pathname:'/v1/waveform-capabilities'});
     return {available:result?.body?.enabled===true,message:'The qualified waveform worker is not ready.'};
    }
    return {available:true};
   },
   async observe({ action, executionOptions = {} }) {
    const { observeConversationAudioAction } = await import('./conversation-audio-api.mjs');
    return observeConversationAudioAction(action, executionOptions);
   },
   async execute({ action, executionOptions = {} }) {
    const { executeConversationAudioAction } = await import('./conversation-audio-api.mjs');
    return executeConversationAudioAction(action, executionOptions);
   },
   async recover(context) {
    // An unknown graph dispatch is read-only until the original durable child
    // is found. A missing job after a lost acknowledgement is not permission
    // for an untracked new inference attempt.
    const state = await this.observe(context);
    if (state.status === 'prepared' && !state.canContinue) return { status: 'outcome_unknown',
     blocker: 'The original child admission is not confirmed. Reconcile this saved request before repeating work.' };
    return state;
   }
  })];
 }));
}
