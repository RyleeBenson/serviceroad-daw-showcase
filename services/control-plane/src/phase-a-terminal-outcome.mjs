/** Classify only a fully read, identity-bound provider terminal. An incomplete
 * response contains no reusable musical completion, including partial output. */
export function isCompleteComposerOutputLimit(evidence) {
  if (!evidence || evidence.terminalResponseComplete !== true || evidence.httpStatus !== 200
      || evidence.status !== 'incomplete' || evidence.incompleteDetails?.reason !== 'max_output_tokens'
      || evidence.providerError != null || typeof evidence.responseId !== 'string'
      || !evidence.responseId.trim() || evidence.responseId !== evidence.responseId.trim()
      || typeof evidence.dispatchedAt !== 'string' || typeof evidence.completedAt !== 'string') return false;
  if (evidence.responseStream === true) return evidence.stream?.terminalEventType === 'response.incomplete'
    && evidence.stream.responseId === evidence.responseId;
  return evidence.responseStream === false && evidence.stream == null;
}

export function composerOutputLimitDisplay(error) {
  const evidence=error?.details?.evidence;
  return error?.code==='composer_incomplete' && evidence?.terminalFailureCode==='composer_output_limit'
    && evidence.outcome==='incomplete' && isCompleteComposerOutputLimit(evidence)
    ? {code:'composer_output_limit',message:'The composer reached its output limit before finishing this music. No usable score or recording was produced. The incomplete response is saved; refreshing will not finish it or retry the request.'}
    : null;
}

export function musicalAttemptFailureStatus(error) {
  const evidence=error?.details?.evidence;
  if (evidence?.outcome==='not_dispatched' || evidence?.status==='not_dispatched') return 'not_dispatched';
  if (evidence?.outcome==='failed' || evidence?.status==='failed'
      || error?.code==='composer_incomplete' && evidence?.terminalFailureCode==='composer_output_limit'
        && evidence.outcome==='incomplete' && isCompleteComposerOutputLimit(evidence)) return 'failed';
  return 'outcome_unknown';
}
