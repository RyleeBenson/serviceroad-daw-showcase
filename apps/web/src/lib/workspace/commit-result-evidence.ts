type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const hash = (value: unknown): string | null => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null;

/** Only the saved result/manifest is evidence here, never the currently edited Plan. */
export function commitResultEvidence(value: unknown) {
  const result = row(value);
  const manifest = row(row(result.commit).manifest);
  const generation = row(row(result.result).generation);
  const receipt = row(generation.effectiveReceipt);
  const envelope = row(manifest.rendererRequest);
  const options = row(row(envelope.request).options);
  const abc = typeof options.abc === 'string' ? options.abc : null;
  const submittedHash = hash(envelope.submitted_abc_sha256) ?? hash(manifest.submittedAbcSha256);
  const receiptHash = hash(receipt.submitted_abc_sha256);
  const projection = row(manifest.compositionProjection);
  const submitted = Boolean(abc?.trim());
  const fullScore = submitted && projection.mode === 'complete_score_experimental' && projection.includedInRendererRequest === true;
  const parsed = row(receipt.server_parsed_values);
  const effective = row(receipt.effective_yue2_settings);
  const textMatches = submitted && parsed.parsed_abc === abc && effective.parsed_abc === abc;
  const requestHash = hash(envelope.submitted_request_sha256);
  const identityMatches = typeof generation.id === 'string' && typeof receipt.client_generation_id === 'string'
    && generation.id.toLowerCase() === receipt.client_generation_id.toLowerCase()
    && requestHash !== null && hash(receipt.submitted_request_sha256) === requestHash;
  const receiptMatches = Boolean(identityMatches && submittedHash && receiptHash === submittedHash && textMatches);
  const receiptMismatch = submitted && Object.keys(receipt).length > 0 && !receiptMatches;
  let abcLabel = fullScore ? 'Complete score ABC submitted' : submitted ? 'ABC submitted' : 'ABC submission not recorded';
  if (submitted) abcLabel += receiptMatches ? ' · receipt hash and text match' : receiptMismatch ? ' · receipt mismatch or incomplete evidence' : ' · receipt verification unavailable';
  else if (Array.isArray(manifest.abcFragments) && manifest.abcFragments.length) abcLabel = 'Linked ABC recorded · submitted request unavailable';
  else if (Object.keys(options).length) abcLabel = 'No ABC submitted';

  // A proximity comparison, not semantic-truncation telemetry or musical approval.
  const maxTokens = effective.semantic_max_tokens;
  const pinnedYue = identityMatches && receipt.model === 'yue2-q4' && effective.semantic_max_tokens === parsed.semantic_max_tokens;
  const allowanceSeconds = pinnedYue && typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens > 0 ? maxTokens / 25 : null;
  const takes = row(result.result).takes;
  const durations = Array.isArray(takes) ? takes.map(take => {
    const t = row(take);
    const ms = row(t.audio).durationMs;
    const seconds = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms / 1000 : null;
    return {
      id: typeof t.id === 'string' ? t.id : '', seconds, allowanceSeconds,
      nearLimit: seconds !== null && allowanceSeconds !== null && Math.abs(seconds - allowanceSeconds) <= 0.04
    };
  }) : [];
  return { abcLabel, submitted, fullScore, receiptMatches, receiptMismatch, submittedHash, receiptHash, durations };
}

export function observedCommitStatus(record: unknown, active: unknown): string {
  const saved = row(record);
  const current = row(active);
  const commit = row(current.commit);
  const savedId = saved.commitId ?? saved.id;
  const activeId = commit.commitId ?? commit.id;
  return typeof savedId === 'string' && typeof activeId === 'string' && savedId.toLowerCase() === activeId.toLowerCase() && typeof row(current.generation).status === 'string'
    ? String(row(current.generation).status) : typeof saved.status === 'string' ? saved.status : 'unknown';
}
