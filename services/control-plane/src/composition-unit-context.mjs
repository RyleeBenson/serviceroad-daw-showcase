import { sha256Hex, stableJson } from './domain.mjs';
import { validateCompositionUnitV3 } from './composition-v3.mjs';
import { expandCompositionPatterns, normalizeCompositionUnitRationals } from './composition-patterns.mjs';
import { normalizeAuthoredCompositionMotifPlacements } from './composition-motif-authoring-contract.mjs';
import { reorderCompositionUnitEntryVoiceV3 } from './composition-entry-voice.mjs';

function clone(value) {
  return structuredClone(value);
}

function hashJson(value) {
  return sha256Hex(stableJson(value));
}

function jsonBytes(value) {
  return Buffer.byteLength(stableJson(value), 'utf8');
}

function patternBeat(value, { positive = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== 2 || !Object.hasOwn(value, 'n') || !Object.hasOwn(value, 'd')
    || !Number.isInteger(value.n) || Math.abs(value.n) > 1_000_000_000
    || !Number.isInteger(value.d) || value.d < 1 || value.d > 1_000_000_000) {
    throw new Error('pattern timing is outside the exact composition-unit rational contract');
  }
  let a = Math.abs(value.n), b = value.d;
  while (b) [a, b] = [b, a % b];
  if (a !== 1 || (positive && value.n <= 0) || (!positive && value.n < 0)) {
    throw new Error('pattern timing is not a reduced nonnegative composition-unit beat');
  }
}

function validatePatternInputRationals(unit) {
  for (const pattern of unit.patterns ?? []) {
    patternBeat(pattern.repeatEveryBeats, { positive: true });
    for (const event of pattern.events ?? []) patternBeat(event.startBeat);
  }
}

/**
 * Build safe previous-unit context. `rawOutput` must come from the caller's
 * verified immutable completed-attempt receipt; this helper only proves that
 * its deterministic expansion is exactly the retained canonical unit.
 */
export function buildCompositionUnitContext({ retainedUnit, rawOutput = null, validationContext, contractVersion = 1, priorUnits = [] } = {}) {
  if (!retainedUnit || typeof retainedUnit !== 'object' || Array.isArray(retainedUnit)) {
    throw new TypeError('A retained composition unit is required.');
  }
  if (!validationContext || typeof validationContext !== 'object' || Array.isArray(validationContext)) {
    throw new TypeError('An exact composition-unit validation context is required.');
  }

  const retainedCanonical = validateCompositionUnitV3(clone(retainedUnit), validationContext);
  const retainedUnitSha256 = hashJson(retainedUnit);
  const retainedIsCanonical = hashJson(retainedCanonical) === retainedUnitSha256;

  const retainedJsonBytes = jsonBytes(retainedUnit);
  const rawOutputSha256 = rawOutput && typeof rawOutput === 'object' && !Array.isArray(rawOutput)
    ? hashJson(rawOutput)
    : null;
  const fallback = (reason, rawCanonicalSha256 = null, rawJsonBytes = null) => ({
    unit: clone(retainedUnit),
    proof: {
      encoding: 'retained_expanded',
      fallbackReason: reason,
      retainedUnitSha256,
      rawOutputSha256,
      rawCanonicalSha256,
      retainedJsonBytes,
      rawJsonBytes,
      selectedJsonBytes: retainedJsonBytes,
      savedBytes: 0
    }
  });

  // Valid older receipts may omit optional fields that the validator expands.
  // Keep their exact saved representation; compression must never normalize it.
  if (!retainedIsCanonical) return fallback('noncanonical_retained_representation');
  if (!rawOutputSha256) return fallback('no_verified_raw_output');
  if (!Array.isArray(rawOutput.patterns) || rawOutput.patterns.length === 0) return fallback('no_patterns');

  let normalizedRaw;
  let candidateCanonical;
  let rawJsonBytes;
  let entryVoiceCompilation;
  try {
    const canonical = normalizeAuthoredCompositionMotifPlacements(rawOutput, { planDocument: validationContext.planDocument,
      occurrenceId: validationContext.occurrenceId, contractVersion, priorUnits });
    normalizedRaw = normalizeCompositionUnitRationals(canonical);
    const ordered = reorderCompositionUnitEntryVoiceV3(normalizedRaw);
    normalizedRaw = ordered.unit;
    entryVoiceCompilation = ordered.audit;
    rawJsonBytes = jsonBytes(normalizedRaw);
    // Pattern expansion reduces its arithmetic output; check source timing
    // fields first so oversized or malformed provider fractions cannot be
    // hidden by that expansion.
    validatePatternInputRationals(normalizedRaw);
    candidateCanonical = validateCompositionUnitV3(
      expandCompositionPatterns(normalizedRaw),
      validationContext
    );
  } catch {
    return fallback('invalid_raw_output', null, rawJsonBytes ?? null);
  }

  const rawCanonicalSha256 = hashJson(candidateCanonical);
  if (rawCanonicalSha256 !== retainedUnitSha256) {
    return fallback('canonical_mismatch', rawCanonicalSha256, rawJsonBytes);
  }
  if (rawJsonBytes >= retainedJsonBytes) {
    return fallback('not_smaller', rawCanonicalSha256, rawJsonBytes);
  }

  return {
    unit: normalizedRaw,
    proof: {
      encoding: 'provider_patterns',
      retainedUnitSha256,
      rawOutputSha256,
      rawCanonicalSha256,
      ...(entryVoiceCompilation?.changed ? { entryVoiceCompilation } : {}),
      retainedJsonBytes,
      rawJsonBytes,
      selectedJsonBytes: rawJsonBytes,
      savedBytes: retainedJsonBytes - rawJsonBytes
    }
  };
}
