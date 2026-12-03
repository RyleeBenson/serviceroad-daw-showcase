import { randomUUID } from 'node:crypto';
import { sha256Hex,stableUuid } from './domain.mjs';
import { bindSourceUseDispatch,assertSourceUseDispatch } from './source-use-obligations.mjs';
import { validateSourceDevelopmentOperation } from './source-development-contract.mjs';
import { prepareAggregateSourceDevelopment,settleAggregateSourceDevelopmentTerminal } from './aggregate-source-development-budget.mjs';
import { loadSourceDevelopmentRuntime,SOURCE_DEVELOPMENT_LIMITS as LIMIT,sdHash,sdEqual,sdSameUuid,sdRequire,sourceDevelopmentBlobPaths } from './source-development-runtime.mjs';
import { prepareSourceDevelopmentInputCore,assembleSourceDevelopmentRequest,sourceDevelopmentJobIdentity,verifySourceDevelopmentOriginal } from './source-development-preparation.mjs';
import { createSourceDevelopmentTransferStore,createSourceDevelopmentTransport } from './source-development-transport.mjs';
import { verifySourceDevelopmentResult,retainSourceDevelopmentResult } from './source-development-result.mjs';
import { retainSourceDevelopmentObservation } from './source-development-observation-index.mjs';
export {assembleSourceDevelopmentRequest,verifySourceDevelopmentResult};
export {listSourceDevelopmentObservations} from './source-development-observation-index.mjs';
let production;
/** Production defaults are the existing managed identity, private Blob account,
 * SQL source/Take services and exact ARM Job. Injection exists for offline tests,
 * not a pretend execution mode or replacement renderer. No calls at import. */
export async function configuredSourceDevelopmentPorts(){
 if(production)return production;
 const [{config,requireBlobConfig},{azureCredential},{BlobServiceClient},{createSharedGpuSlotStore},repo,audio,{persistAsset},blob]=await Promise.all([
  import('./config.mjs'),import('./azure-credential.mjs'),import('@azure/storage-blob'),import('./shared-gpu-execution-slot.mjs'),import('./repository.mjs'),import('./audio-repository.mjs'),import('./asset-store.mjs'),import('./blob.mjs')]);
 requireBlobConfig();const runtime=await loadSourceDevelopmentRuntime(),credential=azureCredential();
 const c=new BlobServiceClient(`https://${config.storageAccount}.blob.core.windows.net`,credential,{retryOptions:{maxTries:1}}).getContainerClient(config.storageContainer);
 const store=createSourceDevelopmentTransferStore(c),transport=createSourceDevelopmentTransport(runtime,{store,slotStore:createSharedGpuSlotStore(c),credential});
 const runtimeEnv=Object.fromEntries(runtime.jobTemplate.containers[0].env.map(x=>[x.name,x.value]));
 sdRequire(runtimeEnv.WAVEFORM_STORAGE_ACCOUNT===config.storageAccount&&runtimeEnv.WAVEFORM_CONTAINER===config.storageContainer,'Host storage target must be the same exact configured source-development input store.');
 production={runtime,store,transport,enabled:process.env.CONTROL_SOURCE_DEVELOPMENT_ENABLED==='true',sourceDependencies:{getAsset:repo.getAsset,getSongAudioSource:audio.getSongAudioRegionSource},
  resultDependencies:{persistAsset,downloadBlob:blob.downloadBlob,importCompletedGeneration:repo.importCompletedGeneration,getGenerationResult:repo.getGenerationResult,getAsset:repo.getAsset,getSongAudioSource:audio.getSongAudioRegionSource}};return production;
}
const ports=options=>options.sourceDevelopmentPorts??configuredSourceDevelopmentPorts();
async function parentStore(options){return options.audioPlanStore??(await import('./audio-plan-store.mjs')).configuredAudioPlanStore();}
async function retained({action,parentAction,stepId},options){
 const store=await parentStore(options);
 if(!parentAction){const found=await store.find(action?.songId,action?.audioPlanParentId);parentAction=found?.action;}
 stepId??=action?.audioPlanStepId;
 sdRequire(action?.audioPlanParentId===parentAction?.id&&action.audioPlanStepId===stepId&&action.songId===parentAction.songId,'Child must name its exact durable parent and step.');
 const read=await store.read(parentAction),record=read?.value;
 if(options.identity?.subject)sdRequire(record?.immutable?.executionIdentity?.subject===String(options.identity.subject),'Authenticated owner differs from this durable source-development parent.');
 sdRequire(record&&record.id===parentAction.id&&sdEqual(record.action,parentAction),'Durable source-development parent is missing or changed.');
 const step=record.plan?.steps.find(x=>x.id===stepId),saved=record.steps?.[stepId],work=saved?.music?.sourceDevelopment;
 sdRequire(step&&step.operation.kind==='source_developed_recording'&&saved.actionSha256===sdHash(action)&&sdEqual(saved.action,action)&&saved.music.sourceDevelopmentSha256===sdHash(work)
  &&work.stepSha256===sdHash(step)&&work.obligationsSha256===step.operation.sourceUseObligationsSha256,'Native child and preparation must come from the saved exact parent checkpoint.');
 validateSourceDevelopmentOperation(step,{admission:record.immutable.admission,audioContext:record.immutable.audioContext,sourceUseResolution:record.sourceUseResolution});
 assertSourceUseDispatch(action);const rebound=structuredClone(action);delete rebound.sourceUseDispatch;delete rebound.contentSha256;bindSourceUseDispatch({record,step,action:rebound});
 sdRequire(sdEqual(rebound.sourceUseDispatch,action.sourceUseDispatch),'Child source proof does not equal its durable parent authority.');
 const wire=assembleSourceDevelopmentRequest(action,{retainedRequestUtf8:work.nativeRequestUtf8}),ids=sourceDevelopmentJobIdentity({record,step,revision:{id:action.baseRevisionId}});
 sdRequire(sdEqual(work.nativeRequest,wire.nativeRequest)&&work.nativeRequestUtf8===wire.nativeRequestUtf8&&work.nativeRequestSha256===wire.nativeRequestSha256&&work.sourceUseDispatchSha256===wire.sourceUseDispatchSha256&&sdEqual(work.sourceUseDispatch,wire.sourceUseDispatch)
  &&work.nativeAttempt?.attemptId===ids.attemptId&&work.nativeAttempt.jobId===ids.jobId&&action.input.body.jobId===ids.jobId,'Saved wire/attempt/job identities differ from compiler-owned source authority.');
 return {record,step,work,binding:{...wire,...ids},store};
}
export async function prepareSourceDevelopmentInput(input,options={}) {
 const p=await ports(options),store=await parentStore(options),saved=await store.read(input.record.action);
 sdRequire(saved?.value&&sdHash(saved.value)===sdHash(input.record),'Preparation needs a freshly read durable source-listening/controls checkpoint.');
 return prepareSourceDevelopmentInputCore(input,{runtime:p.runtime,store:p.store,sourceDependencies:{...p.sourceDependencies,...options.sourceDevelopmentSourceDependencies},signal:options.signal});
}
async function readImported(context,p){
 const name=sourceDevelopmentBlobPaths(context.binding.jobId).request+'imported-result.json',bytes=await p.store.read(name,LIMIT.request);if(!bytes)return null;
 const value=JSON.parse(bytes),{sha256,...body}=value;
 sdRequire(sha256===sdHash(body)&&body.version==='source-development-import-v1'&&body.parentActionId===context.record.id&&body.childActionId===context.record.steps[context.step.id].action.id&&body.stepId===context.step.id&&body.nativeWireSha256===context.binding.nativeRequestSha256
  &&body.state?.status==='succeeded'&&body.state.sourceDevelopmentReceipt?.nativeWireSha256===context.binding.nativeRequestSha256&&body.state.sourceDevelopmentReceipt.sourceUseDispatchSha256===context.binding.sourceUseDispatchSha256&&body.state.sourceDevelopmentReceipt.version==='source-development-runtime-receipt-v1'&&body.state.sourceDevelopmentReceipt.nativeExecutionVerified===true&&body.state.sourceDevelopmentReceipt.musicalAcceptance===false&&body.state.sourceDevelopmentReceipt.nativeReceiptSha256===body.state.output?.receiptSha256,'Saved import checkpoint belongs to another source-development attempt.');
 const output=body.state.output,[asset,generation,receiptAsset]=await Promise.all([p.resultDependencies.getAsset(output.assetId),p.resultDependencies.getGenerationResult(output.generationId),p.resultDependencies.getAsset(output.receiptAssetId)]),take=generation?.takes?.[0];
 sdRequire(asset?.sha256===output.sha256&&asset.byteCount===output.byteCount&&receiptAsset?.sha256===output.receiptSha256&&sdSameUuid(generation?.generation?.songId,context.record.songId)&&generation.generation.status==='succeeded'&&generation.generation.id?.toLowerCase()===output.generationId&&generation.generation.requestHash===sdHash({nativeWireSha256:context.binding.nativeRequestSha256,nativeReceiptSha256:output.receiptSha256,outputSha256:output.sha256})&&generation.takes.length===1&&take?.id?.toLowerCase()===output.takeIds[0]&&take.audio?.id?.toLowerCase()===output.assetId.toLowerCase()&&take.audio.sha256===output.sha256&&take.receipt?.id?.toLowerCase()===output.receiptAssetId.toLowerCase()&&take.receipt.sha256===output.receiptSha256&&take.score===null,'Saved native output Take or source-development receipt readback changed.');return body.state;
}
function claimObservation(attempt,options){
 const age=Number((options.sourceDevelopmentNow??Date.now)())-Date.parse(attempt.dispatchClaimedAt);
 if(!Number.isFinite(age)||age<0||age>300000)return {status:'outcome_unknown',canContinue:false,stage:'dispatch_admission_unconfirmed',error:{code:'source_development_admission_outcome_unconfirmed'},blocker:'The coordinator admission outcome is unconfirmed. No GPU execution has been verified; the retained claim requires reconciliation and will not be replaced automatically.'};
 return {status:'running',canContinue:false,stage:'dispatch_admission_pending',blocker:'The exact one-use admission is pending. No GPU execution is claimed and no second Start is permitted.'};
}
async function retainedTerminalEvidence(context,p,evidence){
 const resource=p.runtime.jobResourceId;
 sdRequire(evidence?.jobResourceId===resource&&['Succeeded','Failed','Stopped'].includes(evidence.status)&&/^[A-Za-z0-9_.()-]+$/.test(evidence.executionName??'')&&evidence.executionId===`${resource}/executions/${evidence.executionName}`&&evidence.nativeWireSha256===context.binding.nativeRequestSha256&&evidence.runtimeTemplateSha256===context.binding.nativeRequest.runtime.templateSha256&&/^[a-f0-9]{64}$/.test(evidence.armReadbackSha256??''),'Exact terminal execution identity or runtime changed before accounting.');
 // Azure can expose a terminal status before its finished timestamp. Never
 // permanently freeze that incomplete projection or release its budget hold.
 if(!Number.isFinite(Date.parse(evidence.startTime))||!Number.isFinite(Date.parse(evidence.endTime))||Date.parse(evidence.endTime)<Date.parse(evidence.startTime))return null;
 const name=sourceDevelopmentBlobPaths(context.binding.jobId).request+'terminal-observation.json';
 const project=value=>{const {armReadbackSha256,...fixed}=value;return fixed;};
 const verify=bytes=>{const value=JSON.parse(bytes),{sha256,...body}=value;sdRequire(sha256===sdHash(body)&&body.version==='source-development-terminal-observation-v1'&&body.jobId===context.binding.jobId&&body.nativeWireSha256===context.binding.nativeRequestSha256&&sdEqual(project(body.evidence),project(evidence))&&/^[a-f0-9]{64}$/.test(body.evidence.armReadbackSha256??''),'Retained terminal evidence does not match this exact successful terminal readback.');return body.evidence;};
 const existing=await p.store.read(name,LIMIT.request);if(existing)return verify(existing);
 const body={version:'source-development-terminal-observation-v1',jobId:context.binding.jobId,nativeWireSha256:context.binding.nativeRequestSha256,evidence};
 try{await p.store.create(name,Buffer.from(JSON.stringify({...body,sha256:sdHash(body)})));}catch(error){const raced=await p.store.read(name,LIMIT.request);if(raced)return verify(raced);throw error;}
 const saved=await p.store.read(name,LIMIT.request);sdRequire(saved,'First exact terminal accounting proof was not durably read back.');return verify(saved);
}
function publicState(observed,context){
 const finalization=observed.terminalEvidence?{requiresFinalization:context?.work.nativeAttempt.status!=='terminal',accountingComplete:context?.work.nativeAttempt.status==='terminal'}:{};
 if(observed.status==='not_started_held')return {status:'blocked',canContinue:false,error:{code:'source_development_known_not_started_held'},blocker:'This one-use admission did not start. Its conservative financial hold remains for reconciliation; no retry was authorized.'};
 if(observed.status==='terminal_receipt_missing')return {...finalization,status:'failed',canContinue:false,error:{code:'source_development_terminal_receipt_missing'},blocker:'The exact GPU execution ended without a complete native success receipt. Original recordings and durable checkpoints remain saved; no retry was started.'};
 if(observed.status==='failed'){const failure=JSON.parse(observed.failureBytes);sdRequire(failure.schemaVersion==='serviceroad.source-developed.failure.v1'&&failure.binding?.jobId===observed.armed.jobId&&failure.binding.requestSha256===observed.armed.nativeWireSha256&&failure.binding.admissionSha256===observed.armed.admissionSha256,'Native failure evidence differs from the exact attempt.');return {...finalization,status:'failed',canContinue:false,error:{code:'source_development_native_failed',message:failure.error},blocker:failure.error,encodingCheckpoint:failure.encodingCheckpoint??null};}
 if(observed.status==='outcome_unknown')return {status:'outcome_unknown',canContinue:false,error:observed.error??{code:'source_development_start_outcome_unknown'},blocker:'The exact GPU Start outcome is unconfirmed. Read-only recovery is required; Start will not be repeated.'};
 return {status:observed.status,canContinue:false};
}
function terminalAccountingPending(observed,context,blocker,accountingError){
 // Execution outcome and financial finalization are separate facts. A known
 // terminal failure must not look running while its unchanged hold is retained.
 // Accounting-only observations deliberately do not parse output receipts.
 const failure=['failed','terminal_receipt_missing'].includes(observed.status)?publicState(observed,context):null;
 return {...failure,status:failure?'failed':'running',canContinue:false,stage:'terminal_accounting_pending',
  requiresFinalization:true,accountingPending:true,accountingComplete:false,
  blocker:`${failure?`${failure.blocker} `:''}Financial accounting remains pending. ${blocker}`,
  ...(accountingError?{accountingError,...(!failure?{error:accountingError}:{})}:{})};
}
/** Deliberately read-only: no preparation, reserve, mark, Start, Stop, slot CAS,
 * settlement, asset import or parent update. Even completed results need the
 * active worker's explicit finalization call before a new Take is created. */
export async function observeSourceDevelopment(input,options={}) {
 const context=await retained(input,options),p=await ports(options),imported=input.accountingOnly?null:await readImported(context,p);if(imported)return imported;
 const observed=await p.transport.observe(context.binding,{accountingOnly:input.accountingOnly===true});
 if(input.accountingOnly&&observed.terminalEvidence)return{status:'terminal_ready',canContinue:false,requiresFinalization:context.work.nativeAttempt.status!=='terminal',accountingComplete:context.work.nativeAttempt.status==='terminal'};
 if(observed.status==='prepared'&&context.work.nativeAttempt.status==='dispatch_armed')return claimObservation(context.work.nativeAttempt,options);
 if(observed.status!=='result_ready')return publicState(observed,context);
 const verified=await verifySourceDevelopmentResult({binding:context.binding,observation:observed,progressionMap:context.work.controls.progressionMap,readArtifact:p.transport.readArtifact});
 return {status:'result_ready',canContinue:false,requiresFinalization:true,sourceDevelopmentReceipt:verified.sourceDevelopmentReceipt};
}
/** Physical failure proof only. This never reads output receipts, settles a
 * hold, changes the parent, or grants another Start to this retained attempt. */
export async function observeSourceDevelopmentTerminalFailure(input,options={}) {
 const context=await retained(input,options),p=await ports(options);
 sdRequire(typeof options.identity?.subject==='string'&&options.identity.subject.length>0,'An authenticated owner is required for terminal projection.');
 const observed=await p.transport.observe(context.binding,{accountingOnly:true}),e=observed.terminalEvidence,a=observed.admission,armed=observed.armed;
 if(observed.status!=='terminal_ready'||e?.status!=='Failed')return null;
 sdRequire(e.jobResourceId===p.runtime.jobResourceId&&e.executionId===`${e.jobResourceId}/executions/${e.executionName}`&&/^[A-Za-z0-9_.()-]+$/.test(e.executionName??'')
  &&e.nativeWireSha256===context.binding.nativeRequestSha256&&e.runtimeTemplateSha256===context.binding.nativeRequest.runtime.templateSha256&&/^[a-f0-9]{64}$/.test(e.armReadbackSha256??'')
  &&observed.execution?.id===e.executionId&&observed.execution.name===e.executionName&&observed.execution.properties?.status==='Failed'&&sdHash(observed.execution)===e.armReadbackSha256,
  'Terminal projection requires the exact failed ARM execution.');
 sdRequire(a?.schemaVersion==='serviceroad.source-developed.admission.v1'&&a.status==='dispatched'&&a.operation==='source_developed_recording'
  &&sdSameUuid(a.actionId,context.record.id)&&a.attemptId===context.binding.attemptId&&a.jobId===context.binding.jobId
  &&a.parentImmutableSha256===context.record.immutableSha256&&a.parentRequestSha256===context.record.financialBudget?.requestSha256
  &&a.policySha256===sdHash(context.record.financialBudget?.policy)&&a.taskId===context.record.financialBudget?.policy?.taskId
  &&a.nativeWireSha256===context.binding.nativeRequestSha256&&a.sourceUseDispatchSha256===context.binding.sourceUseDispatchSha256&&sdEqual(a.runtimeBinding,context.binding.nativeRequest.runtime)
  &&observed.admissionBytes&&sdEqual(JSON.parse(observed.admissionBytes),a)&&armed?.admissionSha256===sha256Hex(observed.admissionBytes)
  &&armed.jobId===a.jobId&&armed.attemptId===a.attemptId&&armed.parentActionId===a.actionId&&armed.nativeWireSha256===a.nativeWireSha256,
  'Terminal projection requires the original parent and financial dispatch admission.');
 const accounting=context.work.nativeAttempt.terminalAccounting,complete=context.work.nativeAttempt.status==='terminal';
 sdRequire(complete||context.work.nativeAttempt.status==='dispatch_armed'&&!accounting,'Terminal projection cannot reinterpret another native attempt state.');
 if(complete){
  const prior=accounting?.evidence,settlement=accounting?.settlement;
  sdRequire(accounting?.version==='source-development-terminal-accounting-v1'&&accounting.nativeWireSha256===context.binding.nativeRequestSha256
   &&accounting.sourceUseDispatchSha256===context.binding.sourceUseDispatchSha256&&accounting.ownSharedSlotReleased===true
   &&prior?.status==='Failed'&&['jobResourceId','executionId','executionName','nativeWireSha256','runtimeTemplateSha256','startTime','endTime'].every(key=>prior[key]===e[key])
   &&/^[a-f0-9]{64}$/.test(prior.armReadbackSha256??'')&&Number.isFinite(Date.parse(prior.startTime))&&Number.isFinite(Date.parse(prior.endTime))&&Date.parse(prior.endTime)>=Date.parse(prior.startTime)
   &&settlement?.state==='settled'&&settlement.reservationId===a.reservationId&&typeof a.reservationId==='string'&&a.reservationId.length>0
   &&Number.isSafeInteger(settlement.settledNanoUsd)&&settlement.settledNanoUsd>=0&&/^[a-f0-9]{64}$/.test(settlement.settlementEvidenceSha256??''),
   'Retained terminal accounting must bind this exact failed execution and original reservation.');
 }
 return {version:'source-development-terminal-failure-observation-v1',songId:context.record.songId,parentActionId:context.record.id,childActionId:input.action.id,stepId:context.step.id,
  recordSha256:sdHash(context.record),jobId:context.binding.jobId,attemptId:context.binding.attemptId,nativeWireSha256:context.binding.nativeRequestSha256,
  sourceUseDispatchSha256:context.binding.sourceUseDispatchSha256,admissionSha256:armed.admissionSha256,executionTemplateSha256:armed.executionTemplateSha256,
  jobResourceId:e.jobResourceId,executionId:e.executionId,executionName:e.executionName,runtimeTemplateSha256:e.runtimeTemplateSha256,armReadbackSha256:e.armReadbackSha256,
  executionStatus:'Failed',outstandingExecution:false,observationOnly:true,accountingPending:!complete,accountingComplete:complete,
  ...(complete?{terminalAccountingSha256:sdHash(accounting)}:{})};
}
/** Active coordinator only. Saved armed/admitted work never obtains a fresh
 * dispatch capability. Restart finalization reads exact terminal evidence and
 * imports the same deterministic output identity without another native job. */
export async function startSourceDevelopment(input,options={}) {
 let context=await retained(input,options);try{sdRequire(input.accountingOnly!==true||input.finalizeOnly===true,'Accounting-only reconciliation cannot authorize Start.','source_development_finalization_only');const p=await ports(options),imported=input.accountingOnly?null:await readImported(context,p);if(imported)return imported;
 let observed=await p.transport.observe(context.binding,{accountingOnly:input.accountingOnly===true});
 if(observed.status==='prepared'){
  sdRequire(input.finalizeOnly!==true,'Finalization-only recovery cannot submit a prepared request.','source_development_finalization_only');
  if(context.work.nativeAttempt.status==='dispatch_armed')return claimObservation(context.work.nativeAttempt,options);
  sdRequire(context.work.nativeAttempt.status==='prepared','A terminal source-development attempt cannot be dispatched again.');
  sdRequire(p.enabled===true,'The explicitly reviewed private source-development runtime is not enabled.','source_development_not_enabled');
  sdRequire(!context.record.error&&!context.record.cancelRequested&&context.record.activeStepId===context.step.id&&context.record.phase==='generating_step','The durable parent is no longer active for this one-use dispatch.');
  sdRequire(sdEqual(context.binding.nativeRequest.runtime,p.runtime.runtimeBinding),'Durable request runtime differs from the configured reviewed artifact.');
  await p.transport.preflightSlot();
  for(const source of [context.binding.nativeRequest.inputs.primaryOriginal,context.binding.nativeRequest.inputs.referenceOriginal])await verifySourceDevelopmentOriginal(context.record.songId,source,p.sourceDependencies);
  // Re-read EVERY immutable input artifact, including the entire primary WAV,
  // before financial admission. Input corruption never starts a paid job.
  for(const key of ['canonicalSource','conversionEvidence','listeningEvidence','progressionMap']){const d=context.binding.nativeRequest.inputs[key],b=await p.store.read(sourceDevelopmentBlobPaths(context.binding.jobId).request+d.path,d.byteCount);sdRequire(b&&b.length===d.byteCount&&sha256Hex(b)===d.sha256,'Prepared source artifact was lost or changed before native admission.');}
  // Discovery is durable before a financial reservation or possible Start. It
  // gives the existing supervisor a bounded cleanup path even when the parent
  // is parked/cancelled or the generation/provider feature flag is disabled.
  await retainSourceDevelopmentObservation(context,p.store);
  const dispatchOwner=randomUUID(),priorAttemptSha256=sdHash(context.work.nativeAttempt),expectedWire=context.binding.nativeRequestSha256;
  // A durable parent CAS, not a process-local promise, owns financial reserve.
  // Competing callers cannot turn another owner's active reservation into a
  // parent budget error or acquire a second one-use admission.
  const claimed=await context.store.update(context.record.action,value=>{
   const saved=value.steps?.[context.step.id]?.music?.sourceDevelopment;
   sdRequire(saved&&saved.nativeRequestSha256===expectedWire,'Source-development launch authority changed during claim.');
   if(saved.nativeAttempt?.status==='dispatch_armed')return false;
   sdRequire(sdHash(saved.nativeAttempt)===priorAttemptSha256&&saved.nativeAttempt.status==='prepared'&&!value.error&&!value.cancelRequested&&value.activeStepId===context.step.id&&value.phase==='generating_step','Source-development parent is no longer dispatchable.');
   saved.nativeAttempt={...saved.nativeAttempt,status:'dispatch_armed',dispatchOwner,dispatchClaimedAt:new Date(Number((options.sourceDevelopmentNow??Date.now)())).toISOString()};
   value.steps[context.step.id].music.sourceDevelopmentSha256=sdHash(saved);
  });
  if(claimed.steps[context.step.id].music.sourceDevelopment.nativeAttempt.dispatchOwner!==dispatchOwner)return claimObservation(claimed.steps[context.step.id].music.sourceDevelopment.nativeAttempt,options);
  context=await retained(input,options);
  let financial;
  try{financial=await (options.prepareAggregateSourceDevelopment??prepareAggregateSourceDevelopment)({record:context.record,step:context.step,requestUtf8:context.binding.nativeRequestUtf8,attemptId:context.binding.attemptId,jobId:context.binding.jobId,owner:`source-development:${context.binding.jobId}`},
   {...options,aggregateReadParent:async()=> (await retained(input,options)).record,verifySourceDevelopmentRuntime:p.transport.qualify});
  }catch(error){error.sourceDevelopmentAttemptSha256=sdHash(context.work.nativeAttempt);error.sourceDevelopmentStepId=context.step.id;throw error;}
  try{observed=await p.transport.start(context.binding,{beforeDispatch:async()=>{const current=await retained(input,options);for(const source of [current.binding.nativeRequest.inputs.primaryOriginal,current.binding.nativeRequest.inputs.referenceOriginal])await verifySourceDevelopmentOriginal(current.record.songId,source,p.sourceDependencies);return financial.beforeDispatch();},beforeStart:async()=>{const current=await retained(input,options);sdRequire(current.work.nativeAttempt.dispatchOwner===dispatchOwner&&!current.record.error&&!current.record.cancelRequested&&current.record.activeStepId===current.step.id&&current.record.phase==='generating_step'&&claimObservation(current.work.nativeAttempt,options).status==='running','Exact parent admission expired, was fenced or is no longer active immediately before Start.');},financialReceipt:financial.receipt,signal:options.signal});}catch(error){error.sourceDevelopmentAttemptSha256=sdHash(context.work.nativeAttempt);error.sourceDevelopmentStepId=context.step.id;throw error;}
 }
 if(observed.terminalEvidence){
  const financialBytes=await p.store.read(sourceDevelopmentBlobPaths(context.binding.jobId).request+'financial-reservation.json',LIMIT.request);sdRequire(financialBytes&&observed.admission,'Exact durable financial reservation/admission missing after terminal GPU execution.');
  context=await retained(input,options);
  const evidence=await retainedTerminalEvidence(context,p,observed.terminalEvidence);
  if(!evidence)return terminalAccountingPending(observed,context,'The GPU execution is terminal, but its complete finish-time evidence is not available yet. Its financial hold and saved artifacts remain unchanged.');
  observed.terminalEvidence=evidence; // Final output lineage shares the first exact stable accounting proof.
  const settlement=await (options.settleAggregateSourceDevelopmentTerminal??settleAggregateSourceDevelopmentTerminal)({record:context.record,step:context.step,financialReceipt:JSON.parse(financialBytes),admission:observed.admission,evidence},options);
  const slot=await p.transport.reconcileGpuSlot(context.binding),reservation=settlement?.reservation;
  if(settlement?.allowed!==true||reservation?.state!=='settled'||slot?.ownAttemptReleased!==true)return terminalAccountingPending(observed,context,'The GPU execution is terminal, but its financial or shared-slot reconciliation is not confirmed. No output was adopted and no new Start is permitted.',{code:reservation?.state==='unsafe'?'source_development_accounting_safety_fuse':'source_development_accounting_unconfirmed'});
  sdRequire(typeof reservation.reservationId==='string'&&/^[a-f0-9]{64}$/.test(reservation.settlementEvidenceSha256??'')&&Number.isSafeInteger(reservation.settledNanoUsd)&&reservation.settledNanoUsd>=0,'Confirmed native settlement receipt is incomplete.');
  const accounting={version:'source-development-terminal-accounting-v1',nativeWireSha256:context.binding.nativeRequestSha256,sourceUseDispatchSha256:context.binding.sourceUseDispatchSha256,evidence,settlement:{reservationId:reservation.reservationId,state:reservation.state,settledNanoUsd:reservation.settledNanoUsd,settlementEvidenceSha256:reservation.settlementEvidenceSha256},ownSharedSlotReleased:true};
  const expectedAttempt=context.work.nativeAttempt.attemptId,expectedJob=context.work.nativeAttempt.jobId;
  await context.store.update(context.record.action,value=>{const saved=value.steps?.[context.step.id]?.music?.sourceDevelopment;sdRequire(saved?.nativeRequestSha256===context.binding.nativeRequestSha256&&saved.nativeAttempt?.attemptId===expectedAttempt&&saved.nativeAttempt.jobId===expectedJob,'Terminal source-development parent authority changed.');if(saved.nativeAttempt.status==='terminal'){sdRequire(sdEqual(saved.nativeAttempt.terminalAccounting,accounting),'Retained terminal accounting conflicts with the first exact settlement.');return false;}saved.nativeAttempt={...saved.nativeAttempt,status:'terminal',terminalAccounting:accounting};value.steps[context.step.id].music.sourceDevelopmentSha256=sdHash(saved);});
  context=await retained(input,options);
  if(input.accountingOnly===true)return{status:'terminal',canContinue:false,accountingComplete:true,requiresFinalization:false};
 }
 if(input.accountingOnly===true)return publicState(observed,context);
 if(observed.status!=='result_ready')return publicState(observed,context);
 const verified=await verifySourceDevelopmentResult({binding:context.binding,observation:observed,progressionMap:context.work.controls.progressionMap,readArtifact:p.transport.readArtifact});
 context=await retained(input,options);
 const state=await retainSourceDevelopmentResult({record:context.record,step:context.step,action:input.action,binding:context.binding,verified},p.resultDependencies);
 const body={version:'source-development-import-v1',parentActionId:context.record.id,childActionId:input.action.id,stepId:context.step.id,nativeWireSha256:context.binding.nativeRequestSha256,state};
 await p.store.create(sourceDevelopmentBlobPaths(context.binding.jobId).request+'imported-result.json',Buffer.from(JSON.stringify({...body,sha256:sdHash(body)})));
 return readImported(context,p);
 }catch(error){error.sourceDevelopmentAttemptSha256??=sdHash(context.work.nativeAttempt);error.sourceDevelopmentStepId??=context.step.id;throw error;}
}

/** Persistence-only recovery of an already successful, fully settled native
 * attempt. Every native body is verified again; no status/error string grants
 * Start, financial reconciliation, or a different output identity. */
async function inspectRetainedSourceDevelopmentResult(input,options){
 const context=await retained(input,options),p=await ports(options),{record,step,work,binding}=context;
 sdRequire(typeof options.identity?.subject==='string'&&record.immutable.executionIdentity?.subject===options.identity.subject,
  'Retained native-result recovery requires the exact authenticated owner.');
 const accounting=work.nativeAttempt?.terminalAccounting;
 sdRequire(work.nativeAttempt?.status==='terminal'&&accounting?.version==='source-development-terminal-accounting-v1'
  &&accounting.nativeWireSha256===binding.nativeRequestSha256&&accounting.sourceUseDispatchSha256===binding.sourceUseDispatchSha256
  &&accounting.ownSharedSlotReleased===true&&accounting.evidence?.status==='Succeeded',
  'Retained native-result recovery requires the original successful settled terminal attempt.');
 sdRequire(work.controlsSha256===sdHash(work.controls)&&work.preparationSha256===sdHash({input:input.action.input,
  attemptId:binding.attemptId,jobId:binding.jobId,artifacts:work.artifacts,runtime:binding.nativeRequest.runtime}),
  'Retained native-result preparation or complete controls changed.');
 const observed=await p.transport.observe(binding),e=observed.terminalEvidence,prior=accounting.evidence;
 sdRequire(observed.status==='result_ready'&&e?.status==='Succeeded'&&e.jobResourceId===p.runtime.jobResourceId
  &&['jobResourceId','executionId','executionName','status','nativeWireSha256','runtimeTemplateSha256','startTime','endTime'].every(key=>prior[key]===e[key])
  &&e.executionId===`${e.jobResourceId}/executions/${e.executionName}`&&/^[A-Za-z0-9_.()-]+$/.test(e.executionName??'')
  &&e.nativeWireSha256===binding.nativeRequestSha256&&e.runtimeTemplateSha256===binding.nativeRequest.runtime.templateSha256
  &&/^[a-f0-9]{64}$/.test(e.armReadbackSha256??'')&&/^[a-f0-9]{64}$/.test(prior.armReadbackSha256??'')
  &&Number.isFinite(Date.parse(prior.startTime))&&Number.isFinite(Date.parse(prior.endTime))&&Date.parse(prior.endTime)>=Date.parse(prior.startTime),
  'The actual terminal execution no longer matches the original successful accounting proof.');
 const paths=sourceDevelopmentBlobPaths(binding.jobId),terminalBytes=await p.store.read(paths.request+'terminal-observation.json',LIMIT.request);
 sdRequire(terminalBytes,'Original stable terminal accounting observation is missing.');
 const {sha256:terminalSha,...terminal}=JSON.parse(terminalBytes);
 sdRequire(terminalSha===sdHash(terminal)&&terminal.version==='source-development-terminal-observation-v1'
  &&terminal.jobId===binding.jobId&&terminal.nativeWireSha256===binding.nativeRequestSha256&&sdEqual(terminal.evidence,prior),
  'Original terminal observation changed; recovery cannot replace settlement evidence.');
 const financialBytes=await p.store.read(paths.request+'financial-reservation.json',LIMIT.request);
 sdRequire(financialBytes&&observed.admissionBytes&&observed.armed?.admissionSha256===sha256Hex(observed.admissionBytes)
  &&sdEqual(JSON.parse(observed.admissionBytes),observed.admission),'Original financial admission is missing or changed.');
 const financial=JSON.parse(financialBytes),settlement=await (options.observeSourceDevelopmentSettledReservation??
  (await import('./aggregate-source-development-budget.mjs')).observeSourceDevelopmentSettledReservation)
  ({record,step,financialReceipt:financial,admission:observed.admission,accounting},options);
 sdRequire(sdEqual(settlement,accounting.settlement),'Original settled reservation does not match terminal accounting.');
 // ARM metadata can change after completion. Use the first exact, already
 // settled evidence in output lineage; never compute a new settlement hash.
 observed.terminalEvidence=prior;
 const verified=await verifySourceDevelopmentResult({binding,observation:observed,progressionMap:work.controls.progressionMap,readArtifact:p.transport.readArtifact});
 const proof={version:'source-development-retained-result-v1',songId:record.songId,parentActionId:record.id,stepId:step.id,
  parentActionSha256:sdHash(record.action),immutableSha256:record.immutableSha256,planSha256:record.planSha256,
  baseRevisionId:input.action.baseRevisionId,sourceDocumentSha256:input.action.sourceDocumentSha256,
  childActionId:input.action.id,childActionSha256:sdHash(input.action),jobId:binding.jobId,attemptId:binding.attemptId,
  nativeWireSha256:binding.nativeRequestSha256,sourceUseDispatchSha256:binding.sourceUseDispatchSha256,
  preparationSha256:work.preparationSha256,controlsSha256:work.controlsSha256,terminalAccountingSha256:sdHash(accounting),
  financialReceiptSha256:financial.receiptSha256,policySha256:record.financialBudget.policySha256,taskId:record.financialBudget.taskId,
  nativeReceiptSha256:verified.sourceDevelopmentReceipt.nativeReceiptSha256,audio:verified.sourceDevelopmentReceipt.audio};
 const fresh=await context.store.read(record.action);
 sdRequire(fresh?.value&&sdHash(fresh.value)===sdHash(record),'The retained parent changed during native-result verification.');
 return {context,p,verified,proof};
}
export async function observeSourceDevelopmentResultRecovery(input,options={}){
 return (await inspectRetainedSourceDevelopmentResult(input,options)).proof;
}
export async function finalizeSourceDevelopmentResultRecovery(input,options={}){
 sdRequire(input.finalizeOnly===true&&input.accountingOnly!==true&&input.expectedRecovery,
  'Native-result recovery is finalization-only.','source_development_finalization_only');
 const {context,p,verified,proof}=await inspectRetainedSourceDevelopmentResult(input,options);
 sdRequire(sdEqual(proof,input.expectedRecovery)&&typeof options.verifySourceDevelopmentResultRecoveryCurrent==='function',
  'The exact retained native result and current Song must be verified before import.');
 await options.verifySourceDevelopmentResultRecoveryCurrent(context.record);
 const imported=await readImported(context,p);
 if(imported){
  sdRequire(imported.output?.sha256===proof.audio.sha256&&imported.output.byteCount===proof.audio.byteCount
   &&imported.output.decodedSampleCount===proof.audio.sampleCount&&imported.output.receiptSha256===proof.nativeReceiptSha256
   &&imported.output.generationId===stableUuid(`source-development-generation:v1:${context.binding.jobId}`)
   &&sdEqual(imported.output.takeIds,[stableUuid(`source-development-take:v1:${context.binding.jobId}`)])
   &&sdEqual(imported.sourceDevelopmentReceipt,verified.sourceDevelopmentReceipt),
   'Saved imported output differs from the fully verified retained native result.');
  for(const [assetId,expected] of [[imported.output.assetId,verified.audioBytes],[imported.output.receiptAssetId,verified.receiptBytes]]){
   const asset=await p.resultDependencies.getAsset(assetId);
   sdRequire(typeof asset?.blobName==='string'&&typeof p.resultDependencies.downloadBlob==='function','Recovered output Blob readback is required.');
   const response=await p.resultDependencies.downloadBlob(asset.blobName,0,expected.length+1),chunks=[];let count=0;
   sdRequire(response.readableStreamBody,'Recovered output Blob has no readable body.');
   try{for await(const chunk of response.readableStreamBody){count+=chunk.length;sdRequire(count<=expected.length,'Recovered output Blob exceeds its exact bound.');chunks.push(chunk);}}finally{response.readableStreamBody?.destroy?.();}
   sdRequire(count===expected.length&&sha256Hex(Buffer.concat(chunks))===sha256Hex(expected),'Recovered output Blob differs from the exact native result.');
  }
  return imported;
 }
 const state=await retainSourceDevelopmentResult({record:context.record,step:context.step,action:input.action,binding:context.binding,verified},p.resultDependencies);
 const body={version:'source-development-import-v1',parentActionId:context.record.id,childActionId:input.action.id,stepId:context.step.id,nativeWireSha256:context.binding.nativeRequestSha256,state};
 await p.store.create(sourceDevelopmentBlobPaths(context.binding.jobId).request+'imported-result.json',Buffer.from(JSON.stringify({...body,sha256:sdHash(body)})));
 const saved=await readImported(context,p);sdRequire(sdEqual(saved,state),'Retained native-result import checkpoint changed after persistence.');return saved;
}
