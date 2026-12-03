import { AUTHOR_MULTIWINDOW_PROTOCOL, AUTHOR_MULTIWINDOW_MAX_SECONDS, WHOLE_SOURCE_TRANSCRIPTION_POLICY } from './audio-transcription-policy.mjs';
import { createHash } from 'node:crypto';
import { parseMusicReferenceAbc } from './music-reference-abc.mjs';
import { stableJson } from './domain.mjs';

export const AUTHOR_TRANSCRIPTION_PROTOCOL = 'service-road-sheetsage2-author-v1';
export const AUTHOR_TRANSCRIPTION_MODEL = Object.freeze({
  repository: 'm-a-p/SheetSage2', revision: '398b22834dac7dd05e09b9c4e40a39fc479ec502',
  sha256: 'b235f68091a5f5b644000f2b5acb57d1e70432aca2b34ab1b9cf27236e1f4274',
  parentRepository: 'm-a-p/MERT-v2-FullSong', parentRevision: 'd8ba1c745e733b3908ce6ad16ebeb17ac7600a42'
});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw Object.assign(new Error(message), { code: 'TRANSCRIPTION_AUTHOR_RESPONSE_INVALID' }); };
const utf8 = bytes => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (error) { if (error?.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') fail('Retained response is not valid UTF-8.'); throw error; }
};
const parseJson = text => {
  try { return JSON.parse(text); }
  catch (error) { if (error instanceof SyntaxError) fail('Retained response contains malformed JSON.'); throw error; }
};
const gcd = (a, b) => b ? gcd(b, a % b) : a;
function rational(value) {
  if (typeof value !== 'string' || !/^\d{1,16}(?:\/[1-9]\d{0,15})?$/.test(value)) fail('Invalid exact note-coordinate evidence.');
  const [n, d = '1'] = value.split('/'), a = BigInt(n), b = BigInt(d), g = gcd(a, b);
  return `${a / g}/${b / g}`;
}
const coordinate = value => rational(`${value.numerator}/${value.denominator}`);
function sum(a,b) { const [an,ad]=rational(a).split('/').map(BigInt),[bn,bd]=rational(b).split('/').map(BigInt),n=an*bd+bn*ad,d=ad*bd,g=gcd(n,d);return rational(`${n/g}/${d/g}`); }
function compare(a,b) {const [an,ad]=rational(a).split('/').map(BigInt),[bn,bd]=rational(b).split('/').map(BigInt);return an*bd<bn*ad?-1:an*bd>bn*ad?1:0;}
function finite(value, depth = 0) {
  if (depth > 64) fail('Author response exceeds nesting bound.');
  if (typeof value === 'number' && !Number.isFinite(value)) fail('Non-finite author evidence.');
  if (value && typeof value === 'object') for (const child of Object.values(value)) finite(child, depth + 1);
}
function artifacts(values, maxBytes) {
  if (!Array.isArray(values) || values.length > 256) fail('Bounded artifact manifest required.');
  const saved = new Map(); let total = 0;
  for (const entry of values) {
    if (!entry || typeof entry.path !== 'string' || !/^(native|derived|reports)\/[A-Za-z0-9_.\/-]+$/.test(entry.path) || entry.path.split('/').some(p => !p || p === '.' || p === '..') || saved.has(entry.path)) fail('Duplicate or unsafe author artifact path.');
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > maxBytes || typeof entry.base64 !== 'string' || entry.base64.length > Math.ceil(maxBytes / 3) * 4) fail('Author artifact exceeds byte bound.');
    const bytes = Buffer.from(entry.base64, 'base64'); total += bytes.length;
    if (total > maxBytes || bytes.length !== entry.bytes || bytes.toString('base64') !== entry.base64 || sha(bytes) !== entry.sha256) fail('Author artifact hash, size or encoding mismatch.');
    saved.set(entry.path, bytes);
  }
  return saved;
}
function nativeEvidence(retained, result, duration) {
  const read = path => { if (!retained.has(path)) fail(`Completed author inference omitted retained ${path}.`); const value=parseJson(utf8(retained.get(path))); finite(value); return value; };
  const timed=read('native/events.json'), windows=read('native/tokens.json'), summary=read('native/result.json');
  if (!Array.isArray(timed.events) || timed.events.length>16384 || !Array.isArray(windows) || windows.length!==1) fail('Malformed native event/window evidence.');
  const window=windows[0];
  if (window.window_index!==0 || window.start!==0 || window.end!==duration || window.accept_start!==0 || window.accept_end!==duration || window.prefix_tokens!==0 || !Array.isArray(window.tokens) || window.tokens.length<1 || window.tokens.length>5121 || window.tokens.some(t=>!Number.isSafeInteger(t)||t<0||t>65535)) fail('Native token window changed its extent or decoder bounds.');
  const notes=new Map();
  timed.events.forEach((event,eventIndex)=>{
    if (!event || !event.values || typeof event.values!=='object' || Array.isArray(event.values) || !Number.isFinite(event.time) || event.time<0 || event.time>=duration || event.window_index!==0 || event.window_start!==0 || event.global_subbeat!==event.source_subbeat || !Number.isSafeInteger(event.source_subbeat) || event.source_subbeat<0) fail('Malformed selected native event.');
    const melody=event.values.melody??[];
    if (!Array.isArray(melody)) fail('Malformed selected native melody.');
    melody.forEach((note,noteIndex)=>{
      if (!Number.isInteger(note.pitch)||note.pitch<0||note.pitch>127||![0,1].includes(note.track)||!Number.isSafeInteger(note.duration_steps)||note.duration_steps<1||!Number.isFinite(note.end_time)||note.end_time<=event.time||note.end_time>duration) fail('Malformed selected native note.');
      notes.set(`${eventIndex}:${noteIndex}`,{event,note});
    });
  });
  const counts=[...notes.values()].reduce((out,{note})=>{out[note.track]++;return out;},[0,0]);
  const summaryWindow=summary.windows?.[0];
  if (summary.duration_seconds!==duration || summary.dtype!=='fp32' || summary.preset!=='default' || summary.window_seconds!==300 || !Array.isArray(summary.windows) || summary.windows.length!==1 || summary.events!==timed.events.length || summary.melody_notes!==notes.size || summary.vocal_notes!==counts[0] || summary.instrumental_notes!==counts[1] || window.accepted_events!==timed.events.length || summaryWindow.accepted_events!==timed.events.length || summaryWindow.tokens!==window.tokens.length || summaryWindow.events!==window.events || !Number.isSafeInteger(window.events) || window.events<timed.events.length) fail('Native result, selected events and token metadata disagree.');
  if (!Object.hasOwn(summary,'abc_error') || (summary.abc_error!==null&&typeof summary.abc_error!=='string') || summary.abc_error!==result.notation.originalError) fail('Original ABC failure was changed or dropped.');
  if (result.inference.tokenSaturated!==(window.tokens.length>=5120)) fail('Token-limit outcome contradicts retained decoder tokens.');
  if (retained.has('reports/loss-report.json') && stableJson(read('reports/loss-report.json'))!==stableJson(result.lossReport)) fail('Envelope projection report differs from its retained original.');
  return {notes,window};
}

/** Validate retained native lineage, not a second transcription/stitch algorithm. */
function multiwindowNativeEvidence(retained,result,duration) {
  const read=path=>{if(!retained.has(path))fail(`Completed whole-source inference omitted ${path}.`);const value=parseJson(utf8(retained.get(path)));finite(value);return value;};
  const timed=read('native/events.json'),windows=read('native/tokens.json'),summary=read('native/result.json'),checkpoint=read('native/multiwindow-checkpoint.json');
  if(!Array.isArray(timed.events)||timed.events.length>16384||!Array.isArray(windows)||!windows.length||windows.length>8)fail('Bounded complete native windows and events required.');
  if(checkpoint.schemaVersion!==1||checkpoint.sourcePreparationPolicy!==WHOLE_SOURCE_TRANSCRIPTION_POLICY||checkpoint.inferenceComplete!==true||checkpoint.windowSeconds!==300||checkpoint.overlapSeconds!==200||checkpoint.lookaheadSeconds!==100||stableJson(checkpoint.preparedWav)!==stableJson(result.preparedWav)||!Array.isArray(checkpoint.plan)||checkpoint.plan.length!==windows.length)fail('Whole-source input coverage checkpoint is missing or changed.');
  const same=(a,b)=>stableJson(a)===stableJson(b),tokenList=list=>Array.isArray(list)&&list.length<=5121&&list.every(t=>Number.isSafeInteger(t)&&t>=0&&t<=65535);
  const accepted=[];
  windows.forEach((window,index)=>{
    const previous=windows[index-1],last=index===windows.length-1,plan=checkpoint.plan[index];
    const expectedStart=index?Math.min(previous.start+100,duration-300):0;
    if(window.window_index!==index||window.start!==expectedStart||window.end!==Math.min(duration,window.start+300)||window.accept_start!==(previous?.accept_end??0)||window.accept_end!==(last?duration:window.start+200)||window.prefix_end!==window.accept_start||window.generation_stop!==(last?null:200)||window.accept_start>=window.accept_end||window.accept_end>window.end||last!==(window.start+300>=duration-1e-6))fail('Native windows do not cover the complete selected range using the pinned overlap plan.');
    for(const field of ['start','end','accept_start','accept_end','prefix_end','generation_stop'])if(plan?.[field]!==window[field])fail('Native plan and retained decoder window differ.');
    if(!tokenList(window.tokens)||!window.tokens.length||!(window.prefix_token_ids===null||tokenList(window.prefix_token_ids))||window.prefix_tokens!==(window.prefix_token_ids?.length??0)||window.prefix_tokens>=4992||!Number.isSafeInteger(window.global_subbeat_base)||window.global_subbeat_base<0||(index===0&&(window.prefix_tokens!==0||window.global_subbeat_base!==0)))fail('Native overlap prefix or global offset is invalid.');
    if(window.prefix_token_ids&&!same(window.tokens.slice(0,window.prefix_tokens),window.prefix_token_ids))fail('Generated tokens do not retain their exact overlap prefix.');
    if(!window.raw_decoded||!Array.isArray(window.raw_decoded.events)||window.raw_decoded.events.length!==window.events||!Number.isSafeInteger(window.events)||window.events>16384||!Array.isArray(window.accepted_event_data)||window.accepted_events!==window.accepted_event_data.length||window.accepted_events>window.events)fail('Native raw decode or accepted event checkpoint is incomplete.');
    accepted.push(...window.accepted_event_data);
    const original=summary.windows?.[index];
    if(!original||original.window_index!==index||original.tokens!==window.tokens.length||original.events!==window.events||original.accepted_events!==window.accepted_events||original.prefix_tokens!==window.prefix_tokens)fail('Native summary differs from complete retained window evidence.');
    for(const field of ['start','end','accept_start','accept_end','prefix_end','generation_stop'])if(original[field]!==window[field])fail('Native summary changed a window boundary.');
  });
  accepted.sort((a,b)=>a.time-b.time||a.global_subbeat-b.global_subbeat);
  if(!same(accepted,timed.events))fail('Global native timeline differs from its ordered accepted-window events.');
  const notes=new Map();
  timed.events.forEach((event,eventIndex)=>{
    const window=windows[event?.window_index];
    if(!event||!window||!event.values||typeof event.values!=='object'||Array.isArray(event.values)||!Number.isFinite(event.time)||event.time<0||event.time>=duration||event.window_start!==window.start||!Number.isSafeInteger(event.source_subbeat)||event.source_subbeat<0||event.global_subbeat!==window.global_subbeat_base+event.source_subbeat||event.time<window.accept_start-1e-4||event.time>=window.accept_end-1e-4)fail('Selected native event is outside its original acceptance interval.');
    const raw=window.raw_decoded.events.filter(row=>row.subbeat===event.source_subbeat);
    if(raw.length!==1)fail('Selected native event lacks unambiguous raw-window lineage.');
    const melody=event.values.melody??[],rawMelody=raw[0].values?.melody??[];
    if(!Array.isArray(melody)||!Array.isArray(rawMelody)||melody.length!==rawMelody.length)fail('Selected melody differs from its raw decode.');
    melody.forEach((note,noteIndex)=>{
      if(!Number.isInteger(note.pitch)||note.pitch<0||note.pitch>127||![0,1].includes(note.track)||!Number.isSafeInteger(note.duration_steps)||note.duration_steps<1||!Number.isFinite(note.end_time)||note.end_time<=event.time||note.end_time>duration||note.pitch!==rawMelody[noteIndex].pitch||note.track!==rawMelody[noteIndex].track||note.duration_steps!==rawMelody[noteIndex].duration_steps)fail('Native overlap stitch changed a selected note identity.');
      notes.set(`${eventIndex}:${noteIndex}`,{event,note,window});
    });
  });
  const counts=[...notes.values()].reduce((out,{note})=>{out[note.track]++;return out;},[0,0]);
  if(summary.duration_seconds!==duration||summary.dtype!=='fp32'||summary.preset!=='default'||summary.window_seconds!==300||summary.overlap_seconds!==200||summary.lookahead_seconds!==100||summary.windows?.length!==windows.length||summary.events!==timed.events.length||summary.melody_notes!==notes.size||summary.vocal_notes!==counts[0]||summary.instrumental_notes!==counts[1]||summary.abc_error!==result.notation.originalError)fail('Native whole-source summary and selected events disagree.');
  if(retained.has('native/original/result.json')){
    if(!retained.get('native/original/result.json').equals(retained.get('native/result.json'))||summary.adapterGeneratedFailureSummary===true||checkpoint.exportCompleted!==true)fail('Original native result was modified.');
    const originals=read('native/original/tokens.json');
    if(!Array.isArray(originals)||originals.length!==windows.length)fail('Original native token windows are missing.');
    originals.forEach((row,index)=>{for(const [key,value] of Object.entries(row))if(!same(value,windows[index][key]))fail('Original native tokens or window metadata changed.');});
    if(!same(read('native/original/events.json'),timed))fail('Original native event export changed.');
  } else {
    const failure=read('native/export-failure.json'),provenance=read('native/failure-summary-provenance.json');
    if(summary.adapterGeneratedFailureSummary!==true||summary.inference_complete!==true||checkpoint.exportCompleted!==false||failure.inferenceComplete!==true||failure.inferenceRepeated!==false||failure.originalOutputDirectory!=='native/original'||provenance.originalResultEmitted!==false||provenance.inferenceComplete!==true||provenance.summary!=='native/result.json'||!same(provenance.exporterError,failure.error)||summary.abc_error!==failure.error?.message)fail('Exporter failure is not truthful retained completed-inference evidence.');
  }
  if(result.inference.tokenSaturated!==windows.some(window=>window.tokens.length>=5120))fail('Whole-source decoder saturation contradicts raw tokens.');
  if(retained.has('reports/loss-report.json')&&!same(read('reports/loss-report.json'),result.lossReport))fail('Envelope projection report differs from its retained original.');
  return {notes,windows,decoderWarnings:windows.some(window=>window.decode_warning!=null)};
}

/** Parse a retained, complete response. Known inference/notation failure is a saved
 * result, not a reason to retry inference. Recorded-fixture envelopes never qualify
 * as actual provider responses. No source selection or original bytes are changed.
 */
export function parseAuthorTranscriptionResponse(raw, { identity, preparedInput, maxArtifactBytes = 12 * 1024 ** 2 } = {}) {
  if (!raw.complete || raw.status < 200 || raw.status >= 300) fail('Author response is not a complete successful HTTP transport.');
  const bytes = Buffer.from(raw.bodyBase64, 'base64');
  if (bytes.length !== raw.bytes || sha(bytes) !== raw.bodySha256) fail('Retained author response integrity mismatch.');
  const result = parseJson(utf8(bytes)); finite(result);
  const wholeSource=identity?.protocol===AUTHOR_MULTIWINDOW_PROTOCOL;
  const protocol=wholeSource?AUTHOR_MULTIWINDOW_PROTOCOL:AUTHOR_TRANSCRIPTION_PROTOCOL;
  if (result?.protocol !== protocol || result.schemaVersion !== 1 || identity?.protocol !== protocol) fail('Wrong author protocol.');
  if(wholeSource&&preparedInput?.receipt?.sourcePreparationPolicy!==WHOLE_SOURCE_TRANSCRIPTION_POLICY)fail('Whole-source response requires exact opt-in preparation evidence.');
  if(wholeSource&&result.inference?.outcome==='complete'&&(result.limits?.scope!=='native-overlapping-full-selection'||result.limits.productLimit!==false||result.limits.maximumSeconds!==AUTHOR_MULTIWINDOW_MAX_SECONDS||result.limits.maximumSamples!==AUTHOR_MULTIWINDOW_MAX_SECONDS*24000))fail('Whole-source response lost its native-window versus transport-capacity distinction.');
  const configured = identity.configured;
  for (const [field, expected] of Object.entries(AUTHOR_TRANSCRIPTION_MODEL)) if (result.model?.[field] !== expected) fail(`Wrong pinned author model ${field}.`);
  if (result.model.codeRevision !== AUTHOR_TRANSCRIPTION_MODEL.revision || result.model.dtype !== 'fp32' || configured?.modelRepository !== result.model.repository || configured.modelRevision !== result.model.revision || configured.modelSha256 !== result.model.sha256) fail('Author code, precision or configured identity mismatch.');
  const actual = result.preparedWav, expected = preparedInput?.receipt?.prepared;
  if (!actual || !expected) fail('Missing prepared input identity.');
  for (const field of ['sha256', 'bytes', 'sampleCount', 'sampleRateHz', 'channels', 'format']) if (actual[field] !== expected[field]) fail(`Author prepared-input ${field} mismatch.`);
  if (actual.sampleRateHz !== 24000 || actual.channels !== 1 || actual.format !== 'wav-pcm-s16le' || !/^[1-9]\d{0,7}$/.test(actual.sampleCount)) fail('Unsupported prepared input.');
  const duration = Number(actual.sampleCount) / 24000;
  if (duration > (wholeSource?AUTHOR_MULTIWINDOW_MAX_SECONDS:300) || actual.durationSeconds !== duration || JSON.stringify(actual.selectionSeconds) !== JSON.stringify([0, duration])) fail('Author response changed the exact selected input extent.');
  if (!['complete', 'failed'].includes(result.inference?.outcome) || result.inference.mode !== 'author' || result.inference.inputBinding !== 'exact-prepared-wav' || result.inference.inferencePerformed === false || Object.hasOwn(result.inference, 'recordedSourceSha256') || typeof result.inference.tokenSaturated !== 'boolean') fail('Author inference outcome is missing or is a recorded fixture.');
  if (!['native', 'derived', 'failed'].includes(result.notation?.status) || (result.notation.originalAbc !== null && typeof result.notation.originalAbc !== 'string') || (result.notation.candidateAbc !== null && typeof result.notation.candidateAbc !== 'string')) fail('Invalid notation outcome.');
  if (!result.lossReport || typeof result.lossReport !== 'object' || Array.isArray(result.lossReport) || !Array.isArray(result.lossReport.losses) || result.lossReport.losses.length > 16384) fail('Bounded projection/loss report required.');
  if (result.lossReport.losses.some(loss=>!loss||typeof loss.code!=='string'||!loss.code||loss.code.length>256||typeof loss.message!=='string'||!loss.message||loss.message.length>4000)) fail('Loss records require bounded explicit codes and messages.');
  if (result.qualification?.productionQualified!==false || result.qualification.ownerAccepted!==false || typeof result.qualification.originalPassed!=='boolean') fail('Private qualification cannot claim production or owner acceptance.');
  if (JSON.stringify(result.lossReport.sourceSelectionSeconds) !== JSON.stringify([0, duration])) fail('Projection report changed the source selection.');
  if (!(result.lossReport.projectionExtentSeconds===null && result.notation.candidateAbc===null) && (!Number.isFinite(result.lossReport.projectionExtentSeconds) || result.lossReport.projectionExtentSeconds < 0)) fail('Invalid symbolic projection extent.');
  rational(result.lossReport.notationLeadingQuarterNotes);
  const retained = artifacts(result.artifacts, maxArtifactBytes);
  const native=result.inference.outcome==='complete'?(wholeSource?multiwindowNativeEvidence(retained,result,duration):nativeEvidence(retained,result,duration)):null;
  if (result.notation.originalAbc !== null && (!retained.has('native/score.abc') || utf8(retained.get('native/score.abc')) !== result.notation.originalAbc)) fail('Original ABC contradicts its retained artifact.');
  const candidate = result.notation.candidateAbc;
  if ((result.notation.status === 'failed' || result.inference.outcome === 'failed') && candidate !== null) fail('Failed inference/notation cannot include a usable score.');
  if (result.notation.status !== 'failed' && (typeof candidate !== 'string' || !candidate.trim())) fail('Successful notation needs nonempty exact ABC.');
  if (result.notation.status === 'native' && (candidate !== result.notation.originalAbc || result.notation.originalError!==null)) fail('Native notation contradicts original ABC or its failure.');
  let parsed = null, selectedNoteCount = 0, importFailure = null;
  if (candidate !== null) {
    const scorePath = `${result.notation.status}/score.abc`;
    if (!retained.has(scorePath) || utf8(retained.get(scorePath)) !== candidate) fail('Candidate ABC contradicts its retained artifact.');
    const mapping = result.lossReport?.perNote;
    if (!Array.isArray(mapping) || mapping.length > 16384 || result.lossReport.noteMappingVerified !== true || mapping.length !== result.lossReport.sourceSelectedNotes || mapping.length !== result.lossReport.projectedSoundingNotes) fail('Verified per-note projection evidence is required.');
    if (mapping.length!==native.notes.size) fail('Projection note count differs from the selected native notes.');
    const padding=result.lossReport.notationPadding??[];
    if (!Array.isArray(padding)||padding.length>16384) fail('Invalid notation padding evidence.');
    for(const item of padding){if(!item||!['leading','trailing'].includes(item.side)||!Number.isSafeInteger(item.gridIndex)||item.gridIndex<0||!Number.isSafeInteger(item.measure)||item.measure<0||rational(item.quarters)==='0/1')fail('Invalid notation padding entry.');rational(item.atNativeQuarter);}
    const leading=padding.filter(p=>p.side==='leading'&&p.gridIndex===0).reduce((n,p)=>sum(n,p.quarters),'0');
    if(rational(result.lossReport.notationLeadingQuarterNotes)!==rational(leading))fail('Leading notation padding does not match retained padding evidence.');
    const ids = new Set(),selectedIds=new Set();
    const wanted = mapping.map(note => {
      if (typeof note.sourceId !== 'string' || !note.sourceId || ids.has(note.sourceId) || !Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127 || !['Vocal', 'Ins'].includes(note.nativeVoice)) fail('Invalid or duplicate note identity.');
      ids.add(note.sourceId);
      const selectedId=`${note.eventIndex}:${note.noteIndex}`,source=native.notes.get(selectedId);
      const sourceWindow=wholeSource?source?.window:native.window,windowIndex=wholeSource?source?.event.window_index:0;
      if (!Number.isSafeInteger(note.eventIndex)||!Number.isSafeInteger(note.noteIndex)||!source||selectedIds.has(selectedId)||!Number.isSafeInteger(note.rawEventIndex)||note.rawEventIndex<0||note.rawEventIndex>=sourceWindow?.events||note.sourceId!==`window-${windowIndex}/event-${note.eventIndex}/note-${note.noteIndex}`) fail('Projection note has no unique retained native event identity.');
      selectedIds.add(selectedId);
      if(wholeSource&&(note.windowIndex!==windowIndex||note.globalSubbeat!==source.event.global_subbeat||sourceWindow.raw_decoded.events[note.rawEventIndex]?.subbeat!==note.sourceSubbeat))fail('Projected note lost its original raw-window/global lineage.');
      if (note.pitch!==source.note.pitch||note.track!==source.note.track||note.nativeVoice!==(source.note.track===0?'Vocal':'Ins')||note.sourceSubbeat!==source.event.source_subbeat||note.durationSteps!==source.note.duration_steps||note.estimatedAudioOnsetSeconds!==source.event.time||note.stockClippedEndSeconds!==source.note.end_time||note.noteGridMatched!==true) fail('Projection note changed retained native pitch, timing, duration or voice evidence.');
      if (!Number.isFinite(note.nativeEndSeconds)||note.nativeEndSeconds>=(wholeSource?sourceWindow.start+300:300)||note.nativeEndSeconds<=source.event.time||JSON.stringify(note.audibleOverlapSeconds)!==JSON.stringify([source.event.time,Math.min(duration,note.nativeEndSeconds)])||note.boundary!==(note.nativeEndSeconds>duration?'right_censored':'within_selection')) fail('Projection boundary evidence contradicts its selected audio extent.');
      const nativeOnset=rational(`${wholeSource?note.globalSubbeat:note.sourceSubbeat}/4`),nativeDuration=rational(`${note.durationSteps}/4`);
      if(rational(note.nativeOnsetQuarters)!==nativeOnset||rational(note.nativeDurationQuarters)!==nativeDuration)fail('Native quarter positions differ from retained model subbeats.');
      if(padding.some(p=>compare(p.atNativeQuarter,nativeOnset)>0&&compare(p.atNativeQuarter,sum(nativeOnset,nativeDuration))<0))fail('Notation padding interrupts a retained native note.');
      const offset=padding.filter(p=>compare(p.atNativeQuarter,nativeOnset)<=0).reduce((n,p)=>sum(n,p.quarters),'0');
      const noteDuration = rational(note.expectedAbcDurationQuarters);
      if (noteDuration === '0/1'||noteDuration!==nativeDuration||rational(note.expectedAbcOnsetQuarters)!==sum(nativeOnset,offset)) fail('Projected ABC timing contradicts native durations or explicit notation padding.');
      return `${note.nativeVoice}:${note.pitch}:${rational(note.expectedAbcOnsetQuarters)}:${noteDuration}`;
    }).sort();
    if(result.lossReport.projectionExtentSeconds!==Math.max(duration,...mapping.map(n=>n.nativeEndSeconds)))fail('Symbolic horizon contradicts retained source and note extents.');
    const censored=mapping.filter(n=>n.boundary==='right_censored'),censorLosses=result.lossReport.losses.filter(l=>l.code==='right_censored_terminal_note');
    if(censored.length!==censorLosses.length||censored.some(n=>censorLosses.filter(l=>l.sourceId===n.sourceId&&l.audibleEndSeconds===duration&&l.symbolicEndSeconds===n.nativeEndSeconds).length!==1))fail('Censored native notes require matching explicit source-boundary losses.');
    try { parsed = parseMusicReferenceAbc(Buffer.from(candidate)); }
    catch(error) { importFailure={code:'application_abc_import_unsupported',message:String(error.message).slice(0,2000)}; }
    if(parsed){
      const observed = parsed.tracks.flatMap(track => track.events.flatMap(event => {
        const pitches = event.kind === 'note' ? [event.midi] : event.kind === 'chord_notes' ? event.midiPitches : [];
        return pitches.map(pitch => `${track.id}:${pitch}:${coordinate(event.startQuarterNotes)}:${coordinate(event.durationQuarterNotes)}`);
      })).sort();
      if (JSON.stringify(wanted) !== JSON.stringify(observed)) fail('ABC does not preserve the declared selected note identities, pitches or exact timing.');
    }
    selectedNoteCount = wanted.length;
  }
  if(result.qualification.originalPassed && (result.notation.status!=='native'||result.inference.outcome!=='complete'||!selectedNoteCount||result.inference.tokenSaturated))fail('Original qualification pass contradicts the retained outcome.');
  const usable = parsed !== null && selectedNoteCount > 0 && result.inference.outcome === 'complete' && (!wholeSource || (!result.inference.tokenSaturated && !native.decoderWarnings)); 
  const warnings = [...(preparedInput.receipt.losses || []), 'human_review_required', 'confidence_not_calibrated', 'coverage_not_verified'];
  if (result.inference.outcome === 'failed') warnings.push('inference_failed_evidence_retained');
  if (result.notation.status === 'failed') warnings.push('notation_unavailable_evidence_retained');
  if (result.notation.status === 'derived') warnings.push('derived_symbolic_projection_requires_review');
  if (result.inference.tokenSaturated) warnings.push('possible_token_truncation');
  if (candidate !== null && !selectedNoteCount) warnings.push('no_pitched_event_evidence');
  if(importFailure)warnings.push(importFailure);
  for (const loss of result.lossReport?.losses || []) warnings.push(loss);
  return {
    rawAbc: candidate, provider: identity,
    outcome: { inference: result.inference.outcome, notation: result.notation.status, import:importFailure?'unsupported':parsed?'parsed':'not_available',usable,...(wholeSource?{inputWindowCoverage:result.inference.outcome==='complete'?'complete':'incomplete',nativeWindowCount:native?.windows.length??null,musicalCompletenessVerified:false}:{}), originalAbcAvailable: result.notation.originalAbc !== null },
    usage: { reportedInference: result.inference, model: result.model, tokenAccounting: 'See retained per-window token artifacts; elapsed time is not billed cost.' },
    evidence: { schemaVersion: 1, protocol, rawResponse: raw, response: result,
      preparation: preparedInput.receipt, notation: result.notation, projectionReport: result.lossReport,
      projectionReportSha256: sha(Buffer.from(stableJson(result.lossReport))),projectionReportHashKind:'canonical-json-sha256',applicationImport:importFailure??{status:parsed?'parsed':'not_available'},
      artifactManifest: result.artifacts.map(({ base64, ...entry }) => entry),
      claims: { liveMusicalQualification: false, waveformConditioning: false, ownerAccepted: false, applicationNoteMappingVerified:parsed!==null } },
    uncertainty: { confidence: null, coverage: 'unknown', reviewRequired: true, warnings,
      timeOrigin: 'Source audio remains the selected crop; notation coordinates and predicted boundary tails are separate projections.' }
  };
}

/** Read native events only after the complete original response has passed the
 * same validation as ingestion. A later notation projection never rewrites the
 * provider response or treats its unverified loss-report mapping as source data.
 */
export function readValidatedAuthorNativeEvidence(raw, options = {}) {
  const original = parseAuthorTranscriptionResponse(raw, options);
  const result = original.evidence.response;
  if (result.inference.outcome !== 'complete') fail('Reference projection requires completed retained native inference.');
  const retained = artifacts(result.artifacts, options.maxArtifactBytes ?? 12 * 1024 ** 2);
  const duration = Number(result.preparedWav.sampleCount) / 24000;
  const wholeSource = original.evidence.protocol === AUTHOR_MULTIWINDOW_PROTOCOL;
  const native = wholeSource ? multiwindowNativeEvidence(retained, result, duration) : nativeEvidence(retained, result, duration);
  return { original, wholeSource, duration, native };
}
