import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError, sha256Hex, stableUuid } from '../src/domain.mjs';
import {
  compilePreviewCandidates,
  previewApplyBaseMatches,
  previewSectionMatchesSnapshot,
  previewSectionFromDocument,
  previewSectionSnapshot,
  validatePreviewDecision,
  validatePreviewSetInput
} from '../src/preview.mjs';
import { dispatchPreviewRoute } from '../src/preview-api.mjs';
import { aggregatePreviewStatus } from '../src/preview-repository.mjs';
import { appendPreviewDirection } from '../src/preview.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';

const songId = '90b0ca7a-8554-4e17-92ae-92ff2c644577';
const planId = 'dbba1d81-7ff4-4708-b5e5-a28ca66854de';
const revisionId = 'b5ab8c5c-7b0a-45f9-900c-c26234ea8f37';
const definitionId = '387e26d6-90f5-4b43-a628-09e8e2b89bc1';
const instanceId = 'ca9bda82-a713-4765-9fca-a9846cc4f5c0';
const previewSetId = 'c92cfe70-3b04-5279-8a81-76431d55dd48';

function sampleDocument(overrides = {}) {
  return {
    schemaVersion: 1,
    sectionDefinitions: [{
      id: definitionId,
      name: 'Chorus A',
      kind: 'melodic chorus',
      status: 'approved',
      lyricsState: 'approved',
      musicalNotes: 'Keep the hook clear.',
      preserveState: 'soft_lock',
      abc: { state: 'none' },
      lyricsText: 'Blackout under my tongue\nSteel in the back of my teeth',
      style: 'Industrial nu-metalcore.',
      tempoBpm: 96,
      feltPulse: 'heavy half-time'
    }],
    sectionInstances: [{
      id: instanceId,
      sectionDefinitionId: definitionId,
      order: 1,
      occurrence: 1,
      treatment: 'leave room around the hook'
    }],
    notes: '',
    ...overrides
  };
}

function previewBody({ section = definitionId, revision = revisionId, instrumentalOnly = false, abc = false } = {}) {
  return {
    planRevisionId: revision,
    sectionDefinitionId: section,
    sectionInstanceId: instanceId,
    context: {
      lyrics: instrumentalOnly ? '[Instrumental]' : 'Blackout under my tongue\nSteel in the back of my teeth',
      instrumentalOnly,
      style: 'Industrial nu-metalcore.',
      tempoBpm: 96,
      feltPulse: 'heavy half-time',
      settings: {
        cot: abc ? 'melody' : 'off',
        guidance_scale: 1,
        num_inference_steps: 8,
        semantic_min_tokens: 0,
        semantic_max_tokens: 448
      }
    },
    constraints: {
      locked: ['lyrics', ...(abc ? ['melody', 'harmony'] : []), 'tempo', 'section role'],
      allowedToVary: ['guitar treatment', 'drum density']
    },
    candidates: [
      { slot: 'A', seed: 11, mutation: { description: 'Restrained with more negative space.', changes: { 'guitar treatment': 'keep it sparse' } } },
      { slot: 'B', seed: 12, mutation: { description: 'Heavier low end and drum arrival.', changes: { 'drum density': 'stronger arrival' } } },
      { slot: 'C', seed: 13, mutation: { description: 'A wider upper texture.', changes: { 'guitar treatment': 'add upper texture' } } }
    ]
  };
}

function runtimeConfig() {
  return {
    rendererUrl: 'http://127.0.0.1:9999',
    rendererRevision: 'test-revision',
    rendererImageDigest: 'sha256:test',
    rendererModelId: 'yue2-q4',
    storageAccount: 'test-account',
    storageContainer: 'test-container'
  };
}

function sourceFor(document = sampleDocument()) {
  return {
    songId,
    projectId: '77c39c0a-eac5-41c6-b74d-f07aa62398a1',
    planId,
    currentRevision: { id: revisionId, songPlanId: planId, revisionNumber: 2, schemaVersion: 1, document }
  };
}

test('preview compiler preserves exact Plan lyrics/settings and creates intentional A/B/C mutations', () => {
  const input = validatePreviewSetInput(previewBody());
  const selection = previewSectionFromDocument(sampleDocument(), input);
  const compiled = compilePreviewCandidates({
    songId,
    projectId: '77c39c0a-eac5-41c6-b74d-f07aa62398a1',
    previewSetId,
    sourcePlanRevisionId: revisionId,
    input,
    definition: selection.definition,
    instance: selection.instance
  });
  assert.deepEqual(compiled.map(item => item.slot), ['A', 'B', 'C']);
  assert.equal(compiled[0].request.lyrics, 'Blackout under my tongue\nSteel in the back of my teeth');
  assert.deepEqual(compiled.map(item => item.request.options.guidance_scale), [1, 1, 1]);
  assert.deepEqual(compiled.map(item => item.request.options.num_inference_steps), [8, 8, 8]);
  assert.deepEqual(compiled.map(item => item.request.options.semantic_max_tokens), [448, 448, 448]);
  assert.notEqual(compiled[0].request.options.style, compiled[1].request.options.style);
  assert.match(compiled[0].request.options.style, /exact supplied lyrics/);
  assert.equal(compiled[0].submittedSettings.rendererCapabilities.textBudget.style.limitKind, 'Service Road application policy');
  assert.equal(compiled[0].submittedSettings.rendererCapabilities.outputBudget.semanticOutputReserveTokens, 448);
  assert.equal(compiled[0].submittedSettings.rendererCapabilities.outputBudget.nominalMaxAudioSeconds, 17.92);
  assert.equal(compiled[0].submittedSettings.rendererCapabilities.requirements.find(item => item.id === 'section-directions-and-locks').classification, 'advisory');
  assert.equal(compiled[0].submittedSettings.rendererCapabilities.requirements.find(item => item.id === 'source-audio-conditioning').classification, 'unsupported');
  assert.deepEqual(compiled.map(item => item.generationId), ['A', 'B', 'C'].map(slot => stableUuid(`${previewSetId}:generation:${slot}`)));
  assert.equal(compiled[1].submittedSettings.preview.sectionDefinitionId, definitionId);
});

test('ABC is sourced from the Plan revision and its exact text/hash are shared across candidates', () => {
  const input = validatePreviewSetInput(previewBody({ abc: true }));
  const selection = previewSectionFromDocument(sampleDocument(), input);
  const abcText = 'X:1\nT:Hook\nM:4/4\nL:1/8\nK:Em\nE2 G2 B2 A2|';
  const abc = { source: 'plan_asset', assetId: '9eff2c09-5e07-4812-a23c-f943f39d9a12', sha256: sha256Hex(abcText), text: abcText };
  const compiled = compilePreviewCandidates({ songId, projectId: '77c39c0a-eac5-41c6-b74d-f07aa62398a1', previewSetId, sourcePlanRevisionId: revisionId, input, definition: selection.definition, instance: selection.instance, abc });
  assert.deepEqual(compiled.map(item => item.request.options.abc), [abcText, abcText, abcText]);
  assert.deepEqual(compiled.map(item => item.submittedAbcSha256), [sha256Hex(abcText), sha256Hex(abcText), sha256Hex(abcText)]);
  assert.deepEqual(compiled.map(item => item.request.options.cot), ['melody', 'melody', 'melody']);
  assert.equal(compiled[0].submittedSettings.rendererCapabilities.textBudget.abc.genericRequestByteLimit, null);
  assert.equal(compiled[0].submittedSettings.rendererCapabilities.outputBudget.estimatedAbcPlannerReserveTokens, 0);
  assert.equal(compiled[0].submittedSettings.rendererCapabilities.requirements.find(item => item.id === 'abc').classification, 'conditioned');
});

test('explicit Instrumental only persists and submits the marker without permitting a known lyric bypass', () => {
  const doc = sampleDocument({
    sectionDefinitions: [{ ...sampleDocument().sectionDefinitions[0], lyricsState: 'intentionally_instrumental', lyricsText: undefined }]
  });
  delete doc.sectionDefinitions[0].lyricsText;
  const input = validatePreviewSetInput(previewBody({ instrumentalOnly: true }));
  const selection = previewSectionFromDocument(doc, input);
  const compiled = compilePreviewCandidates({ songId, projectId: '77c39c0a-eac5-41c6-b74d-f07aa62398a1', previewSetId, sourcePlanRevisionId: revisionId, input, definition: selection.definition, instance: selection.instance });
  assert.deepEqual(compiled.map(item => item.request.lyrics), ['[Instrumental]', '[Instrumental]', '[Instrumental]']);
  assert.match(compiled[0].request.options.style, /no human vocal, speech, or humming/);

  const knownLyrics = validatePreviewSetInput(previewBody({ instrumentalOnly: true }));
  assert.throws(() => previewSectionFromDocument(sampleDocument(), knownLyrics), error => error instanceof HttpError && error.code === 'preview_context_mismatch');
  assert.throws(() => previewSectionFromDocument(sampleDocument({ sectionDefinitions: [{ ...sampleDocument().sectionDefinitions[0], lyricsState: 'approved' }] }), input), error => error instanceof HttpError && error.code === 'preview_context_mismatch');
});

test('preview validation rejects missing lyrics locks, lyrical mutations, seed-only variants, and inline ABC', () => {
  const body = previewBody();
  body.constraints.locked = ['melody'];
  assert.throws(() => validatePreviewSetInput(body), error => error instanceof HttpError && error.code === 'invalid_preview');

  const lyricMutation = previewBody();
  lyricMutation.constraints.allowedToVary.push('lyrics');
  assert.throws(() => validatePreviewSetInput(lyricMutation), error => error instanceof HttpError && /lyric rewriting/.test(error.message));

  const seedOnly = previewBody();
  seedOnly.candidates[1].mutation = structuredClone(seedOnly.candidates[0].mutation);
  assert.throws(() => validatePreviewSetInput(seedOnly), error => error instanceof HttpError && /distinct treatment mutations/.test(error.message));

  const inlineAbc = previewBody();
  inlineAbc.context.abc = 'X:1';
  assert.throws(() => validatePreviewSetInput(inlineAbc), error => error instanceof HttpError && /unknown field/.test(error.message));
});

test('nonexistent section IDs fail locally before any Preview rows or jobs are requested', () => {
  const input = validatePreviewSetInput(previewBody({ section: '88c39c0a-eac5-41c6-b74d-f07aa62398a1' }));
  assert.throws(() => previewSectionFromDocument(sampleDocument(), input), error => error instanceof HttpError && error.code === 'preview_section_not_found');
});

test('stale revision during create returns current revision; same-key retry recovers a committed set first', async () => {
  const body = previewBody();
  let createInput;
  const repo = {
    async findPreviewSetByIdempotencyKey() { return null; },
    async getPreviewSource() { return sourceFor(); },
    async createPreviewSet(input) { createInput = input; return { stale: true, currentRevision: { id: '295f266f-9921-4dd6-a294-9d5d49b65fd5' } }; }
  };
  await assert.rejects(
    dispatchPreviewRoute({ method: 'POST', pathname: `/v1/songs/${songId}/preview-sets`, body, idempotencyKey: 'stale-preview-key-1' }, repo, async () => {}, runtimeConfig()),
    error => error instanceof HttpError && error.status === 409 && error.code === 'stale_plan_revision'
  );
  assert.equal(createInput.candidates.length, 3);

  let loaded = 0;
  let sourceReads = 0;
  let lookupHash = null;
  const retryRepo = {
    async findPreviewSetByIdempotencyKey(key, hash) {
      assert.equal(key, 'stale-preview-key-2');
      lookupHash = hash;
      return { previewSetId, conflict: false };
    },
    async getPreviewSource() { sourceReads += 1; throw new Error('idempotent recovery must precede Plan lookup'); },
    async createPreviewSet() { throw new Error('idempotent recovery must precede create'); },
    async getPreviewSet(id) { loaded += 1; return { id, status: 'partial', candidates: [{ slot: 'A', status: 'succeeded' }, { slot: 'B', status: 'running' }, { slot: 'C', status: 'queued' }] }; }
  };
  const retry = await dispatchPreviewRoute({ method: 'POST', pathname: `/v1/songs/${songId}/preview-sets`, body, idempotencyKey: 'stale-preview-key-2' }, retryRepo, async () => {}, runtimeConfig());
  assert.equal(retry.status, 200);
  assert.equal(retry.body.reused, true);
  assert.equal(loaded, 1);
  assert.equal(sourceReads, 0);
  assert.equal(lookupHash.length, 64);

  const conflictRepo = {
    async findPreviewSetByIdempotencyKey(key, hash) {
      assert.equal(key, 'stale-preview-key-2');
      assert.notEqual(hash, lookupHash);
      return { previewSetId, conflict: true };
    },
    async getPreviewSource() { throw new Error('different payload must fail before Plan lookup'); }
  };
  const changedBody = structuredClone(body);
  changedBody.context.style = 'A different exact style snapshot.';
  await assert.rejects(
    dispatchPreviewRoute({ method: 'POST', pathname: `/v1/songs/${songId}/preview-sets`, body: changedBody, idempotencyKey: 'stale-preview-key-2' }, conflictRepo, async () => {}, runtimeConfig()),
    error => error instanceof HttpError && error.status === 409 && error.code === 'preview_idempotency_conflict'
  );
});

test('a stable song/section identity with changed lyrics, style, tempo or occurrence treatment blocks Apply', () => {
  const doc = sampleDocument();
  const input = validatePreviewSetInput(previewBody());
  const selected = previewSectionFromDocument(doc, input);
  const originalSnapshot = previewSectionSnapshot(selected.definition, selected.instance);
  for (const mutate of [
    changed => { changed.sectionDefinitions[0].lyricsText += '\nI keep dragging the daylight'; },
    changed => { changed.sectionDefinitions[0].style = 'A different sound.'; },
    changed => { changed.sectionDefinitions[0].tempoBpm = 97; },
    changed => { changed.sectionInstances[0].treatment = 'Move the hook earlier.'; }
  ]) {
    const changed = sampleDocument();
    mutate(changed);
    const changedDocument = validateSongPlanDocument(changed);
    const changedDefinition = changedDocument.sectionDefinitions.find(item => item.id === definitionId);
    const changedInstance = changedDocument.sectionInstances.find(item => item.id === instanceId);
    assert.equal(previewSectionMatchesSnapshot(changedDefinition, changedInstance, originalSnapshot), false);
  }
  assert.equal(previewSectionMatchesSnapshot(selected.definition, selected.instance, originalSnapshot), true);
});

test('Apply requires both the Preview source revision and submitted base revision to be current', () => {
  const currentRevisionId = '295f266f-9921-4dd6-a294-9d5d49b65fd5';
  assert.equal(previewApplyBaseMatches({
    sourcePlanRevisionId: currentRevisionId,
    baseRevisionId: currentRevisionId.toUpperCase(),
    currentRevisionId
  }), true);
  assert.equal(previewApplyBaseMatches({
    sourcePlanRevisionId: revisionId,
    baseRevisionId: currentRevisionId,
    currentRevisionId
  }), false);
  assert.equal(previewApplyBaseMatches({
    sourcePlanRevisionId: currentRevisionId,
    baseRevisionId: revisionId,
    currentRevisionId
  }), false);
});

test('partial/failing candidates remain durable and the set status is derived from generation results', () => {
  const set = {
    id: previewSetId,
    status: 'partial_failed',
    candidates: [
      { slot: 'A', status: 'succeeded', audio: { contentUrl: '/control/v1/assets/a/content' } },
      { slot: 'B', status: 'failed', failure: { code: 'worker_error' } },
      { slot: 'C', status: 'succeeded', audio: { contentUrl: '/control/v1/assets/c/content' } }
    ]
  };
  assert.equal(aggregatePreviewStatus(set.candidates), 'partial_failed');
  assert.equal(aggregatePreviewStatus([{ status: 'succeeded' }, { status: 'succeeded' }, { status: 'succeeded' }]), 'ready');
  assert.equal(aggregatePreviewStatus([{ status: 'succeeded' }, { status: 'outcome_unknown' }, { status: 'failed' }]), 'partial_outcome_unknown');
  assert.equal(aggregatePreviewStatus([{ status: 'outcome_unknown' }, { status: 'failed' }, { status: 'outcome_unknown' }]), 'outcome_unknown');
  let reads = 0;
  const repo = { async getPreviewSet(id) { reads += 1; assert.equal(id, previewSetId); return set; } };
  return dispatchPreviewRoute({ method: 'GET', pathname: `/v1/preview-sets/${previewSetId}` }, repo)
    .then(response => {
      assert.equal(response.body.previewSet, set);
      assert.equal(response.body.previewSet.candidates[1].failure.code, 'worker_error');
      assert.equal(reads, 1);
    });
});

test('decision and PlanRevision mutation persist exact direction without promoting ABC', () => {
  const decision = validatePreviewDecision({ closestCandidateId: previewSetId, keepTraits: ['groove', 'drums'], changeTraits: ['texture'], note: 'Keep the pocket.' });
  const doc = sampleDocument();
  const next = appendPreviewDirection(doc, {
    previewSetId,
    sourcePlanRevisionId: revisionId,
    sectionDefinitionId: definitionId,
    sectionInstanceId: instanceId,
    candidateId: decision.closestCandidateId,
    decision
  });
  assert.equal(next.previewDirections[0].status, 'direction_only');
  assert.deepEqual(next.previewDirections[0].keepTraits, ['groove', 'drums']);
  assert.equal(next.sectionDefinitions[0].abc.state, 'none');
  assert.deepEqual(validateSongPlanDocument(next), next);
  assert.throws(() => validatePreviewDecision({ closestCandidateId: null, keepTraits: ['texture'], changeTraits: ['texture'] }), /cannot be both kept and changed/);
});

test('persisted preview is kicked before fallible readback and queued/partial recovery wakes again',async()=>{
  let committed=false,reads=0,kicks=0;
  const repo={
    findPreviewSetByIdempotencyKey:async()=>committed?{previewSetId}:null,
    getPreviewSource:async()=>sourceFor(),createPreviewSet:async()=>{committed=true;return{previewSetId,reused:false};},
    getPreviewSet:async()=>{if(++reads===1)throw Error('readback unavailable');return{id:previewSetId,status:'partial',candidates:[{status:'queued'}]};}
  };
  const input={method:'POST',pathname:'/v1/songs/'+songId+'/preview-sets',body:previewBody(),idempotencyKey:'wake-regression-preview'};
  const notify=async()=>{kicks++;return{state:'pending',pending:true};};
  await assert.rejects(dispatchPreviewRoute(input,repo,notify,runtimeConfig()),/readback unavailable/);assert.equal(kicks,1);
  assert.equal((await dispatchPreviewRoute(input,repo,notify,runtimeConfig())).status,200);assert.equal(kicks,2);
  await dispatchPreviewRoute({method:'GET',pathname:'/v1/preview-sets/'+previewSetId},repo,notify,runtimeConfig());assert.equal(kicks,3);
  await dispatchPreviewRoute({method:'GET',pathname:'/v1/preview-sets/'+previewSetId},repo,notify,{...runtimeConfig(),providerDispatchEnabled:false});assert.equal(kicks,3);
});
