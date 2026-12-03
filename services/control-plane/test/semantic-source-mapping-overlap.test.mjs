// Synthetic contract fixtures only: no private descriptions, audio, provider
// requests, or claim that the synthetic observations establish acoustic truth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudioObservationSet } from '../src/audio-perception-contract.mjs';
import { compileSemanticSourceMapping, validateSemanticSourceMapping } from '../src/semantic-source-mapping.mjs';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
const hash = x => sha256Hex(stableJson(x)), id = x => stableUuid(`semantic-overlap-fixture:${x}`), q = n => ({ n, d: 1 });
const clone = x => structuredClone(x);

function fixture({ assessment = 'observed_development' } = {}) {
  const songId=id('song'), referenceId=id('reference'), assetId=id('asset'), attemptId=id('attempt'), rate=16000, endSample=64*rate;
  const source={songId,originalAssetId:assetId,originalSha256:hash('synthetic audio'),originalByteCount:'1',selectedSamples:{startSample:'0',endSample:String(endSample)},sampleRateHz:rate};
  const receipt={schemaVersion:1,kind:'native_audio_perception_input',sourceReferenceId:referenceId,sourceReferenceContentHash:hash('synthetic source reference'),source,
    decoded:{sampleRateHz:rate,channels:1,sampleCount:String(endSample),pcmFormat:'f32le',sha256:hash('synthetic PCM')},sourceCrop:{sha256:hash('synthetic crop')},
    prepared:{sha256:hash('synthetic prepared'),sampleCount:String(endSample),sampleRateHz:rate,channels:1},conversions:[],losses:[],tool:{version:'inert-no-decoder'}};
  receipt.contentHash=hash(receipt);
  const usage={prompt_tokens:10,completion_tokens:10,total_tokens:20,prompt_tokens_details:{audio_tokens:8,text_tokens:2},completion_tokens_details:{text_tokens:10,audio_tokens:0}};
  // Production identity shape is required by the contract; no endpoint is used.
  const execution={schemaVersion:3,origin:'app_native_attempt',evidenceClass:'app_native_provider',attemptId,baseRevisionId:id('revision'),provider:'azure-openai',
    deployment:'serviceroad-audio-perception',modelVersion:'2026-02-23',api:'openai-v1-chat-completions',transport:'azure-native-input-audio',
    endpoint:'https://sr-serviceroad-perception-eus2.openai.azure.com/openai/v1/chat/completions',model:'gpt-audio-1.5',startedAt:'2026-01-01T00:00:00Z',finishedAt:'2026-01-01T00:00:01Z',
    dispatchAdmissionHash:hash('synthetic admission'),budgetReservationHash:hash('synthetic reservation'),budgetSettlementHash:hash('synthetic settlement'),
    requestHash:hash('synthetic request'),responseHash:hash('synthetic response'),rawEvidenceRef:{namespace:'perception-provider-evidence',songId,attemptId,eventType:'raw_response'},usage,usageHash:hash(usage)};
  const observations=[[0,20],[15,50],[40,60],[50,60.9523]].map(([startSeconds,endSeconds],i)=>({id:`o${i+1}`,category:'rhythm',description:`Generic synthetic rhythm observation ${i+1}.`,
    alternatives:['Timing and interpretation remain uncertain.'],confidence:0.5,timeRangeSeconds:{startSeconds,endSeconds},timingToleranceMs:500}));
  const providerOutput={observations,components:[{id:'component',observationIds:['o1','o2','o3','o4'],observedSound:'Synthetic texture only.',possibleRoles:['texture'],pitchStatus:'unknown',articulations:[],uncertainty:['No recording was heard.']}],
    coverage:{complete:true,uncoveredRangesSeconds:[]},semanticAssessment:{status:assessment,observationIds:assessment==='unresolved'?[]:['o1','o2','o3','o4'],summary:'Synthetic temporal assessment.',uncertainty:['Model timing is approximate.']}};
  const set=createAudioObservationSet({providerOutput,receipt,execution,observationSetId:id('set'),semanticContextSha256:hash('synthetic guidance')});
  const snapshot={schemaVersion:1,songId,kind:'audio',assetId,sha256:source.originalSha256,contentType:'audio/wav',byteCount:1,startSample:0,endSample,sampleRateHz:rate,
    intendedRole:'general',observations:'',reviewState:'needs_review',audioObservationSet:set};
  const reference={...snapshot,id:referenceId,contentHash:hash(snapshot)};
  const originalSource={assetId,sha256:source.originalSha256,sampleRateHz:rate,sampleCount:endSample,channels:1,regionId:null,startSample:0,endSample};
  const range={startSample:0,endSample,sampleRateHz:rate},sourceKey=hash('synthetic source group');
  const sourceListeningContext={version:'audio-plan-source-listening-v2',completeOriginalSelections:true,originalsPreserved:true,listeningReceiptSha256:hash('synthetic listening receipt'),
    sources:[{semanticProgression:true,sourceKey,originalSource,referenceIds:[referenceId],coverage:{completeOriginalSelection:true,originalSelection:range,
      requiredWindows:[{index:0,...range}],listenedWindows:[{index:0,...range,referenceId,observationSetSha256:set.contentHash}],uncoveredWindows:[]},
      windows:[{index:0,source:originalSource,referenceId,referenceContentHash:reference.contentHash,observationSetSha256:set.contentHash,semanticAssessment:set.semanticAssessment}]}]};
  const plan={ownerInput:{provenance:{songId}},parts:[{id:'texture'}],tempoMap:[{atBeat:q(0),bpm:120}],referenceUses:[{referenceId,exact:false,placements:[]}],
    occurrences:[{id:'form',startBeat:q(0),durationBeats:q(48),requiredPartIds:['texture']}]};
  const stages=[['o1','o2'],['o2','o3'],['o3','o4']].map((observationIds,i)=>({id:`stage${i+1}`,semanticInterpretation:`Tentative synthetic development ${i+1}.`,uncertainty:['Shared citations are not independent evidence.'],
    source:{referenceId,observationIds},sourceEvidence:null,destinations:[{occurrenceId:'form',startBeat:q(i*16),endBeat:q((i+1)*16),partIds:['texture']}],
    targets:{rhythm:{minimum:i+1,maximum:i+2,intent:'Increasing written attacks.'},tempo:{minimum:120,maximum:120,intent:'Steady written tempo.'},
      articulation:{minimum:1,maximum:2,intent:'Bounded written note lengths.'},intensity:{minimum:60+i*10,maximum:70+i*10,intent:'Increasing written velocity.'}},
    development:{fromStageId:i?`stage${i}`:null,changes:i?[{dimension:'rhythm',direction:'increase'}]:[],intent:i?'Develop the preceding musical stage.':'Establish the musical baseline.'}}));
  const raw={version:'semantic-source-mapping-v2',exact:false,timingMode:'relative',binding:null,limitations:null,contentHash:null,stages,
    sourceAssessments:[{sourceKey,status:'observed_development',observationCitations:[{referenceId,observationIds:assessment==='unresolved'?[]:['o1','o2','o3','o4']}],rationale:'Synthetic observations support an uncertain development example.',uncertainties:['This is not acoustic acceptance.']}]};
  return {raw,options:{plan,references:[reference],requiredReferenceIds:[referenceId],sourceListeningContext}};
}
const compile=f=>compileSemanticSourceMapping(f.raw,f.options);
const reseal=value=>{delete value.contentHash;value.contentHash=hash(value);return value;};

test('advancing whole-source stages may share citations without inventing separate observations',()=>{
  const f=fixture(),before=stableJson(f),result=compile(f);
  assert.deepEqual(result.stages.map(s=>s.source.observationIds),[['o1','o2'],['o2','o3'],['o3','o4']]);
  assert.deepEqual(result.stages.map(s=>[s.sourceEvidence.sourceTimeEstimate.startSeconds,s.sourceEvidence.sourceTimeEstimate.endSeconds]),[[0,50],[15,60],[40,60.9523]]);
  assert.equal(result.stages[1].source.observationIds.some(id=>result.stages.filter(s=>s.source.observationIds.includes(id)).length===1),false);
  assert.deepEqual(validateSemanticSourceMapping(result,f.options),result);assert.equal(stableJson(f),before);
  assert.equal(result.exact,false);assert.equal(result.limitations.musicalAcceptance,'requires_output_listening_and_owner_audition');
});

test('duplicate, identical and backward source envelopes still reject',()=>{
  for(const citations of [ [['o1','o2'],['o1','o2'],['o3','o4']], [['o2','o3'],['o1','o2'],['o3','o4']], [['o1','o2'],['o2','o3'],['o2','o3']] ]){
    const f=fixture();f.raw.stages.forEach((s,i)=>s.source.observationIds=citations[i]);assert.throws(()=>compile(f),/duplicate\/backward/);
  }
});

test('missing or fabricated citations and modified immutable evidence still reject',()=>{
  const absent=fixture();absent.raw.stages[1].source.observationIds=['invented'];assert.throws(()=>compile(absent),/absent native observation/);
  const duplicate=fixture();duplicate.raw.stages[1].source.observationIds=['o2','o2'];assert.throws(()=>compile(duplicate),/duplicates/);
  const unassessed=fixture();unassessed.raw.sourceAssessments[0].observationCitations[0].observationIds=['o1','o4'];assert.throws(()=>compile(unassessed),/assessment evidence/);
  const supplied=fixture();supplied.raw.stages[1].sourceEvidence={invented:true};assert.throws(()=>compile(supplied),/compiler-owned/);
  const f=fixture(),result=compile(f);result.stages[1].sourceEvidence.observations[0].observedDescription='Fabricated replacement.';reseal(result);
  assert.throws(()=>validateSemanticSourceMapping(result,f.options),/immutable native observations/);
  const changed=clone(fixture());changed.options.references[0].audioObservationSet.observations[0].description='Changed bytes';assert.throws(()=>compile(changed),/Immutable reference content changed/);
});

test('source identity, exact frame coverage, bounds and ordered destinations remain enforced',()=>{
  for(const mutate of [f=>f.raw.stages[1].source.referenceId=id('unadmitted'),f=>f.options.plan.ownerInput.provenance.songId=id('other song'),
    f=>f.options.sourceListeningContext.sources[0].originalSource.sha256=hash('other source'),f=>f.options.sourceListeningContext.sources[0].coverage.completeOriginalSelection=false,
    f=>f.options.sourceListeningContext.sources[0].windows[0].source.endSample--,f=>f.raw.stages[1].destinations[0].startBeat=q(0),
    f=>f.raw.stages[1].destinations[0].partIds=['missing'],f=>f.raw.stages[1].targets.tempo={minimum:130,maximum:140,intent:'Contradictory.'}]){
    const f=fixture();mutate(f);assert.throws(()=>compile(f));
  }
  const f=fixture(),result=compile(f);result.stages[1].sourceEvidence.sourceTimeEstimate.endSeconds=65;reseal(result);
  assert.throws(()=>validateSemanticSourceMapping(result,f.options),/outside the listened source/);
});

test('unsupported native assessments, absent development and false exactness remain blocked',()=>{
  for(const assessment of ['no_distinct_development','unresolved'])assert.throws(()=>compile(fixture({assessment})),e=>e.code==='semantic_source_progression_unresolved');
  for(const mutate of [f=>f.raw.stages[1].development.changes=[],f=>f.raw.stages[1].development.changes=[{dimension:'rhythm',direction:'hold'}],
    f=>f.raw.stages[1].development.fromStageId='invented',f=>f.raw.stages[0].development.fromStageId='invented',
    f=>f.raw.stages=f.raw.stages.slice(0,1),f=>f.raw.exact=true,f=>f.options.plan.referenceUses[0].exact=true]){
    const f=fixture();mutate(f);assert.throws(()=>compile(f));
  }
});
