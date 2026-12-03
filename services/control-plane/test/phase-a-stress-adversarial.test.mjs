import test from 'node:test';
import assert from 'node:assert/strict';
import catalog from './fixtures/phase-a-catalog-v1.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { validatePhaseACompositionForCase } from '../scripts/qualify-phase-a-catalog.mjs';

const q = (n, d = 1) => {
  if (d < 0) { n = -n; d = -d; }
  let a = Math.abs(n), b = d;
  while (b) [a, b] = [b, a % b];
  const divisor = a || 1;
  return { n: n / divisor, d: d / divisor };
};
const add = (a, b) => q(a.n * b.d + b.n * a.d, a.d * b.d);
const subtract = (a, b) => q(a.n * b.d - b.n * a.d, a.d * b.d);
const asNumber = beat => beat.n / beat.d;
const hash = value => sha256Hex(stableJson(value));

function meterAtBar(meterMap, bar) {
  return [...meterMap].reverse().find(point => point.firstBar <= bar) ?? meterMap[0];
}

function beatAtBar(meterMap, targetBar) {
  let total = q(0);
  for (let bar = 1; bar < targetBar; bar += 1) {
    const { meter } = meterAtBar(meterMap, bar);
    const [numerator, denominator] = meter.split('/').map(Number);
    total = add(total, q(numerator * 4, denominator));
  }
  return total;
}

function durationSeconds(totalBeats, tempoMap, meterMap) {
  const changes = tempoMap.map(point => ({ atBeat: beatAtBar(meterMap, point.firstBar), bpm: point.bpm }));
  let seconds = 0;
  for (let index = 0; index < changes.length; index += 1) {
    const current = changes[index];
    const end = changes[index + 1]?.atBeat ?? totalBeats;
    seconds += asNumber(subtract(end, current.atBeat)) * 60 / current.bpm;
  }
  return seconds;
}

function kindFor(name, stressId, activePitchedParts) {
  if (stressId === 'percussion-only' || stressId === 'tuplets-swing') return 'percussion';
  if (/vocal/i.test(name)) return 'vocal';
  if (activePitchedParts && !activePitchedParts.has(name)) return 'pitched';
  if (/drum|percussion|kick|hat|shaker|tom|conga|timbale|cymbal|frame/i.test(name)) return 'percussion';
  return 'pitched';
}

function eventFor(part, voice, occurrenceId, startBeat, durationBeats, id, active = true, tuplet = undefined) {
  if (!active) return { id, partId: part.id, voiceId: voice.id, startBeat, durationBeats, kind: 'rest' };
  if (part.kind === 'percussion') {
    return { id, partId: part.id, voiceId: voice.id, startBeat, durationBeats, kind: 'percussion', hitName: part.name, ...(tuplet ? { tuplet } : {}) };
  }
  return { id, partId: part.id, voiceId: voice.id, startBeat, durationBeats, kind: 'note', midi: 60, ...(tuplet ? { tuplet } : {}) };
}

function makeContractFixture(testCase, {
  activePitchedParts = null,
  includeTuplets = false,
  includeSwing = false,
  sectionNameOverrides = {},
  finalEntrySplit = false,
  endingUsesBoundaryEvent = true
} = {}) {
  const objective = testCase.objectiveCriteria;
  const meterSpec = objective.meterMap;
  const tempoSpec = objective.tempoMap;
  const parts = objective.requiredParts.map((name, index) => ({
    id: `part-${index + 1}`, name, role: name,
    kind: kindFor(name, objective.stressId, activePitchedParts), required: true
  }));
  const totalBars = objective.sectionPlan.at(-1).firstBar + objective.sectionPlan.at(-1).bars;
  const totalBeats = beatAtBar(meterSpec, totalBars);
  const occurrences = [];
  for (const [index, section] of objective.sectionPlan.entries()) {
    const startBeat = beatAtBar(meterSpec, section.firstBar);
    const endBeat = beatAtBar(meterSpec, section.firstBar + section.bars);
    occurrences.push({
      id: `occ-${index + 1}`,
      name: sectionNameOverrides[index] ?? section.section,
      startBeat,
      durationBeats: subtract(endBeat, startBeat),
      requiredPartIds: parts.map(part => part.id),
      harmonicIntent: 'Use the assigned tonal or timbral role as a structural part of the complete phrase.',
      recurringIdeaIds: [],
      transitionIntent: index < objective.sectionPlan.length - 1
        ? 'Complete a written gesture at this boundary and connect it to the next occurrence.'
        : 'Complete the final phrase with an authored ending.'
    });
  }
  const tempoMap = tempoSpec.map(point => ({ atBeat: beatAtBar(meterSpec, point.firstBar), bpm: point.bpm }));
  const meterMap = meterSpec.map(point => {
    const [numerator, denominator] = point.meter.split('/').map(Number);
    return { atBeat: beatAtBar(meterSpec, point.firstBar), numerator, denominator };
  });
  const grooveMap = includeSwing
    ? [{ atBeat: q(0), subdivisionBeats: q(1, 3), longShortRatio: q(2) }]
    : [];
  const planDocument = {
    schemaVersion: 2,
    title: testCase.title,
    musicalPlan: {
      schemaVersion: 1,
      style: testCase.requestedStyle,
      brief: testCase.brief,
      durationSeconds: durationSeconds(totalBeats, tempoSpec, meterSpec),
      parts,
      occurrences,
      tempoMap,
      meterMap,
      grooveMap,
      motifs: [],
      vocalTreatment: objective.lyricsMode === 'instrumental' ? 'Instrumental' : 'Lead vocal is available where the arrangement assigns it.',
      lyrics: [],
      referenceUses: [],
      protectedMaterial: [],
      openChoices: [],
      ending: { occurrenceId: occurrences.at(-1).id, intent: objective.endingIntent }
    }
  };
  const planSha256 = hash(planDocument);
  const units = occurrences.map((occurrence, occurrenceIndex) => {
    const voices = parts.map((part, partIndex) => ({
      id: `${occurrence.id}:voice-${partIndex + 1}`,
      partId: part.id,
      name: part.name,
      kind: part.kind
    }));
    const events = [];
    parts.forEach((part, partIndex) => {
      const voice = voices[partIndex];
      const active = !activePitchedParts || activePitchedParts.has(part.name) || part.kind === 'percussion';
      if (includeTuplets && occurrenceIndex === 0 && partIndex === 0) {
        const tupletDuration = q(2, 3);
        for (let tripletIndex = 0; tripletIndex < 3; tripletIndex += 1) {
          events.push(eventFor(part, voice, occurrence.id, q(2 * tripletIndex, 3), tupletDuration,
            tripletIndex === 0 ? `${occurrence.id}:entry` : `${occurrence.id}:triplet-${tripletIndex + 1}`,
            active,
            { groupId: `${occurrence.id}:triplet-group`, actual: 3, normal: 2, index: tripletIndex, unitBeats: q(1) }));
        }
        const remaining = subtract(occurrence.durationBeats, q(2));
        if (remaining.n > 0) events.push(eventFor(part, voice, occurrence.id, q(2), remaining, `${occurrence.id}:triplet-tail`, active));
      } else if (finalEntrySplit && occurrenceIndex === occurrences.length - 1 && partIndex === 0) {
        const firstHalf = q(occurrence.durationBeats.n, occurrence.durationBeats.d * 2);
        const secondHalf = subtract(occurrence.durationBeats, firstHalf);
        events.push(eventFor(part, voice, occurrence.id, q(0), firstHalf, `${occurrence.id}:entry`, active));
        events.push(eventFor(part, voice, occurrence.id, firstHalf, secondHalf, `${occurrence.id}:final-rest`, false));
      } else {
        events.push(eventFor(part, voice, occurrence.id, q(0), occurrence.durationBeats,
          partIndex === 0 ? `${occurrence.id}:entry` : `${occurrence.id}:event-${partIndex + 1}`, active));
      }
    });
    const unit = {
      schemaVersion: 1,
      runId: 'contract-run',
      planRevisionId: 'contract-revision',
      planSha256,
      occurrenceId: occurrence.id,
      voices,
      events,
      harmony: [],
      motifs: [],
      grooveMap: includeSwing && occurrenceIndex === 0
        ? [{ startBeat: q(0), subdivisionBeats: q(1, 3), longShortRatio: q(2) }]
        : []
    };
    if (occurrenceIndex < occurrences.length - 1) {
      const boundaryEvent = events.find(event => event.partId === parts.at(-1).id);
      unit.transition = {
        toOccurrenceId: occurrences[occurrenceIndex + 1].id,
        intent: occurrence.transitionIntent,
        eventIds: [boundaryEvent.id, `${occurrences[occurrenceIndex + 1].id}:entry`]
      };
    } else {
      const boundaryEvent = endingUsesBoundaryEvent
        ? events.find(event => event.partId === parts.at(-1).id)
        : events.find(event => event.id === `${occurrence.id}:entry`);
      unit.ending = { intent: planDocument.musicalPlan.ending.intent, eventIds: [boundaryEvent.id] };
    }
    return unit;
  });
  const composition = assembleCompositionV3({
    planDocument,
    planRevisionId: 'contract-revision',
    planSha256,
    runId: 'contract-run',
    units,
    title: testCase.title
  });
  return { planDocument, composition };
}

function stressCheck(testCase, score, checkId) {
  const result = validatePhaseACompositionForCase(testCase, score.composition, {
    planDocument: score.planDocument,
    evidenceType: 'contract_fixture'
  });
  assert.equal(result.evidenceType, 'contract_fixture');
  assert.equal(result.status, 'contract_fixture_only');
  assert.equal(result.humanArtisticApproval, 'pending');
  return result.checks.find(check => check.id === checkId);
}

const stress = id => catalog.stressCases.find(item => item.objectiveCriteria.stressId === id);

test('polyphony check distinguishes overlapping pitched voices from one pitched voice', () => {
  const testCase = stress('polyphony');
  const active = new Set(['piano', 'melodic bass', 'violin counterline']);
  const pass = makeContractFixture(testCase, { activePitchedParts: active });
  const fail = makeContractFixture(testCase, { activePitchedParts: new Set(['piano']) });
  assert.equal(stressCheck(testCase, pass, 'stress-polyphony-overlapping-pitched-voices')?.status, 'passed');
  assert.equal(stressCheck(testCase, fail, 'stress-polyphony-overlapping-pitched-voices')?.status, 'failed');
});

test('tuplet and swing checks reject each missing authored invariant independently', () => {
  const testCase = stress('tuplets-swing');
  const pass = makeContractFixture(testCase, { includeTuplets: true, includeSwing: true });
  const noTuplets = makeContractFixture(testCase, { includeTuplets: false, includeSwing: true });
  const noSwing = makeContractFixture(testCase, { includeTuplets: true, includeSwing: false });
  assert.equal(stressCheck(testCase, pass, 'stress-valid-triplet-groups')?.status, 'passed');
  assert.equal(stressCheck(testCase, pass, 'stress-explicit-swing-map')?.status, 'passed');
  assert.equal(stressCheck(testCase, noTuplets, 'stress-valid-triplet-groups')?.status, 'failed');
  assert.equal(stressCheck(testCase, noTuplets, 'stress-explicit-swing-map')?.status, 'passed');
  assert.equal(stressCheck(testCase, noSwing, 'stress-valid-triplet-groups')?.status, 'passed');
  assert.equal(stressCheck(testCase, noSwing, 'stress-explicit-swing-map')?.status, 'failed');
});

test('combined-map check requires both a meter change and a tempo change', () => {
  const testCase = stress('combined-meter-tempo');
  const pass = makeContractFixture(testCase);
  const onlyMeterChanges = structuredClone(testCase);
  onlyMeterChanges.objectiveCriteria.tempoMap = [onlyMeterChanges.objectiveCriteria.tempoMap[0]];
  const noTempoChange = makeContractFixture(onlyMeterChanges);
  const onlyTempoChanges = structuredClone(testCase);
  onlyTempoChanges.objectiveCriteria.meterMap = [onlyTempoChanges.objectiveCriteria.meterMap[0]];
  const noMeterChange = makeContractFixture(onlyTempoChanges);
  assert.equal(stressCheck(testCase, pass, 'stress-meter-and-tempo-both-change')?.status, 'passed');
  assert.equal(stressCheck(onlyMeterChanges, noTempoChange, 'stress-meter-and-tempo-both-change')?.status, 'failed');
  assert.equal(stressCheck(onlyTempoChanges, noMeterChange, 'stress-meter-and-tempo-both-change')?.status, 'failed');
});

test('repeated-occurrence check requires three separately timed chorus-like sections', () => {
  const testCase = stress('repeated-occurrence-variation');
  const pass = makeContractFixture(testCase);
  const chorusIndexes = testCase.objectiveCriteria.sectionPlan
    .map((section, index) => /^chorus/i.test(section.section) ? index : -1)
    .filter(index => index >= 0);
  assert.ok(chorusIndexes.length >= 3);
  const missingThirdChorus = makeContractFixture(testCase, {
    sectionNameOverrides: { [chorusIndexes[2]]: 'Refrain variation' }
  });
  assert.equal(stressCheck(testCase, pass, 'stress-three-distinct-chorus-occurrences')?.status, 'passed');
  assert.equal(stressCheck(testCase, missingThirdChorus, 'stress-three-distinct-chorus-occurrences')?.status, 'failed');
});

test('ending boundary is required; V3 integrity rejects a final reference that ends early', () => {
  const testCase = stress('ending-behavior');
  const pass = makeContractFixture(testCase);
  assert.equal(stressCheck(testCase, pass, 'stress-authored-ending-at-boundary')?.status, 'passed');

  const beforeBoundary = makeContractFixture(testCase, { finalEntrySplit: true });
  const brokenEnding = structuredClone(beforeBoundary.composition);
  brokenEnding.ending.eventIds = [`${brokenEnding.ending.occurrenceId}:entry`];
  const result = validatePhaseACompositionForCase(testCase, brokenEnding, {
    planDocument: beforeBoundary.planDocument,
    evidenceType: 'contract_fixture'
  });
  assert.equal(result.evidenceType, 'contract_fixture');
  assert.equal(result.status, 'contract_fixture_only');
  assert.equal(result.checks.find(check => check.id === 'composition-v3-integrity')?.status, 'failed');
  assert.match(result.checks.find(check => check.id === 'composition-v3-integrity')?.detail ?? '', /ending\.eventIds|exact boundary/);
  assert.equal(result.humanArtisticApproval, 'pending');
});
