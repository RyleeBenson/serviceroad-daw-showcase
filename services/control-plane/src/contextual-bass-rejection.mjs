import { sha256Hex, stableJson } from './domain.mjs';
import { validateContextualBassAuthoringResponse } from './contextual-bass-authoring-contract.mjs';
import { canonicalPlannerResponse } from './coproducer-planner-contract.mjs';
const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
function outputText(body){if(typeof body.output_text==='string'&&body.output_text)return body.output_text;return (body.output??[]).filter(item=>item.type==='message').flatMap(item=>item.content??[]).filter(item=>item.type==='output_text'&&typeof item.text==='string').map(item=>item.text).join('');}
/** A complete retained local rejection is distinct from an uncertain provider
 * result. This reader never changes history or grants a new authoring attempt. */
export function retainedContextualBassRejection(action,state){
  try{
    const code=state?.result?.error?.code;
    if(!['contextual_bass_proposal_invalid','contextual_bass_authoring_invalid','contextual_bass_authoring_declined'].includes(code)
      ||action.input?.type!=='contextual_part'||action.input.preparation!==true||action.requestedRole!=='bass'
      ||state.actionId!==action.id||!same(state.songId,action.songId)
      ||state.bindingSha256!==hash({id:action.id,songId:action.songId,baseRevisionId:action.baseRevisionId,sourceDocumentSha256:action.sourceDocumentSha256,input:action.input})
      ||state.preparation?.status!=='ready'||state.preparation?.stage!=='ready'||state.result.compiledAction||state.compiledAction||state.result.output
      ||state.rawProviderWire?.httpStatus!==200||!state.rawProviderResponse)return null;
    const times=[state.plannerDispatchedAt,state.rawProviderWire.receivedAt,state.plannerCompletedAt,state.completedAt].map(Date.parse);
    if(times.some(value=>!Number.isFinite(value))||times.some((value,index)=>index&&value<times[index-1]))return null;
    const wire=JSON.parse(state.rawProviderWire.rawText);
    if(wire.status!=='completed'||wire.error!=null||wire.incomplete_details!=null||typeof wire.id!=='string')return null;
    const original=JSON.parse(outputText(wire)),canonical=state.authoringContract?original:canonicalPlannerResponse(original).response;
    if(state.authoringContract){
      const {contractSha256,...body}=state.authoringContract;if(contractSha256!==hash(body)||state.authoringContractSha256!==contractSha256)return null;
      const b=body.input?.binding,source=state.preparation.source,timing=action.input.timingConditioning;
      if(!b||!source||!same(b.actionId,action.id)||!same(b.songId,action.songId)||!same(b.baseRevisionId,action.baseRevisionId)
        ||b.documentSha256!==action.sourceDocumentSha256||b.operationSha256!==hash(action.input.raw)||b.ownerRequestSha256!==hash(action.input.ownerRequest)
        ||!same(b.sourceAssetId,source.assetId)||b.sourceSha256!==source.sha256||b.sourceStartSample!==source.startSample||b.sourceEndSample!==source.endSample
        ||b.sourceSampleRateHz!==source.sampleRateHz||!same(b.referenceId,state.preparation.attachedReferenceId)
        ||b.timingDecisionSha256!==(timing?.decisionSha256??null)||(action.maximumDurationSeconds??action.input.raw.durationSeconds)!=null&&b.maximumDurationSeconds!==(action.maximumDurationSeconds??action.input.raw.durationSeconds)
        ||timing&&(b.referenceContentHash!==timing.proof.referenceContentHash||b.conditioningAbcSha256!==timing.derived.abcSha256))return null;
      if(!state.providerRequestEvidence?.requestBodyText||sha256Hex(state.providerRequestEvidence.requestBodyText)!==state.providerRequestEvidence.requestBodySha256)return null;
      const sent=JSON.parse(state.providerRequestEvidence.requestBodyText);
      if(sent.instructions!==body.instructions||hash(sent.text?.format?.schema)!==hash(body.schema)||sent.input?.[0]?.content?.[0]?.text!==stableJson(body.input))return null;
      let validated,invalid=false;try{validated=validateContextualBassAuthoringResponse(original,state.authoringContract);}catch(error){if(error.code!=='contextual_bass_authoring_invalid')return null;invalid=true;}
      if(code==='contextual_bass_authoring_invalid'?!invalid:code==='contextual_bass_authoring_declined'?validated?.status!=='declined':true)return null;
    }else if(code!=='contextual_bass_proposal_invalid')return null;
    if(hash(canonical)!==hash(state.rawProviderResponse.structuredProposal??state.rawProviderResponse))return null;
    const source=state.preparation.source;
    if(!source||!same(source.assetId,action.input.sourceAssetId)||source.sha256!==action.input.expectedSourceSha256
      ||!same(state.preparation.attachedReferenceId,action.input.contextReferenceId??state.preparation.attachedReferenceId))return null;
    const timing=action.input.timingConditioning;
    if(timing&&(!same(timing.proof.referenceId,state.preparation.attachedReferenceId)||!same(timing.proof.source.assetId,source.assetId)
      ||timing.proof.source.sha256!==source.sha256||timing.proof.source.startSample!==source.startSample||timing.proof.source.endSample!==source.endSample||timing.proof.source.sampleRateHz!==source.sampleRateHz))return null;
    const proposal=canonical.audioAction;
    const wrongLegacy=code==='contextual_bass_proposal_invalid'&&(canonical.operations?.length||proposal?.kind!=='generate_contextual_part'
      ||proposal.requestedRole?.trim().toLowerCase()!=='bass'||!same(proposal.sourceAssetId,action.input.sourceAssetId));
    if(code==='contextual_bass_proposal_invalid'&&!wrongLegacy)return null;
    const proof={version:'retained-contextual-bass-rejection-v1',childId:action.id,actionSha256:hash(action),stateSha256:hash(state),
      providerRequestId:state.rawProviderWire.providerRequestId??null,responseId:wire.id,completedAt:state.plannerCompletedAt,
      source:structuredClone(source),referenceId:state.preparation.attachedReferenceId,sourceAssetId:source.assetId,
      decisionSha256:timing?.decisionSha256??null,targetTempoBpm:timing?.proof.targetTempoBpm??state.authoringContract?.input.currentPart.requestedTempoBpm??null,
      maximumDurationSeconds:action.maximumDurationSeconds??state.authoringContract?.input.binding.maximumDurationSeconds,requestedRole:'bass',receivedKind:proposal?.kind??canonical.kind??null,
      receivedRole:typeof proposal?.requestedRole==='string'?proposal.requestedRole.slice(0,160):null,code,
      status:code==='contextual_bass_authoring_declined'?'declined':'rejected',canRequestNewAuthoring:code!=='contextual_bass_authoring_declined',
      originalRequestBytesRetained:Boolean(state.providerRequestEvidence),generationAdmissionVerified:false};
    return {...proof,rejectionSha256:hash(proof)};
  }catch{return null;}
}
