import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { midiNormalize as q, midiAdd as add, midiSub as sub, midiMul as mul, midiDiv as div, midiCmp as cmp,
  renderedSeconds, renderedFrame, convertAbsoluteFrame } from './composition-timing.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';
import { parseAuthorTranscriptionResponse, AUTHOR_TRANSCRIPTION_PROTOCOL } from './audio-transcription-author-response.mjs';

export const SOURCE_TIMING_MAP_VERSION = 'retained-native-source-clock-v1';
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
const R = value => {
  if (typeof value === 'object' && value !== null) {
    if (!/^-?\d{1,40}$/.test(String(value.n)) || !/^[1-9]\d{0,39}$/.test(String(value.d))) fail('source_timing_number_invalid','Invalid bounded rational timing evidence.');
    return q(BigInt(value.n), BigInt(value.d));
  }
  const text = String(value);
  if (/^-?\d{1,40}\/[1-9]\d{0,39}$/.test(text)) { const [n,d] = text.split('/'); return q(BigInt(n),BigInt(d)); }
  if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text) || text.length > 80) fail('source_timing_number_invalid','Timing needs bounded exact decimal or rational evidence.');
  const [coefficient, exponent='0'] = text.toLowerCase().split('e'), [whole,fraction=''] = coefficient.split('.');
  const scale = fraction.length - Number(exponent);
  if (Math.abs(scale)>40) fail('source_timing_number_invalid','Timing scale exceeds its bound.');
  return q(BigInt(whole+fraction)*(scale<0?10n**BigInt(-scale):1n),scale>0?10n**BigInt(scale):1n);
};
const S = value => ({n:value.n.toString(),d:value.d.toString()});
const N = value => Number(value.n)/Number(value.d);
const round = value => {
  if (value.n < 0n || value.d <= 0n) fail('source_timing_range_invalid','Timing cannot precede its retained source.');
  const result=(2n*value.n+value.d)/(2n*value.d);
  if(result>BigInt(Number.MAX_SAFE_INTEGER))fail('source_timing_range_invalid','Timing exceeds exact frame storage.');
  return Number(result);
};
const factor = mode => ({source:R(1),half:R('1/2'),double:R(2)})[mode];
function sourceSelection(reference) {
  const source=reference.sourceAsset??reference, range=reference.selection??reference;
  return {assetId:requireUuid(source.assetId,'sourceAssetId'),sha256:source.sha256,startSample:Number(range.startSample),
    endSample:Number(range.endSample),sampleRateHz:Number(range.sampleRateHz)};
}
function exactReference(reference,songId) {
  const {id,contentHash,createdAt,...body}=reference;
  requireUuid(id,'referenceId');
  if(hash(body)!==contentHash || !same(reference.songId??reference.sourceAsset?.songId,songId))fail('source_timing_reference_changed','The retained reference does not match its Song and immutable contents.');
  const record=reference.transcription, {recordHash,...recordBody}=record??{};
  if(!record || typeof record.currentAbc!=='string' || typeof record.rawAbc!=='string' || hash(recordBody)!==recordHash || sha256Hex(record.currentAbc)!==record.currentAbcSha256
    || record.currentAbc!==record.rawAbc || record.currentAbcSha256!==record.rawAbcSha256)fail('source_timing_notation_changed','This native timing evidence applies to the original returned notation. A corrected score needs its own reviewed timing mapping; no old map is silently reused.');
  return record;
}
function canonicalClock(document) {
  const chosen=document.composition?.schemaVersion===3?document.composition:document.musicalPlan;
  if(chosen?.tempoMap?.length) return {origin:chosen===document.composition?'canonical_composition':'canonical_plan',
    tempoMap:clone(chosen.tempoMap),grooveMap:clone(chosen.grooveMap??[])};
  const grid=document.arrangement?.grid;
  if(grid?.tempoMap?.length && Number.isSafeInteger(grid.ticksPerQuarter) && grid.ticksPerQuarter>0) return {
    origin:'saved_arrangement_grid',tempoMap:grid.tempoMap.map(item=>({atBeat:{n:item.tick,d:grid.ticksPerQuarter},bpm:item.bpm})),grooveMap:[]};
  return null;
}
function validateClock(clock) {
  if(!clock)return;
  if(clock.grooveMap.length)fail('source_timing_clock_unsupported','This source mapping can retain exact source frames, but this clock inversion does not yet support saved swing/groove. Keep that groove and choose a supported clock interpretation explicitly.');
  let prior=null;
  for(const item of clock.tempoMap){
    const at=R(item.atBeat);
    if(at.n<0n || prior&&cmp(at,prior)<=0 || !Number.isFinite(item.bpm)||item.bpm<10||item.bpm>600)fail('source_timing_clock_invalid','The saved tempo clock is not a bounded increasing timeline.');
    if(prior===null&&at.n!==0n)fail('source_timing_clock_invalid','The saved tempo clock must start at beat zero.');
    prior=at;
  }
}
function beatAtFrame(clock,frame,rate) {
  const seconds=R({n:frame,d:rate});let selected=clock.tempoMap[0];
  for(const item of clock.tempoMap){if(cmp(R(renderedSeconds(clock,item.atBeat)),seconds)>0)break;selected=item;}
  return add(R(selected.atBeat),mul(sub(seconds,R(renderedSeconds(clock,selected.atBeat))),div(R(selected.bpm),R(60))));
}
function readArtifact(result,name) {
  const entry=result.evidence.response.artifacts.find(item=>item.path===name);
  if(!entry)fail('source_timing_evidence_missing','The retained native timing artifact is missing. Reconcile saved evidence; do not rerun inference.');
  const bytes=Buffer.from(entry.base64,'base64');
  if(bytes.length!==entry.bytes||sha256Hex(bytes)!==entry.sha256)fail('source_timing_evidence_changed','Native timing artifact failed its saved identity.');
  return JSON.parse(bytes.toString('utf8'));
}
function verifiedResult(attempt,reference,record,source,songId) {
  const identity=attempt?.identity;
  if(attempt?.status!=='completed'||!attempt.result||!same(identity?.songId,songId)
    || !same(identity?.requestId,reference.provenance?.transcriptionRequestId)
    || identity.sourceSha256!==source.sha256 || Number(identity.selection?.startSample)!==source.startSample
    || Number(identity.selection?.endSample)!==source.endSample||identity.selection?.sampleRateHz!==source.sampleRateHz
    || identity.options?.providerIdentity?.protocol!==AUTHOR_TRANSCRIPTION_PROTOCOL)fail('source_timing_evidence_missing','An exact completed original-author transcription is required for this timing map. No new transcription is started.');
  const raw=attempt.rawResponse??attempt.result.evidence?.rawResponse;
  const parsed=parseAuthorTranscriptionResponse(raw,{identity:identity.options.providerIdentity,preparedInput:{receipt:identity.options.preparation}});
  if(parsed.rawAbc!==record.rawAbc || parsed.evidence.projectionReportSha256!==record.evidence?.projection?.reportSha256
    || parsed.evidence.projectionReportSha256!==hash(parsed.evidence.projectionReport))fail('source_timing_evidence_changed','The saved reference and complete transcription disagree on their source-note projection.');
  return parsed;
}

/** Pure source/notation/clock mapping. The model's acoustic estimates remain
 * estimates; only their recorded numbers, sample conversion and lineage are exact.
 * No source audio, owner tempo, original notation or canonical Song is changed. */
export function buildSourceTimingMap({songId,revision,reference,attempt,clipId=null,targetTempoBpm=null,sourceRelative=false,renderSampleRateHz=null}) {
  songId=requireUuid(songId,'songId');const record=exactReference(reference,songId),source=sourceSelection(reference);
  if(![source.startSample,source.endSample,source.sampleRateHz].every(Number.isSafeInteger)||source.startSample<0||source.endSample<=source.startSample||source.sampleRateHz<1)fail('source_timing_range_invalid','The recording needs exact decoded source bounds.');
  const result=verifiedResult(attempt,reference,record,source,songId),report=result.evidence.projectionReport;
  const notation=validateNativeYue2Abc(record.rawAbc);
  if(notation.status!=='validated')fail('source_timing_notation_unsupported',notation.reason);
  if(!report.perNote.length||report.perNote.length>4096)fail('source_timing_evidence_bound','This timing view supports 1–4096 retained note identities without dropping notes.');
  const arrangement=revision.document.arrangement,rate=sourceRelative?(renderSampleRateHz??source.sampleRateHz):arrangement?.renderSampleRateHz;
  if(renderSampleRateHz!==null&&(![44100,48000,88200,96000].includes(renderSampleRateHz)||!sourceRelative&&renderSampleRateHz!==rate))fail('source_timing_rate_invalid','The source clock must use the exact supported Song render rate.');
  if(!Number.isSafeInteger(rate))fail('source_timing_arrangement_required','Keep or place the source recording before binding its timing to the Song.');
  const anchors=(arrangement?.clips??[]).filter(clip=>same(clip.source.assetId,source.assetId)&&clip.source.sha256===source.sha256
    &&clip.source.sampleRateHz===source.sampleRateHz&&clip.source.startSample<=source.startSample&&clip.source.endSample>=source.endSample&&clip.playbackRate===1);
  if(clipId)clipId=requireUuid(clipId,'clipId');
  if(sourceRelative&&clipId)fail('source_timing_anchor_invalid','A source-relative preview cannot claim a saved placement.');
  const clip=sourceRelative?{id:null,source,timelineStartFrame:0}:clipId?anchors.find(item=>same(item.id,clipId)):anchors.length===1?anchors[0]:null;
  if(!clip)return {status:'anchor_choice_required',choices:anchors.map(item=>({clipId:item.id,timelineStartFrame:item.timelineStartFrame,renderSampleRateHz:rate})),
    message:anchors.length?'Choose the recording placement whose timing this interpretation should follow.':'No unchanged same-source clip covers this selection. Place its exact source range before mapping the Song clock.'};
  const anchorFrame=clip.timelineStartFrame+convertAbsoluteFrame(source.startSample,source.sampleRateHz,rate)-convertAbsoluteFrame(clip.source.startSample,source.sampleRateHz,rate);
  const savedClock=sourceRelative?null:canonicalClock(revision.document);validateClock(savedClock);
  const atTempo=savedClock?(()=>{let bpm=savedClock.tempoMap[0].bpm;for(const item of savedClock.tempoMap)if(renderedFrame(savedClock,item.atBeat,rate)<=anchorFrame)bpm=item.bpm;return bpm;})():null;
  if(targetTempoBpm===null)targetTempoBpm=atTempo;
  if(typeof targetTempoBpm!=='number'||!Number.isFinite(targetTempoBpm)||targetTempoBpm<30||targetTempoBpm>300)fail('source_timing_tempo_required','Choose the intended accompaniment tempo. It will not change the recording or saved Song tempo.');
  const targetClock={tempoMap:[{atBeat:{n:0,d:1},bpm:targetTempoBpm}],grooveMap:[]};
  const toFrame=absoluteSourceFrame=>clip.timelineStartFrame+convertAbsoluteFrame(absoluteSourceFrame,source.sampleRateHz,rate)-convertAbsoluteFrame(clip.source.startSample,source.sampleRateHz,rate);
  const frameAtTime=time=>source.startSample+round(mul(R(time),R(source.sampleRateHz)));
  const native=readArtifact(result,'native/events.json'),nodes=new Map();
  function node(quarter,time,origin){
    const at=R(quarter),frame=frameAtTime(time),key=`${at.n}/${at.d}`;
    if(frame<source.startSample||frame>source.endSample)return;
    const prior=nodes.get(key);
    if(prior&&prior.sourceFrame!==frame)fail('source_timing_native_conflict','Two retained timestamps disagree at the same native beat beyond source-sample rounding.');
    if(!prior)nodes.set(key,{nativeQuarter:S(at),sourceFrame:frame,timelineFrame:toFrame(frame),observations:[]});
    nodes.get(key).observations.push({seconds:S(R(time)),origin});
  }
  for(const [index,event]of native.events.entries())node({n:event.source_subbeat,d:4},event.time,`native-event:${index}`);
  for(const note of report.perNote)if(note.boundary==='within_selection')node(add(R(note.nativeOnsetQuarters),R(note.nativeDurationQuarters)),note.nativeEndSeconds,`${note.sourceId}:end`);
  const knots=[...nodes.values()].sort((a,b)=>cmp(R(a.nativeQuarter),R(b.nativeQuarter)));
  for(let i=1;i<knots.length;i++)if(knots[i].sourceFrame<=knots[i-1].sourceFrame)fail('source_timing_native_conflict','The retained native clock is not strictly increasing at decoded-sample resolution.');
  const alternatives=['source','half','double'].map(mode=>({mode,beatFactor:S(factor(mode)),nominalNotationBpm:N(mul(R(notation.initialBpm),factor(mode))),
    targetTempoBpm,tempoExactlyMatches:cmp(mul(R(notation.initialBpm),factor(mode)),R(targetTempoBpm))===0,maxOnsetDifferenceFrames:0,maxReleaseDifferenceFrames:0,notesDifferingAtFrameResolution:0}));
  const rows=report.perNote.map(note=>{
    const startFrame=frameAtTime(note.estimatedAudioOnsetSeconds),endFrame=frameAtTime(note.stockClippedEndSeconds);
    if(startFrame<source.startSample||endFrame>source.endSample||endFrame<=startFrame)fail('source_timing_note_range','A retained note has no usable exact selected-frame interval.');
    const timelineStartFrame=toFrame(startFrame),timelineEndFrame=toFrame(endFrame);
    const nativeStart=R(note.nativeOnsetQuarters),nativeEnd=add(nativeStart,R(note.nativeDurationQuarters));
    const metrical=Object.fromEntries(alternatives.map(option=>{
      const start=mul(nativeStart,factor(option.mode)),end=mul(nativeEnd,factor(option.mode));
      const predictedStart=anchorFrame+renderedFrame(targetClock,S(start),rate),predictedEnd=anchorFrame+renderedFrame(targetClock,S(end),rate);
      const onsetDifferenceFrames=timelineStartFrame-predictedStart,releaseDifferenceFrames=timelineEndFrame-predictedEnd;
      option.maxOnsetDifferenceFrames=Math.max(option.maxOnsetDifferenceFrames,Math.abs(onsetDifferenceFrames));
      option.maxReleaseDifferenceFrames=Math.max(option.maxReleaseDifferenceFrames,Math.abs(releaseDifferenceFrames));
      if(onsetDifferenceFrames||releaseDifferenceFrames)option.notesDifferingAtFrameResolution++;
      return [option.mode,{startBeat:S(start),endBeat:S(end),onsetDifferenceFrames,releaseDifferenceFrames}];
    }));
    return {sourceNoteId:note.sourceId,pitch:note.pitch,nativeVoice:note.nativeVoice,
      native:{startQuarter:S(nativeStart),durationQuarters:S(R(note.nativeDurationQuarters)),estimatedOnsetSeconds:S(R(note.estimatedAudioOnsetSeconds)),predictedEndSeconds:S(R(note.nativeEndSeconds)),boundary:note.boundary},
      notation:{startQuarter:S(R(note.expectedAbcOnsetQuarters)),durationQuarters:S(R(note.expectedAbcDurationQuarters)),paddingBeforeQuarters:S(sub(R(note.expectedAbcOnsetQuarters),nativeStart))},
      sourceFrames:{start:startFrame,end:endFrame},timeline:{startFrame:timelineStartFrame,endFrame:timelineEndFrame,
        canonicalStartBeat:savedClock?S(beatAtFrame(savedClock,timelineStartFrame,rate)):null,canonicalEndBeat:savedClock?S(beatAtFrame(savedClock,timelineEndFrame,rate)):null},metrical};
  });
  let accumulated=R(0);
  const padding=[...(report.notationPadding??[])].sort((a,b)=>cmp(R(a.atNativeQuarter),R(b.atNativeQuarter))).map(item=>{
    const start=add(R(item.atNativeQuarter),accumulated),end=add(start,R(item.quarters));accumulated=add(accumulated,R(item.quarters));
    return {...clone(item),notationStartQuarter:S(start),notationEndQuarter:S(end),sourceAudioDurationFrames:0,meaning:'serializer_only_not_a_source_audio_interval'};
  });
  for(const option of alternatives){option.frameScheduleEquivalent=option.notesDifferingAtFrameResolution===0;
    option.notationExtentDifferenceFrames=renderedFrame(targetClock,S(mul(R(notation.durationBeats),factor(option.mode))),rate)-(toFrame(source.endSample)-anchorFrame);
    option.nativeConditioningReady=option.mode==='source'&&option.tempoExactlyMatches&&option.frameScheduleEquivalent&&padding.length===0&&option.notationExtentDifferenceFrames===0;
    option.nextStep=option.nativeConditioningReady?'The unchanged native notation matches these retained source-frame coordinates. Generated adherence still requires audition.':option.tempoExactlyMatches&&option.frameScheduleEquivalent
      ?'The retained timestamps fit this grid at source-frame resolution; a lossless native score projection with explicit padding handling is still required.'
      :'Follow the source timing, or deliberately adapt newly authored music to the requested tempo; this metrical label does not time-stretch either recording.';}
  const map={schemaVersion:1,version:SOURCE_TIMING_MAP_VERSION,songId,referenceId:reference.id,referenceContentHash:reference.contentHash,
    transcriptionRequestId:attempt.identity.requestId,transcriptionRecordHash:record.recordHash,transcriptionExtractionHash:record.extractionHash,transcriptionSelectionHash:record.selectionHash,sourceAbcSha256:record.rawAbcSha256,
    projectionReportSha256:result.evidence.projectionReportSha256,source,baseRevisionId:revision.id,
    anchor:{...(sourceRelative?{kind:'source_selection'}:{}),clipId:clip.id,clipSha256:sourceRelative?null:hash(clip),selectedTimelineStartFrame:anchorFrame,renderSampleRateHz:rate},
    canonicalClock:savedClock,canonicalClockSha256:hash(savedClock),requestedTempoBpm:targetTempoBpm,savedTempoAtAnchor:atTempo,
    targetTempoChangesSavedClock:atTempo!==null&&atTempo!==targetTempoBpm,notationTempoBpm:notation.initialBpm,
    padding,notes:rows,nativeClock:knots,alternatives,
    capability:{sourceFollowingFrameSchedule:true,modelTimingMusicallyVerified:false,nativeConditioningReady:alternatives.some(option=>option.nativeConditioningReady),
      exactFrameConversion:true,rounding:'native estimates rounded once to absolute source frames; convert absolute endpoints once to render frames',
      audioModified:false,notationModified:false,canonicalSongModified:false,automaticInferenceReplay:false,
      deterministicPerformer:'Existing sfizz part commands accept authored frame schedules; a qualified selected profile and canonical part admission remain required. This map does not invent accompaniment notes or choose a sample bank.'}};
  if(Buffer.byteLength(stableJson(map),'utf8')>2*1024*1024)fail('source_timing_evidence_bound','The complete timing map exceeds the 2 MiB review bound. No note evidence was dropped.');
  return {status:'mapped',map,mapSha256:hash(map)};
}

/** Lower explicitly authored musical positions through the retained source clock.
 * It does not copy melody into drums, invent a groove, invoke a performer or
 * accept an unbound raw schedule as a saved canonical part. */
export function lowerSourceFollowingEvents({map,mapSha256,mode='source',timingBasis='follow_source',events}) {
  if(map?.version!==SOURCE_TIMING_MAP_VERSION||hash(map)!==mapSha256||!factor(mode)||!['follow_source','fit_requested_tempo'].includes(timingBasis))fail('source_timing_map_changed','Use the exact retained source timing map and an explicit interpretation.');
  if(!Array.isArray(events)||!events.length||events.length>4096)fail('source_timing_events_invalid','Supply a bounded independently authored part event list.');
  const knots=map.nativeClock,source=map.source,anchor=map.anchor;
  const atFrame=beat=>{
    const native=div(R(beat),factor(mode));
    if(cmp(native,R(knots[0].nativeQuarter))<0||cmp(native,R(knots.at(-1).nativeQuarter))>0)fail('source_timing_outside_evidence','The authored event lies beyond the retained native clock. No timing is extrapolated.');
    let left=knots[0],right=left;
    for(const knot of knots){if(cmp(R(knot.nativeQuarter),native)<=0)left=knot;if(cmp(R(knot.nativeQuarter),native)>=0){right=knot;break;}}
    const coordinate=cmp(R(left.nativeQuarter),R(right.nativeQuarter))===0?R(left.sourceFrame)
      :add(R(left.sourceFrame),mul(div(sub(native,R(left.nativeQuarter)),sub(R(right.nativeQuarter),R(left.nativeQuarter))),R(right.sourceFrame-left.sourceFrame)));
    const sourceFrame=round(coordinate);
    const sourceFollowingFrame=anchor.selectedTimelineStartFrame+convertAbsoluteFrame(sourceFrame,source.sampleRateHz,anchor.renderSampleRateHz)-convertAbsoluteFrame(source.startSample,source.sampleRateHz,anchor.renderSampleRateHz);
    const timelineFrame=timingBasis==='follow_source'?sourceFollowingFrame:anchor.selectedTimelineStartFrame+renderedFrame({tempoMap:[{atBeat:{n:0,d:1},bpm:map.requestedTempoBpm}],grooveMap:[]},S(R(beat)),anchor.renderSampleRateHz);
    return {sourceFrame,timelineFrame,sourceFollowingFrame,fitDifferenceFrames:timelineFrame-sourceFollowingFrame,interpolated:cmp(R(left.nativeQuarter),native)!==0&&cmp(R(right.nativeQuarter),native)!==0,
      bracket:{leftNativeQuarter:left.nativeQuarter,rightNativeQuarter:right.nativeQuarter}};
  };
  const ids=new Set();
  const lowered=events.map(event=>{
    if(typeof event.id!=='string'||!event.id||event.id.length>192||ids.has(event.id))fail('source_timing_events_invalid','Authored events need unique stable identities.');ids.add(event.id);
    const start=R(event.startBeat),duration=R(event.durationBeats);
    if(start.n<0n||duration.n<=0n)fail('source_timing_events_invalid','Authored events need positive durations and nonnegative source-relative positions.');
    const onset=atFrame(start),release=atFrame(add(start,duration));
    if(release.timelineFrame<=onset.timelineFrame)fail('source_timing_events_invalid','An authored event collapses at render-frame resolution.');
    return {event:clone(event),startFrame:onset.timelineFrame,endFrame:release.timelineFrame,timingEvidence:{onset,release,mapSha256,mode,timingBasis}};
  });
  return {schemaVersion:1,mapSha256,mode,timingBasis,sampleRateHz:anchor.renderSampleRateHz,events:lowered,scheduleSha256:hash(lowered),
    executionStarted:false,canonicalPartAdmitted:false,sourceRecordingUnchanged:true,modelTimingMusicallyVerified:false};
}

export const sourceTimingClockSha256 = document => hash(canonicalClock(document));
