import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCatalogPlanReviewRequestV2,catalogPlanReviewV2CacheKey,catalogPlanReviewV2RequestSha256,createCatalogPlanReviewV2Record,validateCatalogPlanReviewV2Record} from '../src/phase-a-catalog-plan-review.mjs';
import {planContentHash,validateMusicalPlan} from '../src/musical-plan.mjs';
import {validatePhaseAPlanForCase} from '../scripts/qualify-phase-a-catalog.mjs';
import {sha256Hex} from '../src/domain.mjs';

const beat=n=>({n,d:1});
const clone=value=>structuredClone(value);

function fixture(style='R&B'){
  const testCase={
    caseId:`${style.toLowerCase().replace(/[^a-z]+/g,'-')}-case`,requestedStyle:style,
    brief:'An exact two section form with one preserved source lyric and a deliberate ending.',
    objectiveCriteria:{
      sectionPlan:[{section:'Verse',firstBar:1,bars:1},{section:'Outro',firstBar:2,bars:1}],
      tempoMap:[{firstBar:1,bpm:120}],meterMap:[{firstBar:1,meter:'4/4'}],
      requiredParts:[{id:'lead',name:'Lead vocal'},{id:'bass',name:'Bass'}],lyricsMode:'vocal'
    }
  };
  const planDocument={
    schemaVersion:2,title:'Kept Plan title',notes:'',sectionDefinitions:[],sectionInstances:[],
    musicalPlan:{
      schemaVersion:1,brief:testCase.brief,style,vocalTreatment:'One lead vocal part.',durationSeconds:4,
      parts:[
        {id:'lead',name:'Lead vocal',role:'Carry the supplied lyric exactly.',kind:'vocal',required:true},
        {id:'bass',name:'Bass',role:'Hold the root motion.',kind:'pitched',required:true}
      ],
      occurrences:[
        {id:'verse_1',name:'Verse',startBeat:beat(0),durationBeats:beat(4),requiredPartIds:['lead','bass'],harmonicIntent:'Establish the tonic.',recurringIdeaIds:[],transitionIntent:'Leave room for the next section.'},
        {id:'outro',name:'Outro',startBeat:beat(4),durationBeats:beat(4),requiredPartIds:['lead','bass'],harmonicIntent:'Resolve the song.',recurringIdeaIds:[],transitionIntent:'End on the written final chord.'}
      ],
      tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],
      motifs:[],lyrics:[{referenceId:'lyrics-ref',origin:'supplied',text:'Stay with me',sha256:sha256Hex('Stay with me'),placements:[{occurrenceId:'verse_1',partId:'lead',startBeat:beat(0),endBeat:beat(2),textStart:0,textEnd:12}]}],
      referenceUses:[{referenceId:'lyrics-ref',role:'Preserve supplied lyric text.',exact:true,placements:[]}],
      protectedMaterial:[],ending:{occurrenceId:'outro',intent:'Resolve on the final bass note.'},openChoices:[]
    }
  };
  const references=[{id:'lyrics-ref',kind:'lyrics',origin:'supplied',text:'Stay with me',sha256:sha256Hex('Stay with me'),reviewState:'confirmed'}];
  const lyricPlacementProof=[{sha256:sha256Hex('Stay with me'),textLength:12,allWordsPlaced:true,placements:[{occurrenceId:'verse_1',partId:'lead',textStart:0,textEnd:12,exactText:'Stay with me'}]}];
  validateMusicalPlan(planDocument.musicalPlan,{references,forApproval:true});
  const objectiveValidation={...validatePhaseAPlanForCase(testCase,planDocument),planContentSha256:planContentHash(planDocument)};
  assert.equal(objectiveValidation.status,'objective_passed');
  return{testCase,planDocument,references,lyricPlacementProof,objectiveValidation};
}

function requestFor(data){return buildCatalogPlanReviewRequestV2(data);}

test('v2 reviews the full saved MusicalPlan even when legacy form wrappers are empty',()=>{
  const data=fixture();
  const request=requestFor(data);
  assert.equal(request.input.requestVersion,2);
  assert.equal(request.input.reviewStage,'precomposition_musical_plan_review');
  assert.deepEqual(request.input.planDocument,data.planDocument);
  assert.deepEqual(request.input.planDocument.sectionDefinitions,[]);
  assert.deepEqual(request.input.planDocument.sectionInstances,[]);
  assert.deepEqual(request.input.planDocument.musicalPlan.occurrences,data.planDocument.musicalPlan.occurrences);
  assert.deepEqual(request.input.planDocument.musicalPlan.parts,data.planDocument.musicalPlan.parts);
  assert.deepEqual(request.input.planDocument.musicalPlan.lyrics,data.planDocument.musicalPlan.lyrics);
  assert.deepEqual(request.input.planDocument.musicalPlan.referenceUses,data.planDocument.musicalPlan.referenceUses);
  assert.deepEqual(request.input.references,data.references);
  assert.deepEqual(request.input.lyricPlacementProof,data.lyricPlacementProof);
  assert.deepEqual(request.input.objectiveValidation,data.objectiveValidation);
  assert.equal(request.input.planContentSha256,planContentHash(data.planDocument));
  assert.match(request.instructions,/Empty top-level legacy sectionDefinitions or sectionInstances arrays do not mean the form is absent/);
  assert.match(request.instructions,/every required part is assigned where the saved Plan requires it/);
});

test('review instructions are stage-specific and independent of the requested style',()=>{
  const rnb=requestFor(fixture('R&B'));
  const metal=requestFor(fixture('Sludge Metal'));
  assert.equal(rnb.instructions,metal.instructions);
  assert.equal(rnb.input.reviewStage,'precomposition_musical_plan_review');
  assert.equal(rnb.input.testCase.requestedStyle,'R&B');
  assert.equal(metal.input.testCase.requestedStyle,'Sludge Metal');
});

test('objective validation, ordered occurrences, and declared part coverage are mandatory',()=>{
  const data=fixture();
  assert.throws(()=>requestFor({...data,objectiveValidation:{...data.objectiveValidation,status:'failed'}}),{code:'catalog_plan_review_objective_prerequisite_failed'});
  assert.throws(()=>requestFor({...data,objectiveValidation:{...data.objectiveValidation,checks:data.objectiveValidation.checks.slice(1)}}),{code:'catalog_plan_review_objective_prerequisite_failed'});
  assert.throws(()=>requestFor({...data,objectiveValidation:{...data.objectiveValidation,checks:data.objectiveValidation.checks.map(check=>({...check,status:'not_evaluated'}))}}),{code:'catalog_plan_review_objective_prerequisite_failed'});
  assert.throws(()=>requestFor({...data,objectiveValidation:{...data.objectiveValidation,planContentSha256:'0'.repeat(64)}}),{code:'catalog_plan_review_objective_prerequisite_failed'});
  const noOccurrences=clone(data);noOccurrences.planDocument.musicalPlan.occurrences=[];
  assert.throws(()=>requestFor(noOccurrences),{code:'catalog_plan_review_incomplete_musical_plan'});
  const noParts=clone(data);noParts.planDocument.musicalPlan.parts=[];
  assert.throws(()=>requestFor(noParts),{code:'catalog_plan_review_incomplete_musical_plan'});
  const badAssignment=clone(data);badAssignment.planDocument.musicalPlan.occurrences[1].requiredPartIds=['unknown'];
  assert.throws(()=>requestFor(badAssignment),{code:'catalog_plan_review_incomplete_musical_plan'});
  const missingRequiredPart=clone(data);missingRequiredPart.planDocument.musicalPlan.occurrences.forEach(item=>item.requiredPartIds=['lead']);
  assert.throws(()=>requestFor(missingRequiredPart),{code:'catalog_plan_review_incomplete_musical_plan'});
});

test('cache identity binds both the exact Plan and exact v2 request',()=>{
  const data=fixture(),request=requestFor(data);
  const same=requestFor(clone(data));
  assert.equal(catalogPlanReviewV2RequestSha256(request),catalogPlanReviewV2RequestSha256(same));
  assert.equal(catalogPlanReviewV2CacheKey(request),catalogPlanReviewV2CacheKey(same));
  const changedPlan=clone(data);changedPlan.planDocument.title+=' changed';
  changedPlan.objectiveValidation={...validatePhaseAPlanForCase(changedPlan.testCase,changedPlan.planDocument),planContentSha256:planContentHash(changedPlan.planDocument)};
  assert.notEqual(catalogPlanReviewV2CacheKey(request),catalogPlanReviewV2CacheKey(requestFor(changedPlan)));
  const changedReference=clone(data);changedReference.references[0].reviewState='needs_review';
  assert.equal(request.input.planContentSha256,requestFor(changedReference).input.planContentSha256);
  assert.notEqual(catalogPlanReviewV2RequestSha256(request),catalogPlanReviewV2RequestSha256(requestFor(changedReference)));
});

test('v2 records are exact, versioned, and reject historical or altered receipts',()=>{
  const request=requestFor(fixture());
  const value={approved:true,issues:[],reason:'The complete saved Plan is internally consistent and meets the benchmark.'};
  const evidence={status:'completed',requestSha256:'provider-request-hash'};
  const record=createCatalogPlanReviewV2Record({request,value,evidence});
  assert.equal(record.schemaVersion,2);
  assert.equal(record.requestVersion,2);
  assert.deepEqual(validateCatalogPlanReviewV2Record(record,request),record);
  const legacy=clone(record);legacy.schemaVersion=1;
  assert.throws(()=>validateCatalogPlanReviewV2Record(legacy,request),{code:'catalog_plan_review_v2_identity_mismatch'});
  const changed=clone(record);changed.request.input.planDocument.title='changed';
  assert.throws(()=>validateCatalogPlanReviewV2Record(changed,request),{code:'catalog_plan_review_v2_identity_mismatch'});
  const wrongRequest=clone(request);wrongRequest.input.references.push({id:'new-ref'});
  assert.throws(()=>validateCatalogPlanReviewV2Record(record,wrongRequest),{code:'catalog_plan_review_v2_identity_mismatch'});
  const badValue={...clone(record),response:{...clone(record.response),value:{...value,extra:true}}};
  assert.throws(()=>validateCatalogPlanReviewV2Record(badValue,request),{code:'catalog_plan_review_invalid_decision'});
});
