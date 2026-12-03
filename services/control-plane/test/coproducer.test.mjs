import test from 'node:test';
import assert from 'node:assert/strict';
import { LUNA_REQUEST_ENVELOPE_MAX_BYTES } from '../src/model-request-budget.mjs';
import { createHash } from 'node:crypto';
import { coproducerWorkerFixture, dispatchCoproducerAndDrain } from './helpers/coproducer-worker-fixture.mjs';
import { HttpError, stableUuid } from '../src/domain.mjs';
import {
  compileCoproducerProposal,
  coproducerAssistantContent,
  invokeFoundryCoproducer,
  redactCoproducerModelContext,
  validateCoproducerRequest
} from '../src/coproducer.mjs';
import { dispatchCoproducerRoute } from '../src/coproducer-api.mjs';
import { resolveCoproducerContext } from '../src/coproducer-repository.mjs';
import { loopbackHost } from '../src/config.mjs';

const songId = '90b0ca7a-8554-4e17-92ae-92ff2c644577';
const planId = 'dbba1d81-7ff4-4708-b5e5-a28ca66854de';
const revisionId = 'b5ab8c5c-7b0a-45f9-900c-c26234ea8f37';
const nextRevisionId = 'aab6bb65-0b59-48c9-8b1e-670dedfa7ed8';
const definitionId = '387e26d6-90f5-4b43-a628-09e8e2b89bc1';
const instanceId = 'ca9bda82-a713-4765-9fca-a9846cc4f5c0';
const secondInstanceId = 'fa274e5a-434e-4f63-9d31-39bb6ec8cb0f';
const heavyDefinitionId = '2d7bec8c-aaad-465e-bd76-d2aa370d3408';
const heavyInstanceId = 'd7aef752-b671-4a61-860d-a84d35484b2b';
const verseDefinitionId = 'd8da2aa1-df42-464a-ad07-ef4f24cc1c9a';
const verseInstanceId = 'b581d0be-89bf-4fc0-ac7f-4852df1998ab';
const previewSetId = '3be367cf-349e-42d7-9707-82ddbb66d49e';
const previewAId = '8f9e4920-3b73-4e66-b8c9-5719c63883de';
const previewBId = '5a3f96ce-f95d-4caa-82e5-b11560c3d21e';
const regionId = '071e5046-b8ab-44d5-b0c3-4a3af79583b5';
const proposalId = '295f266f-9921-4dd6-a294-9d5d49b65fd5';
const threadId = '749c04e3-04d2-495b-8500-3cdfcb72152d';
const messageId = 'd791d60e-0476-4777-a038-fd84acec96c5';
const takeId = '0ba11d49-9198-49c2-ae11-32251636b281';
const evaluationId = '84a0169a-a33b-43fb-8564-1ae3d7996cda';
const commitId = '1a353aca-9a8e-4cb2-a9c2-ddb6e4df4874';

function sampleDocument() {
  return {
    schemaVersion: 1,
    sectionDefinitions: [{
      id: definitionId,
      name: 'Chorus A',
      kind: 'industrial refrain',
      status: 'approved',
      lyricsState: 'approved',
      musicalNotes: 'Leave the last chord unresolved.',
      preserveState: 'soft_lock',
      abc: { state: 'none' },
      lyricsText: 'Blackout under my tongue\nSteel in the back of my teeth',
      style: 'Slow, dark, spacious.',
      tempoBpm: 92,
      feltPulse: 'heavy half-time'
    }],
    sectionInstances: [{
      id: instanceId,
      sectionDefinitionId: definitionId,
      order: 1,
      occurrence: 1,
      treatment: 'hold the reveal back'
    }],
    notes: 'Keep the pocket slow.'
  };
}

const setField = (kind, id, field, value, preserveMelody = null) => ({
  type: 'set_field', target: { kind, id }, field, value, preserveMelody
});

function candidate(overrides = {}) {
  return {
    summary: 'Widen the refrain while holding its arrival back.',
    rationale: 'The current plan already protects the unresolved chord and half-time pulse.',
    assumptions: ['The existing lyric and ABC remain fixed.'],
    questions: [],
    warnings: [],
    operations: [
      setField('section_definition', definitionId, 'style', 'Slow industrial refrain with more space around the downbeat.'),
      setField('section_instance', instanceId, 'treatment', 'Keep the reveal back; let the final chord hang into the next section.')
    ],
    ...overrides
  };
}

function source() {
  return {
    song: { id: songId, name: 'Carbon Liform' },
    plan: { id: planId, currentRevision: { id: revisionId, revisionNumber: 4, document: sampleDocument() } },
    context: { kind: 'section_instance', id: instanceId, section: sampleDocument().sectionInstances[0] }
  };
}

function compositionProviderSource() {
  const value = source();
  const document = value.plan.currentRevision.document;
  document.schemaVersion = 2;
  document.unrelatedFullPlanMarker = 'PRIVATE_FULL_PLAN_BLOAT_MARKER';
  document.sectionDefinitions[0].preserveState = 'hard_lock';
  document.sectionInstances[0].preserveMelody = true;
  value.context.section.preserveMelody = true;
  document.composition = {
    key: 'D minor',
    meter: { numerator: 4, denominator: 4 },
    tempoMap: [{ bar: 1, bpm: 74 }],
    motifs: [{ id: 'shared-motif-1', name: 'Pulse', lengthBars: 2, role: 'groove', events: [{ marker: 'omit outside motif body' }] }],
    unrelatedFullScoreMarker: 'PRIVATE_FULL_SCORE_BLOAT_MARKER'
  };
  value.context.compositionContext = {
    schemaVersion: 1,
    basePlanRevisionId: revisionId,
    baseCompositionSha256: 'a'.repeat(64),
    selectedSection: { sectionInstanceId: instanceId, name: 'Picked Passage', firstBar: 17, barCount: 12, lastBar: 28, purpose: 'build tension', roles: ['acoustic'] },
    editableRange: { firstBar: 17, barCount: 12, lastBar: 28 },
    requestedRange: { firstBar: 25, barCount: 4, lastBar: 28, basis: 'explicit_bar_range' },
    editableVoiceIds: ['ac_upper'],
    pitchRanges: { ac_upper: { minMidi: 48, maxMidi: 72, maximumChangeSemitones: 12 } },
    protectedVoiceIds: ['ac_low', 'bass'],
    meter: { numerator: 4, denominator: 4 },
    key: 'D minor',
    tempoMap: [{ bar: 17, bpm: 74 }],
    globalForm: [{ sectionInstanceId: instanceId, name: 'Picked Passage', firstBar: 17, barCount: 12 }],
    motifs: [{ id: 'shared-motif-1', name: 'Pulse', lengthBars: 2, role: 'groove', events: [{ onsetTicks: 0, midi: 62 }] }],
    placements: [{ sectionInstanceId: instanceId, motifId: 'shared-motif-1' }],
    harmony: [{ firstBar: 25, barCount: 1, symbol: 'Dm9', voicingMidi: [50, 57, 62, 65] }],
    events: [{ eventId: 'event-upper-25-1', bar: 25, voiceId: 'ac_upper', kind: 'note', onsetTicks: 0, durationTicks: 4, midi: 65 }],
    neighbor: {
      sectionInstanceId: secondInstanceId,
      name: 'Instrumental Refrain',
      firstBar: 29,
      barCount: 8,
      purpose: 'resolve tension',
      roles: ['electric'],
      motifIds: ['shared-motif-1'],
      transitionId: 'transition-29',
      harmony: [{ firstBar: 29, barCount: 1, symbol: 'Dm', voicingMidi: [50, 57, 62] }],
      events: [{ eventId: 'event-neighbor-29-1', bar: 29, voiceId: 'electric', kind: 'note', onsetTicks: 0, durationTicks: 4, midi: 62 }],
      notationExcerpt: 'X:2\nT:Neighbor\nM:4/4\nK:Dm\nV:electric\nD2 D2 |'
    },
    notationExcerpt: 'X:1\nT:Selected\nM:4/4\nK:Dm\nV:ac_upper\nA2 A2 |',
    symbolicOnly: true,
    constraints: ['Only pitches in the listed voice may change.'],
    snapshotSha256: 'b'.repeat(64)
  };
  return value;
}

function previewContext(kind = 'preview_set') {
  return {
    kind,
    id: kind === 'preview_candidate' ? previewBId : previewSetId,
    previewSet: {
      id: previewSetId,
      sourcePlanRevisionId: revisionId,
      sectionDefinitionId: definitionId,
      sectionInstanceId: instanceId,
      candidates: [
        { id: previewAId, previewSetId, slot: 'A', status: 'succeeded' },
        { id: previewBId, previewSetId, slot: 'B', status: 'succeeded' }
      ]
    },
    ...(kind === 'preview_candidate' ? { candidate: { id: previewBId, previewSetId, slot: 'B', status: 'succeeded' } } : {})
  };
}

function multiSectionDocument() {
  const document = sampleDocument();
  document.sectionDefinitions.push({
    id: heavyDefinitionId, name: 'Heavy Chapter', kind: 'heavy', status: 'approved', lyricsState: 'open',
    musicalNotes: 'Keep the riff anchor.', preserveState: 'open', abc: { state: 'none' }
  }, {
    id: verseDefinitionId, name: 'Verse 1', kind: 'verse', status: 'approved', lyricsState: 'open',
    musicalNotes: 'Intimate and spacious.', preserveState: 'open', abc: { state: 'none' }
  });
  document.sectionInstances = [
    { id: heavyInstanceId, sectionDefinitionId: heavyDefinitionId, order: 1, occurrence: 1, treatment: '' },
    { id: instanceId, sectionDefinitionId: definitionId, order: 2, occurrence: 1, treatment: '' },
    { id: secondInstanceId, sectionDefinitionId: definitionId, order: 3, occurrence: 2, treatment: '' },
    { id: verseInstanceId, sectionDefinitionId: verseDefinitionId, order: 4, occurrence: 1, treatment: '' }
  ];
  return document;
}

function started(message = '  Keep my words exactly.\n') {
  return {
    thread: { id: threadId, songId, createdAt: new Date('2026-09-25T00:00:00.000Z'), updatedAt: new Date('2026-09-25T00:00:00.000Z') },
    message: { id: messageId, threadId, role: 'user', kind: 'request', content: message, context: { kind: 'section_instance', id: instanceId }, createdAt: new Date('2026-09-25T00:00:00.000Z') },
    source: source()
  };
}

function errorStatus(promise, status, code) {
  return assert.rejects(promise, error => error instanceof HttpError && error.status === status && error.code === code);
}

function preflightStatus(promise, status, cause) {
  return assert.rejects(promise, error => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, status);
    assert.equal(error.code, cause === 'coproducer_context_too_large' ? 'coproducer_admission_not_dispatched' : 'coproducer_preflight_not_dispatched');
    assert.equal(error.details.admissionCause, cause);
    assert.equal(error.details.notDispatched, true);
    if (cause === 'coproducer_context_too_large') {
      assert.equal(error.details.requestCapacity.requestEnvelopeMaxBytes, 16 * 1024 * 1024);
      assert.ok(error.details.requestCapacity.requestEnvelopeBytes > error.details.requestCapacity.requestEnvelopeMaxBytes);
      assert.equal(error.details.requestCapacity.bytesAreTokens, false);
      assert.equal(error.details.requestCapacity.localResourceEligible, false);
    }
    return true;
  });
}

async function failedWorkerRequest(request, repository, propose, expectedCode) {
  const fixture = coproducerWorkerFixture(repository, propose);
  const admitted = await fixture.dispatch(request);
  assert.equal(admitted.status, 202);
  assert.equal(admitted.body.proposal, null);
  assert.equal(fixture.providerCalls, 0);
  let failure;
  try { await fixture.drain(admitted); } catch (error) { failure = error; }
  assert.equal(failure?.code, expectedCode);
  const record = await fixture.store.find(songId, messageId);
  assert.equal(record.error.code, expectedCode);
  assert.equal(record.phase, expectedCode === 'coproducer_invalid_proposal' ? 'failed' : 'outcome_unknown');
  const calls = fixture.providerCalls;
  await assert.rejects(fixture.drain(admitted), error => error.code === expectedCode);
  assert.equal(fixture.providerCalls, calls, 'terminal failure must not reinvoke the provider');
  const observed = await fixture.dispatch({ method: 'GET', pathname: `/v1/songs/${songId}/coproducer/proposal-requests/${messageId}` });
  assert.equal(observed.status, 200);
  assert.equal(observed.body.proposalRequest.terminal, true);
  assert.equal(observed.body.proposalRequest.error.code, expectedCode);
  assert.equal(observed.body.result?.proposal ?? null, null);
  return failure;
}

test('request validation preserves exact user text and validates the durable context chip', () => {
  const message = '  Keep exact spacing  ';
  const input = validateCoproducerRequest({ baseRevisionId: revisionId.toUpperCase(), message, context: { kind: 'section_instance', id: instanceId.toUpperCase() } });
  assert.equal(input.baseRevisionId, revisionId);
  assert.equal(input.message, message);
  assert.deepEqual(input.context, { kind: 'section_instance', id: instanceId });
  assert.throws(() => validateCoproducerRequest({ baseRevisionId: revisionId, message, extra: true }), /unknown field/);
  assert.throws(() => validateCoproducerRequest({ baseRevisionId: revisionId, message, context: { kind: 'take', id: 'unknown' } }), /must be a UUID/);
  assert.throws(() => validateCoproducerRequest({ baseRevisionId: revisionId, message, context: { kind: 'asset', id: instanceId } }), /must be one of/);
});

test('request validation accepts every supported stable Song context kind', () => {
  const kinds = [
    'song', 'plan_revision', 'section_definition', 'section_instance', 'take',
    'preview_set', 'preview_candidate', 'audio_asset', 'audio_region', 'inspiration', 'flip_candidate'
  ];
  for (const kind of kinds) {
    const context = { kind, id: songId, ...(kind === 'take' ? { evaluationId } : {}) };
    const input = validateCoproducerRequest({ baseRevisionId: revisionId, message: 'Change the song structure.', context });
    assert.deepEqual(input.context, context);
  }
});

test('Take context requires an explicit saved evaluation UUID', () => {
  assert.throws(
    () => validateCoproducerRequest({ baseRevisionId: revisionId, message: 'Change the ending.', context: { kind: 'take', id: takeId } }),
    error => error instanceof HttpError && error.status === 400 && /save a human review first/.test(error.message)
  );
  assert.throws(
    () => validateCoproducerRequest({ baseRevisionId: revisionId, message: 'Change the ending.', context: { kind: 'section_instance', id: instanceId, evaluationId } }),
    /only valid when a Take is selected/
  );
});

test('request validation accepts all eight bounded Step 7 messages with their selected contexts', () => {
  const cases = [
    ['Keep this chorus exactly three times. First one small, second one heavier, last one huge. Do not change the melody.', 'section_instance', instanceId],
    ['B is closest, but use A’s ending. Keep the groove.', 'preview_set', previewSetId],
    ['I still don’t know the verse words. Keep the music direction and leave the lyrics unresolved.', 'section_definition', verseDefinitionId],
    ['Use this only as inspiration for the guitar sound. Don’t put the actual sample in the song.', 'audio_region', regionId],
    ['Keep the riff character and groove. The bass is too busy and the ending should stop harder.', 'preview_candidate', previewAId],
    ['Put this heavy section after the second chorus.', 'section_instance', heavyInstanceId],
    ['Keep this intimate. Make the next occurrence a little wider, but don’t turn it into a huge chorus.', 'plan_revision', revisionId],
    ['Make it heavier.', 'section_definition', definitionId]
  ];
  for (const [message, kind, id] of cases) {
    const input = validateCoproducerRequest({ baseRevisionId: revisionId, message, context: { kind, id } });
    assert.equal(input.message, message);
    assert.deepEqual(input.context, { kind, id });
  }
});

test('request validation accepts multiline musical direction while blocking lyric and ABC blocks, quoted passages, and uncued standalone text', () => {
  const multiline = 'Keep the twelve bars and the picking rhythm.\nMake the upper acoustic notes more tense, but keep it as picked chords.';
  assert.equal(validateCoproducerRequest({
    baseRevisionId: revisionId,
    message: multiline,
    context: { kind: 'section_instance', id: instanceId }
  }).message, multiline);
  const blocked = [
    { message: 'Keep the groove.\u2028A second line is still multiline.', context: { kind: 'section_instance', id: instanceId } },
    { message: 'Lyrics: tonight the silver river hides my name.', context: { kind: 'section_instance', id: instanceId } },
    { message: 'Verse 1: tonight the silver river hides my name.', context: { kind: 'section_instance', id: instanceId } },
    { message: 'ABC: X:1 K:C CDEF|GABc', context: { kind: 'song', id: songId } },
    { message: 'X:1 T:Untitled M:4/4 L:1/4 K:C CDEF|GABc', context: { kind: 'song', id: songId } },
    { message: 'CDEF|GABc', context: { kind: 'song', id: songId } },
    { message: 'Use this direction: “take the silver river home”.', context: { kind: 'section_definition', id: definitionId } },
    { message: 'Use this direction: \'take the silver river home\'.', context: { kind: 'section_definition', id: definitionId } },
    { message: 'tonight the silver river hides my name', context: null },
    { message: 'tonight the silver river hides my name', context: { kind: 'section_instance', id: instanceId } }
  ];
  for (const input of blocked) {
    let caught;
    try { validateCoproducerRequest({ baseRevisionId: revisionId, ...input }); }
    catch (error) { caught = error; }
    assert.ok(caught instanceof HttpError);
    assert.equal(caught.status, 400);
    assert.equal(caught.code, 'coproducer_input_rejected');
    assert.equal(caught.message.includes('silver river'), false);
  }
});

test('explicit symbolic note edits cannot silently compile as descriptive Plan-field changes', () => {
  assert.throws(() => compileCoproducerProposal({
    document: sampleDocument(),
    response: candidate({ operations: [setField('section_definition', definitionId, 'musicalNotes', 'Change the upper acoustic voicing.')] }),
    idSeed: messageId,
    requestMessage: 'Change the upper acoustic notes in this passage.'
  }), error => error instanceof HttpError && error.status === 502 && error.code === 'coproducer_response_invalid');
});

test('musical-edit requests fail closed when selected symbolic composition context is unavailable', async () => {
  const document = sampleDocument();
  document.schemaVersion = 2;
  document.composition = {};
  await assert.rejects(resolveCoproducerContext(null, {
    songId,
    baseRevisionId: revisionId,
    context: { kind: 'section_instance', id: instanceId },
    document,
    message: 'Change the upper acoustic notes in this passage.'
  }), error => error instanceof HttpError && error.status === 409 && error.code === 'composition_context_unavailable');
});

test('rejected proposal text reaches no repository method or provider', async () => {
  const calls = [];
  const repository = {
    async getSong() { calls.push('getSong'); return { id: songId }; },
    async beginCoproducerRequest() { calls.push('begin'); return started(); },
    async recordCoproducerNotice() { calls.push('notice'); },
    async saveCoproducerProposal() { calls.push('save'); }
  };
  let providerCalls = 0;
  await errorStatus(dispatchCoproducerRoute({
    method: 'POST',
    pathname: `/v1/songs/${songId}/coproducer/proposals`,
    body: { baseRevisionId: revisionId, message: 'Lyrics: fresh words that have never been saved.' }
  }, repository, { propose: async () => { providerCalls += 1; } }), 400, 'coproducer_input_rejected');
  assert.deepEqual(calls, []);
  assert.equal(providerCalls, 0);
});

test('Foundry independently rejects unsafe messages before token acquisition or POST', async () => {
  let credentialCalls = 0;
  let fetchCalls = 0;
  await preflightStatus(invokeFoundryCoproducer({
    request: { message: 'Lyrics: a fresh line that is not in the saved Plan.' },
    source: source()
  }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com:443/openai/v1',
    deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
    credential: { async getToken() { credentialCalls += 1; return { token: 'must-not-be-requested' }; } },
    fetchImpl: async () => { fetchCalls += 1; }
  }), 400, 'coproducer_input_rejected');
  assert.equal(credentialCalls, 0);
  assert.equal(fetchCalls, 0);
});

test('stable context resolution verifies Song ownership and exposes bounded preview/audio metadata', async () => {
  const previewSetId = '3be367cf-349e-42d7-9707-82ddbb66d49e';
  const previewCandidateId = '8f9e4920-3b73-4e66-b8c9-5719c63883de';
  const assetId = '2af6f45d-83f9-4424-86a3-3b452c01fdd9';
  const regionId = '071e5046-b8ab-44d5-b0c3-4a3af79583b5';
  const flipCandidateId = 'cc8a2fdc-20f7-44d5-ae11-5804f8e18c7e';
  const previewContext = JSON.stringify({
    requestContext: { style: 'slow industrial', lyrics: 'Exact user supplied words' },
    sectionSnapshot: { name: 'Chorus A' },
    abc: { text: 'X:1\nK:C', source: 'section_asset', assetId, sha256: 'a'.repeat(64) }
  });
  const previewCandidate = JSON.stringify({
    seed: 40,
    mutation: { description: 'Wider space', changes: { texture: 'more air' } },
    compiledRequest: { lyrics: 'must not be forwarded', options: { abc: 'must not be forwarded' } },
    compiledRequestHash: 'b'.repeat(64),
    requestHash: 'c'.repeat(64),
    submittedRequestSha256: 'd'.repeat(64),
    submittedAbcSha256: 'e'.repeat(64),
    submittedSettings: { cot: 'melody' }
  });
  const previewRow = {
    PreviewSetId: previewSetId, SongId: songId, SourcePlanRevisionId: revisionId,
    SectionDefinitionId: definitionId, SectionInstanceId: instanceId,
    ContextJson: previewContext, ConstraintsJson: JSON.stringify({ locked: ['melody'], allowedToVary: ['texture'] }),
    DecisionJson: null, AppliedPlanRevisionId: null, CreatedAt: new Date('2026-09-25T00:00:00.000Z')
  };
  const candidateRow = {
    CandidateId: previewCandidateId, PreviewSetId: previewSetId, SongId: songId, Slot: 'A',
    GenerationId: proposalId, CandidateJson: previewCandidate, GenerationStatus: 'succeeded',
    AudioDurationMs: 12000, WallMs: 3400, CreatedAt: new Date('2026-09-25T00:00:01.000Z'),
    SourcePlanRevisionId: revisionId, SectionDefinitionId: definitionId, SectionInstanceId: instanceId,
    ContextJson: previewContext, ConstraintsJson: previewRow.ConstraintsJson, DecisionJson: null,
    AppliedPlanRevisionId: null, PreviewCreatedAt: previewRow.CreatedAt
  };
  const audioAsset = {
    AssetId: assetId, Role: 'source', FileName: 'riff.wav', Sha256: Buffer.alloc(32, 1),
    ContentType: 'audio/wav', ByteCount: 32000, DurationMs: 8000, SampleRateHz: 48000,
    Channels: 2, DecodeSampleRateHz: 48000, SampleCount: '384000', PeaksAssetId: proposalId,
    SourceAssetId: null, VariantSlot: null, CreatedAt: new Date('2026-09-25T00:00:02.000Z')
  };
  const audioRegion = {
    RegionId: regionId, SongId: songId, SourceAssetId: assetId, StartSample: '200', EndSample: '4200',
    SampleRateHz: 48000, Label: 'guitar figure', Intent: 'inspiration', InspirationRole: 'riff_character',
    PlanRevisionId: revisionId, SectionInstanceId: instanceId, CreatedAt: previewRow.CreatedAt, UpdatedAt: previewRow.CreatedAt
  };
  const flipRow = {
    CandidateId: flipCandidateId, FlipSetId: previewSetId, SongId: songId, Slot: 'B', AssetId: assetId,
    RecipeJson: JSON.stringify({ algorithm: 'safe-pitch-shift', semitones: -2 }), CreatedAt: previewRow.CreatedAt,
    RegionId: regionId, AlgorithmVersion: '1', Preset: 'balanced', FlipSetStatus: 'ready',
    SelectedSlot: 'B', KeptCandidateId: flipCandidateId, FlipSetCreatedAt: previewRow.CreatedAt
  };
  const rowsFor = (query, params) => {
    if (params.song !== songId) return [];
    if (query.includes('FROM dbo.PreviewSets')) return [previewRow];
    if (query.includes('FROM dbo.PreviewCandidates')) return [candidateRow];
    if (query.includes('FROM dbo.SongAudioAssets')) return [audioAsset];
    if (query.includes('FROM dbo.AudioRegions')) return [audioRegion];
    if (query.includes('FROM dbo.FlipCandidates')) return [flipRow];
    return [];
  };
  const queries = [];
  class MockRequest {
    constructor() { this.params = {}; }
    input(name, _type, value) { this.params[name] = value; return this; }
    async query(query) { queries.push({ query, params: this.params }); return { recordset: rowsFor(query, this.params) }; }
  }
  const context = async (kind, id) => resolveCoproducerContext({}, {
    songId, baseRevisionId: revisionId, context: { kind, id }, document: sampleDocument(), RequestClass: MockRequest
  });

  const previewSet = await context('preview_set', previewSetId);
  assert.equal(previewSet.id, previewSetId);
  assert.equal(previewSet.previewSet.candidates[0].id, previewCandidateId);
  assert.deepEqual(previewSet.previewSet.candidates[0], {
    id: previewCandidateId, previewSetId, slot: 'A', generationId: proposalId, status: 'succeeded', audioDurationMs: 12000
  });
  assert.deepEqual(previewSet.previewSet.context, {
    sourcePlanRevisionId: revisionId, sectionDefinitionId: definitionId, sectionInstanceId: instanceId
  });
  const preview = await context('preview_candidate', previewCandidateId);
  assert.equal(preview.candidate.status, 'succeeded');
  assert.deepEqual(preview.candidate, {
    id: previewCandidateId, previewSetId, slot: 'A', generationId: proposalId, status: 'succeeded', audioDurationMs: 12000
  });
  assert.equal((await context('audio_asset', assetId)).audioAsset.sampleCount, '384000');
  assert.equal((await context('audio_region', regionId)).audioRegion.intent, 'inspiration');
  assert.equal((await context('inspiration', regionId)).kind, 'inspiration');
  assert.equal((await context('flip_candidate', flipCandidateId)).candidate.recipe.semitones, -2);
  assert.ok(queries.every(call => call.params.song === songId));
  assert.ok(queries.some(call => /AND r\.Intent='inspiration'/.test(call.query)));

  class MissingRequest extends MockRequest { async query() { return { recordset: [] }; } }
  for (const [kind, id] of [
    ['preview_set', previewSetId], ['preview_candidate', previewCandidateId], ['audio_asset', assetId],
    ['audio_region', regionId], ['inspiration', regionId], ['flip_candidate', flipCandidateId]
  ]) {
    assert.equal(await resolveCoproducerContext({}, { songId, baseRevisionId: revisionId, context: { kind, id }, document: sampleDocument(), RequestClass: MissingRequest }), false);
  }
});

test('Take context resolves only its saved workstation review and exact Commit manifest lineage', async () => {
  const review = { rating: 'maybe', worked: ['slow pulse'], needsWork: ['ending'], note: 'The refrain lands; the final stop needs more weight.' };
  const manifest = {
    commitId, songId, planId, planRevisionId: revisionId, planRevisionNumber: 4,
    planSnapshot: sampleDocument()
  };
  const row = {
    TakeId: takeId, SongId: songId, GenerationId: proposalId, GenerationStatus: 'succeeded', AudioDurationMs: 81919,
    CommitId: commitId, PlanId: planId, ManifestSha256: Buffer.alloc(32, 0x5a), ManifestJson: JSON.stringify(manifest),
    PlanRevisionId: revisionId, SourceRevisionNumber: 4,
    EvaluationId: evaluationId, Evaluator: 'service-road-workstation', EvaluationJson: JSON.stringify(review),
    EvaluationCreatedAt: new Date('2026-09-25T00:00:00.000Z')
  };
  class MockRequest {
    constructor() { this.params = {}; }
    input(name, _type, value) { this.params[name] = value; return this; }
    async query(query) {
      assert.match(query, /e\.Evaluator='service-road-workstation'/);
      return { recordset: this.params.song === songId && this.params.take === takeId && this.params.evaluation === evaluationId ? [row] : [] };
    }
  }
  const resolved = await resolveCoproducerContext({}, {
    songId, baseRevisionId: nextRevisionId,
    context: { kind: 'take', id: takeId, evaluationId },
    document: sampleDocument(), RequestClass: MockRequest
  });
  assert.equal(resolved.takeReview.evaluationId, evaluationId);
  assert.equal(resolved.takeReview.contentSha256.length, 64);
  assert.deepEqual(resolved.takeReview.review, review);
  assert.deepEqual(resolved.sourceCommit, {
    id: commitId,
    manifestSha256: Buffer.alloc(32, 0x5a).toString('hex'),
    planRevisionId: revisionId,
    planRevisionNumber: 4
  });
  assert.equal(resolved.sourcePlanMetadata.sectionInstances[0].id, instanceId);
  assert.equal(JSON.stringify(resolved.sourcePlanMetadata).includes('lyricsText'), false);
  assert.equal(resolved.lyricSafetySource.sectionDefinitions[0].lyricsText, sampleDocument().sectionDefinitions[0].lyricsText);
  assert.equal(await resolveCoproducerContext({}, {
    songId, baseRevisionId: revisionId,
    context: { kind: 'take', id: takeId, evaluationId: proposalId },
    document: sampleDocument(), RequestClass: MockRequest
  }), false, 'a missing or foreign evaluation must not resolve');
  class ForeignRowRequest extends MockRequest {
    async query() { return { recordset: [{ ...row, TakeId: nextRevisionId }] }; }
  }
  assert.equal(await resolveCoproducerContext({}, {
    songId, baseRevisionId: revisionId,
    context: { kind: 'take', id: takeId, evaluationId },
    document: sampleDocument(), RequestClass: ForeignRowRequest
  }), false, 'a row whose evaluation belongs to a different Take must not resolve');
});

test('compiler produces a visible before/after proposal and preserves lyrics, ABC, identities, and order', () => {
  const before = sampleDocument();
  const compiled = compileCoproducerProposal({ document: before, response: candidate() });
  assert.deepEqual(compiled.beforeDocument, before);
  assert.equal(compiled.afterDocument.sectionDefinitions[0].lyricsText, before.sectionDefinitions[0].lyricsText);
  assert.deepEqual(compiled.afterDocument.sectionDefinitions[0].abc, before.sectionDefinitions[0].abc);
  assert.equal(compiled.afterDocument.sectionDefinitions[0].id, definitionId);
  assert.equal(compiled.afterDocument.sectionInstances[0].id, instanceId);
  assert.equal(compiled.afterDocument.sectionInstances[0].order, 1);
  assert.equal(compiled.afterDocument.sectionDefinitions[0].style, 'Slow industrial refrain with more space around the downbeat.');
  assert.equal(compiled.afterDocument.sectionInstances[0].treatment, 'Keep the reveal back; let the final chord hang into the next section.');
  assert.equal(compiled.operations.length, 2);
  assert.match(coproducerAssistantContent(compiled), /Assumptions:/);
});

test('proposal presentation keeps KEEP, CHANGE, and NO CHANGE explicit and bounded', () => {
  const compiled = compileCoproducerProposal({
    document: sampleDocument(),
    response: candidate({ keep: ['Keep the slow pulse.'], noChange: ['Leave the refrain melody alone.'] })
  });
  const content = coproducerAssistantContent(compiled);
  assert.deepEqual(compiled.keep, ['Keep the slow pulse.']);
  assert.deepEqual(compiled.noChange, ['Leave the refrain melody alone.']);
  assert.match(content, /KEEP\n• Keep the slow pulse\./);
  assert.match(content, /CHANGE \(proposed Plan edits\)\n• Chorus A — style:/);
  assert.match(content, /NO CHANGE\n• Leave the refrain melody alone\./);
  assert.throws(() => compileCoproducerProposal({
    document: sampleDocument(), response: candidate({ keep: Array(9).fill('Keep it.') })
  }), error => error instanceof HttpError && error.code === 'coproducer_response_invalid');
});

test('compiler rejects stale/unknown IDs, unsupported lyrics changes, duplicate writes, invalid values, and unknown fields', () => {
  const bad = [
    candidate({ operations: [setField('section_instance', songId, 'treatment', 'change')] }),
    candidate({ operations: [setField('section_definition', definitionId, 'lyricsText', 'rewritten words')] }),
    candidate({ operations: [
      setField('section_definition', definitionId, 'style', 'first'),
      setField('section_definition', definitionId, 'style', 'second')
    ] }),
    candidate({ operations: [setField('section_definition', definitionId, 'tempoBpm', 301)] }),
    { ...candidate(), hiddenReasoning: 'must not be accepted or persisted' }
  ];
  for (const value of bad) {
    assert.throws(
      () => compileCoproducerProposal({ document: sampleDocument(), response: value }),
      error => error instanceof HttpError && error.status === 502 && error.code === 'coproducer_response_invalid'
    );
  }
  assert.deepEqual(compileCoproducerProposal({ document: sampleDocument(), response: candidate({ operations: [] }) }).operations, []);
});

test('lyricsState accepts only the open-to-unresolved transition', () => {
  const transitions = [
    ['open', 'approved'],
    ['open', 'open'],
    ['unresolved', 'open'],
    ['unresolved', 'approved'],
    ['approved', 'unresolved'],
    ['intentionally_instrumental', 'unresolved']
  ];
  for (const [from, to] of transitions) {
    const document = multiSectionDocument();
    const verse = document.sectionDefinitions.find(item => item.id === verseDefinitionId);
    verse.lyricsState = from;
    assert.throws(
      () => compileCoproducerProposal({
        document,
        response: candidate({ operations: [setField('section_definition', verseDefinitionId, 'lyricsState', to)] })
      }),
      error => error instanceof HttpError && error.status === 502 && error.code === 'coproducer_response_invalid'
    );
  }
});

test('compiler blocks substantial verbatim reuse of stored lyrics without exposing the matched text', () => {
  const document = sampleDocument();
  const hiddenLine = document.sectionDefinitions[0].lyricsText.split('\n')[1];
  const response = candidate({
    rationale: `This arrangement choice is supported by: ${hiddenLine}`
  });
  assert.throws(
    () => compileCoproducerProposal({ document, response }),
    error => error instanceof HttpError
      && error.status === 502
      && error.code === 'coproducer_response_invalid'
      && !error.message.includes(hiddenLine)
  );
  assert.throws(
    () => compileCoproducerProposal({ document, response: candidate({ rationale: 'X:1\nK:C\nCDEF|GABc' }) }),
    error => error instanceof HttpError && error.code === 'coproducer_response_invalid' && /unsupported generated ABC/.test(error.message)
  );
});

test('response reuse guard catches 5, 6, and 7-word lyric fragments in nested visible fields', () => {
  const lyricLine = 'crimson static keeps the old receiver breathing softly tonight';
  const fragments = [
    'keeps the old receiver breathing',
    'static keeps the old receiver breathing',
    'crimson static keeps the old receiver breathing'
  ];
  const targets = [
    value => ({ summary: `A short phrase: ${value}; keep the arrangement steady.` }),
    value => ({ rationale: `The direction fits: ${value}; retain the current pulse.` }),
    value => ({ assumptions: [`The note says ${value} in passing.`] }),
    value => ({ questions: [`Should the part imply ${value} at the transition?`] }),
    value => ({ warnings: [`Avoid repeating ${value} in the final note.`] }),
    value => ({ operations: [setField('plan', null, 'notes', `Keep this note near ${value}.`)] }),
    value => ({ operations: [setField('section_instance', instanceId, 'treatment', `For this treatment, ${value} remains out of bounds.`)] })
  ];
  for (let index = 0; index < targets.length; index += 1) {
    const document = sampleDocument();
    document.sectionDefinitions[0].lyricsText = lyricLine;
    const fragment = fragments[index % fragments.length];
    const response = candidate(targets[index](fragment));
    assert.throws(
      () => compileCoproducerProposal({ document, response }),
      error => error instanceof HttpError
        && error.status === 502
        && error.code === 'coproducer_response_invalid'
        && !error.message.includes(fragment)
    );
  }
});

test('Foundry rejects a saved lyric fragment in the user message before token acquisition', async () => {
  const lyricLine = 'crimson static keeps the old receiver breathing softly tonight';
  const fragment = 'static keeps the old receiver breathing';
  const requestSource = source();
  requestSource.plan.currentRevision.document.sectionDefinitions[0].lyricsText = lyricLine;
  let credentialCalls = 0;
  let fetchCalls = 0;
  let caught;
  try {
    await invokeFoundryCoproducer({
      request: { message: `Keep this intact: ${fragment}, and make the bridge quieter.` },
      source: requestSource
    }, {
      endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
      deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
      credential: { async getToken() { credentialCalls += 1; return { token: 'must-not-be-requested' }; } },
      fetchImpl: async () => { fetchCalls += 1; }
    });
  } catch (error) { caught = error; }
  assert.ok(caught instanceof HttpError);
  assert.equal(caught.status, 400);
  assert.equal(caught.code, 'coproducer_preflight_not_dispatched');
  assert.equal(caught.details.admissionCause, 'coproducer_message_contains_saved_lyrics');
  assert.equal(caught.details.notDispatched, true);
  assert.equal(caught.message.includes(fragment), false);
  assert.equal(credentialCalls, 0);
  assert.equal(fetchCalls, 0);
});

test('compiler supports the eight bounded Step 7 proposal cases with visible deterministic diffs', () => {
  const recurrenceBefore = sampleDocument();
  recurrenceBefore.sectionInstances.push({
    id: secondInstanceId, sectionDefinitionId: definitionId, order: 2, occurrence: 2, treatment: 'current second pass'
  });
  const recurrence = compileCoproducerProposal({
    document: recurrenceBefore,
    idSeed: messageId,
    response: candidate({ operations: [
      setField('section_instance', instanceId, 'treatment', 'small first pass', true),
      setField('section_instance', secondInstanceId, 'treatment', 'heavier second pass', true),
      { type: 'add_occurrence', sectionDefinitionId: definitionId, afterInstanceId: secondInstanceId, treatment: 'huge final pass', preserveMelody: true }
    ] })
  });
  assert.equal(recurrence.afterDocument.sectionInstances.length, 3);
  assert.deepEqual(recurrence.afterDocument.sectionInstances.map(item => item.occurrence), [1, 2, 3]);
  assert.deepEqual(recurrence.afterDocument.sectionInstances.map(item => item.order), [1, 2, 3]);
  assert.deepEqual(recurrence.afterDocument.sectionInstances.map(item => item.treatment), ['small first pass', 'heavier second pass', 'huge final pass']);
  assert.ok(recurrence.afterDocument.sectionInstances.every(item => item.preserveMelody === true));
  assert.equal(recurrence.operations[2].instanceId, recurrence.afterDocument.sectionInstances[2].id);
  assert.notEqual(recurrence.operations[2].instanceId, messageId);
  assert.equal(recurrence.afterDocument.sectionDefinitions[0].lyricsText, recurrenceBefore.sectionDefinitions[0].lyricsText);
  assert.deepEqual(recurrence.afterDocument.sectionDefinitions[0].abc, recurrenceBefore.sectionDefinitions[0].abc);

  const preview = compileCoproducerProposal({
    document: sampleDocument(), context: previewContext(),
    response: candidate({ operations: [
      { type: 'add_preview_direction', slot: 'B', sectionInstanceId: null, keepTraits: ['groove'], changeTraits: [], note: 'Overall direction: B is the closest reference.' },
      { type: 'add_preview_direction', slot: 'A', sectionInstanceId: null, keepTraits: ['groove'], changeTraits: ['transition'], note: 'Use A as a separate ending reference.' }
    ] })
  });
  assert.deepEqual(preview.afterDocument.previewDirections.map(item => item.candidateId), [previewBId, previewAId]);
  assert.deepEqual(preview.afterDocument.previewDirections.map(item => item.status), ['direction_only', 'direction_only']);
  assert.deepEqual(preview.operations.map(item => item.candidateSlot), ['B', 'A']);
  assert.equal(Object.hasOwn(preview.afterDocument.previewDirections[0], 'audioAssetId'), false);

  const lyricsBefore = multiSectionDocument();
  const lyrics = compileCoproducerProposal({
    document: lyricsBefore,
    response: candidate({ operations: [setField('section_definition', verseDefinitionId, 'lyricsState', 'unresolved')] })
  });
  assert.equal(lyrics.afterDocument.sectionDefinitions.find(item => item.id === verseDefinitionId).lyricsState, 'unresolved');
  assert.equal(Object.hasOwn(lyrics.afterDocument.sectionDefinitions.find(item => item.id === verseDefinitionId), 'lyricsText'), false);
  assert.deepEqual(lyrics.afterDocument.sectionInstances, lyricsBefore.sectionInstances);
  assert.deepEqual(lyrics.operations.map(item => item.field), ['lyricsState']);

  const inspirationContext = {
    kind: 'audio_region', id: regionId,
    audioRegion: { id: regionId, intent: 'inspiration', inspirationRole: 'guitar_tone' }
  };
  const inspiration = compileCoproducerProposal({
    document: sampleDocument(), context: inspirationContext,
    response: candidate({ operations: [{ type: 'attach_inspiration', audioRegionId: regionId, role: 'guitar_tone' }] })
  });
  assert.deepEqual(inspiration.afterDocument.inspirations, [{ audioRegionId: regionId, role: 'guitar_tone', mode: 'reference_only' }]);
  assert.equal(inspiration.operations[0].mode, 'reference_only');

  const bassAndEnding = compileCoproducerProposal({
    document: sampleDocument(), context: previewContext('preview_candidate'),
    response: candidate({ operations: [{
      type: 'add_preview_direction', slot: 'B', sectionInstanceId: instanceId,
      keepTraits: ['riff_character', 'groove'], changeTraits: ['bass_movement', 'transition'],
      note: 'Simplify the bass and use a harder stop.'
    }] })
  });
  assert.deepEqual(bassAndEnding.operations[0].keepTraits, ['riff_character', 'groove']);
  assert.deepEqual(bassAndEnding.operations[0].changeTraits, ['bass_movement', 'transition']);
  assert.equal(bassAndEnding.operations[0].candidateId, previewBId);

  const orderBefore = multiSectionDocument();
  const order = compileCoproducerProposal({
    document: orderBefore,
    response: candidate({ operations: [{ type: 'reorder_occurrence', instanceId: heavyInstanceId, toOrder: 4 }] })
  });
  assert.deepEqual(order.afterDocument.sectionInstances.map(item => item.id), [instanceId, secondInstanceId, verseInstanceId, heavyInstanceId]);
  assert.deepEqual(order.operations.map(item => item.type), ['reorder_occurrence']);

  const widen = compileCoproducerProposal({
    document: multiSectionDocument(),
    response: candidate({ operations: [setField('section_instance', secondInstanceId, 'treatment', 'Keep it intimate; make this next occurrence a little wider, without becoming a huge chorus.')] })
  });
  assert.equal(widen.afterDocument.sectionInstances[2].treatment, 'Keep it intimate; make this next occurrence a little wider, without becoming a huge chorus.');
  assert.deepEqual(widen.operations.map(item => item.field), ['treatment']);

  const boundedInterpretation = compileCoproducerProposal({
    document: sampleDocument(),
    response: candidate({
      assumptions: ['I interpret heavier as modest low-end weight and sharper accents, keeping the arrangement restrained.'],
      operations: [setField('section_instance', instanceId, 'treatment', 'Add modest low-end weight and sharper accents; keep the section restrained.')]
    })
  });
  assert.match(boundedInterpretation.assumptions[0], /interpret heavier/);
  assert.match(boundedInterpretation.operations[0].value, /restrained/);
});

test('hard-locked sections protect definition fields and require explicit melody preservation for treatment or additions', () => {
  const locked = sampleDocument();
  locked.sectionDefinitions[0].preserveState = 'hard_lock';
  assert.throws(() => compileCoproducerProposal({
    document: locked,
    response: candidate({ operations: [setField('section_definition', definitionId, 'style', 'rewrite locked style')] })
  }), error => error instanceof HttpError && error.code === 'coproducer_response_invalid');
  assert.throws(() => compileCoproducerProposal({
    document: locked,
    response: candidate({ operations: [setField('section_instance', instanceId, 'treatment', 'make it bigger')] })
  }), error => error instanceof HttpError && error.code === 'coproducer_response_invalid');
  assert.throws(() => compileCoproducerProposal({
    document: locked, idSeed: messageId,
    response: candidate({ operations: [{
      type: 'add_occurrence', sectionDefinitionId: definitionId, afterInstanceId: instanceId,
      treatment: 'same melody', preserveMelody: null
    }] })
  }), error => error instanceof HttpError && error.code === 'coproducer_response_invalid');

  const allowed = compileCoproducerProposal({
    document: locked, idSeed: messageId,
    response: candidate({ operations: [
      setField('section_instance', instanceId, 'treatment', 'make the same melody feel heavier', true),
      { type: 'add_occurrence', sectionDefinitionId: definitionId, afterInstanceId: instanceId, treatment: 'same melody, larger dynamics', preserveMelody: true }
    ] })
  });
  assert.ok(allowed.afterDocument.sectionInstances.every(item => item.preserveMelody === true));
});

test('proposal route persists the unchanged user message and returns a validated proposal without applying it', async () => {
  const exactMessage = 'B is closest, but keep the groove and add one same-melody chorus return.  ';
  const observed = {};
  const request = started(exactMessage);
  request.source.context = previewContext();
  request.message.context = { kind: 'preview_set', id: previewSetId };
  const repository = {
    async getSong(id) { assert.equal(id, songId); return { id }; },
    async beginCoproducerRequest(input) { observed.started = input; return request; },
    async saveCoproducerProposal(input) {
      observed.saved = input;
      return {
        thread: { id: threadId, songId },
        message: { id: proposalId, threadId, role: 'assistant', kind: 'proposal', content: input.assistantContent },
        proposal: { id: proposalId, status: 'proposed', providerUsage: input.providerUsage, providerDeployment: input.providerDeployment, beforeDocument: input.compiled.beforeDocument, afterDocument: input.compiled.afterDocument }
      };
    },
    async applyCoproducerProposal() { throw new Error('proposal creation must not apply a revision'); }
  };
  let modelCalls = 0;
  const result = await dispatchCoproducerAndDrain({
    method: 'POST',
    pathname: `/v1/songs/${songId}/coproducer/proposals`,
    body: { baseRevisionId: revisionId, message: exactMessage, context: { kind: 'preview_set', id: previewSetId } }
  }, repository, { propose: async ({ request, source: proposalSource }) => {
    modelCalls += 1;
    assert.equal(request.message, exactMessage);
    assert.equal(proposalSource.context.id, previewSetId);
    return {
      structuredProposal: candidate({ operations: [
        { type: 'add_occurrence', sectionDefinitionId: definitionId, afterInstanceId: instanceId, treatment: 'same melody, broader return', preserveMelody: true },
        { type: 'add_preview_direction', slot: 'B', sectionInstanceId: null, keepTraits: ['groove'], changeTraits: ['transition'], note: 'Use the closest candidate while retaining the groove.' }
      ] }),
      providerUsage: { inputTokens: 123, outputTokens: 456, totalTokens: 579 },
      providerDeployment: 'serviceroad-coproducer-luna'
    };
  } });
  assert.equal(modelCalls, 1);
  assert.equal(observed.started.message, exactMessage);
  assert.equal(observed.saved.baseRevisionId, revisionId);
  assert.deepEqual(observed.saved.providerUsage, { inputTokens: 123, outputTokens: 456, totalTokens: 579 });
  assert.equal(observed.saved.providerDeployment, 'serviceroad-coproducer-luna');
  assert.equal(result.status, 200);
  assert.equal(result.body.proposal.status, 'proposed');
  assert.deepEqual(result.body.proposal.providerUsage, { inputTokens: 123, outputTokens: 456, totalTokens: 579 });
  assert.equal(result.body.messages[0].content, exactMessage);
  assert.notDeepEqual(result.body.proposal.beforeDocument, result.body.proposal.afterDocument);
  assert.equal(result.body.proposal.afterDocument.sectionInstances.length, 2);
  assert.equal(result.body.proposal.afterDocument.sectionInstances[1].id, stableUuid(`${messageId}:coproducer-occurrence:0`));
  assert.equal(result.body.proposal.afterDocument.previewDirections[0].candidateId, previewBId);
});

test('Take review proposal gives provider and saved history the same immutable review and lineage snapshot', async () => {
  const exactReview = {
    evaluationId, takeId, evaluator: 'service-road-workstation', savedAt: '2026-09-25T00:00:00.000Z',
    contentSha256: 'f'.repeat(64), review: { rating: 'maybe', worked: ['slow pulse'], needsWork: ['ending'], note: 'Keep the refrain. Change the final stop.' }
  };
  const reviewContext = {
    kind: 'take', id: takeId, take: { id: takeId, generationId: proposalId, generationStatus: 'succeeded', audioDurationMs: 81919 },
    takeReview: exactReview,
    sourceCommit: { id: commitId, manifestSha256: 'a'.repeat(64), planRevisionId: revisionId, planRevisionNumber: 4 },
    sourcePlanMetadata: { sectionDefinitions: [{ id: definitionId, name: 'Chorus A', kind: 'industrial refrain' }], sectionInstances: [{ id: instanceId, sectionDefinitionId: definitionId, order: 1 }] }
  };
  const request = started('Change only the ending as described in my review.');
  request.message.context = reviewContext;
  request.source.context = reviewContext;
  request.source.plan.currentRevision.id = nextRevisionId;
  request.source.lyricSafetyContext = sampleDocument();
  const observed = {};
  const repository = {
    async getSong() { return { id: songId }; },
    async beginCoproducerRequest(input) {
      observed.input = input;
      return request;
    },
    async saveCoproducerProposal(input) {
      observed.saved = input;
      return {
        thread: { id: threadId, songId }, message: { id: proposalId, role: 'assistant', kind: 'proposal', content: input.assistantContent },
        proposal: { id: proposalId, status: 'proposed', keep: input.compiled.keep, noChange: input.compiled.noChange, operations: input.compiled.operations }
      };
    },
    async applyCoproducerProposal() { throw new Error('proposal creation must not apply a Plan revision'); }
  };
  let providerSnapshot;
  const result = await dispatchCoproducerAndDrain({
    method: 'POST', pathname: `/v1/songs/${songId}/coproducer/proposals`,
    body: { baseRevisionId: nextRevisionId, message: request.message.content, context: { kind: 'take', id: takeId, evaluationId } }
  }, repository, { propose: async ({ request: proposalRequest, source: proposalSource }) => {
    providerSnapshot = proposalSource.context;
    assert.equal(proposalRequest.context.evaluationId, evaluationId);
    assert.equal(proposalSource.plan.currentRevision.id, nextRevisionId);
    assert.deepEqual(proposalSource.context.takeReview, exactReview);
    assert.equal(proposalSource.context.sourceCommit.manifestSha256, 'a'.repeat(64));
    assert.equal(Object.hasOwn(proposalSource.context, 'audioBytes'), false);
    return candidate({ keep: ['Keep the slow pulse.'], noChange: ['Do not alter the refrain.'], operations: [setField('section_instance', instanceId, 'treatment', 'Give the final stop more weight.')] });
  } });
  assert.deepEqual(observed.input.context, { kind: 'take', id: takeId, evaluationId });
  assert.deepEqual(result.body.messages[0].context, reviewContext);
  assert.deepEqual(providerSnapshot, reviewContext);
  assert.deepEqual(result.body.proposal.keep, ['Keep the slow pulse.']);
  assert.deepEqual(result.body.proposal.noChange, ['Do not alter the refrain.']);
  assert.match(result.body.messages[1].content, /KEEP/);
  assert.match(result.body.messages[1].content, /CHANGE \(proposed Plan edits\)/);
  assert.match(result.body.messages[1].content, /NO CHANGE/);
  assert.equal(observed.saved.baseRevisionId, nextRevisionId);
  assert.equal(observed.saved.compiled.operations.length, 1);
});

test('stale or wrong-song contexts fail before model invocation', async () => {
  let calls = 0;
  const repository = {
    async getSong() { return { id: songId }; },
    async beginCoproducerRequest() { return { stale: true, currentRevision: { id: '295f266f-9921-4dd6-a294-9d5d49b65fd5' } }; }
  };
  await errorStatus(dispatchCoproducerRoute({ method: 'POST', pathname: `/v1/songs/${songId}/coproducer/proposals`, body: { baseRevisionId: revisionId, message: 'Change the groove.' } }, repository, { propose: async () => { calls += 1; } }), 409, 'stale_plan_revision');
  assert.equal(calls, 0);

  repository.beginCoproducerRequest = async () => ({ invalidContext: true });
  await errorStatus(dispatchCoproducerRoute({ method: 'POST', pathname: `/v1/songs/${songId}/coproducer/proposals`, body: { baseRevisionId: revisionId, message: 'Change the groove.', context: { kind: 'section_definition', id: definitionId } } }, repository, { propose: async () => { calls += 1; } }), 404, 'coproducer_context_not_found');
  assert.equal(calls, 0);
});

test('failed model responses leave a user-visible failure notice and do not create a proposal', async () => {
  const notices = [];
  let saved = false;
  const repository = {
    async getSong() { return { id: songId }; },
    async beginCoproducerRequest() { return started(); },
    async recordCoproducerNotice(input) { notices.push(input); },
    async saveCoproducerProposal() { saved = true; }
  };
  await failedWorkerRequest({ method: 'POST', pathname: `/v1/songs/${songId}/coproducer/proposals`, body: { baseRevisionId: revisionId, message: 'Change the arrangement.' } }, repository, async () => { throw new HttpError(503, 'coproducer_not_configured', 'missing configuration'); }, 'coproducer_not_configured');
  assert.ok(notices.every(notice => notice.threadId === threadId));
  assert.match(notices[0].content, /Your request is saved/);
  assert.equal(notices.at(-1).context.coproducerProposalOutcome.error.code, 'coproducer_not_configured');
  assert.equal(saved, false);
});

test('history, explicit apply, and dismissal routes keep proposal resolution separate', async () => {
  const calls = [];
  const repository = {
    async getSong() { return { id: songId }; },
    async getCoproducerHistory() { return { thread: { id: threadId, songId }, messages: [], proposals: [] }; },
    async listConversationAudioRecords() { return []; },
    async applyCoproducerProposal(input) { calls.push(['apply', input]); return { proposal: { id: proposalId, status: 'applied' }, plan: { songId, currentRevision: { id: nextRevisionId, revisionNumber: 5, parentRevisionId: revisionId } }, message: { kind: 'disposition' } }; },
    async dismissCoproducerProposal(input) { calls.push(['dismiss', input]); return { proposal: { id: proposalId, status: 'dismissed' }, message: { kind: 'disposition' } }; }
  };
  const history = await dispatchCoproducerRoute({ method: 'GET', pathname: `/v1/songs/${songId}/coproducer/history` }, repository);
  assert.deepEqual(history.body.proposals, []);
  const applied = await dispatchCoproducerRoute({ method: 'POST', pathname: `/v1/coproducer/proposals/${proposalId}/apply`, body: { baseRevisionId: revisionId } }, repository);
  assert.equal(applied.body.proposal.status, 'applied');
  assert.equal(applied.body.plan.currentRevision.revisionNumber, 5);
  assert.equal(applied.body.plan.currentRevision.parentRevisionId, revisionId);
  const dismissed = await dispatchCoproducerRoute({ method: 'POST', pathname: `/v1/coproducer/proposals/${proposalId}/dismiss`, body: { message: 'Not this time.' } }, repository);
  assert.equal(dismissed.body.proposal.status, 'dismissed');
  assert.deepEqual(calls, [
    ['apply', { proposalId, baseRevisionId: revisionId }],
    ['dismiss', { proposalId, message: 'Not this time.' }]
  ]);
});

test('Foundry provider is injectable and sends a keyless Responses API request with strict bounded output', async () => {
  let requestUrl;
  let requestOptions;
  let tokenScope;
  let observedTimeoutMs;
  const expected = candidate();
  const result = await invokeFoundryCoproducer({ request: { message: 'Tighten the refrain.' }, source: source() }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
    timeoutMs: 345000,
    timeoutSignal: ms => { observedTimeoutMs = ms; return AbortSignal.timeout(ms); },
    credential: { async getToken(scope) { tokenScope = scope; return { token: 'test-bearer-token' }; } },
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(JSON.stringify({
        status: 'completed',
        id: 'resp_composition_receipt_test',
        model: 'serviceroad-coproducer-luna',
        output_text: JSON.stringify(expected),
        usage: { input_tokens: 1200, output_tokens: 420, total_tokens: 1620, input_tokens_details: { cached_tokens: 800 } },
        output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: 'must never persist this' }] }]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(tokenScope, 'https://ai.azure.com/.default');
  assert.equal(requestUrl, 'https://<ai-resource>.services.ai.azure.com/openai/v1/responses');
  assert.equal(requestOptions.headers.authorization, 'Bearer test-bearer-token');
  assert.equal(observedTimeoutMs, 345000);
  assert.equal(requestOptions.redirect, 'error');
  assert.equal(requestOptions.signal.aborted, false);
  assert.equal(Object.hasOwn(requestOptions.headers, 'api-key'), false);
  const request = JSON.parse(requestOptions.body);
  assert.equal(request.model, 'serviceroad-coproducer-luna');
  assert.equal(request.reasoning.effort, 'max');
  assert.equal(request.max_output_tokens, 32768);
  assert.equal(request.store, false);
  assert.equal(request.text.format.type, 'json_schema');
  assert.equal(request.text.format.strict, true);
  assert.deepEqual(result.structuredProposal, expected);
  const { diagnostics, requestCapacity, inputTokenObservation, ...providerUsage } = result.providerUsage;
  const wireHash = createHash('sha256').update(requestOptions.body).digest('hex');
  assert.equal(requestCapacity.wireRequestSha256, wireHash);
  assert.equal(requestCapacity.requestEnvelopeBytes, Buffer.byteLength(requestOptions.body));
  assert.equal(requestCapacity.requestEnvelopeMaxBytes, 16 * 1024 * 1024);
  assert.equal(requestCapacity.bytesAreTokens, false);
  assert.equal(requestCapacity.input.tokens, null);
  assert.equal(requestCapacity.input.targetEnforced, false);
  assert.equal(requestCapacity.quota.guaranteed, false);
  assert.equal(requestCapacity.model.verification, 'deployment_observed');
  assert.equal(requestCapacity.model.verifiedModel, 'gpt-6-luna');
  assert.equal(inputTokenObservation.wireRequestSha256, wireHash);
  assert.equal(inputTokenObservation.inputTokens, 1200);
  assert.equal(inputTokenObservation.measurement, 'provider_reported_after_response');
  assert.equal(inputTokenObservation.preDispatchInputTargetEnforced, false);
  const { requestCapacity: publicCapacity, ...requested } = providerUsage.requested;
  assert.equal(publicCapacity.requestEnvelopeBytes, Buffer.byteLength(requestOptions.body));
  assert.equal(publicCapacity.bytesAreTokens, false);
  assert.equal(publicCapacity.inputTokenCountVerified, false);
  providerUsage.requested = requested;
  assert.deepEqual(providerUsage, {
      inputTokens: 1200,
      outputTokens: 420,
      totalTokens: 1620,
      requested: { deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max', maxOutputTokens: 32768, store: false },
      reported: {
        model: 'serviceroad-coproducer-luna',
        responseId: 'resp_composition_receipt_test',
        usage: { inputTokens: 1200, outputTokens: 420, totalTokens: 1620, cachedInputTokens: 800 }
      }
  });
  assert.equal(diagnostics.attemptCount, 1);
  assert.equal(diagnostics.httpStatus, 200);
  assert.equal(result.providerDeployment, 'serviceroad-coproducer-luna');
});

test('composition edit sends a compact plan projection while preserving the complete selected and neighbor score packet', async () => {
  const requestMessage = 'Change the guitar upper acoustic notes to add tension.';
  const fullSource = compositionProviderSource();
  const expectedCompositionContext = structuredClone(fullSource.context.compositionContext);
  let modelInput;
  let requestHeaders;
  await invokeFoundryCoproducer({
    request: { message: requestMessage, context: { kind: 'section_instance', id: instanceId } },
    source: fullSource,
    diagnostic: { messageId, correlationId: '77777777-7777-4777-8777-777777777777' }
  }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
    credential: { async getToken() { return { token: 'test-token' }; } },
    fetchImpl: async (_url, options) => {
      requestHeaders = options.headers;
      modelInput = JSON.parse(JSON.parse(options.body).input[0].content[0].text);
      return new Response(JSON.stringify({ model: 'gpt-6-luna-2026-09-22', status: 'completed', output_text: JSON.stringify(candidate()), usage: { input_tokens: 1200, output_tokens: 420 } }), {
        status: 200, headers: { 'content-type': 'application/json', 'apim-request-id': 'provider-response-1' }
      });
    }
  });
  assert.equal(requestHeaders['x-ms-client-request-id'], '77777777-7777-4777-8777-777777777777');
  assert.equal(modelInput.plan.id, planId);
  assert.equal(modelInput.plan.currentRevision.id, revisionId);
  assert.equal(modelInput.plan.currentRevision.document.sectionDefinitions[0].preserveState, 'hard_lock');
  assert.equal(modelInput.plan.currentRevision.document.sectionInstances[0].preserveMelody, true);
  assert.equal(modelInput.plan.currentRevision.document.composition.motifs[0].id, 'shared-motif-1');
  assert.equal(Object.hasOwn(modelInput.plan.currentRevision.document, 'unrelatedFullPlanMarker'), false);
  assert.equal(Object.hasOwn(modelInput.plan.currentRevision.document.composition, 'unrelatedFullScoreMarker'), false);
  assert.deepEqual(modelInput.context.compositionContext, expectedCompositionContext);
  assert.deepEqual(modelInput.context.section, {
    id: instanceId,
    sectionDefinitionId: definitionId,
    order: 1,
    occurrence: 1,
    treatment: 'hold the reveal back',
    preserveMelody: true
  });
  assert.equal(modelInput.context.compositionContext.events[0].eventId, 'event-upper-25-1');
  assert.deepEqual(modelInput.context.compositionContext.harmony[0].voicingMidi, [50, 57, 62, 65]);
  assert.equal(modelInput.context.compositionContext.neighbor.events[0].eventId, 'event-neighbor-29-1');
  assert.equal(modelInput.context.compositionContext.neighbor.notationExcerpt.includes('V:electric'), true);
});

test('Foundry 429 preserves safe diagnostics and rate-limit semantics with exactly one outbound request', async () => {
  const requestMessage = 'Change the guitar note choices.';
  const correlationId = '88888888-8888-4888-8888-888888888888';
  let fetchCalls = 0;
  let caught;
  let logText = '';
  const originalWrite = process.stderr.write;
  process.stderr.write = function (chunk) { logText += String(chunk); return true; };
  try {
    await invokeFoundryCoproducer({
      request: { message: requestMessage }, source: source(), diagnostic: { messageId, correlationId }
    }, {
      endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
      deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
      credential: { async getToken() { return { token: 'test-token' }; } },
      fetchImpl: async (_url, options) => {
        fetchCalls += 1;
        assert.equal(options.headers['x-ms-client-request-id'], correlationId);
        return new Response(JSON.stringify({ error: { code: 'RateLimitExceeded', type: 'rate_limit_error', message: requestMessage } }), {
          status: 429,
          headers: {
            'content-type': 'application/json',
            'apim-request-id': 'provider-429-1',
            'x-ratelimit-limit-tokens': '100000',
            'x-ratelimit-remaining-tokens': '0',
            'retry-after-ms': '2500'
          }
        });
      }
    });
  } catch (error) { caught = error; }
  finally { process.stderr.write = originalWrite; }
  assert.ok(caught instanceof HttpError);
  assert.equal(caught.status, 429);
  assert.equal(caught.code, 'coproducer_rate_limited');
  assert.equal(caught.details.messageId, messageId);
  assert.equal(caught.details.correlationId, correlationId);
  assert.equal(caught.details.providerRequestId, 'provider-429-1');
  assert.equal(caught.details.attemptCount, 1);
  assert.equal(caught.details.retryAfterMs, 2500);
  assert.equal(caught.details.rateLimitHeaders['x-ratelimit-limit-tokens'], '100000');
  assert.equal(caught.details.rateLimitHeaders['x-ratelimit-remaining-tokens'], '0');
  assert.equal(caught.details.rateLimitHeaders['x-ratelimit-limit-requests'], null);
  assert.equal(fetchCalls, 1);
  assert.equal(logText.includes(requestMessage), false);
  assert.equal(logText.includes('test-token'), false);
  assert.match(logText, /"attemptCount":1/);
  assert.match(logText, /"providerRequestId":"provider-429-1"/);
  assert.match(logText, /"code":"RateLimitExceeded"/);
  assert.match(logText, /omitted because it echoed request context/);
});

test('Foundry provider 5xx and request timeout have distinct safe errors without retry', async () => {
  const cases = [
    {
      name: 'provider 5xx',
      expectedStatus: 502,
      expectedCode: 'coproducer_provider_failure',
      fetchImpl: async () => new Response(JSON.stringify({ error: { code: 'ServiceUnavailable', message: 'Try later.' } }), {
        status: 503, headers: { 'content-type': 'application/json', 'apim-request-id': 'provider-503-1' }
      })
    },
    {
      name: 'request timeout',
      expectedStatus: 504,
      expectedCode: 'coproducer_timeout',
      fetchImpl: async () => { const error = new Error('synthetic timeout'); error.name = 'TimeoutError'; throw error; }
    }
  ];
  for (const item of cases) {
    let fetchCalls = 0;
    let caught;
    try {
      await invokeFoundryCoproducer({ request: { message: 'Keep the groove.' }, source: source(), diagnostic: { messageId } }, {
        endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
        deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
        credential: { async getToken() { return { token: 'test-token' }; } },
        fetchImpl: async (...args) => { fetchCalls += 1; return item.fetchImpl(...args); }
      });
    } catch (error) { caught = error; }
    assert.ok(caught instanceof HttpError, item.name);
    assert.equal(caught.status, item.expectedStatus, item.name);
    assert.equal(caught.code, item.expectedCode, item.name);
    assert.equal(caught.details.attemptCount, 1, item.name);
    assert.equal(fetchCalls, 1, item.name);
  }
});

test('Coproducer route exposes proposal validation separately and never applies invalid operations', async () => {
  const savedNotices = [];
  let diagnostic;
  const repository = {
    async getSong() { return { id: songId }; },
    async beginCoproducerRequest() { return started('Change the refrain style.'); },
    async recordCoproducerNotice(input) { savedNotices.push(input); },
    async saveCoproducerProposal() { assert.fail('invalid operations must not be saved'); },
    async applyCoproducerProposal() { assert.fail('invalid operations must not apply'); }
  };
  const caught = await failedWorkerRequest({
      method: 'POST',
      pathname: `/v1/songs/${songId}/coproducer/proposals`,
      body: { baseRevisionId: revisionId, message: 'Change the refrain style.', context: { kind: 'section_instance', id: instanceId } }
    }, repository, async input => {
        diagnostic = input.diagnostic;
        return candidate({ operations: [setField('section_instance', secondInstanceId, 'treatment', 'invalid unknown occurrence')] });
      }, 'coproducer_invalid_proposal');
  assert.equal(caught.code, 'coproducer_invalid_proposal');
  assert.equal(caught.details.messageId, messageId);
  assert.equal(caught.details.correlationId, diagnostic.correlationId);
  assert.equal(caught.details.attemptCount, 1);
  assert.ok(savedNotices.some(notice => notice.context?.coproducerProposalAdmission));
  assert.equal(savedNotices.at(-1).context.coproducerProposalOutcome.error.code, 'coproducer_invalid_proposal');
});

test('Foundry timeout is bounded and invalid timeout settings fail before authentication', async () => {
  let credentialCalls = 0;
  let fetchCalls = 0;
  await preflightStatus(invokeFoundryCoproducer({ request: {}, source: {} }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
    timeoutMs: 29999,
    credential: { async getToken() { credentialCalls += 1; return { token: 'unused' }; } },
    fetchImpl: async () => { fetchCalls += 1; }
  }), 503, 'coproducer_not_configured');
  assert.equal(credentialCalls, 0);
  assert.equal(fetchCalls, 0);
});

test('Foundry input recursively omits lyric text, redacts lyric fragments in non-lyric fields, and preserves lyricsState', async () => {
  const secrets = [
    'PLAN_LYRICS_SECRET_7d0c', 'PREVIEW_LYRICS_SECRET_8492', 'SNAPSHOT_LYRICS_SECRET_03ef',
    'ABC_SECRET_1441', 'CANDIDATE_PROMPT_SECRET_63bc', 'CANDIDATE_LYRICS_SECRET_52ac',
    'TAKE_PROMPT_SECRET_9ce1', 'NESTED_PROMPT_SECRET_bf27'
  ];
  const savedLyricLine = 'crimson static keeps the old receiver breathing softly tonight';
  const lyricFragments = [
    'keeps the old receiver breathing',
    'static keeps the old receiver breathing',
    'crimson static keeps the old receiver breathing'
  ];
  const sensitiveSource = {
    song: { id: songId, name: `Song title ${lyricFragments[1]} after midnight` },
    plan: { id: planId, currentRevision: { id: revisionId, document: {
      sectionDefinitions: [{
        id: definitionId, lyricsState: 'approved', lyricsText: savedLyricLine,
        abc: { state: 'approved', text: secrets[3] },
        musicalNotes: `Saved direction ${lyricFragments[0]} should be redacted.`,
        nested: { lyricText: secrets[0], compiledPrompt: secrets[7] }
      }],
      notes: `Plan note contains ${lyricFragments[2]} near the end.`
    } } },
    context: {
      kind: 'take', id: takeId,
      takeReview: { evaluationId, contentSha256: 'f'.repeat(64), review: { rating: 'maybe', note: `Keep this: ${lyricFragments[1]}` } },
      sourceCommit: { id: commitId, manifestSha256: 'a'.repeat(64), planRevisionId: revisionId, planRevisionNumber: 4 },
      sourcePlanMetadata: { sectionDefinitions: [{ id: definitionId, name: 'Chorus A' }] },
      waveformBytes: secrets[6],
      audioRegion: { id: regionId, label: `Region label ${lyricFragments[2]} selected by the producer` },
      previewSet: {
        context: {
          requestContext: { lyrics: secrets[1], compiledPrompt: secrets[7] },
          sectionSnapshot: { lyricsText: secrets[2] },
          abc: { text: secrets[3] }
        },
        candidates: [{
          id: previewAId, status: 'succeeded', lyrics: secrets[5],
          compiledRequest: { options: { lyrics: secrets[5], abc: secrets[3] } },
          prompt: secrets[4], nested: { generationPrompt: secrets[7] }
        }],
        take: { id: proposalId, status: 'succeeded', prompt: secrets[6] }
      }
    }
  };
  sensitiveSource.lyricSafetyContext = { sectionDefinitions: [{ lyricsText: savedLyricLine }] };
  let modelInput;
  await invokeFoundryCoproducer({ request: { message: 'Use the candidate for the groove.' }, source: sensitiveSource }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
    credential: { async getToken() { return { token: 'test-token' }; } },
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      modelInput = body.input[0].content[0].text;
      return new Response(JSON.stringify({ model: 'gpt-6-luna-2026-09-22', status: 'completed', output_text: JSON.stringify(candidate()), usage: { input_tokens: 9, output_tokens: 7 } }), {
        status: 200, headers: { 'content-type': 'application/json' }
      });
    }
  });
  for (const secret of secrets) assert.equal(modelInput.includes(secret), false, `leaked ${secret}`);
  for (const fragment of lyricFragments) assert.equal(modelInput.includes(fragment), false, 'saved lyric fragment survived context redaction');
  assert.equal(modelInput.includes(savedLyricLine), false);
  assert.equal(modelInput.includes('[redacted]'), true);
  assert.match(modelInput, /"evaluationId":"84a0169a-a33b-43fb-8564-1ae3d7996cda"/);
  assert.match(modelInput, /"manifestSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"/);
  assert.equal(modelInput.includes('waveformBytes'), false);
  assert.match(modelInput, /"lyricsState":"approved"/);
  for (const forbiddenKey of ['lyricsText', 'compiledRequest', 'generationPrompt', 'abc"', '"prompt"']) {
    assert.equal(modelInput.includes(forbiddenKey), false, `leaked key ${forbiddenKey}`);
  }
  assert.equal(Object.hasOwn(redactCoproducerModelContext({ lyricsText: 'hidden', lyricsState: 'open' }), 'lyricsText'), false);
  assert.equal(redactCoproducerModelContext({ lyricsState: 'open' }).lyricsState, 'open');
});

test('Foundry response must be completed and cannot include incomplete details', async () => {
  async function withResponse(result) {
    return invokeFoundryCoproducer({ request: { message: 'Keep the groove.' }, source: source() }, {
      endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
      deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
      credential: { async getToken() { return { token: 'test-token' }; } },
      fetchImpl: async () => new Response(JSON.stringify({ model: 'gpt-6-luna-2026-09-22', ...result }), { status: 200, headers: {
        'content-type': 'application/json',
        'apim-request-id': 'azure-request-test',
        'x-ratelimit-limit-tokens': '100000',
        'x-ratelimit-remaining-tokens': '83000'
      } })
    });
  }
  let exhaustedError;
  try {
    await withResponse({
      id: 'resp_output_exhausted_test',
      model: 'gpt-6-luna-2026-09-22',
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output_text: '',
      usage: {
        input_tokens: 24144,
        output_tokens: 32768,
        output_tokens_details: { reasoning_tokens: 31000 },
        total_tokens: 56912
      }
    });
  } catch (error) { exhaustedError = error; }
  assert.ok(exhaustedError instanceof HttpError);
  assert.equal(exhaustedError.status, 502);
  assert.equal(exhaustedError.code, 'coproducer_output_exhausted');
  assert.match(exhaustedError.message, /reasoning\/output limit before completing a proposal/);
  const { correlationId, inputMetrics, ...exhaustedDetails } = exhaustedError.details;
  const { requestCapacity: exhaustedCapacity, ...exhaustedRequested } = exhaustedDetails.requested;
  assert.equal(exhaustedCapacity.bytesAreTokens, false);
  assert.equal(exhaustedCapacity.inputTokenCountVerified, false);
  assert.equal(exhaustedCapacity.requestEnvelopeBytes, inputMetrics.providerRequestBodyBytes);
  exhaustedDetails.requested = exhaustedRequested;
  assert.match(correlationId, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(exhaustedDetails, {
    messageId: null,
    attemptCount: 1,
    providerRequestId: 'azure-request-test',
    providerResponseId: 'resp_output_exhausted_test',
    providerModel: 'gpt-6-luna-2026-09-22',
    providerHttpStatus: 200,
    rateLimitHeaders: {
      'x-ratelimit-limit-tokens': '100000',
      'x-ratelimit-remaining-tokens': '83000',
      'x-ratelimit-reset-tokens': null,
      'x-ratelimit-limit-requests': null,
      'x-ratelimit-remaining-requests': null,
      'x-ratelimit-reset-requests': null,
      'retry-after': null,
      'retry-after-ms': null
    },
    usage: { status: 'incomplete', incompleteReason: 'max_output_tokens', inputTokens: 24144, outputTokens: 32768, reasoningTokens: 31000, totalTokens: 56912 },
    incompleteReason: 'max_output_tokens',
    requested: { deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max', maxOutputTokens: 32768, store: false }
  });
  await errorStatus(withResponse({ status: 'incomplete', incomplete_details: { reason: 'content_filter' } }), 502, 'coproducer_invalid_response');
  await errorStatus(withResponse({ status: 'completed', incomplete_details: { reason: 'other' }, output_text: '{}' }), 502, 'coproducer_invalid_response');
  await errorStatus(withResponse({ status: 'completed', incomplete_details: { reason: 'max_output_tokens' }, output_text: '{}' }), 502, 'coproducer_invalid_response');
  await errorStatus(withResponse({ output_text: '{}' }), 502, 'coproducer_invalid_response');
});

test('Foundry response lyric reuse guard checks embedded fragments before returning model output', async () => {
  const fragment = 'static keeps the old receiver breathing';
  const responseProposal = candidate({ rationale: `A copied phrase appears here: ${fragment}, followed by unrelated words.` });
  const requestSource = source();
  requestSource.plan.currentRevision.document.sectionDefinitions[0].lyricsText = 'crimson static keeps the old receiver breathing softly tonight';
  let caught;
  try {
    await invokeFoundryCoproducer({ request: { message: 'Keep the arrangement spacious.' }, source: requestSource }, {
      endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
      deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
      credential: { async getToken() { return { token: 'test-token' }; } },
      fetchImpl: async () => new Response(JSON.stringify({
        model: 'gpt-6-luna-2026-09-22', status: 'completed', output_text: JSON.stringify(responseProposal)
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    });
  } catch (error) { caught = error; }
  assert.ok(caught instanceof HttpError);
  assert.equal(caught.status, 422);
  assert.equal(caught.code, 'coproducer_invalid_proposal');
  assert.equal(caught.message.includes(fragment), false);
});

test('API and worker bind configuration accepts only loopback hosts', () => {
  for (const host of ['127.0.0.1', '::1', 'localhost']) assert.equal(loopbackHost(host, 'CONTROL_API_HOST'), host);
  for (const host of ['0.0.0.0', '192.168.1.20', '::', 'example.com']) {
    assert.throws(() => loopbackHost(host, 'CONTROL_API_HOST'), /loopback address/);
  }
});

test('Foundry provider fails closed without configured endpoint/deployment and never asks for a key', async () => {
  let credentialCalls = 0;
  let fetchCalls = 0;
  await preflightStatus(invokeFoundryCoproducer({ request: {}, source: {} }, {
    endpoint: '',
    deployment: '',
    credential: { async getToken() { credentialCalls += 1; return { token: 'unused' }; } },
    fetchImpl: async () => { fetchCalls += 1; }
  }), 503, 'coproducer_not_configured');
  assert.equal(credentialCalls, 0);
  assert.equal(fetchCalls, 0);
});

test('Foundry deployment must exactly match the approved Luna deployment before authentication', async () => {
  let credentialCalls = 0;
  let fetchCalls = 0;
  await preflightStatus(invokeFoundryCoproducer({ request: { message: 'Change the groove.' }, source: source() }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment: 'another-model-deployment',
    credential: { async getToken() { credentialCalls += 1; return { token: 'must-not-be-requested' }; } },
    fetchImpl: async () => { fetchCalls += 1; }
  }), 503, 'coproducer_not_configured');
  assert.equal(credentialCalls, 0);
  assert.equal(fetchCalls, 0);
});

test('Foundry endpoint validation rejects non-resource hosts, suffix attacks, and non-default ports before auth', async () => {
  const endpoints = [
    'https://<ai-resource>.services.ai.azure.com.evil.example/openai/v1',
    'https://api.example.com/openai/v1',
    'https://<ai-resource>.services.ai.azure.com:8443/openai/v1',
    'https://user@<ai-resource>.services.ai.azure.com/openai/v1',
    'https://team.<ai-resource>.services.ai.azure.com/openai/v1',
    'https://<ai-resource>.services.ai.azure.com',
    'https://<ai-resource>.services.ai.azure.com/openai/v1/extra'
  ];
  for (const endpoint of endpoints) {
    let credentialCalls = 0;
    let fetchCalls = 0;
    await preflightStatus(invokeFoundryCoproducer({ request: { message: 'Change the groove.' }, source: source() }, {
      endpoint,
      deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
      credential: { async getToken() { credentialCalls += 1; return { token: 'must-not-be-requested' }; } },
      fetchImpl: async () => { fetchCalls += 1; }
    }), 503, 'coproducer_not_configured');
    assert.equal(credentialCalls, 0);
    assert.equal(fetchCalls, 0);
  }
});

test('Foundry provider rejects an oversized Song Plan before acquiring a token or making a request', async () => {
  let credentialCalls = 0;
  let fetchCalls = 0;
  await preflightStatus(invokeFoundryCoproducer({
    request: { message: 'Check the arrangement context.' },
    source: { song: { id: songId }, context: null, plan: { document: '\\'.repeat(LUNA_REQUEST_ENVELOPE_MAX_BYTES / 2) } }
  }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
    credential: { async getToken() { credentialCalls += 1; return { token: 'unused' }; } },
    fetchImpl: async () => { fetchCalls += 1; }
  }), 413, 'coproducer_context_too_large');
  assert.equal(credentialCalls, 0);
  assert.equal(fetchCalls, 0);
});
