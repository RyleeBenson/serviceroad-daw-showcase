// Isolated synthetic protocol fixture. No provider, SQL, Blob or model calls.
import { stableUuid as id, sha256Hex as sha, stableJson } from '../../src/domain.mjs';
import { createMusicReferenceSnapshot } from '../../src/music-reference.mjs';
import { musicReferenceAudioTranscriptionIdentity, createMusicReferenceAudioTranscription } from '../../src/music-reference-transcription.mjs';
import { AUTHOR_TRANSCRIPTION_MODEL as model, AUTHOR_TRANSCRIPTION_PROTOCOL as protocol, parseAuthorTranscriptionResponse } from '../../src/audio-transcription-author-response.mjs';
import { compileContinuationConditioning } from '../../src/continuation-transcription.mjs';
import { validateContinuationRequest, CONTINUATION_ENGINE, continuationHash } from '../../src/continuation-contract.mjs';
export const sourceAbc = 'X:1\nM:4/4\nL:1/4\nQ:1/4=60\nV:Vocal\nV:Ins\nK:C\nV:Vocal\nC4|\nV:Ins\nZ|\n';
const artifact = (path, value) => { const b = Buffer.from(value); return { path, bytes: b.length, sha256: sha(b), base64: b.toString('base64') }; };
export function continuationFixture(options = {}) {
  const songId=id('continuation-song'), assetId=id('continuation-source'), referenceId=id('continuation-reference'), requestId=id('continuation-transcription');
  const originalBytes=options.originalBytes ?? Buffer.from('synthetic source bytes, never decoded in this pure fixture');
  const region={startSample:100,endSample:176500,sampleRateHz:44100}, decoded={sampleRateHz:44100,sampleCount:220500,channels:2};
  const snapshot=createMusicReferenceSnapshot({kind:'audio',source:{songId,assetId,sha256:sha(originalBytes),contentType:'audio/wav'},originalBytes,selection:region});
  const binding=musicReferenceAudioTranscriptionIdentity({snapshot,originalBytes,decodedSource:decoded});
  const preparation={...binding,prepared:{sha256:sha('prepared PCM'),bytes:192044,sampleCount:'96000',sampleRateHz:24000,channels:1,format:'wav-pcm-s16le'},timeOrigin:'relative-to-exact-source-selection',originalPreserved:true,losses:[]};
  const provider={protocol,configured:{modelRepository:model.repository,modelRevision:model.revision,modelSha256:model.sha256}};
  const envelope={schemaVersion:1,protocol,preparedWav:{...preparation.prepared,durationSeconds:4,selectionSeconds:[0,4]},model:{...model,codeRevision:model.revision,dtype:'fp32'},
    inference:{outcome:'complete',mode:'author',inputBinding:'exact-prepared-wav',tokenSaturated:false},
    notation:{status:'native',originalAbc:sourceAbc,candidateAbc:sourceAbc,originalError:null},
    lossReport:{losses:[],sourceSelectedNotes:1,projectedSoundingNotes:1,noteMappingVerified:true,sourceSelectionSeconds:[0,4],projectionExtentSeconds:4,notationLeadingQuarterNotes:'0',notationPadding:[],perNote:[{sourceId:'window-0/event-0/note-0',eventIndex:0,noteIndex:0,rawEventIndex:0,pitch:60,track:0,nativeVoice:'Vocal',sourceSubbeat:0,durationSteps:16,estimatedAudioOnsetSeconds:0,stockClippedEndSeconds:4,nativeEndSeconds:4,audibleOverlapSeconds:[0,4],noteGridMatched:true,nativeOnsetQuarters:'0',nativeDurationQuarters:'4',expectedAbcOnsetQuarters:'0',expectedAbcDurationQuarters:'4',boundary:'within_selection'}]},
    artifacts:[artifact('native/score.abc',sourceAbc),artifact('native/events.json',JSON.stringify({events:[{time:0,window_index:0,window_start:0,global_subbeat:0,source_subbeat:0,values:{melody:[{pitch:60,track:0,duration_steps:16,end_time:4}]}}]})),artifact('native/tokens.json',JSON.stringify([{window_index:0,start:0,end:4,accept_start:0,accept_end:4,prefix_tokens:0,tokens:[1,2],events:1,accepted_events:1}])),artifact('native/result.json',JSON.stringify({duration_seconds:4,dtype:'fp32',preset:'default',window_seconds:300,events:1,melody_notes:1,vocal_notes:1,instrumental_notes:0,windows:[{tokens:2,events:1,accepted_events:1}],abc_error:null}))],qualification:{originalPassed:true,productionQualified:false,ownerAccepted:false}};
  if (options.leadingPadding) {
    const paddedAbc=sourceAbc.replace('C4|','z2 C2|');
    envelope.notation.originalAbc=envelope.notation.candidateAbc=paddedAbc;
    envelope.lossReport.notationLeadingQuarterNotes='2';
    envelope.lossReport.notationPadding=[{side:'leading',gridIndex:0,measure:0,quarters:'2',atNativeQuarter:'0'}];
    Object.assign(envelope.lossReport.perNote[0],{durationSteps:8,stockClippedEndSeconds:2,nativeEndSeconds:2,audibleOverlapSeconds:[0,2],nativeDurationQuarters:'2',expectedAbcOnsetQuarters:'2',expectedAbcDurationQuarters:'2'});
    envelope.artifacts[0]=artifact('native/score.abc',paddedAbc);
    const events=JSON.parse(Buffer.from(envelope.artifacts[1].base64,'base64'));
    Object.assign(events.events[0].values.melody[0],{duration_steps:8,end_time:2});
    envelope.artifacts[1]=artifact('native/events.json',JSON.stringify(events));
  }
  const bytes=Buffer.from(JSON.stringify(envelope)),raw={complete:true,status:200,bodyBase64:bytes.toString('base64'),bodySha256:sha(bytes),bytes:bytes.length};
  const parsed=parseAuthorTranscriptionResponse(raw,{identity:provider,preparedInput:{receipt:preparation}});
  const created=createMusicReferenceAudioTranscription({snapshot,originalBytes,decodedSource:decoded,rawAbc:parsed.rawAbc,provider,evidence:{projection:{reportSha256:parsed.evidence.projectionReportSha256}}});
  const reference=structuredClone(created); delete reference.contentHash; reference.songId=songId;reference.provenance={transcriptionRequestId:requestId};reference.contentHash=sha(stableJson(reference));reference.id=referenceId;
  const attempt={status:'completed',identity:{songId,requestId,sourceSha256:sha(originalBytes),selection:binding.selection,options:{preparation,providerIdentity:provider}},result:parsed,rawResponse:raw};
  const source={songId,assetId,takeId:null,sha256:sha(originalBytes),byteCount:originalBytes.length,region,decodedSampleCount:decoded.sampleCount,channels:2};
  const request=validateContinuationRequest({mode:'continue_recording',sourceAssetId:assetId,sourceSha256:source.sha256,sourceRegion:region,transcriptionReferenceId:referenceId,transcriptionContentHash:reference.contentHash,transcriptionRequestId:requestId,style:'extend the existing phrase',extension:{durationSeconds:4}});
  const conditioning=compileContinuationConditioning({songId,source,reference,attempt,expected:request});
  const job={id:id('continuation-job'),songId,projectId:id('project'),request,source,conditioning,enginePin:continuationHash(CONTINUATION_ENGINE),createdAt:'2026-10-16T17:00:00.000Z',startedAt:'2026-10-16T17:00:01.000Z',sourcePlanRevisionId:id('revision')};
  return {job,reference,attempt,source,request,conditioning,originalBytes};
}
export function floatWav(frames,channels=2,values=null) {
  const b=Buffer.alloc(44+frames*channels*4);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(3,20);b.writeUInt16LE(channels,22);b.writeUInt32LE(48000,24);b.writeUInt32LE(48000*channels*4,28);b.writeUInt16LE(channels*4,32);b.writeUInt16LE(32,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);
  if(values)values.copy(b,44);else for(let i=44;i<b.length;i+=4)b.writeFloatLE(((i/4)%100)/2000,i);return b;
}
