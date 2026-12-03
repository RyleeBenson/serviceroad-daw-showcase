import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../src/domain.mjs';
import { dispatchSongPlanRoute } from '../src/song-plan-api.mjs';
import { validateSongPlanAssetsInTransaction, validateSongPlanContextReferencesInTransaction } from '../src/song-plan-repository.mjs';
import { blankSongPlan, validatePlanRevisionInput, validateSongPlanDocument } from '../src/song-plan.mjs';
import { loadMigrations, runMigrations, splitSqlBatches } from '../src/migrate.mjs';
import { buildSongRootDependencies, validateSongRootDependencies } from '../src/song-root-dependencies.mjs';

const songId = '90b0ca7a-8554-4e17-92ae-92ff2c644577';
const planId = 'dbba1d81-7ff4-4708-b5e5-a28ca66854de';
const firstRevisionId = 'b5ab8c5c-7b0a-45f9-900c-c26234ea8f37';
const nextRevisionId = '295f266f-9921-4dd6-a294-9d5d49b65fd5';
const previewSetId = '3be367cf-349e-42d7-9707-82ddbb66d49e';
const previewCandidateId = '8f9e4920-3b73-4e66-b8c9-5719c63883de';
const audioRegionId = '071e5046-b8ab-44d5-b0c3-4a3af79583b5';
const arrangementId = '2283c879-a2e3-4ae4-ac18-5fed9d8a77d3';
const arrangementTrackId = '865b2be0-5226-4b03-86e0-2576284331a1';
const arrangementClipId = '7eb171cc-d77e-4b04-a053-cf2101b80b6e';
const arrangementAssetId = 'd303c8bb-6f7b-4d53-95e3-da69ad57d9e2';
const arrangementTakeId = '561b3ce4-ea43-4ec2-8b78-6496679bec93';
const arrangementCompositionRevisionId = '856e0b4d-282d-4e04-98b4-2d86e3f07188';

function sampleDocument() {
  const definitionId = '387e26d6-90f5-4b43-a628-09e8e2b89bc1';
  return {
    schemaVersion: 1,
    sectionDefinitions: [{
      id: definitionId,
      name: 'Chorus A',
      kind: 'crushed-glass refrain',
      status: 'approved',
      lyricsState: 'intentionally_instrumental',
      musicalNotes: 'Let the seventh resolve late.',
      preserveState: 'soft_lock',
      abc: { state: 'reference', assetId: '9eff2c09-5e07-4812-a23c-f943f39d9a12' }
    }],
    sectionInstances: [
      { id: 'ca9bda82-a713-4765-9fca-a9846cc4f5c0', sectionDefinitionId: definitionId, order: 1, occurrence: 1, treatment: 'held back' },
      { id: '749c04e3-04d2-495b-8500-3cdfcb72152d', sectionDefinitionId: definitionId, order: 2, occurrence: 2, treatment: 'double vocal, same identity' }
    ],
    notes: 'Keep the original half-time pocket.'
  };
}

function arrangementDocument() {
  const document = sampleDocument();
  document.arrangement = {
    schemaVersion: 1,
    id: arrangementId,
    renderSampleRateHz: 48000,
    grid: {
      sourceCompositionRevisionId: null,
      ticksPerQuarter: 960,
      tempoMap: [{ tick: 0, bpm: 100 }],
      meterMap: [{ tick: 0, numerator: 4, denominator: 4 }],
      alignmentState: 'planned'
    },
    tracks: [{ id: arrangementTrackId, name: 'Main Take', kind: 'native_track', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] }],
    clips: [{
      id: arrangementClipId,
      trackId: arrangementTrackId,
      source: { assetId: arrangementAssetId, sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample: 0, endSample: 48000, takeId: arrangementTakeId },
      timelineStartFrame: 0,
      sectionInstanceId: document.sectionInstances[0].id,
      musicalAnchor: { tick: 0, basis: 'planned' },
      playbackRate: 1,
      muted: false,
      gainDb: 0,
      pan: 0,
      fadeInFrames: 0,
      fadeOutFrames: 0,
      locks: []
    }]
  };
  return document;
}

function errorStatus(promise, status, code) {
  return assert.rejects(promise, error => error instanceof HttpError && error.status === status && error.code === code);
}

test('Song Plan validator accepts bounded custom terminology and intentional instrumentals', () => {
  const document = sampleDocument();
  assert.deepEqual(validateSongPlanDocument(document), document);
  assert.deepEqual(blankSongPlan(), { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '' });
});

test('Song Plan preserves optional arrangement revisions and binds planned clips to same-revision occurrences', () => {
  const legacy = sampleDocument();
  assert.equal(Object.hasOwn(validateSongPlanDocument(legacy), 'arrangement'), false);

  const document = arrangementDocument();
  assert.deepEqual(validateSongPlanDocument(document), document);
  const wrongOccurrence = structuredClone(document);
  wrongOccurrence.arrangement.clips[0].sectionInstanceId = planId;
  assert.throws(() => validateSongPlanDocument(wrongOccurrence), /must reference an occurrence in this Plan revision/);

  const invalidFrame = structuredClone(document);
  invalidFrame.arrangement.clips[0].timelineStartFrame = -1;
  assert.throws(() => validateSongPlanDocument(invalidFrame), /timelineStartFrame/);
});

test('Song Plan validator rejects malformed IDs, broken references, non-contiguous order and unknown fields', () => {
  const invalidId = sampleDocument();
  invalidId.sectionDefinitions[0].id = 'not-a-uuid';
  assert.throws(() => validateSongPlanDocument(invalidId), error => error instanceof HttpError && error.code === 'invalid_plan');

  const brokenReference = sampleDocument();
  brokenReference.sectionInstances[0].sectionDefinitionId = planId;
  assert.throws(() => validateSongPlanDocument(brokenReference), /must reference a definition/);

  const brokenOrder = sampleDocument();
  brokenOrder.sectionInstances[1].order = 3;
  assert.throws(() => validateSongPlanDocument(brokenOrder), /must be contiguous/);

  const extraField = sampleDocument();
  extraField.unversioned = true;
  assert.throws(() => validateSongPlanDocument(extraField), /unknown field/);

  const missingReferenceAsset = sampleDocument();
  delete missingReferenceAsset.sectionDefinitions[0].abc.assetId;
  assert.throws(() => validateSongPlanDocument(missingReferenceAsset), /required when abc.state is reference/);

  const partialPreviewSource = sampleDocument();
  partialPreviewSource.previewDirections = [{
    previewSetId, sourcePlanRevisionId: firstRevisionId,
    sectionDefinitionId: partialPreviewSource.sectionDefinitions[0].id,
    sourceSongId: songId,
    candidateId: previewCandidateId, keepTraits: [], changeTraits: [], note: '', status: 'direction_only'
  }];
  assert.throws(() => validateSongPlanDocument(partialPreviewSource), /must be supplied together/);
});

test('Song Plan v1 keeps optional exact lyrics/style/tempo/felt-pulse context on definitions and instances', () => {
  const document = sampleDocument();
  document.sectionDefinitions[0].lyricsText = 'Exact hook\nWith its original line break';
  document.sectionDefinitions[0].style = 'Dark dream-pop.';
  document.sectionDefinitions[0].tempoBpm = 84;
  document.sectionDefinitions[0].feltPulse = 'steady electronic pulse';
  document.sectionInstances[0].lyricsText = 'Occurrence-specific exact lyric';
  document.sectionInstances[0].tempoBpm = 86;
  assert.deepEqual(validateSongPlanDocument(document), document);

  const invalidTempo = structuredClone(document);
  invalidTempo.sectionInstances[0].tempoBpm = 0;
  assert.throws(() => validateSongPlanDocument(invalidTempo), /tempoBpm: must be an integer/);
});

test('revision input validates supported origins and restore-only fields', () => {
  const input = { baseRevisionId: firstRevisionId, document: sampleDocument(), origin: 'user_edit', summary: 'Tighten refrain' };
  assert.equal(validatePlanRevisionInput(input).origin, 'user_edit');
  assert.throws(() => validatePlanRevisionInput({ ...input, origin: 'ai' }), /must be one of/);
  assert.throws(() => validatePlanRevisionInput({ ...input, origin: 'future_ai_proposal' }), /reserved for explicit co-producer proposal application/);
  assert.throws(() => validatePlanRevisionInput({ ...input, origin: 'restore' }), /is required when origin is restore/);
  assert.throws(() => validatePlanRevisionInput({ ...input, restoreFromRevisionId: nextRevisionId }), /only allowed when origin is restore/);
});

test('GET plan returns null for a real song and returns the durable plan when present', async () => {
  const calls = [];
  const repository = {
    async getSong(id) { calls.push(['song', id]); return { id }; },
    async getSongPlan() { return { songPlanId: planId, songId, currentRevision: { id: firstRevisionId, songPlanId: planId, revisionNumber: 1, schemaVersion: 1, document: blankSongPlan() } }; }
  };
  const result = await dispatchSongPlanRoute({ method: 'GET', pathname: `/v1/songs/${songId}/plan` }, repository);
  assert.equal(result.status, 200);
  assert.equal(result.body.plan.currentRevision.revisionNumber, 1);
  assert.deepEqual(calls, [['song', songId]]);

  repository.getSongPlan = async () => null;
  assert.deepEqual((await dispatchSongPlanRoute({ method: 'GET', pathname: `/v1/songs/${songId}/plan` }, repository)).body, { plan: null });
});

test('explicit Create returns a revision-one plan, rejects duplicates and returns 404 for a missing song', async () => {
  const repository = {
    async getSong() { return { id: songId }; },
    async createSongPlan() { return { songPlanId: planId, songId, currentRevision: { id: firstRevisionId, songPlanId: planId, revisionNumber: 1, schemaVersion: 1, document: blankSongPlan() } }; }
  };
  const result = await dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan` }, repository);
  assert.equal(result.status, 201);
  assert.equal(result.body.plan.currentRevision.revisionNumber, 1);
  repository.createSongPlan = async () => ({ conflict: true });
  await errorStatus(dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan` }, repository), 409, 'song_plan_exists');
  repository.getSong = async () => null;
  await errorStatus(dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan` }, repository), 404, 'not_found');
});

test('append route sends a validated document and reports the exact stale current revision', async () => {
  let received;
  const repository = {
    async getSong() { return { id: songId }; },
    async appendSongPlanRevision(value) { received = value; return { stale: true, currentRevision: { id: nextRevisionId, songPlanId: planId, revisionNumber: 2, schemaVersion: 1 } }; }
  };
  const body = { baseRevisionId: firstRevisionId, document: sampleDocument(), origin: 'user_edit' };
  await errorStatus(dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan/revisions`, body }, repository), 409, 'stale_plan_revision');
  assert.equal(received.songId, songId);
  assert.equal(received.baseRevisionId, firstRevisionId);
  assert.equal(received.document.sectionDefinitions[0].kind, 'crushed-glass refrain');
});

test('append route returns an actionable 400 for each invalid ABC asset condition', async () => {
  const assetId = sampleDocument().sectionDefinitions[0].abc.assetId;
  let invalidPlanAsset;
  const repository = {
    async getSong() { return { id: songId }; },
    async appendSongPlanRevision() { return { invalidPlanAsset }; }
  };
  const body = { baseRevisionId: firstRevisionId, document: sampleDocument(), origin: 'user_edit' };
  for (const [reason, message] of [
    ['asset_not_found', /does not exist/],
    ['asset_not_linked_to_song', /linked to this Song/],
    ['asset_not_abc_content', /content type beginning with text\/x-abc/]
  ]) {
    invalidPlanAsset = { assetId, reason };
    await assert.rejects(
      dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan/revisions`, body }, repository),
      error => error instanceof HttpError && error.status === 400 && error.code === 'invalid_plan_abc_asset'
        && error.details.assetId === assetId && error.details.reason === reason && message.test(error.message)
    );
  }
});

test('append route reports arrangement source and grid failures without mislabeling them as ABC assets', async () => {
  const input = { baseRevisionId: firstRevisionId, document: arrangementDocument(), origin: 'user_edit', summary: 'Arrange audio' };
  const repository = {
    async getSong() { return { id: songId }; },
    async appendSongPlanRevision() {
      return { invalidPlanAsset: { kind: 'arrangement_asset', resourceId: arrangementAssetId, reason: 'decoded_sample_count_unavailable' } };
    }
  };
  await errorStatus(dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan/revisions`, body: input }, repository), 400, 'invalid_plan_arrangement_source');

  repository.appendSongPlanRevision = async () => ({
    invalidPlanAsset: { kind: 'arrangement_grid', resourceId: arrangementCompositionRevisionId, reason: 'composition_revision_not_in_song' }
  });
  await errorStatus(dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan/revisions`, body: input }, repository), 400, 'invalid_plan_arrangement_reference');
  repository.appendSongPlanRevision = async () => ({ invalidPlanAsset: { kind: 'source_selection', resourceId: arrangementClipId, assetId: arrangementAssetId, reason: 'decoded_identity_changed_or_unavailable' } });
  await errorStatus(dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan/revisions`, body: input }, repository), 400, 'invalid_plan_source_selection');
});

test('effective schedule read is pinned to current revision and rejects stale callbacks before compiling', async () => {
  const document = arrangementDocument();
  const repository = { getSong: async () => ({ id: songId }), getSongPlan: async () => ({ currentRevision: { id: firstRevisionId, document } }) };
  const request = { method: 'GET', pathname: `/v1/songs/${songId}/plan/effective-schedule`, query: { revisionId: firstRevisionId } };
  const result = await dispatchSongPlanRoute(request, repository);
  assert.equal(result.status, 200); assert.equal(result.body.effectiveSchedule.root.revisionId, firstRevisionId);
  assert.equal(result.body.effectiveSchedule.sourcePlacements[0].clipId, arrangementClipId);
  assert.equal(result.body.effectiveSchedule.qualificationState, 'authored_schedule_only');
  await errorStatus(dispatchSongPlanRoute({ ...request, query: { revisionId: nextRevisionId } }, repository), 409, 'stale_plan_revision');
  await errorStatus(dispatchSongPlanRoute({ ...request, query: {} }, repository), 400, 'invalid_request');
});

test('ordinary save rebuilds dependency hashes from stored root intent after an edit and rejects stale bases', async () => {
  const document = blankSongPlan(); document.rootDependencies = buildSongRootDependencies({ document });
  const plan = { songId, songPlanId: planId, currentRevision: { id: firstRevisionId, document } };
  let appended;
  const repository = { getSong: async () => ({ id: songId }), getSongPlan: async () => plan,
    appendSongPlanRevision: async value => { appended = value; return { ...plan, currentRevision: { id: nextRevisionId, document: value.document } }; } };
  const body = { baseRevisionId: firstRevisionId, origin: 'user_edit', document: { ...document, notes: 'A new musical direction', rootDependencies: { forged: true } } };
  const ownerEvidence = { isAttested: async () => false };
  await dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan/revisions`, body }, repository, { ownerEvidence });
  assert.equal(appended.document.notes, body.document.notes);
  assert.deepEqual(appended.document.rootDependencies.dependencies, document.rootDependencies.dependencies);
  assert.ok(validateSongRootDependencies(appended.document.rootDependencies, appended.document));
  await errorStatus(dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan/revisions`, body: { ...body, baseRevisionId: nextRevisionId } }, repository), 409, 'stale_plan_revision');
});

test('append route rejects stale or wrong-Song Preview and Inspiration references', async () => {
  const invalidPlanContext = { kind: 'preview_direction', resourceId: previewCandidateId, reason: 'candidate_not_succeeded_for_song_preview' };
  const repository = {
    async getSong() { return { id: songId }; },
    async appendSongPlanRevision() { return { invalidPlanContext }; }
  };
  await assert.rejects(
    dispatchSongPlanRoute({
      method: 'POST', pathname: `/v1/songs/${songId}/plan/revisions`,
      body: { baseRevisionId: firstRevisionId, document: sampleDocument(), origin: 'user_edit' }
    }, repository),
    error => error instanceof HttpError && error.status === 400 && error.code === 'invalid_plan_context_reference'
      && error.details.resourceId === previewCandidateId
  );
});

test('repository asset gate checks each unique referenced asset on the supplied transaction', async () => {
  const tx = { marker: 'same-transaction' };
  const document = sampleDocument();
  const assetId = document.sectionDefinitions[0].abc.assetId;
  document.sectionDefinitions.push({ ...structuredClone(document.sectionDefinitions[0]), id: 'd791d60e-0476-4777-a038-fd84acec96c5', name: 'Chorus B' });
  const lookup = new Map([
    [assetId, { AssetId: assetId, ContentType: 'text/x-abc;charset=utf-8', IsLinked: true }]
  ]);
  const observed = [];
  class RequestStub {
    constructor(transaction) { assert.equal(transaction, tx); this.params = {}; }
    input(name, _type, value) { this.params[name] = value; return this; }
    async query(queryText) {
      assert.match(queryText, /FROM dbo\.Assets a WITH \(UPDLOCK,HOLDLOCK\)/);
      assert.match(queryText, /LEFT JOIN dbo\.SongAssets sa WITH \(UPDLOCK,HOLDLOCK\)/);
      observed.push(this.params.asset);
      const record = lookup.get(this.params.asset);
      return { recordset: record ? [record] : [] };
    }
  }
  assert.equal(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), null);
  assert.deepEqual(observed, [assetId]);

  lookup.set(assetId, { AssetId: assetId, ContentType: 'text/x-abc', IsLinked: false });
  assert.deepEqual(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), { assetId, reason: 'asset_not_linked_to_song' });

  lookup.set(assetId, { AssetId: assetId, ContentType: 'audio/wav', IsLinked: true });
  assert.deepEqual(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), { assetId, reason: 'asset_not_abc_content' });

  lookup.delete(assetId);
  assert.deepEqual(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), { assetId, reason: 'asset_not_found' });
});

test('arrangement source gate verifies Song ownership, immutable hash, exact decoded frames, and optional lineage in one query', async () => {
  const tx = { marker: 'same-transaction' };
  const document = arrangementDocument();
  const abcAssetId = document.sectionDefinitions[0].abc.assetId;
  const flipAssetId = 'fc5d4164-6fd0-4d3a-a626-fcb36a812d30';
  const flipCandidateId = 'f2fd9698-72bc-4c8b-a541-9aa5d9bf02cb';
  const unrelatedRegionId = '4c6d653f-cb0b-4781-88ba-81eec61b4544';
  let flipSetRegionId = audioRegionId;
  let flipCandidateAssetId = flipAssetId;
  const calls = [];
  let clipRow = {
    sourceAssetId: arrangementAssetId,
    sourceSha256: 'a'.repeat(64),
    sourceSampleRateHz: 48000,
    startSample: 0,
    endSample: 48000,
    AssetId: arrangementAssetId,
    ContentType: 'audio/wav',
    AssetSha256: 'a'.repeat(64),
    IsLinked: true,
    SongAudioRole: 'source',
    DecodedSampleRateHz: 48000,
    DecodedSampleCount: 48000,
    TakeReferenceValid: true,
    AudioRegionReferenceValid: true,
    FlipCandidateReferenceValid: true,
    PreviewCandidateReferenceValid: true
  };
  class RequestStub {
    constructor(transaction) { assert.equal(transaction, tx); this.params = {}; }
    input(name, _type, value) { this.params[name] = value; return this; }
    async query(queryText) {
      calls.push({ queryText, params: this.params });
      if (queryText.includes('WITH Clips AS')) {
        const clips = JSON.parse(this.params.clips);
        const source = clips[0]?.source;
        const flipLineageMatches = !source?.flipCandidateId || (source.flipCandidateId === flipCandidateId
          && source.assetId === flipAssetId && flipCandidateAssetId === source.assetId && flipSetRegionId === source.audioRegionId);
        return { recordset: [{ ...clipRow, trackKind: clips[0]?.trackKind,
          AudioRegionReferenceValid: source?.flipCandidateId ? flipLineageMatches : clipRow.AudioRegionReferenceValid,
          FlipCandidateReferenceValid: source?.flipCandidateId
            ? source.flipCandidateId === flipCandidateId && source.assetId === flipCandidateAssetId
            : clipRow.FlipCandidateReferenceValid }] };
      }
      if (queryText.includes('FROM dbo.Assets a WITH')) {
        return { recordset: [{ AssetId: abcAssetId, ContentType: 'text/x-abc;charset=utf-8', IsLinked: true }] };
      }
      if (queryText.includes('FROM dbo.PlanRevisions pr')) return { recordset: [{ SchemaVersion: 2, DocumentJson: JSON.stringify({ composition: {} }) }] };
      throw new Error('Unexpected query in arrangement source test.');
    }
  }

  assert.equal(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), null);
  const arrangementQuery = calls.find(call => call.queryText.includes('WITH Clips AS'));
  assert.deepEqual(JSON.parse(arrangementQuery.params.clips).map(clip => ({
    assetId: clip.source.assetId, trackKind: clip.trackKind
  })), [{ assetId: arrangementAssetId, trackKind: 'native_track' }]);
  assert.match(arrangementQuery.queryText, /OPENJSON\(@clips\)/);
  assert.match(arrangementQuery.queryText, /saa\.Role AS SongAudioRole/);
  assert.match(arrangementQuery.queryText, /sa\.AssetId=c\.sourceAssetId AND sa\.SongId=@song/);
  assert.match(arrangementQuery.queryText, /saa\.AssetId=c\.sourceAssetId AND saa\.SongId=@song/);
  assert.match(arrangementQuery.queryText, /dbo\.PreviewCandidates/);
  assert.match(arrangementQuery.queryText, /dbo\.SongArrangementRenders/);

  for (const [change, expected] of [
    [row => { row.IsLinked = false; }, 'asset_not_linked_to_song'],
    [row => { row.AssetSha256 = 'b'.repeat(64); }, 'asset_sha256_changed'],
    [row => { row.DecodedSampleCount = null; }, 'decoded_sample_count_unavailable'],
    [row => { row.DecodedSampleRateHz = 44100; }, 'decoded_sample_rate_mismatch'],
    [row => { row.DecodedSampleCount = 20000; }, 'source_range_out_of_bounds'],
    [row => { row.TakeReferenceValid = false; }, 'take_reference_mismatch'],
    [row => { row.PreviewCandidateReferenceValid = false; }, 'preview_candidate_reference_mismatch']
  ]) {
    clipRow = { ...clipRow, TakeReferenceValid: true, PreviewCandidateReferenceValid: true, IsLinked: true, AssetSha256: 'a'.repeat(64), DecodedSampleRateHz: 48000, DecodedSampleCount: 48000 };
    change(clipRow);
    const result = await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub });
    assert.equal(result.kind, 'arrangement_asset');
    assert.equal(result.reason, expected);
  }

  clipRow = { ...clipRow, IsLinked: true, AssetSha256: 'a'.repeat(64), DecodedSampleRateHz: 48000, DecodedSampleCount: 48000, TakeReferenceValid: true, AudioRegionReferenceValid: true, FlipCandidateReferenceValid: true, PreviewCandidateReferenceValid: true, SongAudioRole: 'estimated_stem' };
  assert.deepEqual(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), {
    kind: 'arrangement_asset', resourceId: arrangementAssetId, reason: 'estimated_stem_track_required'
  });

  document.arrangement.tracks[0].kind = 'estimated_stem';
  clipRow.SongAudioRole = 'source';
  assert.deepEqual(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), {
    kind: 'arrangement_asset', resourceId: arrangementAssetId, reason: 'estimated_stem_asset_required'
  });

  document.arrangement.tracks[0].kind = 'native_track';
  clipRow = { ...clipRow, SongAudioRole: 'source', IsLinked: true, AssetSha256: 'a'.repeat(64), DecodedSampleRateHz: 48000, DecodedSampleCount: 48000, TakeReferenceValid: true, AudioRegionReferenceValid: true, FlipCandidateReferenceValid: true, PreviewCandidateReferenceValid: true };
  document.arrangement.grid.sourceCompositionRevisionId = arrangementCompositionRevisionId;
  calls.length = 0;
  assert.equal(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), null);
  assert.equal(calls.some(call => call.params.revision === arrangementCompositionRevisionId), true);

  document.arrangement.grid.sourceCompositionRevisionId = null;
  document.arrangement.clips[0].source = {
    assetId: flipAssetId, sha256: 'c'.repeat(64), sampleRateHz: 48000,
    startSample: 0, endSample: 48000, audioRegionId, flipCandidateId
  };
  clipRow = {
    ...clipRow, sourceAssetId: flipAssetId, sourceSha256: 'c'.repeat(64), sourceSampleRateHz: 48000,
    startSample: 0, endSample: 48000, AssetId: flipAssetId, AssetSha256: 'c'.repeat(64),
    IsLinked: true, SongAudioRole: 'flip_candidate', DecodedSampleRateHz: 48000, DecodedSampleCount: 48000,
    TakeReferenceValid: true, AudioRegionReferenceValid: true, FlipCandidateReferenceValid: true, PreviewCandidateReferenceValid: true
  };
  calls.length = 0;
  assert.equal(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), null);
  const flipQuery = calls.find(call => call.queryText.includes('WITH Clips AS'));
  const flipClip = JSON.parse(flipQuery.params.clips)[0];
  assert.equal(flipClip.source.assetId, flipAssetId);
  assert.equal(flipClip.source.audioRegionId, audioRegionId);
  assert.equal(flipClip.source.flipCandidateId, flipCandidateId);
  assert.match(flipQuery.queryText, /JOIN dbo\.FlipSets fs/);
  assert.match(flipQuery.queryText, /fs\.RegionId=r\.RegionId/);
  assert.match(flipQuery.queryText.replace(/\s+/g, ' '), /WHERE f\.SongId=@song AND f\.CandidateId=c\.flipCandidateId AND f\.AssetId=c\.sourceAssetId AND fs\.RegionId=r\.RegionId/);
  assert.match(flipQuery.queryText, /f\.AssetId=c\.sourceAssetId AND fs\.RegionId=r\.RegionId/);

  flipSetRegionId = unrelatedRegionId;
  assert.deepEqual(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), {
    kind: 'arrangement_asset', resourceId: flipAssetId, reason: 'audio_region_reference_mismatch'
  });
  flipSetRegionId = audioRegionId;
  flipCandidateAssetId = '66666666-6666-4666-8666-666666666666';
  assert.deepEqual(await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: RequestStub }), {
    kind: 'arrangement_asset', resourceId: flipAssetId, reason: 'audio_region_reference_mismatch'
  });
});

test('Plan context references allow an explicit cross-Song Preview source and require its exact succeeded Candidate', async () => {
  const tx = { marker: 'same-transaction' };
  const sourceSongId = '46a6b2b7-bc28-566a-a9d3-9522a6b111d9';
  const sourceSectionDefinitionId = '12ede89b-09b7-4fc4-99a3-242344fe2b58';
  const document = sampleDocument();
  document.previewDirections = [{
    previewSetId, sourcePlanRevisionId: firstRevisionId,
    sectionDefinitionId: document.sectionDefinitions[0].id, sectionInstanceId: document.sectionInstances[0].id,
    sourceSongId, sourceSectionDefinitionId,
    candidateId: previewCandidateId, keepTraits: ['groove'], changeTraits: [], note: null, status: 'direction_only'
  }];
  document.inspirations = [{ audioRegionId, role: 'guitar_tone', mode: 'reference_only' }];
  validateSongPlanDocument(document);

  let invalidResource = null;
  const calls = [];
  class RequestStub {
    constructor(transaction) { assert.equal(transaction, tx); this.params = {}; }
    input(name, _type, value) { this.params[name] = value; return this; }
    async query(queryText) {
      calls.push({ queryText, params: this.params });
      if (queryText.includes('PreviewSets')) {
        assert.match(queryText, /p\.SongId=@sourceSong/);
        assert.match(queryText, /p\.SourcePlanRevisionId=@revision/);
        assert.match(queryText, /p\.SectionDefinitionId=@definition/);
        assert.equal(this.params.sourceSong, sourceSongId);
        assert.equal(this.params.definition, sourceSectionDefinitionId);
        if (invalidResource === 'preview') return { recordset: [] };
        if (queryText.includes('PreviewCandidates')) assert.match(queryText, /g\.Status='succeeded'/);
        return { recordset: [{ PreviewSetId: previewSetId, CandidateId: previewCandidateId }] };
      }
      assert.match(queryText, /SongId=@song AND RegionId=@region AND Intent='inspiration' AND InspirationRole=@role/);
      if (invalidResource === 'inspiration' || this.params.role !== 'guitar_tone') return { recordset: [] };
      return { recordset: [{ RegionId: audioRegionId }] };
    }
  }

  assert.equal(await validateSongPlanContextReferencesInTransaction({ tx, songId, document, RequestClass: RequestStub }), null);
  assert.equal(calls.length, 2);
  invalidResource = 'preview';
  assert.deepEqual(await validateSongPlanContextReferencesInTransaction({ tx, songId, document, RequestClass: RequestStub }), {
    kind: 'preview_direction', resourceId: previewCandidateId, reason: 'candidate_not_succeeded_for_preview_source'
  });
  invalidResource = 'inspiration';
  assert.deepEqual(await validateSongPlanContextReferencesInTransaction({ tx, songId, document, RequestClass: RequestStub }), {
    kind: 'inspiration', resourceId: audioRegionId, reason: 'region_not_inspiration_for_song'
  });
});

test('revision route rejects invalid documents before repository access', async () => {
  let calls = 0;
  const repository = { async getSong() { return { id: songId }; }, async appendSongPlanRevision() { calls += 1; } };
  const body = { baseRevisionId: firstRevisionId, document: { schemaVersion: 2 }, origin: 'user_edit' };
  await assert.rejects(dispatchSongPlanRoute({ method: 'POST', pathname: `/v1/songs/${songId}/plan/revisions`, body }, repository), error => error instanceof HttpError && error.status === 400);
  assert.equal(calls, 0);
});

test('migration dry-run lists ordered checksums and GO-separated batches without connecting to SQL', async () => {
  const migrations = await loadMigrations();
  assert.deepEqual(migrations.map(item => item.name), ['001_initial.sql', '002_song_plan_revisions.sql', '003_audio_workbench.sql', '004_preview_sets.sql', '005_coproducer.sql', '006_commit_manifests.sql', '007_song_plan_composition_schema.sql', '008_song_arrangement_renders.sql', '009_estimated_stems.sql', '010_estimated_stem_audio_regions.sql', '011_literal_sample_metadata.sql', '012_reviewed_composition.sql', '013_phase_a_provider_attempt_events.sql', '014_phase_a_engineering_songs.sql', '015_song_part_performances.sql', '016_canonical_preview_scope.sql', '017_song_plan_publications.sql', '018_recording_captures.sql']);
  const batches = splitSqlBatches(migrations[1].source);
  assert.equal(batches.length, 2);
  assert.match(migrations[1].source, /SchemaVersion smallint NOT NULL/);
  assert.match(migrations[1].source, /COALESCE\(TRY_CONVERT\(int, JSON_VALUE\(DocumentJson, '\$\.schemaVersion'\)\), -1\) = SchemaVersion/);
  assert.match(migrations[1].source, /FOREIGN KEY \(PlanId, ParentRevisionId\) REFERENCES dbo\.PlanRevisions\(PlanId, PlanRevisionId\)/);
  assert.match(migrations[2].source, /StartSample bigint NOT NULL/);
  assert.match(migrations[2].source, /CREATE TABLE dbo\.FlipCandidates/);
  assert.match(migrations[3].source, /CREATE TABLE dbo\.PreviewSets/);
  assert.match(migrations[3].source, /AppliedCandidateAbcAsSectionDraft bit NOT NULL/);
  assert.match(migrations[3].source, /FOREIGN KEY \(PlanId, SourcePlanRevisionId\) REFERENCES dbo\.PlanRevisions/);
  assert.match(migrations[3].source, /CREATE TABLE dbo\.PreviewCandidates/);
  assert.match(migrations[4].source, /CREATE TABLE dbo\.CoproducerProposals/);
  assert.match(migrations[4].source, /TR_CoproducerProposals_StaleOnPlanRevision/);
  assert.equal(splitSqlBatches(migrations[4].source).length, 2);
  assert.match(migrations[4].source, /ProviderUsageJson nvarchar\(max\) NULL/);
  assert.match(migrations[6].source, /DROP CONSTRAINT CK_PlanRevisions_DocumentJson/);
  assert.match(migrations[6].source, /ALTER TABLE dbo\.PlanRevisions WITH CHECK/);
  assert.match(migrations[6].source, /ISJSON\(DocumentJson\) = 1/);
  assert.match(migrations[6].source, /SchemaVersion IN \(1, 2\)/);
  assert.match(migrations[6].source, /COALESCE\(TRY_CONVERT\(int, JSON_VALUE\(DocumentJson, '\$\.schemaVersion'\)\), -1\) = SchemaVersion/);
  assert.match(migrations[7].source, /CREATE TABLE dbo\.SongArrangementRenders/);
  assert.match(migrations[7].source, /SourceAssetIdsJson nvarchar\(max\) NOT NULL/);
  assert.match(migrations[7].source, /SampleCount bigint NOT NULL/);
  assert.match(migrations[8].source, /Role = 'estimated_stem'/);
  assert.match(migrations[9].source, /SourceRole IN \('source','estimated_stem'\)/);
  assert.match(migrations[14].source, /CREATE TABLE dbo\.SongPartPerformances/);
  assert.match(migrations[14].source, /CREATE TABLE dbo\.SongPartPerformanceAttempts/);
  assert.match(migrations[14].source, /TR_SongPartPerformances_ImmutableInput/);
  assert.equal(splitSqlBatches(migrations[14].source).length, 2);
  assert.match(migrations[14].source, /FOREIGN KEY \(PlanId,SongId\) REFERENCES dbo\.SongPlans\(PlanId,SongId\)/);
  assert.match(migrations[14].source, /FOREIGN KEY \(PlanId,PlanRevisionId\) REFERENCES dbo\.PlanRevisions\(PlanId,PlanRevisionId\)/);
  const output = [];
  const result = await runMigrations({ write: line => output.push(line) });
  assert.equal(result.applied, false);
  assert.match(output.join(''), /002_song_plan_revisions\.sql sha256=[0-9a-f]{64}/);
  assert.match(output.join(''), /003_audio_workbench\.sql sha256=[0-9a-f]{64}/);
  assert.match(output.join(''), /no database connection was opened/);
});
