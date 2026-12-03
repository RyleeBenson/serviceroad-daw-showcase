import type {CoproducerProposal} from './control-api';
import type {CompositionRun} from './phase-a-api';

/** SQL and API UUID casing differs; a completed run and its proposal are one identity. */
export function selectCompositionReview(runs:CompositionRun[],proposals:CoproducerProposal[],revisionId:string) {
  const revision=revisionId.toLowerCase();
  const completed=runs.filter(run=>run.status==='completed'&&run.proposalId);
  const completedIds=new Set(completed.map(run=>run.proposalId!.toLowerCase()));
  const availableIds=new Set(proposals.map(proposal=>proposal.id.toLowerCase()));
  return {
    pending:proposals.find(proposal=>proposal.baseRevisionId.toLowerCase()===revision&&proposal.status==='proposed'&&(completedIds.has(proposal.id.toLowerCase())||proposal.operations?.some(op=>['edit_rational_composition','replace_rational_phrase','rational_composition_alternatives','edit_reinterpretation_alternative'].includes(op.type))))||null,
    needsRefresh:completed.some(run=>run.state.baseRevisionId?.toLowerCase()===revision&&!availableIds.has(run.proposalId!.toLowerCase()))
  };
}
