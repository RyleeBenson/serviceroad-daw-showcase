import { stableUuid as id,sha256Hex,stableJson } from '../src/domain.mjs';
import { createMusicReferenceSnapshot } from '../src/music-reference.mjs';
import { createMusicReferenceAudioTranscription,correctMusicReferenceAudioTranscription } from '../src/music-reference-transcription.mjs';
import { selectConversationTranscription } from '../src/conversation-source-context.mjs';
import { createPlanAudioState } from '../src/plan-audio-steps.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';
import { prepareAudioPlanReinterpretationMaterial } from '../src/audio-plan-reinterpretation-material.mjs';
import { appendReinterpretationDraft,selectReinterpretationDraft,validateReinterpretationDraft,assertAdditiveReinterpretationDraft,createEditedReinterpretationDraft } from '../src/composition-reinterpretation-draft.mjs';
import { validateCompositionDraftMaterial } from '../src/composition-draft-material.mjs';
const hash=x=>sha256Hex(stableJson(x)),clone=x=>structuredClone(x),beat=n=>({n,d:1});
function musicalPlan(){return {schemaVersion:1,brief:'Develop the source phrase',style:'A spacious new interpretation with a contrasting answer',durationSeconds:8,parts:[{id:'lead',name:'Lead',role:'developed phrase',kind:'pitched',required:true}],occurrences:[0,1].map(i=>({id:i?'answer':'idea',name:i?'Answer':'Idea',startBeat:beat(i*4),durationBeats:beat(4),requiredPartIds:['lead'],harmonicIntent:i?'gentle contrast':'clear source relationship',recurringIdeaIds:[],transitionIntent:i?'Stop':'Lead into the answer',sectionDefinitionId:null,sectionOverrides:[]})),tempoMap:[{atBeat:beat(0),bpm:60}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],ending:{occurrenceId:'answer',intent:'Resolve and stop'},openChoices:[],vocalTreatment:'Instrumental',deferredLyrics:[],sectionDefinitions:[]};}
function unit(input,midi=64){const {runId,planRevisionId,planSha256,occurrenceId,plan}=input;return {schemaVersion:1,runId,planRevisionId,planSha256,occurrenceId,voices:[{id:`${occurrenceId}:voice`,partId:'lead',name:'Lead',kind:'pitched'}],events:[{id:`${occurrenceId}:entry`,partId:'lead',voiceId:`${occurrenceId}:voice`,startBeat:beat(0),durationBeats:plan.occurrences.find(o=>o.id===occurrenceId).durationBeats,kind:'note',midi}],harmony:[],motifs:[],grooveMap:[],...(occurrenceId==='answer'?{ending:{intent:plan.ending.intent,eventIds:[`${occurrenceId}:entry`]}}:{transition:{toOccurrenceId:'answer',eventIds:[`${occurrenceId}:entry`,'answer:entry']}})};}
function fixture({message,authoredPlan=musicalPlan(),proposedDuration=8,multiStep=false,materials=null}={}){
 const songId=id('reinterpret-song'),assetId=id('source'),bytes=Buffer.from('test source, not real audio'),sourceSha=sha256Hex(bytes);
 const snapshot=createMusicReferenceSnapshot({kind:'audio',source:{songId,assetId,sha256:sourceSha,contentType:'audio/wav'},originalBytes:bytes,selection:{startSample:0,endSample:384000,sampleRateHz:48000}});
 const reference={...createMusicReferenceAudioTranscription({snapshot,originalBytes:bytes,decodedSource:{sampleRateHz:48000,sampleCount:384000,channels:2},rawAbc:'X:1\nM:4/4\nL:1/4\nQ:1/4=60\nK:C\nC4|D4|',provider:{name:'test-only'}}),id:id('reference')};
 const references=[reference],audioContext={songId,sources:[{id:assetId,sha256:sourceSha,sampleRateHz:48000,sampleCount:384000}],regions:[],selectedContext:{kind:'audio_asset',id:assetId}};
 const source=selectConversationTranscription({references,audioContext,sourceAssetId:assetId});
 const oldPlan={schemaVersion:2,notes:'original notes',sectionDefinitions:[],sectionInstances:[],musicalPlan:musicalPlan()};
 const oldUnits=oldPlan.musicalPlan.occurrences.map(o=>unit({runId:id('old-run'),planRevisionId:id('old-score'),planSha256:hash(oldPlan),occurrenceId:o.id,plan:oldPlan.musicalPlan},48));
 const composition=assembleCompositionV3({planDocument:oldPlan,planRevisionId:id('old-score'),planSha256:hash(oldPlan),runId:id('old-run'),units:oldUnits});
 const arrangement={schemaVersion:1,id:id('arrangement'),renderSampleRateHz:48000,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[{tick:0,bpm:60}],meterMap:[{tick:0,numerator:4,denominator:4}],alignmentState:'planned'},tracks:[{id:id('track'),name:'Original',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]}],clips:[{id:id('clip'),trackId:id('track'),source:{assetId,sha256:sourceSha,sampleRateHz:48000,startSample:0,endSample:384000},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:[]}]};
 const before=validateSongPlanDocument({...oldPlan,composition,arrangement,compositionConstraints:[{occurrenceId:'idea',partId:'lead',state:'hard_lock',allowedChanges:[]}]});
 const request={mode:'conversation',executeAudio:true,message:message??'Turn this riff into a spacious developed idea and a contrasting answer, eight seconds.',requestKey:'reinterpret-test-request',baseRevisionId:id('base'),context:{kind:'audio_asset',id:assetId},...(materials?{materials}: {})};
 const ownerContext={conversationMode:true,audioExecution:true,baseRevisionId:request.baseRevisionId,requestKey:request.requestKey,requestSha256:hash(request)};
 const authorityBody={version:'audio-plan-owner-request-v1',kind:'owner_request_audio_plan',songId,actionId:id('parent'),baseRevisionId:request.baseRevisionId,requestMessageId:id('message'),threadId:id('thread'),baseDocumentSha256:hash(before),requestSha256:hash(request),requestContentSha256:hash({content:request.message,context:ownerContext}),sourceContextSha256:hash(audioContext),referenceSetSha256:hash(references.map(r=>({id:r.id,contentHash:r.contentHash}))),executionPolicy:'delegated',requestText:request.message,requestKey:request.requestKey};
 const admission={authority:{...authorityBody,authoritySha256:hash(authorityBody)},sourceDocument:before,requestedMaterial:{materials:null}};
 const operation={kind:'reinterpret_recording',label:'Developed alternative',plan:['Use the source as musical context','Develop a distinct answer'],requestedRole:'whole song',style:authoredPlan.style,tempoBpm:authoredPlan.tempoMap[0].bpm,durationSeconds:proposedDuration,sourceAssetId:assetId,sourceRegionId:null,targetTempoBpm:null,pitchSemitones:null,timelineStartSeconds:null,contextReferenceId:null,targetAbc:null,lyrics:null,passageReplacement:null,mixEdits:[],instrumental:true,blocker:null,musicalScope:{kind:'alternative',occurrenceIds:[],partIds:[]}};
 const plan={schemaVersion:4,title:'Develop the riff',summary:'Retain a separate derivative',steps:[{id:'develop',label:operation.label,purpose:'Develop source music',outputKind:'part',dependsOn:[],source:{kind:'saved_audio',assetId,regionId:null,stepId:null},operation,pauseAfter:false,generationPurpose:null}]};
 if(multiStep)plan.steps.push({...clone(plan.steps[0]),id:'later',label:'Separate later development',purpose:'Develop a different later section',dependsOn:['develop']});
 const parentAction={id:authorityBody.actionId,songId};
 const revision={id:id('working'),document:validateSongPlanDocument({...before,audioPlan:createPlanAudioState({action:parentAction,admission,plan})})};
 const attempts=new Map();let calls=0;
 const runStage=async({stage,request})=>{const previous=attempts.get(stage);if(previous)return clone(previous);calls++;let value;
  if(stage.endsWith(':planning'))value={musicalPlan:clone(authoredPlan),draftLyrics:null};
  else if(stage.endsWith(':palette'))value={motifs:[],harmonicVocabulary:[],partVocabulary:[{partId:'lead',description:'Developed source phrase'}],developmentStrategy:'Contrast the answer'};
  else { value={...unit(request.input,stage.endsWith(':answer')?67:64),requiredMotifPlacements:{}}; if(value.transition)value.transition.eventIds=null; if(value.ending)value.ending.eventIds=null; }
  const completion={value,evidence:{status:'completed',outcome:'complete',input:request.input,instructions:request.instructions}};
  const attempt={status:'completed',attemptId:id(stage),request:clone(request),requestSha256:hash(request),completion,completionSha256:hash(completion)};attempts.set(stage,attempt);return clone(attempt);};
 return {parentAction,admission,ownerContext,revision,stepId:'develop',references,audioContext,transcription:source,request,runStage,attempts,get calls(){return calls;},prepareLyrics:async({references})=>({references,derivedReferenceReceipts:[]}),finalizeLyrics:async({plannerResponse,references})=>({musicalPlan:plannerResponse.musicalPlan,references,derivedReferenceReceipts:[]})};
}

export {fixture as reinterpretationFixture};
