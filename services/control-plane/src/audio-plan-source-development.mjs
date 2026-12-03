import {HttpError,sha256Hex,stableJson,stableUuid} from './domain.mjs';
import {assertAudioPlanSourceUseAdmission,bindSourceUseDispatch,assertSourceUseDispatch} from './source-use-obligations.mjs';
import {validateSourceDevelopmentOperation} from './source-development-contract.mjs';
import {advanceAudioPlanSourceListening,validateAudioPlanSourceListening} from './audio-plan-source-listening.mjs';
import {buildSourceDevelopmentControls} from './source-development-controls.mjs';
const hash=value=>sha256Hex(stableJson(value)),clone=value=>structuredClone(value);
const fail=(code,message)=>{throw new HttpError(409,code,message,{notAdmitted:true});};
const lazy=(file,name)=>async(...args)=>(await import(file))[name](...args);
const listReferences=lazy('./phase-a-repository.mjs','listMusicReferences');
const prepareInput=lazy('./source-development-service.mjs','prepareSourceDevelopmentInput');
const assemble=lazy('./source-development-service.mjs','assembleSourceDevelopmentRequest');
const observe=lazy('./source-development-service.mjs','observeSourceDevelopment');
const start=lazy('./source-development-service.mjs','startSourceDevelopment');

/** Terminal accounting is independent of whether the Song has since changed.
 * This active-worker hook never prepares, reserves or starts. Native result
 * import still applies its transaction-bound current-root guard. */
export async function reconcileAudioPlanSourceDevelopmentTerminal({action,record,store},options={}){
 for(const step of record.plan?.steps??[]){
  const saved=record.steps?.[step.id],work=saved?.music?.sourceDevelopment;
  if(step.operation.kind!=='source_developed_recording'||!saved?.action||!work?.nativeAttempt||saved.output||work.nativeAttempt.status==='terminal')continue;
  const state=await (options.observeSourceDevelopment??observe)({action:saved.action,parentAction:action,stepId:step.id,accountingOnly:true},options);
  if(state.requiresFinalization===true){
   await (options.startSourceDevelopment??start)({action:saved.action,parentAction:action,stepId:step.id,finalizeOnly:true,accountingOnly:true},options);
   record=(await store.read(action)).value;
  }
 }
 return record;
}

/** Fresh V6 only. Durable listening, controls, exact source request and native
 * outcome are separate checkpoints. No note authoring or old route fallback. */
export async function advanceAudioPlanSourceDevelopment({action,record,step,store,verifyCurrent},options={}){
 const obligations=assertAudioPlanSourceUseAdmission({record,step});
 validateSourceDevelopmentOperation(step,{admission:record.immutable.admission,audioContext:record.immutable.audioContext,sourceUseResolution:record.sourceUseResolution});
 const read=async()=>record=(await store.read(action)).value;
 const save=async(key,value)=>{const expected=hash(record);record=await store.update(action,next=>{
  if(hash(next)!==expected||next.activeStepId!==step.id||next.planSha256!==record.planSha256)fail('audio_plan_in_progress','Another observer advanced this exact source-development checkpoint.');
  const music=next.steps[step.id].music??={version:'audio-plan-musical-work-v1',planId:action.id,stepId:step.id,attempts:{}};
  music[key]=clone(value);music[`${key}Sha256`]=hash(value);
 });};
 const work=()=>record.steps[step.id].music?.sourceDevelopment;
 const saveWork=async changes=>save('sourceDevelopment',{...clone(work()),...clone(changes)});
 if(!work()){
  await verifyCurrent(record);
  await save('sourceDevelopment',{version:'audio-plan-source-development-v1',stepSha256:hash(step),obligationsSha256:obligations.obligationsSha256,
   sourceIdentities:obligations.sources.map(use=>clone(use.sourceIdentity)),admissionMode:'private_audition_candidate',qualification:'experimental_unqualified',musicalAcceptance:false});
 }
 if(work().stepSha256!==hash(step)||work().obligationsSha256!==obligations.obligationsSha256||work().musicalAcceptance!==false)
  fail('source_development_checkpoint_changed','The retained source-development work belongs to another scope or falsely claims musical acceptance.');
 if(!record.steps[step.id].music.sourceListening){
  await save('stage','source_development_listening');
  const revision=await verifyCurrent(record);
  const receipt=await (options.advanceAudioPlanSourceListening??advanceAudioPlanSourceListening)({action,record,step,revision,
   state:record.steps[step.id].music.sourceListeningGate??null,persistState:state=>save('sourceListeningGate',state),verifyCurrent,readRecord:read},options);
  await save('sourceListening',receipt);
 }
 const references=await (options.references??listReferences)(record.songId),listening=record.steps[step.id].music.sourceListening;
 validateAudioPlanSourceListening(listening,{step,references,songId:record.songId,record});
 if(!work().controls){
  const controls=buildSourceDevelopmentControls({record,step,listening,references});
  await saveWork({controls,controlsSha256:hash(controls)});
 }
 if(work().controlsSha256!==hash(work().controls))fail('source_development_checkpoint_changed','The complete evidence-derived controls changed.');
 if(!record.steps[step.id].action){
  await save('stage','source_development_preparing');
  const revision=await verifyCurrent(record),controls=work().controls;
  const prepared=await (options.prepareSourceDevelopmentInput??prepareInput)({record,step,revision,listeningEvidence:controls.listeningEvidence,
   progressionMap:controls.progressionMap,finalMinNewCodes:controls.finalMinNewCodes},options);
  // Preparation is create-only exact local/blob work, not model dispatch. The
  // immutable readback is retained before any one-use financial dispatch grant.
  await read();await verifyCurrent(record);
  if(record.steps[step.id].action)return advanceAudioPlanSourceDevelopment({action,record,step,store,verifyCurrent},options);
  const child={id:stableUuid(`audio-plan-source-development-child:v1:${action.id}:${record.planSha256}:${step.id}`),songId:action.songId,
   requestMessageId:stableUuid(`audio-plan-source-development-request:v1:${action.id}:${record.planSha256}:${step.id}`),baseRevisionId:revision.id,
   sourceDocumentSha256:hash(revision.document),audioPlanParentId:action.id,audioPlanStepId:step.id,kind:'source_developed_recording',
   label:step.operation.label,requestedRole:step.operation.requestedRole,input:clone(prepared.input),
   limitations:['Experimental private audition. Native execution does not prove source development, exact rhythm control, genre fidelity or an accepted musical ending.'],createdAt:new Date().toISOString()};
  bindSourceUseDispatch({record,step,action:child});assertSourceUseDispatch(child);
  const native=await (options.assembleSourceDevelopmentRequest??assemble)(child);
  if(native.nativeRequest?.sourceUseDispatch?.dispatchSha256!==child.sourceUseDispatch.dispatchSha256
   ||native.nativeRequestSha256!==sha256Hex(native.nativeRequestUtf8)||hash(JSON.parse(native.nativeRequestUtf8))!==hash(native.nativeRequest)
   ||native.sourceUseDispatchSha256!==hash(child.sourceUseDispatch))fail('source_development_wire_changed','The exact retained native wire does not bind the actual child input and compiler-owned source proof.');
  const expected=hash(record);record=await store.update(action,next=>{
   if(hash(next)!==expected||next.steps[step.id].action)fail('audio_plan_in_progress','Another worker owns this exact native preparation.');
   const saved=next.steps[step.id],body={...clone(work()),...clone(native),artifacts:clone(prepared.artifacts),preparationSha256:prepared.preparationSha256,
    nativeAttempt:{attemptId:prepared.attemptId,jobId:prepared.jobId,status:'prepared'}};
   saved.action=clone(child);saved.actionSha256=hash(child);saved.music.sourceDevelopment=body;saved.music.sourceDevelopmentSha256=hash(body);
  });
 }
 const child=record.steps[step.id].action;
 if(child.kind!=='source_developed_recording')fail('source_development_checkpoint_changed','The source-development candidate cannot fall back to another renderer.');
 assertSourceUseDispatch(child);
 let state=await (options.observeSourceDevelopment??observe)({action:child,parentAction:action,stepId:step.id},options);
 if(state.status==='prepared'||state.requiresFinalization===true){
  if(state.status==='prepared')await verifyCurrent(record);
  await save('stage','source_development_generating');
  state=await (options.startSourceDevelopment??start)({action:child,parentAction:action,stepId:step.id,finalizeOnly:state.status!=='prepared'},options);
 }
 await read();
 if(state.sourceDevelopmentReceipt){
  const receipt=state.sourceDevelopmentReceipt;
  if(receipt.version!=='source-development-runtime-receipt-v1'||receipt.nativeWireSha256!==work().nativeRequestSha256
   ||receipt.sourceUseDispatchSha256!==work().sourceUseDispatchSha256||receipt.nativeExecutionVerified!==true||receipt.musicalAcceptance!==false)
   fail('source_development_native_receipt_changed','The actual native completion does not verify this exact source-development request.');
  await saveWork({nativeReceipt:clone(receipt),nativeReceiptSha256:hash(receipt)});
 }
 if(['succeeded','kept','completed'].includes(state.status)&&(!state.output||!work().nativeReceipt))
  fail('source_development_native_receipt_required','A native output without its actual complete source-consumption receipt is not a successful source-development candidate.');
 if(state.output){
  const proof=state.output.sourceDevelopment,receipt=work().nativeReceipt;
  if(!proof||proof.version!=='source-development-output-lineage-v1'||proof.nativeWireSha256!==work().nativeRequestSha256
   ||proof.sourceUseDispatchSha256!==work().sourceUseDispatchSha256||proof.nativeReceiptSha256!==receipt?.nativeReceiptSha256
   ||proof.obligationsSha256!==work().obligationsSha256||proof.stepSha256!==work().stepSha256
   ||proof.nativeExecutionVerified!==true||proof.musicalAcceptance!==false||proof.qualification!=='experimental_unqualified'
   ||state.output.sha256!==receipt.audio.sha256||state.output.byteCount!==receipt.audio.byteCount||state.output.decodedSampleCount!==receipt.audio.sampleCount)
   fail('source_development_output_lineage_changed','The saved candidate differs from its exact native source-consumption receipt.');
 }
 return {record,state};
}
