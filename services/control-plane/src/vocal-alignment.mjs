import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';
import {renderedFrame,midiRational,midiAdd,midiCmp} from './composition-timing.mjs';

const hash=value=>sha256Hex(stableJson(value)),clone=value=>structuredClone(value);
const fail=message=>{throw new HttpError(400,'invalid_vocal_alignment',message);};
const conflict=message=>{throw new HttpError(409,'vocal_alignment_conflict',message);};
const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const controls=['exact_words','syllable_timing','phoneme_timing','pronunciation','melisma','breath','voice_identity'];
const cmp=(a,b)=>midiCmp(midiRational(a),midiRational(b));
const end=value=>midiAdd(midiRational(value.startBeat),midiRational(value.durationBeats));
const asBeat=value=>{const n=Number(value.n),d=Number(value.d);if(!Number.isSafeInteger(n)||!Number.isSafeInteger(d))fail('Alignment timing exceeds safe exact rational storage.');return {n,d};};
function object(value,keys,label){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!keys.includes(key))||keys.some(key=>!Object.hasOwn(value,key)))fail(`${label} needs its complete strict fields.`);}
function text(value,label,{nullable=false,max=2000}={}){if(nullable&&value===null)return;if(typeof value!=='string'||!value.trim()||value.length>max)fail(`${label} must be bounded text${nullable?' or null':''}.`);}
function rational(value,label,{positive=false}={}){object(value,['n','d'],label);if(!Number.isSafeInteger(value.n)||!Number.isSafeInteger(value.d)||value.d<1||value.n<(positive?1:0))fail(`${label} needs exact nonnegative rational quarter-note timing.`);}
function timed(value,label){rational(value.startBeat,`${label}.startBeat`);rational(value.durationBeats,`${label}.durationBeats`,{positive:true});}
function list(value,label,max=4096){if(!Array.isArray(value)||value.length>max)fail(`${label} exceeds its bounded list contract.`);return value;}
function strings(value,label){list(value,label,128);if(value.some(item=>typeof item!=='string'||!item.trim()||item.length>2000)||new Set(value).size!==value.length)fail(`${label} requires unique bounded strings.`);}
function intervalInside(inner,outer){return cmp(inner.startBeat,outer.startBeat)>=0&&cmp(asBeat(end(inner)),asBeat(end(outer)))<=0;}
function overlaps(a,b){return cmp(a.startBeat,asBeat(end(b)))<0&&cmp(asBeat(end(a)),b.startBeat)>0;}
function sourceShape(lyric){return {referenceId:lyric.referenceId,sha256:lyric.sha256,origin:lyric.origin,text:lyric.text,textLength:lyric.text.length};}
function currentSource(document,source){return document.composition.lyrics.find(lyric=>lyric.referenceId===source.referenceId&&hash(sourceShape(lyric))===source.versionHash);}
function boundaries(value){return new Set([0,...Array.from(new Intl.Segmenter('und',{granularity:'grapheme'}).segment(value),part=>part.index+part.segment.length)]);}
function span(value,source,label){if(!Number.isSafeInteger(value.textStart)||!Number.isSafeInteger(value.textEnd)||value.textStart<0||value.textEnd<=value.textStart||value.textEnd>source.text.length)fail(`${label} must select an exact nonempty UTF-16 range.`);const valid=boundaries(source.text);if(!valid.has(value.textStart)||!valid.has(value.textEnd))fail(`${label} cannot split a Unicode grapheme or surrogate pair.`);}
function scope(document,value){const score=document.composition,occurrence=score.occurrences.find(item=>item.id===value.occurrenceId),part=score.parts.find(item=>item.id===value.partId);if(!occurrence||part?.kind!=='vocal'||!intervalInside(value,occurrence))fail('Vocal alignment must stay within one current vocal part and occurrence.');return {score,occurrence,part};}
function sourcePlacement(source,value){return source.placements.some(placement=>placement.occurrenceId===value.occurrenceId&&placement.partId===value.partId&&value.textStart>=placement.textStart&&value.textEnd<=placement.textEnd&&cmp(value.startBeat,placement.startBeat)>=0&&cmp(asBeat(end(value)),placement.endBeat)<=0);}
function notePlacement(event){return {id:event.id,partId:event.partId,occurrenceId:event.occurrenceId,voiceId:event.voiceId,kind:event.kind,startBeat:event.startBeat,durationBeats:event.durationBeats,tieGroupId:event.tieGroupId??null};}
function binding(document,value,sampleRateHz,{breath=false}={}){
  const {score,occurrence}=scope(document,value);
  const notes=breath?score.events.filter(event=>event.partId===value.partId&&event.occurrenceId===value.occurrenceId&&event.kind!=='rest'&&overlaps(event,value)):value.noteIds.map(id=>score.events.find(event=>event.id===id));
  if(notes.some(event=>!event||event.kind!=='note'||event.partId!==value.partId||event.occurrenceId!==value.occurrenceId)||!breath&&notes.some(event=>!overlaps(event,value)))fail('Every aligned note must be a sounded note in the exact selected vocal scope.');
  if(breath&&notes.length)fail('A resolved breath must occupy an explicit gap in the selected vocal part.');
  const endpoints=[value,...(value.syllables??[]),...(value.syllables??[]).flatMap(syllable=>syllable.phonemes)].map(item=>({startFrame:renderedFrame(score,item.startBeat,sampleRateHz),endFrame:renderedFrame(score,asBeat(end(item)),sampleRateHz)}));
  return {notePlacementHash:hash({occurrence:{id:occurrence.id,startBeat:occurrence.startBeat,durationBeats:occurrence.durationBeats},notes:notes.map(notePlacement)}),effectiveTimingHash:hash({sampleRateHz,endpoints,notes:notes.map(event=>({id:event.id,startFrame:renderedFrame(score,event.startBeat,sampleRateHz),endFrame:renderedFrame(score,asBeat(end(event)),sampleRateHz)}))})};
}
function validateAsset(asset){if(asset===null)return;object(asset,['assetId','sha256','version'],'pronunciationAsset');requireUuid(asset.assetId,'pronunciationAsset.assetId');if(!digest(asset.sha256))fail('Pronunciation assets need their exact content hash.');text(asset.version,'pronunciationAsset.version',{max:192});}
function validateEntryState(value){if(!['draft','aligned','stale'].includes(value.state))fail('Alignment state must remain draft, aligned or stale.');strings(value.unresolved,'unresolved');if(value.state==='aligned'&&value.unresolved.length||value.state!=='aligned'&&!value.unresolved.length)fail('Draft and stale entries need explicit unresolved reasons; aligned entries have none.');object(value.binding,['notePlacementHash','effectiveTimingHash'],'alignment binding');if(!digest(value.binding.notePlacementHash)||!digest(value.binding.effectiveTimingHash))fail('Alignment needs exact symbolic and effective timing bindings.');}

export function validateVocalAlignment(value,document){
  object(value,['schemaVersion','compositionHash','sampleRateHz','sources','segments','breaths','requiredControls','provenance'],'vocalAlignment');
  if(value.schemaVersion!==1||document.composition?.schemaVersion!==3||!digest(value.compositionHash)||value.compositionHash!==hash(document.composition))fail('Vocal alignment must bind the current canonical rational score.');
  if(!Number.isSafeInteger(value.sampleRateHz)||value.sampleRateHz<8000||value.sampleRateHz>192000)fail('Choose an 8–192 kHz alignment comparison clock.');
  object(value.provenance,['kind','reviewedByOwner'],'vocal alignment provenance');if(value.provenance.kind!=='editable_annotation'||value.provenance.reviewedByOwner!==false)fail('Editable alignment cannot claim owner approval or qualified singing.');
  strings(value.requiredControls,'requiredControls');if(value.requiredControls.some(item=>!controls.includes(item)))fail('Unknown enforced vocal control.');
  const sources=new Map();
  for(const source of list(value.sources,'sources',128)){object(source,['referenceId','sha256','origin','text','textLength','versionHash'],'lyric source version');text(source.referenceId,'lyric reference',{max:192});if(!['supplied','requested_draft'].includes(source.origin)||typeof source.text!=='string'||source.text.length>40000||source.textLength!==source.text.length||source.sha256!==sha256Hex(source.text)||source.versionHash!==hash(sourceShape(source))||sources.has(source.versionHash))fail('Retain the exact lyric source text, authorship origin and version hash.');sources.set(source.versionHash,source);}
  const ids=new Set();
  for(const segment of list(value.segments,'segments')){
    object(segment,['id','sourceVersionHash','textStart','textEnd','partId','occurrenceId','startBeat','durationBeats','noteIds','syllables','state','unresolved','binding'],'vocal segment');
    if(!id(segment.id)||ids.has(segment.id))fail('Vocal segment and breath IDs must be stable and unique.');ids.add(segment.id);
    for(const key of ['partId','occurrenceId'])if(!id(segment[key]))fail('Vocal scope requires exact stable identities.');
    timed(segment,'segment');validateEntryState(segment);const source=sources.get(segment.sourceVersionHash);if(!source)fail('A segment must bind its retained exact lyric source version.');span(segment,source,'segment');strings(segment.noteIds,'segment.noteIds');
    const covered=new Set(),syllableIds=new Set();let priorEnd=segment.startBeat;
    for(const syllable of list(segment.syllables,'syllables',512)){
      object(syllable,['id','textStart','textEnd','startBeat','durationBeats','noteIds','language','pronunciation','pronunciationAsset','phonemes','melisma','slurId'],'syllable');
      if(!id(syllable.id)||syllableIds.has(syllable.id))fail('Syllable IDs must be unique within a segment.');syllableIds.add(syllable.id);
      span(syllable,source,'syllable');timed(syllable,'syllable');strings(syllable.noteIds,'syllable.noteIds');
      if(syllable.textStart<segment.textStart||syllable.textEnd>segment.textEnd||!intervalInside(syllable,segment)||cmp(syllable.startBeat,priorEnd)<0||syllable.noteIds.some(note=>!segment.noteIds.includes(note)))fail('Syllables must have ordered nonoverlapping timing and exact text/note scope inside their segment.');priorEnd=asBeat(end(syllable));
      for(let offset=syllable.textStart;offset<syllable.textEnd;offset++){if(covered.has(offset))fail('Syllable source spans cannot overlap.');covered.add(offset);}
      text(syllable.language,'syllable.language',{nullable:true,max:64});text(syllable.pronunciation,'syllable.pronunciation',{nullable:true});validateAsset(syllable.pronunciationAsset);
      if(typeof syllable.melisma!=='boolean'||syllable.melisma!==(syllable.noteIds.length>1)||syllable.slurId!==null&&!id(syllable.slurId))fail('Melisma and slur identities must describe the declared note mapping.');
      let phonemeEnd=syllable.startBeat;
      for(const phoneme of list(syllable.phonemes,'phonemes',128)){object(phoneme,['symbol','alphabet','language','startBeat','durationBeats'],'phoneme');text(phoneme.symbol,'phoneme.symbol',{max:128});text(phoneme.language,'phoneme.language',{nullable:true,max:64});if(!['ipa','arpabet','custom'].includes(phoneme.alphabet))fail('Declare the phoneme alphabet explicitly.');timed(phoneme,'phoneme');if(!intervalInside(phoneme,syllable)||cmp(phoneme.startBeat,phonemeEnd)<0)fail('Phoneme timing must be ordered within its syllable.');phonemeEnd=asBeat(end(phoneme));if(segment.state==='aligned'&&phoneme.language===null)fail('Resolve the phoneme language before claiming symbolic alignment.');}
      if(segment.state==='aligned'&&(!syllable.noteIds.length||syllable.language===null||syllable.pronunciation===null&&!syllable.phonemes.length&&syllable.pronunciationAsset===null))fail('Resolve pronunciation, language and note mapping before claiming symbolic alignment.');
    }
    if(segment.state==='aligned'){
      if(!segment.syllables.length||!segment.noteIds.length)fail('An aligned vocal phrase needs explicit syllables and notes.');
      for(let offset=segment.textStart;offset<segment.textEnd;offset++)if(!/\s/.test(source.text[offset])&&!covered.has(offset))fail('Aligned syllables must cover every supplied word in the exact segment.');
      const lyric=currentSource(document,source);if(!lyric||!sourcePlacement(lyric,segment))fail('An aligned phrase must remain inside its exact current Plan lyric placement.');
      if(stableJson(binding(document,segment,value.sampleRateHz))!==stableJson(segment.binding))fail('Aligned note placement or effective timing changed; retain it as stale until reconciled.');
      const mapped=new Set(segment.syllables.flatMap(syllable=>syllable.noteIds));if(segment.noteIds.some(note=>!mapped.has(note)))fail('Every declared phrase note must belong to an explicit syllable or melisma.');
      for(const syllable of segment.syllables){const notes=syllable.noteIds.map(id=>document.composition.events.find(event=>event.id===id));if(notes.some(note=>!overlaps(note,syllable)))fail('Syllable note mappings must overlap their declared effective phrase interval.');const first=notes.reduce((start,note)=>cmp(note.startBeat,start)<0?note.startBeat:start,notes[0].startBeat),last=notes.reduce((stop,note)=>cmp(asBeat(end(note)),stop)>0?asBeat(end(note)):stop,asBeat(end(notes[0])));if(cmp(syllable.startBeat,first)<0||cmp(asBeat(end(syllable)),last)>0)fail('Syllable timing must stay inside its mapped note extent.');}
    }
  }
  for(const breath of list(value.breaths,'breaths')){object(breath,['id','partId','occurrenceId','startBeat','durationBeats','state','unresolved','binding'],'breath');if(!id(breath.id)||ids.has(breath.id))fail('Vocal segment and breath IDs must be unique.');ids.add(breath.id);for(const key of ['partId','occurrenceId'])if(!id(breath[key]))fail('Breath scope requires exact identities.');timed(breath,'breath');validateEntryState(breath);if(breath.state==='aligned'&&stableJson(binding(document,breath,value.sampleRateHz,{breath:true}))!==stableJson(breath.binding))fail('Breath timing changed; preserve the annotation as stale.');}
  return clone(value);
}

/** Server-owned bindings, editable annotations, no inference/owner-approval claim. */
export function createVocalAlignment({document,segments=[],breaths=[],requiredControls=[],sampleRateHz=48000}){
  if(document.composition?.schemaVersion!==3)fail('A canonical score is required before vocal alignment.');
  // Explicit annotation edits retain all historical source versions, even when no
  // current segment references them. Never rewrite history to current lyrics.
  const sources=[...new Map([...(document.vocalAlignment?.sources??[]),...vocalAlignmentSourceVersions(document)].map(source=>[source.versionHash,clone(source)])).values()];
  const withBinding=(entry,breath=false)=>({...clone(entry),binding:binding(document,entry,sampleRateHz,{breath})});
  const value={schemaVersion:1,compositionHash:hash(document.composition),sampleRateHz,sources,segments:segments.map(entry=>withBinding(entry)),breaths:breaths.map(entry=>withBinding(entry,true)),requiredControls:clone(requiredControls),provenance:{kind:'editable_annotation',reviewedByOwner:false}};
  return validateVocalAlignment(value,document);
}

/** Preserve authored spans and old bindings; invalidate only dependencies that
 * changed. Pitch/dynamics alone do not invalidate unchanged word/note timing. */
export function reconcileVocalAlignment(beforeDocument,afterDocument){
  if(beforeDocument.vocalAlignment===undefined)return undefined;
  const previous=validateVocalAlignment(beforeDocument.vocalAlignment,beforeDocument),next=clone(previous);next.compositionHash=hash(afterDocument.composition);
  for(const [key,breath] of [['segments',false],['breaths',true]])for(const entry of next[key]){
    if(entry.state==='stale')continue;
    let reason=null;try{
      if(!breath){const source=next.sources.find(source=>source.versionHash===entry.sourceVersionHash),lyric=currentSource(afterDocument,source);if(!lyric||!sourcePlacement(lyric,entry))reason='The exact lyric source or phrase placement changed.';}
      if(stableJson(binding(afterDocument,entry,next.sampleRateHz,{breath}))!==stableJson(entry.binding))reason='The bound vocal notes or effective timing changed.';
    }catch{reason='The bound vocal scope is missing or incompatible.';}
    if(reason){entry.state='stale';entry.unresolved=[...new Set([...entry.unresolved,reason])];}
  }
  return validateVocalAlignment(next,afterDocument);
}

export function vocalAlignmentSourceVersions(document){return document.composition?.lyrics.map(lyric=>{const source=sourceShape(lyric);return {...source,versionHash:hash(source)};})??[];}
export const vocalAlignmentCapabilities=Object.freeze({schemaVersion:1,editableControls:['exact_source_spans','syllables','phonemes','pronunciation_annotations','melisma','slur','breath_timing'],qualifiedSinging:false,nativeAdapter:'yue2_native',nativeConsumed:['phrase_text_conditioning','selected_melody_conditioning'],nativeUnenforced:[...controls]});
export function assertVocalAlignmentPreservation(before,after){
  if(before.vocalAlignment!==undefined&&after.vocalAlignment===undefined)conflict('Keep saved vocal alignment history. Use an explicit empty alignment edit to clear current annotations.');
  if(after.vocalAlignment!==undefined){
    validateVocalAlignment(after.vocalAlignment,after);
    const retained=new Map(after.vocalAlignment.sources.map(source=>[source.versionHash,source]));
    if((before.vocalAlignment?.sources??[]).some(source=>stableJson(retained.get(source.versionHash)??null)!==stableJson(source)))conflict('Retain every saved lyric source version unchanged, including unreferenced history.');
    const versions=new Map([...(before.vocalAlignment?.sources??[]),...vocalAlignmentSourceVersions(after)].map(source=>[source.versionHash,source]));
    if(after.vocalAlignment.sources.some(source=>stableJson(versions.get(source.versionHash)??null)!==stableJson(source)))conflict('New lyric alignment source versions must come from the exact current Song; retain historical versions unchanged.');
  }
  return true;
}
export function assertVocalPerformanceAdmission(document,{adapter='yue2_native',partIds=null}={}){
  if(!document.vocalAlignment)return {alignmentPresent:false,adapter,qualifiedSinging:false};
  const alignment=validateVocalAlignment(document.vocalAlignment,document),vocalParts=document.composition.parts.filter(part=>part.kind==='vocal'&&(partIds===null||partIds.includes(part.id)));
  if(!vocalParts.length)return {alignmentPresent:true,adapter,scope:'no_selected_vocal_part',qualifiedSinging:false};
  if(adapter!=='yue2_native')conflict('No qualified singer or voice-identity adapter is registered for vocal alignment.');
  if(alignment.requiredControls.length)throw new HttpError(409,'vocal_controls_unsupported','The current native route receives phrase text and selected melody as conditioning; it cannot enforce the required vocal alignment or voice identity.',{adapter,unsupportedControls:alignment.requiredControls});
  return {alignmentPresent:true,adapter,qualifiedSinging:false,phraseText:'conditioning_only',syllableTiming:'not_transmitted',phonemes:'not_transmitted',pronunciation:'not_transmitted',melisma:'not_enforced',breath:'not_enforced',voiceIdentity:'not_supported',unresolvedEntries:[...alignment.segments,...alignment.breaths].filter(entry=>entry.state!=='aligned').map(entry=>entry.id)};
}
