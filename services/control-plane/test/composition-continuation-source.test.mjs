import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleCompositionV3, validateCompositionUnitV3 } from '../src/composition-v3.mjs';
import { buildCompositionContinuationSeed, validateCompositionContinuationSeed } from '../src/composition-continuation-source.mjs';
import { buildLegacyMotifOccurrenceNormalizationProof, normalizeLegacyMotifOccurrenceIds } from '../src/composition-continuation-legacy-motif-normalization.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = (n, d = 1) => ({ n, d });
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const ids = {
  song: '28f4110a-44da-4736-bbb3-d7173d28e375',
  plan: 'b51e0113-cb32-4533-9150-f32019c60452',
  sourceRevision: 'b5988219-2a2d-4eb0-ac1e-55621e3bff53',
  targetRevision: '5bbf8fa1-5ee5-45fd-a20c-4d89455d9873',
  run: 'ebae7e1d-4164-4163-b94c-5457d1250017',
  newRun: '8441f69b-545a-49c2-a1d5-c53e38eb7ec1',
  review: 'e1bafabe-33c5-41c0-b375-e333e7df5a48',
  newReview: '71052ea9-6fe6-4831-ae04-7f36051282a4',
  proposal: 'ae522198-4f26-4539-a449-8a4a342fac26',
  appliedRevision: 'a3f898fe-3d17-4d2f-8ad4-4e609847f3f1',
  keyPart: 'keys',
  vocalPart: 'voice',
  firstOccurrence: 'intro',
  lastOccurrence: 'ending',
  motif: 'riff'
};

function planDocument() {
  return {
    schemaVersion: 1,
    title: 'Source song',
    notes: 'Keep the arrangement complete.',
    sectionDefinitions: [],
    sectionInstances: [],
    musicalPlan: {
      schemaVersion: 1,
      style: 'Rock',
      brief: 'Two short sections with a returning riff.',
      vocalTreatment: 'Instrumental.',
      durationSeconds: 1,
      parts: [
        { id: ids.keyPart, name: 'Guitar', role: 'Play the riff.', kind: 'pitched', required: true },
        { id: ids.vocalPart, name: 'Vocal', role: 'No vocals in this source.', kind: 'vocal', required: false }
      ],
      occurrences: [
        {
          id: ids.firstOccurrence, name: 'Intro', startBeat: beat(0), durationBeats: beat(1),
          requiredPartIds: [ids.keyPart], recurringIdeaIds: [ids.motif],
          harmonicIntent: 'Establish C.', transitionIntent: 'Carry the riff into the ending.'
        },
        {
          id: ids.lastOccurrence, name: 'Ending', startBeat: beat(1), durationBeats: beat(1),
          requiredPartIds: [ids.keyPart], recurringIdeaIds: [ids.motif],
          harmonicIntent: 'Resolve to C.', transitionIntent: 'Finish the song with no following section.'
        }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [{ id: ids.motif, description: 'A compact repeated guitar riff.' }],
      lyrics: [],
      referenceUses: [],
      protectedMaterial: [],
      ending: { occurrenceId: ids.lastOccurrence, intent: 'End on a held C.' },
      openChoices: []
    }
  };
}

function fixture({ proposalStatus = 'stale', withAppliedReceipt = false } = {}) {
  const sourcePlanDocument = planDocument();
  const sourcePlanSha256 = hash(sourcePlanDocument);
  const references = [];
  const referenceSetSha256 = referenceSetHash(references);
  const sourceUnits = [
    {
      schemaVersion: 1, runId: ids.run, planRevisionId: ids.sourceRevision, planSha256: sourcePlanSha256,
      occurrenceId: ids.firstOccurrence,
      voices: [{ id: 'intro:guitar', partId: ids.keyPart, name: 'Guitar', kind: 'pitched' }],
      events: [{ id: 'intro:entry', occurrenceId: ids.firstOccurrence, partId: ids.keyPart, voiceId: 'intro:guitar', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60, motifId: ids.motif }],
      harmony: [],
      motifs: [{ occurrenceId: ids.firstOccurrence, motifId: ids.motif, startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['intro:entry'] }],
      grooveMap: [],
      transition: { fromOccurrenceId: ids.firstOccurrence, toOccurrenceId: ids.lastOccurrence, intent: 'Carry the riff into the ending.', eventIds: ['intro:entry', 'ending:entry'] }
    },
    {
      schemaVersion: 1, runId: ids.run, planRevisionId: ids.sourceRevision, planSha256: sourcePlanSha256,
      occurrenceId: ids.lastOccurrence,
      voices: [{ id: 'ending:guitar', partId: ids.keyPart, name: 'Guitar', kind: 'pitched' }],
      events: [{ id: 'ending:entry', occurrenceId: ids.lastOccurrence, partId: ids.keyPart, voiceId: 'ending:guitar', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60, motifId: ids.motif }],
      harmony: [],
      motifs: [{ occurrenceId: ids.lastOccurrence, motifId: ids.motif, startBeat: beat(0), durationBeats: beat(1), relation: 'repeat', eventIds: ['ending:entry'] }],
      grooveMap: [],
      ending: { occurrenceId: ids.lastOccurrence, intent: 'End on a held C.', eventIds: ['ending:entry'] }
    }
  ];
  const composition = assembleCompositionV3({
    planDocument: sourcePlanDocument, planRevisionId: ids.sourceRevision, planSha256: sourcePlanSha256,
    runId: ids.run, planReviewId: ids.review, referenceSetSha256,
    units: sourceUnits, title: 'Source song'
  });
  const state = {
    baseRevisionId: ids.sourceRevision,
    planSha256: sourcePlanSha256,
    planDocument: clone(sourcePlanDocument),
    referenceSetSha256,
    references,
    palette: { motifs: [{ id: ids.motif, description: 'A compact repeated guitar riff.' }], developmentStrategy: 'Introduce, then repeat.' },
    units: clone(sourceUnits),
    attempts: sourceUnits.map((unit, index) => ({
      id: index === 0 ? '14cf806d-b4af-4e95-82db-82ab61708150' : '5975ef04-29af-429a-b6ef-c4ad5ccb5791',
      stage: `occurrence:${unit.occurrenceId}`, status: 'completed', outputSha256: hash(unit)
    })),
    composition,
    compositionSha256: hash(composition),
    requiresPlanConformance: false
  };
  const afterDocument = { ...clone(sourcePlanDocument), schemaVersion: 2, composition: clone(composition) };
  const sourceProposal = {
    id: ids.proposal,
    songId: ids.song,
    songPlanId: ids.plan,
    baseRevisionId: ids.sourceRevision,
    status: proposalStatus,
    appliedRevisionId: proposalStatus === 'applied' ? ids.appliedRevision : null,
    operations: [{
      type: 'compose_reviewed_plan', runId: ids.run, reviewId: ids.review,
      planSha256: sourcePlanSha256, referenceSetSha256, composition: clone(composition), compositionSha256: hash(composition)
    }],
    beforeDocument: clone(sourcePlanDocument),
    afterDocument
  };
  const sourceAppliedPlan = withAppliedReceipt && proposalStatus === 'applied' ? {
    songId: ids.song, songPlanId: ids.plan,
    currentRevision: {
      id: ids.appliedRevision, parentRevisionId: ids.sourceRevision,
      document: clone(afterDocument)
    }
  } : null;
  const sourceRun = {
    id: ids.run, songId: ids.song, reviewId: ids.review, proposalId: ids.proposal, status: 'completed', state
  };
  const targetPlanDocument = clone(sourcePlanDocument);
  const targetPlan = targetPlanDocument.musicalPlan;
  targetPlan.style = 'Alternative rock';
  targetPlan.brief = 'Keep the original riff; clarify the bass entrance and ending.';
  targetPlan.vocalTreatment = 'Instrumental; no vocal part.';
  targetPlan.parts[0].role = 'Play the riff; bass joins only when named.';
  targetPlan.occurrences[0].name = 'Opening';
  targetPlan.occurrences[0].harmonicIntent = 'Establish C, with the bass entering at the opening of bar three.';
  targetPlan.occurrences[0].transitionIntent = 'Carry the riff into the revised ending.';
  targetPlan.occurrences[1].harmonicIntent = 'Resolve firmly to C.';
  targetPlan.motifs[0].description = 'The guitar riff begins alone; shared bass joins at the planned entrance.';
  targetPlan.ending.intent = 'End with a full held C chord.';
  const targetPlanSha256 = hash(targetPlanDocument);
  const input = {
    sourceRun, sourceProposal, sourceAppliedPlan,
    newRunId: ids.newRun,
    planDocument: targetPlanDocument,
    planRevisionId: ids.targetRevision,
    planSha256: targetPlanSha256,
    planReviewId: ids.newReview,
    referenceSetSha256,
    references
  };
  return { input, sourceRun, sourceProposal, sourceAppliedPlan, sourceUnits, composition, sourcePlanDocument, targetPlanDocument };
}

test('seeds a clarified approved Plan from exact completed source units and keeps source music unchanged', () => {
  const f = fixture();
  const originalRunHash = hash(f.sourceRun);
  const originalProposalHash = hash(f.sourceProposal);
  const seed = buildCompositionContinuationSeed(f.input);

  assert.equal(seed.units.length, 2);
  assert.equal(seed.units[0].runId, ids.newRun);
  assert.equal(seed.units[0].planRevisionId, ids.targetRevision);
  assert.equal(seed.units[0].planSha256, f.input.planSha256);
  assert.equal(seed.units[0].transition.intent, 'Carry the riff into the revised ending.');
  assert.equal(seed.units[1].ending.intent, 'End with a full held C chord.');
  assert.deepEqual(seed.units.map(unit => unit.events), f.sourceUnits.map(unit => unit.events));
  assert.deepEqual(seed.units.map(unit => unit.motifs), f.sourceUnits.map(unit => unit.motifs));
  assert.deepEqual(seed.palette, f.sourceRun.state.palette);
  assert.deepEqual(seed.seedSource.sourceUnitRefs.map(item => item.occurrenceId), [ids.firstOccurrence, ids.lastOccurrence]);
  assert.deepEqual(seed.seedSource.sourceUnitRefs.map(item => item.sourceAttemptId), f.sourceRun.state.attempts.map(item => item.id));
  assert.equal(seed.seedSource.sourceMusicSha256, seed.seedSource.targetMusicSha256);
  assert.equal(seed.seedSource.transitionIntentRebindings.length, 1);
  assert.ok(seed.seedSource.endingIntentRebinding);
  assert.equal(seed.seedSource.kind, 'completed_composition_continuation');
  assert.equal(Object.hasOwn(seed, 'attempts'), false);
  assert.equal(hash(f.sourceRun), originalRunHash);
  assert.equal(hash(f.sourceProposal), originalProposalHash);
});

test('accepts a proof-bound legacy motif occurrenceId sidecar while preserving the raw source state hash', () => {
  const f = fixture();
  const rawUnit = f.sourceRun.state.units[0];
  delete rawUnit.motifs[0].occurrenceId;
  const rawStateSha256 = hash(f.sourceRun.state);
  const normalizationResults = f.sourceRun.state.units.map((unit, index) => {
    const occurrenceId = f.sourcePlanDocument.musicalPlan.occurrences[index].id;
    const canonicalUnit = validateCompositionUnitV3(unit, {
      planDocument: f.sourcePlanDocument,
      planRevisionId: f.sourceRun.state.baseRevisionId,
      planSha256: f.sourceRun.state.planSha256,
      runId: f.sourceRun.id,
      occurrenceId
    });
    return normalizeLegacyMotifOccurrenceIds({ rawUnit: unit, canonicalUnit, occurrenceId });
  });
  const canonicalUnits = normalizationResults.map(result => result.unit);
  const proof = buildLegacyMotifOccurrenceNormalizationProof({ sourceRunId: f.sourceRun.id, sourceRunStateSha256: rawStateSha256,
    rawUnits: f.sourceRun.state.units, normalizationResults });
  Object.defineProperties(f.sourceRun, {
    continuationCanonicalUnits: { value: canonicalUnits, enumerable: false },
    continuationUnitNormalization: { value: proof, enumerable: false }
  });
  f.sourceRun.sqlAttestedScore = {
    schemaVersion: 1,
    sourceRunId: f.sourceRun.id,
    sourceRunStateSha256: rawStateSha256,
    compositionSha256: f.sourceRun.state.compositionSha256,
    unitsSha256: hash(f.sourceRun.state.units),
    planSha256: f.sourceRun.state.planSha256,
    referenceSetSha256: f.sourceRun.state.referenceSetSha256,
    canonicalUnitsSha256: hash(canonicalUnits),
    unitNormalizationSha256: proof.proofSha256
  };

  const seed = buildCompositionContinuationSeed(f.input);
  assert.equal(hash(f.sourceRun.state), rawStateSha256);
  assert.equal(seed.seedSource.sourceRunStateSha256, rawStateSha256);
  assert.equal(seed.seedSource.sourceUnitNormalization.proofSha256, proof.proofSha256);
  assert.deepEqual(seed.seedSource.sourceUnitNormalization.units[0].addedPlacementIndexes, [0]);
  assert.deepEqual(seed.units[0].motifs, canonicalUnits[0].motifs.map(motif => ({ ...motif, occurrenceId: 'intro' })));

  const rebuilt = validateCompositionContinuationSeed({
    sourceRun: f.sourceRun,
    sourceProposal: f.sourceProposal,
    sourceAppliedPlan: f.sourceAppliedPlan,
    seedSource: seed.seedSource,
    units: seed.units,
    palette: seed.palette,
    planDocument: f.input.planDocument,
    references: f.input.references
  });
  assert.deepEqual(rebuilt.seedSource, seed.seedSource);
});

test('rejects a legacy source unit that omits motif identity without its exact sidecar', () => {
  const f = fixture();
  delete f.sourceRun.state.units[0].motifs[0].occurrenceId;
  assert.throws(() => buildCompositionContinuationSeed(f.input), /not in canonical saved form/);
});

test('allows an unchanged approved Plan in a separately identified continuation run', () => {
  const f = fixture();
  const input = clone(f.input);
  input.planDocument = clone(f.sourcePlanDocument);
  input.planSha256 = hash(input.planDocument);
  const seed = buildCompositionContinuationSeed(input);
  assert.equal(seed.units[0].planSha256, input.planSha256);
  assert.deepEqual(seed.units.map(unit => unit.events), f.sourceUnits.map(unit => unit.events));

  input.planRevisionId = ids.sourceRevision;
  input.planReviewId = ids.review;
  const sameApproval = buildCompositionContinuationSeed(input);
  assert.equal(sameApproval.seedSource.targetPlanReviewId, ids.review);

  const changedPlanWithOldReview = clone(f.input);
  changedPlanWithOldReview.planReviewId = ids.review;
  assert.throws(() => buildCompositionContinuationSeed(changedPlanWithOldReview), /existing Plan approval/);
});

test('accepts stale unapplied source proposal and validates an optional exact applied revision receipt', () => {
  const stale = fixture({ proposalStatus: 'stale' });
  assert.equal(buildCompositionContinuationSeed(stale.input).seedSource.sourceProposalStatus, 'stale');

  const applied = fixture({ proposalStatus: 'applied', withAppliedReceipt: true });
  const seed = buildCompositionContinuationSeed(applied.input);
  assert.equal(seed.seedSource.sourceAppliedRevisionId, ids.appliedRevision);
  assert.equal(seed.seedSource.sourceAppliedPlanProof.revisionId, ids.appliedRevision);
  const rebuilt = validateCompositionContinuationSeed({
    ...applied.input,
    seedSource: seed.seedSource,
    units: seed.units,
    palette: seed.palette
  });
  assert.deepEqual(rebuilt, seed);
  const tampered = clone(applied.input);
  tampered.sourceAppliedPlan.currentRevision.document.notes = 'modified after apply';
  tampered.sourceAppliedPlan.currentRevision.document.composition = clone(applied.composition);
  assert.throws(() => buildCompositionContinuationSeed(tampered), /applied source Plan revision/);
});

test('rejects mismatched source hashes, run/proposal identity, and unapproved proposal status', () => {
  const wrongCompositionHash = fixture();
  wrongCompositionHash.input.sourceRun.state.compositionSha256 = '0'.repeat(64);
  assert.throws(() => buildCompositionContinuationSeed(wrongCompositionHash.input), /composition hash/);

  const wrongProposal = fixture();
  wrongProposal.input.sourceProposal.operations[0].runId = ids.newRun;
  assert.throws(() => buildCompositionContinuationSeed(wrongProposal.input), /source proposal operation/);

  const dismissed = fixture({ proposalStatus: 'dismissed' });
  assert.throws(() => buildCompositionContinuationSeed(dismissed.input), /Only a proposed, stale, or applied/);

  const wrongRunStatus = fixture();
  wrongRunStatus.input.sourceRun.status = 'review_required';
  assert.throws(() => buildCompositionContinuationSeed(wrongRunStatus.input), /completed source/);
});

test('rejects changed occurrence timing/order, part identity or kind, and Plan maps', () => {
  const occurrenceTiming = fixture();
  occurrenceTiming.input.planDocument.musicalPlan.occurrences[0].durationBeats = beat(2);
  occurrenceTiming.input.planDocument.musicalPlan.occurrences[1].startBeat = beat(2);
  occurrenceTiming.input.planDocument.musicalPlan.durationSeconds = 1.5;
  occurrenceTiming.input.planSha256 = hash(occurrenceTiming.input.planDocument);
  assert.throws(() => buildCompositionContinuationSeed(occurrenceTiming.input), /occurrence structure/);

  const occurrenceOrder = fixture();
  occurrenceOrder.input.planDocument.musicalPlan.occurrences.reverse();
  occurrenceOrder.input.planDocument.musicalPlan.occurrences.forEach((item, index) => { item.startBeat = beat(index); });
  occurrenceOrder.input.planDocument.musicalPlan.ending.occurrenceId = occurrenceOrder.input.planDocument.musicalPlan.occurrences.at(-1).id;
  occurrenceOrder.input.planSha256 = hash(occurrenceOrder.input.planDocument);
  assert.throws(() => buildCompositionContinuationSeed(occurrenceOrder.input), /occurrence structure/);

  const partIdentity = fixture();
  partIdentity.input.planDocument.musicalPlan.parts[0].id = 'bass';
  partIdentity.input.planDocument.musicalPlan.occurrences.forEach(item => { item.requiredPartIds = ['bass']; });
  partIdentity.input.planSha256 = hash(partIdentity.input.planDocument);
  assert.throws(() => buildCompositionContinuationSeed(partIdentity.input), /occurrence structure/);

  const partKind = fixture();
  partKind.input.planDocument.musicalPlan.parts[0].kind = 'percussion';
  partKind.input.planSha256 = hash(partKind.input.planDocument);
  assert.throws(() => buildCompositionContinuationSeed(partKind.input), /occurrence structure|unit|kind/);

  const meterMap = fixture();
  meterMap.input.planDocument.musicalPlan.meterMap[0].numerator = 3;
  meterMap.input.planSha256 = hash(meterMap.input.planDocument);
  assert.throws(() => buildCompositionContinuationSeed(meterMap.input), /occurrence structure/);
});

test('rejects changed lyrics and source-reference pins', () => {
  const f = fixture();
  const input = clone(f.input);
  const lyrics = 'la';
  const lyricSha256 = sha256Hex(lyrics);
  const lyricReference = {
    id: 'cd60a7b5-68a6-47cc-bffa-37bcf0312003',
    kind: 'lyrics', text: lyrics, sha256: lyricSha256, origin: 'supplied', reviewState: 'confirmed', contentHash: hash({ lyrics })
  };
  input.sourceRun.state.references = [lyricReference];
  input.sourceRun.state.referenceSetSha256 = referenceSetHash([lyricReference]);
  input.sourceRun.state.composition.provenance.referenceSetSha256 = input.sourceRun.state.referenceSetSha256;
  input.sourceRun.state.compositionSha256 = hash(input.sourceRun.state.composition);
  input.sourceProposal.operations[0].referenceSetSha256 = input.sourceRun.state.referenceSetSha256;
  input.sourceProposal.operations[0].composition = clone(input.sourceRun.state.composition);
  input.sourceProposal.operations[0].compositionSha256 = input.sourceRun.state.compositionSha256;
  input.sourceProposal.afterDocument.composition = clone(input.sourceRun.state.composition);
  input.references = [clone(lyricReference)];
  input.referenceSetSha256 = referenceSetHash(input.references);
  input.planDocument.musicalPlan.lyrics = [{
    referenceId: lyricReference.id, text: lyrics, sha256: lyricSha256, origin: 'supplied',
    placements: [{ occurrenceId: ids.lastOccurrence, partId: ids.vocalPart, startBeat: beat(1), endBeat: beat(2), textStart: 0, textEnd: 2 }]
  }];
  input.planSha256 = hash(input.planDocument);
  assert.throws(() => buildCompositionContinuationSeed(input), /lyrics|placements/);

  const changedReference = fixture();
  changedReference.input.references = [{ id: 'cd60a7b5-68a6-47cc-bffa-37bcf0312003', contentHash: '1'.repeat(64), kind: 'score', reviewState: 'confirmed' }];
  changedReference.input.referenceSetSha256 = referenceSetHash(changedReference.input.references);
  assert.throws(() => buildCompositionContinuationSeed(changedReference.input), /reference snapshots/);
});

test('rebuilds a persisted seed from source records after a legal proposal status advance', () => {
  const f = fixture({ proposalStatus: 'proposed' });
  const seed = buildCompositionContinuationSeed(f.input);
  f.sourceProposal.status = 'stale';
  f.sourceProposal.updatedAt = '2026-09-30T00:00:00.000Z';
  const staleRebuilt = validateCompositionContinuationSeed({
    sourceRun: f.sourceRun,
    sourceProposal: f.sourceProposal,
    seedSource: seed.seedSource,
    units: seed.units,
    palette: seed.palette,
    planDocument: f.targetPlanDocument,
    references: f.input.references
  });
  assert.deepEqual(staleRebuilt, seed);

  f.sourceProposal.status = 'applied';
  f.sourceProposal.appliedRevisionId = ids.appliedRevision;
  const appliedReceipt = {
    songId: ids.song,
    songPlanId: ids.plan,
    currentRevision: {
      id: ids.appliedRevision,
      parentRevisionId: ids.sourceRevision,
      document: clone(f.sourceProposal.afterDocument)
    }
  };

  const rebuilt = validateCompositionContinuationSeed({
    sourceRun: f.sourceRun,
    sourceProposal: f.sourceProposal,
    sourceAppliedPlan: appliedReceipt,
    seedSource: seed.seedSource,
    units: seed.units,
    palette: seed.palette,
    planDocument: f.targetPlanDocument,
    references: f.input.references
  });
  assert.deepEqual(rebuilt, seed);

  const changedUnits = clone(seed.units);
  changedUnits[0].events[0].midi += 1;
  assert.throws(() => validateCompositionContinuationSeed({
    sourceRun: f.sourceRun, sourceProposal: f.sourceProposal, sourceAppliedPlan: appliedReceipt,
    seedSource: seed.seedSource, units: changedUnits, palette: seed.palette,
    planDocument: f.targetPlanDocument, references: f.input.references
  }), /saved continuation units/);
});

test('rejects self-hashed seed forgeries, changed immutable proposal content, and illegal status rollback', () => {
  const f = fixture({ proposalStatus: 'stale' });
  const seed = buildCompositionContinuationSeed(f.input);
  const forgedProof = clone(seed.seedSource);
  forgedProof.sourceUnitRefs[0].sourceAttemptId = 'f97a1441-285c-44fe-8496-8f430d779f35';
  delete forgedProof.seedSourceSha256;
  forgedProof.seedSourceSha256 = hash(forgedProof);
  assert.throws(() => validateCompositionContinuationSeed({
    sourceRun: f.sourceRun, sourceProposal: f.sourceProposal, seedSource: forgedProof,
    units: seed.units, palette: seed.palette, planDocument: f.targetPlanDocument, references: f.input.references
  }), /recomputed source and target evidence/);

  const changedProposal = clone(f.sourceProposal);
  changedProposal.afterDocument.notes = 'changed after the source run';
  assert.throws(() => validateCompositionContinuationSeed({
    sourceRun: f.sourceRun, sourceProposal: changedProposal, seedSource: seed.seedSource,
    units: seed.units, palette: seed.palette, planDocument: f.targetPlanDocument, references: f.input.references
  }), /exact source Plan plus completed composition/);

  const rolledBackProposal = clone(f.sourceProposal);
  rolledBackProposal.status = 'proposed';
  assert.throws(() => validateCompositionContinuationSeed({
    sourceRun: f.sourceRun, sourceProposal: rolledBackProposal, seedSource: seed.seedSource,
    units: seed.units, palette: seed.palette, planDocument: f.targetPlanDocument, references: f.input.references
  }), /unsupported proposed state/);
});

test('rejects invalid source unit membership and changed lyric/source locks rather than hiding them in the new envelope', () => {
  const badUnit = fixture();
  badUnit.input.sourceRun.state.units[0].events[0].midi = 61;
  assert.throws(() => buildCompositionContinuationSeed(badUnit.input), /units do not assemble|exact completed score/);

  const badReferencePin = fixture();
  badReferencePin.input.planDocument.musicalPlan.referenceUses = [{ referenceId: 'cd60a7b5-68a6-47cc-bffa-37bcf0312003', role: 'exact score', exact: true, placements: [] }];
  badReferencePin.input.planSha256 = hash(badReferencePin.input.planDocument);
  assert.throws(() => buildCompositionContinuationSeed(badReferencePin.input), /Reference use|references|reference/);
});
