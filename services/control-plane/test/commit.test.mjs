import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../src/domain.mjs';
import { canonicalManifestJson, compileSongCommit, validateCommitEnvelope } from '../src/commit.mjs';
import { commitAdmissionTimes } from '../src/commit-repository.mjs';
import { dispatchCommitRoute } from '../src/commit-api.mjs';
import { sha256Hex } from '../src/domain.mjs';
import { assertRendererSnapshot } from '../src/renderer-snapshot.mjs';
import { deriveCompositionRehearsal } from '../src/composition-score.mjs';
import { compileCompositionProjection } from '../src/composition-projection.mjs';
import { compileConnectedSong } from '../src/connected-song.mjs';
import { planSectionsFromDraft } from '../src/conversation-plan.mjs';
import { bridgeConnectedSongToComposition } from '../src/connected-song-composition-bridge.mjs';
import { connectedSongFixture } from './fixtures/connected-song-fixture.mjs';

const ids = {
  project: '90b0ca7a-8554-4e17-92ae-92ff2c644577',
  song: 'dbba1d81-7ff4-4708-b5e5-a28ca66854de',
  plan: 'b5ab8c5c-7b0a-45f9-900c-c26234ea8f37',
  revision: '295f266f-9921-4dd6-a294-9d5d49b65fd5',
  chorus: '3be367cf-349e-42d7-9707-82ddbb66d49e',
  first: '8f9e4920-3b73-4e66-b8c9-5719c63883de',
  second: '071e5046-b8ab-44d5-b0c3-4a3af79583b5',
  preview: '387e26d6-90f5-4b43-a628-09e8e2b89bc1',
  candidate: 'ca9bda82-a713-4765-9fca-a9846cc4f5c0',
  abc: '749c04e3-04d2-495b-8500-3cdfcb72152d',
  inspirationRegion: 'ef03d268-ec54-4672-b2fb-3510768c748a',
  sampleRegion: 'a2e6ae90-d4fc-449d-b369-13de0f4c668f',
  sourceAudio: 'c25db0d6-433f-4d56-9c8e-7975054905a1',
  commit: '18df1ed9-ae2b-4f4a-86c5-36c88da3cc91',
  generation: 'b938c258-d3c6-49a6-9b4a-5c84d0c26019'
};

const key = 'step8-idempotency-key-01';
const createdAt = '2026-09-25T12:00:00.000Z';
const abcText = 'X:1\nT:\nM:4/4\nL:1/8\nQ:1/4=120\nV: Vocal clef=treble name="Vocal Melody" snm="Vocal"\nV: Ins clef=treble name="Ins Melody" snm="Inst."\nK:Dm\nV: Vocal\nD2 F2 A2 G2 |\nV: Ins\nZ |\n';
const abcSha256 = sha256Hex(abcText);

function envelope(overrides = {}) {
  const { settings: settingOverrides = {}, ...other } = overrides;
  return validateCommitEnvelope({
    planRevisionId: ids.revision,
    commitId: ids.commit,
    clientGenerationId: ids.generation,
    idempotencyKey: key,
    createdAt,
    settings: {
      seed: 1234,
      cot: 'full',
      guidance_scale: 1,
      num_inference_steps: 8,
      semantic_min_tokens: 0,
      semantic_max_tokens: 2048,
      unresolvedAsInstrumental: false,
      ...settingOverrides
    },
    ...other
  });
}

function fixture({ lyricsState = 'approved', lyricsText = 'Exact chorus line\nSecond exact line', unresolvedAsInstrumental = false } = {}) {
  const document = {
    schemaVersion: 1,
    notes: 'Dark industrial metal with a slow half-time pocket.',
    sectionDefinitions: [{
      id: ids.chorus,
      name: 'Chorus A',
      kind: 'Chorus',
      status: 'approved',
      lyricsState,
      lyricsText,
      musicalNotes: 'Keep the hook fixed and leave room around the vocal.',
      preserveState: 'hard_lock',
      abc: { state: 'approved', assetId: ids.abc },
      style: 'Industrial nu-metalcore, low-tuned guitar and restrained vocal.'
    }],
    sectionInstances: [
      { id: ids.first, sectionDefinitionId: ids.chorus, order: 1, occurrence: 1, treatment: 'restrained first pass', preserveMelody: true },
      { id: ids.second, sectionDefinitionId: ids.chorus, order: 2, occurrence: 2, treatment: 'heavier final pass', preserveMelody: true }
    ],
    previewDirections: [{
      previewSetId: ids.preview,
      sourcePlanRevisionId: ids.revision,
      sectionDefinitionId: ids.chorus,
      sectionInstanceId: null,
      candidateId: ids.candidate,
      keepTraits: ['groove'],
      changeTraits: ['bass_movement'],
      note: 'Use A’s ending on B’s heavier low end.',
      status: 'direction_only'
    }],
    inspirations: [{ audioRegionId: ids.inspirationRegion, role: 'guitar_tone', mode: 'reference_only' }]
  };
  const plan = {
    songPlanId: ids.plan,
    songId: ids.song,
    currentRevision: { id: ids.revision, revisionNumber: 4, createdAt, origin: 'user_edit', parentRevisionId: null, document }
  };
  const song = { id: ids.song, projectId: ids.project, name: 'Fixture Song' };
  const renderer = { modelId: 'yue2-q4', backend: 'cuda', revision: 'receipt0924', imageDigest: `sha256:${'a'.repeat(64)}`, configured: true };
  const audioWorkbench = {
    assets: [{ id: ids.sourceAudio, sha256: 'b'.repeat(64) }],
    regions: [
      { id: ids.inspirationRegion, label: 'Guitar tone reference', intent: 'inspiration', role: 'guitar_tone', sourceAssetId: ids.sourceAudio, startSample: 0, endSample: 1000, sampleRateHz: 48000 },
      { id: ids.sampleRegion, label: 'Literal sample', intent: 'literal_sample', sourceAssetId: ids.sourceAudio, sectionInstanceId: ids.first, planRevisionId: ids.revision, startSample: 1200, endSample: 2400, sampleRateHz: 48000, flipSets: [] }
    ]
  };
  const commitEnvelope = envelope({ settings: { unresolvedAsInstrumental } });
  return {
    song,
    plan,
    renderer,
    audioWorkbench,
    envelope: commitEnvelope,
    abcAssets: [{ assetId: ids.abc, sha256: abcSha256, text: abcText }],
    previewSets: [{
      id: ids.preview,
      songId: ids.song,
      sourcePlanRevisionId: ids.revision,
      sectionDefinitionId: ids.chorus,
      status: 'applied',
      candidates: [{ id: ids.candidate, slot: 'B', generationId: ids.generation, status: 'succeeded', seed: 1240, mutation: { description: 'Stronger arrival', changes: { drums: 'Physical impact.' } }, requestHash: 'c'.repeat(64), compiledRequestHash: 'd'.repeat(64), submittedRequestSha256: 'e'.repeat(64), submittedAbcSha256: null, audio: { sha256: 'f'.repeat(64) }, receiptAsset: { sha256: 'a'.repeat(64) } }]
    }]
  };
}

function compositionScoreFixture(data, { trackCount = 2 } = {}) {
  const tracks = [
    { id: 'bass', declaration: 'V:bass name="Bass Pulse"', bars: ['C,4 z12', 'G,4 z12'] },
    { id: 'upper', declaration: 'V:upper name="Upper Piano"', bars: ['C4 E4 G4 z4', 'D4 F4 A4 z4'] },
    { id: 'third', declaration: 'V:third name="Third Lane"', bars: ['z16', 'z16'] }
  ].slice(0, trackCount);
  const composition = {
    schemaVersion: 1,
    reviewState: 'draft',
    sourcePlanRevisionId: ids.revision,
    sourceIntegrity: { planRevisionId: ids.revision, canonicalDocumentSha256: 'a'.repeat(64) },
    key: 'C',
    meter: { numerator: 4, denominator: 4, unit: 'quarter-note' },
    barCount: 2,
    durationSeconds: { numerator: 4, denominator: 1 },
    semanticFramesAt25Fps: { numerator: 100, denominator: 1 },
    tempoMap: [{ bar: 1, bpm: 120, unit: 'quarter-note', feltPulse: 'steady quarter note', source: 'fixture' }],
    sections: [
      { sectionInstanceId: ids.first, name: 'Chorus A', firstBar: 1, barCount: 1 },
      { sectionInstanceId: ids.second, name: 'Chorus A return', firstBar: 2, barCount: 1 }
    ],
    motifs: [{ id: 'pulse', name: 'Pulse', lengthBars: 1, role: 'bass', sourceStatus: 'draft_choice', events: [
      { barOffset: 0, start16th: 0, duration16ths: 4, kind: 'note', midi: 36, role: 'bass', articulation: 'short' }
    ], ending: 'leave a rest' }],
    placements: [],
    harmony: [
      { firstBar: 1, barCount: 1, symbol: 'Cm', bassMidi: 36, voicingMidi: [48, 55, 60], role: 'harmony', sourceStatus: 'draft_choice' },
      { firstBar: 2, barCount: 1, symbol: 'G', bassMidi: 43, voicingMidi: [55, 59, 62], role: 'harmony', sourceStatus: 'draft_choice' }
    ],
    roles: [
      { name: 'bass pulse', behavior: 'Low short notes with space between hits.', state: 'composed' },
      { name: 'upper piano', behavior: 'Open sustained upper notes.', state: 'composed' },
      { name: 'harmony', behavior: 'Slow minor-to-dominant motion.', state: 'advisory' }
    ],
    rehearsal: { format: 'abcjs-composition-sketch', abc: '', sha256: sha256Hex(''), sectionTunes: [], transitions: [], barCount: 2, ticksPerBar: 16, label: 'Composition sketch' },
    score: { format: 'service-road-abc-bar-grid-v1', title: 'Fixture composition', headerLines: ['M:4/4', 'L:1/16', 'K:C'], sourceRehearsalSha256: 'b'.repeat(64), tracks, editProvenance: [] },
    rendererExport: { status: 'blocked', dialect: 'YuE2 native', abc: null, adaptedStyle: '', adaptedLyrics: '', frameBudget: {}, limitations: ['Runtime is unqualified.'] },
    provenance: [{ kind: 'fixture', source: 'unit test', observation: 'Synthetic score.', musicalRole: 'test', confidence: 'high', relevance: 'compiler behavior' }]
  };
  composition.rehearsal = deriveCompositionRehearsal(composition, composition.score);
  composition.score.sourceRehearsalSha256 = composition.rehearsal.sha256;
  data.plan.currentRevision.document.composition = composition;
  return composition;
}

function connectedCompositionFixture(data) {
  const source = connectedSongFixture();
  const { definitions, instances } = planSectionsFromDraft(source.document.conversationDraft);
  source.document.sectionDefinitions = definitions;
  source.document.sectionInstances = instances;
  const connectedSong = compileConnectedSong(source.song, {
    draft: source.document.conversationDraft,
    availableIdeas: source.availableIdeas
  });
  const composition = bridgeConnectedSongToComposition({
    document: source.document,
    planRevisionId: ids.revision,
    connectedSong
  });
  const document = structuredClone(source.document);
  document.schemaVersion = 2;
  document.conversationDraft.connectedSong = structuredClone(connectedSong);
  document.composition = composition;
  document.previewDirections = [];
  document.inspirations = [];
  data.plan.currentRevision.document = document;
  data.previewSets = [];
  data.abcAssets = [];
  return composition;
}

function withoutLinkedAbc(data) {
  data.plan.currentRevision.document.sectionDefinitions[0].abc = { state: 'none', assetId: null };
  return data;
}

const rendererConfig = {
  rendererUrl: 'https://renderer.example.invalid',
  rendererRevision: 'receipt0924',
  rendererImageDigest: `sha256:${'a'.repeat(64)}`,
  rendererModelId: 'yue2-q4'
};

function routeRepository(data) {
  let saved = null;
  let savedInput = null;
  let createCount = 0;
  const repository = {
    getSong: async () => data.song,
    getSongPlan: async () => data.plan,
    listPreviewSets: async () => data.previewSets,
    getPreviewSet: async id => data.externalPreviewSet?.id.toLowerCase() === String(id).toLowerCase()
      ? data.externalPreviewSet
      : data.previewSets.find(preview => preview.id.toLowerCase() === String(id).toLowerCase()) || null,
    listAudioWorkbench: async () => data.audioWorkbench,
    getAsset: async () => ({ id: ids.abc, contentType: 'text/x-abc', sha256: abcSha256, blobName: 'unused-by-test' }),
    readAbcAsset: async () => data.abcAssets[0],
    findSongCommitByIdempotencyKey: async requestKey => requestKey === key && saved ? {
      // SQL Server returns uniqueidentifier values in uppercase; exercise the route's canonical UUID comparison.
      id: saved.commit.id.toUpperCase(),
      songId: saved.commit.songId.toUpperCase(),
      generationId: saved.generation.id.toUpperCase(),
      manifestSha256: saved.commit.manifestSha256
    } : null,
    createSongCommit: async input => {
      createCount += 1;
      savedInput = structuredClone(input);
      const generation = { id: input.generationId, status: 'queued', requestHash: input.input.requestHash, submittedRequestHash: input.submittedRequestSha256, submittedAt: createdAt };
      const commit = { id: input.commitId, generationId: input.generationId, songId: input.songId, planId: input.planId, planRevisionId: input.planRevisionId, revisionNumber: 4, manifestSha256: input.manifestSha256, manifest: input.manifest, createdAt };
      saved = { commit, generation, job: { id: 'b2f30429-84f6-4368-a1bf-7c571a4ed6cb', status: 'queued', attemptCount: 0 } };
      return { reused: false, commitId: input.commitId, generationId: input.generationId };
    },
    getSongCommit: async commitId => saved?.commit.id.toLowerCase() === String(commitId).toLowerCase() ? saved : null,
    getTakeEvaluation: async () => null,
    saveTakeEvaluation: async () => null
  };
  return { repository, getCreateCount: () => createCount, getSavedInput: () => savedInput };
}

test('full-song compiler preserves exact lyrics, repeated section identity, ABC, Preview direction, and audio limitations', () => {
  const data = fixture();
  const compiled = compileSongCommit(data);
  const again = compileSongCommit(data);
  assert.equal(compiled.readiness.ready, true, JSON.stringify(compiled.readiness.items));
  assert.equal(compiled.manifestSha256, again.manifestSha256);
  assert.equal(compiled.requestHash.length, 64);
  assert.equal(compiled.manifest.sections.length, 2);
  assert.equal(compiled.manifest.sections[0].sectionDefinitionId, compiled.manifest.sections[1].sectionDefinitionId);
  assert.match(compiled.request.lyrics, /\[Chorus\]\nExact chorus line\nSecond exact line/);
  assert.equal(compiled.request.options.abc, abcText);
  assert.equal(compiled.manifest.submittedAbcSha256, abcSha256);
  assert.ok(compiled.request.options.style.length <= 1000);
  assert.equal(compiled.request.options.style.includes(ids.chorus), false, 'database IDs stay in the manifest, not the renderer instruction text');
  assert.match(compiled.request.options.style, /Shared Chorus A identity, 2 occurrences/);
  assert.equal(compiled.manifest.compilerVersion, 10);
  assert.match(compiled.request.options.style, /1\. Chorus A pass 1\/2/);
  assert.match(compiled.request.options.style, /2\. Chorus A pass 2\/2/);
  assert.match(compiled.request.options.style, /keep groove change bass_movement/);
  assert.match(compiled.request.options.style, /A’s ending on B’s heavier low end/);
  assert.equal(compiled.manifest.previewDirections.length, 2);
  assert.equal(compiled.manifest.inspirations[0].conditioned, false);
  assert.equal(compiled.manifest.sampleReferences[0].conditioned, false);
  assert.match(compiled.request.options.style, /no audio conditioning/);
  assert.equal(compiled.rendererRequest.request.options.abc, abcText);
  assert.equal(compiled.manifest.rendererCapabilities.recurrenceGuarantee.includes('not guaranteed'), true);
  assert.equal(compiled.manifest.rendererCapabilities.applicationLimits.compiledStyleMaxUtf16CodeUnits, 1000);
  assert.equal(compiled.manifest.rendererCapabilities.textBudget.style.limitKind, 'Service Road application policy');
  assert.equal(compiled.manifest.rendererCapabilities.outputBudget.semanticOutputReserveTokens, 2048);
  assert.equal(compiled.manifest.rendererCapabilities.outputBudget.nominalMaxAudioSeconds, 81.92);
  assert.equal(compiled.manifest.rendererCapabilities.rendererEvidence.contextTokens, 24576);
  assert.equal(compiled.readiness.items.some(item => item.label.startsWith('Literal sample') && item.classification === 'LIMITED BY RENDERER'), true);
});

test('persisted Commit manifest canonical bytes reproduce the compiler hash and normalize Dates', () => {
  const data = fixture();
  const sourceDate = new Date('2026-09-25T12:34:56.789Z');
  data.plan.currentRevision.createdAt = sourceDate;
  const compiled = compileSongCommit(data);
  const persistedManifestJson = canonicalManifestJson(compiled.manifest);
  assert.equal(compiled.manifest.planRevisionCreatedAt, '2026-09-25T12:34:56.789Z');
  assert.equal(sha256Hex(Buffer.from(persistedManifestJson, 'utf8')), compiled.manifestSha256);
  assert.equal(persistedManifestJson, canonicalManifestJson(JSON.parse(persistedManifestJson)));
});

test('Commit admission timestamps are distinct from the client manifest timestamp', () => {
  const manifestCreatedAt = '2026-09-25T12:00:00.000Z';
  const admittedAt = new Date('2026-09-25T12:01:23.456Z');
  const times = commitAdmissionTimes(manifestCreatedAt, admittedAt);
  assert.equal(times.manifestCreatedAt.toISOString(), manifestCreatedAt);
  assert.equal(times.commitCreatedAt, admittedAt);
  assert.equal(times.generationSubmittedAt, admittedAt);
  assert.equal(times.jobQueuedAt, admittedAt);
  assert.notEqual(times.commitCreatedAt.toISOString(), manifestCreatedAt);
});

test('open section direction is visible as an open choice without fabricating or blocking approved lyrics', () => {
  const data = fixture();
  data.plan.currentRevision.document.sectionDefinitions[0].status = 'open';
  const compiled = compileSongCommit(data);
  assert.equal(compiled.readiness.ready, true, JSON.stringify(compiled.readiness.items));
  assert.equal(compiled.readiness.items.some(item => item.label === 'Chorus A section direction' && item.classification === 'OPEN BY CHOICE'), true);
  assert.match(compiled.request.options.style, /Direction: Keep the hook fixed and leave room around the vocal\./);
});

test('unresolved lyrics block by default and require explicit instrumental opt-in', () => {
  const blocked = compileSongCommit(fixture({ lyricsState: 'unresolved', lyricsText: null }));
  assert.equal(blocked.readiness.ready, false);
  assert.equal(blocked.readiness.items.some(item => item.classification === 'BLOCKING' && item.label === 'Chorus A lyrics'), true);
  const optedIn = compileSongCommit(fixture({ lyricsState: 'unresolved', lyricsText: null, unresolvedAsInstrumental: true }));
  assert.equal(optedIn.readiness.ready, true, JSON.stringify(optedIn.readiness.items));
  assert.equal(optedIn.manifest.lyricsCompiledForRendering, '[Instrumental]\n\n[Instrumental]');
});

test('preflight and repeated Commit POST persist one generation and reuse the same idempotent result', async () => {
  const data = fixture();
  const { repository, getCreateCount } = routeRepository(data);
  let notifyCount = 0;
  const preflightPath = `/v1/songs/${ids.song}/commits/preflight`;
  const commitPath = `/v1/songs/${ids.song}/commits`;
  const requestEnvelope = {
    planRevisionId: ids.revision,
    commitId: ids.commit,
    clientGenerationId: ids.generation,
    idempotencyKey: key,
    createdAt,
    settings: data.envelope.settings
  };
  const preflight = await dispatchCommitRoute({ method: 'POST', pathname: preflightPath, body: requestEnvelope, idempotencyKey: key }, repository, async () => { notifyCount += 1; }, rendererConfig);
  assert.equal(preflight.status, 200);
  assert.equal(preflight.body.preflight.readiness.ready, true, JSON.stringify(preflight.body.preflight.readiness.items));
  const commitInput = { ...requestEnvelope, manifestSha256: preflight.body.preflight.manifestSha256 };
  const first = await dispatchCommitRoute({ method: 'POST', pathname: commitPath, body: commitInput, idempotencyKey: key }, repository, async () => { notifyCount += 1; }, rendererConfig);
  const second = await dispatchCommitRoute({ method: 'POST', pathname: commitPath, body: commitInput, idempotencyKey: key }, repository, async () => { notifyCount += 1; }, rendererConfig);
  assert.equal(first.status, 202);
  assert.equal(first.body.commit.id, ids.commit);
  assert.equal(first.body.generation.id, ids.generation);
  assert.equal(first.body.commit.manifest.planRevisionId, ids.revision);
  assert.equal(second.status, 200);
  assert.equal(second.body.reused, true);
  assert.equal(second.body.generation.id, ids.generation);
  assert.equal(getCreateCount(), 1);
  assert.equal(notifyCount, 2); // Pending idempotent recovery sends a safe second wake, not a second generation.
});

test('Commit preflight resolves explicit cross-Song Preview provenance and Candidate receipts', async () => {
  const data = fixture();
  const direction = data.plan.currentRevision.document.previewDirections[0];
  const sourceSongId = '46a6b2b7-bc28-566a-a9d3-9522a6b111d9';
  const sourceSectionDefinitionId = '12ede89b-09b7-4fc4-99a3-242344fe2b58';
  const sourcePlanRevisionId = 'c8e16eb0-de91-4cfa-ae30-b9a72fbe8a20';
  Object.assign(direction, { sourceSongId, sourceSectionDefinitionId, sourcePlanRevisionId });
  data.previewSets = [];
  data.externalPreviewSet = {
    ...fixture().previewSets[0],
    songId: sourceSongId,
    sourcePlanRevisionId,
    sectionDefinitionId: sourceSectionDefinitionId
  };
  const { repository } = routeRepository(data);
  const preflight = await dispatchCommitRoute({
    method: 'POST',
    pathname: `/v1/songs/${ids.song}/commits/preflight`,
    body: {
      planRevisionId: data.envelope.planRevisionId,
      commitId: data.envelope.commitId,
      clientGenerationId: data.envelope.clientGenerationId,
      idempotencyKey: data.envelope.idempotencyKey,
      createdAt: data.envelope.createdAt,
      settings: data.envelope.settings
    },
    idempotencyKey: key
  }, repository, undefined, rendererConfig);
  const manifest = preflight.body.preflight.manifest;
  assert.equal(preflight.body.preflight.readiness.ready, true, JSON.stringify(preflight.body.preflight.readiness.items));
  assert.equal(manifest.previewDirections[0].sourceSongId, sourceSongId);
  assert.equal(manifest.previewDirections[0].sourceSectionDefinitionId, sourceSectionDefinitionId);
  assert.equal(manifest.previewDirections[0].sourcePlanRevisionId, sourcePlanRevisionId);
  assert.equal(manifest.previewDirections[0].selectedCandidate.slot, 'B');
  assert.equal(manifest.previewDirections[0].selectedCandidate.mutation.description, 'Stronger arrival');
  assert.equal(manifest.previewDirections[0].selectedCandidate.audioSha256, 'f'.repeat(64));
  assert.equal(manifest.previewDirections[0].selectedCandidate.receiptSha256, 'a'.repeat(64));
});

test('Commit preflight requires the body and header idempotency keys to agree', async () => {
  const data = fixture();
  const { repository } = routeRepository(data);
  const body = {
    planRevisionId: ids.revision,
    commitId: ids.commit,
    clientGenerationId: ids.generation,
    idempotencyKey: key,
    createdAt,
    settings: data.envelope.settings
  };
  await assert.rejects(
    dispatchCommitRoute({ method: 'POST', pathname: `/v1/songs/${ids.song}/commits/preflight`, body, idempotencyKey: 'different-key-0001' }, repository, undefined, rendererConfig),
    error => error instanceof HttpError && error.status === 400 && error.code === 'idempotency_key_mismatch'
  );
});

test('composition projection is an explicit preflight choice and keeps the Plan revision unchanged', () => {
  const data = withoutLinkedAbc(fixture());
  const composition = compositionScoreFixture(data);
  const originalDocument = structuredClone(data.plan.currentRevision.document);
  const compiled = compileSongCommit(data);

  assert.equal(compiled.readiness.ready, false);
  assert.equal(compiled.compositionProjection.status, 'review_required');
  assert.equal(compiled.compositionProjection.includedInRendererRequest, false);
  assert.equal(compiled.request.options.abc, undefined);
  assert.ok(compiled.readiness.items.some(item => item.label === 'Composition projection choice' && item.classification === 'BLOCKING'));
  assert.deepEqual(data.plan.currentRevision.document, originalDocument);
  assert.equal(data.plan.currentRevision.document.composition.rendererExport.status, 'blocked');
  assert.equal(composition.rendererExport.abc, null);
});

test('legacy score projection retains exact export and losses but rejects incompatible native dispatch', () => {
  const data = withoutLinkedAbc(fixture());
  const composition = compositionScoreFixture(data);
  data.envelope = envelope({ settings: { useCompositionProjection: true } });
  const originalDocument = structuredClone(data.plan.currentRevision.document);
  const compiled = compileSongCommit(data);
  const projection = compiled.manifest.compositionProjection;

  assert.equal(compiled.readiness.ready, false, JSON.stringify(compiled.readiness.items));
  assert.equal(compiled.request.options.abc, undefined);
  assert.equal(compiled.manifest.submittedAbcSha256, null);
  assert.equal(projection.includedInRendererRequest, false);
  assert.equal(projection.status, 'blocked');
  assert.equal(projection.planRevisionId, ids.revision);
  assert.equal(projection.sourcePlanRevisionId, ids.revision);
  assert.equal(projection.tracks.length, 2);
  assert.equal(projection.tracks[0].notes, 2);
  assert.equal(projection.tracks[0].rests, 2);
  assert.equal(projection.tracks[1].notes, 6);
  assert.match(projection.textOnly.join(' '), /voice IDs are not mapped/);
  assert.match(projection.textOnly.join(' '), /Section identity, purpose, and direction are already sent/);
  assert.match(projection.manifestOnly.join(' '), /motif labels or recurrence constraint/);
  assert.match(projection.unsupported.join(' '), /voicingMidi/);
  assert.equal(projection.dropped.length, 0);
  assert.ok(compiled.request.options.style.length <= 1000, `projection guidance must fit current policy (${compiled.request.options.style.length})`);
  assert.equal(projection.candidateAbcSha256, sha256Hex(composition.rehearsal.abc));
  assert.match(projection.reason, /blank T:|Vocal and Ins/);
  assert.equal(compileCompositionProjection(composition, ids.revision, { selected: true }).candidateAbc, composition.rehearsal.abc);
  assert.doesNotMatch(compiled.request.options.style, /Sections:|Motifs:/);
  assert.equal(compiled.manifest.composition.rendererExport.status, 'blocked');
  assert.equal(compiled.manifest.composition.sentToRenderer, false);
  assert.deepEqual(data.plan.currentRevision.document, originalDocument);
});

test('new legacy Commit is rejected without saving, waking or changing the exported score', async () => {
  const data = withoutLinkedAbc(fixture());
  const composition = compositionScoreFixture(data);
  data.envelope = envelope({ settings: { useCompositionProjection: true } });
  const originalDocument = structuredClone(data.plan.currentRevision.document);
  const { repository, getCreateCount, getSavedInput } = routeRepository(data);
  let workerNotified = false;
  const body = {
    planRevisionId: ids.revision,
    commitId: ids.commit,
    clientGenerationId: ids.generation,
    idempotencyKey: key,
    createdAt,
    settings: data.envelope.settings
  };
  const preflight = await dispatchCommitRoute({ method: 'POST', pathname: `/v1/songs/${ids.song}/commits/preflight`, body, idempotencyKey: key }, repository, async () => { workerNotified = true; }, rendererConfig);

  assert.equal(preflight.body.preflight.compositionProjection.includedInRendererRequest, false);
  assert.equal(preflight.body.preflight.readiness.ready, false, JSON.stringify(preflight.body.preflight.readiness.items));
  assert.equal(getCreateCount(), 0);
  assert.equal(getSavedInput(), null);
  assert.equal(workerNotified, false);

  await assert.rejects(dispatchCommitRoute({ method: 'POST', pathname: `/v1/songs/${ids.song}/commits`,
    body: { ...body, manifestSha256: preflight.body.preflight.manifestSha256 }, idempotencyKey: key
  }, repository, async () => { workerNotified = true; }, rendererConfig), error => error.code === 'commit_blocked');
  assert.equal(getCreateCount(), 0); assert.equal(getSavedInput(), null); assert.equal(workerNotified, false);
  assert.equal(preflight.body.preflight.compositionProjection.candidateAbcSha256, sha256Hex(composition.rehearsal.abc));
  assert.deepEqual(data.plan.currentRevision.document, originalDocument);
});

test('v2 Commit retains its notation candidate but rejects new incompatible admission', async () => {
  const data = withoutLinkedAbc(fixture());
  const composition = connectedCompositionFixture(data);
  const selectedPartIds = ['guitar', 'picked_guitar'].map(role => composition.parts.find(part => part.role === role).id);
  data.envelope = envelope({ settings: {
    useCompositionProjection: true,
    compositionProjectionPartIds: selectedPartIds,
    semantic_max_tokens: 8192
  } });
  const originalDocument = structuredClone(data.plan.currentRevision.document);
  const expected = compileCompositionProjection(composition, ids.revision, { selected: true, selectedPartIds }).candidateAbc;
  const { repository, getCreateCount, getSavedInput } = routeRepository(data);
  let workerNotified = false;
  const body = {
    planRevisionId: ids.revision,
    commitId: ids.commit,
    clientGenerationId: ids.generation,
    idempotencyKey: key,
    createdAt,
    settings: data.envelope.settings
  };

  const preflight = await dispatchCommitRoute({
    method: 'POST', pathname: `/v1/songs/${ids.song}/commits/preflight`, body, idempotencyKey: key
  }, repository, async () => { workerNotified = true; }, rendererConfig);
  const report = preflight.body.preflight.compositionProjection;
  assert.equal(preflight.body.preflight.readiness.ready, false, JSON.stringify(preflight.body.preflight.readiness.items));
  assert.equal(report.includedInRendererRequest, false);
  assert.equal(report.candidateAbcSha256, sha256Hex(expected));
  assert.equal(getCreateCount(), 0);
  assert.equal(getSavedInput(), null);
  assert.equal(workerNotified, false);

  await assert.rejects(dispatchCommitRoute({ method: 'POST', pathname: `/v1/songs/${ids.song}/commits`,
    body: { ...body, manifestSha256: preflight.body.preflight.manifestSha256 }, idempotencyKey: key
  }, repository, async () => { workerNotified = true; }, rendererConfig), error => error.code === 'commit_blocked');
  assert.equal(getCreateCount(), 0); assert.equal(getSavedInput(), null); assert.equal(workerNotified, false);
  assert.equal(preflight.body.preflight.manifest.compiledRequest.options.abc, undefined);
  assert.equal(preflight.body.preflight.manifest.abcValidation.status, 'blocked');
  assert.deepEqual(data.plan.currentRevision.document, originalDocument);
});

test('composition projection blocks unsupported voice counts, stale rehearsal, and COT off without dropping score lanes', () => {
  const tooManyVoices = withoutLinkedAbc(fixture());
  compositionScoreFixture(tooManyVoices, { trackCount: 3 });
  tooManyVoices.envelope = envelope({ settings: { useCompositionProjection: true } });
  const tooMany = compileSongCommit(tooManyVoices);
  assert.equal(tooMany.compositionProjection.status, 'blocked');
  assert.match(tooMany.compositionProjection.reason, /has 3/);
  assert.equal(tooMany.compositionProjection.tracks.length, 3);
  assert.equal(tooMany.compositionProjection.dropped.length, 0);
  assert.equal(tooMany.request.options.abc, undefined);

  const stale = withoutLinkedAbc(fixture());
  const staleComposition = compositionScoreFixture(stale);
  staleComposition.rehearsal.abc += '% changed after score generation\n';
  stale.envelope = envelope({ settings: { useCompositionProjection: true } });
  const staleCompiled = compileSongCommit(stale);
  assert.equal(staleCompiled.compositionProjection.status, 'blocked');
  assert.match(staleCompiled.compositionProjection.reason, /stale|does not match/i);
  assert.equal(staleCompiled.request.options.abc, undefined);

  const cotOff = withoutLinkedAbc(fixture());
  compositionScoreFixture(cotOff);
  cotOff.envelope = envelope({ settings: { useCompositionProjection: true, cot: 'off' } });
  const cotOffCompiled = compileSongCommit(cotOff);
  assert.equal(cotOffCompiled.compositionProjection.status, 'blocked');
  assert.match(cotOffCompiled.compositionProjection.reason, /COT/);
  assert.equal(cotOffCompiled.request.options.abc, undefined);
});

test('composition projection does not silently merge with existing linked section ABC', () => {
  const data = fixture();
  compositionScoreFixture(data);
  data.envelope = envelope({ settings: { useCompositionProjection: true } });
  const compiled = compileSongCommit(data);
  assert.equal(compiled.readiness.ready, false);
  assert.equal(compiled.compositionProjection.status, 'blocked');
  assert.match(compiled.compositionProjection.reason, /linked section ABC/);
  assert.equal(compiled.request.options.abc, undefined);
});

test('connected event-grid projection requires explicit supported parts and preserves the full Plan', () => {
  const data = withoutLinkedAbc(fixture());
  const composition = connectedCompositionFixture(data);
  const originalDocument = structuredClone(data.plan.currentRevision.document);
  data.envelope = envelope({ settings: { useCompositionProjection: true } });

  const compiled = compileSongCommit(data);

  assert.equal(compiled.compositionProjection.status, 'review_required');
  assert.equal(compiled.compositionProjection.includedInRendererRequest, false);
  assert.match(compiled.compositionProjection.reason, /select|part/i);
  assert.equal(compiled.request.options.abc, undefined);
  assert.deepEqual(data.plan.currentRevision.document, originalDocument);
  assert.equal(data.plan.currentRevision.document.composition.rendererExport.status, 'blocked');
  assert.equal(data.plan.currentRevision.document.composition.rendererExport.abc, null);
  assert.equal(composition.userAccepted, false);
});

test('connected event-grid export retains selected parts while native admission rejects its custom voices', () => {
  const data = withoutLinkedAbc(fixture());
  const composition = connectedCompositionFixture(data);
  const selectedParts = ['guitar', 'picked_guitar'].map(role => composition.parts.find(part => part.role === role));
  assert.equal(selectedParts.every(Boolean), true);
  const selectedPartIds = selectedParts.map(part => part.id);
  const originalDocument = structuredClone(data.plan.currentRevision.document);
  data.envelope = envelope({ settings: { useCompositionProjection: true, compositionProjectionPartIds: selectedPartIds } });

  const compiled = compileSongCommit(data);
  const projection = compiled.manifest.compositionProjection;
  const abc = compileCompositionProjection(composition, ids.revision, { selected: true, selectedPartIds }).candidateAbc;
  assert.equal(compiled.request.options.abc, undefined);

  assert.equal(projection.status, 'blocked', JSON.stringify(compiled.readiness.items));
  assert.equal(projection.includedInRendererRequest, false);
  assert.deepEqual(new Set(projection.selectedParts.map(part => part.partId)), new Set(selectedPartIds));
  assert.equal(projection.selectedParts.length, 2);
  assert.match(abc, /^M:4\/4$/m);
  assert.match(abc, /^Q:1\/4=80$/m);
  assert.match(abc, /\[Q:1\/4=160\]/);
  assert.match(abc, /^K:Em$/m);
  assert.match(abc, /^V:guitar\b/m);
  assert.match(abc, /^V:picked_guitar\b/m);
  assert.doesNotMatch(abc, /^V:drums\b/m);
  assert.doesNotMatch(abc, /^V:harmony\b/m);
  assert.equal(projection.candidateAbcSha256, sha256Hex(abc));
  assert.equal(projection.candidateAbcUtf8Bytes, Buffer.byteLength(abc, 'utf8'));
  assert.match(JSON.stringify(projection.dropped), /drums|harmony/i);
  assert.match(projection.unsupported.join(' '), /guarantee|stem|experimental/i);
  assert.match(projection.reason, /blank T:|Vocal and Ins/);
  assert.equal(compiled.manifest.composition.projectedScoreIncludedInRendererRequest, false);
  assert.equal(compiled.manifest.composition.projectedScoreAbcSha256, null);
  assert.equal(compiled.manifest.composition.sentToRenderer, false, 'the full composition document remains a manifest-only source');
  assert.equal(compiled.manifest.composition.rendererExport.status, 'blocked', 'a commit projection does not qualify the saved exporter');
  assert.deepEqual(data.plan.currentRevision.document, originalDocument);
});

test('commit envelope validates stable projection IDs and does not accept ambiguous lane settings', () => {
  assert.doesNotThrow(() => envelope({ settings: {
    useCompositionProjection: true,
    compositionProjectionPartIds: [ids.project, ids.song]
  } }));
  for (const setting of [
    { useCompositionProjection: true, compositionProjectionPartIds: [ids.project, ids.project] },
    { useCompositionProjection: true, compositionProjectionPartIds: [ids.project, ids.song, ids.plan] },
    { useCompositionProjection: true, compositionProjectionPartIds: ['invalid part id'] },
    { useCompositionProjection: false, compositionProjectionPartIds: [ids.project] }
  ]) {
    assert.throws(() => envelope({ settings: setting }), error => error instanceof HttpError && error.code === 'invalid_commit');
  }
});

test('worker rejects a renderer snapshot mismatch before any renderer readiness call', () => {
  const runtime = { modelId: 'yue2-q4', backend: 'cuda', revision: 'receipt0924', imageDigest: `sha256:${'a'.repeat(64)}` };
  assert.doesNotThrow(() => assertRendererSnapshot({ generation: { rendererConfiguration: { ...runtime } } }, runtime));
  assert.throws(
    () => assertRendererSnapshot({ generation: { rendererConfiguration: { ...runtime, revision: 'other-revision' } } }, runtime),
    /refusing to wake or dispatch the renderer/
  );
  assert.throws(
    () => assertRendererSnapshot({ generation: {} }, runtime),
    /refusing to probe or dispatch the renderer/
  );
});

test('valid native linked ABC is admitted directly; incompatible linked notation is retained and rejected before charging', async () => {
  const valid = fixture(), compiled = compileSongCommit(valid);
  assert.equal(compiled.readiness.ready, true);
  assert.equal(compiled.manifest.abcValidation.status, 'validated');
  assert.equal(compiled.request.options.abc, abcText);
  for (const bad of [abcText.replace('T:\n', 'T:Custom title\n'), abcText.replace('V: Vocal clef', 'V: Guitar clef'), abcText.replace('D2 F2 A2 G2', '[DFA]8')]) {
    const data = fixture(); data.abcAssets = [{ assetId: ids.abc, sha256: sha256Hex(bad), text: bad }];
    const before = structuredClone(data), result = compileSongCommit(data);
    assert.equal(result.readiness.ready, false); assert.equal(result.request.options.abc, undefined);
    assert.equal(result.manifest.abcValidation.abcSha256, sha256Hex(bad));
    assert.equal(result.manifest.abcValidation.status, 'blocked'); assert.deepEqual(data, before);
    const { repository, getCreateCount } = routeRepository(data);
    await assert.rejects(dispatchCommitRoute({ method: 'POST', pathname: `/v1/songs/${ids.song}/commits`,
      body: { planRevisionId: ids.revision, commitId: ids.commit, clientGenerationId: ids.generation, idempotencyKey: key, createdAt, settings: data.envelope.settings, manifestSha256: result.manifestSha256 }, idempotencyKey: key
    }, repository, async () => assert.fail('incompatible linked notation must not wake a renderer'), rendererConfig), error => error.code === 'commit_blocked');
    assert.equal(getCreateCount(), 0);
  }
});
