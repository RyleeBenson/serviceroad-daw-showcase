import {isCompositionMotifMetadataFailure} from './composition-motif-repair.mjs';
import {SOURCE_RENDER_PREPARATION_POLICY,sourcePreparationMessages} from './source-render-preparation.mjs';
import {validateSourcePerformanceEndingAuthority} from './performance-audio-extent.mjs';
import {validateSourceSampleMapping,sourceSampleProfileAssetId} from './source-sample-profile.mjs';
import {HttpError,requireUuid,sha256Hex,stableJson,stableUuid} from './domain.mjs';
import {validateSourceReviewPreviewAuthority,validateSourceReviewPreviewChoice,compactSourceReviewProfileCheckpoint,compactSourceReviewPublicationProfile} from './source-review-authority.mjs';
const hash=v=>sha256Hex(stableJson(v)),copy=v=>structuredClone(v),same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fail=(code,message,notAdmitted=false)=>{throw new HttpError(409,code,message,notAdmitted?{notAdmitted:true}:undefined);};
const terminal=new Set(['ready','blocked']);
const budgetFailure=(record,p)=>['composer_request_budget_exceeded','audio_plan_music_outcome_unknown'].includes(p.failure?.code)&&Object.values(record.steps[p.authority.stepId]?.music?.attempts??{}).some(a=>a.status==='not_dispatched'&&a.failure?.code==='composer_request_budget_exceeded');
const scopedBoundaryFailure=e=>e?.code==='invalid_plan'&&/^units\[[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}\]\.ending\.eventIds\[\d+\]: must resolve to an authored event in the final occurrence\.$/.test(e.message??'');
const boundaryFailure=e=>e?.code==='invalid_plan'&&e.message==='compositionUnit.ending.eventIds: must include an authored final-occurrence event that reaches its exact boundary, the exact end of the composition.';
const motifMetadataFailure=e=>isCompositionMotifMetadataFailure(e)||e?.code==='audio_plan_motif_metadata_continue_required';
const performanceAdmissionFailure=e=>e?.code==='audio_plan_checkpoint_invalid'&&e.message==='This part already has an overlapping recording. Only proven release tails between unchanged, disjoint written occurrences may overlap.';
const policy='source-sample-review-v3',active=new Set();
const playbackMode=p=>p?.authority?.renderPreparationPolicy?'prepared':'original';
function canRebindPreview(record,stepId){
 const saved=record.steps[stepId],music=saved?.music;
 if(!saved||saved.output||saved.acceptance||saved.sourceReviewSelection||music?.pendingPublication)return false;
 if(music?.performanceRequest||music?.performanceOutput){
  const completed=record.sourceSoundPreviews?.find(p=>p.authority.stepId===stepId&&p.id===music.reviewPreviewAuthority?.previewId);
  if(!completed||completed.status!=='ready'||!completed.output||completed.outputSha256!==hash(completed.output)
   ||hash(music.performanceOutput)!==hash(completed.output)||completed.musicSha256!==hash(music)||hash(completed.music)!==hash(music))return false;
 }
 return Boolean(saved.materialResult)||!music?.preparedMaterial&&!Object.keys(music?.attempts??{}).length;
}
// A stopped UI state is not native-settlement evidence. Read the exact immutable
// qualification index/intent before replacing its profile or clearing checkpoints.
async function settledQualification(record,stepId,options={}){
 const music=record.steps[stepId]?.music,profile=music?.profile;
 if(!profile)return music?.qualificationPreparation?null:{kind:'no_profile'};
 const {loadPerformanceCatalog}=await import('./performance-catalog.mjs');
 const {inspectSourceSoundQualificationRecovery}=await import('./source-sample-qualification.mjs');
 const checkpoint=music.qualificationPreparation,qualification=music.qualification;
 const proof=await inspectSourceSoundQualificationRecovery({songId:record.songId,profileId:profile.profileId,definitionSha256:profile.definitionSha256,ownerKeySha256:profile.definition.ownerKeySha256,
  catalog:await(options.loadPerformanceCatalog??loadPerformanceCatalog)(),renderSampleRateHz:record.checkpoint.plan.currentRevision.document.performance?.sampleRateHz??record.checkpoint.plan.currentRevision.document.arrangement?.renderSampleRateHz??48000,
  ...(qualification?{qualificationAssetId:qualification.assetId,qualificationSha256:qualification.sha256}:checkpoint?.stage==='source_audition_receipt_saved'?{qualificationAssetId:checkpoint.qualificationAssetId,qualificationSha256:checkpoint.sha256}:{}),allowNoIntent:true,signal:options.signal});
 if(proof?.kind==='no_intent'&&(checkpoint||qualification))return null;
 return ['no_intent','receipt','rejected_source'].includes(proof?.kind)?proof:null;
}
async function preparedPlaybackEligibility(record,t,revision,options={}){
 const saved=record.steps[t.stepId],music=saved.music,prior=t.preparedPlaybackRejection,profile=prior??music.profile;
 if(!profile||!canRebindPreview(record,t.stepId)||t.error?.code!=='source_sample_gate_inaudible')return null;
 const {readSourceSampleDefinition}=await import('./source-sample-profile-service.mjs');
 const {definition}=await readSourceSampleDefinition({songId:record.songId,profileId:profile.profileId,definitionSha256:profile.definitionSha256,ownerKeySha256:sha256Hex(record.immutable.executionIdentity.subject),signal:options.signal});
 const preparation=definition.constraints.renderPreparation;
 if(definition.review||definition.version!=='source-sample-profile-v3'||definition.renderPreparationPolicy!==SOURCE_RENDER_PREPARATION_POLICY||!preparation
  ||hash(definition.source)!==hash(t.source)||hash(definition.mapping)!==mappingHash(t.mapping))return null;
 let material=null;
 if(saved.materialResult){
  material=revision.document.planAudio?.materialBindings?.find(b=>same(b.id,saved.materialResult.bindingId));
  const bounds=material?.material?.soundBounds;
  if(!material||material.bindingSha256!==saved.materialResult.bindingSha256||material.sourceProfile?.definitionSha256!==definition.definitionSha256
   ||material.reviewPreview||material.reviewSourceGrant||material.reviewSelection||material.output||material.placement
   ||bounds?.kind!=='source_prepared_body_gate_unadmitted_v1'||bounds.rejection?.code!=='source_sample_gate_inaudible'
   ||bounds.preparationSha256!==preparation.preparationSha256||bounds.performerConstraintsSha256!==hash(definition.constraints))return null;
 }else if(music.preparedMaterial||Object.keys(music.attempts??{}).length)return null;
 const qualification=await settledQualification(record,t.stepId,options);
 if(!qualification||!material&&!['no_intent','rejected_source'].includes(qualification.kind))return null;
 const body={version:'source-prepared-playback-rejection-v1',eligible:true,kind:'prepared_playback_rejected',profileId:profile.profileId,definitionSha256:definition.definitionSha256,
  preparationSha256:preparation.preparationSha256,sourceSha256:hash(t.source),mappingSha256:mappingHash(t.mapping),rejectionSha256:hash(t.error),
  revisionId:revision.id,sourceDocumentSha256:hash(revision.document),qualification,
  ...(material?{materialBindingId:material.id,materialBindingSha256:material.bindingSha256}:{})};
 return {...body,receiptSha256:hash(body)};
}
const mappingHash=m=>hash(validateSourceSampleMapping(m));
const selection=s=>Object.fromEntries(['assetId','regionId','startSample','endSample','sampleRateHz','takeId','performanceJobId'].map(k=>[k,s[k]??null]));
function target(record,candidateId=null){
 const step=record.plan?.steps.find(s=>s.id===record.activeStepId),saved=record.steps?.[step?.id];
 if(step?.operation.kind!=='perform_composed_part'||saved?.output||saved?.acceptance)return null;
 const music=saved?.music,declared=[step.source,...step.operation.musicalContextSources].filter(source=>source.kind!=='none');
 // A resolved empty backing set needs no transcription/timing receipt. Do not
 // manufacture one or treat an unresolved nonempty set as empty.
 const resolvedEmpty=declared.length===0&&Array.isArray(music?.sources?.musicalSources)&&music.sources.musicalSources.length===0&&music.sourcesSha256===hash(music.sources);
 if(!music?.sourceContext&&!resolvedEmpty)return null;
 const c=candidateId?record.sourceSoundCandidates?.find(c=>same(c.id,candidateId)):null;
 if(candidateId&&(!c||c.admission.failedStepId!==step.id||!['unsupported','ready'].includes(c.status)||!c.output||!c.sourceBinding))return null;
 const firstPreview=record.sourceSoundPreviews?.find(p=>p.authority.stepId===step.id);
 const error=c?.failure??record.error,source=c?.sourceBinding??firstPreview?.admission.rejectedSource??firstPreview?.admission.originalSource??saved.music?.sources?.soundSource;
 const preparedPlaybackRejection=!c?(firstPreview?.admission.preparedPlaybackRejection??(music?.profile?.definition?.version==='source-sample-profile-v3'&&!music.profile.definition.review?music.profile:null)):null;
 if(!source||(!preparedPlaybackRejection||error?.code!=='source_sample_gate_inaudible')&&(!error?.sourceSampleRecovery||!/^source_sample_/.test(error.code??'')))return null;
 const rejection={stepId:step.id,source:copy(source),mapping:copy(step.operation.sampleIntent),candidateId:c?.id??null,error:copy(error)};
 const expectedMappingHash=mappingHash(step.operation.sampleIntent),descriptor=hash(step.operation.soundSource);
 const scopeSteps=record.plan.steps.filter(s=>s.operation.kind==='perform_composed_part'&&hash(s.operation.soundSource)===descriptor&&mappingHash(s.operation.sampleIntent)===expectedMappingHash).filter(s=>{
  const v=record.steps[s.id];return s.id===step.id||!v?.output&&!v?.materialResult&&!v?.selection&&!v?.acceptance&&!v?.music?.preparedMaterial&&!v?.music?.performanceRequest&&!Object.keys(v?.music?.attempts??{}).length;
 }).map(s=>({id:s.id,label:s.label}));
 return {...rejection,rejectionSha256:hash(rejection),scopeSteps,...(preparedPlaybackRejection?{preparedPlaybackRejection}:{})};
}
function previewScope(record,p){
 const step=record.plan.steps.find(s=>s.id===p.authority.stepId),saved=record.steps[step?.id];
 if(!step||step.id!==record.activeStepId||saved?.output||saved?.acceptance||!saved?.materialResult)return [];
 if(mappingHash(step.operation.sampleIntent)!==mappingHash(p.admission.mapping))return [];
 const original=p.music?.preparedMaterial?.binding;
 if(original&&saved.music?.preparedMaterial?.binding&&hash(original)!==hash(saved.music.preparedMaterial.binding))return [];
 return p.admission.scopeSteps.filter(x=>{const v=record.steps[x.id],s=record.plan.steps.find(s=>s.id===x.id);return s&&mappingHash(s.operation.sampleIntent)===mappingHash(p.admission.mapping)&&(x.id===step.id||!v?.output&&!v?.materialResult&&!v?.selection&&!v?.acceptance&&!v?.music?.preparedMaterial&&!v?.music?.performanceRequest&&!Object.keys(v?.music?.attempts??{}).length);});
}
function previewPublic(record,p,index){
 const journal=record.sourceSoundPreviews.at(-1)?.id===p.id&&hash(record.steps[p.authority.stepId]?.music?.reviewPreviewAuthority??null)===hash(p.authority)?record.steps[p.authority.stepId].music:p.music&&p.musicSha256===hash(p.music)?p.music:null;
 const stopped=['blocked','outcome_unknown'].includes(p.status)?Object.values(journal?.attempts??{}).find(a=>a.status==='not_dispatched'&&!a.dispatchedAt&&!a.completion&&a.requestSha256===hash(a.request)&&a.failureSha256===hash(a.failure)&&a.failure?.code==='composer_request_budget_exceeded'&&a.failure.evidence?.status==='not_dispatched'&&a.failure.evidence?.outcome==='not_dispatched'&&!a.failure.evidence.dispatchedAt&&!a.failure.evidence.httpStatus&&!a.failure.evidence.responseId):null;
 const authored=Object.values(journal?.attempts??{}),knownValidation=['blocked','outcome_unknown'].includes(p.status)&&(boundaryFailure(p.failure)||scopedBoundaryFailure(p.failure)||motifMetadataFailure(p.failure)||performanceAdmissionFailure(p.failure)||['composition_motif_metadata_unsupported','invalid_motif_receipt_repair','retained_composition_extension_invalid'].includes(p.failure?.code))&&authored.length>0&&!journal.performanceRequest&&!p.output&&authored.every(a=>a.status==='completed'&&a.requestSha256===hash(a.request)&&a.completion&&a.completionSha256===hash(a.completion));
 const busy=(record.sourceSoundPreviews??[]).some(x=>!terminal.has(x.status))||Boolean(record.pendingSoundSelection||record.pendingSourceReviewChoice)||(record.sourceSoundCandidates??[]).some(c=>!['ready','unsupported','failed'].includes(c.status));
 return {id:p.id,requestId:p.requestId,baseRevisionId:record.checkpoint.publishedRevisionId,rejectionSha256:p.admission.rejectionSha256,status:stopped||knownValidation?'blocked':p.status,output:p.output??null,blocker:stopped?'The complete musical request was stopped by its saved input-envelope limit before dispatch. Completed musical stages remain saved.':knownValidation&&motifMetadataFailure(p.failure)?'The written notes are saved. Their recurring-idea labels need one bounded metadata correction before performance.':p.failure?.message??null,blockerCode:stopped?'composer_request_budget_exceeded':p.failure?.code??null,...(p.endingAdmission?{priorEndingBlockerCode:p.endingAdmission.priorFailure?.code??null,priorEndingBlockerMessage:p.endingAdmission.priorFailure?.message??null}:{}),canSelect:p.status==='ready'&&Boolean(p.output)&&!busy&&previewScope(record,p).length>0,rootHypothesis:p.profile?.definition?.review?.rootHypothesis?Object.fromEntries(['midiNearest','cents','method','confirmed'].map(k=>[k,p.profile.definition.review.rootHypothesis[k]])):null,materialSaved:Boolean(record.steps[p.authority.stepId]?.materialResult),candidateId:p.admission.candidateId,source:Object.fromEntries(['assetId','sha256','startSample','endSample','sampleRateHz'].map(k=>[k,p.admission.originalSource[k]])),label:`Sound preview ${index+1}`,playbackMode:playbackMode(p),preparationMessages:sourcePreparationMessages(p.profile?.constraints?.renderPreparation)};
}
export function assertSourceReviewHistory(record){
 for(const p of record.sourceSoundPreviews??[]){
  validateSourceReviewPreviewAuthority(p.authority);
  if(p.id!==stableUuid(`audio-plan-source-preview:${record.id}:${p.requestId}`)||p.authority.previewId!==p.id||p.authority.actionId!==record.id||p.admissionSha256!==hash(p.admission)||p.authority.sourceSha256!==hash(p.source)||hash(p.admission.originalSource)!==hash(p.source)||p.authority.requestId!==p.requestId||!same(p.authority.baseRevisionId,p.admission.baseRevisionId)||p.authority.mappingSha256!==hash(p.admission.mapping)||p.authority.ownerKeySha256!==sha256Hex(record.immutable.executionIdentity?.subject??'')||p.authority.stepId!==p.admission.failedStepId||p.authority.sourceDocumentSha256!==p.admission.sourceDocumentSha256)fail('audio_plan_source_preview_integrity','The retained source preview admission changed.');
  if((p.admission.playbackMode??'original')!==playbackMode(p))fail('audio_plan_source_preview_integrity','The saved preview playback choice changed.');
  if(p.admission.preparedPlaybackRejection){const r=p.admission.preparedPlaybackRejection,{receiptSha256,...body}=r;
   if(r.version!=='source-prepared-playback-rejection-v1'||receiptSha256!==hash(body)||r.rejectionSha256!==hash(p.admission.originalError)
    ||r.sourceSha256!==hash(p.admission.rejectedSource)||r.mappingSha256!==p.authority.mappingSha256||!same(r.revisionId,p.admission.baseRevisionId)
    ||r.sourceDocumentSha256!==p.admission.sourceDocumentSha256||!['no_intent','receipt','rejected_source'].includes(r.qualification?.kind))fail('audio_plan_source_preview_integrity','The prepared-source rejection authority changed.');}

  for(const k of ['eligibility','priorMusic','profile','profilePreparation','music','output','failure','contractRecovery','publicationRecovery','planningRecovery','boundaryRecovery','scopeBoundaryRecovery','requestBudgetRecovery','motifMetadataRecovery','performanceAdmissionRecovery','endingAuthorization','endingAdmission','endingRecoveries'])if(p[k]&&p[k+'Sha256']!==hash(p[k]))fail('audio_plan_source_preview_integrity','A retained preview receipt changed.');
  for(const r of p.endingRecoveries??[]){const {sha256,...body}=r;if(r.wakeProof&&(r.wakeProof.version!=='source-review-ending-wake-recovery-v1'||r.proofReceiptSha256!==hash(r.wakeProof)||r.wakeProof.previewId!==p.id||r.wakeProof.endingAuthoritySha256!==p.endingAuthorization?.authoritySha256||r.wakeProof.endingAdmissionSha256!==p.endingAdmissionSha256||r.wakeProof.expectedWakeId!==stableUuid(`audio-plan-sound-resume:preview-ending:${p.id}:${p.endingAuthorization.authoritySha256}`)||!['blocked','outcome_unknown'].includes(r.wakeProof.parked?.status)))fail('audio_plan_source_preview_integrity','The exact ending wake recovery proof changed.');if(sha256!==hash(body)||r.version!=='source-review-ending-recovery-v1'||r.endingAuthoritySha256!==p.endingAuthorization?.authoritySha256||r.priorFailureSha256!==hash(r.priorFailure)||!/^[a-f0-9]{64}$/.test(r.proofReceiptSha256??''))fail('audio_plan_source_preview_integrity','The exact ending recovery receipt changed.');}
  if(p.endingAuthorization){const a=validateSourcePerformanceEndingAuthority(p.endingAuthorization),d=p.endingAdmission;if(a.version!=='source-performance-ending-authority-v1'||a.endingPolicy!==preserveReleasePolicy||a.authoritySha256!==hash(Object.fromEntries(Object.entries(a).filter(([k])=>k!=='authoritySha256')))||!same(a.actionId,record.id)||a.stepId!==p.authority.stepId||!same(a.previewId,p.id)||a.sourceSha256!==p.authority.sourceSha256||a.definitionSha256!==p.profile?.definitionSha256||a.profileId!==p.profile?.profileId||d?.requestSha256!==hash(d.input)||!same(d.input.previewId,p.id)||d.input.requestId!==a.requestId||d.input.explicitPreserveRelease!==true||!same(d.input.baseRevisionId,a.baseRevisionId)||d.priorFailureSha256!==hash(d.priorFailure))fail('audio_plan_source_preview_integrity','The explicit source release authority changed.');}
  if(p.contractRecovery){const c=p.contractRecovery;if(c.version!=='source-review-prework-uuid-correction-v1'||c.authoritySha256!==p.authority.authoritySha256||c.priorFailureSha256!==hash(c.priorFailure)||c.priorFailure?.code!=='source_sample_profile_invalid'||c.priorFailure?.message!=='Source preview identities must be canonical UUIDs.'||!/^[a-f0-9]{64}$/.test(c.proofReceiptSha256??''))fail('audio_plan_source_preview_integrity','The exact pre-work correction receipt changed.');}
  if(p.motifMetadataRecovery){const c=p.motifMetadataRecovery,r=c.receipt,attempts=p.music?.attempts??{};
   if(c.version!=='source-review-motif-metadata-recovery-v1'||c.authorization!=='explicit_continue'||c.authoritySha256!==p.authority.authoritySha256
    ||!motifMetadataFailure(c.priorFailure)||c.priorFailureSha256!==hash(c.priorFailure)||c.receiptSha256!==hash(r)
    ||r?.version!=='audio-plan-motif-metadata-recovery-v1'||r.stepId!==p.authority.stepId||r.planSha256!==record.planSha256
    ||r.priorFailureSha256!==c.priorFailureSha256||r.reviewPreviewAuthoritySha256!==hash(p.authority)
    ||![2,3].includes(r.attempts?.length)||r.attempts.some(a=>!attempts[a.stage]||a.attemptSha256!==hash(attempts[a.stage]))
    ||!/^[a-f0-9]{64}$/.test(c.proofReceiptSha256??''))fail('audio_plan_source_preview_integrity','The exact motif metadata correction authority changed.');
  }
  if(p.performanceAdmissionRecovery){const c=p.performanceAdmissionRecovery,r=c.receipt;
   if(c.version!=='source-review-performance-admission-recovery-v1'||c.authorization!=='explicit_continue'
    ||c.authoritySha256!==p.authority.authoritySha256||!performanceAdmissionFailure(c.priorFailure)
    ||c.priorFailureSha256!==hash(c.priorFailure)||c.receiptSha256!==hash(r)
    ||r?.version!=='audio-plan-performance-admission-recovery-v1'||r.stepId!==p.authority.stepId
    ||r.priorFailureSha256!==c.priorFailureSha256||r.previewAuthoritySha256!==hash(p.authority)
    ||r.attemptsSha256!==hash(p.music?.attempts??{})||r.newComposerRequestCount!==0||r.newPerformanceRequestCount!==1
    ||r.completedAuthoringRedispatchAllowed!==false||r.materialRepublishAllowed!==false
    ||!/^[a-f0-9]{64}$/.test(c.proofReceiptSha256??''))fail('audio_plan_source_preview_integrity','The exact first-performance recovery authority changed.');
  }
  if(p.requestBudgetRecovery){const c=p.requestBudgetRecovery;if(c.version!=='source-review-request-budget-recovery-v1'||c.authoritySha256!==p.authority.authoritySha256||c.receipt?.version!=='audio-plan-request-budget-recovery-v1'||c.receiptSha256!==hash(c.receipt)||c.priorFailureSha256!==hash(c.priorFailure)||!['composer_request_budget_exceeded','audio_plan_music_outcome_unknown'].includes(c.priorFailure?.code)||c.receipt.stepId!==p.authority.stepId||!['requestSha256','priorAttemptSha256','budgetProofSha256'].every(k=>/^[a-f0-9]{64}$/.test(c.receipt[k]??'')))fail('audio_plan_source_preview_integrity','The explicit request-budget recovery changed.');}
  if(p.boundaryRecovery){const c=p.boundaryRecovery,attempts=Object.values(p.music?.attempts??{});if(c.version!=='source-review-added-part-boundary-recovery-v1'||c.authoritySha256!==p.authority.authoritySha256||!boundaryFailure(c.priorFailure)||c.priorFailureSha256!==hash(c.priorFailure)||!['preparedMaterialSha256','boundaryCompilationSha256'].every(k=>/^[a-f0-9]{64}$/.test(c[k]??''))||c.attempts?.length!==3||new Set(c.attempts.map(x=>x.attemptId)).size!==3||attempts.length!==3||attempts.some(a=>a.status!=='completed')||hash(c.attempts)!==hash(attempts.map(a=>({stage:a.stage,attemptId:a.attemptId,requestSha256:a.requestSha256,completionSha256:a.completionSha256})))||!/^[a-f0-9]{64}$/.test(c.proofReceiptSha256??''))fail('audio_plan_source_preview_integrity','The retained added-part boundary correction changed.');}
  if(p.scopeBoundaryRecovery){const c=p.scopeBoundaryRecovery,attempts=Object.values(p.music?.attempts??{});if(c.version!=='source-review-added-part-scope-boundary-recovery-v1'||c.authoritySha256!==p.authority.authoritySha256||!scopedBoundaryFailure(c.priorFailure)||c.priorFailureSha256!==hash(c.priorFailure)||!['preparedMaterialSha256','boundaryCompilationSha256'].every(k=>/^[a-f0-9]{64}$/.test(c[k]??''))||c.attempts?.length!==3||new Set(c.attempts.map(x=>x.attemptId)).size!==3||attempts.length!==3||attempts.some(a=>a.status!=='completed')||hash(c.attempts)!==hash(attempts.map(a=>({stage:a.stage,attemptId:a.attemptId,requestSha256:a.requestSha256,completionSha256:a.completionSha256})))||!/^[a-f0-9]{64}$/.test(c.proofReceiptSha256??''))fail('audio_plan_source_preview_integrity','The retained added-part scoped-boundary correction changed.');}
  if(p.planningRecovery){const c=p.planningRecovery,a=Object.values(p.music?.attempts??{}).find(a=>a.attemptId===c.attemptId);if(c.version!=='source-review-additive-motif-planning-recovery-v1'||c.authoritySha256!==p.authority.authoritySha256||c.priorFailureSha256!==hash(c.priorFailure)||c.priorFailure?.code!=='retained_composition_extension_invalid'||!a||a.status!=='completed'||a.requestSha256!==c.requestSha256||a.completionSha256!==c.completionSha256||!/^[a-f0-9]{64}$/.test(c.proofReceiptSha256??''))fail('audio_plan_source_preview_integrity','The retained additive-motif planning correction changed.');}
  if(p.publicationRecovery){const c=p.publicationRecovery;if(c.version!=='source-review-content-addressed-publication-recovery-v1'||c.authoritySha256!==p.authority.authoritySha256||c.priorFailureSha256!==hash(c.priorFailure)||c.priorFailure?.code!=='audio_plan_checkpoint_invalid'||c.priorFailure?.message!=='The source instrument receipt or its actual saved dependencies changed before publication.'||!['proofReceiptSha256','pendingPublicationSha256'].every(k=>/^[a-f0-9]{64}$/.test(c[k]??'')))fail('audio_plan_source_preview_integrity','The retained publication correction receipt changed.');}
 }
 for(const c of record.sourceSoundPreviewChoices??[])if(c.receiptSha256!==hash(c.receipt))fail('audio_plan_source_preview_integrity','The saved preview choice changed.');
 if(record.pendingSourceReviewChoice){const {sha256,...body}=record.pendingSourceReviewChoice;if(sha256!==hash(body))fail('audio_plan_source_preview_integrity','The pending preview choice changed.');validateSourceReviewPreviewChoice(body.explicitChoice);}
}
const preserveReleasePolicy='preserve_source_release_v1';
async function sourceReviewTailProof(record,p,options={}){
 const saved=record.steps[p?.authority.stepId],music=saved?.music,candidate=record.sourceSoundCandidates?.at(-1);
 if(!p||p.id!==record.sourceSoundPreviews?.at(-1)?.id||p.authority.stepId!==record.activeStepId||saved?.output||saved?.acceptance||saved?.sourceReviewSelection
   ||record.pendingKeep||record.pendingSoundSelection||record.pendingSourceReviewChoice||candidate&&!['ready','unsupported','failed'].includes(candidate.status)
   ||!saved?.materialResult||!p.profile||!music?.qualification||music.performanceRequest||music.performanceOutput||p.output
   ||!music.preparedMaterial||music.preparedMaterialSha256!==hash(music.preparedMaterial)||hash(music.reviewPreviewAuthority)!==hash(p.authority))return null;
 if(!p.endingAuthorization&&(p.status!=='blocked'||!['source_sample_profile_invalid','audio_plan_musical_sound_tail'].includes(p.failure?.code)))return null;
 if(typeof options.verifyCurrent!=='function')return null;
 const revision=await options.verifyCurrent(record),mr=saved.materialResult;
 const binding=revision.document.planAudio?.materialBindings?.find(x=>same(x.id,mr.bindingId));
 if(!binding||binding.bindingSha256!==mr.bindingSha256||hash(binding.material)!==hash(music.preparedMaterial.binding))return null;
 const {readSourceSampleDefinition}=await import('./source-sample-profile-service.mjs');
 const loaded=await readSourceSampleDefinition({songId:record.songId,profileId:p.profile.profileId,definitionSha256:p.profile.definitionSha256,ownerKeySha256:p.authority.ownerKeySha256});
 if(hash(loaded.definition.review?.authority)!==hash(p.authority)||hash(loaded.definition.source)!==p.authority.sourceSha256)return null;
 const {songPerformanceSource}=await import('./song-performance-source.mjs');
 const source=songPerformanceSource({songId:record.songId,revision,partId:mr.partId,materialId:binding.material.partialMaterialId,occurrenceId:mr.occurrenceIds[0]});
 let part=source.parts.find(x=>x.partId===mr.partId);
 if(binding.material.sourceTiming){const timing=binding.material.sourceTiming,{bindSourceTimedPerformance}=await import('./source-timed-performance.mjs');const mapped=await bindSourceTimedPerformance({songId:record.songId,revision,source,part,input:{referenceId:timing.referenceId,contentHash:timing.contentHash,mapSha256:timing.mapSha256,occurrenceId:mr.occurrenceIds[0]},repository:options.performanceRepository??{}});part=mapped.part;}
 const {derivePerformanceAudioExtent}=await import('./performance-audio-extent.mjs'),{resolveSourceSamplePerformanceProfile}=await import('./performance-source-profile-runtime.mjs'),{loadPerformanceCatalog}=await import('./performance-catalog.mjs');
 const profile=await resolveSourceSamplePerformanceProfile({songId:record.songId,profileId:p.profile.profileId,renderSampleRateHz:part.sampleRateHz,catalog:await loadPerformanceCatalog(),reviewAuthority:p.authority});
 if(profile.sourceSampleDefinitionSha256!==loaded.definition.definitionSha256)return null;
 const audioExtent=derivePerformanceAudioExtent({endingPolicy:preserveReleasePolicy,sourceRoot:source.root,performanceScope:part.performanceScope,part,profile});
 if(audioExtent.tailFrames<=0)return null;
 let blockerCode=null,blocker=null;
 const timing=music.preparedMaterial.admission.timingIntent;
 const measuredSeconds=(timing?.durationScope==='whole_song'?audioExtent.outputEndFrame:audioExtent.outputEndFrame-part.performanceScope.startFrame)/audioExtent.sampleRateHz;
 const limits=[timing?.maximumDurationSeconds,...(timing?.durationProvenance==='explicit_owner_seconds'?[timing.requestedDurationSeconds]:[])].filter(x=>typeof x==='number'&&Number.isFinite(x));
 if(limits.some(limit=>measuredSeconds>limit)){blockerCode='source_preview_tail_duration_limit';blocker='The complete release exceeds the saved explicit duration limit. Preserve that limit by deliberately editing ending articulation or rest before another preview.';}
 if(!blocker){try{const {admitSourceSampleEvents}=await import('./source-sample-profile.mjs');admitSourceSampleEvents({definition:loaded.definition,part,outputEndFrame:audioExtent.outputEndFrame});
   const {assertSourceTailPlacementEligibility}=await import('./plan-audio-step-publication.mjs');assertSourceTailPlacementEligibility({revision,partId:mr.partId,occurrenceId:mr.occurrenceIds[0],audioExtent});
  }catch(error){blockerCode=error.code??'source_preview_tail_physical_limit';blocker=String(error.message);}}
 return {revision,binding,audioExtent,option:{baseRevisionId:revision.id,endingPolicy:preserveReleasePolicy,scoreEndFrame:audioExtent.scoreEndFrame,outputEndFrame:audioExtent.outputEndFrame,tailFrames:audioExtent.tailFrames,sampleRateHz:audioExtent.sampleRateHz,scopeSha256:audioExtent.scopeSha256,canAuthorize:!blocker&&!p.endingAuthorization,blockerCode,blocker}};
}
async function endingNotice(record,authority,options){
 const {recordCoproducerNotice}=await import('./coproducer-repository.mjs'),id=stableUuid(`audio-plan-source-preview-ending:${authority.authoritySha256}`);
 const r=await(options.recordCoproducerNotice??recordCoproducerNotice)({songId:record.songId,threadId:record.immutable.thread.id,messageId:id,content:'Preserve the exact written notes and their timing. Explicitly include this sound’s bounded release after the written part; the recording may be longer. No source or musical acceptance is implied.',context:{conversationAudio:true,requestMessageId:record.action.requestMessageId,audioPlanSourcePreviewEnding:authority}});
 if(!same(r?.message?.id,id))fail('audio_plan_source_preview_tail_unconfirmed','The explicit release request is retained; reconcile the same request before rendering.');
}
const endingWakeId=p=>`preview-ending:${p.id}:${p.endingAuthorization.authoritySha256}`;
async function wakeEnding(record,p,options){const {wakeSourceSound,readSourceSoundWake}=await import('./audio-plan-sound-replacement.mjs');const state=await readSourceSoundWake(record,endingWakeId(p),options);if(!state.wakeConfirmed){if(p.id!==record.sourceSoundPreviews?.at(-1)?.id||p.authority.stepId!==record.activeStepId||p.output||record.steps[p.authority.stepId]?.output)return;if(typeof options.verifyCurrent!=='function')fail('audio_plan_source_preview_tail_stale','The saved ending needs exact current checkpoint verification.');const tail=await sourceReviewTailProof(record,p,options);if(!tail||tail.option.blocker||hash(tail.audioExtent)!==hash(p.endingAdmission.audioExtent))fail('audio_plan_source_preview_tail_stale','The exact ending admission is no longer current.');const revision=tail.revision;if(!same(revision.id,p.endingAuthorization.baseRevisionId)||hash(revision.document)!==p.endingAuthorization.sourceDocumentSha256)fail('audio_plan_source_preview_tail_stale','The exact saved ending checkpoint changed.');}await wakeSourceSound(record,endingWakeId(p),options);}
async function endingWakeRecovery(record,p,options){
 if(!p.endingAuthorization||!['running','outcome_unknown'].includes(p.status)||record.steps[p.authority.stepId]?.music?.performanceRequest)return null;
 const {readSourceSoundWake}=await import('./audio-plan-sound-replacement.mjs'),state=await readSourceSoundWake(record,endingWakeId(p),options);
 if(state.wakeConfirmed||!state.parked)return null;
 const tail=await sourceReviewTailProof(record,p,options);
 if(!tail||tail.option.blocker||hash(tail.audioExtent)!==hash(p.endingAdmission.audioExtent)||!same(tail.revision.id,p.endingAuthorization.baseRevisionId)||hash(tail.revision.document)!==p.endingAuthorization.sourceDocumentSha256)return null;
 return {version:'source-review-ending-wake-recovery-v1',previewId:p.id,endingAuthoritySha256:p.endingAuthorization.authoritySha256,endingAdmissionSha256:p.endingAdmissionSha256,expectedWakeId:state.expectedId,parked:state.parked,audioExtentSha256:tail.audioExtent.extentSha256};
}
export async function admitSourceReviewTail({action,record,input,store,verifyCurrent},options={}){
 if(options.identity?.subject!==record.immutable.executionIdentity?.subject||!options.identity?.subject||input.explicitPreserveRelease!==true)fail('audio_plan_source_preview_tail_invalid','Explicit authenticated release preservation is required.',true);
 const prior=(record.sourceSoundPreviews??[]).find(x=>same(x.endingAdmission?.input.requestId,input.requestId));
 if(prior){if(prior.endingAdmission.requestSha256!==hash(input))fail('audio_plan_source_preview_tail_invalid','This saved request ID belongs to another exact ending request.',true);await endingNotice(record,prior.endingAuthorization,options);await wakeEnding(record,prior,{...options,verifyCurrent});return record;}
 const p=record.sourceSoundPreviews?.at(-1);
 if(!same(p?.id,input.previewId)||p?.endingAuthorization)fail('audio_plan_source_preview_tail_invalid','Use the exact blocked preview before any recording has been admitted.',true);
 let proof;try{proof=await sourceReviewTailProof(record,p,{...options,verifyCurrent});}catch(error){fail('audio_plan_source_preview_tail_stale',String(error.message),true);}
 if(!proof||!same(input.baseRevisionId,proof.revision.id))fail('audio_plan_source_preview_tail_stale','The saved notes, source or Song revision changed before this ending request.',true);
 if(!proof.option.canAuthorize)fail('audio_plan_source_preview_tail_invalid',proof.option.blocker??'This exact sound cannot preserve the written ending safely.',true);
 const body={version:'source-performance-ending-authority-v1',endingPolicy:preserveReleasePolicy,actionId:record.id,stepId:p.authority.stepId,previewId:p.id,requestId:input.requestId,baseRevisionId:proof.revision.id,sourceDocumentSha256:hash(proof.revision.document),materialBindingId:proof.binding.id,materialBindingSha256:proof.binding.bindingSha256,profileId:p.profile.profileId,definitionSha256:p.profile.definitionSha256,sourceSha256:p.authority.sourceSha256};
 const authority={...body,authoritySha256:hash(body)},admission={input:copy(input),requestSha256:hash(input),priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure),audioExtent:proof.audioExtent,preparedMaterialSha256:record.steps[p.authority.stepId].music.preparedMaterialSha256};
 const expected=hash(record);record=await store.update(action,v=>{if(hash(v)!==expected)fail('audio_plan_source_preview_tail_stale','The exact preview advanced before ending admission.',true);const current=v.sourceSoundPreviews.at(-1);Object.assign(current,{endingAuthorization:authority,endingAuthorizationSha256:hash(authority),endingAdmission:admission,endingAdmissionSha256:hash(admission),status:'running',failure:null,failureSha256:null});});
 await endingNotice(record,authority,options);await wakeEnding(record,record.sourceSoundPreviews.at(-1),{...options,verifyCurrent});return record;
}

export async function sourceReviewProjection(record,options={}){
 const latest=record.sourceSoundPreviews?.at(-1),candidate=record.sourceSoundCandidates?.at(-1);
 const t=target(record,candidate?.admission.failedStepId===record.activeStepId&&['unsupported','ready'].includes(candidate.status)?candidate.id:null),requests=(record.sourceSoundPreviews??[]).map(p=>({requestId:p.requestId,previewId:p.id,baseRevisionId:p.admission.baseRevisionId,rejectionSha256:p.admission.rejectionSha256,candidateId:p.admission.candidateId,...(p.admission.playbackMode?{playbackMode:p.admission.playbackMode}:{}),...(p.admission.sourceSelection?{sourceSelection:copy(p.admission.sourceSelection)}:{})}));
 const selected=Boolean(record.steps[record.activeStepId]?.sourceReviewSelection||record.steps[record.activeStepId]?.output);
 let eligibility=null,qualificationSettlement=null;
 if(t&&!selected){try{
  qualificationSettlement=canRebindPreview(record,t.stepId)?await settledQualification(record,t.stepId,options):null;
  const {inspectSourceSampleReviewEligibility}=await import('./source-sample-profile-service.mjs');
  eligibility=t.preparedPlaybackRejection?await preparedPlaybackEligibility(record,t,record.checkpoint.plan.currentRevision,options):t.candidateId&&candidate?.status==='ready'&&candidate.profile?{eligible:true,kind:'technically_admitted',definitionSha256:candidate.profile.definitionSha256}:await inspectSourceSampleReviewEligibility({songId:record.songId,ownerKeySha256:sha256Hex(record.immutable.executionIdentity.subject),source:t.source,mapping:t.mapping,recovery:t.error.sourceSampleRecovery});
 }catch{}}
 const rebindAllowed=Boolean(t&&canRebindPreview(record,t.stepId)&&qualificationSettlement&&(!t.preparedPlaybackRejection||eligibility?.eligible));
 const active=latest&&!selected&&latest.authority.stepId===t?.stepId?latest:null;
 const previews=(record.sourceSoundPreviews??[]).map((p,i)=>previewPublic(record,p,i)).filter(p=>record.sourceSoundPreviews.find(x=>x.id===p.id).authority.stepId===record.activeStepId);
 let tailProof=null;try{if(active)tailProof=await sourceReviewTailProof(record,active,options);}catch{}
 const review=t&&!selected?{failedStepId:t.stepId,rejectionSha256:t.rejectionSha256,source:Object.fromEntries(['assetId','sha256','startSample','endSample','sampleRateHz'].map(k=>[k,t.source[k]])),candidateId:t.candidateId,scopeSteps:t.scopeSteps,canPreviewCurrent:eligibility?.eligible===true&&rebindAllowed,previewAdmissionBlocker:rebindAllowed?null:!canRebindPreview(record,t.stepId)?'Finish or recover the saved writing before comparing another source playback. Its notes and original request stay saved.':'The earlier source preparation needs its exact saved outcome reconciled before another preview.',canPreview:rebindAllowed&&!record.pendingSoundSelection&&(!candidate||['ready','unsupported','failed'].includes(candidate.status))&&!record.pendingSourceReviewChoice&&(!latest||terminal.has(latest.status)),preview:active?{...previewPublic(record,active,record.sourceSoundPreviews.indexOf(active)),...(tailProof?{releaseTailOption:tailProof.option}:{})}:null,previews:previews.map(x=>tailProof&&x.id===active.id?{...x,releaseTailOption:tailProof.option}:x)}:null;
 return {sourceSoundReview:review,sourceSoundTailRequests:(record.sourceSoundPreviews??[]).filter(x=>x.endingAdmission).map(x=>({...copy(x.endingAdmission.input),endingAuthorizationSha256:x.endingAuthorization.authoritySha256})),sourceSoundCandidateOutputs:(record.sourceSoundCandidates??[]).map((c,i)=>({candidateId:c.id,label:`Sound ${i+1}`,output:c.output??null,status:c.status})).filter(c=>c.output),sourceSoundPreviewRequests:requests,sourceSoundPreviewChoices:(record.sourceSoundPreviewChoices??[]).map(c=>copy(c.receipt)),sourceSoundPreviewOutputs:(record.sourceSoundPreviews??[]).map((p,i)=>({...p,previewLabel:`Sound preview ${i+1}`})).filter(p=>p.output).map(p=>({previewId:p.id,stepId:p.authority.stepId,label:p.previewLabel,output:copy(p.output)}))};
}
async function notice(record,authority,options){const {recordCoproducerNotice}=await import('./coproducer-repository.mjs');const id=stableUuid(`audio-plan-source-preview-authority:${authority.authoritySha256}`);const r=await(options.recordCoproducerNotice??recordCoproducerNotice)({songId:record.songId,threadId:record.immutable.thread.id,messageId:id,content:'Audition this saved sound in the requested written part under its recorded source limits. Acoustic properties remain unverified. Preserve the original rejection and audio; this preview does not choose or Keep the sound.',context:{conversationAudio:true,requestMessageId:record.action.requestMessageId,audioPlanSourcePreview:authority}});if(!same(r?.message?.id,id))fail('audio_plan_source_preview_unconfirmed','The exact preview admission is saved; its authority notice is not yet confirmed.');}
async function wake(record,id,options){const {wakeSourceSound}=await import('./audio-plan-sound-replacement.mjs');await wakeSourceSound(record,`preview:${id}`,options);}
export async function admitSourceReviewPreview({action,record,input,store,verifyCurrent},options={}){
 if(input.playbackMode!==undefined&&!['prepared','original'].includes(input.playbackMode))fail('audio_plan_source_preview_invalid','Choose prepared or original source playback.',true);
 if(!options.identity?.subject||options.identity.subject!==record.immutable.executionIdentity?.subject||input.explicitPreview!==true)fail('audio_plan_source_preview_invalid','Explicit authenticated preview is required.',true);
 const prior=record.sourceSoundPreviews?.find(p=>same(p.requestId,input.requestId));
 if(prior){if(prior.admission.requestSha256!==hash(input)||prior.authority.ownerKeySha256!==sha256Hex(options.identity.subject))fail('audio_plan_source_preview_invalid','This preview request ID belongs to different inputs.',true);if(prior.id!==record.sourceSoundPreviews.at(-1)?.id||prior.authority.stepId!==record.activeStepId||terminal.has(prior.status)||prior.endingAuthorization)return record;await verifyCurrent(record);await notice(record,prior.authority,options);await wake(record,prior.id,options);return record;}
 const latest=record.sourceSoundPreviews?.at(-1),candidateInFlight=record.sourceSoundCandidates?.at(-1);if(record.pendingSoundSelection||candidateInFlight&&!['ready','unsupported','failed'].includes(candidateInFlight.status)||record.pendingSourceReviewChoice||latest&&!terminal.has(latest.status))fail('audio_plan_source_preview_stale','Observe the same admitted preview before requesting another.',true);
 const currentCandidate=record.sourceSoundCandidates?.at(-1);
 const t=target(record,input.sourceSelection&&currentCandidate?.admission.failedStepId===record.activeStepId&&['unsupported','ready'].includes(currentCandidate.status)?currentCandidate.id:input.candidateId),revision=await verifyCurrent(record);
 if(!t||t.stepId!==input.failedStepId||t.rejectionSha256!==input.rejectionSha256||!same(revision.id,input.baseRevisionId))fail('audio_plan_source_preview_stale','The source, rejection or Song changed before preview admission.',true);
 if(!canRebindPreview(record,t.stepId))fail('audio_plan_source_preview_invalid','Finish or recover the saved writing before comparing another source playback. Its original authoring requests and notes cannot be rebound before publication.',true);
 const service=await import('./source-sample-profile-service.mjs');
 const readyCandidate=t.candidateId?record.sourceSoundCandidates.find(c=>c.id===t.candidateId):null;
 const qualificationSettlement=await settledQualification(record,t.stepId,options);
 if(!qualificationSettlement)fail('audio_plan_source_preview_invalid','Reconcile the exact earlier native audition before admitting another source or playback policy.',true);
 const preparedPlaybackRejection=t.preparedPlaybackRejection?await preparedPlaybackEligibility(record,t,revision,options):null;
 if(t.preparedPlaybackRejection&&!preparedPlaybackRejection)fail('audio_plan_source_preview_invalid','The prepared-source rejection, saved notes or native outcome is not eligible for another preview.',true);
 const eligibility=preparedPlaybackRejection??(input.sourceSelection?{eligible:true,kind:'explicit_source_review',selectionSha256:hash(input.sourceSelection)}:readyCandidate?.status==='ready'&&readyCandidate.profile?{eligible:true,kind:'technically_admitted',definitionSha256:readyCandidate.profile.definitionSha256}:await service.inspectSourceSampleReviewEligibility({songId:record.songId,ownerKeySha256:sha256Hex(record.immutable.executionIdentity.subject),source:t.source,mapping:t.mapping,recovery:t.error.sourceSampleRecovery}));
 if(!eligibility?.eligible||!['analysis_uncertain','technically_admitted','explicit_source_review','prepared_playback_rejected'].includes(eligibility.kind))fail('audio_plan_source_preview_invalid','This source has no retained rejection evidence eligible for an audition.',true);
 let source;try{source=await service.resolveSourceSampleReviewSource({songId:record.songId,selection:input.sourceSelection??selection(t.source)});}catch(error){fail('audio_plan_source_preview_invalid',String(error.message??'The selected source could not be verified before admission.'),true);}
 if((record.sourceSoundPreviews??[]).some(p=>p.authority.stepId===t.stepId&&terminal.has(p.status)&&playbackMode(p)===(input.playbackMode??'original')&&hash(p.source)===hash(source)&&mappingHash(p.admission.mapping)===mappingHash(t.mapping)&&(previewScope(record,p).length||!p.music?.preparedMaterial&&!record.steps[t.stepId].music?.preparedMaterial)))fail('audio_plan_source_preview_invalid','This exact sound already has a saved preview result. Review its audio or limitation without repeating the same work.',true);
 const mapping=validateSourceSampleMapping(t.mapping);
 const id=stableUuid(`audio-plan-source-preview:${record.id}:${input.requestId}`),body={version:input.playbackMode?'source-sample-preview-authority-v2':'source-sample-preview-authority-v1',...(input.playbackMode?{renderPreparationPolicy:input.playbackMode==='prepared'?SOURCE_RENDER_PREPARATION_POLICY:null}:{}),actionId:record.id,stepId:t.stepId,requestId:input.requestId,previewId:id,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),sourceSha256:hash(source),mappingSha256:hash(mapping),ownerKeySha256:sha256Hex(options.identity.subject),purpose:'preview_only'},authority={...body,authoritySha256:hash(body)};
 const {sourceSoundRejection}=await import('./audio-plan-sound-replacement.mjs');
 const admission={...(input.playbackMode?{playbackMode:input.playbackMode}:{}),...(preparedPlaybackRejection?{preparedPlaybackRejection}:{}),qualificationSettlement,failedStepId:t.stepId,sourceDocumentSha256:hash(revision.document),generationRejection:copy(sourceSoundRejection(record)),requestSha256:hash(input),baseRevisionId:revision.id,rejectionSha256:t.rejectionSha256,candidateId:input.candidateId,mapping,originalSource:copy(source),rejectedSource:copy(t.source),...(input.sourceSelection?{sourceSelection:copy(input.sourceSelection)}:{}),originalError:copy(record.error),scopeSteps:t.scopeSteps};
 const priorMusic=copy(record.steps[t.stepId].music);
 const p={priorMusic,priorMusicSha256:hash(priorMusic),id,requestId:input.requestId,authority,admission,admissionSha256:hash(admission),source,eligibility,eligibilitySha256:hash(eligibility),status:'prepared',createdAt:new Date().toISOString()};
 const expected=hash(record);record=await store.update(action,value=>{if(hash(value)!==expected)fail('audio_plan_source_preview_stale','The preview checkpoint advanced before admission.',true);(value.sourceSoundPreviews??=[]).push(copy(p));});
 await notice(record,authority,options);await wake(record,id,options);return record;
}
export async function advanceSourceReviewPreview({action,record,store,verifyCurrent,resolveSource},options={}){
 let recoveryProof=null,p=record.sourceSoundPreviews?.at(-1);if(!p||p.authority.stepId!==record.activeStepId||record.steps[p.authority.stepId]?.sourceReviewSelection||record.steps[p.authority.stepId]?.output||p.status==='ready')return {record,handled:false};
 const save=async patch=>{const expected=hash(record);record=await store.update(action,v=>{if(hash(v)!==expected||v.sourceSoundPreviews.at(-1).id!==p.id)fail('audio_plan_in_progress','The same preview advanced concurrently.');Object.assign(v.sourceSoundPreviews.at(-1),copy(patch));for(const k of ['profile','profilePreparation','music','output','failure','contractRecovery','publicationRecovery','planningRecovery','boundaryRecovery','scopeBoundaryRecovery','requestBudgetRecovery','motifMetadataRecovery','performanceAdmissionRecovery','endingAuthorization','endingAdmission','endingRecoveries'])if(patch[k])v.sourceSoundPreviews.at(-1)[k+'Sha256']=hash(patch[k]);});p=record.sourceSoundPreviews.at(-1);};
 try{
  if(p.endingAuthorization&&!record.steps[p.authority.stepId]?.music?.performanceRequest){
   const {readSourceSoundWake}=await import('./audio-plan-sound-replacement.mjs');
   const wakeState=await readSourceSoundWake(record,endingWakeId(p),options);
   if(!wakeState.wakeConfirmed){
    const proof=await endingWakeRecovery(record,p,{...options,verifyCurrent});
    if(!options.explicitContinue||!proof)return {record,handled:true};
    const body={version:'source-review-ending-recovery-v1',endingAuthoritySha256:p.endingAuthorization.authoritySha256,proofReceiptSha256:hash(proof),priorFailure:copy(p.failure??null),priorFailureSha256:hash(p.failure??null),wakeProof:proof};
    await save({endingRecoveries:[...(p.endingRecoveries??[]),{...body,sha256:hash(body)}],status:'running',failure:null,failureSha256:null});
    await wakeEnding(record,p,{...options,verifyCurrent,expectedParkedEpoch:proof.parked});
   }
  }
  if(['blocked','outcome_unknown'].includes(p.status)&&performanceAdmissionFailure(p.failure)){
   const {observeAudioPlanComposedRecovery}=await import('./audio-plan-composed-part.mjs');
   const proof=await observeAudioPlanComposedRecovery({...record,error:copy(p.failure)},{...options,verifyCurrent});
   if(proof?.kind!=='performance_admission'||!options.explicitContinue)return {record,handled:true};
   await save({performanceAdmissionRecovery:{version:'source-review-performance-admission-recovery-v1',authorization:'explicit_continue',authoritySha256:p.authority.authoritySha256,
    proofReceiptSha256:hash(proof),receipt:copy(proof.receipt),receiptSha256:hash(proof.receipt),priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure)},
    music:copy(record.steps[p.authority.stepId].music),status:'running',failure:null,failureSha256:null});
  }
  if(['blocked','outcome_unknown'].includes(p.status)&&motifMetadataFailure(p.failure)){
   const {observeAudioPlanComposedRecovery}=await import('./audio-plan-composed-part.mjs');
   const proof=await observeAudioPlanComposedRecovery({...record,error:copy(p.failure)},{...options,verifyCurrent});
   if(proof?.kind!=='retained_authoring'||proof.receipt?.version!=='audio-plan-motif-metadata-recovery-v1'||!options.explicitContinue)return {record,handled:true};
   await save({motifMetadataRecovery:{version:'source-review-motif-metadata-recovery-v1',authorization:'explicit_continue',authoritySha256:p.authority.authoritySha256,
    proofReceiptSha256:hash(proof),receipt:copy(proof.receipt),receiptSha256:hash(proof.receipt),priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure)},
    music:copy(record.steps[p.authority.stepId].music),status:'running',failure:null,failureSha256:null});
  }
  if(['blocked','outcome_unknown'].includes(p.status)&&budgetFailure(record,p)){
   const {observeAudioPlanComposedRecovery}=await import('./audio-plan-composed-part.mjs');const proof=await observeAudioPlanComposedRecovery({...record,error:copy(p.failure)},{...options,verifyCurrent});
   if(proof?.kind==='retained_authoring'&&proof.receipt?.version==='audio-plan-request-budget-recovery-v1'){
    if(!options.explicitContinue)return {record,handled:true};
    await save({requestBudgetRecovery:{version:'source-review-request-budget-recovery-v1',authoritySha256:p.authority.authoritySha256,receipt:copy(proof.receipt),receiptSha256:hash(proof.receipt),priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure)},status:'running',failure:null,failureSha256:null});
   }
  }
  if(['blocked','outcome_unknown'].includes(p.status)&&scopedBoundaryFailure(p.failure)){
   const {observeAudioPlanComposedRecovery}=await import('./audio-plan-composed-part.mjs');const proof=await observeAudioPlanComposedRecovery({...record,error:copy(p.failure)},{...options,verifyCurrent});if(proof?.kind!=='retained_authoring'||proof.receipt?.version!=='audio-plan-added-part-scope-boundary-recovery-v1'||!options.explicitContinue)return {record,handled:true};
   await save({scopeBoundaryRecovery:p.scopeBoundaryRecovery??{version:'source-review-added-part-scope-boundary-recovery-v1',authoritySha256:p.authority.authoritySha256,proofReceiptSha256:hash(proof),preparedMaterialSha256:proof.receipt.preparedMaterialSha256,boundaryCompilationSha256:proof.receipt.boundaryCompilationSha256,
    attempts:Object.values(record.steps[p.authority.stepId].music.attempts).map(a=>({stage:a.stage,attemptId:a.attemptId,requestSha256:a.requestSha256,completionSha256:a.completionSha256})),priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure)},music:copy(record.steps[p.authority.stepId].music),status:'running',failure:null,failureSha256:null});
  }
  if(['blocked','outcome_unknown'].includes(p.status)&&boundaryFailure(p.failure)){
   const {observeAudioPlanComposedRecovery}=await import('./audio-plan-composed-part.mjs');const proof=await observeAudioPlanComposedRecovery({...record,error:copy(p.failure)},{...options,verifyCurrent});if(proof?.kind!=='retained_authoring'||proof.receipt?.version!=='audio-plan-added-part-boundary-recovery-v1'||!options.explicitContinue)return {record,handled:true};
   await save({boundaryRecovery:p.boundaryRecovery??{version:'source-review-added-part-boundary-recovery-v1',authoritySha256:p.authority.authoritySha256,proofReceiptSha256:hash(proof),preparedMaterialSha256:proof.receipt.preparedMaterialSha256,boundaryCompilationSha256:proof.receipt.boundaryCompilationSha256,
    attempts:Object.values(record.steps[p.authority.stepId].music.attempts).map(a=>({stage:a.stage,attemptId:a.attemptId,requestSha256:a.requestSha256,completionSha256:a.completionSha256})),priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure)},status:'running',failure:null,failureSha256:null});
  }
  if(['blocked','outcome_unknown'].includes(p.status)&&p.failure?.code==='retained_composition_extension_invalid'){const proof=await observeSourceReviewRecovery(record,{...options,verifyCurrent});if(proof?.kind!=='retained_authoring'||!options.explicitContinue)return {record,handled:true};const a=Object.values(record.steps[p.authority.stepId].music.attempts)[0];await save({planningRecovery:p.planningRecovery??{version:'source-review-additive-motif-planning-recovery-v1',authoritySha256:p.authority.authoritySha256,proofReceiptSha256:proof.receiptSha256,attemptId:a.attemptId,requestSha256:a.requestSha256,completionSha256:a.completionSha256,priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure)},status:'running',failure:null,failureSha256:null});}
  if(p.status==='blocked'){const proof=await observeSourceReviewRecovery(record,{...options,verifyCurrent});if(proof?.kind!=='preparation_contract'||!options.explicitContinue)return {record,handled:true};await save({contractRecovery:{version:'source-review-prework-uuid-correction-v1',authoritySha256:p.authority.authoritySha256,proofReceiptSha256:proof.receiptSha256,priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure)},status:'prepared',failure:null,failureSha256:null});}
  if(p.status==='outcome_unknown'){const proof=await observeSourceReviewRecovery(record,{...options,verifyCurrent});recoveryProof=proof;if(!proof||!options.explicitContinue)return {record,handled:true};if(proof.kind==='ending_authorized'){const body={version:'source-review-ending-recovery-v1',endingAuthoritySha256:p.endingAuthorization.authoritySha256,proofReceiptSha256:proof.receiptSha256,priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure)};await save({endingRecoveries:[...(p.endingRecoveries??[]),{...body,sha256:hash(body)}],status:'running',failure:null,failureSha256:null});}if(proof.kind==='material_publication_retry'){await save({publicationRecovery:p.publicationRecovery??{version:'source-review-content-addressed-publication-recovery-v1',authoritySha256:p.authority.authoritySha256,proofReceiptSha256:proof.receiptSha256,pendingPublicationSha256:record.steps[p.authority.stepId].music.pendingPublicationSha256,priorFailure:copy(p.failure),priorFailureSha256:hash(p.failure)},status:'running',failure:null,failureSha256:null});}if(proof.kind==='material_publication'){const {adoptAudioPlanMusicalPublication}=await import('./audio-plan-composed-part.mjs');record=await adoptAudioPlanMusicalPublication({action,record,store},options);p=record.sourceSoundPreviews.at(-1);}}
  await verifyCurrent(record);await notice(record,p.authority,options);if(p.endingAuthorization)await endingNotice(record,p.endingAuthorization,options);
  if(!p.profile){
   const service=await import('./source-sample-profile-service.mjs'),checkpoint=p.profilePreparation;
   const retainedProfileId=checkpoint?.stage==='profile_saved'?`source.sample.${sourceSampleProfileAssetId(checkpoint.profileId)}`:p.failure?.sourceSampleRecovery?.sourceProfileAssetId?`source.sample.${requireUuid(p.failure.sourceSampleRecovery.sourceProfileAssetId,'sourceProfileAssetId')}`:null;
   let profile;
   if(retainedProfileId){const r=await service.readSourceSampleDefinition({songId:record.songId,profileId:retainedProfileId,...(checkpoint?.definitionSha256?{definitionSha256:checkpoint.definitionSha256}:{}),ownerKeySha256:p.authority.ownerKeySha256});profile={profileId:retainedProfileId,definitionSha256:r.definition.definitionSha256,sourceProfileAssetId:r.sourceProfileAssetId,definition:r.definition,constraints:r.definition.constraints,states:r.definition.states};}
   else {if(p.status==='outcome_unknown'&&recoveryProof?.kind!=='source_analysis')return {record,handled:true};if(active.has(p.id)||p.preparationDeadline&&Date.now()<Date.parse(p.preparationDeadline))return {record,handled:true};await save({preparationDeadline:new Date(Date.now()+600000).toISOString(),status:'running'});active.add(p.id);try{profile=await service.prepareSourceSampleProfile({songId:record.songId,revisionId:p.authority.baseRevisionId,ownerKey:record.immutable.executionIdentity.subject,requestKey:`audio-plan-review-profile:${p.id}`,selection:selection(p.source),mapping:p.admission.mapping,selectionPolicy:policy,reviewAuthority:p.authority,...(p.authority.renderPreparationPolicy?{renderPreparationPolicy:p.authority.renderPreparationPolicy}:{}),resumeCheckpoint:p.profilePreparation??null,signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(600000)]):AbortSignal.timeout(600000),onCheckpoint:async receipt=>save({profilePreparation:receipt,status:'running'})});}finally{active.delete(p.id);}}
   if(hash(profile.definition.source)!==p.authority.sourceSha256||hash(profile.definition.review?.authority)!==hash(p.authority)||hash(profile.definition.mapping)!==p.authority.mappingSha256||(profile.definition.renderPreparationPolicy??null)!==(p.authority.renderPreparationPolicy??null))fail('audio_plan_source_preview_integrity','The preview profile differs from its admitted source, mapping or authority.');
   await save({profile:compactSourceReviewProfileCheckpoint(profile),status:'running',preparationDeadline:null});
  }
  const stepId=p.authority.stepId,step=record.plan.steps.find(s=>s.id===stepId);
  if(record.steps[stepId].music?.reviewPreviewAuthority?.previewId!==p.id){
   const expected=hash(record);record=await store.update(action,v=>{if(hash(v)!==expected)fail('audio_plan_in_progress','The preview changed before its musical checkpoint.');const saved=v.steps[stepId],old=saved.music??{version:'audio-plan-musical-work-v1',planId:v.id,stepId,attempts:{}};if(hash(old)!==p.priorMusicSha256||!canRebindPreview(v,stepId))fail('audio_plan_source_preview_integrity','The original writing or native request advanced after preview admission. Recover it without rebinding.');const retained={...copy(old)};for(const k of ['profile','qualification','qualificationRetry','qualificationPreparation','profilePreparation','profileLease','profilePolicy','renderPreparationPolicy','performanceRequest','performanceRecovery','performanceOutput','pendingPublication']){delete retained[k];delete retained[k+'Sha256'];}retained.profile=copy(p.profile);retained.profileSha256=hash(retained.profile);retained.reviewPreviewAuthority=copy(p.authority);retained.reviewPreviewAuthoritySha256=hash(p.authority);retained.sources={...(old.sources??{musicalSources:[]}),soundSource:copy(p.source)};retained.sourcesSha256=hash(retained.sources);retained.stage='preparing_sound';retained.stageSha256=hash(retained.stage);saved.music=retained;});
  }
  const {advanceAudioPlanComposedPart}=await import('./audio-plan-composed-part.mjs');
  const result=await advanceAudioPlanComposedPart({action,record,step,store,verifyCurrent,resolveSource},{...options,sourceReviewPreview:p.authority,...(p.endingAuthorization?{sourceReviewEnding:p.endingAuthorization,sourceReviewEndingExtent:p.endingAdmission.audioExtent}:{})});record=result.record;p=record.sourceSoundPreviews.at(-1);
  const state=result.state;if(state.output)await save({status:'ready',output:state.output,music:record.steps[stepId].music,failure:null,failureSha256:null});else if(['blocked','outcome_unknown'].includes(state.status))await save({status:state.status,failure:{code:state.error?.code??'source_preview_pending',message:state.blocker??'The same preview needs its retained receipt reconciled.'},music:record.steps[stepId].music});
  return {record,handled:true};
 }catch(error){if(error.code==='audio_plan_in_progress')return {record,handled:true};
  // A completed authoring/metadata stage was persisted inside the shared worker
  // before it raised local validation. Mirror that exact latest journal.
  const current=(await store.read(action)).value;
  if(current.sourceSoundPreviews?.at(-1)?.id!==p.id||current.activeStepId!==p.authority.stepId)return {record:current,handled:true};
  record=current;p=record.sourceSoundPreviews.at(-1);
  let qualificationSettlement=null;try{qualificationSettlement=await settledQualification(record,p.authority.stepId,options);}catch{}const localBlocked=Boolean(qualificationSettlement)&&(performanceAdmissionFailure(error)||(error.code==='retained_composition_extension_invalid'||boundaryFailure(error)||scopedBoundaryFailure(error)||motifMetadataFailure(error))&&Object.values(record.steps[p.authority.stepId]?.music?.attempts??{}).length>0&&Object.values(record.steps[p.authority.stepId]?.music?.attempts??{}).every(a=>a.status==='completed')||['composition_motif_metadata_unsupported','invalid_motif_receipt_repair','source_sample_gate_inaudible','composer_journal_capacity_exceeded','audio_plan_musical_context_resource_limit','composer_request_budget_exceeded','source_sample_profile_invalid','source_sample_selection_unsupported','source_sample_review_unsupported','invalid_performance','performer_parameter_unsupported','performer_rate_unsupported','source_performer_duration_limit','performance_scope_changed','audio_plan_musical_sound_duration','audio_plan_musical_sound_tail','audio_plan_musical_sound_range','audio_plan_musical_sound_scope','source_preview_tail_duration_limit','source_preview_tail_overlap'].includes(error.code))&&!record.steps[p.authority.stepId]?.music?.performanceRequest;await save({status:localBlocked?'blocked':'outcome_unknown',...(!active.has(p.id)?{preparationDeadline:null}:{}),music:record.steps[p.authority.stepId]?.music??null,failure:{code:error.code??'source_review_preview_unconfirmed',message:String(error.message).slice(0,1600),...(error.sourceSampleRecovery?{sourceSampleRecovery:copy(error.sourceSampleRecovery)}:{}),...(error.sourceAudibilityReceipt?{sourceAudibilityReceipt:copy(error.sourceAudibilityReceipt)}:{})}});return {record,handled:true};}
}
async function choiceNotice(record,choice,options){const {recordCoproducerNotice}=await import('./coproducer-repository.mjs');const id=stableUuid(`audio-plan-source-preview-choice:${choice.choiceSha256}`);const r=await(options.recordCoproducerNotice??recordCoproducerNotice)({songId:record.songId,threadId:record.immutable.thread.id,messageId:id,content:'Use the exact saved part preview and its source under the recorded limits for only these selected parts. This choice does not verify acoustic properties. Keep remains a separate decision.',context:{conversationAudio:true,requestMessageId:record.action.requestMessageId,audioPlanSourcePreviewChoice:choice}});if(!same(r?.message?.id,id))fail('audio_plan_source_preview_choice_unconfirmed','The exact preview choice is retained and its authority notice needs reconciliation.');}
export async function commitSourceReviewChoice({action,record,store},options={}){
 const pending=record.pendingSourceReviewChoice;if(!pending)return record;
 await choiceNotice(record,pending.explicitChoice,options);
 const {publishAudioPlanReviewSelection}=await import('./plan-audio-step-publication.mjs');
 const result=await publishAudioPlanReviewSelection(pending.input,options);
 if(result.currentMatchesCheckpoint!==true)fail('audio_plan_source_preview_choice_stale','The chosen preview publication is historical; the newer Song is preserved.');
 const p=record.sourceSoundPreviews.find(p=>p.id===pending.explicitChoice.previewId),step=record.plan.steps.find(s=>s.id===p.authority.stepId);
 const {retainAudioPlanSource}=await import('./audio-plan-source.mjs');
 const retained=await retainAudioPlanSource({songId:record.songId,planId:record.id,step,output:p.output});
 const {wakeSourceSound}=await import('./audio-plan-sound-replacement.mjs');await wakeSourceSound(record,`preview-choice:${pending.explicitChoice.choiceSha256}`,options);
 const expected=hash(record);return store.update(action,v=>{
  if(hash(v)!==expected)fail('audio_plan_in_progress','The exact selected preview awaits journal adoption.');
  const canonical=result.plan.publishedRevision.document.audioPlan,receipt={requestId:pending.explicitChoice.requestId,previewId:p.id,baseRevisionId:pending.explicitChoice.baseRevisionId,scopeStepIds:copy(pending.explicitChoice.scopeStepIds),choiceSha256:pending.explicitChoice.choiceSha256,publishedRevisionId:result.publishedRevisionId};
  (v.sourceSoundPreviewChoices??=[]).push({receipt,receiptSha256:hash(receipt),requestSha256:pending.requestSha256,ownerKeySha256:pending.explicitChoice.ownerKeySha256,priorError:copy(v.error),previewAuthority:copy(p.authority)});
  for(const id of pending.explicitChoice.scopeStepIds){const saved=v.steps[id],c=canonical.stepStates.find(s=>s.stepId===id);saved.sourceReviewSelection=copy(c.sourceReviewSelection);}
  const saved=v.steps[step.id],state=canonical.stepStates.find(s=>s.stepId===step.id);saved.materialResult=copy(state.materialResult);saved.output=copy(retained.output);saved.outputSha256=hash(saved.output);saved.sourceBinding=copy(retained.resolvedSource);saved.sourceBindingSha256=hash(saved.sourceBinding);saved.selection=copy(state.selection);saved.status=state.status;saved.childActionId=saved.output.childActionId;saved.blocker=null;
  v.checkpoint=copy(result);v.publications.push({publishedRevisionId:result.publishedRevisionId,transition:copy(result.transition)});if(hash(v.error)===hash(p.admission.originalError))v.error=null;delete v.pendingSourceReviewChoice;v.phase='generating_step';
 });
}
export async function admitSourceReviewChoice({action,record,input,store,verifyCurrent},options={}){
 if(!options.identity?.subject||options.identity.subject!==record.immutable.executionIdentity?.subject||input.explicitChoice!==true)fail('audio_plan_source_preview_choice_invalid','Explicit authenticated preview choice is required.',true);
 const prior=record.sourceSoundPreviewChoices?.find(c=>same(c.receipt.requestId,input.requestId));if(prior){if(prior.ownerKeySha256!==sha256Hex(options.identity.subject)||prior.requestSha256&&prior.requestSha256!==hash(input))fail('audio_plan_source_preview_choice_invalid','This choice request ID belongs to another scope.',true);const {readSourceSoundWake,wakeSourceSound}=await import('./audio-plan-sound-replacement.mjs');const id=`preview-choice:${prior.receipt.choiceSha256}`,w=await readSourceSoundWake(record,id,options);if(!w.wakeConfirmed&&w.parked&&record.sourceSoundPreviewChoices.at(-1)===prior&&record.activeStepId===prior.previewAuthority.stepId&&record.steps[record.activeStepId]?.sourceReviewSelection?.selectionSha256===prior.receipt.choiceSha256&&!record.sourceSoundPreviews?.some(p=>!['ready','blocked'].includes(p.status))&&!record.pendingKeep&&!record.pendingSoundSelection&&!record.pendingSourceReviewChoice&&!record.sourceSoundCandidates?.some(c=>!['ready','unsupported','failed'].includes(c.status))){const revision=await verifyCurrent(record);if(same(revision.id,prior.receipt.publishedRevisionId))await wakeSourceSound(record,id,{...options,expectedParkedEpoch:w.parked});}return record;}
 if(record.pendingSourceReviewChoice){if(record.pendingSourceReviewChoice.requestSha256!==hash(input))fail('audio_plan_source_preview_choice_stale','Another preview choice is pending.',true);return commitSourceReviewChoice({action,record,store},options);}
 const p=record.sourceSoundPreviews?.find(p=>same(p.id,input.previewId)),candidateInFlight=record.sourceSoundCandidates?.at(-1),revision=await verifyCurrent(record);
 if(record.pendingSoundSelection||(record.sourceSoundPreviews??[]).some(p=>!terminal.has(p.status))||candidateInFlight&&!['ready','unsupported','failed'].includes(candidateInFlight.status))fail('audio_plan_source_preview_choice_stale','Observe the newer admitted sound before choosing a preview.',true);
 if(!p||p.id!==input.previewId||p.status!=='ready'||!p.output||!same(revision.id,input.baseRevisionId)||p.authority.ownerKeySha256!==sha256Hex(options.identity.subject))fail('audio_plan_source_preview_choice_stale','The preview or current Song changed before choice.',true);
 const t={stepId:p.authority.stepId,scopeSteps:previewScope(record,p)};if(!t.scopeSteps.length||hash(input.scopeStepIds)!==hash(t.scopeSteps.filter(s=>input.scopeStepIds.includes(s.id)).map(s=>s.id))||!input.scopeStepIds.includes(t.stepId))fail('audio_plan_source_preview_choice_invalid','Choose only the listed untouched parts with this same sound mapping.',true);
 const {resolveSourceSamplePerformanceProfile}=await import('./performance-source-profile-runtime.mjs'),{loadPerformanceCatalog}=await import('./performance-catalog.mjs');
 const profile=await resolveSourceSamplePerformanceProfile({songId:record.songId,profileId:p.profile.profileId,catalog:await loadPerformanceCatalog(),renderSampleRateHz:revision.document.performance?.sampleRateHz??revision.document.arrangement?.renderSampleRateHz??48000,reviewAuthority:p.authority});
 const {bindAudioPlanOutput}=await import('./plan-audio-steps.mjs'),canonicalOutput=bindAudioPlanOutput(p.output);
 const materialBindingId=record.steps[t.stepId].materialResult.bindingId,body={version:'audio-plan-source-preview-choice-v1',actionId:record.id,stepId:t.stepId,requestId:input.requestId,previewId:p.id,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),scopeStepIds:copy(input.scopeStepIds),previewAuthoritySha256:p.authority.authoritySha256,profileId:profile.id,definitionSha256:p.profile.definitionSha256,outputSha256:hash(canonicalOutput),materialBindingId,ownerKeySha256:sha256Hex(options.identity.subject)},explicitChoice={...body,choiceSha256:hash(body)};
 const publicationInput={action,admission:record.immutable.admission,plan:record.plan,expectedRevision:revision,previousTransition:record.checkpoint.transition,stepId:t.stepId,reviewAuthority:p.authority,explicitChoice,profile:compactSourceReviewPublicationProfile(profile),output:canonicalOutput,materialBindingId};
 const pending={input:publicationInput,explicitChoice,requestSha256:hash(input)},expected=hash(record);record=await store.update(action,v=>{if(hash(v)!==expected)fail('audio_plan_source_preview_choice_stale','The exact preview choice advanced before admission.',true);v.pendingSourceReviewChoice={...copy(pending),sha256:hash(pending)};});
 record=await commitSourceReviewChoice({action,record,store},options);return record;
}
async function preworkUuidRecovery(record,p,options){
 const candidate=record.sourceSoundCandidates?.at(-1);
 if(record.pendingKeep||record.pendingSoundSelection||record.pendingSourceReviewChoice||candidate&&!['ready','unsupported','failed'].includes(candidate.status))return null;
 if(p.status!=='blocked'||p.contractRecovery||p.profile||p.profilePreparation||p.output
   ||p.failure?.code!=='source_sample_profile_invalid'||p.failure.message!=='Source preview identities must be canonical UUIDs.'
   ||p.failure.sourceSampleRecovery||!p.priorMusic||hash(p.priorMusic)!==p.priorMusicSha256
   ||!p.music||hash(p.music)!==hash(p.priorMusic)||hash(record.steps[p.authority.stepId]?.music)!==hash(p.priorMusic)
   ||record.steps[p.authority.stepId]?.music?.reviewPreviewAuthority?.previewId===p.id||typeof options.verifyCurrent!=='function')return null;
 validateSourceReviewPreviewAuthority(p.authority);
 if(!['actionId','requestId','previewId','baseRevisionId'].some(k=>requireUuid(p.authority[k],k)!==p.authority[k]))return null;
 const revision=await options.verifyCurrent(record);
 if(!same(revision.id,p.authority.baseRevisionId)||hash(revision.document)!==p.authority.sourceDocumentSha256)return null;
 const {resolveSourceSampleReviewSource}=await import('./source-sample-profile-service.mjs');
 const source=await resolveSourceSampleReviewSource({songId:record.songId,selection:selection(p.source)});
 if(hash(source)!==p.authority.sourceSha256||mappingHash(p.admission.mapping)!==p.authority.mappingSha256)return null;
 return {version:'source-review-prework-uuid-correction-v1',previewId:p.id,authoritySha256:p.authority.authoritySha256,
   failureSha256:hash(p.failure),priorMusicSha256:p.priorMusicSha256,sourceSha256:hash(source),revisionId:revision.id,
   noPreparationCheckpoint:true,noProfile:true,noPreviewWorkStarted:true};
}
async function pendingPublicationRecovery(record,p,options){
 const candidate=record.sourceSoundCandidates?.at(-1),saved=record.steps[p.authority.stepId],music=saved?.music,input=music?.pendingPublication;
 if(record.pendingKeep||record.pendingSoundSelection||record.pendingSourceReviewChoice||candidate&&!['ready','unsupported','failed'].includes(candidate.status))return null;
 const corrected=p.publicationRecovery?.version==='source-review-content-addressed-publication-recovery-v1'
   &&p.publicationRecovery.authoritySha256===p.authority.authoritySha256
   &&p.publicationRecovery.pendingPublicationSha256===music?.pendingPublicationSha256
   &&p.publicationRecoverySha256===hash(p.publicationRecovery);
 if(p.status!=='outcome_unknown'||!corrected&&(p.failure?.code!=='audio_plan_checkpoint_invalid'
   ||p.failure.message!=='The source instrument receipt or its actual saved dependencies changed before publication.')
   ||saved?.materialResult||saved?.output||music?.performanceRequest||music?.performanceOutput||!p.profile||!music?.qualification
   ||!music.preparedMaterial||music.preparedMaterialSha256!==hash(music.preparedMaterial)
   ||!input||music.pendingPublicationSha256!==hash(input)||hash(input.prepared)!==hash(music.preparedMaterial)
   ||hash(p.music)!==hash(music)||hash(input.reviewPreviewAuthority)!==hash(p.authority)
   ||hash(music.reviewPreviewAuthority)!==hash(p.authority)||!same(input.action?.id,record.id)||input.stepId!==p.authority.stepId
   ||hash(input.plan)!==record.planSha256||typeof options.verifyCurrent!=='function')return null;
 const revision=await options.verifyCurrent(record);
 if(!same(revision.id,input.expectedRevision?.id)||hash(revision.document)!==hash(input.expectedRevision.document))return null;
 const {inspectAudioPlanMusicalPublicationRetry}=await import('./plan-audio-step-publication.mjs');
 return inspectAudioPlanMusicalPublicationRetry(input,options);
}
export async function observeSourceReviewRecovery(record,options={}){
 try{
  if(record.pendingSourceReviewChoice){const result=await observeSourceReviewChoice(record,options);if(result?.currentMatchesCheckpoint===true)return {previewId:record.pendingSourceReviewChoice.explicitChoice.previewId,recordSha256:hash(record),kind:'choice_publication',receiptSha256:hash({choiceSha256:record.pendingSourceReviewChoice.explicitChoice.choiceSha256,publishedRevisionId:result.publishedRevisionId,transition:result.transition}),providerDispatchAllowed:false};return null;}
  const p=record.sourceSoundPreviews?.at(-1);if(!p||p.authority.stepId!==record.activeStepId||record.steps[p.authority.stepId]?.sourceReviewSelection||record.steps[p.authority.stepId]?.output)return null;
  if(['blocked','outcome_unknown'].includes(p.status)&&performanceAdmissionFailure(p.failure)){
   const {observeAudioPlanComposedRecovery}=await import('./audio-plan-composed-part.mjs');
   const proof=await observeAudioPlanComposedRecovery({...record,error:copy(p.failure)},options);
   return proof?.kind==='performance_admission'?{previewId:p.id,recordSha256:hash(record),kind:'performance_admission',receiptSha256:hash(proof),providerDispatchAllowed:false,newPerformanceRequestCount:1,newComposerRequestCount:0}:null;
  }
  if(['running','outcome_unknown'].includes(p.status)&&p.endingAuthorization){const receipt=await endingWakeRecovery(record,p,options);if(receipt)return {previewId:p.id,recordSha256:hash(record),kind:'ending_wake',receiptSha256:hash(receipt),providerDispatchAllowed:false};}
  if(['blocked','outcome_unknown'].includes(p.status)&&(budgetFailure(record,p)||p.failure?.code==='retained_composition_extension_invalid'||boundaryFailure(p.failure)||scopedBoundaryFailure(p.failure)||motifMetadataFailure(p.failure))){const {observeAudioPlanComposedRecovery}=await import('./audio-plan-composed-part.mjs');const proof=await observeAudioPlanComposedRecovery({...record,error:copy(p.failure)},options);if(proof?.kind==='retained_authoring'&&['audio-plan-scoped-planning-recovery-v1','audio-plan-additive-motif-planning-recovery-v1','audio-plan-added-part-boundary-recovery-v1','audio-plan-added-part-scope-boundary-recovery-v1','audio-plan-request-budget-recovery-v1','audio-plan-motif-metadata-recovery-v1'].includes(proof.receipt?.version))return {previewId:p.id,recordSha256:hash(record),kind:'retained_authoring',receiptSha256:hash(proof),...(proof.receipt.version==='audio-plan-motif-metadata-recovery-v1'?{motifMetadataCorrection:true,newProviderRequestCount:1}:{}),providerDispatchAllowed:false};return null;}
  if(p.status==='blocked'){const receipt=await preworkUuidRecovery(record,p,options);return receipt?{previewId:p.id,recordSha256:hash(record),kind:'preparation_contract',receiptSha256:hash(receipt),providerDispatchAllowed:false}:null;}
  if(p.status!=='outcome_unknown')return null;
  const finish=(kind,receipt)=>({previewId:p.id,recordSha256:hash(record),kind,receiptSha256:hash(receipt),providerDispatchAllowed:false});
  if(!p.profile){
   const c=p.profilePreparation,recovery=p.failure?.sourceSampleRecovery,id=c?.stage==='profile_saved'?`source.sample.${sourceSampleProfileAssetId(c.profileId)}`:recovery?.sourceProfileAssetId?`source.sample.${requireUuid(recovery.sourceProfileAssetId,'sourceProfileAssetId')}`:null;if(!id){if(options.verifyCurrent)await options.verifyCurrent(record);const {readSourceSampleReviewAnalysisPreparation}=await import('./source-sample-profile-service.mjs');const receipt=await readSourceSampleReviewAnalysisPreparation({songId:record.songId,revisionId:p.authority.baseRevisionId,ownerKeySha256:p.authority.ownerKeySha256,requestKey:`audio-plan-review-profile:${p.id}`,selection:selection(p.source),mapping:p.admission.mapping,reviewAuthority:p.authority});return receipt?finish('source_analysis',receipt):null;}
   if(options.verifyCurrent)await options.verifyCurrent(record);
   const {readSourceSampleDefinition}=await import('./source-sample-profile-service.mjs'),loaded=await readSourceSampleDefinition({songId:record.songId,profileId:id,ownerKeySha256:p.authority.ownerKeySha256});
   if(hash(loaded.definition.review?.authority)!==hash(p.authority)||hash(loaded.definition.source)!==p.authority.sourceSha256||hash(loaded.definition.mapping)!==p.authority.mappingSha256||(loaded.definition.renderPreparationPolicy??null)!==(p.authority.renderPreparationPolicy??null))return null;
   return finish('source_profile',{profileId:id,definitionSha256:loaded.definition.definitionSha256,sourceProfileAssetId:loaded.sourceProfileAssetId});
  }
  if(record.steps[p.authority.stepId]?.music?.reviewPreviewAuthority?.previewId!==p.id){if(options.verifyCurrent)await options.verifyCurrent(record);return finish('profile_admitted',{definitionSha256:p.profile.definitionSha256,authoritySha256:p.authority.authoritySha256});}
  const {observeAudioPlanMusicalPublication,observeAudioPlanComposedRecovery}=await import('./audio-plan-composed-part.mjs');
  const publication=await observeAudioPlanMusicalPublication(record,options);if(publication)return finish('material_publication',publication);
  if(p.endingAuthorization&&!record.steps[p.authority.stepId].music.performanceRequest){const tail=await sourceReviewTailProof(record,p,options);if(tail&&!tail.option.blocker&&hash(tail.audioExtent)===hash(p.endingAdmission.audioExtent)&&same(tail.revision.id,p.endingAuthorization.baseRevisionId)&&hash(tail.revision.document)===p.endingAuthorization.sourceDocumentSha256)return finish('ending_authorized',{authoritySha256:p.endingAuthorization.authoritySha256,endingAdmissionSha256:p.endingAdmissionSha256,audioExtentSha256:tail.audioExtent.extentSha256});}
  const retry=await pendingPublicationRecovery(record,p,options);if(retry)return finish('material_publication_retry',retry);
  const view={...record,error:copy(p.failure??record.error)};
  const proof=await observeAudioPlanComposedRecovery(view,options);return proof?finish(proof.kind,proof):null;
 }catch{return null;}
}
export async function observeSourceReviewChoice(record,options={}){
 const pending=record.pendingSourceReviewChoice;if(!pending)return null;
 try{const {publishAudioPlanReviewSelection}=await import('./plan-audio-step-publication.mjs');return await publishAudioPlanReviewSelection(pending.input,{...options,appendSongPlanRevision:async()=>fail('audio_plan_source_preview_choice_pending','The exact preview choice is not yet published.')});}catch{return null;}
}
