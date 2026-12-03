import test from 'node:test';
import assert from 'node:assert/strict';
import { rationalFixture } from './fixtures/rational-commit-fixture.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { compileRationalAlternatives, chooseRationalAlternative } from '../src/rational-composition-alternatives.mjs';
import { rendererRequest, sha256Hex, stableJson, stableUuid, validateGenerationInput } from '../src/domain.mjs';
import { compileCanonicalPreview, validateCanonicalPreviewInput } from '../src/canonical-preview.mjs';

const beat = (n, d = 1) => { const gcd = (a, b) => b ? gcd(b, a % b) : a; const g = gcd(n, d); return { n: n / g, d: d / g }; };
const id = name => stableUuid(`canonical-preview-test:${name}`);
const hash = value => sha256Hex(stableJson(value));
const slots = ['A', 'B', 'C'];
function fixture({ edit = () => {}, editDocument = () => {}, partId = 'vocal', occurrenceId = 'verse-a', allowedChanges = ['pitch'], changes = index => [{ eventId: 'verse-a:vocal-note', midi: 70 + index }] } = {}) {
  const f = rationalFixture();
  delete f.planDocument.title;
  Object.assign(f.planDocument, { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '' });
  Object.assign(f.planDocument.musicalPlan, { schemaVersion: 1, vocalTreatment: 'Supplied vocal line', referenceUses: [], protectedMaterial: [] });
  f.planDocument.musicalPlan.occurrences[1].transitionIntent = 'Stop';
  edit(f);
  f.planSha256 = hash(f.planDocument);
  for (const unit of f.units) unit.planSha256 = f.planSha256;
  const document = { ...f.planDocument, schemaVersion: 2, composition: assembleCompositionV3(f) };
  editDocument(document);
  const currentRevision = { id: id('current-revision'), document };
  const compiled = compileRationalAlternatives({ document, baseRevisionId: currentRevision.id, selection: { occurrenceId, partId, allowedChanges }, operation: { type: 'rational_composition_alternatives', occurrenceId, partId, variants: slots.map((slot, index) => ({ slot, label: `Score ${slot}`, changes: changes(index) })) } });
  const source = { songId: id('song'), projectId: id('project'), currentRevision, proposal: { id: id('proposal'), songId: id('song'), baseRevisionId: currentRevision.id, status: 'proposed', beforeDocument: structuredClone(document), afterDocument: compiled.afterDocument, operations: [compiled.operation] } };
  const input = { version: 1, intent: 'generated_interpretation_preview', planRevisionId: currentRevision.id, compositionSha256: hash(document.composition), proposalId: source.proposal.id, occurrenceId, range: { startBeat: beat(0), endBeat: beat(4) }, melody: { voiceId: `${occurrenceId}:voice:${partId}`, eventIds: document.composition.events.filter(event => event.occurrenceId === occurrenceId && event.voiceId === `${occurrenceId}:voice:${partId}`).map(event => event.id) }, harmony: { mode: 'none', eventIds: [], acknowledged: true }, purpose: partId === 'vocal' ? 'vocal' : 'instrumental', settings: { style: 'Warm layered folk, clear melody.', cot: 'melody', guidance_scale: 3, num_inference_steps: 16, semantic_min_tokens: 0, semantic_max_tokens: 512 }, seeds: { A: 11, B: 12, C: 13 } };
  return { source, input };
}
function prepared(result) {
  assert.equal(result.status, 'prepared_with_losses', JSON.stringify(result.findings));
  assert.equal(result.productionReady, false); assert.equal(result.generatedAudioChecked, false); assert.equal(result.jobsCreated, 0);
  assert.equal(result.preparedRequests.length, 3);
}
function blocked(result, code) {
  assert.equal(result.status, 'blocked'); assert.equal(result.productionReady, false); assert.equal(result.jobsCreated, 0);
  assert.ok(result.findings.some(finding => finding.code === code), JSON.stringify(result.findings));
  assert.deepEqual(result.preparedRequests, []);
  assert.ok(result.candidates.every(candidate => !Object.hasOwn(candidate, 'request') && !Object.hasOwn(candidate, 'submittedRequest')));
}
function simpleGuitar(f) {
  const unit = f.units[0];
  const events = unit.events.filter(event => event.partId === 'guitar');
  for (const [index, event] of events.entries()) { delete event.tuplet; event.startBeat = beat(index); event.durationBeats = beat(1); }
  unit.motifs[0].durationBeats = beat(3);
}
function twoBars(f) {
  const plan = f.planDocument.musicalPlan, unit = f.units[0];
  plan.durationSeconds = 6; plan.occurrences[0].durationBeats = beat(8); plan.occurrences[1].startBeat = beat(8);
  plan.tempoMap[1].atBeat = beat(8); plan.meterMap[1].atBeat = beat(8);
  unit.events.find(event => event.id === 'verse-a:last').durationBeats = beat(7);
  unit.events.find(event => event.id === 'verse-a:drum-rest').durationBeats = beat(8);
  unit.events.find(event => event.id === 'verse-a:vocal-rest').durationBeats = beat(7);
  unit.harmony[0].durationBeats = beat(8);
}

test('pure preflight prepares exact native A/B/C requests from one saved canonical Song with empty legacy arrays', () => {
  const data = fixture(), before = stableJson(data), result = compileCanonicalPreview(data);
  prepared(result); assert.equal(stableJson(data), before); assert.deepEqual(result, compileCanonicalPreview(data));
  assert.equal(result.receipt.selection.songId, data.source.songId);
  assert.equal(result.receipt.selection.planRevisionId, data.source.currentRevision.id);
  assert.equal(result.receipt.selection.compositionSourcePlanRevisionId, 'revision-001');
  assert.notEqual(result.receipt.selection.planRevisionId, result.receipt.selection.compositionSourcePlanRevisionId);
  assert.equal(result.receipt.reviewSelectionSha256, hash(result.receipt.selection));
  assert.equal(result.receipt.sourceDocumentSha256, hash(data.source.currentRevision.document));
  assert.equal(result.receipt.outputContract.waveformConditioning, false);
  assert.equal(result.receipt.outputContract.exactScoreEnforcement, false);
  assert.equal(result.receipt.outputContract.originalRecordingReuse, false);
  assert.equal(result.receipt.outputContract.changesSavedSong, false);
  assert.deepEqual(result.candidates.map(candidate => candidate.slot), slots);
  assert.equal(new Set(result.candidates.map(candidate => candidate.effectiveMusicalConditioningSha256)).size, 3);
  for (const candidate of result.candidates) {
    assert.equal(candidate.request.lyrics, 'Hold the light');
    assert.equal(candidate.request.options.abc, candidate.projection.abc);
    assert.equal(candidate.projection.source.planRevisionId, 'revision-001');
    assert.equal(candidate.projection.source.compositionSha256, candidate.compositionSha256);
    assert.equal(candidate.submittedAbcSha256, sha256Hex(candidate.projection.abc));
    assert.deepEqual(candidate.submittedRequest, rendererRequest(candidate.generationId, candidate.request));
    assert.equal(candidate.requestHash, validateGenerationInput({ projectId: data.source.projectId, songId: data.source.songId, clientGenerationId: candidate.generationId, request: candidate.request }, candidate.idempotencyKey).requestHash);
    assert.equal(candidate.submittedRequestSha256, candidate.submittedRequest.submitted_request_sha256);
    const chosen = chooseRationalAlternative({ ...data.source.proposal, slot: candidate.slot });
    assert.equal(candidate.compositionSha256, hash(chosen.composition));
    assert.equal(chosen.composition.events.find(event => event.id === 'verse-a:vocal-note').midi, 70 + slots.indexOf(candidate.slot));
  }
  const { reportSha256, ...report } = result; assert.equal(reportSha256, hash(report));
  assert.equal(result.validation.nativeSerializerExecuted, false);
});

test('all returned evidence is detached from base, input, proposal and siblings', () => {
  const data = fixture(), before = stableJson(data), result = compileCanonicalPreview(data);
  prepared(result);
  const sibling = structuredClone(result.candidates[1]);
  result.receipt.compositionProvenance.approvedPlanDocument.notes = 'changed';
  result.receipt.selection.range.startBeat.n = 1;
  result.candidates[0].projection.source.melody.eventIds[0] = 'changed';
  result.candidates[0].lyricSelection.placements[0].startBeat.n = 1;
  result.candidates[0].request.options.abc = 'changed';
  assert.deepEqual(result.candidates[1], sibling);
  assert.equal(stableJson(data), before);
});

test('UUID casing is identity-insensitive without rewriting trusted operation and source evidence', () => {
  const data = fixture();
  for (const key of ['songId', 'projectId']) data.source[key] = data.source[key].toUpperCase();
  data.source.currentRevision.id = data.source.currentRevision.id.toUpperCase();
  data.source.proposal.id = data.source.proposal.id.toUpperCase();
  data.source.proposal.baseRevisionId = data.source.proposal.baseRevisionId.toUpperCase();
  data.input.planRevisionId = data.input.planRevisionId.toUpperCase();
  data.input.proposalId = data.input.proposalId.toUpperCase();
  const before = stableJson(data), result = compileCanonicalPreview(data);
  prepared(result); assert.equal(stableJson(data), before);
  assert.equal(result.receipt.selection.planRevisionId, data.source.currentRevision.id);
  assert.equal(result.receipt.selection.proposalId, data.source.proposal.id);
  assert.equal(result.receipt.selection.proposalSha256, hash(data.source.proposal));
});

test('strict input rejects forged scores, lyrics, approval strings, malformed ranges/settings and missing or unbounded seeds', () => {
  const mutations = [
    input => { input.version = 2; }, input => { input.intent = 'commit'; }, input => { input.lyrics = 'Invented'; },
    input => { input.composition = {}; }, input => { input.harmony.approvalId = 'approved'; }, input => { input.harmony.acknowledged = false; },
    input => { delete input.seeds.C; }, input => { input.seeds.D = 14; }, input => { input.seeds.A = -1; }, input => { input.seeds.A = 2 ** 32; }, input => { input.seeds.A = '1'; },
    input => { input.range.endBeat = beat(0); }, input => { input.range.startBeat = beat(1, 0); }, input => { input.range.startBeat = beat(Number.MAX_SAFE_INTEGER + 1); },
    input => { input.settings.cot = 'off'; }, input => { input.settings.abc = 'forged'; }, input => { input.settings.style = 'x'.repeat(1001); },
    input => { input.settings.guidance_scale = 21; }, input => { input.settings.num_inference_steps = 0; }, input => { input.settings.semantic_max_tokens = 1025; },
    input => { input.settings.semantic_min_tokens = 513; }, input => { input.melody.eventIds.push(input.melody.eventIds[0]); },
    input => { input.harmony.mode = 'canonical'; }, input => { input.harmony.eventIds = ['verse-a:chord-1']; }, input => { input.purpose = 'guess'; }
  ];
  for (const mutate of mutations) { const { input } = fixture(); mutate(input); assert.throws(() => validateCanonicalPreviewInput(input)); }
  const { input } = fixture(); input.seeds = { A: 0, B: 0xffffffff, C: 0 }; input.range.endBeat = beat(8, 2);
  const normalized = validateCanonicalPreviewInput(input); assert.deepEqual(normalized.range.endBeat, beat(4));
  assert.deepEqual(normalized.seeds, input.seeds); assert.notEqual(normalized.settings, input.settings);
});

test('wrong Song, current revision, source digest, status, proposal ID and modified saved evidence fail before request preparation', () => {
  const mutations = [
    data => { data.source.proposal.songId = id('another-song'); }, data => { data.input.proposalId = id('another-proposal'); },
    data => { data.source.currentRevision.id = id('new-revision'); }, data => { data.source.proposal.baseRevisionId = id('older-revision'); },
    data => { data.input.compositionSha256 = '0'.repeat(64); }, data => { data.source.proposal.status = 'applied'; }, data => { data.source.proposal.status = 'stale'; },
    data => { data.source.proposal.beforeDocument.notes = 'changed'; }, data => { data.source.proposal.afterDocument.notes = 'changed'; },
    data => { data.source.proposal.operations[0].variants[0].changes[0].midi = 90; }, data => { data.source.proposal.operations[0].variants[0].compositionSha256 = '0'.repeat(64); },
    data => { data.source.proposal.operations[0].variants.pop(); }, data => { data.source.proposal.operations = []; }
  ];
  for (const mutate of mutations) { const data = fixture(); mutate(data); const before = stableJson(data); assert.throws(() => compileCanonicalPreview(data)); assert.equal(stableJson(data), before); }
});

test('harmony acknowledgement derives a server selection hash and verifies the actual exact native chord selection', () => {
  const data = fixture({ edit: f => { f.units[0].harmony[0].symbol = 'Am'; } });
  data.input.harmony = { mode: 'canonical', eventIds: ['verse-a:chord-1'], acknowledged: true };
  const result = compileCanonicalPreview(data); prepared(result);
  assert.match(result.candidates[0].projection.abc, /"Am"/);
  assert.equal(result.candidates[0].projection.source.harmony.approvalId, `selection-sha256:${result.receipt.reviewSelectionSha256}`);
  assert.equal(result.receipt.selection.harmony.acknowledged, true);
  const without = structuredClone(data); without.input.harmony = { mode: 'none', eventIds: [], acknowledged: true };
  assert.notEqual(compileCanonicalPreview(without).receipt.reviewSelectionSha256, result.receipt.reviewSelectionSha256);
  data.input.harmony.eventIds = ['refrain-b:chord-1']; blocked(compileCanonicalPreview(data), 'invalid_harmony');
  const unsupported = fixture(); unsupported.input.harmony = { mode: 'canonical', eventIds: ['verse-a:chord-1'], acknowledged: true };
  blocked(compileCanonicalPreview(unsupported), 'unsupported_harmony');
});

test('dynamics-only changes and duplicate audible conditioning are rejected even with distinct saved hashes, seeds and labels', () => {
  const dynamics = fixture({ allowedChanges: ['dynamics'], changes: index => [{ eventId: 'verse-a:vocal-note', velocity: 70 + index }] });
  const out = compileCanonicalPreview(dynamics); blocked(out, 'no_effective_musical_change'); blocked(out, 'indistinct_musical_alternatives');
  assert.equal(new Set(out.candidates.map(candidate => candidate.compositionSha256)).size, 3);
  assert.equal(new Set(out.candidates.map(candidate => candidate.projection.abcSha256)).size, 1);
  const partlyLost = fixture({ allowedChanges: ['pitch', 'dynamics'], changes: index => [{ eventId: 'verse-a:vocal-note', midi: 70, velocity: 70 + index }] });
  blocked(compileCanonicalPreview(partlyLost), 'indistinct_musical_alternatives');
  const sameSeed = fixture(); sameSeed.input.seeds = { A: 0, B: 0, C: 0 }; prepared(compileCanonicalPreview(sameSeed));
});

test('rest-only timing differences cannot masquerade as musical conditioning through different ABC segmentation', () => {
  const data = fixture({ allowedChanges: ['timing'], changes: index => [{ eventId: 'verse-a:vocal-rest', startBeat: beat(1 + index, 2), durationBeats: beat(7 - index, 2) }], edit: f => {
    f.units[0].events.find(event => event.id === 'verse-a:vocal-note').durationBeats = beat(1, 2);
    const rest = f.units[0].events.find(event => event.id === 'verse-a:vocal-rest'); rest.startBeat = beat(2); rest.durationBeats = beat(2);
    f.planDocument.musicalPlan.lyrics[0].placements[0].endBeat = beat(1, 2);
  } });
  const result = compileCanonicalPreview(data); blocked(result, 'no_effective_musical_change');
  assert.ok(new Set(result.candidates.map(candidate => candidate.projection.abcSha256)).size > 1);
  assert.equal(new Set(result.candidates.map(candidate => candidate.effectiveMusicalConditioningSha256)).size, 1);
});

test('differences outside the selected range and in another part do not become seed-only previews', () => {
  const data = fixture({ edit: f => {
    twoBars(f); const unit = f.units[0], note = unit.events.find(event => event.id === 'verse-a:vocal-note');
    unit.events.find(event => event.id === 'verse-a:vocal-rest').durationBeats = beat(3);
    unit.events.push({ ...note, id: 'verse-a:late-note', startBeat: beat(4) }, { id: 'verse-a:late-rest', partId: 'vocal', voiceId: 'verse-a:voice:vocal', startBeat: beat(5), durationBeats: beat(3), kind: 'rest' });
  }, changes: index => [{ eventId: 'verse-a:late-note', midi: 70 + index }] });
  data.input.melody.eventIds = ['verse-a:vocal-note', 'verse-a:vocal-rest'];
  blocked(compileCanonicalPreview(data), 'no_effective_musical_change');
  data.input.melody = { voiceId: 'verse-a:voice:guitar', eventIds: [] };
  assert.throws(() => compileCanonicalPreview(data), error => error.code === 'canonical_preview_selection_mismatch');
});

test('native limits for tuplets, chords, authored ties, event boundaries and exact 1–4 bar ranges remain closed', () => {
  const tuplets = fixture({ partId: 'guitar', changes: index => [{ eventId: 'verse-a:entry', midi: 49 + index }] });
  blocked(compileCanonicalPreview(tuplets), 'tuplet');
  const chords = fixture({ partId: 'guitar', occurrenceId: 'refrain-b', changes: index => [{ eventId: 'refrain-b:entry', pitchesMidi: [49 + index, 56 + index] }] });
  chords.input.range = { startBeat: beat(4), endBeat: beat(7) }; blocked(compileCanonicalPreview(chords), 'polyphonic_event');
  const ties = fixture({ edit: f => {
    const unit = f.units[0], note = unit.events.find(event => event.id === 'verse-a:vocal-note'), rest = unit.events.find(event => event.id === 'verse-a:vocal-rest');
    note.tieGroupId = 'verse-a:tie'; rest.startBeat = beat(2); rest.durationBeats = beat(2); unit.events.push({ ...note, id: 'verse-a:tie-end', startBeat: beat(1) });
  }, changes: index => ['verse-a:vocal-note', 'verse-a:tie-end'].map(eventId => ({ eventId, midi: 70 + index })) });
  blocked(compileCanonicalPreview(ties), 'source_tie_group');
  const crossing = fixture(); crossing.input.range.endBeat = beat(3); blocked(compileCanonicalPreview(crossing), 'boundary_crossing');
  const fractional = fixture(); fractional.input.range.startBeat = beat(1, 2); blocked(compileCanonicalPreview(fractional), 'boundary_crossing');
  const partialBar = fixture(); partialBar.input.range.endBeat = beat(1); partialBar.input.melody.eventIds = ['verse-a:vocal-note']; blocked(compileCanonicalPreview(partialBar), 'bar_range');
  const incomplete = fixture(); incomplete.input.melody.eventIds.pop(); blocked(compileCanonicalPreview(incomplete), 'incomplete_selection');
});

test('exact lyric reference slices are preserved without trimming, rewriting, or inventing text', () => {
  const data = fixture({ edit: f => {
    const reference = f.planDocument.musicalPlan.lyrics[0]; reference.text = 'Discarded prefix:  Hold the light  :discarded suffix'; reference.sha256 = sha256Hex(reference.text);
    reference.placements[0].textStart = 17; reference.placements[0].textEnd = 35;
  } });
  const result = compileCanonicalPreview(data); prepared(result);
  const reference = data.source.currentRevision.document.composition.lyrics[0], placement = reference.placements[0];
  assert.equal(result.candidates[0].request.lyrics, reference.text.slice(placement.textStart, placement.textEnd));
  assert.equal(result.candidates[0].lyricSelection.placements[0].referenceSha256, reference.sha256);
  const missing = fixture({ edit: f => { f.planDocument.musicalPlan.lyrics = []; } });
  blocked(compileCanonicalPreview(missing), 'lyrics_required');
  const wrong = fixture(); wrong.input.purpose = 'instrumental'; blocked(compileCanonicalPreview(wrong), 'purpose_mismatch');
});

test('partial selected lyric placement and concurrent selected lyrics block without slicing musical boundaries', () => {
  const partial = fixture({ edit: f => { twoBars(f); f.planDocument.musicalPlan.lyrics[0].placements[0].endBeat = beat(5); } });
  partial.input.range.endBeat = beat(4);
  blocked(compileCanonicalPreview(partial), 'lyric_boundary_crossing');
  const overlapping = fixture({ edit: f => { f.planDocument.musicalPlan.lyrics[0].placements.push({ ...f.planDocument.musicalPlan.lyrics[0].placements[0] }); } });
  blocked(compileCanonicalPreview(overlapping), 'lyric_overlap');
});

test('explicit instrumental audition retains unselected vocal lyrics as omission evidence and uses only the existing marker', () => {
  const data = fixture({ edit: simpleGuitar, partId: 'guitar', changes: index => [{ eventId: 'verse-a:entry', midi: 49 + index }] });
  const before = stableJson(data), result = compileCanonicalPreview(data); prepared(result);
  for (const candidate of result.candidates) {
    assert.equal(candidate.request.lyrics, '[Instrumental]'); assert.deepEqual(candidate.lyricSelection.placements, []);
    assert.equal(candidate.lyricSelection.omittedPlacements[0].exactText, 'Hold the light');
    assert.match(candidate.projection.abc, /V: Vocal\nz/); assert.ok(candidate.projection.retained.some(item => item.targetVoice === 'Ins'));
  }
  assert.ok(result.losses.some(loss => loss.code === 'unselected_lyric_placement' && loss.referenceId === 'lyrics-main'));
  assert.equal(stableJson(data), before);
  data.input.purpose = 'vocal'; blocked(compileCanonicalPreview(data), 'purpose_mismatch');
});

for (const protection of ['generic locks', 'exact master PCM without generic locks']) test(`saved performer bindings and ${protection} survive as unexecuted intent`, () => {
  const data = fixture({ editDocument: document => {
    document.performance = { schemaVersion: 1, sampleRateHz: 48000, partBindings: [{ partId: 'guitar', profileId: 'fixture.guitar', profileSha256: 'a'.repeat(64), sampleManifestSha256: 'b'.repeat(64), engineId: 'fixture', engineVersion: '1', parameters: { gain: 0.5 } }] };
    document.arrangement = { schemaVersion: 1, id: id('arrangement'), renderSampleRateHz: 48000, grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [{ tick: 0, bpm: 120 }], meterMap: [{ tick: 0, numerator: 4, denominator: 4 }], alignmentState: 'planned' }, tracks: [{ id: id('track'), name: 'Protected guitar', kind: 'sample', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: ['gainDb'] }], clips: [{ id: id('clip'), trackId: id('track'), source: { assetId: id('asset'), sha256: 'c'.repeat(64), sampleRateHz: 48000, startSample: 123, endSample: 48123, takeId: id('take') }, timelineStartFrame: 96000, playbackRate: 1, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, locks: ['source', 'timelineStartFrame'] }] };
    if (protection === 'exact master PCM without generic locks') {
      document.arrangement.tracks[0].locks = []; document.arrangement.clips[0].locks = [];
      document.arrangement.clips[0].recordingProtection = 'exact_master_pcm';
    }
  } });
  const before = stableJson(data), result = compileCanonicalPreview(data); prepared(result);
  assert.equal(result.receipt.savedIntent.status, 'retained_unexecuted');
  assert.equal(result.receipt.savedIntent.protectedRecordings.length, 1);
  assert.deepEqual(result.receipt.savedIntent.protectedRecordings[0].track, data.source.currentRevision.document.arrangement.tracks[0]);
  assert.deepEqual(result.receipt.savedIntent.performance, data.source.currentRevision.document.performance);
  assert.deepEqual(result.receipt.savedIntent.partBindings, data.source.currentRevision.document.performance.partBindings);
  assert.deepEqual(result.receipt.savedIntent.arrangement, data.source.currentRevision.document.arrangement);
  assert.deepEqual(result.receipt.savedIntent.protectedRecordings[0].clip, data.source.currentRevision.document.arrangement.clips[0]);
  assert.equal(result.receipt.outputContract.executesPartBindings, false);
  for (const candidate of result.candidates) { assert.equal('audio_input' in candidate.submittedRequest, false); assert.equal('input_artifacts' in candidate.submittedRequest, false); }
  result.receipt.savedIntent.protectedRecordings[0].clip.source.endSample = 2;
  assert.equal(stableJson(data), before);
});

test('a new hard lock cannot be bypassed by a forged saved proposal', () => {
  const data = fixture();
  for (const document of [data.source.currentRevision.document, data.source.proposal.beforeDocument, data.source.proposal.afterDocument]) document.compositionConstraints = [{ occurrenceId: 'verse-a', partId: 'vocal', state: 'hard_lock', allowedChanges: [] }];
  assert.throws(() => compileCanonicalPreview(data), /hard.lock/i);
});

test('renderer identity changes submitted request hashes but never claim provider execution', () => {
  const data = fixture(), first = compileCanonicalPreview(data), second = compileCanonicalPreview({ ...data, modelId: 'yue2-qualified-test' });
  prepared(first); prepared(second);
  assert.equal(second.candidates[0].submittedRequest.model, 'yue2-qualified-test');
  assert.notEqual(second.candidates[0].submittedRequestSha256, first.candidates[0].submittedRequestSha256);
  assert.notEqual(second.candidates[0].compiledRequestHash, first.candidates[0].compiledRequestHash);
  assert.equal(second.candidates[0].effectiveMusicalConditioningSha256, first.candidates[0].effectiveMusicalConditioningSha256);
  assert.equal(second.generatedAudioChecked, false);
});


test('unselected vocal parts remain saved omissions rather than falsely blocking or being absorbed into the chosen melody', () => {
  const data = fixture({ edit: f => {
    f.planDocument.musicalPlan.parts.push({ id: 'backing', name: 'Backing vocal', role: 'response', kind: 'vocal', required: false });
    f.units[0].voices.push({ id: 'verse-a:voice:backing', partId: 'backing', name: 'Backing', kind: 'vocal' });
    f.units[0].events.push({ id: 'verse-a:backing-note', partId: 'backing', voiceId: 'verse-a:voice:backing', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60 });
    f.planDocument.musicalPlan.lyrics.push({ referenceId: 'lyrics-backing', sha256: sha256Hex('Answer'), text: 'Answer', origin: 'supplied', placements: [{ occurrenceId: 'verse-a', partId: 'backing', startBeat: beat(0), endBeat: beat(1), textStart: 0, textEnd: 6 }] });
  } });
  const before = stableJson(data), result = compileCanonicalPreview(data); prepared(result);
  assert.equal(result.candidates[0].request.lyrics, 'Hold the light');
  assert.equal(result.candidates[0].lyricSelection.omittedPlacements[0].exactText, 'Answer');
  assert.equal(result.candidates[0].lyricSelection.omittedPlacements[0].partId, 'backing');
  assert.equal(stableJson(data), before);
});

test('exact source placements are retained and the existing proposal replay rejects edits into their protected material', () => {
  const data = fixture({ edit: f => {
    f.planDocument.musicalPlan.referenceUses = [{ referenceId: 'source', role: 'Exact melody', exact: true, placements: [{ occurrenceId: 'verse-a', partId: 'guitar', startBeat: beat(0), sourceStartBeat: beat(0), sourceEndBeat: beat(1) }] }];
    f.planDocument.musicalPlan.protectedMaterial = [{ referenceId: 'source', description: 'Keep this exact source melody.' }];
  } });
  const result = compileCanonicalPreview(data); prepared(result);
  assert.deepEqual(result.receipt.savedIntent.referenceUses, data.source.currentRevision.document.musicalPlan.referenceUses);
  assert.deepEqual(result.receipt.savedIntent.protectedMaterial, data.source.currentRevision.document.musicalPlan.protectedMaterial);
  const operation = data.source.proposal.operations[0]; operation.partId = 'guitar';
  for (const [index, variant] of operation.variants.entries()) variant.changes = [{ eventId: 'verse-a:entry', midi: 49 + index }];
  assert.throws(() => compileCanonicalPreview(data), /exact source placement/);
});

test('non-dyadic timing, cross-occurrence ranges and incomplete harmony coverage retain their native blockers', () => {
  const rhythmic = fixture({ edit: f => {
    f.units[0].events.find(event => event.id === 'verse-a:vocal-note').durationBeats = beat(1, 3);
    const rest = f.units[0].events.find(event => event.id === 'verse-a:vocal-rest'); rest.startBeat = beat(1, 3); rest.durationBeats = beat(11, 3);
  } });
  blocked(compileCanonicalPreview(rhythmic), 'rhythmic_grid');
  const crossing = fixture(); crossing.input.range.endBeat = beat(7); blocked(compileCanonicalPreview(crossing), 'invalid_range');
  const harmony = fixture({ edit: f => {
    f.units[0].harmony = [{ id: 'verse-a:h1', startBeat: beat(0), durationBeats: beat(2), symbol: 'Am' }, { id: 'verse-a:h2', startBeat: beat(2), durationBeats: beat(2), symbol: 'F' }];
  } });
  harmony.input.harmony = { mode: 'canonical', eventIds: ['verse-a:h1'], acknowledged: true };
  blocked(compileCanonicalPreview(harmony), 'harmony_coverage');
  harmony.input.harmony.eventIds.push('verse-a:h2'); prepared(compileCanonicalPreview(harmony));
});
