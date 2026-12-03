type ProposalReference = { songId: string; baseRevisionId: string; status: string; operations: unknown[] };
export type KeepGateInput = {
  proposal: ProposalReference;
  songId: string | null;
  revisionId: string | null;
  recordsReady: boolean;
  operationsSafe: boolean;
  originalMatchesCurrent: boolean;
  busy: boolean;
  unsavedEdits: boolean;
};
const sameId = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/** Plain-language reason the Keep action is unavailable, or null when it can proceed. */
export function keepBlockReason(input: KeepGateInput): string | null {
  if (input.busy) return 'Still working — wait for the current action to finish, then try Keep again.';
  if (input.unsavedEdits) return 'You have unsaved plan edits. Save or discard them before keeping this proposal.';
  if (!input.recordsReady) return 'Still loading the saved plan and proposal history.';
  if (input.proposal.status !== 'proposed') return 'This proposal is no longer open.';
  if (input.proposal.operations.length === 0) return 'This proposal contains no changes to keep.';
  if (!sameId(input.proposal.songId, input.songId)) return 'This proposal belongs to a different song.';
  if (!sameId(input.proposal.baseRevisionId, input.revisionId) || !input.originalMatchesCurrent)
    return 'The plan changed since this proposal was written. Review the current plan first — keeping it now would apply to the wrong base.';
  if (!input.operationsSafe) return 'This proposal includes a change the workspace cannot apply safely yet. Dismiss it, or ask for a narrower change.';
  return null;
}
export function canKeepSuggestion(input: KeepGateInput): boolean {
  return keepBlockReason(input) === null;
}

export function canDismissSuggestion(input: {
  proposal: Pick<ProposalReference, 'songId' | 'status'>;
  songId: string | null;
  historyReady: boolean;
  busy: boolean;
}): boolean {
  return input.historyReady && !input.busy && input.proposal.status === 'proposed'
    && !!input.songId && input.proposal.songId.toLowerCase() === input.songId.toLowerCase();
}
