import {contextualSourceIntentCue,sourceIntentQuotedEvidenceSpan} from './source-intent-evidence.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import {AUDIO_PLAN_SOURCE_INTENT_PROFILE,AUDIO_PLAN_SOURCE_INTENT_LEGACY_PROFILE} from './phase-a-request-budget.mjs';

export const SOURCE_INTENT_VERSION='source-intent-interpretation-v2';
export const SOURCE_INTENT_SPAN_VERSION='source-intent-interpretation-v1';
export const SOURCE_INTENT_INPUT_VERSION='source-intent-input-v3';
export const SOURCE_INTENT_PREVIOUS_INPUT_VERSION='source-intent-input-v2';
export const SOURCE_INTENT_LEGACY_INPUT_VERSION=SOURCE_INTENT_SPAN_VERSION;
export const SOURCE_INTENT_OUTPUT_PROFILE=AUDIO_PLAN_SOURCE_INTENT_PROFILE;
export const SOURCE_INTENT_LEGACY_OUTPUT_PROFILE=AUDIO_PLAN_SOURCE_INTENT_LEGACY_PROFILE;
const outputProfiles=[SOURCE_INTENT_OUTPUT_PROFILE,SOURCE_INTENT_LEGACY_OUTPUT_PROFILE];
const hash=value=>sha256Hex(stableJson(value)),clone=value=>structuredClone(value);
const fail=(code,message)=>{throw new HttpError(409,code,message,{notAdmitted:true});};
// SQL may return UUID letters in uppercase; compare validated identities only.
// Never normalize the retained request, completion, source scopes or their hashes.
const sameSongUuid=(left,right)=>{
  if(typeof left!=='string'||typeof right!=='string'||left.length!==36||right.length!==36)return false;
  try{return requireUuid(left,'songId')===requireUuid(right,'songId');}
  catch(error){if(error instanceof HttpError&&error.code==='invalid_request')return false;throw error;}
};
const exact=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===fields.length&&fields.every(key=>Object.hasOwn(value,key));
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const nullable={anyOf:[{type:'string'},{type:'null'}]};
const roles=['musical_material','semantic_progression','sonic_reference','unknown'];
const relationships=['development','reconstruction','forward_extension','notation_interpretation','sample_performance','deterministic_edit','literal_placement','reference_only','progression_control','unknown'];
export const sourceIntentSpanSchema=object({version:{type:'string',enum:[SOURCE_INTENT_SPAN_VERSION]},status:{type:'string',enum:['resolved','ambiguous']},
  ambiguity:nullable,sources:{type:'array',items:object({sourceKey:{type:'string'},role:{type:'string',enum:roles},
    relationship:{type:'string',enum:relationships},semanticProgression:{type:'boolean'},
    preserve:{type:'array',items:{type:'string'}},mayChange:{type:'array',items:{type:'string'}},
    timeMapping:{type:'string',enum:['source_relative','normalized_progression','unspecified']},
    evidence:{type:'array',items:object({start:{type:'integer'},end:{type:'integer'},quote:{type:'string'}})}})}});
export const sourceIntentSchema=clone(sourceIntentSpanSchema);
sourceIntentSchema.properties.version.enum=[SOURCE_INTENT_VERSION];
sourceIntentSchema.properties.sources.items.properties.evidence.items=object({quote:{type:'string'}});
export const sourceIntentLegacyInstructions=[
 'Resolve ONLY what the owner wants each supplied recording to contribute. Do not select a tool, model, route, engine, author notes or assess audio. You receive no audio; filenames and owner descriptions are not acoustic observations.',
 'Read the complete exact owner text and authenticated source catalog. Assign EVERY sourceKey exactly once, never invent or omit a source or scope. Explicit owner roles and semanticProgression are binding. from_request means infer the role from the owner words and source identity/name, not choose an arbitrary first file or ask the owner to restate a clear brief.',
 'Separate primary musical material from secondary progression and sonic reference. Material used for creative development requires its actual sound at generation, not only its notation. A source supplying changing pulse, intensity, buildup and release is semantic_progression/progression_control, not a second primary waveform prefix and not merely global style. Preserve full-source scope; output duration is a separate decision.',
 'Relationship describes the requested result, independent of available executors: development creates new music from actual supplied sound; reconstruction recreates its existing content; forward_extension adds music afterward; notation_interpretation deliberately writes/plays interpreted notes; sample_performance deliberately uses a sound as a sampled performer; deterministic_edit changes existing PCM; literal_placement places/cuts/repeats it; reference_only asks for inspiration only. These are not interchangeable.',
 'Never exempt ordinary source development by labeling it notation/reference because an engine would prefer that. notation_interpretation/reference_only require an explicit owner request or existing structured selection, not the existence of a transcription. Quoting "use as described" alone grants no such exemption. Preserve whole-request negations and contrasts, not isolated convenient words. An inferred notation/reference exemption must cite a complete affirmative owner clause, never a quoted example or keyword fragment; conflicting development or actual-sound requirements keep the waveform obligation.',
 'For every inferred role/relationship provide exact supporting ownerText evidence spans with zero-based UTF-16 start/end and identical quote. Explicit structured roles are separate evidence. Record requested preservation/allowed changes and whether source-relative or normalized progression is actually specified; unspecified is valid. Do not invent exact beat, pulse, tempo, sound properties or alignment.',
 'Use ambiguous with role/relationship unknown when the source identity or musical purpose genuinely cannot be resolved. State the musical ambiguity concisely, without technical routing choices. An unavailable implementation is NOT ambiguous owner intent. Return no capability, qualification, runtime or success claims.'
].join('\n');
export const sourceIntentInputV2Instructions=sourceIntentLegacyInstructions.replace(
 'Explicit owner roles and semanticProgression are binding. from_request means infer the role from the owner words and source identity/name, not choose an arbitrary first file or ask the owner to restate a clear brief.',
 'For ownerRole other than from_request, the explicit owner role and its semanticProgression boolean (true or false) are binding. For ownerRole from_request, semanticProgression is null: neither the role nor progression use has been explicitly designated. Infer BOTH from the complete owner words and source identity/name. The immutable baseObligations retain the original transport placeholder timedProgressionRequired:false for from_request; this means not yet interpreted, NOT an owner instruction against progression. Never treat that placeholder as conflicting owner guidance. Preserve genuine owner-text negations and conflicts; do not force a resolved answer. Do not choose an arbitrary first file or ask the owner to restate a clear brief.');
export const sourceIntentInstructions=sourceIntentInputV2Instructions.replace(
 'For every inferred role/relationship provide exact supporting ownerText evidence spans with zero-based UTF-16 start/end and identical quote.',
 'For every inferred role/relationship provide exact supporting ownerText quotes containing complete owner sentences, including their negations and contrasts. Copy text verbatim, without trimming, rewriting or calculating numeric offsets. Each quote must occur exactly once in ownerText; include adjacent complete sentences when needed to disambiguate repeated wording. Return only {quote} for each evidence item. The server determines UTF-16 positions from the exact unique text. If genuine source identity or purpose remains ambiguous, retain that ambiguity instead of inventing evidence.');
function contractForInputVersion(version){
 if(version===SOURCE_INTENT_INPUT_VERSION)return {instructions:sourceIntentInstructions,schema:sourceIntentSchema,responseVersion:SOURCE_INTENT_VERSION,quotedEvidence:true};
 if(version===SOURCE_INTENT_PREVIOUS_INPUT_VERSION)return {instructions:sourceIntentInputV2Instructions,schema:sourceIntentSpanSchema,responseVersion:SOURCE_INTENT_SPAN_VERSION,quotedEvidence:false};
 if(version===SOURCE_INTENT_LEGACY_INPUT_VERSION)return {instructions:sourceIntentLegacyInstructions,schema:sourceIntentSpanSchema,responseVersion:SOURCE_INTENT_SPAN_VERSION,quotedEvidence:false};
 fail('source_use_intent_binding_changed','The source-intent input contract is unrecognized; no retained request was migrated.');
}

export function sourceIntentInput(record,{version=SOURCE_INTENT_INPUT_VERSION}={}){
  contractForInputVersion(version);
  const immutable=record.immutable,base=immutable?.admission?.sourceSelection?.sourceUseObligations;
  if(!base||base.requestSha256!==hash(immutable.request)||record.immutableSha256!==hash(immutable))
    fail('source_use_intent_binding_changed','The source-intent stage must retain the exact original owner request and saved scopes.');
  return {version,songId:record.songId,immutableSha256:record.immutableSha256,
    requestSha256:base.requestSha256,baseObligations:clone(base),ownerText:immutable.request.message,
    structuredNotationSelection:base.intentBasis==='owner_selected_notation',
    sources:base.sources.map(use=>{const source=immutable.audioContext?.sources?.find(item=>item.id.toLowerCase()===use.sourceIdentity.assetId.toLowerCase());
      return {sourceKey:`source_${hash(use.sourceIdentity)}`,sourceIdentity:clone(use.sourceIdentity),
        fileName:source?.fileName??null,savedRole:source?.role??null,ownerRole:use.ownerRole,
        semanticProgression:version!==SOURCE_INTENT_LEGACY_INPUT_VERSION&&use.ownerRole==='from_request'?null:use.timedProgressionRequired};})};
}
export function sourceIntentRequest(record){
  // Reconstruct a retained attempt without migrating its request or resolution.
  // A different allowance is a fresh request, never permission to replay v1.
  const prior=record.attempts?.source_intent;
  const inputVersion=prior?prior.request?.input?.version:SOURCE_INTENT_INPUT_VERSION;
  const outputBudgetProfile=prior?prior.request?.outputBudgetProfile:SOURCE_INTENT_OUTPUT_PROFILE;
  const contract=contractForInputVersion(inputVersion);
  if(!outputProfiles.includes(outputBudgetProfile)||inputVersion!==SOURCE_INTENT_LEGACY_INPUT_VERSION&&outputBudgetProfile!==SOURCE_INTENT_OUTPUT_PROFILE)
    fail('source_use_intent_binding_changed','The retained source-intent output profile is unrecognized; its original attempt remains untouched.');
  return {instructions:contract.instructions,input:sourceIntentInput(record,{version:inputVersion}),
    schema:clone(contract.schema),outputBudgetProfile};
}

function evidenceFor(source,text,quotedEvidence){
  if(!Array.isArray(source.evidence)||source.evidence.length>16)fail('source_use_intent_invalid','Retain bounded exact owner evidence for each source.');
  return source.evidence.map(span=>{
    if(quotedEvidence){
      const derived=exact(span,['quote'])?sourceIntentQuotedEvidenceSpan(span.quote,text):null;
      if(!derived)fail('source_use_intent_evidence_changed','A source-role quote must match one exact complete owner sentence or sentence sequence. No text was rewritten and no repeated occurrence was chosen.');
      return derived;
    }
    if(!exact(span,['start','end','quote'])||!Number.isSafeInteger(span.start)||!Number.isSafeInteger(span.end)
      ||span.start<0||span.end<=span.start||span.end>text.length||text.slice(span.start,span.end)!==span.quote)
      fail('source_use_intent_evidence_changed','A source-role interpretation does not match its exact owner-text evidence.');
    return clone(span);
  });
}
function compileResult(base,input,value,contract){
  if(!exact(value,['version','status','ambiguity','sources'])||value.version!==contract.responseVersion||!['resolved','ambiguous'].includes(value.status)
    ||!Array.isArray(value.sources)||value.sources.length!==input.sources.length||value.sources.length>32
    ||value.ambiguity!==null&&(typeof value.ambiguity!=='string'||!value.ambiguity.trim()||value.ambiguity.length>1200))
    fail('source_use_intent_invalid','The complete source-intent response must account for every admitted recording.');
  const entries=new Map(input.sources.map(source=>[source.sourceKey,source])),seen=new Set();
  const sources=value.sources.map(item=>{
    if(!exact(item,['sourceKey','role','relationship','semanticProgression','preserve','mayChange','timeMapping','evidence'])
      ||!entries.has(item.sourceKey)||seen.has(item.sourceKey)||!roles.includes(item.role)||!relationships.includes(item.relationship)
      ||typeof item.semanticProgression!=='boolean'||!['source_relative','normalized_progression','unspecified'].includes(item.timeMapping)
      ||[item.preserve,item.mayChange].some(list=>!Array.isArray(list)||list.length>16||list.some(text=>typeof text!=='string'||!text.trim()||text.length>500)))
      fail('source_use_intent_invalid','Source roles and requested changes must use complete authenticated source identities.');
    seen.add(item.sourceKey);const original=entries.get(item.sourceKey),evidence=evidenceFor(item,input.ownerText,contract.quotedEvidence),canonicalItem={...item,evidence};
    const aliases=source=>source.fileName?[source.fileName,source.fileName.replace(/\.[^.]+$/,'')]:[];
    const cue=(pattern,options={})=>contextualSourceIntentCue(canonicalItem,input.ownerText,pattern,{sourceCount:input.sources.length,sourceAliases:aliases(original),otherSourceAliases:input.sources.filter(source=>source.sourceKey!==item.sourceKey).flatMap(aliases),...options});
    if(original.ownerRole!=='from_request'&&(item.role!==original.ownerRole||item.semanticProgression!==original.semanticProgression))
      fail('source_use_owner_role_changed','The intent interpreter cannot weaken an explicitly applied owner role or progression requirement.');
    if(original.ownerRole==='from_request'&&item.role!=='unknown'&&!evidence.length)
      fail('source_use_intent_evidence_required','Inferred source roles require exact evidence from the owner request.');
    if(item.role==='semantic_progression'&&(!item.semanticProgression||item.relationship!=='progression_control')
      ||item.role==='sonic_reference'&&item.relationship!=='reference_only'
      ||item.role==='musical_material'&&['reference_only','progression_control','unknown'].includes(item.relationship))
      fail('source_use_intent_invalid','The musical source role and requested relationship disagree.');
    if(item.relationship==='notation_interpretation'&&!input.structuredNotationSelection
      &&!cue(/\b(?:transcribe|notate|notation|sheet music|ABC|MIDI|written notes|score)\b/i))
      fail('source_use_notation_intent_unconfirmed','The complete owner request does not unambiguously authorize a notation-only interpretation. Its actual-audio obligation is retained; the musical intent needs clarification, not a substitute route.');
    if(item.relationship==='reference_only'&&original.ownerRole==='from_request'
      &&!cue(/\b(?:reference|inspiration|sonic|texture|timbre|sound quality)\b/i,{referenceOnly:true}))
      fail('source_use_reference_intent_unconfirmed','The complete owner request does not unambiguously authorize a reference-only exemption. Its actual-audio obligation is retained; the musical intent needs clarification.');
    const relationshipPatterns={
      reconstruction:/\b(?:reconstruct|reconstruction|resynthesi[sz]e|recreate (?:this|the|that|its|my) (?:same |original )?(?:recording|audio|sound))\b/i,
      forward_extension:/\b(?:extend|extension|continue|continuation|add (?:music|a section) (?:after|beyond))\b/i,
      sample_performance:/\b(?:sampl(?:e|ed|ing|er)|play (?:it|this|the sound) as (?:an? )?instrument)\b/i,
      deterministic_edit:/\b(?:edit|transform|trim|fade|reverse|normalize|gain|pitch.shift|time.stretch|speed.up|slow.down|pan|filter)\b/i,
      literal_placement:/\b(?:place|insert|arrange|repeat|duplicate|loop|move|cut|split|mute)\b/i
    };
    if(relationshipPatterns[item.relationship]&&!cue(relationshipPatterns[item.relationship],{audioExemption:false}))
      fail('source_use_relationship_intent_unconfirmed','The complete owner request does not unambiguously authorize this different source operation. Ordinary creative development is not reconstruction, extension, sampling or editing. The musical intent needs clarification; no substitute was started.');
    const requiredUse=item.role==='unknown'?'unresolved_source_role':item.role==='semantic_progression'?'timed_progression_control'
      :item.role==='sonic_reference'?'listening_reference':item.relationship==='notation_interpretation'?'notation_interpretation'
      :item.relationship==='sample_performance'?'sampled_pcm':['deterministic_edit','literal_placement'].includes(item.relationship)?'source_pcm':'generator_waveform_codes';
    return {...clone(base.sources.find(use=>hash(use.sourceIdentity)===hash(original.sourceIdentity))),
      resolvedRole:item.role,relationship:item.relationship,requiredUse,timedProgressionRequired:item.semanticProgression,
      intentEvidence:clone(evidence),preserve:clone(item.preserve),mayChange:clone(item.mayChange),timeMapping:item.timeMapping};
  });
  if(value.status==='ambiguous'||sources.some(source=>source.resolvedRole==='unknown'||source.relationship==='unknown'))
    fail('source_use_intent_ambiguous',value.ambiguity??'The musical roles of these recordings are not clear enough to choose an honest source-development operation.');
  if(value.ambiguity!==null)fail('source_use_intent_invalid','Resolved intent cannot retain an unresolved ambiguity.');
  const {obligationsSha256:old,...body}=base;
  const resolved={...body,intentBasis:'retained_owner_intent_interpretation',sources};
  return {...resolved,obligationsSha256:hash(resolved)};
}

export function compileSourceIntentResolution({base,attempt,ownerText}){
  const inputVersion=attempt?.request?.input?.version,contract=contractForInputVersion(inputVersion),instructions=contract.instructions;
  if(attempt?.status!=='completed'||attempt.stage!=='source_intent'||typeof attempt.dispatchedAt!=='string'||!Number.isFinite(Date.parse(attempt.dispatchedAt))||attempt.requestSha256!==hash(attempt.request)||attempt.completionSha256!==hash(attempt.completion)
    ||attempt.completion?.evidence?.status!=='completed'||attempt.completion?.evidence?.outcome==='unknown'
    ||!outputProfiles.includes(attempt.request?.outputBudgetProfile)||inputVersion!==SOURCE_INTENT_LEGACY_INPUT_VERSION&&attempt.request.outputBudgetProfile!==SOURCE_INTENT_OUTPUT_PROFILE||attempt.request.instructions!==instructions
    ||hash(attempt.request.schema)!==hash(contract.schema)
    ||hash(attempt.request.input?.baseObligations)!==hash(base)||attempt.request.input?.requestSha256!==base.requestSha256
    ||attempt.request.input.ownerText!==ownerText)
    fail('source_use_intent_binding_changed','The source intent has no exact completed route-neutral provider receipt.');
  const input=attempt.request.input;
  if(attempt.completion.evidence.input&&hash(attempt.completion.evidence.input)!==hash(input)
    ||attempt.completion.evidence.instructions&&attempt.completion.evidence.instructions!==instructions)
    fail('source_use_intent_binding_changed','The retained intent provider response belongs to a different request.');
  if(!exact(input,['version','songId','immutableSha256','requestSha256','baseObligations','ownerText','structuredNotationSelection','sources'])
    ||!sameSongUuid(input.songId,base.songId)||!/^[a-f0-9]{64}$/.test(input.immutableSha256)
    ||input.structuredNotationSelection!==(base.intentBasis==='owner_selected_notation')
    ||!Array.isArray(input.sources)||input.sources.length!==base.sources.length
    ||new Set(input.sources.map(source=>source.sourceKey)).size!==base.sources.length
    ||input.sources.some(source=>!exact(source,['sourceKey','sourceIdentity','fileName','savedRole','ownerRole','semanticProgression'])
      ||source.sourceKey!==`source_${hash(source.sourceIdentity)}`
      ||!base.sources.some(use=>hash(use.sourceIdentity)===hash(source.sourceIdentity)&&use.ownerRole===source.ownerRole
        &&(inputVersion!==SOURCE_INTENT_LEGACY_INPUT_VERSION&&use.ownerRole==='from_request'?source.semanticProgression===null:use.timedProgressionRequired===source.semanticProgression))))
    fail('source_use_intent_binding_changed','The interpretation changed an authenticated source scope.');
  const body={version:'source-use-intent-resolution-v1',baseObligationsSha256:base.obligationsSha256,
    attempt:clone(attempt),obligations:compileResult(base,input,attempt.completion.value,contract),interpretationIsAudioEvidence:false};
  return {...body,resolutionSha256:hash(body)};
}
export function effectiveSourceUseObligations({base,resolution,ownerText}){
  if(!resolution)return base;
  const expected=compileSourceIntentResolution({base,attempt:resolution.attempt,ownerText});
  if(hash(expected)!==hash(resolution))fail('source_use_intent_binding_changed','The independently retained source intent changed.');
  return expected.obligations;
}
