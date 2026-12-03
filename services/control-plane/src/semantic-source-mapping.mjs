import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateAudioObservationSet } from './audio-perception-contract.mjs';
import { midiRational, midiAdd, midiSub, midiCmp, midiBeatNumber, renderedSeconds } from './composition-timing.mjs';
import { validateCompositionV3 } from './composition-v3.mjs';
import { compositionSourcePlan } from './composition-authority.mjs';

export const SEMANTIC_SOURCE_MAPPING_VERSION = 'semantic-source-mapping-v1';
export const WHOLE_SEMANTIC_SOURCE_MAPPING_VERSION = 'semantic-source-mapping-v2';
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const fail = message => { throw new HttpError(400, 'invalid_semantic_source_mapping', message); };
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const dimensions = ['rhythm', 'tempo', 'articulation', 'intensity'];
const limitations = Object.freeze({ timing: 'model_estimated_relative_development_not_sample_exact', meaning: 'owner_contextualized_interpretation_not_biological_fact', pitch: 'no_source_pitch_claim', rendering: 'notation_and_style_conditioned_not_waveform_synchronized', originals: 'preserved_separately_not_exact_note_locks', musicalAcceptance: 'requires_output_listening_and_owner_audition' });
function object(value, keys, label) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k)) || keys.some(k => !own(value, k))) fail(`${label} needs exactly its declared fields.`); }
function text(value, label, max = 2000) { if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) fail(`${label} needs bounded plain text.`); }
function id(value, label) { if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value)) fail(`${label} needs a stable identifier.`); }
function sha(value, label) { if (!/^[a-f0-9]{64}$/.test(value ?? '')) fail(`${label} needs an immutable SHA-256.`); }
function list(value, label, min = 1, max = 128) { if (!Array.isArray(value) || value.length < min || value.length > max) fail(`${label} needs ${min}–${max} entries.`); return value; }
function unique(values, label) { values.forEach(x => id(x, label)); if (new Set(values).size !== values.length) fail(`${label} contains duplicates.`); }
function beat(value, label) { object(value, ['n', 'd'], label); if (!Number.isSafeInteger(value.n) || value.n < 0 || !Number.isSafeInteger(value.d) || value.d < 1 || value.d > 96000) fail(`${label} needs a nonnegative rational beat.`); return midiRational(value); }
const publicBeat = q => { const value = { n: Number(q.n), d: Number(q.d) }; if (!Number.isSafeInteger(value.n) || !Number.isSafeInteger(value.d)) fail('A derived beat exceeds safe storage.'); return value; };
function numericRange(value, label, min, max) { object(value, ['minimum', 'maximum', 'intent'], label); text(value.intent, `${label} intent`); if (![value.minimum, value.maximum].every(x => typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max) || value.maximum < value.minimum) fail(`${label} needs ordered bounds in [${min},${max}].`); }
function canonicalReference(reference,{wholeSource=false}={}) {
  if (!reference || reference.kind !== 'audio' || !reference.audioObservationSet) fail('Semantic progression requires a retained native audio observation reference, not an owner label or transcription.');
  const { id: _id, contentHash, createdAt: _createdAt, ...snapshot } = reference;
  id(reference.id, 'Reference ID'); sha(contentHash, 'Reference hash');
  if (hash(snapshot) !== contentHash) fail('Immutable reference content changed.');
  const set = validateAudioObservationSet(reference.audioObservationSet, { snapshot: reference });
  if (set.schemaVersion !== 3 || set.execution.evidenceClass !== 'app_native_provider' || set.qualification !== 'app_native_receipt_musically_unqualified' || set.claims.nativeAudioRequestAccepted !== true || set.claims.audioBytesSubmittedToProvider !== true) fail('Semantic mapping needs the app-native listening receipt; fixtures and owner guidance cannot stand in for listening.');
  // Context-aware listening explicitly distinguishes observed development from
  // a stable or unresolved recording. A request for a climax is not evidence
  // for one, and the downstream two-stage contract cannot manufacture it.
  if (!wholeSource && set.semanticAssessment && set.semanticAssessment.status !== 'observed_development')
    throw new HttpError(409, set.semanticAssessment.status === 'no_distinct_development' ? 'semantic_source_no_distinct_development' : 'semantic_source_progression_unresolved',
      'The saved listener result did not establish distinct source development for a faithful musical mapping. Its observations and uncertainty are retained; no source phases or music were invented.');
  return { reference, set };
}
function referenceIndex(references, referenceIds,options={}) {
  if (!Array.isArray(references)) fail('Load immutable references before mapping source stages.');
  unique(referenceIds, 'Required semantic references');
  const index = new Map();
  for (const referenceId of referenceIds) {
    const matches = references.filter(r => r.id === referenceId);
    if (matches.length !== 1) fail('A required semantic reference is absent or ambiguous.');
    index.set(referenceId, canonicalReference(matches[0],options));
  }
  if (new Set([...index.values()].map(({ set }) => set.identity.songId.toLowerCase())).size > 1) fail('Semantic sources must belong to one Song.');
  return index;
}
function sourceEvidence(reference, set, observationIds) {
  const observations = observationIds.map(observationId => {
    const observation = set.observations.find(x => x.id === observationId);
    if (!observation) fail('A stage cites an absent native observation; owner guidance is not an acoustic observation.');
    if (set.semanticAssessment && !set.semanticAssessment.observationIds.includes(observationId)) fail('A mapped stage must cite the retained temporal assessment, not unrelated whole-window properties.');
    return { observationId, observationHash: hash(observation), category: observation.category, observedDescription: observation.description, sourceWindowId: observation.sourceWindowId, sourceTimeEstimate: clone(observation.sourceTimeEstimate), timingToleranceMs: observation.timingToleranceMs, confidence: clone(observation.confidence), alternatives: clone(observation.alternatives) };
  });
  return { referenceContentHash: reference.contentHash, observationSetId: set.identity.observationSetId, observationSetHash: set.contentHash, originalSha256: set.source.originalSha256, selectedSamples: clone(set.source.selectedSamples), sampleRateHz: set.source.sampleRateHz, sourceTimeEstimate: { startSeconds: Math.min(...observations.map(x => x.sourceTimeEstimate.startSeconds)), endSeconds: Math.max(...observations.map(x => x.sourceTimeEstimate.endSeconds)), origin: 'source', precision: 'model_estimate' }, timingToleranceMs: Math.max(...observations.map(x => x.timingToleranceMs)), observations };
}
/** Fresh request context only. Selection is compiler-owned; provider text cannot add sources. */
export function semanticSourceMappingContext({ references, referenceIds, sourceListeningContext } = {}) {
  if(sourceListeningContext?.version==='audio-plan-source-listening-v2')return wholeSourceMappingContext({references,referenceIds,sourceListeningContext});
  list(referenceIds, 'Required semantic references', 1, 16);
  const index = referenceIndex(references, referenceIds);
  return { version: SEMANTIC_SOURCE_MAPPING_VERSION, requiredReferenceIds: clone(referenceIds), exact: false, limitations: clone(limitations), sources: [...index].map(([referenceId, { reference, set }]) => ({ referenceId, referenceContentHash: reference.contentHash, observationSetHash: set.contentHash, ownerGuidance: { observations: reference.observations ?? null, intendedRole: reference.intendedRole ?? null, evidenceKind: 'owner_supplied_context_not_acoustic_fact' }, source: clone(set.source), coverage: clone(set.coverage), ...(set.semanticAssessment ? { temporalAssessment: clone(set.semanticAssessment), mappingEvidenceRule: 'Use only the cited time-local assessment observations for stages. Retain its uncertainty; owner labels do not establish physiology or acoustic facts.' } : {}), observations: set.observations.map(x => ({ observationId: x.id, category: x.category, description: x.description, sourceTimeEstimate: clone(x.sourceTimeEstimate), timingToleranceMs: x.timingToleranceMs, confidence: clone(x.confidence), alternatives: clone(x.alternatives) })) })) };
}
export const semanticSourceMappingInstructions = 'For this fresh request, write semanticSourceMapping with at least two ordered stages for each required semantic reference. Choose only native observation IDs in semanticSourceMappingContext. Meaning is an uncertain musical interpretation under the separate owner context, not physiological proof. Copy no source hashes, estimated times, tolerances or binding facts: return null for sourceEvidence, binding, limitations and contentHash; the compiler binds those to retained evidence. Map each stage to actual occurrence IDs and absolute Plan beat ranges, with affected partIds. Rhythm targets count distinct non-tied attacks per beat over the affected parts; articulation targets are mean written sounding-event duration in beats, not an acoustic technique guarantee; intensity targets are mean effective MIDI velocity. Tempo targets must agree with the Plan tempo map. Declare each later stage’s musical change against its previous stage of that source. Do not merely describe development: author changes in rhythm, tempo, note lengths or dynamics. Use timingMode relative unless the written stage durations support one proportional stretch within retained source timing uncertainty; never promise exact synchronization. Retain originals and keep the mapped referenceUses exact=false with empty exact placements.';

export const semanticWholeSourceMappingInstructions = 'WHOLE-SOURCE SEMANTIC MAPPING v2. Assess each complete original sourceGroup across all its ordered native observation windows. Windows are transport boundaries, not separate originals or mandatory musical phases. Return one sourceAssessments entry per sourceKey, retaining observed_development, no_distinct_development or unresolved with rationale and explicit uncertainties. observationCitations must include every window reference in its original order and actual local observation IDs cited by that window’s temporal assessment. Stable windows may establish a sustained baseline or contribute to change across window boundaries; do not invent two stages per window. A one-window no_distinct_development result cannot become observed development, and unresolved native temporal evidence remains unresolved. If the complete evidence cannot support meaningful development, return that finding and no invented stages; music cannot proceed under an unsupported mapping. For observed development, provide at least two distinct, source-time-ordered stages per ORIGINAL sourceKey, with one native referenceId and its actual local observationIds for each stage. Keep every required referenceUse exact=false with empty placements, including stable windows without a stage. Return sourceEvidence, binding, limitations and contentHash as null; the compiler binds original identities, frame coverage and source-global estimated times. Never offset observation times again. Interpret meaning under owner guidance, not as physiology or fact. Map real changes to actual occurrence IDs and absolute Plan beat ranges and affected partIds. Rhythm is distinct non-tied attacks per beat; articulation is mean written sounding-event duration in beats; intensity is mean effective MIDI velocity; tempo agrees with the Plan tempo map. For EVERY stage, set minimum and maximum of EACH rhythm, tempo, articulation and intensity target to concrete numeric bounds with minimum at most maximum; these are musical commitments for later written notes, not fields to leave at 0 or placeholders. Tempo bounds are BPM in [10,600] and must include every Plan tempoMap BPM active at any beat inside that stage’s destination beat ranges, including rests; exclude segments outside all of its destinations. Choose intended rhythm, articulation and intensity bounds that agree with their intent prose and the later notes the Plan calls for. A 0–0 rhythm range can describe a sustained stage without new attacks; 0–0 articulation or intensity ranges describe written silence only. Never output all four target ranges as 0–0 for a sounding stage. A later stage’s development.fromStageId refers to the preceding stage of its ORIGINAL even across references. Numeric target changes must agree with declared development directions; do not claim an increase or decrease while copying unchanged numeric ranges. Author the declared changes instead of merely describing them. Use relative timing unless a single proportional stretch per original fits source timing uncertainty. Output duration remains an independent musical choice, not the source duration. Never claim waveform synchronization or artist acceptance.';

function validateWholeSourceGroups(groups,index,required) {
  list(groups,'Complete semantic originals',1,16);unique(groups.map(group=>group.sourceKey),'Complete semantic original keys');
  if(new Set(groups.map(group=>group.originalSource?.assetId?.toLowerCase())).size!==groups.length)fail('Declare each semantic original once, with all of its transport windows.');
  if(stableJson(groups.flatMap(group=>group.referenceIds))!==stableJson(required))fail('Complete semantic groups must retain every admitted window exactly once in original order.');
  for(const group of groups){
    object(group,['sourceKey','originalSource','referenceIds','coverage','windows'],'Complete semantic original');
    id(group.sourceKey,'Original source key');unique(list(group.referenceIds,'Original window references',1,16),'Original window references');
    const original=group.originalSource;object(original,['assetId','sha256','sampleRateHz','sampleCount','channels','regionId','startSample','endSample'],'Original source identity');
    id(original.assetId,'Original asset');sha(original.sha256,'Original audio hash');
    if(![original.startSample,original.endSample,original.sampleRateHz,original.sampleCount].every(Number.isSafeInteger)||original.startSample<0||original.endSample<=original.startSample
      ||original.endSample>original.sampleCount||original.sampleRateHz<8000||original.sampleRateHz>48000||![1,2].includes(original.channels))fail('Complete semantic source has invalid immutable decoded bounds.');
    if(original.regionId!==null)id(original.regionId,'Owner-selected region');
    const range=value=>({startSample:value.startSample,endSample:value.endSample,sampleRateHz:value.sampleRateHz}),windows=list(group.windows,'Complete semantic windows',1,16);
    if(windows.length!==group.referenceIds.length)fail('Every original window requires its own immutable listening reference.');
    let cursor=original.startSample,contextHash=null;
    for(const [position,window] of windows.entries()){
      object(window,['index','source','referenceId','referenceContentHash','observationSetHash','temporalAssessment'],'Semantic window');
      if(window.index!==position||window.referenceId!==group.referenceIds[position]||!Number.isSafeInteger(window.source?.endSample)||window.source.startSample!==cursor
        ||window.source.endSample<=cursor||window.source.endSample>original.endSample||window.source.endSample-cursor>120*original.sampleRateHz)
        fail('Semantic windows must cover the original exactly, contiguously and in order.');
      const expected={...clone(original),startSample:cursor,endSample:window.source.endSample,
        regionId:cursor===original.startSample&&window.source.endSample===original.endSample?original.regionId:null};
      if(hash(window.source)!==hash(expected))fail('A semantic window changed its original asset, decoded format or owner range.');
      sha(window.referenceContentHash,'Window reference hash');sha(window.observationSetHash,'Window observation set hash');
      const assessment=window.temporalAssessment;
      if(!assessment||!['observed_development','no_distinct_development','unresolved'].includes(assessment.status))fail('Whole-source semantic mapping requires context-aware native assessment for every window.');
      sha(assessment.contextSha256,'Window listening context');
      if(contextHash!==null&&contextHash!==assessment.contextSha256)fail('One original cannot mix different semantic listening guidance.');contextHash=assessment.contextSha256;
      if(index){const retained=index.get(window.referenceId);if(!retained)fail('A whole-source window reference is missing.');const {reference,set}=retained;
        if(reference.contentHash!==window.referenceContentHash||set.contentHash!==window.observationSetHash||set.source.originalAssetId!==original.assetId
          ||set.source.originalSha256!==original.sha256||set.source.sampleRateHz!==original.sampleRateHz
          ||String(set.source.selectedSamples.startSample)!==String(window.source.startSample)||String(set.source.selectedSamples.endSample)!==String(window.source.endSample)
          ||set.coverage.truncation||set.coverage.uncoveredWindows.length||hash(set.semanticAssessment)!==hash(assessment))fail('Complete semantic window evidence differs from its original native receipt.');}
      cursor=window.source.endSample;
    }
    const coverage=group.coverage;
    if(cursor!==original.endSample||coverage?.completeOriginalSelection!==true||coverage.uncoveredWindows?.length!==0||hash(coverage.originalSelection)!==hash(range(original))
      ||hash(coverage.requiredWindows)!==hash(windows.map(window=>({index:window.index,...range(window.source)})))
      ||hash(coverage.listenedWindows)!==hash(windows.map(window=>({index:window.index,...range(window.source),referenceId:window.referenceId,observationSetSha256:window.observationSetHash}))))
      fail('Semantic source mapping requires complete original transport coverage, never a representative excerpt.');
  }
  return clone(groups);
}

function wholeSourceMappingContext({references,referenceIds,sourceListeningContext}) {
  const context=sourceListeningContext;
  if(context?.version!=='audio-plan-source-listening-v2'||context.completeOriginalSelections!==true||context.originalsPreserved!==true)
    fail('Fresh whole-source mapping requires the exact complete-source listening context.');
  sha(context.listeningReceiptSha256,'Complete-source listening receipt');
  const required=list(referenceIds,'Required semantic references',1,16),index=referenceIndex(references,required,{wholeSource:true});
  const groups=list(context.sources,'Complete listening source groups',1,16).filter(group=>group.semanticProgression).map(group=>({sourceKey:group.sourceKey,
    originalSource:clone(group.originalSource),referenceIds:clone(group.referenceIds),coverage:clone(group.coverage),windows:group.windows.map(window=>({index:window.index,
      source:clone(window.source),referenceId:window.referenceId,referenceContentHash:window.referenceContentHash,observationSetHash:window.observationSetSha256,
      temporalAssessment:clone(window.semanticAssessment??null)}))}));
  validateWholeSourceGroups(groups,index,required);
  return {version:WHOLE_SEMANTIC_SOURCE_MAPPING_VERSION,requiredReferenceIds:clone(required),sourceListeningReceiptSha256:context.listeningReceiptSha256,
    sourceGroups:groups,exact:false,limitations:clone(limitations),sources:[...index].map(([referenceId,{reference,set}])=>({referenceId,referenceContentHash:reference.contentHash,
      observationSetHash:set.contentHash,sourceKey:groups.find(group=>group.referenceIds.includes(referenceId)).sourceKey,
      source:clone(set.source),coverage:clone(set.coverage),temporalAssessment:clone(set.semanticAssessment),
      ownerGuidance:{observations:reference.observations??null,intendedRole:reference.intendedRole??null,evidenceKind:'owner_supplied_context_not_acoustic_fact'},
      observations:set.observations.filter(item=>item.category!=='speech').map(item=>({observationId:item.id,citationId:`${referenceId}:${item.id}`,category:item.category,
        description:item.description,sourceTimeEstimate:clone(item.sourceTimeEstimate),timingToleranceMs:item.timingToleranceMs,confidence:clone(item.confidence),alternatives:clone(item.alternatives)}))}))};
}

function validateWholeSourceAssessments(assessments,groups,index,{requireDevelopment=false}={}) {
  list(assessments,'Complete-source assessments',groups.length,groups.length);
  if(stableJson(assessments.map(item=>item.sourceKey))!==stableJson(groups.map(group=>group.sourceKey)))fail('Assess every complete semantic original once in admitted order.');
  for(const [position,assessment] of assessments.entries()){
    object(assessment,['sourceKey','status','observationCitations','rationale','uncertainties'],'Complete-source assessment');
    if(!['observed_development','no_distinct_development','unresolved'].includes(assessment.status))fail('Preserve an explicit supported, stable or unresolved source finding.');
    text(assessment.rationale,'Complete-source assessment rationale');list(assessment.uncertainties,'Complete-source uncertainties',1,16).forEach(value=>text(value,'Complete-source uncertainty'));
    const group=groups[position],citations=list(assessment.observationCitations,'Complete-source evidence',group.referenceIds.length,group.referenceIds.length),observed=[];
    if(stableJson(citations.map(item=>item.referenceId))!==stableJson(group.referenceIds))fail('Whole-source assessment cannot omit or reorder a stable or unresolved source window.');
    for(const [windowIndex,citation] of citations.entries()){
      object(citation,['referenceId','observationIds'],'Complete-source window citation');const window=group.windows[windowIndex];
      unique(list(citation.observationIds,'Assessment observations',window.temporalAssessment.status==='unresolved'?0:1,64),'Assessment observations');
      if(citation.observationIds.some(id=>!window.temporalAssessment.observationIds.includes(id)))fail('Whole-source assessment cites evidence outside the actual native temporal assessment.');
      if(index)for(const observationId of citation.observationIds){const observation=index.get(citation.referenceId).set.observations.find(item=>item.id===observationId);
        if(!observation||observation.category==='speech')fail('Whole-source temporal evidence is missing or excluded.');observed.push(observation);}
    }
    const unresolved=group.windows.some(window=>window.temporalAssessment.status==='unresolved');
    if(assessment.status==='observed_development'){
      if(unresolved||group.windows.length===1&&group.windows[0].temporalAssessment.status!=='observed_development')
        throw new HttpError(409,'semantic_source_progression_unresolved','The saved native assessment does not support claimed whole-source development. Its stable or unresolved finding remains retained; no music was created.');
      if(citations.reduce((count,item)=>count+item.observationIds.length,0)<2)fail('Whole-source development requires at least two real time-local observations.');
      let previous=null;const ranges=new Set();
      for(const observation of observed){const time=observation.sourceTimeEstimate;
        if(previous&&(time.startSeconds<previous.startSeconds||time.endSeconds<previous.endSeconds)||ranges.has(hash(time)))fail('Whole-source development citations must have distinct ordered source-global estimates.');
        ranges.add(hash(time));previous=time;}
    }
    if(requireDevelopment&&assessment.status!=='observed_development')throw new HttpError(409,
      assessment.status==='no_distinct_development'?'semantic_source_no_distinct_development':'semantic_source_progression_unresolved',
      'The retained complete-source assessment did not establish supported musical development. Its observations and uncertainty remain saved; no source phases or music were invented.');
  }
}

export function semanticSourceMappingResponseSchema({ context } = {}) {
  const obj = properties => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) });
  const str = { type: 'string' }, number = { type: 'number' }, nullable = { type: 'null' };
  const array = items => ({ type: 'array', items });
  const q = obj({ n: { type: 'integer' }, d: { type: 'integer' } });
  const range = obj({ minimum: number, maximum: number, intent: str });
  const refs = context?.sources?.map(source => obj({ referenceId: { type: 'string', enum: [source.referenceId] }, observationIds: array({ type: 'string', enum: source.observations.map(x => x.observationId) }, 1, 64) }));
  const choice = refs?.length ? (refs.length === 1 ? refs[0] : { anyOf: refs }) : obj({ referenceId: str, observationIds: array(str, 1, 64) });
  const schema=obj({ version: { type: 'string', enum: [SEMANTIC_SOURCE_MAPPING_VERSION] }, exact: { type: 'boolean', enum: [false] }, timingMode: { type: 'string', enum: ['relative', 'proportionally_stretched'] }, binding: nullable, limitations: nullable, contentHash: nullable, stages: array(obj({ id: str, semanticInterpretation: str, uncertainty: array(str, 1, 16), source: choice, sourceEvidence: nullable, destinations: array(obj({ occurrenceId: str, startBeat: q, endBeat: q, partIds: array(str, 1, 64) }), 1, 128), targets: obj({ rhythm: range, tempo: range, articulation: range, intensity: range }), development: obj({ fromStageId: { type: ['string', 'null'] }, changes: array(obj({ dimension: { type: 'string', enum: dimensions }, direction: { type: 'string', enum: ['increase', 'decrease', 'change', 'hold'] } }), 0, 4), intent: str }) }), 2, 64) });
  if(context?.version===WHOLE_SEMANTIC_SOURCE_MAPPING_VERSION){
    // Azure strict structured outputs supports descriptions, not numeric
    // minimum/maximum schema keywords. Keep the server validator authoritative.
    const targetDescriptions={
      rhythm:'Concrete intended minimum and maximum distinct non-tied attacks per beat in the mapped parts. Zero is possible for a sustained passage with no new attacks, not a placeholder.',
      tempo:'Concrete lowest and highest BPM of every Plan tempoMap segment active at any beat inside this stage’s destinations, including rests. Exclude only segments outside all destinations. Both bounds must be 10–600, ordered, and never zero.',
      articulation:'Concrete intended mean duration of written sounding events in quarter-note beats. Zero is only for written silence, not an unknown value.',
      intensity:'Concrete intended mean effective MIDI velocity of written sounding events. Zero is only for written silence, not an unknown value.'
    };
    const targets=schema.properties.stages.items.properties.targets.properties;
    for(const [dimension,description] of Object.entries(targetDescriptions))targets[dimension]={...targets[dimension],description};
    schema.properties.version.enum=[WHOLE_SEMANTIC_SOURCE_MAPPING_VERSION];
    schema.properties.sourceAssessments=array(obj({sourceKey:{type:'string',enum:context.sourceGroups.map(group=>group.sourceKey)},
      status:{type:'string',enum:['observed_development','no_distinct_development','unresolved']},observationCitations:array(choice),rationale:str,uncertainties:array(str)}));
    schema.required.push('sourceAssessments');
  }
  return schema;
}
function validateStageShape(stage) {
  object(stage, ['id', 'semanticInterpretation', 'uncertainty', 'source', 'sourceEvidence', 'destinations', 'targets', 'development'], 'Stage');
  id(stage.id, 'Stage ID'); text(stage.semanticInterpretation, 'Semantic interpretation'); list(stage.uncertainty, 'Stage uncertainty', 1, 16).forEach(x => text(x, 'Uncertainty'));
  object(stage.source, ['referenceId', 'observationIds'], 'Stage source'); id(stage.source.referenceId, 'Stage reference'); unique(list(stage.source.observationIds, 'Stage observations', 1, 64), 'Stage observations');
  object(stage.targets, dimensions, 'Stage targets');
  numericRange(stage.targets.rhythm, 'Rhythmic attack density', 0, 1024); numericRange(stage.targets.tempo, 'Tempo', 10, 600); numericRange(stage.targets.articulation, 'Written articulation duration', 0, 100000); numericRange(stage.targets.intensity, 'Written intensity (zero only for written silence)', 0, 127);
  object(stage.development, ['fromStageId', 'changes', 'intent'], 'Stage development'); text(stage.development.intent, 'Development intent');
  list(stage.development.changes, 'Development changes', 0, 4).forEach(x => { object(x, ['dimension', 'direction'], 'Development change'); if (!dimensions.includes(x.dimension) || !['increase', 'decrease', 'change', 'hold'].includes(x.direction)) fail('Unsupported musical development axis/direction.'); });
  if (new Set(stage.development.changes.map(x => x.dimension)).size !== stage.development.changes.length) fail('Development axes must be unique.');
}
function mappingBody(value) { const body = clone(value); delete body.contentHash; return body; }
/** Compile only a new provider response, preserving the raw response upstream. Never migrate retained mapping bytes. */
export function compileSemanticSourceMapping(value, { plan, references, requiredReferenceIds, sourceListeningContext } = {}) {
  const whole=value?.version===WHOLE_SEMANTIC_SOURCE_MAPPING_VERSION;
  if(sourceListeningContext?.version==='audio-plan-source-listening-v2'&&!whole)fail('Fresh complete-source authoring cannot downgrade to the historical per-window mapping contract.');
  object(value, ['version', 'exact', 'timingMode', 'binding', 'limitations', 'contentHash', 'stages',...(whole?['sourceAssessments']:[])], 'Fresh semantic mapping');
  if (value.binding !== null || value.limitations !== null || value.contentHash !== null) fail('Fresh mapping binding, limitations and contentHash are compiler-owned and must be null.');
  const index = referenceIndex(references, list(requiredReferenceIds, 'Required semantic references', 1, 16),{wholeSource:whole});
  const grouped=whole?wholeSourceMappingContext({references,referenceIds:requiredReferenceIds,sourceListeningContext}):null;
  if(grouped)validateWholeSourceAssessments(value.sourceAssessments,grouped.sourceGroups,index,{requireDevelopment:true});
  const compiled = clone(value);
  compiled.stages = list(value.stages, 'Semantic stages', 2, 64).map(stage => {
    validateStageShape(stage); if (stage.sourceEvidence !== null) fail('Fresh sourceEvidence is compiler-owned and must be null.');
    const source = index.get(stage.source.referenceId); if (!source) fail('A stage chose a reference outside the fresh admitted semantic source set.');
    return { ...clone(stage), sourceEvidence: sourceEvidence(source.reference, source.set, stage.source.observationIds) };
  });
  compiled.binding = { requiredReferenceIds: clone(requiredReferenceIds), references: [...index].map(([referenceId, { reference, set }]) => ({ referenceId, contentHash: reference.contentHash, observationSetHash: set.contentHash })),
    ...(grouped?{sourceListeningReceiptSha256:grouped.sourceListeningReceiptSha256,sourceGroups:clone(grouped.sourceGroups)}:{}) };
  compiled.limitations = clone(limitations); compiled.contentHash = hash(mappingBody(compiled));
  return validateSemanticSourceMapping(compiled, { plan, references, requiredReferenceIds,sourceListeningContext });
}
/** Retained canonical mappings can be shape/hash validated without inventing or upgrading old contracts. */
export function validateSemanticSourceMapping(value, { plan, references = null, requiredReferenceIds = null, sourceListeningContext = null } = {}) {
  const whole=value?.version===WHOLE_SEMANTIC_SOURCE_MAPPING_VERSION;
  if(sourceListeningContext?.version==='audio-plan-source-listening-v2'&&!whole)fail('The retained mapping no longer uses its complete-source contract.');
  object(value, ['version', 'exact', 'timingMode', 'binding', 'limitations', 'contentHash', 'stages',...(whole?['sourceAssessments']:[])], 'Semantic mapping');
  if (![SEMANTIC_SOURCE_MAPPING_VERSION,WHOLE_SEMANTIC_SOURCE_MAPPING_VERSION].includes(value.version) || value.exact !== false || !['relative', 'proportionally_stretched'].includes(value.timingMode) || stableJson(value.limitations) !== stableJson(limitations)) fail('Semantic mapping must preserve the supported uncertain, non-exact contract.');
  sha(value.contentHash, 'Mapping hash'); if (hash(mappingBody(value)) !== value.contentHash) fail('Semantic mapping content changed.');
  object(value.binding, ['requiredReferenceIds', 'references',...(whole?['sourceListeningReceiptSha256','sourceGroups']:[])], 'Semantic binding');
  const required = list(value.binding.requiredReferenceIds, 'Required semantic references', 1, 16); unique(required, 'Required semantic references');
  if (requiredReferenceIds && stableJson(required) !== stableJson(requiredReferenceIds)) fail('Semantic mapping differs from the fresh admitted required source set.');
  list(value.binding.references, 'Bound sources', 1, 16).forEach(x => { object(x, ['referenceId', 'contentHash', 'observationSetHash'], 'Source binding'); id(x.referenceId, 'Reference ID'); sha(x.contentHash, 'Reference hash'); sha(x.observationSetHash, 'Observation hash'); });
  if (stableJson(value.binding.references.map(x => x.referenceId)) !== stableJson(required)) fail('Bound sources must exactly follow the required references.');
  const index = references ? referenceIndex(references, required,{wholeSource:whole}) : null;
  const groups=whole?validateWholeSourceGroups(value.binding.sourceGroups,index,required):null;
  if(whole){
    sha(value.binding.sourceListeningReceiptSha256,'Complete-source listening receipt');
    if(sourceListeningContext){const expected=wholeSourceMappingContext({references,referenceIds:required,sourceListeningContext});
      if(expected.sourceListeningReceiptSha256!==value.binding.sourceListeningReceiptSha256||hash(expected.sourceGroups)!==hash(groups))fail('The mapped complete-source listening context changed.');}
    validateWholeSourceAssessments(value.sourceAssessments,groups,index,{requireDevelopment:true});
    if(required.some(referenceId=>!plan?.referenceUses?.some(use=>use.referenceId===referenceId&&use.exact===false&&use.placements?.length===0)))fail('Every original semantic window must remain a non-exact reference use, including stable windows without a separate stage.');
  }
  const groupForReference=referenceId=>whole?groups.find(group=>group.referenceIds.includes(referenceId)).sourceKey:referenceId;
  const planSongId = plan?.ownerInput?.provenance?.songId;
  if (index && planSongId && [...index.values()].some(({ set }) => set.identity.songId.toLowerCase() !== planSongId.toLowerCase())) fail('Semantic source evidence belongs to a different Song than the retained owner request.');
  if (!plan || !Array.isArray(plan.occurrences) || !Array.isArray(plan.parts) || !Array.isArray(plan.tempoMap)) fail('Map stages onto an actual musical Plan.');
  unique(list(value.stages, 'Semantic stages', 2, 64).map(x => x.id), 'Stage IDs');
  const previousBySource = new Map(); let lastDestinationEnd = null;
  for (const stage of value.stages) {
    validateStageShape(stage);
    const binding = value.binding.references.find(x => x.referenceId === stage.source.referenceId); if (!binding) fail('Unadmitted semantic source.');
    const evidence = stage.sourceEvidence;
    object(evidence, ['referenceContentHash', 'observationSetId', 'observationSetHash', 'originalSha256', 'selectedSamples', 'sampleRateHz', 'sourceTimeEstimate', 'timingToleranceMs', 'observations'], 'Bound stage evidence');
    if (evidence.referenceContentHash !== binding.contentHash || evidence.observationSetHash !== binding.observationSetHash) fail('Stage evidence differs from the bound reference.');
    sha(evidence.originalSha256, 'Original hash'); id(evidence.observationSetId, 'Observation set ID');
    object(evidence.selectedSamples, ['startSample', 'endSample'], 'Selected samples');
    if (![evidence.selectedSamples.startSample, evidence.selectedSamples.endSample].every(x => typeof x === 'string' && /^(0|[1-9]\d*)$/.test(x) && BigInt(x) <= BigInt(Number.MAX_SAFE_INTEGER)) || BigInt(evidence.selectedSamples.endSample) <= BigInt(evidence.selectedSamples.startSample) || !Number.isSafeInteger(evidence.sampleRateHz) || evidence.sampleRateHz < 8000 || evidence.sampleRateHz > 48000) fail('Invalid source bounds.');
    const selectedStart = Number(evidence.selectedSamples.startSample) / evidence.sampleRateHz, selectedEnd = Number(evidence.selectedSamples.endSample) / evidence.sampleRateHz;
    const validateEstimate = range => { object(range, ['startSeconds', 'endSeconds', 'origin', 'precision'], 'Source estimate'); if (range.origin !== 'source' || range.precision !== 'model_estimate' || !Number.isFinite(range.startSeconds) || !Number.isFinite(range.endSeconds) || range.startSeconds < selectedStart - 1e-9 || range.endSeconds > selectedEnd + 1e-9 || range.endSeconds <= range.startSeconds) fail('Estimated stage lies outside the listened source.'); };
    validateEstimate(evidence.sourceTimeEstimate);
    list(evidence.observations, 'Bound observations', 1, 64).forEach(x => {
      object(x, ['observationId', 'observationHash', 'category', 'observedDescription', 'sourceWindowId', 'sourceTimeEstimate', 'timingToleranceMs', 'confidence', 'alternatives'], 'Bound observation');
      id(x.observationId, 'Observation ID'); sha(x.observationHash, 'Observation hash'); text(x.observedDescription, 'Native observation'); text(x.category, 'Native category'); id(x.sourceWindowId, 'Source window'); validateEstimate(x.sourceTimeEstimate);
      if (!Number.isFinite(x.timingToleranceMs) || x.timingToleranceMs < 1 || x.timingToleranceMs > (selectedEnd - selectedStart) * 1000 + 1) fail('Native timing tolerance is invalid.');
      object(x.confidence, ['value', 'calibrated'], 'Native confidence'); if (x.confidence.calibrated !== false || x.confidence.value !== null && (!Number.isFinite(x.confidence.value) || x.confidence.value < 0 || x.confidence.value > 1)) fail('Native confidence is uncalibrated.'); list(x.alternatives, 'Alternatives', 0, 8).forEach(a => text(a, 'Alternative'));
    });
    if (stableJson(evidence.observations.map(x => x.observationId)) !== stableJson(stage.source.observationIds) || evidence.sourceTimeEstimate.startSeconds !== Math.min(...evidence.observations.map(x => x.sourceTimeEstimate.startSeconds)) || evidence.sourceTimeEstimate.endSeconds !== Math.max(...evidence.observations.map(x => x.sourceTimeEstimate.endSeconds)) || evidence.timingToleranceMs !== Math.max(...evidence.observations.map(x => x.timingToleranceMs))) fail('Stage source envelope differs from its cited observations.');
    if (index) { const { reference, set } = index.get(stage.source.referenceId); if (stableJson(evidence) !== stableJson(sourceEvidence(reference, set, stage.source.observationIds))) fail('Stage source evidence differs from immutable native observations.'); }
    if(whole){const assessment=value.sourceAssessments.find(item=>item.sourceKey===groupForReference(stage.source.referenceId));
      const citation=assessment.observationCitations.find(item=>item.referenceId===stage.source.referenceId);
      if(!citation||stage.source.observationIds.some(id=>!citation.observationIds.includes(id)))fail('Each source stage must cite its complete-source assessment evidence.');}
    const prior = previousBySource.get(groupForReference(stage.source.referenceId));
    if (prior) {
      const a = prior.sourceEvidence.sourceTimeEstimate, b = evidence.sourceTimeEstimate;
      if (b.startSeconds < a.startSeconds || b.endSeconds < a.endSeconds || b.startSeconds === a.startSeconds && b.endSeconds === a.endSeconds) fail('Stages must progress in source-time order; uncertain overlap is allowed but duplicate/backward stages are not.');
      if (stage.development.fromStageId !== prior.id || !stage.development.changes.some(x => x.direction !== 'hold')) fail('Each later source stage must declare actual musical development from its preceding stage.');
    } else if (stage.development.fromStageId !== null || stage.development.changes.length) fail('The first source stage establishes a baseline, not invented prior evidence.');
    previousBySource.set(groupForReference(stage.source.referenceId), stage);
    const use = plan.referenceUses?.find(x => x.referenceId === stage.source.referenceId);
    if (!use || use.exact !== false || use.placements?.length) fail('Semantic audio stages are advisory non-exact reference uses, not exact note placements.');
    for (const destination of list(stage.destinations, 'Stage destinations', 1, 128)) {
      object(destination, ['occurrenceId', 'startBeat', 'endBeat', 'partIds'], 'Stage destination');
      const occurrence = plan.occurrences.find(x => x.id === destination.occurrenceId); if (!occurrence) fail('Destination occurrence is absent from the actual form.');
      const start = beat(destination.startBeat, 'Destination start'), end = beat(destination.endBeat, 'Destination end'), occurrenceStart = beat(occurrence.startBeat, 'Occurrence start'), occurrenceEnd = midiAdd(occurrenceStart, beat(occurrence.durationBeats, 'Occurrence duration'));
      if (midiCmp(end, start) <= 0 || midiCmp(start, occurrenceStart) < 0 || midiCmp(end, occurrenceEnd) > 0 || lastDestinationEnd && midiCmp(start, lastDestinationEnd) < 0) fail('Destination spans must fit actual occurrences in ordered nonoverlapping song time.');
      lastDestinationEnd = end; unique(list(destination.partIds, 'Destination parts', 1, 64), 'Destination parts');
      if (destination.partIds.some(partId => !plan.parts.some(p => p.id === partId) || !occurrence.requiredPartIds.includes(partId))) fail('Mapped musical parts must actually be required in their destination.');
      const tempos = tempoSegments(plan, start, end);
      if (!tempos.length || tempos.some(x => x.bpm < stage.targets.tempo.minimum || x.bpm > stage.targets.tempo.maximum)) fail('Stage tempo target contradicts the actual Plan tempo map.');
    }
  }
  const requiredSources=whole?groups.map(group=>group.sourceKey):required;
  if (requiredSources.some(sourceKey => value.stages.filter(x => groupForReference(x.source.referenceId) === sourceKey).length < 2)) fail(whole?'Each complete semantic original needs at least two supported developmental stages, not two stages per transport window.':'Each required semantic reference needs at least two observed developmental stages.');
  // Adjacent developmental stages may share uncertain native observations.
  // Shared citations are not independent evidence; distinct ordered source
  // envelopes and declared musical development are enforced above.
  // A proportional intent must be possible within the retained native timing
  // uncertainty. Relative mode deliberately does not impose a uniform stretch.
  if (value.timingMode === 'proportionally_stretched') for (const referenceId of requiredSources) {
    let lower = 0, upper = Infinity;
    for (const stage of value.stages.filter(x => groupForReference(x.source.referenceId) === referenceId)) {
      const range = stage.sourceEvidence.sourceTimeEstimate, tolerance = stage.sourceEvidence.timingToleranceMs / 1000;
      const seconds = stage.destinations.reduce((sum, d) => sum + midiBeatNumber(renderedSeconds(plan, d.endBeat)) - midiBeatNumber(renderedSeconds(plan, d.startBeat)), 0);
      const duration = range.endSeconds - range.startSeconds;
      lower = Math.max(lower, seconds / (duration + 2 * tolerance));
      upper = Math.min(upper, duration > 2 * tolerance ? seconds / (duration - 2 * tolerance) : Infinity);
    }
    if (lower > upper + 1e-9) fail('Claimed proportional development is inconsistent with the source timing uncertainty; use an honest relative mapping instead.');
  }
  return clone(value);
}
function tempoSegments(score, start, end) {
  return score.tempoMap.flatMap((tempo, index) => {
    const at = midiRational(tempo.atBeat), next = index + 1 < score.tempoMap.length ? midiRational(score.tempoMap[index + 1].atBeat) : end;
    const a = midiCmp(at, start) > 0 ? at : start, b = midiCmp(next, end) < 0 ? next : end;
    return midiCmp(b, a) > 0 ? [{ atBeat: clone(tempo.atBeat), bpm: tempo.bpm, startBeat: publicBeat(a), endBeat: publicBeat(b) }] : [];
  });
}
/** Local ranges are derived, never asked from the model twice. */
export function semanticSourceUnitContext({ plan, occurrenceId, references = null } = {}) {
  if (!plan?.semanticSourceMapping) return null;
  const mapping = validateSemanticSourceMapping(plan.semanticSourceMapping, { plan, references });
  const occurrence = plan.occurrences.find(x => x.id === occurrenceId); if (!occurrence) fail('Unknown unit occurrence.');
  return { version: mapping.version, mappingHash: mapping.contentHash, exact: false, limitations: clone(limitations), stages: mapping.stages.flatMap(stage => {
    const destinations = stage.destinations.filter(x => x.occurrenceId === occurrenceId); if (!destinations.length) return [];
    return [{ ...clone(stage), destinations: destinations.map(d => ({ ...clone(d), localStartBeat: publicBeat(midiSub(midiRational(d.startBeat), midiRational(occurrence.startBeat))), localEndBeat: publicBeat(midiSub(midiRational(d.endBeat), midiRational(occurrence.startBeat))) })) }];
  }) };
}
/** Mechanical score evidence only: semantic correspondence and final sound still require listening. */
export function createSemanticSourceScoreConformance({ planDocument, composition, references } = {}) {
  const plan = planDocument?.musicalPlan ?? planDocument;
  if (!plan?.semanticSourceMapping) return null;
  const mapping = validateSemanticSourceMapping(plan.semanticSourceMapping, { plan, references });
  validateCompositionV3(composition);
  if (stableJson(compositionSourcePlan(composition)) !== stableJson(planDocument) || composition.sourceIntegrity.canonicalDocumentSha256 !== hash(planDocument)) fail('Score evidence must use the exact admitted Plan snapshot.');
  const summaries = new Map(), stages = [], firstTieEvents = new Map();
  const tieKey = event => JSON.stringify([event.voiceId, event.tieGroupId]);
  for (const event of composition.events) if (event.tieGroupId) { const key = tieKey(event), prior = firstTieEvents.get(key); if (!prior || midiCmp(midiRational(event.startBeat), midiRational(prior.startBeat)) < 0) firstTieEvents.set(key, event); }
  for (const stage of mapping.stages) {
    const selected = new Map(), clocks = [], tempos = []; let spanBeats = 0;
    for (const d of stage.destinations) {
      const start = midiRational(d.startBeat), end = midiRational(d.endBeat); spanBeats += midiBeatNumber(midiSub(end, start));
      for (const event of composition.events) if (event.occurrenceId === d.occurrenceId && d.partIds.includes(event.partId) && midiCmp(midiAdd(midiRational(event.startBeat), midiRational(event.durationBeats)), start) > 0 && midiCmp(midiRational(event.startBeat), end) < 0) selected.set(event.id, event);
      clocks.push({ occurrenceId: d.occurrenceId, startBeat: clone(d.startBeat), endBeat: clone(d.endBeat), scoreStartSeconds: renderedSeconds(composition, d.startBeat), scoreEndSeconds: renderedSeconds(composition, d.endBeat), timingBasis: 'score_clock_not_measured_audio_alignment' });
      tempos.push(...tempoSegments(composition, start, end));
    }
    const writtenEvents = [...selected.values()], events = writtenEvents.filter(event => event.kind !== 'rest'), attacks = events.filter(event => stage.destinations.some(d => d.occurrenceId === event.occurrenceId && d.partIds.includes(event.partId) && midiCmp(midiRational(event.startBeat), midiRational(d.startBeat)) >= 0 && midiCmp(midiRational(event.startBeat), midiRational(d.endBeat)) < 0) && (!event.tieGroupId || firstTieEvents.get(tieKey(event))?.id === event.id));
    const mean = values => values.length ? values.reduce((sum, x) => sum + x, 0) / values.length : 0;
    const metrics = { rhythm: attacks.length / spanBeats, tempo: tempos.reduce((sum, x) => sum + x.bpm * midiBeatNumber(midiSub(midiRational(x.endBeat), midiRational(x.startBeat))), 0) / spanBeats, articulation: mean(events.map(x => midiBeatNumber(midiRational(x.durationBeats)))), intensity: mean(events.map(x => x.velocity ?? (x.kind === 'chord' ? 82 : 96))) };
    const rangeChecks = dimensions.map(dimension => ({ dimension, metric: metrics[dimension], target: clone(stage.targets[dimension]), status: metrics[dimension] !== null && metrics[dimension] >= stage.targets[dimension].minimum - 1e-9 && metrics[dimension] <= stage.targets[dimension].maximum + 1e-9 ? 'met_in_score' : 'unmet_in_score' }));
    const prior = summaries.get(stage.development.fromStageId), changeChecks = stage.development.changes.map(change => {
      const before = prior?.[change.dimension] ?? null, after = metrics[change.dimension], delta = before === null || after === null ? null : after - before;
      const met = delta !== null && (change.direction === 'increase' ? delta > 1e-9 : change.direction === 'decrease' ? delta < -1e-9 : change.direction === 'change' ? Math.abs(delta) > 1e-9 : Math.abs(delta) <= 1e-9);
      return { ...clone(change), fromStageId: stage.development.fromStageId, before, after, delta, status: met ? 'met_in_score' : 'unmet_in_score' };
    });
    summaries.set(stage.id, metrics);
    stages.push({ stageId: stage.id, source: clone(stage.source), sourceEvidence: clone(stage.sourceEvidence), destinations: clone(stage.destinations), clocks, metrics, writtenEvidence: { events: writtenEvents.map(event => ({ eventId: event.id, kind: event.kind, eventHash: hash(event), partId: event.partId, startBeat: clone(event.startBeat), durationBeats: clone(event.durationBeats), effectiveVelocity: event.kind === 'rest' ? null : event.velocity ?? (event.kind === 'chord' ? 82 : 96), tiedContinuation: Boolean(event.tieGroupId && !attacks.includes(event)) })), tempoSegments: tempos, eventSetHash: hash(writtenEvents) }, rangeChecks, changeChecks, status: writtenEvents.length && [...rangeChecks, ...changeChecks].every(x => x.status === 'met_in_score') ? 'met_in_score' : 'unmet_in_score' });
  }
  const receipt = { version: 'semantic-source-score-conformance-v1', mappingHash: mapping.contentHash, planDocumentHash: hash(planDocument), compositionHash: hash(composition), stages, scoreStatus: stages.every(x => x.status === 'met_in_score') ? 'met_in_score' : 'unmet_in_score', audioStatus: 'not_evaluated', ownerAcceptance: 'not_evaluated', limitations: clone(limitations) };
  return { ...receipt, contentHash: hash(receipt) };
}

/** Ordinary musical direction for the current notation/style renderer, never a false audio-clock promise. */
export function semanticSourceRenderDirection(plan) {
  if (!plan?.semanticSourceMapping) return '';
  const mapping = validateSemanticSourceMapping(plan.semanticSourceMapping, { plan });
  const short = value => String(value).replace(/\s+/g, ' ').slice(0, 48);
  const lines = mapping.stages.map((stage, index) => {
    const sections = [...new Set(stage.destinations.map(d => plan.occurrences.find(o => o.id === d.occurrenceId)?.name))].join(', ');
    const range = (target, unit) => `${target.minimum}–${target.maximum} ${unit}`;
    return `${index + 1}. ${short(sections)}: ${short(stage.semanticInterpretation)}. ${short(stage.development.intent)} Rhythm: ${short(stage.targets.rhythm.intent)} (${range(stage.targets.rhythm, 'attacks/beat')}). Tempo: ${range(stage.targets.tempo, 'BPM')}. Articulation: ${short(stage.targets.articulation.intent)}. Intensity: ${short(stage.targets.intensity.intent)}.`;
  });
  return `Source-linked musical development, relative or stretched rather than sample-exact. These are musical interpretations of listened evidence and owner context, not physiological claims. Realize the ordered contrast audibly in the written form; do not replace it with generic style.\n${lines.join('\n')}`;
}
