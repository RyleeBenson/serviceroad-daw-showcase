// Fresh outer-planner declarations choose uses, never audio identities. All
// executable identities, ranges and coverage policy are compiled from the
// immutable same-Song admission. No provider dispatch or source mutation here.
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';

export const AUDIO_PLAN_SEMANTIC_SOURCE_USE_VERSION = 'audio-plan-semantic-source-use-v1';
export const AUDIO_PLAN_SEMANTIC_SOURCE_BINDING_VERSION = 'audio-plan-semantic-source-binding-v1';
export const AUDIO_PLAN_FULL_SOURCE_BINDING_VERSION = 'audio-plan-semantic-source-binding-v2';
export const AUDIO_PLAN_FULL_SOURCE_PREPARATION_POLICY = 'full-source-preparation-v1';
export const SEMANTIC_SOURCE_LISTENING_MAX_SECONDS = 120;
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'audio_plan_semantic_sources_invalid', message); };
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const keys = (value, expected) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !expected.includes(key)) || expected.some(key => !(key in value))) fail('The source-use declaration contains missing or unknown fields.');
};
const objectSchema = properties => ({ type:'object', additionalProperties:false, properties, required:Object.keys(properties) });
export const audioPlanSemanticSourceUsesSchema = {
  type:'array', description:'Declare every source whose audible evidence informs this reinterpretation, including its primary musical material. Use compiler-issued sourceKey values from audioContext.semanticSourceCatalog. The server supplies every immutable identity and source window; return binding:null.',
  items:objectSchema({
    version:{type:'string',enum:[AUDIO_PLAN_SEMANTIC_SOURCE_USE_VERSION]},
    sourceKey:{type:'string',description:'One exact compiler-issued sourceKey from audioContext.semanticSourceCatalog. Never an invented asset, reference or window.'},
    role:{type:'string',enum:['musical_material','semantic_progression','sonic_reference']},
    semanticProgression:{type:'boolean',description:'True when the source development/stages must map into the new song, not merely inspire a description.'},
    coverage:{type:'string',enum:['full_source','owner_selection','bounded_excerpt'],description:'full_source for the full requested progression; owner_selection only for the current explicit owner-selected region; bounded_excerpt for a long musical source when selecting a useful phrase is appropriate. Historical saved reference excerpts are not owner-selected bounds.'},
    transcription:{type:'string',enum:['required','not_required'],description:'Required for the primary pitched musical material; not_required for semantic/unpitched or sonic references. Native listening is automatic for each declared source.'},
    binding:{type:'null',description:'Must be null. The server binds immutable source bytes, decoded bounds, reference and listening coverage policy.'}
  })
};

function sourceEntries({admission,audioContext}={}) {
  if (!admission || !audioContext) return [];
  const songId = requireUuid(admission.authority?.songId,'songId');
  if (audioContext.songId && !same(audioContext.songId,songId)) fail('Semantic sources must belong to the admitted Song.');
  const sources = audioContext.sources ?? [], selected = admission.sourceSelection?.context;
  if (!Array.isArray(sources) || !Array.isArray(admission.references ?? [])) fail('The immutable source catalog is invalid.');
  const hasAppliedSelections=Object.hasOwn(admission.sourceSelection??{},'sourceSelections'),appliedSelections=hasAppliedSelections?admission.sourceSelection.sourceSelections:null;
  if(hasAppliedSelections&&(!Array.isArray(appliedSelections)||appliedSelections.length>32
    ||new Set(appliedSelections.map(item=>item?.sourceIdentity?.assetId?.toLowerCase())).size!==appliedSelections.length))fail('Applied source selections must identify each original once.');
  const known = new Set(), entries=[];
  for (const source of sources) {
    const assetId=requireUuid(source.id,'sourceAssetId');
    if (known.has(assetId)) fail('The immutable source catalog contains duplicate assets.');
    known.add(assetId);
    const references=(admission.references??[]).filter(reference=>{
      const original=reference.sourceAsset??reference;
      return (reference.kind==='audio'||reference.transcription?.kind==='audio_transcription') && same(original.assetId,assetId);
    });
    const applied=appliedSelections?.find(item=>same(item.sourceIdentity?.assetId,assetId));
    let ownerSelection=null;
    if(applied){
      if(!['audio_asset','audio_region'].includes(applied.context?.kind)||!['from_request','musical_material','semantic_progression','sonic_reference'].includes(applied.role)
        ||typeof applied.semanticProgression!=='boolean'||applied.role==='semantic_progression'&&!applied.semanticProgression
        ||applied.role==='from_request'&&applied.semanticProgression!==false)fail('The applied source scope or musical role is invalid.');
      if(applied.context.kind==='audio_region'){
        const region=audioContext.regions?.find(item=>same(item.id,applied.context.id)&&same(item.sourceAssetId,assetId));
        if(!region)fail('The explicit source region is no longer present in the admitted Song.');
        ownerSelection={regionId:requireUuid(region.id,'sourceRegionId'),startSample:Number(region.startSample),endSample:Number(region.endSample),sampleRateHz:Number(region.sampleRateHz)};
      }else if(!same(applied.context.id,assetId))fail('The explicit whole-source selection names a different original.');
    }else if (!hasAppliedSelections&&selected?.kind==='audio_region') {
      const region=audioContext.regions?.find(item=>same(item.id,selected.id)&&same(item.sourceAssetId,assetId));
      if (region) ownerSelection={regionId:requireUuid(region.id,'sourceRegionId'),startSample:Number(region.startSample),endSample:Number(region.endSample),sampleRateHz:Number(region.sampleRateHz)};
    }
    for (const reference of references.length?references:[null]) {
      const original=reference?(reference.sourceAsset??reference):null;
      if (original && (original.sha256!==source.sha256 || original.songId && !same(original.songId,songId))) fail('A linked reference no longer matches its same-Song original recording.');
      const referenceId=reference?requireUuid(reference.id,'referenceId'):null;
      if (reference && !digest(reference.contentHash)) fail('A linked source reference has no immutable content hash.');
      const identity={assetId,sha256:source.sha256,sampleRateHz:source.sampleRateHz,sampleCount:source.sampleCount,
        channels:source.channels??original?.channels??null};
      if(applied&&hash(applied.sourceIdentity)!==hash({...clone(identity),...(ownerSelection??{regionId:null,startSample:0,endSample:source.sampleCount,sampleRateHz:source.sampleRateHz})}))
        fail('The explicit source scope no longer matches the immutable original and owner-selected decoded frames.');
      const sourceKey=`semantic_source_${hash({version:AUDIO_PLAN_SEMANTIC_SOURCE_BINDING_VERSION,songId,...identity,referenceId,referenceContentHash:reference?.contentHash??null}).slice(0,32)}`;
      const decodedReady=digest(identity.sha256)&&Number.isSafeInteger(identity.sampleRateHz)&&identity.sampleRateHz>0&&Number.isSafeInteger(identity.sampleCount)&&identity.sampleCount>0;
      const durationSeconds=decodedReady?identity.sampleCount/identity.sampleRateHz:null;
      entries.push({sourceKey,identity,reference,ownerSelection,...(applied&&applied.role!=='from_request'?{ownerSourceUse:{role:applied.role,semanticProgression:applied.semanticProgression}}:{}),catalog:{sourceKey,assetId,fileName:source.fileName??null,
        originalRole:source.role??null,intendedRole:reference?.intendedRole??null,ownerObservations:reference?.observations??null,
        referenceId,referenceContentHash:reference?.contentHash??null,decodedReady,durationSeconds,ownerSelection:clone(ownerSelection),
        historicalReferenceSelection:reference?clone(reference.selection??{startSample:reference.startSample??null,endSample:reference.endSample??null,sampleRateHz:reference.sampleRateHz??null}):null,
        historicalReferenceSelectionIsOwnerSelection:false,...(applied&&applied.role!=='from_request'?{ownerSourceUse:{role:applied.role,semanticProgression:applied.semanticProgression}}:{}),maximumListeningWindowSeconds:SEMANTIC_SOURCE_LISTENING_MAX_SECONDS,
        completeSourceFitsListeningWindow:durationSeconds!==null&&durationSeconds<=SEMANTIC_SOURCE_LISTENING_MAX_SECONDS,
        boundedSelectionPolicy:'For a long musical source, listen to the first supported window, retain uncovered original ranges, then choose a phrase only from that actual listening evidence. This is not a full-file assessment.'}});
    }
  }
  return entries;
}

export function buildAudioPlanSemanticSourceCatalog(options={}) {
  return sourceEntries(options).map(entry=>options.sourcePreparationPolicy===AUDIO_PLAN_FULL_SOURCE_PREPARATION_POLICY
    ? {...clone(entry.catalog),sourcePreparationPolicy:AUDIO_PLAN_FULL_SOURCE_PREPARATION_POLICY,
      boundedSelectionPolicy:'Prepare the complete original recording, or the exact explicit owner selection, through ordered contiguous native listening windows. Every original frame must be covered before authoring. Internal windows are transport only, never permission to select a representative phrase. Output duration is independent of source duration.'}
    : clone(entry.catalog));
}

function declaration(value) {
  keys(value,['version','sourceKey','role','semanticProgression','coverage','transcription','binding']);
  if (value.version!==AUDIO_PLAN_SEMANTIC_SOURCE_USE_VERSION || typeof value.sourceKey!=='string'
    || !/^semantic_source_[a-f0-9]{32}$/.test(value.sourceKey)
    || !['musical_material','semantic_progression','sonic_reference'].includes(value.role)
    || typeof value.semanticProgression!=='boolean' || !['full_source','owner_selection','bounded_excerpt'].includes(value.coverage)
    || !['required','not_required'].includes(value.transcription)) fail('The source-use declaration has invalid role, evidence or coverage intent.');
  if (value.role==='semantic_progression'&&!value.semanticProgression) fail('A semantic progression source must request progression mapping.');
  if (value.semanticProgression&&value.coverage==='bounded_excerpt') fail('A requested source progression cannot silently become an exploratory excerpt.');
  if (value.role!=='musical_material'&&value.transcription!=='not_required') fail('Semantic and sonic references use listening, not fabricated pitched transcription.');
}

function compiledBinding(use,entry,{sourcePreparationPolicy=null}={}) {
  const full=sourcePreparationPolicy===AUDIO_PLAN_FULL_SOURCE_PREPARATION_POLICY;
  const source=entry.identity,ownerSelection=entry.ownerSelection;
  if(entry.ownerSourceUse&&(use.role!==entry.ownerSourceUse.role||use.semanticProgression!==entry.ownerSourceUse.semanticProgression))fail('The planner cannot replace an explicitly applied source role or progression use.');
  if (!entry.catalog.decodedReady) fail('The source needs a verified decoded frame count and sample rate before semantic preparation.');
  if (ownerSelection&&use.coverage!=='owner_selection') fail('The current owner-selected region must remain exact; it cannot be widened or replaced by a bounded source search.');
  if (use.coverage==='owner_selection'&&!ownerSelection) fail('No current owner-selected region exists for this source. Saved reference excerpts are not owner selections.');
  if(full&&use.coverage==='bounded_excerpt')fail('Whole-source preparation cannot replace an admitted original with a representative excerpt. Use full_source or the exact explicit owner_selection.');
  const range=ownerSelection??{regionId:null,startSample:0,endSample:source.sampleCount,sampleRateHz:source.sampleRateHz};
  if (![range.startSample,range.endSample,range.sampleRateHz].every(Number.isSafeInteger)||range.startSample<0
    ||range.endSample<=range.startSample||range.endSample>source.sampleCount||range.sampleRateHz!==source.sampleRateHz) fail('The owner-selected region no longer matches the original decoded frames.');
  const seconds=(range.endSample-range.startSample)/range.sampleRateHz;
  if (!full&&seconds>SEMANTIC_SOURCE_LISTENING_MAX_SECONDS&&use.coverage!=='bounded_excerpt') fail('The requested complete source coverage exceeds the supported 120-second listening window. It was not shortened.');
  const body={version:full?AUDIO_PLAN_FULL_SOURCE_BINDING_VERSION:AUDIO_PLAN_SEMANTIC_SOURCE_BINDING_VERSION,sourceIdentity:{...clone(source),...clone(range)},
    referenceId:entry.reference?.id??null,referenceContentHash:entry.reference?.contentHash??null,
    selectionOrigin:ownerSelection?'owner_selection':'whole_source',
    listeningPolicy:{kind:full?'complete_selection_contiguous_windows':seconds>SEMANTIC_SOURCE_LISTENING_MAX_SECONDS?'bounded_first_window_then_observed_phrase':'complete_selection',
      maximumWindowSeconds:SEMANTIC_SOURCE_LISTENING_MAX_SECONDS,fullSourceCoverageRequired:use.coverage!=='bounded_excerpt'}};
  return {...body,bindingSha256:hash(body)};
}

/** Only called for an exact fresh wire. Never consumes model-authored bindings. */
export function compileAudioPlanSemanticSourceUses(uses,options={}) {
  if (!Array.isArray(uses)||uses.length>32) fail('The source-use declaration supports at most 32 explicit sources.');
  const entries=new Map(sourceEntries(options).map(entry=>[entry.sourceKey,entry]));
  const compiled=uses.map(use=>{
    declaration(use);if(use.binding!==null)fail('Semantic source identities and windows must be compiler-bound, not supplied by the planner.');
    const entry=entries.get(use.sourceKey);if(!entry)fail('The source-use declaration does not name an immutable owner-linked source.');
    return {...clone(use),binding:compiledBinding(use,entry,options)};
  });
  if(options.sourcePreparationPolicy===AUDIO_PLAN_FULL_SOURCE_PREPARATION_POLICY)
    assertAppliedSourceUses(compiled,options.admission);
  return compiled;
}

function assertAppliedSourceUses(uses,admission){
  for(const selected of admission?.sourceSelection?.sourceSelections??[]){
    const matches=uses.filter(use=>same(use.binding?.sourceIdentity?.assetId,selected.sourceIdentity?.assetId));
    if(matches.length!==1||selected.role!=='from_request'&&(matches[0].role!==selected.role||matches[0].semanticProgression!==selected.semanticProgression))
      fail('Whole-source reinterpretation must retain every explicitly applied source and its owner-selected role.');
  }
}

/** Canonical saved Plans are rederived against immutable originals. A self-hash
 * alone is insufficient and cannot authorize substitution of another source. */
export function validateAudioPlanSemanticSourceUses(uses,{step,admission,audioContext,sourcePreparationPolicy}={}) {
  if (!Array.isArray(uses)||uses.length>32) fail('The source-use declaration supports at most 32 explicit sources.');
  const entries=admission&&audioContext?new Map(sourceEntries({admission,audioContext}).map(entry=>[entry.sourceKey,entry])):null;
  const assets=new Set();
  for(const use of uses){
    declaration(use);const binding=use.binding;
    keys(binding,['version','sourceIdentity','referenceId','referenceContentHash','selectionOrigin','listeningPolicy','bindingSha256']);
    const {bindingSha256,...body}=binding;
    const full=binding.version===AUDIO_PLAN_FULL_SOURCE_BINDING_VERSION;
    if(![AUDIO_PLAN_SEMANTIC_SOURCE_BINDING_VERSION,AUDIO_PLAN_FULL_SOURCE_BINDING_VERSION].includes(binding.version)||!digest(bindingSha256)||hash(body)!==bindingSha256
      ||sourcePreparationPolicy!==undefined&&full!==(sourcePreparationPolicy===AUDIO_PLAN_FULL_SOURCE_PREPARATION_POLICY))fail('The compiled source binding or admitted preparation policy changed.');
    keys(binding.sourceIdentity,['assetId','sha256','sampleRateHz','sampleCount','channels','regionId','startSample','endSample']);
    const identity=binding.sourceIdentity,assetId=requireUuid(identity.assetId,'sourceAssetId');
    if(!digest(identity.sha256)||![identity.sampleRateHz,identity.sampleCount,identity.startSample,identity.endSample].every(Number.isSafeInteger)
      ||identity.sampleRateHz<1||identity.sampleCount<1||identity.startSample<0||identity.endSample<=identity.startSample||identity.endSample>identity.sampleCount
      ||identity.channels!==null&&(!Number.isSafeInteger(identity.channels)||identity.channels<1))fail('The compiled source has invalid immutable decoded bounds.');
    if(identity.regionId!==null)requireUuid(identity.regionId,'sourceRegionId');
    if(binding.referenceId!==null)requireUuid(binding.referenceId,'referenceId');
    if(binding.referenceId===null?binding.referenceContentHash!==null:!digest(binding.referenceContentHash))fail('The compiled source reference identity is incomplete.');
    if(!['owner_selection','whole_source'].includes(binding.selectionOrigin)
      ||(binding.selectionOrigin==='owner_selection')!==(identity.regionId!==null)
      ||(binding.selectionOrigin==='owner_selection')!==(use.coverage==='owner_selection')
      ||binding.selectionOrigin==='whole_source'&&(identity.startSample!==0||identity.endSample!==identity.sampleCount))fail('The compiled source selection origin or coverage changed.');
    keys(binding.listeningPolicy,['kind','maximumWindowSeconds','fullSourceCoverageRequired']);
    const seconds=(identity.endSample-identity.startSample)/identity.sampleRateHz;
    if(binding.listeningPolicy.maximumWindowSeconds!==SEMANTIC_SOURCE_LISTENING_MAX_SECONDS
      ||binding.listeningPolicy.fullSourceCoverageRequired!==(use.coverage!=='bounded_excerpt')
      ||binding.listeningPolicy.kind!==(full?'complete_selection_contiguous_windows':seconds>SEMANTIC_SOURCE_LISTENING_MAX_SECONDS?'bounded_first_window_then_observed_phrase':'complete_selection')
      ||full&&use.coverage==='bounded_excerpt'
      ||!full&&seconds>SEMANTIC_SOURCE_LISTENING_MAX_SECONDS&&use.coverage!=='bounded_excerpt')fail('The compiled listening policy cannot shrink required source coverage.');
    if(assets.has(assetId))fail('Declare each original source once, with its combined role and progression intent.');assets.add(assetId);
    if(entries){const entry=entries.get(use.sourceKey);if(!entry||hash(compiledBinding(use,entry,{sourcePreparationPolicy:full?AUDIO_PLAN_FULL_SOURCE_PREPARATION_POLICY:null}))!==hash(binding))fail('The compiled source use differs from the immutable owner-linked source, reference or coverage policy.');}
  }
  if(step?.source?.kind==='saved_audio'){
    const primary=uses.filter(use=>same(use.binding.sourceIdentity.assetId,step.source.assetId));
    const sourceDevelopment=step?.operation?.kind==='source_developed_recording';
    if(primary.length!==1||primary[0].role!=='musical_material'||primary[0].transcription!==(sourceDevelopment?'not_required':'required'))fail(sourceDevelopment?'Source development requires the exact primary waveform and no notation prerequisite.':'Fresh reinterpretation requires its exact primary musical source and source-bound transcription.');
    if(sourceDevelopment&&uses.some(use=>use.transcription!=='not_required'))fail('Source development cannot introduce a transcription prerequisite.');
    if(uses.some(use=>use.transcription==='required'&&!same(use.binding.sourceIdentity.assetId,step.source.assetId)))fail('Only the primary musical source currently supports required transcription; other declared sources are listening evidence.');
    if(step.source.regionId!==null&&!same(primary[0].binding.sourceIdentity.regionId,step.source.regionId))fail('The primary source-use declaration must retain the exact owner-selected region.');
  } else if(step?.source?.kind==='step_output'&&uses.length) fail('Unresolved future audio cannot carry invented semantic bindings; prepare its real saved identity first.');
  if(['reinterpret_recording','source_developed_recording'].includes(step?.operation?.kind)&&(sourcePreparationPolicy===AUDIO_PLAN_FULL_SOURCE_PREPARATION_POLICY||uses.some(use=>use.binding.version===AUDIO_PLAN_FULL_SOURCE_BINDING_VERSION)))
    assertAppliedSourceUses(uses,admission);
  return clone(uses);
}

// Shared exact metadata-duplicate predicate. It neither rewrites references nor
// drops findings; uncertain or materially different references remain ambiguous.
export function primaryReferenceCandidates(matches) {
  if(matches.length<2)return matches;
  const originals=matches.filter(ref=>!ref.provenance?.conversationSourcePreparation);
  if(originals.length!==1)return matches;
  const original=originals[0];
  const raw=ref=>ref.kind==='audio'&&ref.reviewState==='needs_review'
    &&ref.observations===''&&!ref.transcription&&!ref.audioObservationSet
    &&!ref.analysis&&!ref.imported&&!ref.review&&!ref.text;
  if(!raw(original))return matches;
  const routingContent=ref=>{
    const copy=structuredClone(ref);
    for(const key of ['id','contentHash','createdAt','intendedRole'])delete copy[key];
    if(copy.provenance)delete copy.provenance.conversationSourcePreparation;
    return hash(copy);
  };
  const originalContent=routingContent(original);
  const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  for(const ref of matches){
    if(ref===original)continue;
    const preparation=ref.provenance?.conversationSourcePreparation;
    if(!raw(ref)||!preparation||!uuid(preparation.preparationId)||!uuid(preparation.actionId)
      ||preparation.roleOrigin!=='producer_inference'||preparation.preservesOriginalAsset!==true
      ||preparation.sourceTakeId!==null
      ||Object.keys(preparation).some(key=>!['preparationId','actionId','roleOrigin','preservesOriginalAsset','sourceTakeId'].includes(key))
      ||routingContent(ref)!==originalContent)return matches;
  }
  return [original];
}
