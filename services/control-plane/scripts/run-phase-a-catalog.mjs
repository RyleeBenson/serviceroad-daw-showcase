import {compositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {buildCompositionPlanConformanceRequest,validateCompositionPlanConformanceResponse} from '../src/composition-plan-conformance.mjs';
import {buildCompositionPlanConformanceCitationRepairRequest,buildCompositionPlanConformanceCitationRepairReport,buildCompositionPlanConformanceCitationSanitizationReport,sanitizeCompositionPlanConformanceCitations} from '../src/composition-plan-conformance-citation-repair.mjs';
import {musicalReferenceContext} from '../src/music-reference-context.mjs';
import {mkdir,readFile,writeFile,rename,rm,readdir} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {phaseAKnownLyrics,phaseAKnownAbc,phaseAKnownMidiBytes,phaseAKnownReferenceMaterials,phaseAKnownSourceFixtureSet} from '../test/fixtures/phase-a-catalog-sources-v1.mjs';
import catalog from '../test/fixtures/phase-a-catalog-v1.mjs';
import {createProject,createSong} from '../src/repository.mjs';
import {createSongPlan,getSongPlan,appendSongPlanRevision} from '../src/song-plan-repository.mjs';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
import * as repo from '../src/phase-a-repository.mjs';
import {invokePhaseALuna} from '../src/phase-a-provider.mjs';
import {claimCatalogCase,invokeDurableCatalogReview,validateCatalogReviewResponse,readCatalogReviewCompletion} from '../src/phase-a-catalog-review-store.mjs';
import {buildCatalogPlanReviewRequestV2,catalogPlanReviewV2CacheKey,catalogPlanReviewV2RequestSha256,createCatalogPlanReviewV2Record,validateCatalogPlanReviewV2Record} from '../src/phase-a-catalog-plan-review.mjs';
import {recoverCatalogMappingReceipt} from '../src/phase-a-catalog-mapping-recovery.mjs';
import {executeCompositionRun} from '../src/phase-a-composer.mjs';
import {applyCoproducerProposal} from '../src/coproducer-repository.mjs';
import {planContentHash,validateMusicalPlan} from '../src/musical-plan.mjs';
import {buildDevelopedQualificationSource} from '../src/phase-a-qualification-source.mjs';
import {validateRetainedRunAfterUndo} from '../src/phase-a-catalog-retained-run.mjs';
import {requireUuid,sha256Hex,stableJson} from '../src/domain.mjs';

const root=path.resolve('work/phase-a/qualification-v1');
const save=async(file,value)=>{
  await mkdir(path.dirname(file),{recursive:true});const temporary=`${file}.${crypto.randomUUID()}.tmp`;
  try {await writeFile(temporary,JSON.stringify(value,null,2),{mode:0o600,flag:'wx',flush:true});await rename(temporary,file);}
  finally {await rm(temporary,{force:true});}
};
const read=async file=>JSON.parse(await readFile(file,'utf8').catch(()=>'{"stage":"new"}'));
export function findCatalogRunForRevision(runs,revisionId,{review,preferredRunId}={}){
  const revision=requireUuid(revisionId,'revisionId');
  const reviewId=review?requireUuid(review.id,'review.id'):null;
  const matches=runs.filter(run=>typeof run?.state?.baseRevisionId==='string'&&run.state.baseRevisionId.toLowerCase()===revision
    &&(!reviewId||(typeof run.reviewId==='string'&&run.reviewId.toLowerCase()===reviewId
      &&run.state.planSha256===review.planSha256&&run.state.referenceSetSha256===review.referenceSetSha256)));
  if(preferredRunId){
    const preferred=requireUuid(preferredRunId,'preferredRunId');
    const pinned=matches.find(run=>typeof run.id==='string'&&run.id.toLowerCase()===preferred);
    if(pinned)return pinned;
  }
  if(matches.length>1)throw new Error('Multiple catalog runs match the current approval; choose the exact saved run before continuing.');
  return matches[0];
}
async function readOptional(file){
  try{return JSON.parse(await readFile(file,'utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function savedPromptEncodingVersion(record){
  const value=record?.request?.promptEncodingVersion
    ??record?.request?.input?.promptEncodingVersion
    ??record?.promptEncodingVersion
    ??record?.response?.evidence?.input?.promptEncodingVersion
    ??1;
  if(![1,2,3,4,5].includes(value))throw new Error(`Unsupported retained Plan-to-score prompt encoding version: ${value}`);
  return value;
}
function isRetainedReceipt(record){return Boolean(record&&(record.request!==undefined||record.response!==undefined));}
function chooseUniqueRetainedReceipt(candidates,label){
  const found=candidates.filter(item=>isRetainedReceipt(item.record));
  if(found.length>1)throw new Error(`Multiple retained ${label} receipts exist for the same Plan and composition; refusing to choose or overwrite one.`);
  return found[0]??null;
}
function promptVersionForNewRun(){
  return 5;
}
const dispatch=async(songId,resource,body)=>dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/${resource}`,body});
const log=(caseId,stage)=>console.log(JSON.stringify({caseId,stage,at:new Date().toISOString()}));

export function selectCatalogCases({caseId=null,skipCaseId=null,skipCaseIds=[]}={}){
  const knownIds=new Set(catalog.cases.map(item=>item.caseId));
  if(caseId!==null&&!knownIds.has(caseId))throw new Error(`Unknown catalog case: ${caseId}`);
  const skipped=[...(Array.isArray(skipCaseIds)?skipCaseIds:[skipCaseIds]),...(skipCaseId===null?[]:[skipCaseId])]
    .flatMap(value=>typeof value==='string'?value.split(','):[value])
    .map(value=>typeof value==='string'?value.trim():value);
  if(skipped.some(value=>typeof value!=='string'||!value))throw new Error('Skipped catalog case IDs must be non-empty strings.');
  for(const id of skipped)if(!knownIds.has(id))throw new Error(`Unknown catalog skip case: ${id}`);
  const exclusions=new Set(skipped);
  const selected=(caseId===null?catalog.cases:catalog.cases.filter(item=>item.caseId===caseId))
    .filter(item=>!exclusions.has(item.caseId));
  if(!selected.length)throw new Error('No catalog cases remain after the requested exclusions.');
  return selected;
}

function optionValues(args,name){
  const values=[];
  for(let index=0;index<args.length;index++){
    const argument=args[index];
    if(argument===name){
      const value=args[index+1];
      if(!value||value.startsWith('--'))throw new Error(`${name} requires a value.`);
      values.push(value);index++;
    }else if(argument.startsWith(`${name}=`)){
      const value=argument.slice(name.length+1);
      if(!value)throw new Error(`${name} requires a value.`);
      values.push(value);
    }
  }
  return values;
}

export function parseCatalogRunnerArgs(args=[]){
  const caseValues=optionValues(args,'--case'),concurrencyValues=optionValues(args,'--concurrency');
  if(caseValues.length>1)throw new Error('Use --case once per catalog worker.');
  if(concurrencyValues.length>1)throw new Error('Use --concurrency once per catalog worker.');
  const concurrency=Number(concurrencyValues[0]||1);
  if(!Number.isInteger(concurrency)||concurrency<1||concurrency>3)throw new Error('Use one to three independent catalog workers.');
  const skipCaseIds=[...optionValues(args,'--skip-case'),...optionValues(args,'--skip-cases')]
    .flatMap(value=>value.split(',')).map(value=>value.trim()).filter(Boolean);
  return{caseId:caseValues[0]||null,skipCaseIds,concurrency,retryFailed:args.includes('--retry-failed')};
}

export function buildLyricPlacementProof(lyrics){
  return lyrics.map(lyric=>({
    sha256:lyric.sha256,textLength:lyric.text.length,
    // Plan ranges and String.slice use UTF-16 offsets, including surrogate pairs.
    allWordsPlaced:lyric.text.split('').every((character,index)=>/\s/.test(character)||lyric.placements.some(p=>p.textStart<=index&&index<p.textEnd)),
    placements:lyric.placements.map(p=>({...p,exactText:lyric.text.slice(p.textStart,p.textEnd)}))
  }));
}

async function ensureSourceFixtures(songId){
  const refs=await repo.listMusicReferences(songId),ids={};
  for(const kind of ['lyrics','abc','midi']){
    let ref=refs.find(r=>r.kind===kind&&r.sha256===phaseAKnownSourceFixtureSet[kind].sha256);
    if(!ref){
      if(kind==='lyrics')ref=(await dispatch(songId,'references',{kind,text:phaseAKnownLyrics,intendedRole:'Preserve these supplied lyrics exactly; use all text in reviewed vocal placements.',provenance:{engineeringSourceFixture:'phase-a-known-source-fixtures-v1'}})).body.reference;
      else {
        const response=await fetch(`http://127.0.0.1:8787/v1/assets?songId=${songId}&role=music_reference`,{method:'POST',headers:{'content-type':kind==='abc'?'text/x-abc':'audio/midi','x-file-name':`engineering-four-bars.${kind==='midi'?'mid':'abc'}`},body:kind==='abc'?Buffer.from(phaseAKnownAbc):Buffer.from(phaseAKnownMidiBytes)});
        const asset=await response.json();if(!response.ok)throw new Error(asset.error?.message || 'Source fixture upload failed.');
        ref=(await dispatch(songId,'references',{kind,assetId:asset.asset.id,intendedRole:'Use exact four-bar C-major material at a reviewed placement. Preserve all onsets, durations and pitches.',provenance:{engineeringSourceFixture:'phase-a-known-source-fixtures-v1'}})).body.reference;
      }
    }
    ids[kind]=ref.id;
  }
  return ids;
}

export async function qualifyCase(testCase,options={}) {
  const folder=path.join(root,testCase.caseId);
  let claim;
  try{claim=await claimCatalogCase(folder);}
  catch(error){
    if(['catalog_case_already_claimed','catalog_case_reclaim_in_progress'].includes(error.code)){
      log(testCase.caseId,'retained_current_worker');return read(path.join(folder,'manifest.json'));
    }
    throw error;
  }
  try{return await qualifyClaimedCase(testCase,options);}
  finally{await claim.release();}
}

export async function qualifyPlanConformance({folder,run,composition=run.state.composition,retryFailed=false,invoke=invokePhaseALuna,evidenceStore=compositionEvidenceStore,durableReview=invokeDurableCatalogReview}){
  const baseRequest=buildCompositionPlanConformanceRequest({planDocument:run.state.planDocument,composition,promptEncodingVersion:1});
  const v1Path=path.join(folder,`plan-conformance-v1-${baseRequest.compositionSha256}.json`);
  const v2Path=path.join(folder,`plan-conformance-v2-${baseRequest.compositionSha256}.json`);
  const v3Path=path.join(folder,`plan-conformance-v3-${baseRequest.compositionSha256}.json`);
  const v4Path=path.join(folder,`plan-conformance-v4-${baseRequest.compositionSha256}.json`);
  const v5Path=path.join(folder,`plan-conformance-v5-${baseRequest.compositionSha256}.json`);
  const [v1Record,v2Record,v3Record,v4Record,v5Record]=await Promise.all([readOptional(v1Path),readOptional(v2Path),readOptional(v3Path),readOptional(v4Path),readOptional(v5Path)]);
  const retainedSource=chooseUniqueRetainedReceipt([
    {file:v1Path,version:1,record:v1Record},
    {file:v2Path,version:2,record:v2Record},
    {file:v3Path,version:3,record:v3Record},
    {file:v4Path,version:4,record:v4Record},
    {file:v5Path,version:5,record:v5Record}
  ],'source');
  const stateReport=run.state.planConformance?.compositionSha256===baseRequest.compositionSha256
    ?run.state.planConformance:null;
  const catalogReport=await readOptional(path.join(folder,'plan-conformance.json'));
  const catalogReportMatches=catalogReport?.compositionSha256===baseRequest.compositionSha256;
  const promptEncodingVersion=retainedSource
    ?savedPromptEncodingVersion(retainedSource.record)
    :stateReport
      ?savedPromptEncodingVersion(stateReport)
    :catalogReportMatches
      ?savedPromptEncodingVersion(catalogReport)
      :promptVersionForNewRun(run);
  const request=promptEncodingVersion===1
    ?baseRequest
    :buildCompositionPlanConformanceRequest({planDocument:run.state.planDocument,composition,promptEncodingVersion});
  const file=retainedSource?.file??path.join(folder,`plan-conformance-v${promptEncodingVersion}-${request.compositionSha256}.json`);
  let saved=retainedSource?.record??{stage:'new'};
  if(saved.request&&stableJson(saved.request)!==stableJson(request))throw new Error('The retained Plan-to-score source request has a different exact request.');
  if(saved.response){
    if(!saved.request)throw new Error('The retained Plan-to-score source receipt has no exact request.');
  }else{
    const retained=stateReport?.providerAttemptId
      ?await evidenceStore.readCompleted({runId:run.id,attemptId:stateReport.providerAttemptId}):null;
    if(retained){
      saved={request,response:{value:retained.output,evidence:retained.evidence},source:{runId:run.id,providerAttemptId:stateReport.providerAttemptId}};
    }else{
      const response=await durableReview({folder,request,invoke,acknowledgeUnknownOutcome:retryFailed});
      saved={request,response};
    }
    await save(file,saved);
  }

  let report,repairReceiptFile=null;
  try{
    report=validateCompositionPlanConformanceResponse({request,planDocument:run.state.planDocument,composition,value:saved.response.value,evidence:saved.response.evidence});
  }catch(sourceError){
    if(sourceError?.code!=='composition_conformance_assessment_invalid')throw sourceError;
    let baseAssessment=saved.response.value,sanitization=null;
    const sanitized=sanitizeCompositionPlanConformanceCitations({
      request,planDocument:run.state.planDocument,composition,value:saved.response.value,evidence:saved.response.evidence
    });
    if(sanitized.changed){
      baseAssessment=sanitized.assessment;sanitization=sanitized.audit;
      try{
        report=buildCompositionPlanConformanceCitationSanitizationReport({
          request,planDocument:run.state.planDocument,composition,value:saved.response.value,evidence:saved.response.evidence,
          sanitization:sanitized
        });
      }catch(sanitizedError){
        if(sanitizedError?.code!=='composition_conformance_assessment_invalid')throw sanitizedError;
      }
    }
    if(report){
      await save(path.join(folder,'plan-conformance.json'),{...report,receiptFile:path.basename(file)});
      if(report.status!=='pass')throw new Error('Approved Plan-to-score review needs corrections: '+report.assessment.issues.join('; '));
      return report;
    }
    let repairRequest;
    try{
      repairRequest=buildCompositionPlanConformanceCitationRepairRequest({
        request,planDocument:run.state.planDocument,composition,value:saved.response.value,evidence:saved.response.evidence,
        baseAssessment,sanitization
      });
    }catch{throw sourceError;}

    const repairV1Path=path.join(folder,`plan-conformance-citation-repair-v1-${request.compositionSha256}.json`);
    const repairV2Path=path.join(folder,`plan-conformance-citation-repair-v2-${request.compositionSha256}.json`);
    const repairV3Path=path.join(folder,`plan-conformance-citation-repair-v3-${request.compositionSha256}.json`);
    const repairV4Path=path.join(folder,`plan-conformance-citation-repair-v4-${request.compositionSha256}.json`);
    const repairV5Path=path.join(folder,`plan-conformance-citation-repair-v5-${request.compositionSha256}.json`);
    const [repairV1Record,repairV2Record,repairV3Record,repairV4Record,repairV5Record]=await Promise.all([readOptional(repairV1Path),readOptional(repairV2Path),readOptional(repairV3Path),readOptional(repairV4Path),readOptional(repairV5Path)]);
    const retainedRepairReceipt=chooseUniqueRetainedReceipt([
      {file:repairV1Path,version:1,record:repairV1Record},
      {file:repairV2Path,version:2,record:repairV2Record},
      {file:repairV3Path,version:3,record:repairV3Record},
      {file:repairV4Path,version:4,record:repairV4Record},
      {file:repairV5Path,version:5,record:repairV5Record}
    ],'citation-repair');
    const repairFile=retainedRepairReceipt?.file??path.join(folder,`plan-conformance-citation-repair-v${promptEncodingVersion}-${request.compositionSha256}.json`);
    repairReceiptFile=path.basename(repairFile);
    let repairSaved=retainedRepairReceipt?.record??{stage:'new'};
    if(repairSaved.request&&stableJson(repairSaved.request)!==stableJson(repairRequest))throw new Error('The retained citation-repair request has a different exact request.');
    if(repairSaved.response){
      if(!repairSaved.request)throw new Error('The retained citation-repair receipt has no exact request.');
    }else{
      const retainedAttemptId=run.state.planConformance?.compositionSha256===request.compositionSha256
        ?run.state.planConformance.citationRepairAttemptId:null;
      let retainedRepair=null;
      if(retainedAttemptId){
        const stage=`plan_conformance_citation_repair:${request.compositionSha256}`;
        const retainedAttempt=run.state.attempts?.find(attempt=>attempt.id===retainedAttemptId&&attempt.stage===stage&&attempt.status==='completed');
        if(!retainedAttempt)throw new Error('The saved citation-repair attempt does not match its exact completed stage.');
        retainedRepair=await evidenceStore.readCompleted({runId:run.id,attemptId:retainedAttemptId});
        if(!retainedRepair)throw new Error('The saved citation-repair provider receipt is unavailable.');
      }
      if(retainedRepair){
        repairSaved={request:repairRequest,response:{value:retainedRepair.output,evidence:retainedRepair.evidence},source:{runId:run.id,providerAttemptId:retainedAttemptId}};
      }else{
        // The repair remains one exact request and the durable store caps its
        // recovery at one explicitly acknowledged second provider attempt.
        const response=await durableReview({folder,request:repairRequest,invoke,acknowledgeUnknownOutcome:retryFailed});
        repairSaved={request:repairRequest,response};
      }
      await save(repairFile,repairSaved);
    }
    report=buildCompositionPlanConformanceCitationRepairReport({
      request,planDocument:run.state.planDocument,composition,
      sourceValue:saved.response.value,sourceEvidence:saved.response.evidence,
      baseAssessment,sanitization,
      repairRequest,repairValue:repairSaved.response.value,repairEvidence:repairSaved.response.evidence
    });
  }
  await save(path.join(folder,'plan-conformance.json'),{...report,receiptFile:path.basename(file),...(repairReceiptFile?{citationRepairReceiptFile:repairReceiptFile}:{})});
  if(report.status!=='pass')throw new Error('Approved Plan-to-score review needs corrections: '+report.assessment.issues.join('; '));
  return report;
}

export function classifyCompletedCatalogRevision(run,plan){
  if(run?.status!=='completed'||!run?.state?.compositionSha256)return'not_completed';
  const composition=plan?.currentRevision?.document?.composition;
  if(!composition)return'missing_current_composition';
  return sha256Hex(stableJson(composition))===run.state.compositionSha256?'original_run_composition':'developed_saved_revision';
}

function developedSourceFromCurrentPlan(run,savedPlan,reopenedPlan){
  const parent=savedPlan?.undoTarget;
  if(!parent)throw new Error('The developed current revision has no saved parent revision to verify.');
  const beforePlan={songId:savedPlan.songId,songPlanId:savedPlan.songPlanId,currentRevision:parent};
  const developedSource={beforePlan,savedPlan,reopenedPlan};
  return{developedSource,...buildDevelopedQualificationSource({run,...developedSource})};
}

/** Requalify a completed run's one-step developed child without replaying composition or applying its original proposal again. */
export async function qualifyDevelopedExistingRun({
  folder,testCase,run,savedPlan,loadPlan,manifest=null,
  retryFailed=false,sourceMaterials=null,invoke=invokePhaseALuna,
  evidenceStore=compositionEvidenceStore,durableReview=invokeDurableCatalogReview,
  saveArtifact=save
}={}){
  if(typeof loadPlan!=='function')throw new TypeError('loadPlan is required to reopen the developed Song revision.');
  const reopenedPlan=await loadPlan();
  const developed=developedSourceFromCurrentPlan(run,savedPlan,reopenedPlan);
  const developedSource=developed.developedSource;
  const composition=developed.qualificationContext.currentComposition;
  const digest=developed.qualificationContext.currentCompositionSha256;
  const objectiveModule=await import('./qualify-phase-a-catalog.mjs');
  const objective=objectiveModule.validatePhaseACompositionForCase(testCase,composition,{
    planDocument:run.state.planDocument,savedRecoveryProof:developed.savedRecoveryProof,
    evidenceType:'developed_saved_revision',sourceMaterials
  });
  await saveArtifact(path.join(folder,'objective-checks.json'),objective);
  if(objective.objectiveStatus!=='objective_passed'||objective.compositionSha256!==digest
    ||objective.checks?.some(check=>['failed','not_evaluated'].includes(check.status))){
    throw new Error(`Developed composition objective checks: ${JSON.stringify(objective.checks?.filter(check=>['failed','not_evaluated'].includes(check.status))||[])}`);
  }

  const savedAssessment=await read(path.join(folder,'composition-review.json'));
  let assessment;
  if(savedAssessment?.review?.caseId===testCase.caseId&&savedAssessment?.review?.runId===run.id
    &&savedAssessment?.review?.compositionSha256===digest){
    await objectiveModule.validatePhaseASavedCompositionReview({assessment:savedAssessment,testCase,run,objectiveReport:objective,developedSource});
    assessment=savedAssessment;
  }else{
    const invokeReview=request=>durableReview({folder,request:{...request,stream:request.stream??true},invoke,acknowledgeUnknownOutcome:retryFailed});
    assessment=await objectiveModule.reviewPhaseACompositionWithLuna({
      testCase,run,objectiveReport:objective,developedSource,
      beforeCriterionIndexRepair:async pins=>{
        const{sourceReviewEvidence,...identity}=pins;
        const sourceReviewEvidenceSha256=sha256Hex(stableJson(sourceReviewEvidence));
        await saveArtifact(path.join(folder,`composition-review-source-${identity.sourceReviewRequestSha256}-${sourceReviewEvidenceSha256}.json`),sourceReviewEvidence);
        const currentManifest=manifest||await read(path.join(folder,'manifest.json'));
        currentManifest.reviewRepairAttempts=[...(currentManifest.reviewRepairAttempts||[]),
          {...identity,sourceReviewEvidenceSha256,preparedAt:new Date().toISOString()}];
        await saveArtifact(path.join(folder,'manifest.json'),currentManifest);
      },
      afterCriterionIndexRepair:async receipt=>saveArtifact(path.join(folder,`composition-review-mapping-${receipt.mappingRequestSha256}.json`),receipt)
    },{invoke:invokeReview});
    await objectiveModule.validatePhaseASavedCompositionReview({assessment,testCase,run,objectiveReport:objective,developedSource});
    const correlationId=assessment.evidence?.correlationId||assessment.evidence?.responseId||'completed';
    await saveArtifact(path.join(folder,`composition-review-${correlationId}.json`),assessment);
    await saveArtifact(path.join(folder,'composition-review.json'),assessment);
  }
  if(assessment.review.overall!=='meets'||assessment.review.criteriaAssessments.some(item=>item.verdict!=='pass')){
    throw new Error('Independent musical review of the developed saved composition requires corrections: '+assessment.review.criteriaAssessments.filter(item=>item.verdict!=='pass').map(item=>item.reasoning).join('; '));
  }

  const planConformance=await qualifyPlanConformance({
    folder,run,composition,retryFailed,invoke,evidenceStore,
    durableReview:({request})=>durableReview({folder,request:{...request,stream:request.stream??true},invoke,acknowledgeUnknownOutcome:retryFailed})
  });
  if(planConformance.status!=='pass')throw new Error('The developed saved composition does not pass its exact Plan-to-score review.');

  const finalReopenedPlan=await loadPlan();
  const finalDeveloped=developedSourceFromCurrentPlan(run,savedPlan,finalReopenedPlan);
  if(finalDeveloped.qualificationContext.currentCompositionSha256!==digest){
    throw new Error('The developed Song revision changed while qualification was running.');
  }
  return{
    developedSource,
    sourceProof:developed.sourceProof,
    savedRecoveryProof:developed.savedRecoveryProof,
    composition,digest,objective,assessment,planConformance,
    revisionId:savedPlan.currentRevision.id,
    parentRevisionId:savedPlan.currentRevision.parentRevisionId
  };
}

export function markDevelopedCatalogResult(manifest,result){
  manifest.planConformance=result.planConformance;
  manifest.stage='passed';
  manifest.generatedComposition=true;
  manifest.developedComposition=true;
  manifest.qualificationSource={kind:'developed_saved_revision',sourceProof:result.sourceProof};
  manifest.developedCompositionSha256=result.digest;
  manifest.objectiveChecks=result.objective;
  manifest.musicalReview='independent GPT-6 Luna max';
  manifest.humanArtisticApproval='pending';
  manifest.recoveredSha256=result.digest;
  manifest.revisionId=result.revisionId;
  manifest.parentRevisionId=result.parentRevisionId;
  manifest.completedAt=new Date().toISOString();
  delete manifest.failure;
  return manifest;
}

async function findUniquePhaseAProof(phaseARoot,suffix,predicate,label){
  const entries=await readdir(phaseARoot,{withFileTypes:true});
  const matches=[];
  for(const entry of entries){
    if(!entry.isFile()||!entry.name.endsWith(suffix))continue;
    const file=path.join(phaseARoot,entry.name),bytes=await readFile(file);
    let value;
    try{value=JSON.parse(bytes.toString('utf8'));}
    catch{throw new Error(`A retained ${label} proof is malformed JSON.`);}
    if(predicate(value))matches.push({file,value,sha256:sha256Hex(bytes),bytes:bytes.length});
  }
  if(matches.length>1)throw new Error(`More than one retained ${label} proof matches this exact run.`);
  return matches[0]??null;
}

function referenceSnapshotProjection(references){
  return references.map(reference=>{
    const copy=structuredClone(reference);delete copy.createdAt;return copy;
  }).sort((left,right)=>String(left.id).localeCompare(String(right.id)));
}

async function reconcileRetainedRunAfterUndo(testCase,{folder,manifest}={}){
  if(manifest?.stage!=='failed'||!manifest.runId||!manifest.songId||!manifest.reviewId)return null;
  const songId=manifest.songId.toLowerCase(),run=await repo.getCompositionRun(songId,manifest.runId);
  if(!run||run.status!=='completed')return null;
  const phaseARoot=path.dirname(root);
  const [native,priorApplied,midi]=await Promise.all([
    findUniquePhaseAProof(phaseARoot,'-native-apply-edit-undo-reopen-proof.json',item=>item?.songId?.toLowerCase()===songId&&item?.runId===run.id,'native Apply/edit/Undo'),
    findUniquePhaseAProof(phaseARoot,'-current-qualification-readonly.json',item=>item?.songId?.toLowerCase()===songId&&item?.runId===run.id,'historical applied-run'),
    findUniquePhaseAProof(phaseARoot,'-native-midi-audition-proof.json',item=>item?.compositionSha256===run.state?.compositionSha256,'MIDI audition')
  ]);
  if(!native||!priorApplied||!midi)throw new Error('The exact native Undo, prior Apply, and MIDI-audition proofs are required before retained-run qualification.');

  const nativePrefix=path.basename(native.file).replace(/-native-apply-edit-undo-reopen-proof\.json$/,'');
  const screenshotNames=[
    `${nativePrefix}-native-complete-proposal.jpg`,
    `${nativePrefix}-native-composition-applied-revision-${native.value.journey?.appliedRevision}.jpg`,
    `${nativePrefix}-native-composition-reopened-revision-${native.value.journey?.undoRevision}.jpg`
  ];
  const screenshots=[];
  for(const name of screenshotNames){
    const file=path.join(phaseARoot,name),bytes=await readFile(file).catch(()=>null);
    if(!bytes)throw new Error(`The native recovery screenshot ${name} is unavailable.`);
    screenshots.push({file:path.relative(process.cwd(),file),bytes:bytes.length,sha256:sha256Hex(bytes)});
  }
  const midiPath=path.resolve(midi.value.path);
  const midiBytes=await readFile(midiPath);
  const midiFile={file:midiPath,bytes:midiBytes.length,sha256:sha256Hex(midiBytes)};
  if(midiFile.bytes!==midi.value.bytes||midiFile.sha256!==midi.value.sha256)
    throw new Error('The saved MIDI audition file does not match its retained file hash and size.');

  const currentPlan=await getSongPlan(songId);
  const currentReferences=await repo.listMusicReferences(songId);
  const reviewEvidence=manifest.planReview?.evidence;
  if(!reviewEvidence||typeof reviewEvidence.responseStream!=='boolean'||typeof reviewEvidence.instructions!=='string'
    ||!reviewEvidence.input||typeof reviewEvidence.input!=='object'||Array.isArray(reviewEvidence.input))
    throw new Error('The original approved Plan-review provider receipt is incomplete.');
  const originalPlanReviewRequest={
    instructions:reviewEvidence.instructions,
    input:reviewEvidence.input,
    stream:reviewEvidence.responseStream
  };
  const originalPlanReviewResponse={
    value:{approved:manifest.planReview.approved,issues:manifest.planReview.issues,reason:manifest.planReview.reason},
    evidence:reviewEvidence
  };
  validateCatalogReviewResponse({request:originalPlanReviewRequest,response:originalPlanReviewResponse});
  const approvedPlanInReceipt=reviewEvidence.input.planDocument??reviewEvidence.input.plan;
  if(stableJson(approvedPlanInReceipt)!==stableJson(run.state.planDocument))
    throw new Error('The original Plan-review receipt does not cover the exact approved Plan document.');
  const expectedLyricPlacementProof=buildLyricPlacementProof(run.state.planDocument?.musicalPlan?.lyrics??[]);
  if(stableJson(reviewEvidence.input?.lyricPlacementProof)!==stableJson(expectedLyricPlacementProof))
    throw new Error('The original Plan-review receipt does not cover the exact approved lyric placements.');

  const objectiveModule=await import('./qualify-phase-a-catalog.mjs');
  const runReceipt={id:run.id,status:run.status,proposalId:run.proposalId,compositionSha256:run.state.compositionSha256};
  const objectiveReport=objectiveModule.validatePhaseACompositionForCase(testCase,run.state.composition,{
    planDocument:run.state.planDocument,
    savedRecoveryProof:{schemaVersion:1,savedRun:runReceipt,recoveredRun:runReceipt},
    evidenceType:'generated-composition',
    sourceMaterials:testCase.sourceFixtureId?phaseAKnownReferenceMaterials(manifest.sourceReferenceIds):null
  });
  if(objectiveReport.objectiveStatus!=='objective_passed')throw new Error('The retained completed composition no longer passes its deterministic case checks.');

  const historicalReview=priorApplied.value.independentCompositionReview;
  const sourceRequestSha=historicalReview?.requestSha256;
  if(typeof sourceRequestSha!=='string'||!/^[a-f0-9]{64}$/.test(sourceRequestSha))
    throw new Error('The historical independent-review proof lacks its exact provider request identity.');
  const sourceCompletion=await readCatalogReviewCompletion({folder,providerRequestSha256:sourceRequestSha});
  if(!sourceCompletion?.evidence)throw new Error('The exact completed independent-review receipt is unavailable from its immutable store.');
  const mapping=historicalReview.mappingRepair;
  let retainedReviewRepairAttempted=false,retainedReviewRepairResponse=null;
  if(mapping){
    if(typeof mapping.mappingRequestSha256!=='string'||!/^[a-f0-9]{64}$/.test(mapping.mappingRequestSha256))
      throw new Error('The historical independent-review mapping proof has no exact provider request identity.');
    const mappingCompletion=await readCatalogReviewCompletion({folder,providerRequestSha256:mapping.mappingRequestSha256});
    if(!mappingCompletion?.evidence)throw new Error('The exact completed independent-review mapping receipt is unavailable from its immutable store.');
    retainedReviewRepairAttempted=true;
    retainedReviewRepairResponse={
      mappingRequestSha256:mapping.mappingRequestSha256,
      sourceReviewRequestSha256:sourceRequestSha,
      response:mappingCompletion
    };
  }
  const compositionReview=await objectiveModule.reviewPhaseACompositionWithLuna({
    testCase,run,objectiveReport,
    retainedReviewEvidence:sourceCompletion.evidence,
    retainedReviewRepairAttempted,
    retainedReviewRepairResponse
  },{invoke:async()=>{throw new Error('Retained-run reconciliation is prohibited from making a provider call.');}});
  await objectiveModule.validatePhaseASavedCompositionReview({assessment:compositionReview,testCase,run,objectiveReport});
  if(compositionReview.review.overall!=='meets'||compositionReview.review.criteriaAssessments.some(item=>item.verdict!=='pass')
    ||sha256Hex(stableJson(compositionReview))!==historicalReview.assessmentSha256
    ||sha256Hex(stableJson(compositionReview.evidence))!==historicalReview.evidenceSha256
    ||compositionReview.evidence.requestSha256!==sourceRequestSha)
    throw new Error('The retained independent-review evidence does not reconstruct the exact previous positive assessment.');

  const canonicalPlanConformance=await qualifyPlanConformance({
    folder,run,retryFailed:false,
    invoke:async()=>{throw new Error('Retained-run reconciliation is prohibited from making a provider call.');},
    durableReview:async()=>{throw new Error('A missing Plan-conformance receipt cannot dispatch during retained-run reconciliation.');}
  });
  const storedPlanConformance=run.state.planConformance;
  const providerAttemptId=storedPlanConformance?.providerAttemptId;
  const planConformance={...canonicalPlanConformance,providerAttemptId};
  if(planConformance.status!=='pass'||!providerAttemptId
    ||stableJson(planConformance)!==stableJson(storedPlanConformance))
    throw new Error('The original saved V5 Plan-to-score review does not pass canonical receipt validation.');

  const reopenedPlan=await getSongPlan(songId);
  const reopenedReferences=await repo.listMusicReferences(songId);
  if(stableJson(referenceSnapshotProjection(currentReferences))!==stableJson(referenceSnapshotProjection(reopenedReferences)))
    throw new Error('The Song references changed during retained-run reconciliation.');
  const proof=validateRetainedRunAfterUndo({
    testCase,manifest,run,currentPlan,reopenedPlan,currentReferences:reopenedReferences,
    nativeUndoProof:native.value,priorAppliedProof:priorApplied.value,midiAuditionProof:midi.value,midiFile,
    planConformance,objectiveReport,compositionReview
  });
  const reconciliation={
    ...proof,
    approvedPlanReview:{
      evidenceRequestSha256:reviewEvidence.requestSha256,
      outputEvidenceSha256:sha256Hex(stableJson(reviewEvidence)),
      approved:true
    },
    independentReview:{
      requestSha256:compositionReview.evidence.requestSha256,
      evidenceSha256:sha256Hex(stableJson(compositionReview.evidence)),
      assessmentSha256:sha256Hex(stableJson(compositionReview)),
      criterionMappingRequestSha256:compositionReview.repairProof?.mappingRequestSha256??null,
      overall:compositionReview.review.overall,
      audioHeard:compositionReview.review.audioHeard,
      humanArtisticApproval:compositionReview.review.humanArtisticApproval
    },
    sourceArtifacts:{
      nativeUndo:{file:path.relative(process.cwd(),native.file),sha256:native.sha256,at:native.value.at},
      priorApplied:{file:path.relative(process.cwd(),priorApplied.file),sha256:priorApplied.sha256,revisionId:priorApplied.value.currentRevision.id},
      midiAudition:{file:path.relative(process.cwd(),midi.file),sha256:midi.sha256,path:midi.value.path,
        midiFile:{file:midiFile.file,sha256:midiFile.sha256,bytes:midiFile.bytes},tracks:midi.value.tracks,
        events:midi.value.events,warnings:midi.value.warnings,fullArrangementAudition:midi.value.fullArrangementAudition},
      screenshots
    }
  };
  const reconciliationSha256=sha256Hex(stableJson(reconciliation));

  await save(path.join(folder,'objective-checks.json'),objectiveReport);
  await save(path.join(folder,'composition-review.json'),compositionReview);
  await save(path.join(folder,'retained-run-reconciliation.json'),reconciliation);
  manifest.failureHistory=[...(manifest.failureHistory||[]),...(manifest.failure?[structuredClone(manifest.failure)]:[])];
  delete manifest.failure;
  manifest.retainedRunReconciliation={file:'retained-run-reconciliation.json',sha256:reconciliationSha256};
  manifest.planConformance=planConformance;
  manifest.stage='passed';
  manifest.generatedComposition=true;
  manifest.objectiveChecks=objectiveReport;
  manifest.musicalReview='independent GPT-6 Luna max';
  manifest.humanArtisticApproval='pending';
  manifest.recoveredSha256=run.state.compositionSha256;
  manifest.revisionId=reopenedPlan.currentRevision.id;
  manifest.parentRevisionId=reopenedPlan.currentRevision.parentRevisionId;
  manifest.completedAt=new Date().toISOString();
  await save(path.join(folder,'manifest.json'),manifest);
  log(testCase.caseId,'retained_run_reconciled_after_apply_edit_undo_reopen');
  return manifest;
}

/** Reconcile a manifest already marked passed against the Song's current saved revision. */
export async function qualifyPassedManifestRevision({
  folder,testCase,manifest,loadRun,loadPlan,retryFailed=false,sourceMaterials=null,
  developedOptions={},qualifyDeveloped=qualifyDevelopedExistingRun,
  qualifyOriginal=qualifyPlanConformance
}={}){
  if(typeof loadRun!=='function'||typeof loadPlan!=='function')throw new TypeError('loadRun and loadPlan are required to re-open a passed catalog Song.');
  const run=await loadRun(manifest.songId,manifest.runId);
  const savedPlan=await loadPlan(manifest.songId);
  if(classifyCompletedCatalogRevision(run,savedPlan)==='developed_saved_revision'){
    const result=await qualifyDeveloped({
      folder,testCase,run,savedPlan,loadPlan:()=>loadPlan(manifest.songId),manifest,retryFailed,
      sourceMaterials, ...developedOptions
    });
    markDevelopedCatalogResult(manifest,result);
    return{manifest,route:'developed_saved_revision'};
  }
  manifest.planConformance=await qualifyOriginal({folder,run,retryFailed});
  return{manifest,route:'original_run_composition'};
}

async function qualifyClaimedCase(testCase,{retryFailed=false}={}) {
  const folder=path.join(root,testCase.caseId),manifestPath=path.join(folder,'manifest.json'),manifest=await read(manifestPath);
  if(manifest.stage==='passed'){
    try{
      await qualifyPassedManifestRevision({
        folder,testCase,manifest,retryFailed,
        loadRun:(songId,runId)=>repo.getCompositionRun(songId,runId),
        loadPlan:songId=>getSongPlan(songId),
        sourceMaterials:testCase.sourceFixtureId?phaseAKnownReferenceMaterials(manifest.sourceReferenceIds):null,
        developedOptions:{
          invoke:invokePhaseALuna,durableReview:({request})=>invokeDurableCatalogReview({
            folder,request:{...request,stream:request.stream??true},invoke:invokePhaseALuna,acknowledgeUnknownOutcome:retryFailed
          })
        }
      });
      await save(manifestPath,manifest);return manifest;
    }
    catch(error){manifest.stage='failed';manifest.failure={message:error.message,at:new Date().toISOString()};await save(manifestPath,manifest);return manifest;}
  }
  if(manifest.stage==='failed'&&manifest.runId&&manifest.songId){
    try{
      const reconciled=await reconcileRetainedRunAfterUndo(testCase,{folder,manifest});
      if(reconciled)return reconciled;
    }catch(error){
      log(testCase.caseId,`retained_run_reconciliation_not_qualified: ${String(error?.message??error).slice(0,240)}`);
    }
  }
  if(manifest.stage==='failed'&&retryFailed){manifest.failureHistory=[...(manifest.failureHistory || []),manifest.failure];delete manifest.failure;manifest.stage='resuming';}
  if(manifest.stage==='failed'&&!retryFailed){log(testCase.caseId,'retained_failure_needs_review');return manifest;}
  try {
    const project=await createProject({name:'Phase A engineering qualification',externalKey:'service-road-phase-a-engineering-v1',description:'Isolated test decisions only'});
    const song=await createSong({projectId:project.id,name:`Engineering: ${testCase.title}`,externalKey:`phase-a-catalog-v1:${testCase.caseId}`,description:'Generated benchmark fixture; test approvals do not represent owner musical decisions'});
    await repo.registerEngineeringSong({songId:song.id,reason:`Phase A catalog ${catalog.catalogVersion}: ${testCase.caseId}; isolated test decisions authorized by the owner.`});
    manifest.songId=song.id.toLowerCase();manifest.caseId=testCase.caseId;manifest.catalogVersion=catalog.catalogVersion;manifest.engineeringDecision=true;await save(manifestPath,manifest);
    let plan=await getSongPlan(song.id);if(!plan)plan=await createSongPlan(song.id);
    // An interruption after Apply must recover the already published result, never compose it twice.
    if(manifest.runId){
      const savedRun=await repo.getCompositionRun(song.id.toLowerCase(),manifest.runId);
      if(classifyCompletedCatalogRevision(savedRun,plan)==='developed_saved_revision'){
        const developed=await qualifyDevelopedExistingRun({
          folder,testCase,run:savedRun,savedPlan:plan,loadPlan:()=>getSongPlan(song.id),manifest,retryFailed,
          sourceMaterials:testCase.sourceFixtureId?phaseAKnownReferenceMaterials(manifest.sourceReferenceIds):null,
          invoke:invokePhaseALuna,durableReview:({request})=>invokeDurableCatalogReview({
            folder,request:{...request,stream:request.stream??true},invoke:invokePhaseALuna,acknowledgeUnknownOutcome:retryFailed
          })
        });
        manifest.runId=savedRun.id;
        markDevelopedCatalogResult(manifest,developed);
        await save(manifestPath,manifest);log(testCase.caseId,'developed_saved_revision_qualified');return manifest;
      }
      const savedReview=await read(path.join(folder,'composition-review.json'));
      const savedObjective=await read(path.join(folder,'objective-checks.json'));
      const published=plan.currentRevision.document.composition;
      if(savedRun?.status==='completed'&&published&&sha256Hex(stableJson(published))===savedRun.state.compositionSha256){
        if(savedReview.review?.runId!==savedRun.id||savedReview.review?.compositionSha256!==savedRun.state.compositionSha256||savedReview.review?.overall!=='meets'||savedReview.review.criteriaAssessments.some(c=>c.verdict!=='pass')||savedObjective.compositionSha256!==savedRun.state.compositionSha256||savedObjective.objectiveStatus!=='objective_passed')throw new Error('The published engineering composition needs its retained qualification evidence reconciled.');
        const objectiveModule=await import('./qualify-phase-a-catalog.mjs');
        const receipt={id:savedRun.id,status:savedRun.status,proposalId:savedRun.proposalId,compositionSha256:savedRun.state.compositionSha256};
        const currentObjective=objectiveModule.validatePhaseACompositionForCase(testCase,published,{planDocument:savedRun.state.planDocument,savedRecoveryProof:{schemaVersion:1,savedRun:receipt,recoveredRun:receipt},evidenceType:'generated-composition',sourceMaterials:testCase.sourceFixtureId?phaseAKnownReferenceMaterials(manifest.sourceReferenceIds):null});
        if(stableJson(currentObjective)!==stableJson(savedObjective))throw new Error('The published composition no longer matches its retained objective qualification checks.');
        await objectiveModule.validatePhaseASavedCompositionReview({assessment:savedReview,testCase,run:savedRun,objectiveReport:currentObjective});
        manifest.planConformance=await qualifyPlanConformance({folder,run:savedRun,retryFailed});
        manifest.stage='passed';manifest.generatedComposition=true;manifest.objectiveChecks=savedObjective;manifest.musicalReview='independent GPT-6 Luna max';manifest.humanArtisticApproval='pending';manifest.recoveredSha256=savedRun.state.compositionSha256;manifest.revisionId=plan.currentRevision.id;manifest.completedAt=new Date().toISOString();delete manifest.failure;await save(manifestPath,manifest);log(testCase.caseId,'recovered_applied_result');return manifest;
      }
    }
    if(testCase.sourceFixtureId&&!manifest.sourceReferenceIds){manifest.sourceReferenceIds=await ensureSourceFixtures(song.id.toLowerCase());await save(manifestPath,manifest);}
    if(!plan.currentRevision.document.musicalPlan){
      log(testCase.caseId,'planning');
      const result=await dispatch(song.id,'musical-plan',{baseRevisionId:plan.currentRevision.id,brief:testCase.brief,style:testCase.requestedStyle,writeOriginalLyrics:testCase.objectiveCriteria.lyricsMode==='vocal'&&!testCase.sourceFixtureId});
      plan=result.body.plan;manifest.stage='plan_saved';await save(path.join(folder,'plan.json'),plan);await save(manifestPath,manifest);
    }
    // Engineering test decisions only: all derived sources are inspected by the independent plan reviewer below.
    for(const reference of await repo.listMusicReferences(song.id.toLowerCase()))if(reference.reviewState!=='confirmed') {
      const result=await dispatch(song.id,`references/${reference.id}/confirm`,{contentHash:reference.contentHash,engineeringDecision:true});if(result.body.plan)plan=result.body.plan;
    }
    if(testCase.sourceFixtureId){const currentReferences=await repo.listMusicReferences(song.id.toLowerCase());manifest.sourceReferenceIds=Object.fromEntries(['lyrics','abc','midi'].map(kind=>[kind,currentReferences.find(r=>r.kind===kind&&r.sha256===phaseAKnownSourceFixtureSet[kind].sha256)?.id]));}
    if(plan.currentRevision.document.musicalPlan.openChoices.length&&plan.currentRevision.document.musicalPlan.openChoices.every(choice=>/no target duration was supplied/i.test(choice))){
      const document=structuredClone(plan.currentRevision.document);document.musicalPlan.openChoices=[];
      manifest.engineeringPlanDecisions=[{decision:'Confirm the duration determined by the declared form, meter and tempo.',durationSeconds:document.musicalPlan.durationSeconds}];
      plan=await appendSongPlanRevision({songId:song.id.toLowerCase(),baseRevisionId:plan.currentRevision.id.toLowerCase(),document,origin:'user_edit',summary:'Engineering test decision: confirm form-determined duration'});await save(manifestPath,manifest);
    }
    const planDocument=plan.currentRevision.document;
    const currentReferences=await repo.listMusicReferences(song.id.toLowerCase());
    validateMusicalPlan(planDocument.musicalPlan,{references:currentReferences,forApproval:true});
    if(testCase.sourceFixtureId && ['lyrics','abc','midi'].some(kind=>!manifest.sourceReferenceIds?.[kind]))throw new Error('An exact source fixture is missing.');
    const lyricPlacementProof=buildLyricPlacementProof(planDocument.musicalPlan.lyrics);
    const durableReview=request=>invokeDurableCatalogReview({folder,request:{...request,stream:request.stream??true},invoke:invokePhaseALuna,acknowledgeUnknownOutcome:retryFailed});
    const objectiveModule=await import('./qualify-phase-a-catalog.mjs');
    const planChecks=objectiveModule.validatePhaseAPlanForCase(testCase,planDocument);
    await save(path.join(folder,'plan-objective-checks.json'),planChecks);
    if(planChecks.checks?.some(c=>c.status==='failed'))throw new Error('Plan fails the declared benchmark requirements.');
    if(planChecks.status!=='objective_passed'||planChecks.checks?.some(c=>c.status!=='passed'))throw new Error('Plan objective checks must pass before independent review.');
    const planReviewRequest=buildCatalogPlanReviewRequestV2({
      testCase,planDocument,references:musicalReferenceContext(currentReferences),lyricPlacementProof,
      objectiveValidation:{...planChecks,planContentSha256:planContentHash(planDocument)}
    });
    const planReviewCacheKey=catalogPlanReviewV2CacheKey(planReviewRequest);
    const planReviewRequestSha256=catalogPlanReviewV2RequestSha256(planReviewRequest);
    const planReviewFile=path.join(folder,`plan-review-v2-${planReviewCacheKey}.json`);
    let planReviewV2=manifest.planReviewV2?.requestSha256===planReviewRequestSha256
      ?manifest.planReviewV2:await readOptional(planReviewFile);
    if(planReviewV2){
      planReviewV2=validateCatalogPlanReviewV2Record(planReviewV2,planReviewRequest);
      validateCatalogReviewResponse({request:planReviewRequest,response:planReviewV2.response,allowHistoricalResponseStream:false});
    }else{
      manifest.stage='independent_plan_review_v2';await save(manifestPath,manifest);
      log(testCase.caseId,'independent_plan_review_v2');
      const assessment=await durableReview(planReviewRequest);
      validateCatalogReviewResponse({request:planReviewRequest,response:assessment,allowHistoricalResponseStream:false});
      planReviewV2=createCatalogPlanReviewV2Record({request:planReviewRequest,...assessment});
      planReviewV2=validateCatalogPlanReviewV2Record(planReviewV2,planReviewRequest);
      await save(planReviewFile,planReviewV2);
    }
    manifest.planReviewV2=planReviewV2;
    await save(manifestPath,manifest);
    const planReviewValue=planReviewV2.response.value;
    if(planReviewValue.approved!==true||planReviewValue.issues.length)throw new Error(`Plan review: ${planReviewValue.issues.join('; ')||planReviewValue.reason}`);
    const currentReview=await repo.getPlanReviewState(song.id.toLowerCase());
    const review=currentReview.review?.engineeringDecision===true?currentReview.review:await repo.approveMusicalPlan({songId:song.id.toLowerCase(),baseRevisionId:plan.currentRevision.id.toLowerCase(),contentHash:planContentHash(planDocument),engineeringDecision:true});
    manifest.reviewId=review.id;await save(manifestPath,manifest);
    let retained=findCatalogRunForRevision(await repo.listCompositionRuns(song.id.toLowerCase()),plan.currentRevision.id,{review,preferredRunId:manifest.runId});
    if(!retained){const created=await repo.createCompositionRun({songId:song.id.toLowerCase(),baseRevisionId:plan.currentRevision.id.toLowerCase(),reviewId:review.id,idempotencyKey:`catalog-v1:${testCase.caseId}:${plan.currentRevision.id}`});retained=created.run;}
    manifest.runId=retained.id;await save(manifestPath,manifest);
    if(retained.status!=='completed') {
      manifest.stage='composing';await save(manifestPath,manifest);
      log(testCase.caseId,'composing');const claimed=await repo.claimCompositionRun({songId:song.id.toLowerCase(),id:retained.id,resume:retained.status!=='queued',acknowledgeUnknownOutcome:retryFailed});
      if(!claimed)throw new Error('Composition run could not be claimed.');
      const result=await executeCompositionRun(claimed);if(result.failure)throw new Error(result.failure.message);
      retained=await repo.getCompositionRun(song.id.toLowerCase(),retained.id);
    }
    manifest.stage='composition_saved';await save(path.join(folder,'run.json'),retained);await save(manifestPath,manifest);
    const composition=retained.state.composition;
    const recovered=await repo.getCompositionRun(song.id.toLowerCase(),retained.id);
    const receipt=r=>({id:r.id,status:r.status,proposalId:r.proposalId,compositionSha256:r.state.compositionSha256});
    const savedRecoveryProof={schemaVersion:1,savedRun:receipt(retained),recoveredRun:receipt(recovered)};
    const objective=objectiveModule.validatePhaseACompositionForCase(testCase,composition,{planDocument,savedRecoveryProof,evidenceType:'generated-composition',sourceMaterials:testCase.sourceFixtureId?phaseAKnownReferenceMaterials(manifest.sourceReferenceIds):null});
    await save(path.join(folder,'objective-checks.json'),objective);
    if(objective.objectiveStatus!=='objective_passed')throw new Error(`Objective composition checks: ${JSON.stringify(objective.checks.filter(c=>c.status==='failed'||c.status==='not_evaluated'))}`);
    log(testCase.caseId,'independent_composition_review');
    const preparedReviewSources=[];
    for(const attempt of manifest.reviewRepairAttempts||[]){
      if(!/^[a-f0-9]{64}$/.test(attempt.sourceReviewRequestSha256||'')||!/^[a-f0-9]{64}$/.test(attempt.sourceReviewEvidenceSha256||''))throw new Error('The retained review repair identity is invalid.');
      const source=await read(path.join(folder,`composition-review-source-${attempt.sourceReviewRequestSha256}-${attempt.sourceReviewEvidenceSha256}.json`));
      if(sha256Hex(stableJson(source))!==attempt.sourceReviewEvidenceSha256)throw new Error('The retained review repair source receipt is missing or changed.');
      preparedReviewSources.push({evidence:source});
    }
    const retainedReviewEvidence=[...(manifest.failureHistory||[]),...(manifest.failure?[manifest.failure]:[]),...preparedReviewSources]
      .reverse().map(failure=>failure?.evidence)
      .find(evidence=>evidence?.status==='completed'&&evidence?.httpStatus===200
        &&evidence?.input?.caseId===testCase.caseId
        &&evidence?.input?.composition?.provenance?.runId===retained.id);
    const retainedReviewRepairAttempted=Boolean(retainedReviewEvidence&&(
      [...(manifest.failureHistory||[]),...(manifest.failure?[manifest.failure]:[])]
        .some(failure=>failure?.reviewRepairAttempted===true&&failure?.evidence?.requestSha256===retainedReviewEvidence.requestSha256)
      ||(manifest.reviewRepairAttempts||[]).some(attempt=>attempt.sourceReviewRequestSha256===retainedReviewEvidence.requestSha256)));
    const preparedRepair=retainedReviewEvidence&&(manifest.reviewRepairAttempts||[]).find(attempt=>attempt.sourceReviewRequestSha256===retainedReviewEvidence.requestSha256);
    let retainedReviewRepairResponse=null;
    if(preparedRepair){
      if(!/^[a-f0-9]{64}$/.test(preparedRepair.mappingRequestSha256||''))throw new Error('The retained mapping request identity is invalid.');
      const receipt=await read(path.join(folder,`composition-review-mapping-${preparedRepair.mappingRequestSha256}.json`));
      if(receipt.response)retainedReviewRepairResponse=receipt;
      else if(receipt.stage==='new'){
        let recoveredReceipt=recoverCatalogMappingReceipt({preparedRepair,sourceReviewEvidence:retainedReviewEvidence,failures:[...(manifest.failureHistory||[]),...(manifest.failure?[manifest.failure]:[])]});
        if(!recoveredReceipt){
          const response=await readCatalogReviewCompletion({folder,providerRequestSha256:preparedRepair.mappingRequestSha256});
          if(response)recoveredReceipt={mappingRequestSha256:preparedRepair.mappingRequestSha256,sourceReviewRequestSha256:preparedRepair.sourceReviewRequestSha256,response};
        }
        if(recoveredReceipt){
          await save(path.join(folder,`composition-review-mapping-${preparedRepair.mappingRequestSha256}.json`),recoveredReceipt);
          retainedReviewRepairResponse=recoveredReceipt;
        }
      }else throw new Error('The saved mapping receipt is malformed.');
    }
    const savedAssessment=await read(path.join(folder,'composition-review.json'));
    let assessment;
    if(savedAssessment?.review?.caseId===testCase.caseId&&savedAssessment?.review?.runId===retained.id
      &&savedAssessment?.review?.compositionSha256===retained.state.compositionSha256){
      await objectiveModule.validatePhaseASavedCompositionReview({assessment:savedAssessment,testCase,run:retained,objectiveReport:objective});
      assessment=savedAssessment;
      log(testCase.caseId,'reusing_saved_composition_review');
    }else{
      assessment=await objectiveModule.reviewPhaseACompositionWithLuna({testCase,run:retained,objectiveReport:objective,retainedReviewEvidence,retainedReviewRepairAttempted,retainedReviewRepairResponse,
        beforeCriterionIndexRepair:async pins=>{
          const {sourceReviewEvidence,...identity}=pins;
          const sourceReviewEvidenceSha256=sha256Hex(stableJson(sourceReviewEvidence));
          await save(path.join(folder,`composition-review-source-${identity.sourceReviewRequestSha256}-${sourceReviewEvidenceSha256}.json`),sourceReviewEvidence);
          manifest.reviewRepairAttempts=[...(manifest.reviewRepairAttempts||[]),{...identity,sourceReviewEvidenceSha256,preparedAt:new Date().toISOString()}];
          await save(manifestPath,manifest);
        },afterCriterionIndexRepair:async receipt=>{
          await save(path.join(folder,`composition-review-mapping-${receipt.mappingRequestSha256}.json`),receipt);
        }},{invoke:durableReview});
      await objectiveModule.validatePhaseASavedCompositionReview({assessment,testCase,run:retained,objectiveReport:objective});
    }
    await save(path.join(folder,`composition-review-${assessment.evidence.correlationId}.json`),assessment);await save(path.join(folder,'composition-review.json'),assessment);
    if(assessment.review.overall!=='meets'||assessment.review.criteriaAssessments.some(c=>c.verdict!=='pass'))throw new Error('Independent musical review requires corrections: '+assessment.review.criteriaAssessments.filter(c=>c.verdict!=='pass').map(c=>c.reasoning).join('; '));
    manifest.planConformance=await qualifyPlanConformance({folder,run:retained,retryFailed});await save(manifestPath,manifest);
    const applied=await applyCoproducerProposal({proposalId:retained.proposalId,baseRevisionId:plan.currentRevision.id});
    if(!applied.plan)throw new Error('Complete composition did not apply.');
    const reopened=await getSongPlan(song.id);
    const exactHash=sha256Hex(stableJson(composition));if(sha256Hex(stableJson(reopened.currentRevision.document.composition))!==exactHash)throw new Error('Reopened composition changed.');
    manifest.stage='passed';manifest.generatedComposition=true;manifest.objectiveChecks=objective;manifest.musicalReview='independent GPT-6 Luna max';manifest.humanArtisticApproval='pending';manifest.recoveredSha256=exactHash;manifest.revisionId=reopened.currentRevision.id;manifest.completedAt=new Date().toISOString();delete manifest.failure;await save(manifestPath,manifest);log(testCase.caseId,'passed');return manifest;
  }catch(error){manifest.stage='failed';manifest.failure={message:error.message,at:new Date().toISOString(),evidence:error.details?.phaseAReviewEvidence || error.details?.evidence || null,reviewRepairAttempted:error.details?.phaseAReviewRepairAttempted===true,reviewRepairEvidence:error.details?.phaseAReviewRepairEvidence||null};await save(manifestPath,manifest);log(testCase.caseId,`failed: ${error.message}`);return manifest;}
}
export async function runCatalog({caseId=null,retryFailed=false,concurrency=1,skipCaseId=null,skipCaseIds=[]}={}){
  const cases=selectCatalogCases({caseId,skipCaseId,skipCaseIds});
  let next=0;await Promise.all(Array.from({length:Math.min(concurrency,cases.length)},async()=>{while(next<cases.length){const c=cases[next++];await qualifyCase(c,{retryFailed});}}));
  const outcomes=await Promise.all(catalog.cases.map(async c=>({caseId:c.caseId,...await read(path.join(root,c.caseId,'manifest.json'))})));
  const summary={catalogVersion:catalog.catalogVersion,total:80,passed:outcomes.filter(o=>o.stage==='passed'&&o.planConformance?.status==='pass').length,failed:outcomes.filter(o=>o.stage==='failed').length,pending:outcomes.filter(o=>!['passed','failed'].includes(o.stage)||(o.stage==='passed'&&o.planConformance?.status!=='pass')).length,updatedAt:new Date().toISOString(),cases:outcomes.map(o=>({caseId:o.caseId,stage:o.stage,failure:o.failure?{message:o.failure.message,at:o.failure.at}:undefined}))};await save(path.join(root,'summary.json'),summary);console.log(JSON.stringify(summary));return summary;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){await runCatalog(parseCatalogRunnerArgs(process.argv.slice(2)));}
