const SHA256 = /^[a-f0-9]{64}$/;

function requirePin(value, field) {
  if (typeof value !== 'string' || !SHA256.test(value)) {
    throw new Error(`The retained ${field} must be a lowercase SHA-256 hash.`);
  }
  return value;
}

function outputText(evidence) {
  const output = evidence?.output;
  if (!Array.isArray(output)) return '';
  return output.flatMap(item => Array.isArray(item?.content) ? item.content : [])
    .filter(content => content?.type === 'output_text' && typeof content.text === 'string')
    .map(content => content.text)
    .join('');
}

/**
 * Recover a completed, checkpointed criterion-index mapping response from the
 * qualification failure history. The cached parsed value is intentionally
 * ignored; the value is reconstructed only from the retained provider output.
 */
export function recoverCatalogMappingReceipt({ preparedRepair, sourceReviewEvidence, failures = [] } = {}) {
  if (preparedRepair == null || sourceReviewEvidence == null) return null;
  if (!Array.isArray(failures)) throw new Error('Catalog mapping recovery failures must be an array.');

  const mappingRequestSha256 = requirePin(preparedRepair.mappingRequestSha256, 'mapping request pin');
  const sourceReviewRequestSha256 = requirePin(preparedRepair.sourceReviewRequestSha256, 'source review request pin');
  const actualSourceReviewRequestSha256 = requirePin(sourceReviewEvidence.requestSha256, 'source review evidence request hash');
  if (actualSourceReviewRequestSha256 !== sourceReviewRequestSha256) return null;

  for (let index = failures.length - 1; index >= 0; index -= 1) {
    const failure = failures[index];
    const repairEvidence = failure?.reviewRepairEvidence;
    if (failure?.evidence?.requestSha256 !== sourceReviewRequestSha256
      || repairEvidence?.status !== 'completed'
      || repairEvidence?.httpStatus !== 200
      || repairEvidence?.requestSha256 !== mappingRequestSha256) {
      continue;
    }

    const text = outputText(repairEvidence);
    if (!text) throw new Error('The matching completed catalog mapping receipt has no retained output_text.');
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error('The matching completed catalog mapping receipt has malformed output_text JSON.');
    }

    return {
      mappingRequestSha256,
      sourceReviewRequestSha256,
      response: {
        value,
        evidence: structuredClone(repairEvidence)
      }
    };
  }
  return null;
}
