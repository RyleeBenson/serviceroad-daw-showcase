import {mixedProductionStageView} from './production-mixed-stages.mjs';
import {assertProductionStageReceiptBound} from './production-stage-limits.mjs';
import {randomUUID} from 'node:crypto';
import {HttpError,requireUuid,stableJson,stableUuid} from './domain.mjs';
import {createProductionBinding,productionHash,validateProductionDecision} from './production-decision.mjs';
import {validateSongPlanDocument} from './song-plan.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';
import {compileSongEffectiveSchedule} from './song-effective-schedule.mjs';
import {createSongPlanPublication} from './song-plan-publication.mjs';
import {productionStageCapabilityProof,productionStageCommandCapabilities,productionStageSurvivingCapabilities,PRODUCTION_STAGE_CAPABILITY_VERSION} from './production-compiler.mjs';

const MAX_NODES=16,MAX_DOCUMENT_BYTES=512*1024,LEASE_MS=60000;
const clone=value=>JSON.parse(stableJson(value));
const fail=(status,code,message)=>{throw new HttpError(status,code,message);};
const integrity=message=>fail(409,'production_stage_integrity',message);
const hash=productionHash;
function candidateId(songId,requestKey){if(typeof requestKey!=='string'||!requestKey.trim()||requestKey.length>128)fail(400,'invalid_idempotency_key','Supply a stable bounded idempotency key for this candidate.');return stableUuid(`production-stage:v1:${requireUuid(songId,'songId')}:${requestKey}`);}
function boundedDocument(value){const document=validateSongPlanDocument(clone(value));if(Buffer.byteLength(stableJson(document))>MAX_DOCUMENT_BYTES)fail(400,'production_stage_bound','The staged document exceeds this bounded adapter limit.');return document;}
function orderOperations(decision){
 if(!decision.operations.length||decision.operations.length>MAX_NODES)fail(400,'production_stage_bound','Stage between one and sixteen explicit operations.');
 const ordered=[],seen=new Set(),active=new Set(),index=new Map(decision.operations.map(op=>[op.id,op]));
 if(index.size!==decision.operations.length)integrity('Duplicate production operation identity.');
 function visit(op){if(active.has(op.id))integrity('Production dependency cycle.');if(seen.has(op.id))return;active.add(op.id);for(const id of op.dependencies){if(!index.has(id))integrity('Missing production dependency.');visit(index.get(id));}active.delete(op.id);seen.add(op.id);ordered.push(op);}
 decision.operations.forEach(visit);return ordered;
}
function sourceSnapshot(raw){
 const source=clone({...raw,songId:requireUuid(raw.songId,'songId'),baseRevisionId:requireUuid(raw.baseRevisionId,'baseRevisionId'),reviewedBaseRevisionId:raw.reviewedBaseRevisionId?requireUuid(raw.reviewedBaseRevisionId,'reviewedBaseRevisionId'):null,references:raw.references??[]});
 source.document=boundedDocument(source.document);
 const decision=validateProductionDecision(source.document.production,{document:source.document,references:source.references,songId:source.songId});
 if(decision.application)fail(409,'production_stage_applied','This production proposal was already applied.');
 const actual=createProductionBinding(source),expected=decision.binding;
 for(const key of Object.keys(actual)){if(key==='baseRevisionId')continue;if(stableJson(actual[key])!==stableJson(expected[key]))fail(409,'production_stage_stale','The saved decision differs from the exact source root, references or protections.');}
 if(![source.baseRevisionId,source.reviewedBaseRevisionId].includes(requireUuid(expected.baseRevisionId,'decisionBaseRevisionId')))fail(409,'production_stage_stale','The decision does not belong to this source revision.');
 orderOperations(decision);return source;
}
const adapterIdentity=adapter=>({id:adapter.id,version:adapter.version,profileHash:adapter.profileHash,costAction:adapter.costAction,sideEffects:adapter.sideEffects,capabilities:[...adapter.capabilities].sort()});
function usableAdapter(adapter){return adapter&&typeof adapter.id==='string'&&typeof adapter.version==='string'&&/^[a-f0-9]{64}$/.test(adapter.profileHash??'')&&adapter.costAction==='none'&&adapter.sideEffects==='none'&&Array.isArray(adapter.capabilities)&&typeof adapter.preflight==='function'&&typeof adapter.execute==='function'&&typeof adapter.verify==='function';}
function requirementCoverage(decision,nodes,document=null,originalDocument=null){
 return decision.intent.hardRequirements.map(requirement=>({requirementId:requirement.id,capability:requirement.capability,operations:nodes.filter(node=>node.capabilityProof&&(document?productionStageSurvivingCapabilities(node.capabilityProof,document,originalDocument):node.capabilityProof.capabilities).includes(requirement.capability)).map(node=>({operationId:node.operationId,proofHash:hash(node.capabilityProof)}))}));
}
function assertAdmittedProof(operation,beforeDocument,afterDocument,proof,adapter){
 const expected=productionStageCapabilityProof({operation,beforeDocument,afterDocument});
 if(stableJson(proof)!==stableJson(expected)||expected.capabilities.some(capability=>!adapter.capabilities.includes(capability))||operation.requiredCapabilities.some(capability=>!expected.capabilities.includes(capability)))integrity('The stage capability proof does not match its actual command result or required capabilities.');
 return expected;
}
function finalManifest(record,document){
 const outputs=record.graph.nodes.map(node=>({operationId:node.operationId,kind:node.kind,outputHash:hash(record.nodes[node.operationId].output.document)}));
 const verifiedResults=record.graph.nodes.map(node=>({operationId:node.operationId,resultHash:record.nodes[node.operationId].outputHash}));
 const capabilityCoverage=record.graph.schemaVersion===2?requirementCoverage(record.source.document.production,record.graph.nodes,document,record.source.document).map(requirement=>({...requirement,operations:requirement.operations.map(operation=>({...operation,resultHash:record.nodes[operation.operationId].outputHash}))})):null;
 if(capabilityCoverage?.some(requirement=>!requirement.operations.length))integrity('A hard requirement has no verified operation result surviving in the final candidate.');
 const manifest={schemaVersion:1,graphHash:record.graphHash,sourceHash:record.graph.sourceHash,decisionHash:record.graph.decisionHash,outputs,verifiedResults,...(capabilityCoverage?{capabilityProofVersion:PRODUCTION_STAGE_CAPABILITY_VERSION,capabilityCoverage}:{}),costAction:'none',audioProduced:false};
 const outputManifestHash=hash(manifest),documentHash=hash(document);
 return {document,documentHash,outputManifest:manifest,outputManifestHash,candidateManifestHash:hash({outputManifestHash,documentHash})};
}
function stageInput(record,node){
 const stateParent=node.stateParentId?record.nodes[node.stateParentId]:null;
 if(node.stateParentId&&stateParent?.status!=='verified')integrity('The exact preceding state has no verified output.');
 const document=stateParent?stateParent.output.document:record.source.document;
 const parents=node.dependencies.map(id=>{const parent=record.nodes[id];if(parent?.status!=='verified')integrity('A required dependency has no verified output.');return {operationId:id,outputHash:parent.outputHash};});
 const input={schemaVersion:1,graphHash:record.graphHash,operationId:node.operationId,childOperationId:stableUuid(`production-stage-child:v1:${record.id}:${node.operationId}`),adapter:node.adapter,sourceHash:record.graph.sourceHash,decisionHash:record.graph.decisionHash,inputDocumentHash:hash(document),parents,effectiveRequest:node.effectiveRequest};
 return {input,inputHash:hash(input),document};
}
function validateOutput(record,node,input,raw){
 if(!raw||raw.schemaVersion!==1||raw.kind!=='song_document'||raw.audioProduced!==false||!Array.isArray(raw.assets)||raw.assets.length||!raw.receipt||Object.keys(raw).some(key=>!['schemaVersion','kind','document','receipt','audioProduced','assets'].includes(key)))integrity('This staged adapter requires a typed editable-document output, without a claimed audio render.');
 const output={...clone(raw),document:boundedDocument(raw.document)};
 if(hash(output.document)!==node.expectedDocumentHash)integrity('The result differs from the complete graph’s admitted editable output.');
 const operation=record.source.document.production.operations.find(operation=>operation.id===node.operationId);
 const proof=assertAdmittedProof(operation,input.document,output.document,output.receipt.capabilityProof,node.adapter);
 if(stableJson(proof)!==stableJson(node.capabilityProof))integrity('The result capability proof differs from its admitted operation.');
 assertProductionStageReceiptBound(operation,output.receipt);
 assertSongRevisionPreservation(record.source.document,output.document);
 return {...output,execution:{childOperationId:input.input.childOperationId,inputHash:input.inputHash,adapter:node.adapter}};
}
function assertRecord(record,songId,id){
 if(!record||record.schemaVersion!==1||record.id!==id||record.songId!==songId||record.graphHash!==hash(record.graph)||record.graph.sourceHash!==hash(record.source)||record.graph.decisionHash!==hash(record.source?.document?.production)||record.graph.sourceRevisionId!==record.source.baseRevisionId||record.graph.songId!==songId||record.graph.candidateId!==id)integrity('The retained candidate identity or exact source changed.');
 sourceSnapshot(record.source);
 if(![1,2].includes(record.graph.schemaVersion))integrity('Unsupported retained stage graph version.');
 const ordered=orderOperations(record.source.document.production);
 if(record.graph.nodes.length!==ordered.length||Object.keys(record.nodes).length!==ordered.length||!['blocked','pending','running','editable_ready','failed','outcome_unknown','cancelled','stale','publication_pending','saved'].includes(record.phase)||![null,'keep','cancel'].includes(record.arbitration))integrity('Invalid candidate graph or terminal state.');
 let previous=null,unverified=false,previewHash=hash(record.source.document);
 for(const [index,node]of record.graph.nodes.entries()){
  const operation=ordered[index],state=record.nodes[node.operationId];
  if(node.operationId!==operation.id||node.kind!==operation.kind||node.operationHash!==hash(operation)||node.stateParentId!==previous||stableJson(node.dependencies)!==stableJson([...new Set([...operation.dependencies,...(previous?[previous]:[])])])||node.mandatory!==true||!state||!['pending','running','verified','failed','outcome_unknown'].includes(state.status))integrity('Retained stage dependency or operation identity changed.');
  if(record.graph.schemaVersion===2){
   const proof=node.capabilityProof;
   if(proof&&(proof.schemaVersion!==1||proof.compilerVersion!==PRODUCTION_STAGE_CAPABILITY_VERSION||proof.operationId!==operation.id||proof.operationHash!==node.operationHash||proof.inputDocumentHash!==previewHash||proof.outputDocumentHash!==node.expectedDocumentHash||!Array.isArray(proof.effects)||stableJson(proof.capabilities)!==stableJson([...new Set(proof.effects.map(effect=>effect.capability))].sort())||proof.capabilities.some(capability=>!productionStageCommandCapabilities(operation).includes(capability)||!node.adapter?.capabilities?.includes(capability))))integrity('The retained capability proof differs from its command, adapter or input/output identity.');
   if(!record.graph.blockers.length&&(!proof||operation.requiredCapabilities.some(capability=>!proof.capabilities.includes(capability))))integrity('An admitted stage has no proof of every required capability.');
  }
  if(node.expectedDocumentHash)previewHash=node.expectedDocumentHash;
  if(state.status==='verified'){
   if(unverified||state.outputHash!==hash(state.output))integrity('A stage output or preceding closure changed.');
   const input=stageInput(record,node);
   if(state.inputHash!==input.inputHash||state.output.execution?.inputHash!==input.inputHash||state.output.execution?.childOperationId!==input.input.childOperationId||stableJson(state.output.execution?.adapter)!==stableJson(node.adapter))integrity('A stage output belongs to different effective inputs.');
  }else{unverified=true;if(state.output!==null||state.outputHash!==null)integrity('An unverified stage cannot expose an accepted output.');}
  previous=node.operationId;
 }
 if(record.graph.schemaVersion===2&&(record.graph.capabilityProofVersion!==PRODUCTION_STAGE_CAPABILITY_VERSION||stableJson(record.graph.requirementCoverage)!==stableJson(requirementCoverage(record.source.document.production,record.graph.nodes))||(!record.graph.blockers.length&&record.graph.requirementCoverage.some(requirement=>!requirement.operations.length))))integrity('Retained hard-requirement coverage changed or is incomplete.');
 if(record.graph.blockers.length&&!['blocked','cancelled'].includes(record.phase))integrity('A blocked graph cannot advance to execution or publication.');
 if(record.candidate){
  if(unverified||stableJson(finalManifest(record,record.candidate.document))!==stableJson(record.candidate))integrity('The assembled candidate manifest changed or lost mandatory outputs.');
 }
 if(['editable_ready','publication_pending','saved'].includes(record.phase)&&!record.candidate)integrity('Candidate readiness requires the complete verified manifest.');
 if(record.phase==='saved'&&(record.publication?.status!=='saved'||record.arbitration!=='keep'))integrity('Saved candidate state requires an immutable Keep and verified publication.');
 if(record.arbitration==='cancel'&&record.phase!=='cancelled')integrity('Cancelled arbitration cannot become an accepted candidate.');
 return record;
}

/** All state changes are persisted CAS transitions. Injectable adapters are
 * trusted server code, never graph-supplied programs. Paid admission is absent. */
export function createProductionStages({store,executors,finalize,append,readPublication,assertInTransaction,admitSource,mixedStages=null,now=()=>Date.now(),leaseMs=LEASE_MS}={}){
 if(!store||!executors||typeof finalize!=='function'||!Number.isSafeInteger(leaseMs)||leaseMs<1000)throw new Error('A durable store, verified executor registry and finalizer are required.');
 const registry=executors instanceof Map?executors:new Map(Object.entries(executors));
 async function load(songId,id){songId=requireUuid(songId,'songId');id=requireUuid(id,'candidateId');const saved=await store.readVersioned(songId,id);if(!saved)return null;if(saved.value.graph?.schemaVersion===3){if(!mixedStages)integrity('Mixed stage runtime is unavailable.');mixedStages.assertRecord(saved.value,songId,id);}else assertRecord(saved.value,songId,id);return saved;}
 async function mutate(songId,id,change){
  for(let retry=0;retry<32;retry++){
   const saved=await load(songId,id);if(!saved)fail(404,'not_found','Staged candidate was not found.');
   const value=clone(saved.value),result=change(value);
   if(result===false)return saved.value;
   value.updatedAt=new Date(now()).toISOString();assertRecord(value,songId,id);
   if(await store.compareAndSwap(songId,id,saved.etag,value))return value;
  }
  fail(409,'production_stage_busy','Another request is updating this candidate. Recover the same candidate.');
 }
 function executor(node){const adapter=registry.get(node.kind);if(!usableAdapter(adapter)||stableJson(adapterIdentity(adapter))!==stableJson(node.adapter))fail(409,'production_stage_adapter_changed','The admitted adapter version or assets changed. Retain this candidate and reconcile its exact executor.');return adapter;}
 async function verifyOutputs(record){
  if(record.graph.schemaVersion!==2)fail(409,'production_stage_adapter_changed','This historical graph has no current command capability proofs. Only an already committed exact publication may be read back.');
  let previewDocument=record.source.document;
  for(const node of record.graph.nodes){
   if(!node.adapter)continue;
   const adapter=executor(node);
   if(record.graph.blockers.length)continue;
   const operation=record.source.document.production.operations.find(operation=>operation.id===node.operationId);
   const admitted=await adapter.preflight({source:clone(record.source),decision:clone(record.source.document.production),operation:clone(operation),operationId:node.operationId,stagedDocument:clone(previewDocument)}),after=boundedDocument(admitted.previewDocument);
   const proof=assertAdmittedProof(operation,previewDocument,after,admitted.capabilityProof,adapter);
   if(hash(after)!==node.expectedDocumentHash||stableJson(admitted.effectiveRequest)!==stableJson(node.effectiveRequest)||stableJson(proof)!==stableJson(node.capabilityProof))integrity('The retained stage admission differs from its current exact operation and capability proof.');
   previewDocument=after;
  }
  if(!record.graph.blockers.length&&requirementCoverage(record.source.document.production,record.graph.nodes,previewDocument,record.source.document).some(requirement=>!requirement.operations.length))integrity('An admitted hard requirement lost its final operation result.');
  for(const node of record.graph.nodes){const state=record.nodes[node.operationId];if(state.status!=='verified')break;const adapter=executor(node),input=stageInput(record,node),raw=clone(state.output);delete raw.execution;validateOutput(record,node,input,raw);if(await adapter.verify(context(record,node,input),raw)!==true)integrity('The retained stage output failed its actual adapter verification.');}
  if(record.candidate){const expected=await assemble(record);if(stableJson(expected)!==stableJson(record.candidate))integrity('The final candidate differs from its verified stage closure.');}
 }
 function context(record,node,input){return {source:clone(record.source),decision:clone(record.source.document.production),operationId:node.operationId,operation:clone(record.source.document.production.operations.find(op=>op.id===node.operationId)),stagedDocument:clone(input.document),effectiveRequest:clone(node.effectiveRequest),childOperationId:input.input.childOperationId,inputHash:input.inputHash};}
 async function assemble(record){
  if(record.graph.nodes.some(node=>record.nodes[node.operationId].status!=='verified'))integrity('A mandatory stage is missing.');
  const last=record.nodes[record.graph.nodes.at(-1).operationId].output.document;
  const draft=finalManifest(record,last);
  const result=await finalize({source:clone(record.source),decision:clone(record.source.document.production),stagedDocument:clone(last),graphHash:record.graphHash,manifestHash:draft.outputManifestHash,outputs:clone(draft.outputManifest.outputs)});
  const document=boundedDocument(result.afterDocument);assertSongRevisionPreservation(record.source.document,document);
  return finalManifest(record,document);
 }
 async function create({source:raw,requestKey}){
  const source=sourceSnapshot(raw),decision=source.document.production,songId=source.songId,id=candidateId(songId,requestKey);
  const existing=await load(songId,id);
  if(existing){if(existing.value.graph.sourceHash!==hash(source))fail(409,'production_stage_key_conflict','This candidate key already belongs to different immutable source inputs.');return {candidate:existing.value,reused:true};}
  if(admitSource)await admitSource({source:clone(source)});
  const blockers=[],nodes=[];let previous=null,previewDocument=clone(source.document);
  for(const operation of orderOperations(decision)){
   const adapter=registry.get(operation.kind);let admitted=null,identity=null,expectedDocumentHash=null,capabilityProof=null;
   if(!usableAdapter(adapter))blockers.push({operationId:operation.id,code:'adapter_unavailable',message:'This operation has no admitted no-cost staged executor.'});
   else{
    identity=adapterIdentity(adapter);
    if(operation.requiredCapabilities.some(value=>!adapter.capabilities.includes(value)))blockers.push({operationId:operation.id,code:'operation_capability_unavailable',message:'The selected adapter cannot satisfy every required operation capability.'});
    try{const preflight=await adapter.preflight({source:clone(source),decision:clone(decision),operation:clone(operation),operationId:operation.id,stagedDocument:clone(previewDocument)});admitted=clone(preflight.effectiveRequest);if(Buffer.byteLength(stableJson(admitted))>64*1024)throw new Error('The effective stage request exceeds its bound.');const after=boundedDocument(preflight.previewDocument);assertSongRevisionPreservation(source.document,after);capabilityProof=assertAdmittedProof(operation,previewDocument,after,preflight.capabilityProof,adapter);expectedDocumentHash=hash(after);previewDocument=after;}
    catch(error){blockers.push({operationId:operation.id,code:error.code??'stage_preflight_failed',message:String(error.message).slice(0,500)});}
   }
   if(operation.unresolvedAssumptions.length)blockers.push({operationId:operation.id,code:'unresolved_assumptions',message:'Resolve this operation’s assumptions before executing the graph.'});
   nodes.push({operationId:operation.id,kind:operation.kind,operationHash:hash(operation),dependencies:[...new Set([...operation.dependencies,...(previous?[previous]:[])])],stateParentId:previous,mandatory:true,adapter:identity,effectiveRequest:admitted,expectedOutput:'song_document',expectedDocumentHash,capabilityProof});previous=operation.id;
  }
  const coverage=requirementCoverage(decision,nodes);
  for(const requirement of requirementCoverage(decision,nodes,previewDocument,source.document))if(!requirement.operations.length)blockers.push({operationId:null,code:'capability_unavailable',message:`No admitted stage result can satisfy ${requirement.capability} in the final candidate.`});
  for(const issue of decision.openIssues)if(['capability','missingEvidence','permission','userChoice'].includes(issue.kind))blockers.push({operationId:null,code:'unresolved_issue',message:issue.message.slice(0,500)});
  let schedule=null;try{schedule=compileSongEffectiveSchedule({songId,revision:{id:source.baseRevisionId,document:source.document}});}catch(error){blockers.push({operationId:null,code:error.code??'schedule_unavailable',message:String(error.message).slice(0,500)});}
  const graph={schemaVersion:2,capabilityProofVersion:PRODUCTION_STAGE_CAPABILITY_VERSION,requirementCoverage:coverage,candidateId:id,songId,sourceRevisionId:source.baseRevisionId,sourceHash:hash(source),decisionHash:hash(decision),protectionHash:decision.binding.protectionHash,scheduleHash:schedule?.scheduleSha256??null,requestKeyHash:hash(requestKey),costAction:'none',nodes,blockers};
  const timestamp=new Date(now()).toISOString(),record={schemaVersion:1,id,songId,source,graph,graphHash:hash(graph),phase:blockers.length?'blocked':'pending',nodes:Object.fromEntries(nodes.map(node=>[node.operationId,{status:'pending',inputHash:null,output:null,outputHash:null,error:null}])),candidate:null,arbitration:null,lease:null,fence:0,publication:null,lateOutputs:[],createdAt:timestamp,updatedAt:timestamp};
  assertRecord(record,songId,id);
  if(await store.compareAndSwap(songId,id,null,record))return {candidate:record,reused:false};
  const raced=await load(songId,id);if(!raced||raced.value.graphHash!==record.graphHash)fail(409,'production_stage_key_conflict','A concurrent candidate used this key for different immutable inputs.');return {candidate:raced.value,reused:true};
 }
 function fence(record,token){if(record.arbitration==='cancel'||record.lease?.token!==token||record.lease.expiresAt<=now())fail(409,'production_stage_fence_lost','This worker no longer owns the candidate. Retained outputs cannot publish it.');}
 async function run(songId,id){
  songId=requireUuid(songId,'songId');id=requireUuid(id,'candidateId');
  let saved=await load(songId,id);if(!saved)fail(404,'not_found','Staged candidate was not found.');
  await verifyOutputs(saved.value);
  if(['editable_ready','saved','cancelled','blocked','failed','stale','publication_pending'].includes(saved.value.phase))return saved.value;
  const token=randomUUID();let record=await mutate(songId,id,value=>{if(value.arbitration)fail(409,'production_stage_decided','This candidate already has an immutable Keep or Cancel decision.');if(value.lease&&value.lease.expiresAt>now())fail(409,'production_stage_busy','Another worker owns this staged candidate.');value.fence++;value.lease={token,fence:value.fence,expiresAt:now()+leaseMs};value.phase='running';});
  try{
   for(const node of record.graph.nodes){
    record=(await load(songId,id)).value;fence(record,token);
    if(record.nodes[node.operationId].status==='verified')continue;
    const adapter=executor(node),input=stageInput(record,node),recovering=['running','outcome_unknown'].includes(record.nodes[node.operationId].status);
    if(recovering&&record.nodes[node.operationId].inputHash!==input.inputHash)integrity('Recovery inputs differ from the immutable dispatched request.');
    record=await mutate(songId,id,value=>{fence(value,token);value.lease.expiresAt=now()+leaseMs;const state=value.nodes[node.operationId];state.status='running';state.inputHash=input.inputHash;state.error=null;});
    let output;
    try{
     const contextValue=context(record,node,input);
     if(recovering){if(typeof adapter.recover!=='function')fail(409,'production_stage_outcome_unknown','A prior child dispatch has no verified result; blind redispatch is blocked.');output=await adapter.recover(contextValue);if(!output)fail(409,'production_stage_outcome_unknown','The original child outcome remains unresolved.');}
     else output=await adapter.execute(contextValue);
     const verified=validateOutput(record,node,input,output);
     if(await adapter.verify(contextValue,output)!==true)integrity('The stage result failed its registered verifier.');
     try{record=await mutate(songId,id,value=>{fence(value,token);const state=value.nodes[node.operationId];if(state.status!=='running'||state.inputHash!==input.inputHash)integrity('The running stage identity changed.');Object.assign(state,{status:'verified',output:verified,outputHash:hash(verified),error:null});});}
     catch(error){if(error.code==='production_stage_fence_lost')await mutate(songId,id,value=>{if(!value.lateOutputs.some(item=>item.outputHash===hash(verified)))value.lateOutputs.push({operationId:node.operationId,inputHash:input.inputHash,outputHash:hash(verified),output:verified,acceptance:'quarantined'});});throw error;}
    }catch(error){
     // A lost result-write acknowledgement may already have stored verified
     // bytes. Never downgrade that evidence on the basis of the transport error.
     const latest=await load(songId,id);if(latest?.value.nodes[node.operationId].status==='verified'){record=latest.value;continue;}
     if(error.code==='production_stage_fence_lost')throw error;
     record=await mutate(songId,id,value=>{fence(value,token);const status=error.definitiveFailure===true||error.code==='production_stage_integrity'?'failed':'outcome_unknown';value.nodes[node.operationId].status=status;value.nodes[node.operationId].error={code:error.code??'stage_execution_unknown',message:String(error.message).slice(0,500)};value.phase=status;value.lease=null;});return record;
    }
   }
   await verifyOutputs(record);const candidate=await assemble(record);
   return await mutate(songId,id,value=>{fence(value,token);value.candidate=candidate;value.phase='editable_ready';value.lease=null;});
  }catch(error){
   if(error.code==='production_stage_fence_lost'){const latest=await load(songId,id);return latest.value;}
   await mutate(songId,id,value=>{if(value.lease?.token!==token)return false;value.lease=null;value.phase='outcome_unknown';});throw error;
  }
 }
 async function cancel(songId,id){return mutate(requireUuid(songId,'songId'),requireUuid(id,'candidateId'),value=>{if(value.arbitration==='keep')fail(409,'production_stage_keep_won','Keep already won this candidate’s immutable publication decision.');if(value.arbitration==='cancel')return false;value.arbitration='cancel';value.phase='cancelled';value.fence++;value.lease=null;});}
 function publicationFor(record){if(!record.candidate)fail(409,'production_stage_not_ready','Every mandatory stage must have a verified result before Keep.');return createSongPlanPublication({songId:record.songId,operationId:record.id,baseRevisionId:record.graph.sourceRevisionId,candidateManifestHash:record.candidate.candidateManifestHash,purpose:'production_stages_keep'});}
 async function keep(songId,id){
  songId=requireUuid(songId,'songId');id=requireUuid(id,'candidateId');
  let record=(await load(songId,id))?.value;if(!record)fail(404,'not_found','Staged candidate was not found.');
  if(!append||!readPublication||!assertInTransaction)fail(503,'production_stage_publication_unavailable','The staged publication gate is not configured.');
  const publication=publicationFor(record);
  const recovered=await readPublication({songId,publication});
  if(recovered){await mutate(songId,id,value=>{if(value.arbitration==='cancel')integrity('A cancelled candidate has a committed publication.');value.arbitration='keep';value.phase='saved';value.publication={status:'saved',revisionId:recovered.publishedRevision.id,capabilityQualification:'historical_unrequalified'};value.lease=null;});return {candidate:(await load(songId,id)).value,plan:recovered,reused:true};}
  await verifyOutputs(record);
  record=await mutate(songId,id,value=>{if(value.arbitration==='cancel')fail(409,'production_stage_cancelled','Cancellation won before Keep.');if(!['editable_ready','publication_pending'].includes(value.phase))fail(409,'production_stage_not_ready','The candidate cannot be published in its current state.');value.arbitration='keep';value.phase='publication_pending';value.publication={status:'pending',revisionId:null};});
  try{
   const result=await append({songId,baseRevisionId:record.graph.sourceRevisionId,document:record.candidate.document,origin:'user_edit',summary:'Kept reviewed staged production edits'}, {publication,beforeWrite:async contextValue=>{
    const retained=(await load(songId,id))?.value;
    if(!retained||retained.arbitration!=='keep'||retained.candidate.candidateManifestHash!==record.candidate.candidateManifestHash)integrity('The immutable Keep identity changed.');
    await assertInTransaction({...contextValue,songId,source:record.source,graph:record.graph,candidateManifest:record.candidate});
   }});
   if(result?.stale||result?.invalidPlanAsset||result?.invalidPlanContext){await mutate(songId,id,value=>{if(value.phase==='saved')return false;value.phase='stale';value.publication={status:'rejected',revisionId:null};});fail(409,'production_stage_stale','The Song, source selection or protection changed. The candidate remains retained; it was not rebased.');}
   if(result?.publication?.status!=='saved'||!result?.publishedRevision?.id)fail(503,'production_stage_publication_unknown','Keep requires exact saved-revision readback. Recover this same candidate.');
   record=await mutate(songId,id,value=>{value.phase='saved';value.publication={status:'saved',revisionId:result.publishedRevision.id};});return {candidate:record,plan:result,reused:result.reused===true};
  }catch(error){
   await mutate(songId,id,value=>{if(value.phase==='saved')return false;if(error.code==='production_stage_stale'){value.phase='stale';value.publication={status:'rejected',revisionId:null};}else value.publication={status:'reconciliation_required',revisionId:null};});
   throw error;
  }
 }
 async function get(songId,id){
  const record=(await load(requireUuid(songId,'songId'),requireUuid(id,'candidateId')))?.value??null;
  if(!record)return null;
  if(record.candidate&&readPublication){
   // Historical publication is evidence of an earlier immutable save, not a
   // current executor qualification. Do not hide its exact receipt behind a
   // changed adapter, or expose an unpublished legacy result as newly ready.
   const recovered=await readPublication({songId:record.songId,publication:publicationFor(record)});
   if(recovered){
    if(record.arbitration==='cancel'||!recovered.publishedRevision?.document||hash(recovered.publishedRevision.document)!==record.candidate.documentHash)integrity('Historical publication differs from the retained exact candidate.');
    return {...record,phase:'saved',arbitration:'keep',publication:{status:'saved',revisionId:recovered.publishedRevision.id,capabilityQualification:'historical_unrequalified'}};
   }
  }
  await verifyOutputs(record);return record;
 }
 async function find({songId,requestKey,baseRevisionId,decisionHash}){songId=requireUuid(songId,'songId');const record=(await load(songId,candidateId(songId,requestKey)))?.value??null;if(record&&(record.graph.sourceRevisionId!==requireUuid(baseRevisionId,'baseRevisionId')||record.graph.decisionHash!==decisionHash))fail(409,'production_stage_key_conflict','This candidate key belongs to another exact revision or reviewed decision.');return record;}
 async function list(songId,{limit=5,cursor=null}={}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>5)fail(400,'invalid_production_stage_page','Read at most five staged candidate summaries per page.');
  songId=requireUuid(songId,'songId');const page=await store.list(songId,{limit,cursor}),candidates=[];
  // History reports persisted progress without replaying all adapters or
  // returning full Song snapshots. Exact candidate/readback paths verify them.
  for(const id of page.candidateIds){const saved=await load(songId,id);if(saved)candidates.push(productionStageView(saved.value,{includeDocument:false}));}
  return {...page,candidates};
 }
 // Both graph versions use this one durable service and the same public routes.
 const dispatch=(name,legacy)=>async(songId,id,...args)=>{
  const saved=await store.readVersioned(requireUuid(songId,'songId'),requireUuid(id,'candidateId'));
  if(saved?.value?.graph?.schemaVersion===3){if(!mixedStages)integrity('Mixed stage runtime is unavailable.');return mixedStages[name](songId,id,...args);}
  return legacy(songId,id,...args);
 };
 return Object.freeze({create,get:dispatch('get',get),find,list,run:dispatch('run',run),cancel:dispatch('cancel',cancel),keep:dispatch('keep',keep),
  createMixed:args=>{if(!mixedStages)fail(503,'production_stage_adapter_unavailable','Mixed production is not configured.');return mixedStages.create(args);}});
}

export function productionStageView(record,{includeDocument=true}={}){
 if(record.graph?.schemaVersion===3)return mixedProductionStageView(record,{includeDocument});
 return {id:record.id,songId:record.songId,sourceRevisionId:record.graph.sourceRevisionId,decisionHash:record.graph.decisionHash,graphHash:record.graphHash,status:record.phase,readiness:record.candidate?'editable_candidate':'not_ready',audioProduced:false,costAction:'none',arbitration:record.arbitration,blockers:record.graph.blockers,nodes:record.graph.nodes.map(node=>({operationId:node.operationId,kind:node.kind,dependencies:node.dependencies,mandatory:true,adapter:node.adapter,status:record.nodes[node.operationId].status,outputHash:record.nodes[node.operationId].outputHash,error:record.nodes[node.operationId].error})),candidateManifestHash:record.candidate?.candidateManifestHash??null,...(includeDocument?{document:record.candidate?.document??null}:{}),publication:record.publication,createdAt:record.createdAt,updatedAt:record.updatedAt};
}
