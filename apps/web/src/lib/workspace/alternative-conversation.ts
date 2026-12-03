import type { CoproducerProposal, CreateCoproducerProposalInput, RationalSelection, ReinterpretationDraftSelection, SongPlanRead } from '../control-api';
import { selectedReinterpretationDraft } from './reinterpretation-drafts.ts';

export type AlternativeEditScope = RationalSelection & {revisionId:string;allowedChanges:string[]};
export type AlternativeEditTarget = {selection:ReinterpretationDraftSelection;scope:AlternativeEditScope};

export function alternativeEditContext(plan:SongPlanRead, target:AlternativeEditTarget) {
  const draft=selectedReinterpretationDraft(plan.currentRevision.document,target.selection);
  if(!draft) throw new Error('This alternative is no longer available. Choose its saved version again; this request has not been sent to the Song score.');
  if(target.scope.revisionId.toLowerCase()!==plan.currentRevision.id.toLowerCase()) throw new Error('The Song changed. Choose Edit written music in chat again to confirm the current alternative and passage.');
  const occurrence=draft.composition.occurrences.find(item=>item.id===target.scope.occurrenceId);
  const part=draft.composition.parts.find(item=>item.id===target.scope.partId);
  if(!occurrence||!part||!draft.composition.voices.some(voice=>voice.occurrenceId===occurrence.id&&voice.partId===part.id&&(!target.scope.voiceId||voice.id===target.scope.voiceId))) throw new Error('Choose a current section and part in this alternative before requesting a written edit.');
  if(target.scope.alternatives) throw new Error('Choose a single musical suggestion before editing this saved alternative.');
  if(target.scope.allowedChanges.some(value=>!['pitch','timing','dynamics'].includes(value))) throw new Error('Choose a supported written change.');
  if(!target.scope.allowedChanges.length) throw new Error('This passage is locked. Choose an allowed written change before continuing.');
  const changes=target.scope.allowedChanges.map(value=>({pitch:'notes',timing:'rhythm',dynamics:'velocity'}[value])).join(', ');
  return {draft,label:`${draft.title} · ${occurrence.name} · ${part.name} · ${changes}`};
}

/** Explicit written-edit intent is separate from selecting or auditioning an alternative. */
export function alternativeConversationRequest(plan:SongPlanRead,target:AlternativeEditTarget,message:string):CreateCoproducerProposalInput {
  const {draft}=alternativeEditContext(plan,target);
  const {revisionId:_revisionId,...rationalSelection}=target.scope;
  return {baseRevisionId:plan.currentRevision.id,message:message.trim(),mode:'conversation',
    alternativeEditSelection:{draftId:draft.id,materialSha256:draft.materialSha256},
    context:{kind:'song',id:plan.songId,rationalSelection:structuredClone({...rationalSelection,alternatives:false})}};
}

/** Follow only a confirmed same-revision Apply, never a proposed or historical successor. */
export function appliedAlternativeSelection(proposal:CoproducerProposal,plan:SongPlanRead,selection:ReinterpretationDraftSelection|null):ReinterpretationDraftSelection|null {
  if(proposal.status!=='applied'||proposal.appliedRevisionId?.toLowerCase()!==plan.currentRevision.id.toLowerCase()) return null;
  const operation=proposal.operations.find(item=>item.type==='edit_reinterpretation_alternative');
  if(!operation||!selection||operation.predecessorSelection.draftId.toLowerCase()!==selection.draftId.toLowerCase()||operation.predecessorSelection.materialSha256!==selection.materialSha256) return null;
  const next=selectedReinterpretationDraft(plan.currentRevision.document,operation.successorSelection);
  return next?{draftId:next.id,materialSha256:next.materialSha256}:null;
}
