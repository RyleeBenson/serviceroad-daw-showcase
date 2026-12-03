import test from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {
  audioPlanProposalSchemaWholeSourceV1, audioPlanProposalSchemaV5, buildAudioPlanAdmission, validateAudioPlanProposal
} from '../src/audio-plan-contract.mjs';
import {buildAudioPlanSemanticSourceCatalog} from '../src/audio-plan-semantic-sources.mjs';
import {selectConversationTranscription} from '../src/conversation-source-context.mjs';
import {createMusicReferenceSnapshot} from '../src/music-reference.mjs';
import {createMusicReferenceAudioTranscription} from '../src/music-reference-transcription.mjs';
import {sha256Hex, stableJson, stableUuid} from '../src/domain.mjs';

const hash=value=>sha256Hex(stableJson(value));
const uuid=value=>stableUuid('whole-source-reference-gate:'+value);
const songId=uuid('song'),revisionId=uuid('revision'),guitar=uuid('guitar'),texture=uuid('texture');
const audioBytes=Buffer.from('offline fixture; the decoder facts below are synthetic');
const audioSha=sha256Hex(audioBytes);
const original=(assetId,role)=>createMusicReferenceSnapshot({
  kind:'audio',source:{songId,assetId,sha256:audioSha,contentType:'audio/wav'},originalBytes:audioBytes,
  selection:{startSample:0,endSample:2880000,sampleRateHz:48000},intendedRole:role
});
const identified=(snapshot,name)=>({...snapshot,id:uuid(name)});

function fixture({applied=true}={}) {
  const sources=[guitar,texture].map(id=>({id,sha256:audioSha,sampleCount:2880000,sampleRateHz:48000,channels:2}));
  const audioContext={songId,sources,regions:[],selectedContext:{kind:'audio_asset',id:guitar}};
  const sourceSelections=[
    {kind:'audio_asset',id:guitar,role:'musical_material',semanticProgression:false},
    {kind:'audio_asset',id:texture,role:'semantic_progression',semanticProgression:true}
  ];
  const rawGuitar=original(guitar,'original guitar');
  const rawTexture=original(texture,'original texture');
  const transcription=createMusicReferenceAudioTranscription({
    snapshot:rawGuitar,originalBytes:audioBytes,
    decodedSource:{sampleRateHz:48000,sampleCount:'2880000',channels:2},
    rawAbc:'X:1\nM:4/4\nL:1/4\nK:C\nC D E F |',
    provider:{name:'offline-fixture'},evidence:{offline:true}
  });
  const references=[
    identified(rawGuitar,'raw-guitar'),
    identified(original(guitar,'guitar observation'), 'derived-guitar'),
    identified(transcription,'transcribed-guitar'),
    identified(rawTexture,'raw-texture'),
    identified(original(texture,'texture observation A'),'observation-a'),
    identified(original(texture,'texture observation B'),'observation-b')
  ];
  const request={mode:'conversation',executeAudio:true,baseRevisionId:revisionId,executionPolicy:'delegated',
    context:{kind:'audio_asset',id:guitar},...(applied?{sourceSelections}:{}),
    message:'Make a complete original song from both recordings, using the guitar as the primary music.'};
  const song={id:songId},baseRevision={id:revisionId,document:{}},thread={id:uuid('thread'),songId};
  const message={id:uuid('message'),role:'user',kind:'request',threadId:thread.id,content:request.message,
    context:{conversationMode:true,audioExecution:true,baseRevisionId:revisionId,requestSha256:hash(request),requestKey:'whole-source-reference-gate'}};
  const admission=buildAudioPlanAdmission({song,baseRevision,thread,message,request,source:{song},audioContext,references});
  const options={compile:true,admission,audioContext,planningRequest:{
    schema:audioPlanProposalSchemaWholeSourceV1,
    input:{projection:{version:'audio-plan-planning-input-v3'},sourcePreparationPolicy:'full-source-preparation-v1'}
  }};
  const catalog=buildAudioPlanSemanticSourceCatalog({...options,sourcePreparationPolicy:'full-source-preparation-v1'});
  const originalIds=new Set([uuid('raw-guitar'),uuid('raw-texture')]);
  const semanticSourceUses=catalog.filter(item=>originalIds.has(item.referenceId)).map(item=>({version:'audio-plan-semantic-source-use-v1',sourceKey:item.sourceKey,
    role:item.assetId===guitar?'musical_material':'semantic_progression',
    semanticProgression:item.assetId===texture,coverage:'full_source',
    transcription:item.assetId===guitar?'required':'not_required',binding:null}));
  const branch=audioPlanProposalSchemaWholeSourceV1.properties.steps.items.properties.operation.anyOf
    .find(item=>item.properties.kind.enum.includes('reinterpret_recording'));
  const operation={...Object.fromEntries(Object.keys(branch.properties).map(key=>[key,null])),
    kind:'reinterpret_recording',label:'Whole song',requestedRole:'complete original song',
    style:'Connected original song with a deliberate ending',plan:['Develop both complete source roles.'],
    mixEdits:[],instrumental:true,musicalScope:{kind:'alternative',occurrenceIds:[],partIds:[]},semanticSourceUses};
  const raw={schemaVersion:5,title:'Whole song',summary:'Both full recordings shape a connected song.',
    steps:[{id:'song',label:'Whole song',purpose:'Interpret both recordings.',outputKind:'mix',dependsOn:[],
      source:{kind:'saved_audio',assetId:guitar,regionId:null,stepId:null},operation,pauseAfter:false,generationPurpose:null}]};
  return {raw,options,references,audioContext};
}

test('whole-source semantic listening leaves lineage evidence intact and defers transcription routing',()=>{
  const f=fixture(),before=hash(f);
  const compiled=validateAudioPlanProposal(f.raw,f.options);
  assert.equal(compiled.steps[0].operation.contextReferenceId,null);
  assert.equal(compiled.steps[0].operation.sourceAssetId,guitar);
  assert.equal(compiled.steps[0].operation.semanticSourceUses.length,2);
  assert.equal(f.options.admission.references.length,6);
  assert.equal(hash(f),before);
});

test('ordinary selected recording without an applied source set also defers transcription routing',()=>{
  const f=fixture({applied:false});
  const compiled=validateAudioPlanProposal(f.raw,f.options);
  assert.equal(compiled.steps[0].operation.contextReferenceId,null);
  assert.equal(compiled.steps[0].operation.semanticSourceUses.length,2);
});

test('without semantic listening, exact-reference ambiguity remains an admission blocker',()=>{
  const f=fixture();
  f.raw.steps[0].operation.semanticSourceUses=[];
  assert.throws(()=>validateAudioPlanProposal(f.raw,f.options),/multiple exact saved references/);
});

test('historical V5 primary binding retains its exact-reference ambiguity guard',()=>{
  const f=fixture();
  f.options.planningRequest.schema=audioPlanProposalSchemaV5;
  assert.throws(()=>validateAudioPlanProposal(f.raw,f.options),/multiple exact saved references/);
});

test('fresh whole-source routing still rejects a primary outside its applied musical role',()=>{
  const f=fixture();
  f.raw.steps[0].source.assetId=texture;
  assert.throws(()=>validateAudioPlanProposal(f.raw,f.options),/owner-selected role/);
});

test('conflicting usable exact transcriptions still block downstream selection',()=>{
  const f=fixture();
  const competing=createMusicReferenceAudioTranscription({
    snapshot:original(guitar,'original guitar'),originalBytes:audioBytes,
    decodedSource:{sampleRateHz:48000,sampleCount:'2880000',channels:2},
    rawAbc:'X:1\nM:4/4\nL:1/4\nK:C\nG A B c |',
    provider:{name:'offline-fixture'},evidence:{offline:true}
  });
  const references=[...f.references,identified(competing,'competing-transcription')];
  assert.throws(()=>selectConversationTranscription({
    references,audioContext:f.audioContext,sourceAssetId:guitar,sourceRegionId:null
  }),error=>error.code==='conversation_transcription_ambiguous');
});
