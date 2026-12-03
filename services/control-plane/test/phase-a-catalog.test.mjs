import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import catalog from './fixtures/phase-a-catalog-v1.mjs';
import {
  loadPhaseACatalog, validatePhaseACatalog, validatePhaseAPlanForCase,
  validatePhaseACompositionForCase, buildPhaseAReviewRequest,
  checkExactSources, reviewPhaseACompositionWithLuna, sectionLabelMatches
} from '../scripts/qualify-phase-a-catalog.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { parseMusicReferenceMidi } from '../src/music-reference-midi.mjs';
import { parseMusicReferenceAbc } from '../src/music-reference-abc.mjs';
import {
  phaseAKnownAbc, phaseAKnownLyrics, phaseAKnownMidiBytes,
  phaseAKnownMidiEvents, phaseAKnownSourceFixtureSet, phaseAKnownReferenceMaterials
} from './fixtures/phase-a-catalog-sources-v1.mjs';

const EXPECTED_STRESS_IDS = [
  'polyphony', 'tuplets-swing', 'combined-meter-tempo', 'percussion-only',
  'repeated-occurrence-variation', 'vocal-placement', 'exact-source-preservation', 'ending-behavior'
];

function q(n, d = 1) { return { n, d }; }

function makePercussionContractFixture(testCase, { partialLyrics = false } = {}) {
  const objective = testCase.objectiveCriteria;
  const parts = objective.requiredParts.map((name, index) => ({
    id: `part-${index + 1}`, name, role: name, kind: 'percussion', required: true
  }));
  if (partialLyrics) parts.at(-1).kind = 'vocal';
  const bars = objective.sectionPlan;
  const beatsPerBar = 4 * Number(objective.meter.match(/(\d+)\s*\/\s*(\d+)/)[1])
    / Number(objective.meter.match(/(\d+)\s*\/\s*(\d+)/)[2]);
  const occurrences = [];
  let start = 0;
  for (const [index, row] of bars.entries()) {
    const duration = row.bars * beatsPerBar;
    occurrences.push({
      id: `occ-${index + 1}`,
      name: row.section,
      startBeat: q(start),
      durationBeats: q(duration),
      requiredPartIds: parts.map(part => part.id),
      harmonicIntent: 'Use rhythmic and timbral development; no pitched harmony is requested.',
      recurringIdeaIds: [],
      transitionIntent: index < bars.length - 1 ? 'Carry a complete rhythmic gesture into the next section.' : 'Complete the final rhythmic phrase.'
    });
    start += duration;
  }
  const meter = objective.meter.match(/(\d+)\s*\/\s*(\d+)/);
  const musicalPlan = {
    schemaVersion: 1,
    brief: testCase.brief,
    style: testCase.requestedStyle,
    durationSeconds: start * 60 / objective.tempoBpm,
    parts,
    occurrences,
    tempoMap: [{ atBeat: q(0), bpm: objective.tempoBpm }],
    meterMap: [{ atBeat: q(0), numerator: Number(meter[1]), denominator: Number(meter[2]) }],
    motifs: [], vocalTreatment: 'Instrumental; percussion ensemble only.', lyrics: [], referenceUses: [], protectedMaterial: [],
    openChoices: [], ending: { occurrenceId: occurrences.at(-1).id, intent: testCase.objectiveCriteria.endingIntent }
  };
  const planDocument = { schemaVersion: 2, title: testCase.title, musicalPlan };
  if (partialLyrics) musicalPlan.lyrics = [{ referenceId: 'test-lyrics', sha256: sha256Hex('Unplaced words'), text: 'Unplaced words', origin: 'supplied', placements: [{ occurrenceId: occurrences[0].id, partId: parts.at(-1).id, startBeat: q(0), endBeat: q(1), textStart: 0, textEnd: 1 }] }];
  const units = occurrences.map((occurrence, occurrenceIndex) => {
    const voices = parts.map((part, partIndex) => ({
      id: `${occurrence.id}:voice-${partIndex + 1}`,
      partId: part.id,
      name: part.name,
      kind: part.kind
    }));
    const events = parts.map((part, partIndex) => ({
      id: partIndex === 0 ? `${occurrence.id}:entry` : `${occurrence.id}:event-${partIndex + 1}`,
      partId: part.id,
      voiceId: voices[partIndex].id,
      startBeat: q(0),
      durationBeats: occurrence.durationBeats,
      kind: 'percussion',
      hitName: part.name
    }));
    if (partialLyrics) { events.at(-1).kind = 'note'; events.at(-1).midi = 60; delete events.at(-1).hitName; }
    const isFinal = occurrenceIndex === occurrences.length - 1;
    return {
      schemaVersion: 1,
      runId: 'contract-run',
      planRevisionId: 'contract-revision',
      planSha256: sha256Hex(stableJson(planDocument)),
      occurrenceId: occurrence.id,
      voices,
      events,
      harmony: [], motifs: [], grooveMap: [],
      ...(isFinal
        ? { ending: { intent: musicalPlan.ending.intent, eventIds: [events[0].id] } }
        : { transition: { toOccurrenceId: occurrences[occurrenceIndex + 1].id, intent: occurrence.transitionIntent, eventIds: [events[0].id, `${occurrences[occurrenceIndex + 1].id}:entry`] } })
    };
  });
  const composition = assembleCompositionV3({
    planDocument,
    planRevisionId: 'contract-revision',
    planSha256: sha256Hex(stableJson(planDocument)),
    runId: 'contract-run',
    units,
    title: testCase.title
  });
  return { planDocument, composition };
}

test('vocal stress qualification reports unplaced lyric characters as a failed check', () => {
  const testCase = structuredClone(catalog.cases.find(item => item.caseId === 'stress-percussion-only'));
  testCase.objectiveCriteria.stressId = 'vocal-placement';
  testCase.objectiveCriteria.lyricsMode = 'vocal';
  const { planDocument, composition } = makePercussionContractFixture(testCase, { partialLyrics: true });
  const result = validatePhaseACompositionForCase(testCase, composition, { planDocument });
  assert.equal(result.checks.find(check => check.id === 'composition-v3-integrity').status, 'passed');
  assert.equal(result.checks.find(check => check.id === 'stress-lyrics-character-coverage').status, 'failed');
  assert.equal(result.objectiveStatus, 'failed');
  assert(result.checks.every(check => typeof check.status === 'string'));
});

test('catalog is the locked 32-style sample plus 8 hybrids and 8 required stress cases', () => {
  const loaded = loadPhaseACatalog();
  const validation = validatePhaseACatalog(loaded);
  assert.equal(validation.valid, true, validation.errors.join('\n'));
  assert.deepEqual(validation.counts, { namedStyles: 32, namedStyleCases: 64, hybrids: 8, stressCases: 8, totalCases: 80 });
  assert.match(loaded.scope, /Open-prompt production remains unrestricted/);
  assert.match(loaded.scope, /not .*genre allowlist/i);
  assert.equal(loaded.cases.length, 80);
  assert.equal(loaded.cases.filter(item => item.caseKind === 'named-style').length, 64);
  assert.equal(loaded.cases.filter(item => item.caseKind === 'hybrid').length, 8);
  assert.equal(loaded.cases.filter(item => item.caseKind === 'stress').length, 8);
});

test('named style groups match the four approved eight-family coverage groups', () => {
  assert.deepEqual(catalog.coverageDenominator.map(group => group.styles.length), [8, 8, 8, 8]);
  assert.deepEqual(catalog.namedStyles.map(style => style.name), catalog.coverageDenominator.flatMap(group => group.styles));
  for (const style of catalog.namedStyles) {
    assert.equal(style.cases.length, 2, style.name);
    assert.ok(style.cases.every(item => item.coverageGroup === style.coverageGroup));
  }
  assert.equal(catalog.cases[0].caseId, 'style-pop-1');
  assert.match(catalog.cases[0].brief, /^Create one complete, original, editable song composition\./);
  assert.equal(catalog.cases[0].requestedStyle, 'Pop');
});

test('catalog cases carry long open-text briefs and three distinguishing criteria', () => {
  for (const item of catalog.cases) {
    assert.ok(item.brief.length > 300, item.caseId);
    assert.ok(item.requestedStyle.length > 0, item.caseId);
    assert.ok(!/supported genres are only|choose from this list|genre allowlist/i.test(item.brief), item.caseId);
    assert.ok(item.distinguishingCriteria.length >= 3, item.caseId);
    assert.ok(item.objectiveCriteria.sectionPlan.length >= 1, item.caseId);
    assert.ok(item.objectiveCriteria.requiredParts.length >= 1, item.caseId);
  }
});

test('locked stress cases are structurally distinct and include combined time-map coverage', () => {
  assert.deepEqual(catalog.stressCases.map(item => item.objectiveCriteria.stressId), EXPECTED_STRESS_IDS);
  const combined = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'combined-meter-tempo');
  assert.ok(combined.objectiveCriteria.meterMap.length > 1);
  assert.ok(combined.objectiveCriteria.tempoMap.length > 1);
  const percussionOnly = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'percussion-only');
  assert.equal(percussionOnly.objectiveCriteria.lyricsMode, 'instrumental');
  assert.equal(percussionOnly.objectiveCriteria.meter, '7/8');
  const exactSource = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'exact-source-preservation');
  assert.equal(exactSource.sourceFixtureId, phaseAKnownSourceFixtureSet.fixtureSetId);
  assert.deepEqual(exactSource.objectiveCriteria.sourceFixtureRequirements, ['lyrics', 'abc', 'midi']);
});

test('known source fixture has stable exact lyric, ABC, and four-bar MIDI material', () => {
  const hash = value => createHash('sha256').update(value).digest('hex');
  assert.equal(phaseAKnownSourceFixtureSet.lyrics.text, phaseAKnownLyrics);
  assert.equal(phaseAKnownSourceFixtureSet.lyrics.sha256, hash(phaseAKnownLyrics));
  assert.equal(phaseAKnownSourceFixtureSet.abc.text, phaseAKnownAbc);
  assert.equal(phaseAKnownSourceFixtureSet.abc.sha256, hash(phaseAKnownAbc));
  assert.equal(Buffer.from(phaseAKnownMidiBytes).subarray(0, 4).toString('ascii'), 'MThd');
  assert.equal(phaseAKnownSourceFixtureSet.midi.sha256, hash(Buffer.from(phaseAKnownMidiBytes)));
  assert.equal(phaseAKnownMidiEvents.length, 14);
  assert.equal(phaseAKnownMidiEvents.at(-1).startBeat.n + phaseAKnownMidiEvents.at(-1).durationBeats.n, 16);
  assert.equal(phaseAKnownSourceFixtureSet.midi.declaredBars, 4);
  const parsedMidi = parseMusicReferenceMidi(Buffer.from(phaseAKnownMidiBytes));
  const parsedAbc = parseMusicReferenceAbc(Buffer.from(phaseAKnownAbc));
  assert.deepEqual(parsedMidi.events.map(event => ({
    startBeat: { n: Number(event.startQuarterNotes.numerator), d: Number(event.startQuarterNotes.denominator) },
    durationBeats: { n: Number(event.durationQuarterNotes.numerator), d: Number(event.durationQuarterNotes.denominator) },
    midi: event.midi,
    velocity: event.velocity
  })), phaseAKnownMidiEvents);
  assert.deepEqual(parsedAbc.tracks[0].events.map(event => ({
    startBeat: { n: Number(event.startQuarterNotes.numerator), d: Number(event.startQuarterNotes.denominator) },
    durationBeats: { n: Number(event.durationQuarterNotes.numerator), d: Number(event.durationQuarterNotes.denominator) },
    midi: event.midi
  })), phaseAKnownMidiEvents.map(({ startBeat, durationBeats, midi }) => ({ startBeat, durationBeats, midi })));
  assert.equal(parsedMidi.timeSignatures[0].numerator, 4);
  assert.equal(parsedMidi.timeSignatures[0].denominator, 4);
  assert.equal(parsedMidi.tempoMap[0].microsecondsPerQuarter, 500000);
  const materials = phaseAKnownReferenceMaterials({ lyrics: 'lyrics-id', abc: 'abc-id', midi: 'midi-id' });
  assert.deepEqual(materials.lyrics[0], { referenceId: 'lyrics-id', text: phaseAKnownLyrics, sha256: phaseAKnownSourceFixtureSet.lyrics.sha256 });
  assert.equal(materials.abc[0].text, phaseAKnownAbc);
  assert.deepEqual(Buffer.from(materials.midi[0].bytes), Buffer.from(phaseAKnownMidiBytes));
});

test('exact-source check requires the canonical fixtures and concrete notation placements', () => {
  const stressCase = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'exact-source-preservation');
  const materials = phaseAKnownReferenceMaterials({ lyrics: 'lyrics-id', abc: 'abc-id', midi: 'midi-id' });
  const composition = { provenance: { approvedPlanDocument: { musicalPlan: {
    lyrics: [{ referenceId: 'lyrics-id', text: phaseAKnownLyrics, sha256: phaseAKnownSourceFixtureSet.lyrics.sha256, origin: 'supplied' }],
    referenceUses: ['abc-id', 'midi-id'].map(referenceId => ({
      referenceId, exact: true,
      placements: [{ occurrenceId: 'verse-1', partId: 'lead', startBeat: q(0), sourceStartBeat: q(0), sourceEndBeat: q(4) }]
    }))
  } } } };
  const passing = [];
  checkExactSources(stressCase, composition, materials, passing);
  assert.deepEqual(passing.map(item => item.status), ['passed', 'passed']);

  const missingPlacement = structuredClone(composition);
  missingPlacement.provenance.approvedPlanDocument.musicalPlan.referenceUses[1].placements = [];
  const rejected = [];
  checkExactSources(stressCase, missingPlacement, materials, rejected);
  assert.deepEqual(rejected.map(item => item.status), ['passed', 'failed']);

  const changedSource = { ...materials, lyrics: [{ ...materials.lyrics[0], text: `${phaseAKnownLyrics}!` }] };
  const changed = [];
  checkExactSources(stressCase, composition, changedSource, changed);
  assert.deepEqual(changed.map(item => item.status), ['failed', 'passed']);
});

test('objective plan checks catch incomplete timing and retain open style review separately', () => {
  const stressCase = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'percussion-only');
  const { planDocument } = makePercussionContractFixture(stressCase);
  const valid = validatePhaseAPlanForCase(stressCase, planDocument);
  assert.equal(valid.status, 'objective_passed');
  assert.ok(valid.checks.every(check => check.status === 'passed'));
  assert.equal(valid.independentReviewRequired, true);
  assert.equal(valid.humanArtisticApproval, 'pending');

  const changed = structuredClone(planDocument);
  changed.musicalPlan.tempoMap[0].bpm += 1;
  const invalid = validatePhaseAPlanForCase(stressCase, changed);
  assert.equal(invalid.status, 'failed');
  assert.ok(invalid.checks.some(check => check.id === 'plan-tempo-map' && check.status === 'failed'));
});

test('generic section labels accept trailing annotations without weakening form checks', () => {
  for (const label of [
    'Intro',
    'Intro (rhythm section only)',
    'Intro: rhythm section only',
    'Intro - rhythm section only',
    'Intro – rhythm section only',
    'Intro — rhythm section only'
  ]) assert.equal(sectionLabelMatches(label, 'Intro'), true, label);
  assert.equal(sectionLabelMatches('Post-rock — guitar only', 'Post-rock'), true);
  assert.equal(sectionLabelMatches('Solo (rhythm section only)', 'Intro'), false);
  assert.equal(sectionLabelMatches('Head reprise', 'Head'), false);

  const testCase = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'tuplets-swing');
  const { planDocument, composition } = makePercussionContractFixture(testCase);
  const expected = testCase.objectiveCriteria.sectionPlan;
  const labels = expected.map((item, index) => index === 0 ? 'Intro (rhythm section only)' : item.section);

  const annotatedPlan = structuredClone(planDocument);
  annotatedPlan.musicalPlan.occurrences.forEach((item, index) => { item.name = labels[index]; });
  const planReport = validatePhaseAPlanForCase(testCase, annotatedPlan);
  assert.equal(planReport.checks.find(item => item.id === 'ordered-section-occurrences').status, 'passed');

  const annotatedComposition = structuredClone(composition);
  annotatedComposition.occurrences.forEach((item, index) => { item.name = labels[index]; });
  const approvedPlan = annotatedComposition.provenance.approvedPlanDocument;
  approvedPlan.musicalPlan.occurrences.forEach((item, index) => { item.name = labels[index]; });
  annotatedComposition.sourceIntegrity.canonicalDocumentSha256 = sha256Hex(stableJson(approvedPlan));
  const compositionReport = validatePhaseACompositionForCase(testCase, annotatedComposition);
  assert.equal(compositionReport.checks.find(item => item.id === 'complete-occurrence-order-and-duration').status, 'passed');
});

test('section label checking still rejects wrong labels, reordered sections, and exact timing changes', () => {
  const testCase = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'tuplets-swing');
  const { planDocument } = makePercussionContractFixture(testCase);

  const wrongLabel = structuredClone(planDocument);
  wrongLabel.musicalPlan.occurrences[0].name = 'Solo (rhythm section only)';
  assert.equal(validatePhaseAPlanForCase(testCase, wrongLabel).checks
    .find(item => item.id === 'ordered-section-occurrences').status, 'failed');

  const reordered = structuredClone(planDocument);
  [reordered.musicalPlan.occurrences[0].name, reordered.musicalPlan.occurrences[1].name] =
    [reordered.musicalPlan.occurrences[1].name, reordered.musicalPlan.occurrences[0].name];
  assert.equal(validatePhaseAPlanForCase(testCase, reordered).checks
    .find(item => item.id === 'ordered-section-occurrences').status, 'failed');

  const changedTiming = structuredClone(planDocument);
  changedTiming.musicalPlan.occurrences[0].durationBeats.n += 1;
  for (const occurrence of changedTiming.musicalPlan.occurrences.slice(1)) occurrence.startBeat.n += 1;
  assert.equal(validatePhaseAPlanForCase(testCase, changedTiming).checks
    .find(item => item.id === 'ordered-section-occurrences').status, 'failed');
});

test('a structurally valid synthetic composition stays contract-only, never a generated musical pass', () => {
  const stressCase = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'percussion-only');
  const { planDocument, composition } = makePercussionContractFixture(stressCase);
  const digest = sha256Hex(stableJson(composition));
  const savedRecoveryProof = {
    schemaVersion: 1,
    savedRun: { id: 'contract-run', status: 'completed', proposalId: 'contract-proposal', compositionSha256: digest },
    recoveredRun: { id: 'contract-run', status: 'completed', proposalId: 'contract-proposal', compositionSha256: digest }
  };
  const result = validatePhaseACompositionForCase(stressCase, composition, {
    planDocument, savedRecoveryProof, evidenceType: 'contract_fixture'
  });
  assert.equal(result.objectiveStatus, 'objective_passed');
  assert.equal(result.status, 'contract_fixture_only');
  assert.equal(result.qualification, 'contract-fixture-does-not-count-as-generated-pass');
  assert.equal(result.humanArtisticApproval, 'pending');
  assert.ok(result.checks.every(check => check.status === 'passed'));
});

test('review request is a symbolic evidence review and performs no provider call during construction', () => {
  const stressCase = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'percussion-only');
  const { composition } = makePercussionContractFixture(stressCase);
  const request = buildPhaseAReviewRequest({
    testCase: stressCase,
    composition,
    objectiveReport: { status: 'objective_passed', checks: [] }
  });
  assert.match(request.instructions, /Do not claim to have heard audio/);
  assert.match(request.instructions, /A structurally complete document can still fail musically/);
  assert.equal(request.schema.properties.criteriaAssessments.minItems, stressCase.distinguishingCriteria.length);
  assert.equal(request.input.composition.events.length, composition.events.length);
  assert.equal(request.stream, true);
});

test('Luna review adapter accepts only a verified deployment alias and preserves its provenance', async () => {
  const stressCase = catalog.stressCases.find(item => item.objectiveCriteria.stressId === 'percussion-only');
  const { composition } = makePercussionContractFixture(stressCase);
  const digest = sha256Hex(stableJson(composition));
  const run = { id: composition.provenance.runId, status: 'completed', proposalId: 'review-proposal', state: { composition, compositionSha256: digest, units: [] } };
  const objectiveReport = { evidenceType: 'generated-composition', objectiveStatus: 'objective_passed', compositionSha256: digest, checks: [{ status: 'passed' }] };
  const value = {
    overall: 'meets',
    criteriaAssessments: stressCase.distinguishingCriteria.map((criterion, criterionIndex) => ({
      criterionIndex, verdict: 'pass', evidence: ['event:pulse-1'], reasoning: `Evidence supports criterion ${criterionIndex}.`
    })),
    musicalFindings: ['The rhythmic roles remain distinct.'],
    limitations: ['No audio was heard.']
  };
  const aliasEvidence = {
    requestedModel: 'gpt-6-luna', deployment: 'serviceroad-coproducer-luna',
    model: 'serviceroad-coproducer-luna', resolvedModel: 'gpt-6-luna',
    resolvedModelVersion: '2026-06-01', deploymentVerifiedAt: '2026-09-29T12:00:00.000Z', reasoningEffort: 'max'
  };
  const accepted = await reviewPhaseACompositionWithLuna({ testCase: stressCase, run, objectiveReport }, {
    invoke: async request => {
      const providerRequest={
        model:aliasEvidence.deployment,
        instructions:`${request.instructions}\nReturn one JSON object only.`,
        input:[{type:'message',role:'user',content:[{type:'input_text',text:`Return JSON for this musical task.\n${stableJson(request.input)}`}]}],
        reasoning:{effort:'max'},max_output_tokens:128000,store:false,stream:request.stream,
        text:{format:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true}}
      };
      return {value,evidence:{...aliasEvidence,correlationId:'review-alias-proof',requestSha256:sha256Hex(stableJson(providerRequest)),responseStream:request.stream,
        responseFormat:providerRequest.text.format,maxOutputTokens:128000,input:request.input,instructions:request.instructions,
        httpStatus:200,status:'completed',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]}};
    }
  });
  assert.equal(accepted.review.providerEvidence.resolvedModel, 'gpt-6-luna');
  assert.equal(accepted.review.providerEvidence.resolvedModelVersion, '2026-06-01');
  assert.equal(accepted.review.audioHeard, false);
  assert.equal(accepted.review.humanArtisticApproval, 'pending');

  await assert.rejects(reviewPhaseACompositionWithLuna({ testCase: stressCase, run, objectiveReport }, {
    invoke: async () => ({ value, evidence: { ...aliasEvidence, resolvedModel: null } })
  }), /does not prove GPT-6 Luna/);
});
