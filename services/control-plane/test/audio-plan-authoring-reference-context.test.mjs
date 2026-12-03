import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { musicalReferenceContext } from '../src/music-reference-context.mjs';
import { parseMusicReferenceAbc } from '../src/music-reference-abc.mjs';
import { decodeLosslessMusicalEventGraph } from '../src/audio-plan-authoring-symbolic-graph.mjs';
import {
  AUDIO_PLAN_AUTHORING_REFERENCE_PROJECTION_VERSION,
  audioPlanAuthoringReferenceContext,
  projectRetainedAudioPlanPlanningRequest,
  isAuthoringReferenceProjectionOnlyChange
} from '../src/audio-plan-authoring-reference-context.mjs';

const sourceAbc = 'X:1\nT:Complete selected source\nM:4/4\nL:1/8\nK:C\n' + 'CDEF GABc|'.repeat(3000);
const sha = value => createHash('sha256').update(value).digest('hex');
const parsed = { format: 'abc', parserVersion: 'fixture-abc-v1',
  sha256: sha(sourceAbc), exactSourceText: sourceAbc,
  tracks: [{ id: 'lead', events:
  Array.from({ length: 3000 }, (_, index) => ({
    kind: 'note', startQuarterNotes: { numerator: String(index), denominator: '2' },
    durationQuarterNotes: { numerator: '1', denominator: '2' }, pitch: 60 + index % 12
  })) }] };
const audio = {
  id: 'source-reference', contentHash: 'a'.repeat(64), kind: 'audio',
  reviewState: 'needs_review', sourceAsset: { assetId: 'source-asset', sha256: 'b'.repeat(64) },
  intendedRole: 'develop this recording', observations: 'Keep its rhythmic contour',
  imported: structuredClone(parsed), symbolic: structuredClone(parsed),
  transcription: {
    kind: 'audio_transcription', status: 'needs_review', importStatus: 'parsed',
    parserVersion: parsed.parserVersion,
    currentAbc: sourceAbc, currentAbcSha256: sha(sourceAbc),
    rawAbc: sourceAbc, rawAbcSha256: sha(sourceAbc),
    claims: { perfectTranscription: false, humanMusicalReviewRecorded: false },
    evidence: { rawResponse: 'audit only'.repeat(2000) }
  }
};
const score = {
  id: 'score-reference', contentHash: 'd'.repeat(64), kind: 'confirmed_transcription',
  reviewState: 'confirmed', imported: { events: [{ kind: 'note', pitchName: 'C4' }] }
};
const prior = {
  instructions: 'Author the complete selected source.',
  schema: { type: 'object' },
  outputBudgetProfile: 'audio-plan-authoring-v2',
  input: {
    authoringContractVersion: 4, brief: 'Develop a whole song',
    references: musicalReferenceContext([audio, score]),
    musicalContext: {
      sourceTranscription: {
        referenceId: audio.id, referenceContentHash: audio.contentHash,
        currentAbc: sourceAbc, currentAbcSha256: sha(sourceAbc),
        abc: sourceAbc, abcSha256: sha(sourceAbc), reviewed: false
      }
    }
  }
};

test('projects all selected source notation once without mutating saved references', () => {
  const saved = structuredClone(audio);
  const projected = projectRetainedAudioPlanPlanningRequest(prior);
  const source = projected.input.references[0];
  assert.equal(source.transcription.currentAbc, sourceAbc);
  assert.equal(source.transcription.currentAbcSha256, audio.transcription.currentAbcSha256);
  assert.equal(source.sourceAsset.sha256, audio.sourceAsset.sha256);
  assert.equal(source.observations, audio.observations);
  assert.equal(source.ownerGuidanceEvidence.length, 2);
  assert.equal(source.imported, undefined);
  assert.equal(source.symbolic, undefined);
  assert.equal(projected.input.musicalContext.sourceTranscription.currentAbc, undefined);
  assert.equal(projected.input.musicalContext.sourceTranscription.abc, undefined);
  assert.deepEqual(projected.input.musicalContext.sourceTranscription.notationReference, {
    referenceId: audio.id, referenceContentHash: audio.contentHash,
    field: 'transcription.currentAbc', completeSelectedNotation: true
  });
  assert.equal(projected.input.referenceProjectionVersion, AUDIO_PLAN_AUTHORING_REFERENCE_PROJECTION_VERSION);
  assert.deepEqual(projected.input.references[1].symbolic, score.imported);
  assert.deepEqual(audio, saved);
  assert.ok(Buffer.byteLength(JSON.stringify(projected.input)) < Buffer.byteLength(JSON.stringify(prior.input)) / 4);
});

test('certifies only the deterministic reference projection, not another request change', () => {
  const projected = projectRetainedAudioPlanPlanningRequest(prior);
  assert.equal(isAuthoringReferenceProjectionOnlyChange(prior, projected), true);
  assert.equal(isAuthoringReferenceProjectionOnlyChange(prior, {
    ...projected, input: { ...projected.input, brief: 'Different owner direction' }
  }), false);
  assert.equal(isAuthoringReferenceProjectionOnlyChange(prior, {
    ...projected, outputBudgetProfile: 'audio-plan-v1'
  }), false);
  assert.throws(() => projectRetainedAudioPlanPlanningRequest(projected));
});

test('a direct reference view matches the projected retained view', () => {
  assert.deepEqual(audioPlanAuthoringReferenceContext([audio, score]),
    projectRetainedAudioPlanPlanningRequest(prior).input.references);
});

test('fails closed rather than discard different notation aliases', () => {
  const divergent = structuredClone(audio);
  divergent.symbolic.tracks[0].events[0].pitch = 127;
  assert.throws(() => audioPlanAuthoringReferenceContext([divergent]));
  const mismatched = structuredClone(prior);
  mismatched.input.musicalContext.sourceTranscription.abc = 'different notation';
  assert.throws(() => projectRetainedAudioPlanPlanningRequest(mismatched));
});

test('retains each distinct original and intermediate correction notation once', () => {
  const original = 'X:1\nK:C\nCDEF|';
  const intermediate = 'X:1\nK:C\nCDEG|';
  const selected = 'X:1\nK:C\nCDEA|';
  const corrected = structuredClone(audio);
  corrected.transcription.rawAbc = original;
  corrected.transcription.rawAbcSha256 = sha(original);
  corrected.transcription.currentAbc = selected;
  corrected.transcription.currentAbcSha256 = sha(selected);
  corrected.imported.exactSourceText = selected;
  corrected.imported.sha256 = sha(selected);
  corrected.symbolic = structuredClone(corrected.imported);
  corrected.transcription.corrections = [
    { previousAbc: original, previousAbcSha256: sha(original),
      correctedAbc: intermediate, correctedAbcSha256: sha(intermediate),
      reviewerId: 'owner', reviewNote: 'first correction' },
    { previousAbc: intermediate, previousAbcSha256: sha(intermediate),
      correctedAbc: selected, correctedAbcSha256: sha(selected),
      reviewerId: 'owner', reviewNote: 'final correction' }
  ];
  corrected.review = { humanReviewed: true, reviewNote: 'selected correction' };
  corrected.provenance = { reviewedFromSnapshotHash: 'e'.repeat(64) };
  corrected.kind = 'confirmed_transcription';
  corrected.reviewState = 'confirmed';
  const view = audioPlanAuthoringReferenceContext([corrected])[0];
  assert.equal(view.transcription.currentAbc, selected);
  assert.deepEqual(view.transcription.historicalAbcVersions,
    [{ sha256: sha(original), abc: original }, { sha256: sha(intermediate), abc: intermediate }]);
  assert.equal(view.transcription.corrections[0].reviewNote, 'first correction');
  assert.equal(view.transcription.corrections[1].reviewNote, 'final correction');
  assert.equal(view.transcription.corrections[0].previousAbc, undefined);
  assert.deepEqual(view.review, corrected.review);
  assert.deepEqual(view.provenance, corrected.provenance);
});

test('retains failed-import notation and rejects unaccounted or conflicting fields', () => {
  const failed = structuredClone(audio);
  failed.transcription.importStatus = 'import_failed';
  failed.transcription.rawAbc = 'X:1\nK:C\nC|';
  failed.transcription.rawAbcSha256 = sha(failed.transcription.rawAbc);
  failed.transcription.currentAbc = 'X:1\nK:C\nD|';
  failed.transcription.currentAbcSha256 = sha(failed.transcription.currentAbc);
  delete failed.imported;
  delete failed.symbolic;
  const view = audioPlanAuthoringReferenceContext([failed])[0];
  assert.equal(view.transcription.currentAbc, failed.transcription.currentAbc);
  assert.deepEqual(view.transcription.historicalAbcVersions,
    [{ sha256: sha(failed.transcription.rawAbc), abc: failed.transcription.rawAbc }]);
  assert.throws(() => audioPlanAuthoringReferenceContext([{ ...audio, newMusicalFact: 'must not vanish' }]));
  assert.throws(() => audioPlanAuthoringReferenceContext([{
    ...score, symbolic: { events: [{ kind: 'rest' }] }
  }]));
  const duplicates = structuredClone(prior);
  duplicates.input.references.push(structuredClone(duplicates.input.references[0]));
  assert.throws(() => projectRetainedAudioPlanPlanningRequest(duplicates));
  assert.throws(() => audioPlanAuthoringReferenceContext([score, { ...score, contentHash: 'f'.repeat(64) }]));
});

test('retains complete parsed rational events and source coordinates with a verified round trip', () => {
  const exactAbc = 'X:1\nT:Parsed source\nM:4/4\nL:1/8\nK:C\nCDEF|GABc|';
  const graph = parseMusicReferenceAbc(Buffer.from(exactAbc, 'utf8'));
  const parsedAudio = structuredClone(audio);
  parsedAudio.imported = structuredClone(graph);
  parsedAudio.symbolic = structuredClone(graph);
  parsedAudio.transcription.rawAbc = exactAbc;
  parsedAudio.transcription.rawAbcSha256 = sha(exactAbc);
  parsedAudio.transcription.currentAbc = exactAbc;
  parsedAudio.transcription.currentAbcSha256 = sha(exactAbc);
  parsedAudio.transcription.parserVersion = graph.parserVersion;
  const view = audioPlanAuthoringReferenceContext([parsedAudio])[0];
  assert.equal(view.parsedMusicalMaterial.graph.exactSourceText, undefined);
  assert.equal(view.parsedMusicalMaterial.graph.exactSourceTextReference, 'transcription.currentAbc');
  const restored = decodeLosslessMusicalEventGraph(view.parsedMusicalMaterial, exactAbc);
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), graph);
  const event = restored.tracks[0].events[0];
  assert.equal(typeof event.midi, 'number');
  assert.equal(typeof event.startQuarterNotes.numerator, 'string');
  assert.equal(typeof event.durationQuarterNotes.denominator, 'string');
  assert.equal(event.sourceLocation.measure, 1);
  assert.equal(event.sourceLocation.voice, restored.tracks[0].id);
});

test('retains complete model-facing listening observations and rejects altered review aliases', () => {
  const listened = structuredClone(audio);
  delete listened.transcription;
  delete listened.imported;
  delete listened.symbolic;
  listened.audioObservationSet = {
    observationSetId: 'listening-evidence', observationSetHash: 'f'.repeat(64),
    sourceReferenceId: 'original-audio',
    source: { originalSha256: 'b'.repeat(64), selectedSamples: {
      startSample: '0', endSample: '48000' }, sampleRateHz: 48000 },
    coverage: { truncation: false, uncoveredWindows: [] },
    observations: [{ id: 'obs-1', category: 'rhythm', description: 'Continuous kick pattern',
      sourceTimeEstimate: { startSeconds: 0, endSeconds: 1 },
      evidenceBasis: { responseHash: 'e'.repeat(64) } }],
    components: [{ id: 'kick', observationIds: ['obs-1'], possibleRoles: ['percussion'] }],
    reviewState: 'needs_review', qualification: 'app_native_receipt_musically_unqualified'
  };
  listened.audioObservationReview = { state: 'needs_review', ownerCorrection: listened.observations };
  const projected = audioPlanAuthoringReferenceContext([listened])[0];
  assert.deepEqual(projected.audioObservationSet, listened.audioObservationSet);
  assert.deepEqual(projected.audioObservationReview, listened.audioObservationReview);
  const changed = structuredClone(listened);
  changed.audioObservationReview.ownerCorrection = 'A different owner correction';
  assert.throws(() => audioPlanAuthoringReferenceContext([changed]));
});

test('rejects unknown reference and transcription kinds or missing saved notation hashes', () => {
  assert.throws(() => audioPlanAuthoringReferenceContext([{ ...audio, kind: 'future_kind' }]));
  const unknownTranscription = structuredClone(audio);
  unknownTranscription.transcription.kind = 'future_kind';
  assert.throws(() => audioPlanAuthoringReferenceContext([unknownTranscription]));
  const missingHash = structuredClone(audio);
  delete missingHash.transcription.rawAbcSha256;
  assert.throws(() => audioPlanAuthoringReferenceContext([missingHash]));
  const missingCorrectionHash = structuredClone(audio);
  missingCorrectionHash.transcription.corrections = [{ previousAbc: sourceAbc,
    correctedAbc: sourceAbc, correctedAbcSha256: sha(sourceAbc) }];
  assert.throws(() => audioPlanAuthoringReferenceContext([missingCorrectionHash]));
});

test('retains repository and conversation source-preparation identity fields', () => {
  // listMusicReferences adds createdAt; conversation source-preparation saves
  // these flat exact audio asset and selected-sample fields.
  const prepared = {
    id: 'prepared-recording', contentHash: '9'.repeat(64),
    createdAt: '2026-10-23T00:00:00Z', schemaVersion: 1,
    songId: 'song-1', kind: 'audio', assetId: 'asset-1', sha256: '8'.repeat(64),
    contentType: 'audio/wav', byteCount: '192000', startSample: '0',
    endSample: '48000', sampleRateHz: 48000, sampleCount: '48000',
    audioRegionId: 'region-1', intendedRole: 'keep the source theme',
    observations: '', reviewState: 'needs_review',
    provenance: { conversationSourcePreparation: { preparationId: 'prep-1' } }
  };
  const projected = audioPlanAuthoringReferenceContext([prepared])[0];
  for (const key of ['createdAt', 'songId', 'assetId', 'sha256', 'contentType',
    'byteCount', 'startSample', 'endSample', 'sampleRateHz', 'sampleCount',
    'audioRegionId', 'provenance']) {
    assert.deepEqual(projected[key], prepared[key], key);
  }
});
