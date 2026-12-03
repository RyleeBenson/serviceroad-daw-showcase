import catalog from '../test/fixtures/phase-a-catalog-v1.mjs';
import {loadCompositionScorePromptContext} from '../src/composition-run-context.mjs';
import {decodeCompositionEventTable} from '../src/composition-event-table.mjs';
import { validateCompositionV3 } from '../src/composition-v3.mjs';
import { validateMusicalPlan } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import {buildDevelopedQualificationSource} from '../src/phase-a-qualification-source.mjs';
import { phaseAKnownSourceFixtureSet } from '../test/fixtures/phase-a-catalog-sources-v1.mjs';

const REQUIRED_STRESS_IDS = [
  'polyphony', 'tuplets-swing', 'combined-meter-tempo', 'percussion-only',
  'repeated-occurrence-variation', 'vocal-placement', 'exact-source-preservation', 'ending-behavior'
];
const LOCKED_STYLE_NAMES = [
  'Pop', 'Rock', 'Metal', 'Punk/hardcore', 'Hip-hop/rap', 'Trap', 'R&B/soul', 'Funk',
  'Electronic/dance', 'Synth-pop', 'Disco', 'House', 'Techno', 'Drum & bass', 'Breakbeat', 'Ambient/drone',
  'Jazz', 'Blues', 'Country/Americana', 'Folk/acoustic', 'Gospel', 'Classical/chamber', 'Orchestral/cinematic', 'Experimental/noise',
  'Reggae/dub', 'Dancehall', 'Salsa/son', 'Bossa/samba', 'Reggaeton', 'Afrobeat/African pop', 'South Asian pop', 'Middle Eastern pop'
];

const clone = value => structuredClone(value);
const musicalPlanOf = document => document?.musicalPlan ?? document;
const asBeat = value => Number(value?.n) / Number(value?.d);
const hash = value => sha256Hex(stableJson(value));
const normalizeText = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function sectionLabelMatches(actual, expected) {
  const wanted = normalizeText(expected);
  const raw = String(actual ?? '').normalize('NFKC').trim();
  if (normalizeText(raw) === wanted) return true;

  const bases = [];
  const open = raw.lastIndexOf('(');
  if (open > 0 && raw.endsWith(')') && normalizeText(raw.slice(open + 1, -1))) {
    bases.push(raw.slice(0, open).trim());
  }
  for (const separator of [':', '-', '–', '—']) {
    for (let at = raw.indexOf(separator); at >= 0; at = raw.indexOf(separator, at + 1)) {
      if (normalizeText(raw.slice(at + 1))) bases.push(raw.slice(0, at).trim());
    }
  }
  return bases.some(base => normalizeText(base) === wanted);
}
const ratio = (a, b) => {
  let x = Math.abs(a), y = Math.abs(b);
  while (y) [x, y] = [y, x % y];
  const divisor = x || 1;
  return { n: a / divisor, d: b / divisor };
};
const equalBeat = (a, b) => Math.abs(asBeat(a) - asBeat(b)) < 1e-9;

function meterParts(value) {
  const match = String(value ?? '').match(/(\d+)\s*\/\s*(\d+)/);
  if (!match) throw new Error(`Cannot read meter ${JSON.stringify(value)}.`);
  return { numerator: Number(match[1]), denominator: Number(match[2]) };
}

function mapBeatAtBar(barNumber, meterMap) {
  if (!Number.isInteger(barNumber) || barNumber < 1) throw new Error('Bar number must be a positive integer.');
  const ordered = [...meterMap].sort((a, b) => a.firstBar - b.firstBar);
  let beatNumerator = 0;
  let beatDenominator = 1;
  for (let bar = 1; bar < barNumber; bar += 1) {
    const active = [...ordered].reverse().find(item => item.firstBar <= bar);
    if (!active) throw new Error(`Meter map does not define bar ${bar}.`);
    const meter = meterParts(active.meter);
    const addN = meter.numerator * 4;
    const addD = meter.denominator;
    beatNumerator = beatNumerator * addD + addN * beatDenominator;
    beatDenominator *= addD;
    const divisor = gcdNumber(beatNumerator, beatDenominator);
    beatNumerator /= divisor;
    beatDenominator /= divisor;
  }
  return ratio(beatNumerator, beatDenominator);
}

function gcdNumber(a, b) {
  a = Math.abs(a); b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

function expectedAtBeat(bar, objective) {
  return mapBeatAtBar(bar, objective.meterMap);
}

function addCheck(checks, id, status, detail = '') {
  if (!['passed', 'failed', 'not_evaluated'].includes(status)) throw new Error(`Invalid qualification check status for ${id}.`);
  checks.push({ id, status, ...(detail ? { detail } : {}) });
}

function report(status, checks, extra = {}) {
  return {
    schemaVersion: 1,
    status,
    checks,
    independentReviewRequired: true,
    humanArtisticApproval: 'pending',
    ...extra
  };
}

/** Return the immutable benchmark definition. Case prompts remain open free text. */
export function loadPhaseACatalog() {
  return catalog;
}

/** Validate stable case coverage and guard against the catalog becoming a genre allowlist. */
export function validatePhaseACatalog(value = catalog) {
  const errors = [];
  if (value?.schemaVersion !== 1 || value.catalogVersion !== '1.0.0') errors.push('Catalog identity/version must be schema 1, version 1.0.0.');
  const cases = value?.cases;
  if (!Array.isArray(cases)) return { valid: false, errors: ['cases must be an array.'] };
  if (cases.length !== 80) errors.push(`Expected 80 cases; found ${cases.length}.`);
  const ids = cases.map(item => item.caseId);
  if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) errors.push('Every case must have a unique, non-empty caseId.');
  const named = cases.filter(item => item.caseKind === 'named-style');
  const hybrids = cases.filter(item => item.caseKind === 'hybrid');
  const stress = cases.filter(item => item.caseKind === 'stress');
  if (named.length !== 64 || hybrids.length !== 8 || stress.length !== 8) errors.push(`Expected 64 named-style, 8 hybrid, and 8 stress cases; found ${named.length}/${hybrids.length}/${stress.length}.`);
  const styles = new Map();
  for (const item of named) styles.set(item.styleId, (styles.get(item.styleId) ?? 0) + 1);
  if (styles.size !== 32 || [...styles.values()].some(count => count !== 2)) errors.push('Named styles must contain 32 distinct style IDs with exactly two cases each.');
  const actualNames = (value.namedStyles ?? []).map(style => style.name);
  if (stableJson(actualNames) !== stableJson(LOCKED_STYLE_NAMES)) errors.push('Named style names/order do not match the locked four-group catalog.');
  const denominatorNames = (value.coverageDenominator ?? []).flatMap(group => group.styles ?? []);
  if (stableJson(denominatorNames) !== stableJson(LOCKED_STYLE_NAMES)) errors.push('coverageDenominator must declare the same locked 32 styles.');
  const stressIds = stress.map(item => item.objectiveCriteria?.stressId);
  if (stableJson(stressIds) !== stableJson(REQUIRED_STRESS_IDS)) errors.push(`Stress IDs must be exactly: ${REQUIRED_STRESS_IDS.join(', ')}.`);
  for (const item of cases) {
    if (typeof item.brief !== 'string' || item.brief.length < 200) errors.push(`${item.caseId}: brief is missing or too short.`);
    if (typeof item.requestedStyle !== 'string' || !item.requestedStyle.trim()) errors.push(`${item.caseId}: requestedStyle is required as free text.`);
    if (!Array.isArray(item.distinguishingCriteria) || item.distinguishingCriteria.length < 3) errors.push(`${item.caseId}: at least three distinguishing criteria are required.`);
    const objective = item.objectiveCriteria;
    if (!objective || !Array.isArray(objective.sectionPlan) || !objective.sectionPlan.length) errors.push(`${item.caseId}: ordered sectionPlan is required.`);
    if (!Array.isArray(objective?.tempoMap) || !objective.tempoMap.length || !Array.isArray(objective?.meterMap) || !objective.meterMap.length) errors.push(`${item.caseId}: explicit tempoMap and meterMap are required.`);
    if (!Array.isArray(objective?.requiredParts) || !objective.requiredParts.length) errors.push(`${item.caseId}: requiredParts are required.`);
    if (!['vocal', 'instrumental'].includes(objective?.lyricsMode)) errors.push(`${item.caseId}: lyricsMode must be vocal or instrumental.`);
  }
  if (!/open[- ]prompt/i.test(value.scope ?? '') || !/not .*allowlist/i.test(value.scope ?? '')) errors.push('Catalog scope must identify open prompts and state this is not an allowlist.');
  return { valid: errors.length === 0, errors, counts: { namedStyles: styles.size, namedStyleCases: named.length, hybrids: hybrids.length, stressCases: stress.length, totalCases: cases.length } };
}

/** Objective plan checks only; style quality and role interpretation stay in reviewed decisions. */
export function validatePhaseAPlanForCase(testCase, planDocument) {
  const checks = [];
  let plan;
  try {
    plan = validateMusicalPlan(musicalPlanOf(planDocument));
    addCheck(checks, 'engine-musical-plan-schema', 'passed');
  } catch (error) {
    addCheck(checks, 'engine-musical-plan-schema', 'failed', error.message);
    return report('failed', checks, { caseId: testCase?.caseId ?? null, objectiveOnly: true });
  }
  const objective = testCase.objectiveCriteria;
  comparePlanSectionShape(testCase, plan, checks);
  comparePlanMaps(objective, plan, checks, 'plan');
  addCheck(checks, 'lyrics-mode-boundary', lyricsModeMatches(objective, plan) ? 'passed' : 'failed', lyricsModeMatches(objective, plan) ? '' : `Expected ${objective.lyricsMode} material.`);
  const statuses = checks.map(item => item.status);
  const status = statuses.includes('failed') ? 'failed' : statuses.includes('not_evaluated') ? 'needs_evidence' : 'objective_passed';
  return report(status, checks, { caseId: testCase.caseId, objectiveOnly: true, requestedStyle: testCase.requestedStyle });
}

function comparePlanSectionShape(testCase, plan, checks) {
  const expected = testCase.objectiveCriteria.sectionPlan;
  if (plan.occurrences.length !== expected.length) {
    addCheck(checks, 'ordered-section-occurrences', 'failed', `Expected ${expected.length} occurrences, got ${plan.occurrences.length}.`);
    return;
  }
  const mismatches = [];
  for (let index = 0; index < expected.length; index += 1) {
    const want = expected[index], actual = plan.occurrences[index];
    const expectedStart = expectedAtBeat(want.firstBar, testCase.objectiveCriteria);
    const expectedEnd = expectedAtBeat(want.firstBar + want.bars, testCase.objectiveCriteria);
    const expectedDuration = ratio(expectedEnd.n * expectedStart.d - expectedStart.n * expectedEnd.d, expectedEnd.d * expectedStart.d);
    if (!sectionLabelMatches(actual.name, want.section)
      || !equalBeat(actual.startBeat, expectedStart)
      || !equalBeat(actual.durationBeats, expectedDuration)) {
      mismatches.push(`${want.section}@bar${want.firstBar}+${want.bars}`);
    }
  }
  addCheck(checks, 'ordered-section-occurrences', mismatches.length ? 'failed' : 'passed', mismatches.join('; '));
}

function comparePlanMaps(objective, plan, checks, prefix) {
  const tempoOkay = objective.tempoMap.length === plan.tempoMap.length && objective.tempoMap.every((expected, index) => {
    const actual = plan.tempoMap[index];
    return actual?.bpm === expected.bpm && equalBeat(actual.atBeat, expectedAtBeat(expected.firstBar, objective));
  });
  addCheck(checks, `${prefix}-tempo-map`, tempoOkay ? 'passed' : 'failed', tempoOkay ? '' : 'Plan tempo events differ from requested bar boundaries or BPM.');
  const meterOkay = objective.meterMap.length === plan.meterMap.length && objective.meterMap.every((expected, index) => {
    const actual = plan.meterMap[index], meter = meterParts(expected.meter);
    return actual?.numerator === meter.numerator && actual?.denominator === meter.denominator
      && equalBeat(actual.atBeat, expectedAtBeat(expected.firstBar, objective));
  });
  addCheck(checks, `${prefix}-meter-map`, meterOkay ? 'passed' : 'failed', meterOkay ? '' : 'Plan meter events differ from requested bar boundaries or signatures.');
}

function lyricsModeMatches(objective, plan) {
  const vocalParts = plan.parts.filter(part => part.kind === 'vocal');
  return objective.lyricsMode === 'instrumental'
    ? vocalParts.length === 0 && plan.lyrics.length === 0
    : vocalParts.length > 0 && plan.lyrics.length > 0 && plan.lyrics.every(lyric => lyric.placements.length > 0);
}

/**
 * Evaluate structural criteria against a saved schema-v3 composition. This does not
 * assess whether the music sounds good or replace independent/human review.
 */
export function validatePhaseACompositionForCase(testCase, composition, {
  planDocument = composition?.provenance?.approvedPlanDocument,
  savedRecoveryProof = null,
  evidenceType = 'generated-composition',
  sourceMaterials = null
} = {}) {
  const checks = [];
  let engineError = null;
  try { validateCompositionV3(composition); }
  catch (error) { engineError = error.message; }
  addCheck(checks, 'composition-v3-integrity', engineError ? 'failed' : 'passed', engineError ?? 'Complete composition passes the schema-v3 structural validator.');
  if (engineError) return report(evidenceType === 'contract_fixture' ? 'contract_fixture_only' : 'failed', checks, {
    caseId: testCase.caseId, evidenceType, objectiveOnly: true, qualification: 'not-qualified'
  });

  const planReview = validatePhaseAPlanForCase(testCase, planDocument);
  checks.push(...planReview.checks.map(check => ({ ...check, id: `approved-plan:${check.id}` })));
  compareCompositionMaps(testCase.objectiveCriteria, composition, checks);
  compareCompositionSections(testCase, composition, checks);
  addCheck(checks, 'lyrics-mode-boundary', compositionLyricsModeMatches(testCase.objectiveCriteria, composition) ? 'passed' : 'failed', compositionLyricsModeMatches(testCase.objectiveCriteria, composition) ? '' : `Composition does not satisfy ${testCase.objectiveCriteria.lyricsMode} material rules.`);
  checkStressCase(testCase, composition, checks);
  checkExactSources(testCase, composition, sourceMaterials, checks);
  checkSavedRecoveryProof(composition, savedRecoveryProof, checks);

  const failed = checks.some(check => check.status === 'failed');
  const evidenceMissing = checks.some(check => check.status === 'not_evaluated');
  const objectiveStatus = failed ? 'failed' : evidenceMissing ? 'needs_evidence' : 'objective_passed';
  const contractFixture = evidenceType === 'contract_fixture';
  return report(contractFixture ? 'contract_fixture_only' : objectiveStatus === 'failed' ? 'failed' : 'pending_independent_review', checks, {
    caseId: testCase.caseId,
    evidenceType,
    objectiveStatus,
    objectiveOnly: true,
    qualification: contractFixture ? 'contract-fixture-does-not-count-as-generated-pass' : 'independent-review-required',
    compositionSha256: sha256Hex(stableJson(composition))
  });
}

function compareCompositionMaps(objective, composition, checks) {
  const tempoOkay = objective.tempoMap.length === composition.tempoMap.length && objective.tempoMap.every((expected, index) => {
    const actual = composition.tempoMap[index];
    return actual?.bpm === expected.bpm && equalBeat(actual.atBeat, expectedAtBeat(expected.firstBar, objective));
  });
  addCheck(checks, 'composition-tempo-map', tempoOkay ? 'passed' : 'failed', tempoOkay ? '' : 'Composition tempo map differs from case boundaries or BPM.');
  const meterOkay = objective.meterMap.length === composition.meterMap.length && objective.meterMap.every((expected, index) => {
    const actual = composition.meterMap[index], meter = meterParts(expected.meter);
    return actual?.numerator === meter.numerator && actual?.denominator === meter.denominator
      && equalBeat(actual.atBeat, expectedAtBeat(expected.firstBar, objective));
  });
  addCheck(checks, 'composition-meter-map', meterOkay ? 'passed' : 'failed', meterOkay ? '' : 'Composition meter map differs from case boundaries or signatures.');
}

function compareCompositionSections(testCase, composition, checks) {
  const expected = testCase.objectiveCriteria.sectionPlan;
  const actual = composition.occurrences ?? [];
  if (actual.length !== expected.length) {
    addCheck(checks, 'complete-occurrence-order-and-duration', 'failed', `Expected ${expected.length} occurrences, got ${actual.length}.`);
    return;
  }
  const mismatches = [];
  expected.forEach((want, index) => {
    const got = actual[index];
    const expectedStart = expectedAtBeat(want.firstBar, testCase.objectiveCriteria);
    const expectedEnd = expectedAtBeat(want.firstBar + want.bars, testCase.objectiveCriteria);
    const expectedDuration = ratio(expectedEnd.n * expectedStart.d - expectedStart.n * expectedEnd.d, expectedEnd.d * expectedStart.d);
    if (!sectionLabelMatches(got.name, want.section) || !equalBeat(got.startBeat, expectedStart) || !equalBeat(got.durationBeats, expectedDuration)) {
      mismatches.push(`${want.section}@bar${want.firstBar}+${want.bars}`);
    }
  });
  const expectedEnd = expectedAtBeat(expected.at(-1).firstBar + expected.at(-1).bars, testCase.objectiveCriteria);
  if (!equalBeat(composition.durationBeats, expectedEnd)) mismatches.push('composition end beat');
  addCheck(checks, 'complete-occurrence-order-and-duration', mismatches.length ? 'failed' : 'passed', mismatches.join('; '));
}

function compositionLyricsModeMatches(objective, composition) {
  const vocalParts = (composition.parts ?? []).filter(part => part.kind === 'vocal');
  const vocalVoices = (composition.voices ?? []).filter(voice => voice.kind === 'vocal');
  const vocalEvents = (composition.events ?? []).filter(event => {
    const voice = composition.voices.find(item => item.id === event.voiceId);
    return voice?.kind === 'vocal';
  });
  if (objective.lyricsMode === 'instrumental') {
    return composition.lyrics.length === 0 && vocalParts.length === 0 && vocalVoices.length === 0 && vocalEvents.length === 0;
  }
  return vocalParts.length > 0 && vocalVoices.length > 0 && composition.lyrics.length > 0
    && composition.lyrics.every(lyric => lyric.text.length > 0 && lyric.placements.length > 0);
}

function checkStressCase(testCase, composition, checks) {
  const stressId = testCase.objectiveCriteria.stressId;
  if (!stressId) return;
  if (stressId === 'polyphony') {
    const pitched = composition.events.filter(event => ['note', 'chord'].includes(event.kind));
    const overlappingVoices = new Set();
    for (let i = 0; i < pitched.length; i += 1) for (let j = i + 1; j < pitched.length; j += 1) {
      const left = pitched[i], right = pitched[j];
      if (left.voiceId === right.voiceId) continue;
      const leftEnd = asBeat(left.startBeat) + asBeat(left.durationBeats);
      const rightEnd = asBeat(right.startBeat) + asBeat(right.durationBeats);
      if (asBeat(left.startBeat) < rightEnd && asBeat(right.startBeat) < leftEnd) {
        overlappingVoices.add(left.voiceId); overlappingVoices.add(right.voiceId);
      }
    }
    addCheck(checks, 'stress-polyphony-overlapping-pitched-voices', overlappingVoices.size >= 2 ? 'passed' : 'failed', `${overlappingVoices.size} simultaneously active pitched voices found.`);
  } else if (stressId === 'tuplets-swing') {
    const tuplets = composition.events.filter(event => event.tuplet);
    const tripletMembers = tuplets.filter(event => event.tuplet.actual === 3 && event.tuplet.normal === 2);
    const swung = composition.grooveMap.some(item => asBeat(item.longShortRatio) !== 1);
    addCheck(checks, 'stress-valid-triplet-groups', tripletMembers.length >= 3 ? 'passed' : 'failed', `${tripletMembers.length} triplet-tagged events found.`);
    addCheck(checks, 'stress-explicit-swing-map', swung ? 'passed' : 'failed', swung ? '' : 'No non-straight long/short groove ratio is saved.');
  } else if (stressId === 'combined-meter-tempo') {
    addCheck(checks, 'stress-meter-and-tempo-both-change', composition.meterMap.length > 1 && composition.tempoMap.length > 1 ? 'passed' : 'failed', `Meter changes: ${composition.meterMap.length}; tempo changes: ${composition.tempoMap.length}.`);
  } else if (stressId === 'percussion-only') {
    const onlyPercussionParts = composition.parts.every(part => part.kind === 'percussion');
    const onlyPercussionEvents = composition.events.every(event => ['percussion', 'rest'].includes(event.kind));
    addCheck(checks, 'stress-percussion-only-material', onlyPercussionParts && onlyPercussionEvents ? 'passed' : 'failed', `Parts: ${onlyPercussionParts ? 'percussion only' : 'contains a non-percussion role'}; events: ${onlyPercussionEvents ? 'percussion/rest only' : 'contains pitched material'}.`);
  } else if (stressId === 'repeated-occurrence-variation') {
    const choruses = composition.occurrences.filter(item => normalizeText(item.name).startsWith('chorus'));
    const chorusStarts = new Set(choruses.map(item => `${item.startBeat.n}/${item.startBeat.d}`));
    addCheck(checks, 'stress-three-distinct-chorus-occurrences', choruses.length >= 3 && chorusStarts.size === choruses.length ? 'passed' : 'failed', `${choruses.length} separately timed chorus-like occurrences found.`);
  } else if (stressId === 'vocal-placement') {
    const placements = composition.lyrics.flatMap(lyric => lyric.placements);
    const spans = new Set(placements.map(item => `${item.startBeat.n}/${item.startBeat.d}:${item.endBeat.n}/${item.endBeat.d}`));
    addCheck(checks, 'stress-multiple-exact-vocal-placements', placements.length >= 3 && spans.size === placements.length ? 'passed' : 'failed', `${placements.length} distinct lyric placements found.`);
    const coverageOkay = composition.lyrics.length > 0 && composition.lyrics.every(lyric => coversAllText(lyric));
    addCheck(checks, 'stress-lyrics-character-coverage', coverageOkay ? 'passed' : 'failed', coverageOkay ? '' : 'At least one lyric string has unplaced character spans.');
  } else if (stressId === 'exact-source-preservation') {
    addCheck(checks, 'stress-owner-sources-present', 'not_evaluated', 'Exact lyric, ABC, and MIDI fixture identities must be supplied by the qualification runner.');
  } else if (stressId === 'ending-behavior') {
    const endBeat = asBeat(composition.durationBeats);
    const eventById = new Map(composition.events.map(event => [event.id, event]));
    const endingEvents = composition.ending.eventIds.map(id => eventById.get(id)).filter(Boolean);
    const reachesBoundary = endingEvents.some(event => Math.abs(asBeat(event.startBeat) + asBeat(event.durationBeats) - endBeat) < 1e-9);
    const requestedIntentRetained = composition.ending.intent === testCase.objectiveCriteria.endingIntent;
    addCheck(checks, 'stress-authored-ending-at-boundary', reachesBoundary && requestedIntentRetained ? 'passed' : 'failed', reachesBoundary ? '' : 'No authored ending event reaches the exact composition boundary.');
  }
}

function coversAllText(lyric) {
  if (!lyric.text.length) return false;
  const spans = lyric.placements.map(item => [item.textStart, item.textEnd]).sort((a, b) => a[0] - b[0]);
  let end = 0;
  for (const [start, stop] of spans) {
    if (start > end) return false;
    end = Math.max(end, stop);
  }
  return end === lyric.text.length;
}

export function checkExactSources(testCase, composition, sourceMaterials, checks) {
  if (testCase.objectiveCriteria.stressId !== 'exact-source-preservation') return;
  if (!sourceMaterials || !Array.isArray(sourceMaterials.lyrics) || !Array.isArray(sourceMaterials.abc) || !Array.isArray(sourceMaterials.midi)) {
    return;
  }
  const plan = composition.provenance.approvedPlanDocument.musicalPlan ?? composition.provenance.approvedPlanDocument;
  const expectedLyrics = sourceMaterials.lyrics;
  const lyricOkay = expectedLyrics.length > 0 && expectedLyrics.every(source => typeof source.text === 'string'
    && /^[a-f0-9]{64}$/.test(source.sha256 ?? '')
    && source.text === phaseAKnownSourceFixtureSet.lyrics.text
    && source.sha256 === phaseAKnownSourceFixtureSet.lyrics.sha256
    && sha256Hex(source.text) === source.sha256
    && plan.lyrics.some(lyric => lyric.referenceId === source.referenceId
      && lyric.text === source.text && lyric.sha256 === source.sha256 && lyric.origin === 'supplied'));
  const exactUseById = new Map(plan.referenceUses.filter(item => item.exact).map(item => [item.referenceId, item]));
  const notationOkay = ['abc', 'midi'].every(kind => sourceMaterials[kind].length > 0
    && sourceMaterials[kind].every(source => /^[a-f0-9]{64}$/.test(source.sha256 ?? '')
      && source.sha256 === phaseAKnownSourceFixtureSet[kind].sha256
      && Array.isArray(exactUseById.get(source.referenceId)?.placements)
      && exactUseById.get(source.referenceId).placements.length > 0
      && exactUseById.get(source.referenceId).placements.every(placement => {
        try {
          return asBeat(placement.sourceEndBeat) > asBeat(placement.sourceStartBeat);
        } catch {
          return false;
        }
      })));
  addCheck(checks, 'stress-supplied-lyrics-byte-exact', lyricOkay ? 'passed' : 'failed', lyricOkay ? '' : 'Supplied lyric text, origin, hash, or source reference was changed or omitted.');
  addCheck(checks, 'stress-abc-midi-source-lineage', notationOkay ? 'passed' : 'failed', notationOkay ? '' : 'Exact ABC and MIDI source references are not both locked into the reviewed Plan.');
}

function checkSavedRecoveryProof(composition, proof, checks) {
  if (!proof) {
    addCheck(checks, 'saved-recoverable-composition', 'not_evaluated', 'Provide matching durable save and recovery receipts before case qualification.');
    return;
  }
  const digest = sha256Hex(stableJson(composition));
  if(proof.schemaVersion===2&&proof.kind==='saved_revision'){
    const saved=proof.savedRevision,reopened=proof.reopenedRevision;
    const savedPlan=saved?.plan,reopenedPlan=reopened?.plan;
    const savedRevision=savedPlan?.currentRevision,reopenedRevision=reopenedPlan?.currentRevision;
    let valid=false;
    try{
      valid=Boolean(saved&&reopened&&savedPlan&&reopenedPlan&&savedRevision&&reopenedRevision
        &&savedPlan.songId&&savedPlan.songPlanId
        &&savedPlan.songId===reopenedPlan.songId&&savedPlan.songPlanId===reopenedPlan.songPlanId
        &&saved.revisionId===savedRevision.id&&reopened.revisionId===reopenedRevision.id
        &&saved.revisionId===reopened.revisionId
        &&saved.parentRevisionId===savedRevision.parentRevisionId
        &&reopened.parentRevisionId===reopenedRevision.parentRevisionId
        &&saved.parentRevisionId===reopened.parentRevisionId
        &&saved.revisionId!==saved.parentRevisionId
        &&saved.documentSha256===sha256Hex(stableJson(savedRevision.document))
        &&reopened.documentSha256===sha256Hex(stableJson(reopenedRevision.document))
        &&saved.documentSha256===reopened.documentSha256
        &&stableJson(savedRevision.document)===stableJson(reopenedRevision.document)
        &&sha256Hex(stableJson(savedRevision.document.composition))===digest
        &&stableJson(savedRevision.document.composition)===stableJson(composition));
    }catch{valid=false;}
    addCheck(checks,'saved-recoverable-composition',valid?'passed':'failed',valid
      ?'The exact saved and reopened Plan revision receipts contain the current developed composition digest.'
      :'Saved and reopened Plan revision receipts do not prove the same current developed composition.');
    return;
  }
  const saved = proof.savedRun, recovered = proof.recoveredRun;
  const valid = proof.schemaVersion === 1 && saved?.status === 'completed' && recovered?.status === 'completed'
    && Boolean(saved.id) && saved.id === recovered.id && Boolean(saved.proposalId) && saved.proposalId === recovered.proposalId
    && saved.compositionSha256 === digest && recovered.compositionSha256 === digest;
  addCheck(checks, 'saved-recoverable-composition', valid ? 'passed' : 'failed', valid ? 'The same completed run, proposal, and composition digest were recovered.' : 'Save and recovery receipts do not prove the same completed composition and proposal.');
}

function encodeDevelopedCompositionEvents(events) {
  const stringFields = new Set(['partId', 'voiceId', 'occurrenceId', 'hitName', 'motifId', 'tieGroupId']);
  const rationalFields = new Set(['startBeat', 'durationBeats']);
  const eventKinds = new Set(['note', 'chord', 'percussion', 'rest']);
  if (!Array.isArray(events) || events.length < 1) throw new Error('A developed composition review requires its complete current event list.');
  const grouped = new Map();
  for (const [index, event] of events.entries()) {
    if (!event || !eventKinds.has(event.kind) || Object.values(event).some(value => value === null)) {
      throw new Error('The developed composition contains an event that cannot be losslessly encoded for review.');
    }
    const group = grouped.get(event.kind) ?? [];
    group.push({ index, event });
    grouped.set(event.kind, group);
  }
  const groups = [...grouped].map(([kind, records]) => {
    const columns = [...new Set(records.flatMap(({ event }) => Object.keys(event).filter(key => key !== 'kind')))].sort();
    const dictionaries = {};
    for (const column of columns) {
      if (stringFields.has(column)) {
        dictionaries[column] = [...new Set(records.flatMap(({ event }) => Object.hasOwn(event, column) ? [event[column]] : []))];
      }
    }
    const rows = records.map(({ index, event }) => [index, ...columns.map(column => {
      if (!Object.hasOwn(event, column)) return null;
      const value = event[column];
      if (Object.hasOwn(dictionaries, column)) return dictionaries[column].indexOf(value);
      if (rationalFields.has(column)) return [value.n, value.d];
      return clone(value);
    })]);
    return { kind, columns, dictionaries, rationalColumns: columns.filter(column => rationalFields.has(column)), rows };
  });
  const eventTable = { schemaVersion: 1, encoding: 'exact_event_table_v1', eventCount: events.length, groups };
  const restored = decodeCompositionEventTable(eventTable);
  if (hash(restored) !== hash(events)) throw new Error('The developed composition event table did not reconstruct every current event exactly.');
  const expandedEventBytes = Buffer.byteLength(stableJson({ events }), 'utf8');
  const selectedEventBytes = Buffer.byteLength(stableJson({ eventTable }), 'utf8');
  return {
    eventTable,
    proof: {
      encoding: 'exact_event_table_v1',
      eventsSha256: hash(events),
      eventCount: events.length,
      expandedEventBytes,
      selectedEventBytes,
      savedBytes: expandedEventBytes - selectedEventBytes
    }
  };
}

async function resolveCompositionReviewSource({ testCase, run, objectiveReport, developedSource }) {
  if (developedSource) {
    const developed = buildDevelopedQualificationSource({ run, ...developedSource });
    const composition = developed.qualificationContext.currentComposition;
    const digest = developed.qualificationContext.currentCompositionSha256;
    const eventContext = encodeDevelopedCompositionEvents(composition.events);
    const objective = objectiveReport ?? validatePhaseACompositionForCase(testCase, composition, {
      planDocument: run.state.planDocument,
      savedRecoveryProof: developed.savedRecoveryProof,
      evidenceType: 'developed_saved_revision'
    });
    return {
      composition,
      digest,
      objective,
      eventContext,
      qualificationSource: { kind: 'developed_saved_revision', sourceProof: developed.sourceProof },
      sourceProof: developed.sourceProof
    };
  }

  const composition = run.state.composition;
  const digest = hash(composition);
  if (digest !== run.state.compositionSha256) throw new Error('Saved composition digest does not match the completed run checkpoint.');
  const objective = objectiveReport ?? validatePhaseACompositionForCase(testCase, composition, {
    planDocument: run.state.planDocument,
    evidenceType: 'generated-composition'
  });
  return {
    composition,
    digest,
    objective,
    eventContext: await loadCompositionScorePromptContext({ run }),
    qualificationSource: null,
    sourceProof: null
  };
}

const reviewSchema = criteriaCount => ({
  type: 'object', additionalProperties: false,
  required: ['overall', 'criteriaAssessments', 'musicalFindings', 'limitations'],
  properties: {
    overall: { type: 'string', enum: ['meets', 'mixed', 'does_not_meet'] },
    criteriaAssessments: {
      type: 'array', minItems: criteriaCount, maxItems: criteriaCount,
      items: {
        type: 'object', additionalProperties: false,
        required: ['criterionIndex', 'verdict', 'evidence', 'reasoning'],
        properties: {
          criterionIndex: { type: 'integer', minimum: 0, maximum: Math.max(0, criteriaCount - 1) },
          verdict: { type: 'string', enum: ['pass', 'partial', 'fail'] },
          evidence: { type: 'array', minItems: 1, items: { type: 'string' } },
          reasoning: { type: 'string', minLength: 1 }
        }
      }
    },
    musicalFindings: { type: 'array', items: { type: 'string' } },
    limitations: { type: 'array', items: { type: 'string' } }
  }
});

/** Build the explicit independent-review prompt; this function never calls a provider. */
export function buildPhaseAReviewRequest({ testCase, composition, objectiveReport, eventContext = null, qualificationSource = null }) {
  const criteria = testCase.distinguishingCriteria;
  const plan = composition.provenance.approvedPlanDocument;
  const scoreDossier = {
    schemaVersion: composition.schemaVersion,
    title: composition.title,
    sourcePlanRevisionId: composition.sourcePlanRevisionId,
    sourceIntegrity: composition.sourceIntegrity,
    durationBeats: composition.durationBeats,
    durationSeconds: composition.durationSeconds,
    parts: composition.parts,
    occurrences: composition.occurrences,
    voices: composition.voices,
    events: composition.events,
    harmony: composition.harmony,
    motifPlacements: composition.motifPlacements,
    transitions: composition.transitions,
    lyrics: composition.lyrics,
    ending: composition.ending,
    tempoMap: composition.tempoMap,
    meterMap: composition.meterMap,
    grooveMap: composition.grooveMap,
    provenance: { runId: composition.provenance.runId, planReviewId: composition.provenance.planReviewId ?? null }
  };
  if(eventContext){
    delete scoreDossier.events;
    if(eventContext.eventTable)scoreDossier.eventTable=eventContext.eventTable;
    else scoreDossier.unitSources=eventContext.unitSources;
    scoreDossier.eventEncoding=eventContext.proof.encoding;
    scoreDossier.eventEncodingProof=eventContext.proof;
  }
  return {
    instructions: [
      'You are the independent musical reviewer for one Service Road Phase A composition case.',
      ...(qualificationSource ? [
        'This dossier is the current composition from a developed saved revision. The completed source run and proposal establish lineage only; they are not being represented as having generated this edited score. Review the exact current saved composition and use its current event IDs and positions.',
        'The separate qualificationSource.sourceProof binds the original run, applied revision, developed saved revision, and exact current composition hash.'
      ] : []),
      'Assess only the supplied free-text brief, reviewed plan, complete schema-v3 symbolic composition, and objective checks.',
      'Do not claim to have heard audio. Do not infer renderer output, human approval, or anything absent from the data.',
      'Judge every distinguishing criterion against concrete evidence in the composition. Distinguish musical evidence from structural checks.',
      'A structurally complete document can still fail musically. Do not grant credit for a style label alone.',
      ...(eventContext?.eventTable?['The exact_event_table_v1 encoding contains EVERY saved event in readable column tables. Each group declares its event kind, columns, string dictionaries, rationalColumns, and rows. Row[0] is the original event index; subsequent cells follow columns in order. A null cell means that optional field is absent. For a column present in dictionaries, an integer cell indexes that exact string dictionary. For rationalColumns, [n,d] is the exact rational beat. All event starts are ABSOLUTE quarter-note beats in the complete song. Other cells are their exact values, including chord pitch arrays and complete tuplet metadata. Reconstruct each event with kind from its group; row indices restore original order. IDs remain explicit strings. No musical material is omitted or inferred. Global voices, harmony, motifs, lyrics, ending and timing maps remain in the dossier. Assess concrete notes, rhythms and hits, citing exact event IDs and positions. The hash proof confirms exact reconstruction of the saved event array and complete score.']:eventContext?['The exact_occurrence_units_v1 event encoding contains the complete music. Direct events and patterns use LOCAL quarter-note beats: add globalStartBeat for whole-song positions. Expand each pattern repetition r from 0 through repetitions-1 by adding r*repeatEveryBeats to each authored event startBeat, leaving duration unchanged. Expanded event IDs are pattern.id+":r"+r+":"+event.id; tie and tuplet group IDs receive the same repeat namespace. Global voices, harmony, motifs, lyrics, ending and timing maps remain in the dossier. Assess every written repetition and variation against concrete notes or hits; cite their exact expanded IDs and positions. The hash proof confirms this representation reconstructs the saved complete score.']:[]),
      'Return the required verdict, one indexed assessment for every criterion, evidence pointers using event/part/occurrence IDs or JSON paths, concise musical findings, and limitations.'
    ].join('\n'),
    schema: reviewSchema(criteria.length),
    input: {
      caseId: testCase.caseId,
      caseKind: testCase.caseKind,
      requestedStyle: testCase.requestedStyle,
      freeTextBrief: testCase.brief,
      distinguishingCriteria: criteria,
      objectiveCriteria: testCase.objectiveCriteria,
      objectiveReport,
      reviewedPlan: plan,
      composition: scoreDossier,
      ...(qualificationSource ? { qualificationSource: clone(qualificationSource) } : {})
    },
    stream: true
  };
}

function lunaMaxEvidenceIsValid(evidence) {
  const directLunaResult = evidence?.model !== evidence?.deployment
    && /^gpt-6-luna(?:-|$)/.test(String(evidence?.model ?? ''))
    && /^gpt-6-luna(?:-|$)/.test(String(evidence?.resolvedModel ?? ''));
  const verifiedDeploymentAlias = evidence?.model === evidence?.deployment
    && evidence?.resolvedModel === 'gpt-6-luna'
    && typeof evidence?.resolvedModelVersion === 'string' && evidence.resolvedModelVersion.trim().length > 0
    && typeof evidence?.deploymentVerifiedAt === 'string' && Number.isFinite(Date.parse(evidence.deploymentVerifiedAt));
  return evidence?.requestedModel === 'gpt-6-luna' && evidence?.reasoningEffort === 'max'
    && evidence?.deployment === 'serviceroad-coproducer-luna'
    && (directLunaResult || verifiedDeploymentAlias);
}

function reviewProviderPayload({ instructions, input, schema, deployment = 'serviceroad-coproducer-luna', maxOutputTokens = 128000, stream = false }) {
  if(typeof stream!=='boolean')throw new Error('Review request stream mode must be an explicit boolean.');
  return {
    model: deployment,
    instructions: `${instructions}\nReturn one JSON object only.`,
    input: [{type:'message',role:'user',content:[{type:'input_text',text:`Return JSON for this musical task.\n${stableJson(input)}`}]}],
    reasoning: {effort:'max'}, max_output_tokens: maxOutputTokens, store:false, stream,
    text: {format:schema ? {type:'json_schema',name:'phase_a_music',schema,strict:true} : {type:'json_object'}}
  };
}

function retainedResponseStream(evidence) {
  if(evidence?.responseStream!==undefined&&typeof evidence.responseStream!=='boolean')
    throw new Error('Saved review evidence has an invalid response stream mode.');
  return evidence?.responseStream===true;
}

function reviewOutputText(evidence) {
  return (evidence?.output ?? []).flatMap(item => item?.content ?? [])
    .filter(content => content?.type === 'output_text' && typeof content.text === 'string')
    .map(content => content.text).join('');
}

function assertRetainedReviewEvidence(evidence, request, { run, digest }) {
  if (!lunaMaxEvidenceIsValid(evidence)) throw new Error('Retained review evidence does not prove GPT-6 Luna at maximum reasoning effort.');
  if (evidence.httpStatus !== 200 || evidence.status !== 'completed' || evidence.maxOutputTokens !== 128000
    || evidence.requestedModel !== 'gpt-6-luna' || evidence.reasoningEffort !== 'max') {
    throw new Error('Retained review evidence is not a completed full-budget provider response.');
  }
  if (evidence.input?.composition?.provenance?.runId !== run.id
    || evidence.input?.objectiveReport?.compositionSha256 !== digest
    || stableJson(evidence.input) !== stableJson(request.input)
    || evidence.instructions !== request.instructions
    || stableJson(evidence.responseFormat) !== stableJson({type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true})) {
    throw new Error('Retained review evidence is stale or does not match the current case, run, composition, objective checks, and score context.');
  }
  const stream=retainedResponseStream(evidence);
  const savedPayload = reviewProviderPayload({
    instructions:evidence.instructions, input:evidence.input, schema:evidence.responseFormat.schema,
    deployment:evidence.deployment, maxOutputTokens:evidence.maxOutputTokens,stream
  });
  if (evidence.requestSha256 !== sha256Hex(stableJson(savedPayload))
    || evidence.requestSha256 !== sha256Hex(stableJson(reviewProviderPayload({
      instructions:request.instructions,input:request.input,schema:request.schema,stream
    })))) {
    throw new Error('Retained review evidence request hash does not match the frozen review inputs.');
  }
  const outputText = reviewOutputText(evidence);
  if (!outputText) throw new Error('Retained review evidence has no completed output_text response.');
  let value;
  try { value = JSON.parse(outputText); }
  catch { throw new Error('Retained review output_text is not valid JSON.'); }
  return { value, outputText };
}

function validateReviewShapeExceptIndexPermutation(value, criteriaCount) {
  const exactKeys = (object, expected) => object && typeof object === 'object' && !Array.isArray(object)
    && stableJson(Object.keys(object).sort()) === stableJson([...expected].sort());
  if (!exactKeys(value,['overall','criteriaAssessments','musicalFindings','limitations'])
    || !['meets','mixed','does_not_meet'].includes(value.overall)
    || !Array.isArray(value.criteriaAssessments) || value.criteriaAssessments.length !== criteriaCount
    || !Array.isArray(value.musicalFindings) || value.musicalFindings.some(item => typeof item !== 'string')
    || !Array.isArray(value.limitations) || value.limitations.some(item => typeof item !== 'string')) {
    throw new Error('Independent review output has structural errors beyond criterion-index assignment.');
  }
  for (const item of value.criteriaAssessments) {
    if (!exactKeys(item,['criterionIndex','verdict','evidence','reasoning']) || !Number.isInteger(item.criterionIndex)
      || !['pass','partial','fail'].includes(item.verdict) || !Array.isArray(item.evidence)
      || !item.evidence.length || item.evidence.some(pointer => typeof pointer !== 'string')
      || typeof item.reasoning !== 'string' || !item.reasoning.trim()) {
      throw new Error('Independent review output has structural errors beyond criterion-index assignment.');
    }
  }
}

function criterionIndicesArePermutation(value, criteriaCount) {
  const indices = value.criteriaAssessments.map(item => item.criterionIndex).sort((a,b)=>a-b);
  return indices.every((index,position)=>index===position && position<criteriaCount);
}

function criterionIndexRepairSchema(criteriaCount) {
  const maximum=Math.max(0,criteriaCount-1);
  return {type:'object',additionalProperties:false,required:['assignments'],properties:{assignments:{
    type:'array',minItems:criteriaCount,maxItems:criteriaCount,items:{type:'object',additionalProperties:false,
      required:['assessmentPosition','criterionIndex'],properties:{
        assessmentPosition:{type:'integer',minimum:0,maximum:maximum},
        criterionIndex:{type:'integer',minimum:0,maximum:maximum}
      }}
  }}};
}

function buildCriterionIndexRepairRequest({ testCase, run, compositionSha256, objectiveReport, originalValue, originalEvidence, originalOutputText }) {
  const criteriaCount=testCase.distinguishingCriteria.length;
  const expectedIndices=Array.from({length:criteriaCount},(_,index)=>index);
  const originalReviewSha256=sha256Hex(stableJson(originalValue));
  const input={
    caseId:testCase.caseId,
    runId:run.id,
    proposalId:run.proposalId,
    compositionSha256,
    objectiveReportSha256:sha256Hex(stableJson(objectiveReport)),
    sourceReviewRequestSha256:originalEvidence.requestSha256,
    sourceReviewValueSha256:originalReviewSha256,
    sourceReviewOutputTextSha256:sha256Hex(originalOutputText),
    distinguishingCriteria:structuredClone(testCase.distinguishingCriteria),
    assessmentPositions:expectedIndices,
    criterionIndices:expectedIndices,
    originalReviewValue:structuredClone(originalValue)
  };
  return {
    instructions:[
      'You are repairing only the criterion-index assignment in a completed independent review.',
      'Do not reassess, edit, omit, summarize, rewrite, or reorder any review content.',
      'Map each original assessmentPosition to the one exact distinguishing criterion best supported by its unchanged evidence and reasoning.',
      'Return exactly one assignment for every position. Both assessmentPosition and criterionIndex must each be a permutation of the supplied complete integer index set.',
      'The original review value and all run/composition/hash pins are frozen. Return JSON only.'
    ].join('\n'),
    schema:criterionIndexRepairSchema(criteriaCount),input,stream:true
  };
}

function validateCriterionIndexAssignments(value, criteriaCount) {
  const exactKeys=(object,expected)=>object&&typeof object==='object'&&!Array.isArray(object)
    && stableJson(Object.keys(object).sort())===stableJson([...expected].sort());
  if(!exactKeys(value,['assignments'])||!Array.isArray(value.assignments)||value.assignments.length!==criteriaCount
    ||value.assignments.some(item=>!exactKeys(item,['assessmentPosition','criterionIndex'])
      ||!Number.isInteger(item.assessmentPosition)||item.assessmentPosition<0||item.assessmentPosition>=criteriaCount
      ||!Number.isInteger(item.criterionIndex)||item.criterionIndex<0||item.criterionIndex>=criteriaCount)) {
    throw new Error('Criterion-index repair must return one bounded assignment for every assessment.');
  }
  const positions=value.assignments.map(item=>item.assessmentPosition).sort((a,b)=>a-b);
  const indices=value.assignments.map(item=>item.criterionIndex).sort((a,b)=>a-b);
  if(positions.some((item,index)=>item!==index)||indices.some((item,index)=>item!==index))
    throw new Error('Criterion-index repair assignments must be exact permutations of every assessment position and criterion index.');
  return [...value.assignments].sort((a,b)=>a.assessmentPosition-b.assessmentPosition);
}

function applyCriterionIndexAssignments(originalValue, assignments) {
  const repaired=structuredClone(originalValue);
  for(const assignment of assignments)repaired.criteriaAssessments[assignment.assessmentPosition].criterionIndex=assignment.criterionIndex;
  const stripIndices=value=>({...structuredClone(value),criteriaAssessments:value.criteriaAssessments.map(({criterionIndex,...assessment})=>assessment)});
  if(stableJson(stripIndices(originalValue))!==stableJson(stripIndices(repaired)))
    throw new Error('Criterion-index repair changed review content outside the permitted index fields.');
  return repaired;
}

function reviewProviderSummary(evidence) {
  return {
    requestedModel:evidence.requestedModel,
    deployment:evidence.deployment,
    model:evidence.model,
    resolvedModel:evidence.resolvedModel,
    resolvedModelVersion:evidence.resolvedModelVersion??null,
    deploymentVerifiedAt:evidence.deploymentVerifiedAt??null,
    reasoningEffort:evidence.reasoningEffort
  };
}

function savedReviewValue(review) {
  return {
    overall:review.overall,
    criteriaAssessments:review.criteriaAssessments,
    musicalFindings:review.musicalFindings,
    limitations:review.limitations
  };
}

function assertProviderEvidenceMatchesRequest(evidence, request, { allowHistoricalResponseStream = false } = {}) {
  if(!lunaMaxEvidenceIsValid(evidence))throw new Error('Saved review evidence does not prove GPT-6 Luna at maximum reasoning effort.');
  if(evidence.httpStatus!==200||evidence.status!=='completed'||evidence.maxOutputTokens!==128000)
    throw new Error('Saved review evidence is not a completed full-budget provider response.');
  const evidenceStream=retainedResponseStream(evidence);
  if(!allowHistoricalResponseStream&&(typeof evidence.responseStream!=='boolean'||evidenceStream!==(request.stream===true)))
    throw new Error('Review provider evidence response stream mode does not match the current request.');
  const expectedFormat={type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true};
  if(stableJson(evidence.input)!==stableJson(request.input)||evidence.instructions!==request.instructions
    ||stableJson(evidence.responseFormat)!==stableJson(expectedFormat))
    throw new Error('Saved review evidence request inputs do not match the current pinned request.');
  const savedPayload=reviewProviderPayload({instructions:evidence.instructions,input:evidence.input,schema:evidence.responseFormat.schema,
    deployment:evidence.deployment,maxOutputTokens:evidence.maxOutputTokens,stream:evidenceStream});
  const expectedPayload=reviewProviderPayload({instructions:request.instructions,input:request.input,schema:request.schema,
    stream:allowHistoricalResponseStream?evidenceStream:(request.stream===true)});
  if(evidence.requestSha256!==sha256Hex(stableJson(savedPayload))||evidence.requestSha256!==sha256Hex(stableJson(expectedPayload)))
    throw new Error('Saved review evidence request hash does not match the current pinned request.');
  return true;
}

/**
 * Make one independent GPT-6 Luna Max review, or recover its exact retained response.
 * If and only if all review content is valid but criterion indices are not a permutation,
 * make one separate mapping-only request. The caller persists source and repair evidence.
 */
export async function reviewPhaseACompositionWithLuna({ testCase, run, objectiveReport, developedSource = null, retainedReviewEvidence = null, retainedReviewRepairAttempted = false, retainedReviewRepairResponse = null, beforeCriterionIndexRepair = null, afterCriterionIndexRepair = null }, { invoke = null } = {}) {
  if (!run || run.status !== 'completed' || !run.id || !run.proposalId || !run.state?.composition || !run.state?.compositionSha256) {
    throw new Error('Independent review requires a retrieved, completed durable composition run with its saved proposal.');
  }
  const { composition, digest, objective, eventContext, qualificationSource } = await resolveCompositionReviewSource({
    testCase, run, objectiveReport, developedSource
  });
  if (developedSource && objective.compositionSha256 !== digest) {
    throw new Error('Developed composition objective checks do not pin the current saved composition hash.');
  }
  if (objective.evidenceType === 'contract_fixture' || objective.objectiveStatus === 'failed' || objective.objectiveStatus === 'needs_evidence') {
    throw new Error('Independent musical review requires a real saved composition with passed objective and recovery checks.');
  }
  if (objective.checks?.some(item => ['failed', 'not_evaluated'].includes(item.status))) throw new Error('Independent musical review cannot start while objective checks fail or are unevaluated.');
  if (!invoke) ({ invokePhaseALuna: invoke } = await import('../src/phase-a-provider.mjs'));
  const request = buildPhaseAReviewRequest({ testCase, composition, objectiveReport: objective, eventContext, qualificationSource });
  let result=null,repairResult=null,originalEvidence=retainedReviewEvidence,repairProof=null,repairAttempted=false,repairFailureEvidence=null;
  try {
    let originalValue,originalOutputText;
    if(retainedReviewEvidence){
      const retained=assertRetainedReviewEvidence(retainedReviewEvidence,request,{run,digest});
      originalValue=retained.value;originalOutputText=retained.outputText;
    }else{
      result=await invoke(request);originalEvidence=result?.evidence??null;
      if(!lunaMaxEvidenceIsValid(originalEvidence)){
        throw new Error('Independent review provider evidence does not prove GPT-6 Luna at maximum reasoning effort.');
      }
      if(typeof originalEvidence.responseStream!=='boolean'||originalEvidence.responseStream!==(request.stream===true))
        throw new Error('Fresh review evidence response stream mode does not match the current request.');
      originalValue=result.value;
      const retained=assertRetainedReviewEvidence(originalEvidence,request,{run,digest});
      if(stableJson(retained.value)!==stableJson(originalValue))
        throw new Error('Independent review parsed value does not match its retained provider output_text receipt.');
      originalValue=retained.value;originalOutputText=retained.outputText;
    }
    validateReviewShapeExceptIndexPermutation(originalValue,testCase.distinguishingCriteria.length);
    let value=originalValue;
    if(!criterionIndicesArePermutation(originalValue,testCase.distinguishingCriteria.length)){
      if(typeof originalEvidence?.requestSha256!=='string'||!/^[a-f0-9]{64}$/.test(originalEvidence.requestSha256))
        throw new Error('Criterion-index mapping requires the original provider request hash.');
      const repairRequest=buildCriterionIndexRepairRequest({testCase,run,compositionSha256:digest,objectiveReport:objective,originalValue,originalEvidence,originalOutputText});
      const currentRepairRequestSha256=sha256Hex(stableJson(reviewProviderPayload({instructions:repairRequest.instructions,input:repairRequest.input,schema:repairRequest.schema,stream:repairRequest.stream})));
      repairAttempted=true;
      if(retainedReviewRepairAttempted){
        if(!retainedReviewRepairResponse)throw new Error('A criterion-index repair was already attempted for this retained review, but its saved mapping response is unavailable; no second mapping request will be made.');
        const savedRepairStream=retainedResponseStream(retainedReviewRepairResponse.response?.evidence);
        const expectedRepairRequestSha256=sha256Hex(stableJson(reviewProviderPayload({instructions:repairRequest.instructions,input:repairRequest.input,schema:repairRequest.schema,stream:savedRepairStream})));
        if(retainedReviewRepairResponse.mappingRequestSha256!==expectedRepairRequestSha256
          ||retainedReviewRepairResponse.sourceReviewRequestSha256!==originalEvidence.requestSha256
          ||!retainedReviewRepairResponse.response||typeof retainedReviewRepairResponse.response!=='object')
          throw new Error('Saved criterion-index repair response does not match the reconstructed mapping request and source review.');
        repairResult={value:retainedReviewRepairResponse.response.value,evidence:retainedReviewRepairResponse.response.evidence};
        repairFailureEvidence=repairResult.evidence??null;
      }else{
        if(retainedReviewRepairResponse)throw new Error('A saved criterion-index repair response requires its durable attempted marker.');
        if(beforeCriterionIndexRepair)await beforeCriterionIndexRepair({sourceReviewRequestSha256:originalEvidence.requestSha256,mappingRequestSha256:currentRepairRequestSha256,runId:run.id,compositionSha256:digest,sourceReviewEvidence:originalEvidence});
        try{repairResult=await invoke(repairRequest);}
        catch(error){
          if(error.details?.evidence?.requestSha256===currentRepairRequestSha256)repairFailureEvidence=error.details.evidence;
          throw error;
        }
        repairFailureEvidence=repairResult?.evidence??null;
        if(afterCriterionIndexRepair)await afterCriterionIndexRepair({
          mappingRequestSha256:currentRepairRequestSha256,
          sourceReviewRequestSha256:originalEvidence.requestSha256,
          response:{value:repairResult?.value,evidence:repairResult?.evidence}
        });
      }
      const repairEvidence=repairResult?.evidence??null;
      repairFailureEvidence=repairEvidence;
      assertProviderEvidenceMatchesRequest(repairEvidence,repairRequest,{allowHistoricalResponseStream:Boolean(retainedReviewRepairAttempted)});
      const repairOutputText=reviewOutputText(repairEvidence);
      if(!repairOutputText)throw new Error('Criterion-index repair evidence has no completed output_text response.');
      let retainedRepairValue;
      try{retainedRepairValue=JSON.parse(repairOutputText);}
      catch{throw new Error('Criterion-index repair output_text is not valid JSON.');}
      if(stableJson(retainedRepairValue)!==stableJson(repairResult?.value))
        throw new Error('Criterion-index repair parsed value does not match its retained provider output_text receipt.');
      const assignments=validateCriterionIndexAssignments(retainedRepairValue,testCase.distinguishingCriteria.length);
      value=applyCriterionIndexAssignments(originalValue,assignments);
      validateReviewValue(value,testCase.distinguishingCriteria.length);
      repairProof={
        schemaVersion:1,
        method:'criterion-index-only-gpt-6-luna-max-mapping',
        originalReviewRequestSha256:originalEvidence.requestSha256,
        originalReviewValueSha256:sha256Hex(stableJson(originalValue)),
        originalReviewOutputTextSha256:sha256Hex(originalOutputText),
        correctedReviewValueSha256:sha256Hex(stableJson(value)),
        mappingRequestSha256:repairEvidence.requestSha256,
        assignments,
        providerEvidence:repairEvidence
      };
    }else validateReviewValue(value,testCase.distinguishingCriteria.length);
    result={value,evidence:originalEvidence};
  } catch (error) {
    error.details = { ...(error.details ?? {}), phaseAReviewEvidence: originalEvidence ?? error.details?.evidence ?? null,
      phaseAReviewRepairEvidence:repairFailureEvidence??repairResult?.evidence??null,
      phaseAReviewRepairAttempted:Boolean(retainedReviewRepairAttempted||repairAttempted),independentReview: 'incomplete' };
    throw error;
  }
  return {
    review: {
      schemaVersion: 1,
      reviewer: 'GPT-6 Luna Max',
      reviewType: 'independent-symbolic-composition-review',
      audioHeard: false,
      humanArtisticApproval: 'pending',
      providerEvidence: {
        requestedModel: result.evidence.requestedModel,
        deployment: result.evidence.deployment,
        model: result.evidence.model,
        resolvedModel: result.evidence.resolvedModel,
        resolvedModelVersion: result.evidence.resolvedModelVersion ?? null,
        deploymentVerifiedAt: result.evidence.deploymentVerifiedAt ?? null,
        reasoningEffort: result.evidence.reasoningEffort
      },
      caseId: testCase.caseId,
      runId: run.id,
      proposalId: run.proposalId,
      compositionSha256: digest,
      objectiveReportSha256:sha256Hex(stableJson(objective)),
      ...(qualificationSource ? { qualificationSource: clone(qualificationSource) } : {}),
      ...result.value
    },
    evidence: result.evidence,
    objectiveReportSha256:sha256Hex(stableJson(objective)),
    ...(qualificationSource ? { qualificationSource: clone(qualificationSource) } : {}),
    ...(repairProof?{repairProof}: {})
  };
}

/** Validate a saved review before reusing it for a retryable downstream Apply. */
export async function validatePhaseASavedCompositionReview({ assessment, testCase, run, objectiveReport, developedSource = null }) {
  if(!assessment?.review||!assessment.evidence||!run||run.status!=='completed'||!run.id||!run.proposalId||!run.state?.composition)
    throw new Error('Saved independent review is missing its completed run or retained provider evidence.');
  const { composition, digest, objective, eventContext, qualificationSource } = await resolveCompositionReviewSource({
    testCase, run, objectiveReport, developedSource
  });
  if (developedSource && objective.compositionSha256 !== digest) {
    throw new Error('Developed composition objective checks do not pin the current saved composition hash.');
  }
  if (!developedSource && digest !== run.state.compositionSha256) {
    throw new Error('Saved independent review source run composition pin is stale.');
  }
  if (assessment.review.caseId!==testCase.caseId||assessment.review.runId!==run.id
    ||assessment.review.proposalId!==run.proposalId||assessment.review.compositionSha256!==digest) {
    throw new Error('Saved independent review case, run, proposal, or current composition pin is stale.');
  }
  if(objective.evidenceType==='contract_fixture'||objective.objectiveStatus==='failed'||objective.objectiveStatus==='needs_evidence'
    ||objective.checks?.some(item=>['failed','not_evaluated'].includes(item.status)))
    throw new Error('Saved independent review cannot be reused while objective checks fail or are unevaluated.');
  const objectiveSha256=sha256Hex(stableJson(objective));
  if(assessment.objectiveReportSha256!==objectiveSha256||assessment.review.objectiveReportSha256!==objectiveSha256)
    throw new Error('Saved independent review objective-check hash is stale.');
  if (stableJson(assessment.qualificationSource ?? null) !== stableJson(qualificationSource)
    || stableJson(assessment.review.qualificationSource ?? null) !== stableJson(qualificationSource)) {
    throw new Error('Saved independent review developed-source proof is missing or stale.');
  }
  const request=buildPhaseAReviewRequest({testCase,composition,objectiveReport:objective,eventContext,qualificationSource});
  if(assessment.evidence.input?.composition?.provenance?.runId!==run.id
    ||assessment.evidence.input?.objectiveReport?.compositionSha256!==digest)
    throw new Error('Saved independent review provider evidence has stale run or composition pins.');
  assertProviderEvidenceMatchesRequest(assessment.evidence,request,{allowHistoricalResponseStream:true});
  const retained=assertRetainedReviewEvidence(assessment.evidence,request,{run,digest});
  validateReviewShapeExceptIndexPermutation(retained.value,testCase.distinguishingCriteria.length);
  if(assessment.review.schemaVersion!==1||assessment.review.reviewer!=='GPT-6 Luna Max'
    ||assessment.review.reviewType!=='independent-symbolic-composition-review'||assessment.review.audioHeard!==false
    ||assessment.review.humanArtisticApproval!=='pending'
    ||stableJson(assessment.review.providerEvidence)!==stableJson(reviewProviderSummary(assessment.evidence)))
    throw new Error('Saved independent review envelope or original provider proof has changed.');

  let expectedValue=retained.value;
  const proof=assessment.repairProof;
  if(proof){
    if(proof.schemaVersion!==1||proof.method!=='criterion-index-only-gpt-6-luna-max-mapping'
      ||criterionIndicesArePermutation(retained.value,testCase.distinguishingCriteria.length)
      ||proof.originalReviewRequestSha256!==assessment.evidence.requestSha256
      ||proof.originalReviewValueSha256!==sha256Hex(stableJson(retained.value))
      ||proof.originalReviewOutputTextSha256!==sha256Hex(retained.outputText))
      throw new Error('Saved criterion-index repair source proof is invalid or unnecessary.');
    const assignments=validateCriterionIndexAssignments({assignments:proof.assignments},testCase.distinguishingCriteria.length);
    if(stableJson(assignments)!==stableJson(proof.assignments))throw new Error('Saved criterion-index repair assignments are not in canonical assessment order.');
    const repairRequest=buildCriterionIndexRepairRequest({testCase,run,compositionSha256:digest,objectiveReport:objective,
      originalValue:retained.value,originalEvidence:assessment.evidence,originalOutputText:retained.outputText});
    const repairEvidence=proof.providerEvidence;
    assertProviderEvidenceMatchesRequest(repairEvidence,repairRequest,{allowHistoricalResponseStream:true});
    if(proof.mappingRequestSha256!==repairEvidence.requestSha256)throw new Error('Saved criterion-index repair request hash is stale.');
    let mappingValue;
    try{mappingValue=JSON.parse(reviewOutputText(repairEvidence));}
    catch{throw new Error('Saved criterion-index mapping response is missing or unreadable.');}
    const mappedAssignments=validateCriterionIndexAssignments(mappingValue,testCase.distinguishingCriteria.length);
    if(stableJson(mappedAssignments)!==stableJson(assignments))throw new Error('Saved criterion-index repair proof differs from its provider response.');
    expectedValue=applyCriterionIndexAssignments(retained.value,assignments);
    validateReviewValue(expectedValue,testCase.distinguishingCriteria.length);
    if(proof.correctedReviewValueSha256!==sha256Hex(stableJson(expectedValue)))
      throw new Error('Saved corrected review hash does not match its exact criterion-index projection.');
  }else validateReviewValue(expectedValue,testCase.distinguishingCriteria.length);

  if(stableJson(savedReviewValue(assessment.review))!==stableJson(expectedValue))
    throw new Error('Saved independent review value differs from the retained response and verified index mapping.');
  return true;
}

function validateReviewValue(value, criteriaCount) {
  if (!value || !['meets', 'mixed', 'does_not_meet'].includes(value.overall)
    || !Array.isArray(value.criteriaAssessments) || value.criteriaAssessments.length !== criteriaCount) {
    throw new Error('Independent review output is missing its complete criteria assessment.');
  }
  const sorted = [...value.criteriaAssessments].sort((a, b) => a.criterionIndex - b.criterionIndex);
  if (sorted.some((item, index) => item.criterionIndex !== index || !['pass', 'partial', 'fail'].includes(item.verdict)
    || !item.reasoning?.trim() || !Array.isArray(item.evidence) || !item.evidence.length)) {
    throw new Error('Independent review must assess each criterion once with evidence and reasoning.');
  }
  return true;
}

// Read-only catalog inspection; actual generation/review is orchestrated by the durable runner.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const validation = validatePhaseACatalog();
  process.stdout.write(`${JSON.stringify({ validation, catalogId: catalog.catalogId, catalogVersion: catalog.catalogVersion }, null, 2)}\n`);
  if (!validation.valid) process.exitCode = 1;
}
