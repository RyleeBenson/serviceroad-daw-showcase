import { sha256Hex, stableJson } from './domain.mjs';

const same = (left, right) => stableJson(left) === stableJson(right);
const clone = value => structuredClone(value);

function plainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return value;
}

/**
 * Verify the single known legacy continuation normalization: older saved
 * units may omit occurrenceId on motif placements, while the current unit
 * validator fills it from the enclosing unit. This helper accepts the
 * validator's result only when that is the complete difference.
 *
 * The input objects are never mutated. Callers must keep the raw source state
 * for source-state hashing and use `unit` only as a validated seed input.
 */
export function normalizeLegacyMotifOccurrenceIds({ rawUnit, canonicalUnit, occurrenceId } = {}) {
  plainObject(rawUnit, 'rawUnit');
  plainObject(canonicalUnit, 'canonicalUnit');
  if (typeof occurrenceId !== 'string' || !occurrenceId.trim()) {
    throw new TypeError('occurrenceId must be a non-empty string.');
  }
  if (rawUnit.occurrenceId !== occurrenceId || canonicalUnit.occurrenceId !== occurrenceId) {
    throw new Error('The raw and validated units must match the requested occurrence identity.');
  }

  const rawKeys = Object.keys(rawUnit).sort();
  const canonicalKeys = Object.keys(canonicalUnit).sort();
  if (!same(rawKeys, canonicalKeys)) {
    throw new Error('The validator changed unit-level fields beyond the supported legacy motif normalization.');
  }

  const rawHasMotifs = Object.hasOwn(rawUnit, 'motifs');
  const canonicalHasMotifs = Object.hasOwn(canonicalUnit, 'motifs');
  if (rawHasMotifs !== canonicalHasMotifs) {
    throw new Error('The validator changed whether the unit declares motif placements.');
  }

  const addedPlacementIndexes = [];
  const normalized = clone(rawUnit);
  if (rawHasMotifs) {
    if (!Array.isArray(rawUnit.motifs) || !Array.isArray(canonicalUnit.motifs)
      || rawUnit.motifs.length !== canonicalUnit.motifs.length) {
      throw new Error('The validator changed the motif placement list.');
    }
    for (let index = 0; index < rawUnit.motifs.length; index += 1) {
      const rawPlacement = plainObject(rawUnit.motifs[index], `rawUnit.motifs[${index}]`);
      const canonicalPlacement = plainObject(canonicalUnit.motifs[index], `canonicalUnit.motifs[${index}]`);
      if (!Object.hasOwn(rawPlacement, 'occurrenceId')) {
        const expectedPlacement = { ...clone(rawPlacement), occurrenceId };
        if (!same(expectedPlacement, canonicalPlacement)) {
          throw new Error(`The validator changed motif placement ${index} beyond adding its enclosing occurrenceId.`);
        }
        normalized.motifs[index] = expectedPlacement;
        addedPlacementIndexes.push(index);
      } else if (rawPlacement.occurrenceId !== occurrenceId || !same(rawPlacement, canonicalPlacement)) {
        throw new Error(`The validator changed existing motif placement ${index}.`);
      }
    }
  }

  if (!same(normalized, canonicalUnit)) {
    throw new Error('The validator changed fields beyond omitted motif placement occurrenceIds.');
  }

  const originalUnitSha256 = sha256Hex(stableJson(rawUnit));
  const canonicalUnitSha256 = sha256Hex(stableJson(canonicalUnit));
  return {
    unit: normalized,
    changed: addedPlacementIndexes.length > 0,
    occurrenceId,
    addedPlacementIndexes,
    originalUnitSha256,
    canonicalUnitSha256
  };
}

/** Build the content-bound sidecar stored outside the immutable source state. */
export function buildLegacyMotifOccurrenceNormalizationProof({
  sourceRunId,
  sourceRunStateSha256,
  rawUnits,
  normalizationResults
} = {}) {
  if (typeof sourceRunId !== 'string' || !sourceRunId.trim()) {
    throw new TypeError('sourceRunId must be a non-empty string.');
  }
  if (typeof sourceRunStateSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sourceRunStateSha256)) {
    throw new TypeError('sourceRunStateSha256 must be a lowercase SHA-256 value.');
  }
  if (!Array.isArray(rawUnits) || !Array.isArray(normalizationResults) || rawUnits.length !== normalizationResults.length) {
    throw new TypeError('rawUnits and normalizationResults must be same-length arrays.');
  }
  const units = normalizationResults.map((result, index) => {
    plainObject(result, `normalizationResults[${index}]`);
    if (result.occurrenceId !== rawUnits[index]?.occurrenceId || !Array.isArray(result.addedPlacementIndexes)
      || typeof result.changed !== 'boolean' || typeof result.originalUnitSha256 !== 'string'
      || typeof result.canonicalUnitSha256 !== 'string' || !result.unit || typeof result.unit !== 'object') {
      throw new Error(`Normalization result ${index} is incomplete or does not match its raw unit.`);
    }
    return {
      unitIndex: index,
      occurrenceId: result.occurrenceId,
      originalUnitSha256: result.originalUnitSha256,
      canonicalUnitSha256: result.canonicalUnitSha256,
      addedPlacementIndexes: [...result.addedPlacementIndexes]
    };
  });
  if (!normalizationResults.some(result => result.changed)) return null;
  const body = {
    schemaVersion: 1,
    kind: 'legacy_motif_placement_occurrence_id_backfill',
    sourceRunId,
    sourceRunStateSha256,
    rawUnitsSha256: sha256Hex(stableJson(rawUnits)),
    canonicalUnitsSha256: sha256Hex(stableJson(normalizationResults.map(result => result.unit))),
    units
  };
  return { ...body, proofSha256: sha256Hex(stableJson(body)) };
}
