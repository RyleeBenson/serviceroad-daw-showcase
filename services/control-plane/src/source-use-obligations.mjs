import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { compileAudioSourceSelections } from './audio-source-selections.mjs';
import { effectiveSourceUseObligations } from './source-intent-contract.mjs';

/** The waveform-code route (source development) accepts complete originals only.
 * A musical idea selected as part of a recording is interpreted as notes instead
 * (transcription -> score -> YuE2), so a selected riff region is never stranded. */
const partialRegion=identity=>!!identity&&(identity.startSample!==0||identity.endSample!==identity.sampleCount||(identity.regionId??null)!==null);

export const SOURCE_USE_OBLIGATIONS_VERSION = 'source-use-obligations-v1';
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code,message,details={}) => { throw new HttpError(409,code,message,{notAdmitted:true,...details}); };
const changed = () => fail('source_use_obligations_changed','The retained source-use obligation or its exact original scope changed. Nothing was submitted.');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Created BEFORE route selection from authenticated request and saved scopes.
 * Provider labels, listening receipts and a selected operation cannot grant an
 * exemption. Ordinary source development keeps the actual supplied sound.
 * Deliberate notation selections and reference-only owner roles are separate.
 */
export function buildSourceUseObligations({request,sourceSelection,audioContext,songId}) {
  const notationSelected = Boolean(request.context?.rationalSelection || request.context?.compositionSelection || request.alternativeSelection);
  let scopes = sourceSelection.sourceSelections;
  if (scopes === undefined) {
    const selected=sourceSelection.context;
    scopes=['audio_asset','audio_region'].includes(selected?.kind)
      ? compileAudioSourceSelections([{...selected,role:'from_request',semanticProgression:false}],{audioContext,songId}) : [];
  }
  const body={version:SOURCE_USE_OBLIGATIONS_VERSION,songId:requireUuid(songId,'songId'),requestSha256:hash(request),
    sourceSelectionSha256:hash(sourceSelection),intentBasis:notationSelected?'owner_selected_notation':'owner_applied_audio',
    scope:'generative_source_development',sources:scopes.map(scope=>({sourceIdentity:clone(scope.sourceIdentity),
      ownerRole:scope.role,requiredUse:notationSelected?'notation_interpretation':scope.role==='sonic_reference'?'listening_reference':scope.role==='semantic_progression'?'timed_progression_control':scope.role==='from_request'&&scopes.length>1?'unresolved_source_role':partialRegion(scope.sourceIdentity)?'notation_interpretation':'generator_waveform_codes',
      timedProgressionRequired:!notationSelected&&scope.semanticProgression===true})),
    output:{separateRecording:true,originalsUnchanged:true}};
  return {...body,obligationsSha256:hash(body)};
}

export function validateSourceUseObligations(value) {
  if (!value || value.version!==SOURCE_USE_OBLIGATIONS_VERSION || !digest(value.obligationsSha256)) changed();
  const {obligationsSha256,...body}=value;
  if(hash(body)!==obligationsSha256 || !digest(body.requestSha256) || !digest(body.sourceSelectionSha256)
    || !['owner_selected_notation','owner_applied_audio','retained_owner_intent_interpretation'].includes(body.intentBasis) || body.scope!=='generative_source_development'
    || hash(body.output)!==hash({separateRecording:true,originalsUnchanged:true}) || !Array.isArray(body.sources)||body.sources.length>32) changed();
  requireUuid(body.songId,'songId');const assets=new Set();
  for(const use of body.sources){
    const source=use.sourceIdentity,assetId=requireUuid(source?.assetId,'sourceAssetId');
    if(assets.has(assetId)||!digest(source.sha256)||![source.startSample,source.endSample,source.sampleRateHz,source.sampleCount].every(Number.isSafeInteger)
      ||source.startSample<0||source.endSample<=source.startSample||source.endSample>source.sampleCount||source.sampleRateHz<1
      ||!['from_request','musical_material','semantic_progression','sonic_reference'].includes(use.ownerRole)
      ||!['generator_waveform_codes','timed_progression_control','listening_reference','notation_interpretation','unresolved_source_role','sampled_pcm','source_pcm'].includes(use.requiredUse)
      ||typeof use.timedProgressionRequired!=='boolean')changed();
    assets.add(assetId);
    const role=use.resolvedRole??use.ownerRole;
    const expected=body.intentBasis==='retained_owner_intent_interpretation'
      ? role==='semantic_progression'?'timed_progression_control':role==='sonic_reference'?'listening_reference'
        :use.relationship==='notation_interpretation'?'notation_interpretation':use.relationship==='sample_performance'?'sampled_pcm'
          :['deterministic_edit','literal_placement'].includes(use.relationship)?'source_pcm':'generator_waveform_codes'
      :body.intentBasis==='owner_selected_notation'?'notation_interpretation':role==='sonic_reference'?'listening_reference':role==='semantic_progression'?'timed_progression_control':role==='from_request'&&body.sources.length>1?'unresolved_source_role':partialRegion(source)?'notation_interpretation':'generator_waveform_codes';
    if(use.requiredUse!==expected||use.ownerRole==='semantic_progression'&&!use.timedProgressionRequired&&body.intentBasis!=='owner_selected_notation')changed();
  }
  return value;
}

/** Structural capabilities only. Existing route-specific native qualification,
 * source limits, ownership and dispatch gates still run. This is NOT proof of
 * a successful render, musical fidelity, style transfer or owner acceptance. */
export function sourceUseRouteCapabilities(kind) {
  const routes={
    source_developed_recording:{inputClass:'waveform_derived_codes',behavior:'source_development',experimentalTimedProgressionControl:true,privateAuditionOnly:true},
    generate_recording:{inputClass:'text',behavior:'new_music'},
    generate_score_recording:{inputClass:'notation',behavior:'notation_interpretation'},
    reinterpret_recording:{inputClass:'notation',behavior:'notation_interpretation'},
    generate_contextual_part:{inputClass:'notation',behavior:'notation_interpretation'},
    reconstruct_recording:{inputClass:'waveform_derived_codes',behavior:'reconstruction'},
    continue_recording:{inputClass:'waveform_derived_codes',behavior:'forward_extension'},
    transform_recording:{inputClass:'source_pcm',behavior:'deterministic_edit'},
    arrange_recording:{inputClass:'source_pcm',behavior:'literal_placement'},
    perform_composed_part:{inputClass:'sampled_pcm',behavior:'intentional_sample_performance'},
    render_arrangement:{inputClass:'saved_pcm_mix',behavior:'saved_mix'}
  };
  return {...(routes[kind]??{inputClass:'unqualified',behavior:'unqualified'}),timedProgressionControl:false,
    sourceTransformationQualified:false,requiresExistingNativeAdmission:true};
}

function stepUsesAsset(step,assetId) {
  return same(step.source?.assetId,assetId)||step.operation?.semanticSourceUses?.some(use=>same(use.binding?.sourceIdentity?.assetId,assetId))
    ||same(step.operation?.soundSource?.assetId,assetId);
}
export function assertSourceUseRoute({obligations,step}) {
  validateSourceUseObligations(obligations);
  if(step.operation?.kind==='blocked')return null;
  const capability=sourceUseRouteCapabilities(step.operation?.kind);
  const candidate=step.operation?.kind==='source_developed_recording'&&step.operation.admissionMode==='private_audition_candidate';
  if(capability.privateAuditionOnly&&!candidate)fail('source_development_admission_required','Source development is admitted only as a bounded private-audition candidate, never as proven musical fulfillment.');
  if(step.operation?.kind==='reinterpret_recording'&&obligations.intentBasis!=='owner_selected_notation'
    &&!obligations.sources.some(use=>stepUsesAsset(step,use.sourceIdentity.assetId)))
    fail('source_use_waveform_required','Developing a saved or earlier generated recording requires its actual audio-derived content. An unbound future source or missing source obligation cannot authorize a notation-only substitute.');
  for(const use of obligations.sources.filter(use=>stepUsesAsset(step,use.sourceIdentity.assetId))){
    if(same(step.source?.assetId,use.sourceIdentity.assetId)&&!same(step.source.regionId??'',use.sourceIdentity.regionId??''))changed();
    const declared=step.operation?.semanticSourceUses?.filter(item=>same(item.binding?.sourceIdentity?.assetId,use.sourceIdentity.assetId))??[];
    if(declared.some(item=>item.role!==(use.resolvedRole??use.ownerRole)
      ||use.timedProgressionRequired&&!item.semanticProgression))
      fail('source_use_planner_role_changed','The route planner cannot replace the independently retained source role or progression obligation.');
    if(use.relationship){
      const expected={development:['source_development'],reconstruction:['reconstruction'],forward_extension:['forward_extension'],
        notation_interpretation:['notation_interpretation'],sample_performance:['intentional_sample_performance'],
        deterministic_edit:['deterministic_edit'],literal_placement:['literal_placement'],reference_only:[capability.behavior],progression_control:[capability.behavior]}[use.relationship]??[];
      if(!expected.includes(capability.behavior))fail('source_use_operation_mismatch','The selected operation does not perform the independently retained musical request. Reconstruction, extension, sampling, notation and source development are different outcomes; no automatic substitute was started.');
    }
    // Literal/sample tools retain their specific existing contracts. They are
    // not advertised here as generative transformation or source-conditioned
    // new music, and the anti-sampler generation-purpose guard still applies.
    if(['deterministic_edit','literal_placement','intentional_sample_performance','saved_mix'].includes(capability.behavior))continue;
    if(use.requiredUse==='unresolved_source_role')fail('source_use_role_unresolved','These applied recordings do not yet have independently retained musical roles. The system must resolve their material and progression obligations before choosing an executor; it has not treated every source as an audio prefix or silently made one a reference.');
    if(use.requiredUse==='generator_waveform_codes'&&capability.inputClass!=='waveform_derived_codes')
      fail('source_use_waveform_required','This request requires the supplied recording to reach music generation as actual audio-derived content. The selected route sends only notation or text. The sources and saved work are retained; no substitute was started.',{inputClass:capability.inputClass,requiredInputClass:'waveform_derived_codes',obligationsSha256:obligations.obligationsSha256});
    if((use.requiredUse==='timed_progression_control'||use.timedProgressionRequired)&&!capability.timedProgressionControl&&!(candidate&&capability.experimentalTimedProgressionControl))
      fail('source_use_timed_control_unqualified','The complete source progression needs evidence-backed timed controls at the music generator. A listening summary, score or global style string is not that connection. This capability is not qualified; no substitute was started.',{obligationsSha256:obligations.obligationsSha256});
  }
  return capability;
}

export function assertSourceUsePlan({obligations,plan}){
  validateSourceUseObligations(obligations);
  for(const step of plan.steps)assertSourceUseRoute({obligations,step});
  for(const use of obligations.sources){
    const represented=plan.steps.some(step=>step.operation?.kind!=='blocked'&&stepUsesAsset(step,use.sourceIdentity.assetId));
    if(!represented&&plan.steps.some(step=>step.operation?.kind==='blocked')&&plan.steps.some(step=>step.operation?.kind!=='blocked'))
      fail('source_use_partial_plan','A blocked source obligation cannot authorize unrelated substitute generation before the requested source outcome is admitted.');
    if(!plan.steps.some(step=>stepUsesAsset(step,use.sourceIdentity.assetId)||step.operation?.kind==='blocked'))
      fail('source_use_source_omitted','The requested source disappeared from the executable Plan. A text-only result cannot replace it.');
  }
}

export function assertAudioPlanSourceUseAdmission({record,step}) {
  const admission=record.immutable?.admission,base=admission?.sourceSelection?.sourceUseObligations;
  if(!base){
    if(step.operation?.kind==='reinterpret_recording')fail('source_use_obligation_required','This historical source-development request has no independently bound source-use obligation. Its recordings, authored material and original request are unchanged. It cannot resume through a notation substitute.');
    return null;
  }
  if(base.requestSha256!==admission.authority?.requestSha256 || !same(base.songId,admission.authority?.songId))changed();
  const {sourceUseObligations:ignored,...selection}=admission.sourceSelection;
  if(hash(selection)!==base.sourceSelectionSha256||hash(admission.sourceSelection)!==admission.authority.sourceContextSha256)changed();
  if(base.sources.length&&base.intentBasis==='owner_applied_audio'&&!record.sourceUseResolution)
    fail('source_use_intent_required','The exact owner source intent must be resolved and retained before choosing an executor. No musical authoring or substitute route was started.');
  const obligations=effectiveSourceUseObligations({base,resolution:record.sourceUseResolution,ownerText:admission.authority.requestText});
  assertSourceUseRoute({obligations,step});return obligations;
}

/** Child envelope is compiler-owned and tied to a complete parent snapshot.
 * The original request remains immutable; no obligation is placed in the native
 * model's generic options where an adapter could silently discard it. */
export function bindSourceUseDispatch({record,step,action}) {
  const obligations=assertAudioPlanSourceUseAdmission({record,step});
  if(!obligations)return action;
  const body={version:'source-use-dispatch-v1',obligations:clone(obligations),authority:clone(record.immutable.admission.authority),
    ...(record.sourceUseResolution?{sourceUseResolution:clone(record.sourceUseResolution)}:{}),
    sourceSelection:clone(record.immutable.admission.sourceSelection),plan:clone(record.plan),planSha256:record.planSha256,stepId:step.id,
    sourceOperation:step.operation.kind,actionKind:action.kind,inputType:action.input?.type??null,inputSha256:hash(action.input??null)};
  action.sourceUseDispatch={...body,dispatchSha256:hash(body)};
  delete action.contentSha256;action.contentSha256=hash(action);return action;
}

function actualInput(action){
  const input=action.input,body=input?.body;
  if(input?.type==='source_development'){
    if(body?.schemaVersion!=='serviceroad.source-developed.request.v1'||body.operation!=='source_developed_recording'||body.qualification!=='experimental_unqualified'||Object.hasOwn(body,'sourceUseDispatch'))changed();
    const sources=[['primaryOriginal','generator_waveform_codes'],['referenceOriginal','timed_progression_control']].map(([key,requiredUse])=>{const source=body.inputs?.[key];return {assetId:source?.assetId,sha256:source?.sha256,sampleCount:source?.sampleCount,...source?.region,requiredUse};});
    if(body.inputs?.canonicalSource?.assetId!==sources[0].assetId||!body.inputs?.conversionEvidence?.sha256||!body.inputs?.listeningEvidence?.sha256||!body.inputs?.progressionMap?.sha256)changed();
    return {inputClass:'waveform_derived_codes',sources,experimentalTimedControl:'evidence_bound_section_text',qualification:'experimental_unqualified'};
  }
  if(input?.type==='generation')return {inputClass:body?.request?.options?.abc?'notation':'text',sources:[]};
  if(['waveform','continuation'].includes(input?.type)&&!input.preparation){
    if(input.type==='waveform'&&body?.mode!=='reconstruction'||input.type==='continuation'&&body?.mode!=='continue_recording')changed();
    return {inputClass:'waveform_derived_codes',sources:[{assetId:body?.sourceAssetId,sha256:body?.sourceSha256,...body?.sourceRegion}]};
  }
  if(input?.type==='transform')return {inputClass:'source_pcm',sources:(body?.sources??[]).map(source=>({...source,startSample:source.startFrame,endSample:source.endFrame}))};
  return {inputClass:'unqualified',sources:[]};
}

/** Call immediately before executor submission, never from read/Keep. */
export function assertSourceUseDispatch(action,{allowPreparation=false}={}){
  const proof=action.sourceUseDispatch;
  if(!proof){
    if(action.reinterpretation||action.input?.reinterpretationSelection)
      fail('source_use_obligation_required','This saved source-development action has no independently bound source-use obligation. No new notation-only execution was submitted; existing results remain available.');
    return null;
  }
  if(proof.version==='source-use-notation-audition-v1'){
    const {dispatchSha256,...body}=proof;
    if(hash(body)!==dispatchSha256||proof.inputSha256!==hash(action.input)||action.input?.type!=='generation'
      ||action.kind!=='generate_score_recording'||hash(proof.selection)!==hash(action.input?.reinterpretationSelection?.selection)
      ||!proof.ownerRequest?.alternativeSelection||hash(proof.ownerRequest.alternativeSelection)!==hash(proof.selection)
      ||proof.ownerRequestSha256!==hash(proof.ownerRequest)||!same(action.songId,proof.songId))changed();
    return {version:'source-use-submission-observation-v1',actualInputClass:'notation',inputSha256:proof.inputSha256,
      purpose:'explicit_saved_alternative_audition',nativeExecutionVerified:false,musicalAcceptance:false};
  }
  const {dispatchSha256,...body}=proof,{authoritySha256,...authorityBody}=proof.authority??{};
  if(proof.version!=='source-use-dispatch-v1'||hash(body)!==dispatchSha256||hash(authorityBody)!==authoritySha256
    ||hash(proof.sourceSelection)!==proof.authority.sourceContextSha256||hash(proof.plan)!==proof.planSha256
    ||proof.actionKind!==action.kind
    ||proof.inputType!==action.input?.type||proof.inputSha256!==hash(action.input)||!same(action.songId,proof.obligations.songId))changed();
  const step=proof.plan.steps.find(item=>item.id===proof.stepId);
  if(!step||step.operation.kind!==proof.sourceOperation)changed();
  const obligations=assertAudioPlanSourceUseAdmission({record:{immutable:{admission:{authority:proof.authority,sourceSelection:proof.sourceSelection}},sourceUseResolution:proof.sourceUseResolution},step});
  if(hash(obligations)!==hash(proof.obligations))changed();
  if(action.input?.preparation===true&&allowPreparation)return null;
  const actual=actualInput(action);
  const expected=sourceUseRouteCapabilities(step.operation.kind);
  for(const use of proof.obligations.sources.filter(use=>stepUsesAsset(step,use.sourceIdentity.assetId))){
    if(use.requiredUse==='generator_waveform_codes'||action.input?.type==='source_development'&&use.requiredUse==='timed_progression_control'){
      const required=expected.behavior==='deterministic_edit'?'source_pcm':'waveform_derived_codes';
      if(actual.inputClass!==required)fail('source_use_dispatch_mismatch','The actual executor input does not contain the required source audio-derived content. Nothing was submitted.');
      const source=actual.sources.find(source=>same(source.assetId,use.sourceIdentity.assetId)&&(action.input?.type!=='source_development'||source.requiredUse===use.requiredUse));
      if(use.requiredUse==='timed_progression_control'&&actual.experimentalTimedControl!=='evidence_bound_section_text')fail('source_use_dispatch_mismatch','The actual input lost its complete evidence-derived section controls.');
      if(!source||['sha256','startSample','endSample','sampleRateHz'].some(key=>source[key]!==use.sourceIdentity[key]))
        fail('source_use_dispatch_scope_changed','The executor source bytes or complete admitted interval differ from the request. No cropped or substituted input was submitted.');
    }
  }
  return {version:'source-use-submission-observation-v1',obligationsSha256:proof.obligations.obligationsSha256,
    dispatchSha256,actualInputClass:actual.inputClass,actualSources:clone(actual.sources),inputSha256:proof.inputSha256,
    nativeExecutionVerified:false,musicalAcceptance:false};
}

export function bindExplicitNotationAudition(action,request){
  const selection=action.input?.reinterpretationSelection?.selection;
  if(!request.alternativeSelection||hash(request.alternativeSelection)!==hash(selection))changed();
  const body={version:'source-use-notation-audition-v1',songId:action.songId,selection:clone(selection),
    ownerRequest:clone(request),ownerRequestSha256:hash(request),inputSha256:hash(action.input)};
  action.sourceUseDispatch={...body,dispatchSha256:hash(body)};
  delete action.contentSha256;action.contentSha256=hash(action);return action;
}

export function rebindPreparedSourceUseDispatch(original,effective){
  if(!original.sourceUseDispatch)return effective;
  assertSourceUseDispatch(original,{allowPreparation:true});
  if(original.input?.preparation!==true||effective.input?.preparation===true||!same(original.id,effective.id)
    ||!same(original.songId,effective.songId)||!same(original.requestMessageId,effective.requestMessageId)
    ||original.input.type!==effective.input?.type)changed();
  const proof=original.sourceUseDispatch,step=proof.plan.steps.find(step=>step.id===proof.stepId);
  const result=bindSourceUseDispatch({record:{immutable:{admission:{authority:proof.authority,sourceSelection:proof.sourceSelection}},
    plan:proof.plan,planSha256:proof.planSha256,sourceUseResolution:proof.sourceUseResolution},step,action:clone(effective)});
  assertSourceUseDispatch(result);return result;
}
