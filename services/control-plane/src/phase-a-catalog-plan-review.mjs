import {sha256Hex,stableJson} from './domain.mjs';
import {planContentHash} from './musical-plan.mjs';

export const PHASE_A_CATALOG_PLAN_REVIEW_VERSION=2;
export const PHASE_A_CATALOG_PLAN_REVIEW_STAGE='precomposition_musical_plan_review';

const fail=(code,message)=>{
  const error=new Error(message);
  error.code=code;
  return error;
};

function assertObjectivePrerequisite(testCase,planDocument,objectiveValidation){
  const plan=planDocument?.musicalPlan;
  if(!plan||plan.schemaVersion!==1||!Array.isArray(plan.occurrences)||plan.occurrences.length===0
    ||!Array.isArray(plan.parts)||plan.parts.length===0||!Array.isArray(plan.lyrics)||!Array.isArray(plan.referenceUses))
    throw fail('catalog_plan_review_incomplete_musical_plan','The saved MusicalPlan needs ordered occurrences and declared parts before independent review.');
  const occurrenceIds=new Set(plan.occurrences.map(occurrence=>occurrence?.id));
  const partIds=new Set(plan.parts.map(part=>part?.id));
  if(occurrenceIds.size!==plan.occurrences.length||partIds.size!==plan.parts.length
    ||plan.occurrences.some(occurrence=>!Array.isArray(occurrence?.requiredPartIds)
      ||occurrence.requiredPartIds.some(partId=>!partIds.has(partId))))
    throw fail('catalog_plan_review_incomplete_musical_plan','Every saved occurrence must retain its exact declared part coverage.');
  if(plan.parts.some(part=>part.required===true&&!plan.occurrences.some(occurrence=>occurrence.requiredPartIds.includes(part.id))))
    throw fail('catalog_plan_review_incomplete_musical_plan','Every required saved part must be assigned to at least one occurrence.');
  const requiredChecks=new Set(['engine-musical-plan-schema','ordered-section-occurrences','plan-tempo-map','plan-meter-map','lyrics-mode-boundary']);
  if(!objectiveValidation||objectiveValidation.caseId!==testCase?.caseId
    ||objectiveValidation.objectiveOnly!==true||objectiveValidation.status!=='objective_passed'
    ||objectiveValidation.planContentSha256!==planContentHash(planDocument)
    ||!Array.isArray(objectiveValidation.checks)||objectiveValidation.checks.length===0
    ||objectiveValidation.checks.some(check=>check?.status!=='passed')
    ||[...requiredChecks].some(id=>!objectiveValidation.checks.some(check=>check?.id===id&&check.status==='passed')))
    throw fail('catalog_plan_review_objective_prerequisite_failed','The independent Plan review requires a successful objective Plan validation for this exact case first.');
}

/** Build the distinct, stage-specific request used before any composition generation. */
export function buildCatalogPlanReviewRequestV2({testCase,planDocument,references,lyricPlacementProof,objectiveValidation}){
  assertObjectivePrerequisite(testCase,planDocument,objectiveValidation);
  if(!Array.isArray(references)||!Array.isArray(lyricPlacementProof))
    throw new TypeError('Version 2 Plan review requires saved reference snapshots and exact lyric-placement proof.');
  const documentSha256=planContentHash(planDocument);
  const input={
    requestVersion:PHASE_A_CATALOG_PLAN_REVIEW_VERSION,
    reviewStage:PHASE_A_CATALOG_PLAN_REVIEW_STAGE,
    caseId:testCase.caseId,
    testCase:structuredClone(testCase),
    planDocument:structuredClone(planDocument),
    planContentSha256:documentSha256,
    references:structuredClone(references),
    lyricPlacementProof:structuredClone(lyricPlacementProof),
    objectiveValidation:structuredClone(objectiveValidation)
  };
  return{
    instructions:[
      'Review the complete saved MusicalPlan before any score or composition is generated.',
      'Use planDocument.musicalPlan as the authoritative form: assess its complete ordered occurrences and durations, declared parts and roles, per-occurrence required part coverage, meter and tempo maps, exact lyric text and placements, referenceUses, protected material, open choices, and ending intent against the case brief and objective validation.',
      'Empty top-level legacy sectionDefinitions or sectionInstances arrays do not mean the form is absent when the saved MusicalPlan occurrences are complete and validated. Those compatibility arrays are not the form being reviewed in this request.',
      'Do not approve an incomplete or contradictory MusicalPlan. Check that occurrences cover the requested arrangement, every required part is assigned where the saved Plan requires it, lyrics and source decisions are complete and source-faithful, and all declared musical constraints are resolved. Field presence alone is not sufficient.',
      'Use the server-derived lyricPlacementProof exactText slices when checking lyric placement and coverage. Do not repair, rewrite, summarize, or infer supplied source text.',
      'This is an engineering gate before composition, not human artistic approval. Return exactly {approved:boolean,issues:string[],reason:string}. If approved, issues must be empty.'
    ].join('\n'),
    input,
    stream:true
  };
}

export function catalogPlanReviewV2RequestSha256(request){
  if(!request||typeof request!=='object'||request.input?.requestVersion!==PHASE_A_CATALOG_PLAN_REVIEW_VERSION
    ||request.input?.reviewStage!==PHASE_A_CATALOG_PLAN_REVIEW_STAGE)
    throw new TypeError('A version 2 precomposition Plan-review request is required.');
  return sha256Hex(stableJson(request));
}

export function catalogPlanReviewV2CacheKey(request){
  return `${request.input.planContentSha256}-${catalogPlanReviewV2RequestSha256(request)}`;
}

function assertDecision(value){
  if(!value||typeof value!=='object'||Array.isArray(value)
    ||stableJson(Object.keys(value).sort())!==stableJson(['approved','issues','reason'])
    ||typeof value.approved!=='boolean'||!Array.isArray(value.issues)
    ||value.issues.some(issue=>typeof issue!=='string')
    ||typeof value.reason!=='string'||!value.reason.trim()
    ||(value.approved&&value.issues.length))
    throw fail('catalog_plan_review_invalid_decision','The saved version 2 Plan-review decision has an invalid shape.');
}

export function createCatalogPlanReviewV2Record({request,value,evidence}){
  assertDecision(value);
  if(!evidence||typeof evidence!=='object'||Array.isArray(evidence))
    throw new TypeError('A version 2 Plan-review record must retain provider evidence.');
  return{
    schemaVersion:2,
    requestVersion:PHASE_A_CATALOG_PLAN_REVIEW_VERSION,
    reviewStage:PHASE_A_CATALOG_PLAN_REVIEW_STAGE,
    planContentSha256:request?.input?.planContentSha256,
    requestSha256:catalogPlanReviewV2RequestSha256(request),
    cacheKey:catalogPlanReviewV2CacheKey(request),
    request:structuredClone(request),
    response:{value:structuredClone(value),evidence:structuredClone(evidence)}
  };
}

export function validateCatalogPlanReviewV2Record(record,request){
  const requestSha256=catalogPlanReviewV2RequestSha256(request);
  const planSha256=request.input.planContentSha256;
  if(!/^[a-f0-9]{64}$/.test(planSha256)||planSha256!==planContentHash(request.input.planDocument)
    ||record?.schemaVersion!==2||record.requestVersion!==PHASE_A_CATALOG_PLAN_REVIEW_VERSION
    ||record.reviewStage!==PHASE_A_CATALOG_PLAN_REVIEW_STAGE
    ||record.planContentSha256!==planSha256||record.requestSha256!==requestSha256
    ||record.cacheKey!==`${planSha256}-${requestSha256}`
    ||stableJson(record.request)!==stableJson(request))
    throw fail('catalog_plan_review_v2_identity_mismatch','The saved version 2 Plan review does not match this exact Plan and request.');
  assertDecision(record.response?.value);
  if(!record.response?.evidence||typeof record.response.evidence!=='object'||Array.isArray(record.response.evidence))
    throw fail('catalog_plan_review_v2_invalid_receipt','The saved version 2 Plan review is missing provider evidence.');
  return structuredClone(record);
}
