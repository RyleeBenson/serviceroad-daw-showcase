import test from 'node:test';
import assert from 'node:assert/strict';
import { rationalFixture } from './fixtures/rational-commit-fixture.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { compileCompositionProjection } from '../src/composition-projection.mjs';
import { renderRationalCompositionAbc } from '../src/composition-rational-abc.mjs';
import { compileSongCommit, validateCommitEnvelope } from '../src/commit.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
const id = '295f266f-9921-4dd6-a294-9d5d49b65fd5';
function input() {
  const data = rationalFixture(); data.planRevisionId = id;
  for (const unit of data.units) unit.planRevisionId = id;
  return data;
}
function compile(data = input(), settings = {}, currentMusicalPlan = null) {
  const composition = assembleCompositionV3(data);
  const envelope = validateCommitEnvelope({ planRevisionId: id, commitId: id, clientGenerationId: id, idempotencyKey: 'rational-commit-test', createdAt: '2026-10-01T00:00:00Z', settings: { seed: 1, cot: 'full', guidance_scale: 1, num_inference_steps: 8, semantic_min_tokens: 0, semantic_max_tokens: 2048, unresolvedAsInstrumental: false, useCompositionProjection: true, compositionProjectionPartIds: ['vocal'], ...settings } });
  return compileSongCommit({ song: { id, projectId: id }, plan: { songPlanId: id, currentRevision: { id, revisionNumber: 1, createdAt: '2026-10-01T00:00:00Z', document: { ...data.planDocument, ...(currentMusicalPlan?{musicalPlan:currentMusicalPlan}:{}), composition } } }, envelope, renderer: { configured: true, modelId: 'yue2-q4', backend: 'cuda', revision: 'receipt0924', imageDigest: `sha256:${'a'.repeat(64)}` } });
}
function rehash(data) { data.planSha256 = sha256Hex(stableJson(data.planDocument)); for (const unit of data.units) unit.planSha256 = data.planSha256; }
test('v3 reaches ready Commit using authoritative occurrences and exact lyric source slices, without mutating canonical polyphony', () => {
  const data = input(); const before = stableJson(data); const result = compile(data);
  assert.equal(result.readiness.ready, true, JSON.stringify(result.readiness.items));
  assert.equal(stableJson(data), before);
  assert.equal(result.manifest.sections.length, 2);
  assert.equal(result.manifest.sections[0].exactLyrics, 'Hold the light');
  assert.equal(result.manifest.sections[0].lyricPlacements[0].referenceId, 'lyrics-main');
  assert.equal(result.manifest.composition.schemaVersion, 3);
  assert.deepEqual(result.manifest.composition.durationSeconds, { n: 4, d: 1 });
  assert.equal(result.manifest.rendererCapabilities.outputBudget.targetDurationSeconds, 4);
  assert.equal(result.manifest.composition.projectedScoreAbcSha256, sha256Hex(result.request.options.abc));
  assert.ok(result.compositionProjection.dropped.some(s => /guitar/.test(s)));
  assert.ok(result.compositionProjection.eventLineage.some(s => s.padding && s.sourceEventId === null));
  assert.equal(result.manifestSha256, compile(data).manifestSha256);
});
test('206 second rational score blocks default 2048 frames; explicit 5150 allowance is evaluated without claiming completion', () => {
  const data = input();
  const beats = { n: 412, d: 1 };
  data.planDocument.musicalPlan.occurrences = [{ id: 'verse-a', name: 'Verse', startBeat: { n: 0, d: 1 }, durationBeats: beats, requiredPartIds: ['vocal'], harmonicIntent: '', recurringIdeaIds: [], transitionIntent: '' }];
  data.planDocument.musicalPlan.tempoMap = [{ atBeat: { n: 0, d: 1 }, bpm: 120 }];
  data.planDocument.musicalPlan.meterMap = [{ atBeat: { n: 0, d: 1 }, numerator: 4, denominator: 4 }];
  data.planDocument.musicalPlan.ending = { occurrenceId: 'verse-a', intent: 'Stop.' };
  data.planDocument.musicalPlan.durationSeconds = 206;
  data.planDocument.musicalPlan.parts = data.planDocument.musicalPlan.parts.filter(p => p.id === 'vocal');
  const a = data.units[0]; data.units = [a]; a.voices = a.voices.filter(v => v.partId === 'vocal');
  a.events = a.events.filter(e => e.partId === 'vocal'); a.events[0].id = 'verse-a:entry'; a.events[1].durationBeats = { n: 411, d: 1 };
  a.harmony = []; a.motifs = []; a.grooveMap = []; delete a.transition;
  a.ending = { intent: 'Stop.', eventIds: [a.events[1].id] }; rehash(data);
  const result = compile(data);
  assert.equal(result.readiness.ready, false);
  assert.equal(result.manifest.rendererCapabilities.outputBudget.targetDurationSeconds, 206);
  assert.equal(result.manifest.rendererCapabilities.outputBudget.requiredSemanticTokensForTarget, 5150);
  assert.ok(result.readiness.items.some(i => i.classification === 'BLOCKING' && /duration exceeds/.test(i.label)));
  const explicit = compile(data, { semantic_max_tokens: 5150 });
  assert.equal(explicit.manifest.rendererCapabilities.outputBudget.nominalAllowanceCoversTarget, true);
  assert.ok(!explicit.readiness.items.some(i => /duration exceeds/.test(i.label)));
});
test('rational ABC preserves thirds, meter/tempo changes, split ties, authored ties, padding and deterministic hashes', () => {
  const composition = assembleCompositionV3(input());
  // Keep full valid fixture for projection gate; the pure renderer is also tested with a synthetic timeline.
  const projection = compileCompositionProjection(composition, id, { selected: true, selectedPartIds: ['vocal'] });
  assert.match(projection.candidateAbc, /\nM:3\/4\n/); assert.doesNotMatch(projection.candidateAbc, /\[Q:/);
  assert.deepEqual(projection.report.nativeCompatibility.tempo.omittedChanges, [{ atBeat: { n: 4, d: 1 }, bpm: 90 }]);
  const score = structuredClone(composition);
  score.events = [
    { id: 'a', voiceId: 'v', occurrenceId: 'verse-a', partId: 'vocal', kind: 'note', midi: 60, startBeat: { n: 0, d: 1 }, durationBeats: { n: 1, d: 3 } },
    { id: 'b', voiceId: 'v', occurrenceId: 'verse-a', partId: 'vocal', kind: 'note', midi: 62, startBeat: { n: 1, d: 3 }, durationBeats: { n: 14, d: 3 }, tieGroupId: 't' },
    { id: 'c', voiceId: 'v', occurrenceId: 'refrain-b', partId: 'vocal', kind: 'note', midi: 62, startBeat: { n: 5, d: 1 }, durationBeats: { n: 1, d: 1 }, tieGroupId: 't' }
  ];
  const result = renderRationalCompositionAbc(score, ['vocal']);
  assert.match(result.text, /=C1\/3/); assert.match(result.text, /=D11\/3-/); assert.match(result.text, /=D1-/); assert.match(result.text, /z1/);
  assert.deepEqual(result, renderRationalCompositionAbc(score, ['vocal']));
});
test('selected rich chords, stale IDs, COT off, and linked ABC conflicts fail honestly', () => {
  const composition = assembleCompositionV3(input());
  assert.match(compileCompositionProjection(composition, id, { selected: true, selectedPartIds: ['guitar'] }).report.reason, /chords are never flattened/);
  assert.equal(compileCompositionProjection(composition, id, { selected: true, selectedPartIds: ['Vocal'] }).report.status, 'blocked');
  assert.equal(compile(undefined, { cot: 'off' }).readiness.ready, false);
  const data = input(); data.planDocument.sectionDefinitions = [{ id, abc: { assetId: id, state: 'approved' } }]; rehash(data);
  assert.ok(compile(data).readiness.items.some(i => /linked ABC conflict/.test(i.label)));
});
test('v3 preflight and admission bind one queued Generation and retain provenance on result retrieval', async () => {
  const { dispatchCommitRoute } = await import('../src/commit-api.mjs');
  const data = input(); const composition = assembleCompositionV3(data);
  const body = { planRevisionId: id, commitId: id, clientGenerationId: id, idempotencyKey: 'rational-commit-test', createdAt: '2026-10-01T00:00:00Z', settings: compile(data).manifest.settings };
  const runtime = { rendererUrl: 'https://renderer.example.invalid', rendererRevision: 'receipt0924', rendererImageDigest: `sha256:${'a'.repeat(64)}`, rendererModelId: 'yue2-q4' };
  let saved; let admissions = 0; let notifications = 0;
  const repository = {
    getSong: async () => ({ id, projectId: id }),
    getSongPlan: async () => ({ songPlanId: id, currentRevision: { id, revisionNumber: 1, document: { ...data.planDocument, composition } } }),
    findSongCommitByIdempotencyKey: async () => saved?.commit || null,
    createSongCommit: async request => {
      admissions++;
      saved = { commit: { id, songId: id, generationId: id, manifest: request.manifest, manifestSha256: request.manifestSha256 }, generation: { id, status: 'queued' }, job: { status: 'queued' } };
      assert.equal(request.submittedAbcSha256, request.manifest.composition.projectedScoreAbcSha256);
      assert.equal(request.input.request.options.abc, request.manifest.compiledRequest.options.abc);
      return { reused: false };
    },
    getSongCommit: async () => saved,
    getSongCommitResult: async () => ({ commit: saved.commit, result: { takes: [{ id, audio: { durationMs: 3000 } }], rendererOutcome: { audioReturned: true, musicalCompletion: 'unavailable' } } })
  };
  const invoke = (pathname, requestBody = body, method = 'POST') => dispatchCommitRoute({ method, pathname, body: requestBody, idempotencyKey: body.idempotencyKey }, repository, async () => { notifications++; }, runtime);
  const preflight = await invoke(`/v1/songs/${id}/commits/preflight`);
  assert.equal(preflight.body.preflight.readiness.ready, true);
  const submitted = { ...body, manifestSha256: preflight.body.preflight.manifestSha256 };
  assert.equal((await invoke(`/v1/songs/${id}/commits`, submitted)).status, 202);
  assert.equal((await invoke(`/v1/songs/${id}/commits`, submitted)).body.reused, true);
  assert.equal(admissions, 1); assert.equal(notifications, 2); // Pending idempotent recovery re-kicks without another admission.
  saved.generation.status = 'succeeded';
  const result = await invoke(`/v1/commits/${id}/result`, undefined, 'GET');
  assert.equal(result.body.commit.manifest.composition.schemaVersion, 3);
  assert.equal(result.body.result.rendererOutcome.musicalCompletion, 'unavailable');
});
test('exact lyric slices preserve whitespace and unplaced vocals require explicit instrumental opt-in', () => {
  const data = input(); const reference = data.planDocument.musicalPlan.lyrics[0];
  reference.text = '  Hold the light  '; reference.sha256 = sha256Hex(reference.text); reference.placements[0].textEnd = reference.text.length; rehash(data);
  const result = compile(data);
  assert.equal(result.manifest.sections[0].exactLyrics, reference.text);
  assert.ok(result.request.lyrics.includes(reference.text));
  data.planDocument.musicalPlan.lyrics = []; rehash(data);
  assert.equal(compile(data).readiness.ready, false);
  assert.equal(compile(data, { unresolvedAsInstrumental: true }).readiness.ready, true);
});
test('concurrent lyric references are blocked instead of silently choosing a vocal line', () => {
  const data = input();
  data.planDocument.musicalPlan.lyrics[0].placements.push(structuredClone(data.planDocument.musicalPlan.lyrics[0].placements[0]));
  rehash(data);
  const result = compile(data);
  assert.equal(result.readiness.ready, false);
  assert.ok(result.readiness.items.some(item => item.classification === 'BLOCKING' && /lyric ordering/.test(item.label)));
});
test('qualification never flattens overlapping voices or rounds decimal BPM', () => {
  const score = assembleCompositionV3(input());
  const event = score.events.find(e => e.partId === 'vocal' && e.kind === 'note');
  score.events.push({ ...event, id: 'overlap', voiceId: 'other-voice' });
  assert.throws(() => renderRationalCompositionAbc(score, ['vocal']), /polyphony/);
  score.events.pop(); score.tempoMap[0].bpm = 120.5;
  assert.throws(() => renderRationalCompositionAbc(score, ['vocal']), /decimal tempo.*without rounding/);
});

test('shared identity-only updates survive Commit while effective music and renderer limitations stay authoritative',async()=>{
 const {linkSharedSection}=await import('../src/musical-plan-sections.mjs');
 const data=input(),original=stableJson(data),first=data.planDocument.musicalPlan.occurrences[0];
 let plan={...structuredClone(data.planDocument.musicalPlan),sectionDefinitions:[{id:'shared-low-cell',name:'Returning low cell',harmonicIntent:first.harmonicIntent,requiredPartIds:first.requiredPartIds,recurringIdeaIds:first.recurringIdeaIds}]};
 plan=linkSharedSection(plan,'verse-a','shared-low-cell');plan=linkSharedSection(plan,'refrain-b','shared-low-cell');
 const result=compile(data,{},plan);
 assert.equal(result.readiness.ready,true,JSON.stringify(result.readiness.items));
 assert.deepEqual(result.manifest.sections.map(item=>[item.sectionDefinitionId,item.occurrence]),[['shared-low-cell',1],['shared-low-cell',2]]);
 assert.deepEqual(result.manifest.sections[1].sectionOverrides,['harmonicIntent']);
 assert.deepEqual(result.manifest.planSnapshot.musicalPlan,plan);
 assert.equal(result.manifest.composition.compositionSha256,compile(data).manifest.composition.compositionSha256);
 assert.deepEqual(result.request,compile(data).request,'identity links do not rewrite the renderer music');
 assert.equal(stableJson(data),original);
 const changed=structuredClone(plan);changed.occurrences[1].harmonicIntent='A different harmonic destination.';
 assert.ok(compile(data,{},changed).readiness.items.some(item=>item.label==='Rational Plan source'&&item.classification==='BLOCKING'));
});

test('YuE2 cannot silently ignore pinned instrument performers',()=>{
 const data=input();data.planDocument.performance={schemaVersion:1,sampleRateHz:48000,partBindings:[{partId:'guitar',profileId:'fixture',profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineId:'fixture',engineVersion:'1',parameters:{}}]};rehash(data);
 const before=stableJson(data),result=compile(data);
 assert.equal(result.readiness.ready,false);
 assert.ok(result.readiness.items.some(item=>item.label==='Bound instrument performance'&&item.classification==='BLOCKING'));
 assert.equal(stableJson(data),before);
});
