import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileSongCommit, validateCommitEnvelope } from '../src/commit.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { RENDERER_CAPABILITY_POLICY } from '../src/renderer-snapshot.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';

const ids = {
  song: 'dbba1d81-7ff4-4708-b5e5-a28ca66854de',
  project: '90b0ca7a-8554-4e17-92ae-92ff2c644577',
  plan: 'b5ab8c5c-7b0a-45f9-900c-c26234ea8f37',
  sourceRevision: '295f266f-9921-4dd6-a294-9d5d49b65fd5',
  currentRevision: '18df1ed9-ae2b-4f4a-86c5-36c88da3cc91',
  definition: '3be367cf-349e-42d7-9707-82ddbb66d49e',
  first: '8f9e4920-3b73-4e66-b8c9-5719c63883de',
  second: '071e5046-b8ab-44d5-b0c3-4a3af79583b5',
  commit: '387e26d6-90f5-4b43-a628-09e8e2b89bc1',
  generation: 'ca9bda82-a713-4765-9fca-a9846cc4f5c0'
};

const fullAbc = [
  'X:1', 'T:Six-eight composition sketch', 'M:6/8', 'L:1/16', 'Q:1/4=80', 'K:Gm',
  'V:melody name="Melody"', 'V:accompaniment name="Accompaniment"',
  '[V:melody] G3 z3 Bb3 z3 | D3 z3 G3 z3 |',
  '[V:accompaniment] G,,6 D,6 | C,,6 D,6 |'
].join('\n');
const firstSectionAbc = 'X:1\nT:Part A\nM:6/8\nL:1/16\nQ:1/4=80\nK:Gm\nG3 z3 Bb3 z3 |';
const secondSectionAbc = 'X:1\nT:Part A Return\nM:6/8\nL:1/16\nQ:1/4=80\nK:Gm\nD3 z3 G3 z3 |';

function sha(value) { return sha256Hex(value); }

function abcVoiceBar(abc, voiceName, zeroBasedBar) {
  const line = abc.split('\n').find(value => value.startsWith(`[V:${voiceName}]`));
  assert.ok(line, `missing ABC voice ${voiceName}`);
  return line.slice(line.indexOf(']') + 1).split('|')[zeroBasedBar];
}

function composition() {
  return {
    schemaVersion: 1,
    reviewState: 'review_required',
    sourcePlanRevisionId: ids.sourceRevision,
    sourceIntegrity: { planRevisionId: ids.sourceRevision, canonicalDocumentSha256: 'a'.repeat(64) },
    key: 'G minor · test sketch',
    meter: { numerator: 6, denominator: 8, unit: 'quarter-note' },
    barCount: 2,
    durationSeconds: { numerator: 9, denominator: 2 },
    semanticFramesAt25Fps: { numerator: 225, denominator: 2 },
    tempoMap: [{ bar: 1, bpm: 80, unit: 'quarter-note', feltPulse: 'three quarter-note beats across six eighths', source: 'technical test choice' }],
    sections: [
      { sectionInstanceId: ids.first, name: 'Part A', firstBar: 1, barCount: 1, purpose: 'Introduce the motif.', roles: ['melody'], motifIds: ['two_bar_motif'] },
      { sectionInstanceId: ids.second, name: 'Part A Return', firstBar: 2, barCount: 1, purpose: 'Resolve the motif.', roles: ['melody'], motifIds: ['two_bar_motif'] }
    ],
    motifs: [{
      id: 'two_bar_motif', name: 'Two-bar motif', lengthBars: 1, role: 'melody', sourceStatus: 'draft_choice',
      events: [
        { barOffset: 0, start16th: 0, duration16ths: 6, kind: 'note', midi: 67, role: 'melody', articulation: 'legato', sourceStatus: 'draft_choice' },
        { barOffset: 0, start16th: 6, duration16ths: 6, kind: 'rest', role: 'melody', articulation: 'full rest', sourceStatus: 'draft_choice' }
      ],
      ending: 'Release before the next bar.'
    }],
    placements: [
      { motifId: 'two_bar_motif', sectionInstanceId: ids.first, firstBar: 1, repetitions: 1, exactReturn: false },
      { motifId: 'two_bar_motif', sectionInstanceId: ids.second, firstBar: 2, repetitions: 1, exactReturn: true }
    ],
    harmony: [
      { firstBar: 1, barCount: 1, start16th: 0, duration16ths: 12, symbol: 'Gm', bassMidi: 43, voicingMidi: [43, 46, 50], role: 'held harmony', sourceStatus: 'draft_choice' },
      { firstBar: 2, barCount: 1, start16th: 0, duration16ths: 12, symbol: 'D7', bassMidi: 38, voicingMidi: [38, 42, 45, 48], role: 'dominant return', sourceStatus: 'draft_choice' }
    ],
    roles: [{ name: 'Melody', behavior: 'Carries the two-bar phrase.', state: 'composed' }],
    rehearsal: {
      format: 'abcjs-composition-sketch', abc: fullAbc, sha256: sha(fullAbc), sectionTunes: [
        { sectionInstanceId: ids.first, abc: firstSectionAbc, sha256: sha(firstSectionAbc) },
        { sectionInstanceId: ids.second, abc: secondSectionAbc, sha256: sha(secondSectionAbc) }
      ],
      transitions: [], barCount: 2, ticksPerBar: 12,
      label: 'Composition sketch: timing, notes, and relationships; not final guitar tone.'
    },
    rendererExport: {
      status: 'blocked', dialect: 'Unqualified test candidate', abc: 'X:1\nT:Candidate\nM:6/8\nK:Gm\n',
      adaptedStyle: 'Short neutral style', adaptedLyrics: '[Instrumental]',
      limitations: ['Runtime dialect is not qualified.'],
      stylePolicy: 'Test fixture only.',
      frameBudget: {
        exactFramesNumerator: 225, exactFramesDenominator: 2, roundedFrames: 113,
        currentUiDefaultFrames: 2048, currentUiDefaultSeconds: 81.92,
        controlPlaneMaxFrames: 32768, controlPlaneMaxSeconds: 1310.72,
        upstreamV081DefaultFrames: 9000, upstreamV081DefaultSeconds: 360
      }
    },
    provenance: [{ kind: 'technical_draft_choice', source: 'Test fixture', observation: 'All pitches are invented test data.', musicalRole: 'Validator input.', confidence: 'high', relevance: 'Test only.' }]
  };
}

function planDocument() {
  return {
    schemaVersion: 2,
    notes: 'Instrumental test.',
    sectionDefinitions: [{
      id: ids.definition, name: 'Part A', kind: 'instrumental', status: 'open',
      lyricsState: 'intentionally_instrumental', musicalNotes: '', preserveState: 'open', abc: { state: 'none' }
    }],
    sectionInstances: [
      { id: ids.first, sectionDefinitionId: ids.definition, order: 1, occurrence: 1, treatment: '', lyricsText: '[Part A]\n' },
      { id: ids.second, sectionDefinitionId: ids.definition, order: 2, occurrence: 2, treatment: '', lyricsText: '[Part A Return]\n' }
    ],
    composition: composition()
  };
}

test('composition validator preserves exact 6/8 timing and section auditions', () => {
  const document = validateSongPlanDocument(planDocument());
  assert.deepEqual(document.composition.durationSeconds, { numerator: 9, denominator: 2 });
  assert.deepEqual(document.composition.semanticFramesAt25Fps, { numerator: 225, denominator: 2 });
  assert.equal(document.composition.rehearsal.ticksPerBar, 12);
  assert.equal(document.composition.rehearsal.sectionTunes.length, 2);
});

test('composition validator rejects inaccurate duration, frame count, and section coverage', () => {
  const wrongDuration = planDocument();
  wrongDuration.composition.durationSeconds = { numerator: 5, denominator: 1 };
  assert.throws(() => validateSongPlanDocument(wrongDuration), /must equal the tempo-map duration 9\/2/);

  const wrongFrames = planDocument();
  wrongFrames.composition.semanticFramesAt25Fps = { numerator: 112, denominator: 1 };
  assert.throws(() => validateSongPlanDocument(wrongFrames), /must equal exact duration multiplied by 25/);

  const mismatchedExportFrames = planDocument();
  mismatchedExportFrames.composition.rendererExport.frameBudget.exactFramesNumerator = 226;
  mismatchedExportFrames.composition.rendererExport.frameBudget.exactFramesDenominator = 2;
  assert.throws(() => validateSongPlanDocument(mismatchedExportFrames), /must equal the exact frame count derived from the tempo map/);

  const missingSection = planDocument();
  missingSection.composition.sections.pop();
  assert.throws(() => validateSongPlanDocument(missingSection), /must map every Plan section instance exactly once/);
});

test('composition occurrence order stays bound to the Plan order and persisted chord symbols match defining tones', () => {
  const reorderedPlan = planDocument();
  reorderedPlan.sectionInstances = [
    { ...reorderedPlan.sectionInstances[1], order: 1, occurrence: 1 },
    { ...reorderedPlan.sectionInstances[0], order: 2, occurrence: 2 }
  ];
  assert.throws(() => validateSongPlanDocument(reorderedPlan), /must match the corresponding Plan occurrence order/);

  const incompleteChord = planDocument();
  incompleteChord.composition.harmony[0].symbol = 'Gm7';
  assert.throws(() => validateSongPlanDocument(incompleteChord), /must include the chord symbol defining tones/);

  const duplicatePitch = planDocument();
  duplicatePitch.composition.harmony[0].voicingMidi = [43, 46, 46];
  assert.throws(() => validateSongPlanDocument(duplicatePitch), /strictly ascending with no repeated MIDI pitches/);

  const descendingPitch = planDocument();
  descendingPitch.composition.harmony[0].voicingMidi = [46, 43, 50];
  assert.throws(() => validateSongPlanDocument(descendingPitch), /strictly ascending with no repeated MIDI pitches/);
});

test('composition validator rejects rests with pitches and events outside the declared 6/8 grid', () => {
  const pitchedRest = planDocument();
  pitchedRest.composition.motifs[0].events[1].midi = 60;
  assert.throws(() => validateSongPlanDocument(pitchedRest), /must be omitted for a rest/);

  const outsideGrid = planDocument();
  outsideGrid.composition.motifs[0].events[0].start16th = 15;
  assert.throws(() => validateSongPlanDocument(outsideGrid), /start16th/);
});

test('composition harmony cannot run past a bar boundary', () => {
  const outsideBar = planDocument();
  outsideBar.composition.harmony[0].start16th = 10;
  outsideBar.composition.harmony[0].duration16ths = 7;
  assert.throws(() => validateSongPlanDocument(outsideBar), /must end within its 16th-note bar grid/);
});

test('generation and full Commit frame limits in OpenAPI match the live 32768 validator while short previews remain capped at 1024', () => {
  const openApi = readFileSync(new URL('../openapi.yaml', import.meta.url), 'utf8');
  const commitSettings = openApi.match(/SongCommitSettings:[\s\S]*?(?=\n    SongCommitPreflightInput:)/)?.[0] ?? '';
  const generationInput = openApi.match(/\/generations:\n[\s\S]*?(?=\n  \/songs\/\{songId\}\/commits\/preflight:)/)?.[0] ?? '';
  const previewInput = openApi.match(/PreviewContextInput:[\s\S]*?(?=\n    PreviewConstraints:)/)?.[0] ?? '';
  assert.match(commitSettings, /semantic_min_tokens:[^\n]*maximum: 32768/);
  assert.match(commitSettings, /semantic_max_tokens:[^\n]*maximum: 32768/);
  assert.match(generationInput, /semantic_max_tokens:[^\n]*maximum: 32768/);
  assert.match(previewInput, /semantic_max_tokens:[^\n]*maximum: 1024/);
});

test('OpenAPI documents exact connected-song pitch and rhythm proposal receipts', () => {
  const openApi = readFileSync(new URL('../openapi.yaml', import.meta.url), 'utf8');
  const operations = openApi.match(/CoproducerOperation:\n[\s\S]*?(?=\n    CoproducerCompositionPhraseOperation:)/)?.[0] ?? '';
  const pitch = openApi.match(/CoproducerConnectedSongPitchEditOperation:\n[\s\S]*?(?=\n    CoproducerConnectedSongRhythmEditOperation:)/)?.[0] ?? '';
  const rhythm = openApi.match(/CoproducerConnectedSongRhythmEditOperation:\n[\s\S]*?(?=\n    CoproducerCompositionHarmonyOperation:)/)?.[0] ?? '';

  assert.match(operations, /CoproducerConnectedSongPitchEditOperation/);
  assert.match(operations, /CoproducerConnectedSongRhythmEditOperation/);
  assert.match(pitch, /const: edit_connected_song_pitches/);
  assert.match(pitch, /baseCompositionSha256/);
  assert.match(pitch, /beforeMidi/);
  assert.match(pitch, /afterMidi/);
  assert.match(rhythm, /const: edit_connected_song_rhythm/);
  assert.match(rhythm, /beforeStart16th/);
  assert.match(rhythm, /beforeDuration16ths/);
  assert.match(rhythm, /afterStart16th/);
  assert.match(rhythm, /afterDuration16ths/);
  assert.match(rhythm, /applicationState/);
});

test('Exposed Minor composition artifacts preserve source, implement scored transitions, and have a reproducible digest', () => {
  const artifactRoot = new URL('../composition-drafts/exposed-minor-technical-v1/', import.meta.url);
  const composition = JSON.parse(readFileSync(fileURLToPath(new URL('composition-document.json', artifactRoot)), 'utf8'));
  const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('artifact-manifest.json', artifactRoot)), 'utf8'));
  const revisionInput = JSON.parse(readFileSync(fileURLToPath(new URL('revision-3-input.json', artifactRoot)), 'utf8'));
  const fullAbc = readFileSync(fileURLToPath(new URL('exposed-minor-rehearsal.abc', artifactRoot)), 'utf8');

  assert.equal(sha256Hex(stableJson(composition)), manifest.compositionSha256);
  assert.equal(sha256Hex(fullAbc), composition.rehearsal.sha256);
  assert.equal(manifest.generationWasNotRequested, true);
  assert.equal(manifest.commitWasNotCreated, true);
  assert.deepEqual(composition.rendererExport.frameBudget, {
    exactFramesNumerator: 325000, exactFramesDenominator: 63, roundedFrames: 5159,
    currentUiDefaultFrames: 2048, currentUiDefaultSeconds: 81.92,
    controlPlaneMaxFrames: 32768, controlPlaneMaxSeconds: 1310.72,
    upstreamV081DefaultFrames: 9000, upstreamV081DefaultSeconds: 360
  });
  assert.equal(composition.rendererExport.frameBudget.roundedFrames, 5159);
  // This pinned artifact records the historical UI default; today’s explicit maximum is a separate policy.
  assert.equal(RENDERER_CAPABILITY_POLICY.applicationLimits.commitPanelSemanticMaxTokens, composition.rendererExport.frameBudget.controlPlaneMaxFrames);
  assert.equal(RENDERER_CAPABILITY_POLICY.applicationLimits.generationSemanticMaxTokens, composition.rendererExport.frameBudget.controlPlaneMaxFrames);
  assert.equal(RENDERER_CAPABILITY_POLICY.renderer.fallbackSemanticMaxTokens, composition.rendererExport.frameBudget.upstreamV081DefaultFrames);
  assert.match(composition.rendererExport.limitations.join(' '), /UI defaults semantic_max_tokens to 2,048 frames \(81\.92 sec\) and currently enforces 2,048 as its application-level maximum/);
  assert.match(composition.rendererExport.stylePolicy, /1,000 UTF-16 code units/);
  assert.ok(composition.motifs.every(motif => motif.events.every(event => event.sourceStatus === 'draft_choice')));
  assert.match(composition.placements.find(item => item.motifId === 'rhythm_catches').variation, /bar 47; the hook bend answers in bar 48/);

  const sourceDocument = JSON.parse(manifest.sourceDocument);
  const proposedSource = structuredClone(revisionInput.document);
  delete proposedSource.composition;
  proposedSource.schemaVersion = sourceDocument.schemaVersion;
  assert.equal(stableJson(proposedSource), stableJson(sourceDocument));
  assert.equal(revisionInput.baseRevisionId, manifest.sourceRevisionId);

  const handoff = composition.motifs.find(motif => motif.id === 'rhythm_catches');
  assert.equal(handoff.lengthBars, 6);
  const kicks = handoff.events.filter(event => event.role === 'kick');
  for (let barOffset = 0; barOffset < 6; barOffset += 1) {
    const ticks = kicks.filter(event => event.barOffset === barOffset).map(event => event.start16th).sort((a, b) => a - b);
    assert.deepEqual(ticks, [0, 1, 2, 3, 8, 9, 10, 11]);
  }
  assert.equal(handoff.events.some(event => event.role === 'electric burst root' && event.barOffset === 1), false);
  assert.equal(handoff.events.some(event => event.role === 'bass burst' && event.barOffset === 1), false);
  for (let barOffset = 2; barOffset < 6; barOffset += 1) {
    const electric = handoff.events.filter(event => event.role === 'electric burst root' && event.barOffset === barOffset).map(event => event.start16th).sort((a, b) => a - b);
    const bass = handoff.events.filter(event => event.role === 'bass burst' && event.barOffset === barOffset).map(event => event.start16th).sort((a, b) => a - b);
    assert.deepEqual(electric, [0, 1, 2, 3, 8, 9, 10, 11]);
    assert.deepEqual(bass, electric);
  }

  const heavy = composition.motifs.find(motif => motif.id === 'heavy_turn');
  for (const [barOffset, root] of [36, 44, 43, 36].entries()) {
    assert.deepEqual(heavy.events.filter(event => event.barOffset === barOffset).map(event => [event.start16th, event.duration16ths, event.midi]), [
      [0, 1, root], [1, 1, root], [2, 14, root]
    ]);
  }
  assert.deepEqual(composition.harmony.find(item => item.firstBar === 19).voicingMidi, [48, 55, 59, 63, 67, 71]);
  assert.deepEqual(composition.harmony.find(item => item.firstBar === 23).voicingMidi, [47, 50, 55, 59, 62, 65]);
  assert.ok(composition.harmony.length > 0 && composition.harmony.every(item => item.sourceStatus === 'draft_choice'));
  const picked = composition.rehearsal.sectionTunes.find(item => item.sectionInstanceId === composition.sections[2].sectionInstanceId).abc;
  assert.match(abcVoiceBar(picked, 'ac_high', 2), /\bB,8\b/, 'bar 19 must spell the Cm(maj7) B natural');
  assert.match(abcVoiceBar(picked, 'ac_inner', 6), /\bB,4\b/, 'bar 23 must spell the G7/B B natural');
  assert.match(composition.provenance.find(item => item.kind === 'external_runtime_check').observation, /control-plane request validator accepts up to 32,768 frames/);
  assert.match(composition.provenance.find(item => item.kind === 'external_runtime_check').observation, /9,000-frame fallback default/);
  assert.match(fullAbc, /\[Q:1\/4=168\]/);
  assert.match(fullAbc, /\[Q:1\/4=108\]/);
});

test('composition Commit preflight stays blocked and never adds the native candidate ABC to the request', () => {
  const document = validateSongPlanDocument(planDocument());
  const envelope = validateCommitEnvelope({
    planRevisionId: ids.currentRevision,
    commitId: ids.commit,
    clientGenerationId: ids.generation,
    idempotencyKey: 'composition-preflight-only',
    createdAt: '2026-09-26T12:00:00.000Z',
    settings: { seed: 1, cot: 'full', guidance_scale: 1, num_inference_steps: 8, semantic_min_tokens: 0, semantic_max_tokens: 2048, unresolvedAsInstrumental: false }
  });
  const compiled = compileSongCommit({
    song: { id: ids.song, projectId: ids.project, name: 'Composition Test' },
    plan: { songPlanId: ids.plan, songId: ids.song, currentRevision: { id: ids.currentRevision, revisionNumber: 3, createdAt: envelope.createdAt, origin: 'user_edit', parentRevisionId: ids.sourceRevision, document } },
    envelope,
    renderer: { modelId: 'yue2-q4', backend: 'cuda', revision: 'receipt0924', imageDigest: `sha256:${'a'.repeat(64)}`, configured: true }
  });

  assert.equal(compiled.readiness.ready, false);
  assert.match(compiled.readiness.items.find(item => item.label === 'Composition projection choice').detail, /does not mark the saved composition approved/);
  assert.equal(compiled.manifest.composition.sentToRenderer, false);
  assert.equal(compiled.manifest.compositionProjection.status, 'blocked');
  assert.equal(compiled.manifest.composition.rendererExport.candidateAbcSha256, sha('X:1\nT:Candidate\nM:6/8\nK:Gm\n'));
  assert.equal(compiled.request.options.abc, undefined);
});
