import { audioObservationContext, validateAudioObservationSet } from './audio-perception-contract.mjs';
import { sha256Hex, stableJson } from './domain.mjs';
import { encodeLosslessMusicalEventGraph } from './audio-plan-authoring-symbolic-graph.mjs';

// This is a provider-facing musical view, not a replacement for immutable reference
// snapshots. In particular, an audio transcription's complete selected ABC is sent
// once; its two equivalent parsed compatibility copies stay in storage.
export const AUDIO_PLAN_AUTHORING_REFERENCE_PROJECTION_VERSION = 'audio-plan-authoring-reference-v1';

const clone = value => structuredClone(value);
const supportedReferenceKinds = new Set([
  'lyrics', 'notes', 'audio', 'midi', 'abc', 'score', 'confirmed_transcription'
]);
const select = (value, keys) => Object.fromEntries(keys
  .filter(key => value?.[key] !== undefined)
  .map(key => [key, clone(value[key])]));
const accountedReferenceFields = new Set([
  'id', 'contentHash', 'createdAt', 'schemaVersion', 'kind', 'sha256', 'origin', 'reviewState',
  'sourceAsset', 'selection', 'intendedRole', 'observations', 'text',
  'sourceTimingInterpretation', 'review', 'provenance', 'analysisEvidenceSha256',
  'songId', 'assetId', 'contentType', 'byteCount', 'startSample', 'endSample',
  'sampleRateHz', 'sampleCount', 'audioRegionId',
  'audioObservationSet', 'audioObservationReview', 'ownerGuidanceEvidence',
  'transcription', 'imported', 'symbolic', 'importFailure',
  'providerEvidence', 'providerUsage', 'evidence', 'request', 'instructions',
  'rawResponse', 'providerOutput', 'fileName'
]);

function transcriptionView(record) {
  const known = new Set([
    'schemaVersion', 'kind', 'sourceAsset', 'sourceSha256', 'selection',
    'decodedSource', 'selectionHash', 'parserVersion', 'parserLimitations',
    'sourceReferenceContentHash', 'rawAbc', 'rawAbcSha256', 'currentAbc',
    'currentAbcSha256', 'provider', 'usage', 'evidence', 'uncertainty',
    'corrections', 'claims', 'extractionHash', 'parserWarnings', 'importStatus',
    'status', 'review', 'recordHash'
  ]);
  const unknown = Object.keys(record).filter(key => !known.has(key));
  if (unknown.length) throw new TypeError(`Audio Plan transcription has unaccounted fields: ${unknown.join(', ')}.`);
  const notation = (value, expectedHash, label) => {
    if (typeof value !== 'string') throw new TypeError(`Audio Plan ${label} notation is missing.`);
    if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)) {
      throw new TypeError(`Audio Plan ${label} saved notation hash is missing or invalid.`);
    }
    const actual = sha256Hex(value);
    if (actual !== expectedHash) {
      throw new TypeError(`Audio Plan ${label} notation hash differs from its saved evidence.`);
    }
    return { sha256: actual, abc: value };
  };
  const selected = notation(record.currentAbc, record.currentAbcSha256, 'selected');
  const versions = new Map();
  const retain = (value, expectedHash, label) => {
    const version = notation(value, expectedHash, label);
    if (version.sha256 !== selected.sha256) versions.set(version.sha256, version);
  };
  retain(record.rawAbc, record.rawAbcSha256, 'original');
  const corrections = (record.corrections ?? []).map((correction, index) => {
    retain(correction.previousAbc, correction.previousAbcSha256, `correction ${index} previous`);
    retain(correction.correctedAbc, correction.correctedAbcSha256, `correction ${index} result`);
    const { previousAbc, correctedAbc, ...metadata } = correction;
    return clone(metadata);
  });
  return {
    ...select(record, [
      'schemaVersion', 'kind', 'status', 'importStatus', 'recordHash',
      'sourceAsset', 'sourceSha256', 'selection', 'decodedSource', 'selectionHash',
      'sourceReferenceContentHash', 'extractionHash', 'currentAbcSha256',
      'rawAbcSha256', 'parserVersion', 'parserLimitations', 'parserWarnings',
      'uncertainty', 'claims', 'review'
    ]),
    currentAbc: selected.abc,
    ...(versions.size ? { historicalAbcVersions: [...versions.values()] } : {}),
    ...(corrections.length ? { corrections } : {}),
    notationAuthority: 'selected_fallible_symbolic_interpretation',
    rawProviderEvidenceRetainedInSnapshot: true
  };
}

function ownerGuidanceEvidence(reference) {
  return [
    ...(typeof reference.observations === 'string' && reference.observations.trim()
      ? [{ id: `${reference.id}:owner_observations`, kind: 'owner_supplied_guidance',
        field: 'observations', text: reference.observations, referenceId: reference.id,
        referenceContentHash: reference.contentHash }] : []),
    ...(typeof reference.intendedRole === 'string' && reference.intendedRole.trim()
      && reference.intendedRole !== 'general'
      ? [{ id: `${reference.id}:owner_role`, kind: 'owner_supplied_guidance',
        field: 'intendedRole', text: reference.intendedRole, referenceId: reference.id,
        referenceContentHash: reference.contentHash }] : [])
  ];
}

export function audioPlanAuthoringReferenceContext(references) {
  if (!Array.isArray(references)) throw new TypeError('Audio Plan authoring needs saved reference snapshots.');
  const seenIds = new Set();
  return references.map(reference => {
    if (!reference || typeof reference !== 'object' || typeof reference.id !== 'string'
      || typeof reference.contentHash !== 'string' || typeof reference.kind !== 'string') {
      throw new TypeError('Audio Plan authoring needs identified reference snapshots.');
    }
    if (!supportedReferenceKinds.has(reference.kind)) {
      throw new TypeError('Audio Plan authoring has an unsupported reference kind.');
    }
    if (reference.transcription !== undefined
      && (!['audio', 'confirmed_transcription'].includes(reference.kind)
        || reference.transcription?.kind !== 'audio_transcription')) {
      throw new TypeError('Audio Plan authoring has an unsupported transcription kind.');
    }
    if (seenIds.has(reference.id)) throw new TypeError('Audio Plan authoring has duplicate reference IDs.');
    seenIds.add(reference.id);
    const unaccounted = Object.keys(reference).filter(key => !accountedReferenceFields.has(key));
    if (unaccounted.length) throw new TypeError(`Audio Plan reference has unaccounted fields: ${unaccounted.join(', ')}.`);
    const context = select(reference, [
      'id', 'contentHash', 'createdAt', 'schemaVersion', 'kind', 'sha256', 'origin', 'reviewState',
      'sourceAsset', 'selection', 'intendedRole', 'observations', 'text',
      'sourceTimingInterpretation', 'review', 'provenance', 'analysisEvidenceSha256',
      'songId', 'assetId', 'contentType', 'byteCount', 'startSample', 'endSample',
      'sampleRateHz', 'sampleCount', 'audioRegionId',
      'importFailure'
    ]);
    if (reference.kind === 'audio') {
      const guidance = ownerGuidanceEvidence(reference);
      if (reference.ownerGuidanceEvidence !== undefined
        && stableJson(reference.ownerGuidanceEvidence) !== stableJson(guidance)) {
        throw new TypeError('The retained owner guidance alias differs from its saved reference.');
      }
      context.ownerGuidanceEvidence = guidance;
    } else if (reference.ownerGuidanceEvidence !== undefined) {
      throw new TypeError('A non-audio reference has an unexpected owner guidance alias.');
    }
    if (reference.audioObservationSet) {
      if (reference.audioObservationSet.identity) {
        validateAudioObservationSet(reference.audioObservationSet, { snapshot: reference });
        context.audioObservationSet = audioObservationContext(reference.audioObservationSet);
      } else if (typeof reference.audioObservationSet.observationSetId === 'string'
        && typeof reference.audioObservationSet.observationSetHash === 'string') {
        // A retained provider request already contains this verified view.
        context.audioObservationSet = clone(reference.audioObservationSet);
      } else throw new TypeError('Audio Plan authoring has an unrecognized listening evidence view.');
      const review = {
        state: reference.reviewState, ownerCorrection: reference.observations || null
      };
      if (reference.audioObservationReview !== undefined
        && stableJson(reference.audioObservationReview) !== stableJson(review)) {
        throw new TypeError('The retained audio observation review differs from its saved reference.');
      }
      context.audioObservationReview = review;
    } else if (reference.audioObservationReview !== undefined) {
      throw new TypeError('Audio observation review has no saved listening evidence.');
    }
    if (reference.transcription?.kind === 'audio_transcription') {
      const record = reference.transcription;
      if (reference.imported && reference.symbolic
        && stableJson(reference.imported) !== stableJson(reference.symbolic)) {
        throw new TypeError('The saved imported and symbolic compatibility views differ.');
      }
      context.transcription = transcriptionView(record);
      const parsed = reference.symbolic ?? reference.imported;
      if (record.importStatus === 'parsed' && !parsed) {
        throw new TypeError('Parsed audio transcription has no full symbolic event graph.');
      }
      if (parsed) {
        if (record.importStatus !== 'parsed' || parsed.exactSourceText !== record.currentAbc
          || parsed.sha256 !== record.currentAbcSha256
          || parsed.parserVersion !== record.parserVersion) {
          throw new TypeError('The parsed musical event graph is not the selected complete transcription.');
        }
        context.parsedMusicalMaterial = encodeLosslessMusicalEventGraph(parsed, record.currentAbc);
      }
      // Imported and symbolic are compatibility copies. One complete parsed
      // graph remains model-visible as a verified lossless event table.
    } else if (reference.imported || reference.symbolic) {
      // MIDI, ABC and reviewed-score references have no selected audio ABC.
      // Carry their complete symbolic event graph once, without a second alias.
      if (reference.imported && reference.symbolic
        && stableJson(reference.imported) !== stableJson(reference.symbolic)) {
        throw new TypeError('The saved imported and symbolic musical sources differ.');
      }
      context.symbolic = clone(reference.symbolic ?? reference.imported);
    }
    return context;
  });
}

export function projectRetainedAudioPlanPlanningRequest(priorRequest) {
  if (!priorRequest?.input || !Array.isArray(priorRequest.input.references)
    || priorRequest.input.referenceProjectionVersion !== undefined
    || !priorRequest.input.musicalContext?.sourceTranscription) {
    throw new TypeError('Only an unprojected retained Audio Plan planning request can be projected.');
  }
  const projected = clone(priorRequest);
  const selected = projected.input.musicalContext.sourceTranscription;
  if (typeof selected.referenceId !== 'string' || typeof selected.referenceContentHash !== 'string') {
    throw new TypeError('The retained selected source has no immutable reference binding.');
  }
  if (selected.abc !== undefined && selected.abc !== selected.currentAbc) {
    throw new TypeError('The retained selected source has different notation aliases.');
  }
  const matches = projected.input.references.filter(reference => reference.id === selected.referenceId);
  if (matches.length !== 1 || matches[0].contentHash !== selected.referenceContentHash) {
    throw new TypeError('The retained selected notation has no unique immutable source reference.');
  }
  const bound = matches[0];
  if (!bound.transcription || bound.transcription.currentAbc !== selected.currentAbc
    || sha256Hex(selected.currentAbc) !== bound.transcription.currentAbcSha256
    || selected.currentAbcSha256 !== undefined
      && selected.currentAbcSha256 !== bound.transcription.currentAbcSha256
    || selected.abcSha256 !== undefined
      && selected.abcSha256 !== bound.transcription.currentAbcSha256) {
    throw new TypeError('The retained selected notation does not match its full source reference.');
  }
  projected.input.references = audioPlanAuthoringReferenceContext(projected.input.references);
  delete selected.currentAbc;
  delete selected.abc;
  selected.notationReference = { referenceId: selected.referenceId,
    referenceContentHash: selected.referenceContentHash,
    field: 'transcription.currentAbc', completeSelectedNotation: true };
  projected.input.referenceProjectionVersion = AUDIO_PLAN_AUTHORING_REFERENCE_PROJECTION_VERSION;
  return projected;
}

export function isAuthoringReferenceProjectionOnlyChange(priorRequest, successorRequest) {
  try {
    return stableJson(projectRetainedAudioPlanPlanningRequest(priorRequest)) === stableJson(successorRequest);
  } catch {
    return false;
  }
}
