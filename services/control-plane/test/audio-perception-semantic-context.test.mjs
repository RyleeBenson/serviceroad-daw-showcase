import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildNativeAudioPerceptionRequest, createNativeAudioPerceptionAttempts, parseNativeAudioPerceptionResponse } from '../src/audio-perception-native.mjs';
import { prepareAudioPerceptionInput } from '../src/audio-perception-input.mjs';
import { audioObservationContext } from '../src/audio-perception-contract.mjs';
import { generalAudioAnalysisContract } from '../src/audio-perception-general-policy.mjs';
import { audioPerceptionPilot, audioPerceptionSettings } from '../src/audio-perception-settings.mjs';
import { semanticListeningPrompt, semanticListeningContextSha256, SEMANTIC_LISTENING_CONTEXT_VERSION, SEMANTIC_LISTENING_CONTRACT_VERSION, SEMANTIC_LISTENING_ASSESSMENT_VERSION } from '../src/audio-perception-semantic-context.mjs';
import { validatePredecessorListeningReceipt, PREDECESSOR_LISTENING_VERSION } from '../src/audio-plan-predecessor-listening.mjs';
import { audioPerceptionFixture } from './fixtures/audio-perception-fixtures.mjs';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const context = { version: SEMANTIC_LISTENING_CONTEXT_VERSION, ownerRequest: 'Describe audible development without assuming a climax.', sourceRole: 'semantic_progression' };
const contextSha256 = semanticListeningContextSha256(context);
const policy = { schemaVersion: 1, id: 'offline-semantic-alignment', authorizationId: 'offline-fixture-only', authorizationEvidenceSha256: 'f'.repeat(64), expiresAt: '2099-01-01T00:00:00Z', maxWindowSeconds: 120, maxWindowsPerAttempt: 1, maximumRequests: 1, ceilingNanoUsd: 4939200000, priorSettledNanoUsd: 0, reservationNanoUsd: 4939200000 };
const settings = { ...audioPerceptionSettings({ CONTROL_AUDIO_PERCEPTION_ENABLED: 'true', CONTROL_AUDIO_PERCEPTION_POLICY_MODE: 'general_sources_v1', CONTROL_AUDIO_PERCEPTION_GENERAL_POLICY: JSON.stringify(policy), CONTROL_AUDIO_PERCEPTION_ENDPOINT: audioPerceptionPilot.endpoint, CONTROL_AUDIO_PERCEPTION_DEPLOYMENT: audioPerceptionPilot.deployment, CONTROL_AUDIO_PERCEPTION_MODEL_VERSION: audioPerceptionPilot.modelVersion }), production: false };
const forbidden = () => assert.fail('Offline checks must not call credentials, verification, transport or durable writes.');
const attempts = createNativeAudioPerceptionAttempts({ settings, store: { readEvent: async () => null, append: forbidden }, credential: { getToken: forbidden }, verify: forbidden, fetchImpl: forbidden });
const guitar = audioPerceptionFixture('mouth-guitar', { flat: true });
const guitarInput = await prepareAudioPerceptionInput({ snapshot: guitar.snapshot, bytes: guitar.bytes });
const inspect = semanticContext => attempts.inspectPreparedAnalysis({ snapshot: guitar.snapshot, bytes: guitar.bytes, preparedInput: guitarInput, semanticContext });

// Synthetic PCM only. Match the incident's full submitted frame count/rate,
// not its audio, response text or real provider evidence. Nothing is replayed.
const vocal = audioPerceptionFixture('hum', { flat: true, seconds: 2688000 / 44100, sampleRateHz: 44100 });
vocal.snapshot.startSample = '0';
vocal.snapshot.endSample = '2688000';
const { id: vocalId, contentHash: ignoredHash, ...vocalBody } = vocal.snapshot;
vocal.snapshot.contentHash = hash(vocalBody);
const vocalInput = await prepareAudioPerceptionInput({ snapshot: vocal.snapshot, bytes: vocal.bytes });
const observation = (id, category, startSeconds, endSeconds, description) => ({ id, category, description, alternatives: [], confidence: null, timeRangeSeconds: { startSeconds, endSeconds }, timingToleranceMs: 100 });
function output() {
  return {
    observations: [
      observation('early', 'rhythm', 0, 20, 'Synthetic nonverbal breaths recur with irregular gaps.'),
      observation('middle', 'articulation', 20, 36, 'Synthetic nonverbal vocal bursts become more closely spaced.'),
      observation('ending', 'energy', 45, 60.95, 'Synthetic breathy sounds diminish toward the ending.'),
      observation('words', 'speech', 10, 35, 'Synthetic linguistic speech is present; its words are not transcribed.')
    ],
    components: [{ id: 'voice', observationIds: ['early', 'middle', 'ending'], observedSound: 'Synthetic nonverbal vocal and breath sounds.', possibleRoles: ['unknown'], pitchStatus: 'unknown', articulations: ['breathy bursts'], uncertainty: ['Identity, physiology and exact pitch are unknown.'] }],
    coverage: { complete: true, uncoveredRangesSeconds: [] },
    semanticAssessment: { status: 'observed_development', observationIds: ['early', 'middle', 'ending'], summary: 'Synthetic nonverbal bursts become closer before diminishing.', uncertainty: ['The sound does not establish a physiological cause or identity.'] }
  };
}
function parse(providerOutput, evidenceClass = 'synthetic_fixture') {
  const usage = { prompt_tokens: 30, completion_tokens: 50, total_tokens: 80, prompt_tokens_details: { audio_tokens: 10, text_tokens: 20 }, completion_tokens_details: { audio_tokens: 0, text_tokens: 50 } };
  return parseNativeAudioPerceptionResponse({
    rawResponseText: JSON.stringify({ model: 'gpt-audio-1.5', choices: [{ finish_reason: 'stop', message: { role: 'assistant', refusal: null, content: JSON.stringify(providerOutput) } }], usage }),
    status: 200, rawResponseUtf8Valid: true, receipt: vocalInput.receipt,
    identity: { songId: vocal.songId, attemptId: stableUuid('synthetic-semantic-alignment'), baseRevisionId: stableUuid('synthetic-semantic-base'), requestHash: hash('synthetic-request'), semanticContext: context, semanticContextSha256: contextSha256, semanticContractVersion: SEMANTIC_LISTENING_CONTRACT_VERSION },
    providerIdentity: { provider: 'azure-openai', deployment: audioPerceptionPilot.deployment, modelVersion: audioPerceptionPilot.modelVersion, api: 'openai-v1-chat-completions' },
    nativeReceipt: { evidenceClass, startedAt: '2026-10-22T00:00:00Z', finishedAt: '2026-10-22T00:00:01Z', dispatchAdmissionHash: hash('synthetic-admission'), budgetReservationHash: hash('synthetic-reservation'), budgetSettlementHash: hash('synthetic-settlement') }
  }).observationSet;
}

test('semantic-only prompt distinguishes analyzed coverage, nonverbal evidence and ordered citations without changing protocol versions', () => {
  assert.equal(SEMANTIC_LISTENING_CONTEXT_VERSION, 'audio-perception-semantic-context-v1');
  assert.equal(SEMANTIC_LISTENING_CONTRACT_VERSION, 'audio-perception-semantic-listening-v1');
  assert.equal(SEMANTIC_LISTENING_ASSESSMENT_VERSION, 'audio-perception-semantic-assessment-v1');
  for (const phrase of ['including its ending', 'Coverage means audio analyzed', 'genuinely not analyzed', 'keep coverage.complete false', 'never invent coverage', 'linguistic speech from nonverbal', 'never relabel speech', 'actually supported acoustic properties', 'preserve unknowns', 'Every semantic citation', 'existing non-speech observation', 'distinct IDs with distinct time-local ranges', 'both startSeconds and endSeconds are nondecreasing', 'broad summary covering earlier activity is not a later phase']) assert.ok(semanticListeningPrompt.includes(phrase), phrase);
});

test('generic guitar request bytes and cache contract remain exact to the pre-alignment baseline', async () => {
  const built = buildNativeAudioPerceptionRequest(guitarInput, settings.audioPerceptionGeneralPolicy);
  const generic = await inspect(null);
  const musicPrompt = readFileSync(new URL('../src/audio-perception-music-prompt.txt', import.meta.url), 'utf8');
  // Captured from a0049f7b9a751c0525f532adcfe6678f85402f00 with this deterministic PCM fixture.
  assert.equal(built.requestHash, 'b43f3fc489e44c40719c5c0f1280e52ed313fe1416196ebf1c0b6914b790a1a7');
  assert.equal(built.requestBytes.length, 40243);
  assert.equal(built.request.messages[0].content, musicPrompt);
  assert.equal(generic.requestHash, built.requestHash);
  const promptContractSha256 = hash({ musicPrompt, requestVersion: 1, maximumOutputTokens: audioPerceptionPilot.maximumOutputTokens });
  assert.equal(promptContractSha256, '5ccbb31c9888414e114b33ba25ad3d98da2e7dd0c85f091d50bb29ec92de70d9');
  const expected = generalAudioAnalysisContract(guitarInput, settings.audioPerceptionGeneralPolicy, { promptContractSha256, runtimeSha256: generic.analysisContract.runtimeSha256 });
  assert.deepEqual(generic.analysisContract, expected);
  assert.equal(built.semanticContext, undefined);
});

test('semantic request/cache change naturally through the prompt hash while bytes, context and protocol identity stay fixed', async () => {
  const built = buildNativeAudioPerceptionRequest(guitarInput, settings.audioPerceptionGeneralPolicy, context);
  const semantic = await inspect(context), generic = await inspect(null);
  const oldPromptContractSha256 = '24fab7e1bca0de6139c0dbd929a6182cf025aa810e47e90a626236483404873f';
  const oldContract = generalAudioAnalysisContract(guitarInput, settings.audioPerceptionGeneralPolicy, { promptContractSha256: oldPromptContractSha256, runtimeSha256: semantic.analysisContract.runtimeSha256 });
  assert.notEqual(built.requestHash, 'ff3fbabba59e2e10ee60bcb95f128df0e090aa7160d00465530d02dcd2cb8f1e');
  assert.notEqual(semantic.analysisContract.promptContractSha256, oldPromptContractSha256);
  assert.notEqual(semantic.analysisContract.cacheKey, oldContract.cacheKey);
  const musicPrompt = readFileSync(new URL('../src/audio-perception-music-prompt.txt', import.meta.url), 'utf8');
  assert.equal(semantic.analysisContract.promptContractSha256, hash({ musicPrompt, semanticListeningPrompt, requestVersion: SEMANTIC_LISTENING_CONTRACT_VERSION, semanticContextSha256: contextSha256, maximumOutputTokens: audioPerceptionPilot.maximumOutputTokens }));
  assert.deepEqual(semantic.analysisContract.selection, generic.analysisContract.selection);
  assert.deepEqual(semantic.analysisContract.coverage, generic.analysisContract.coverage);
  assert.equal(semantic.analysisContract.runtimeSha256, generic.analysisContract.runtimeSha256);
  assert.equal(built.semanticContextSha256, '63f56f7ab32c4481fc0f48c16644169bc8753fb6d1b261684238d444926caeef');
  assert.equal(built.semanticContractVersion, SEMANTIC_LISTENING_CONTRACT_VERSION);
  assert.equal(sha256Hex(Buffer.from(built.request.messages[1].content[1].input_audio.data, 'base64')), guitarInput.receipt.prepared.sha256);
});

test('valid ordered nonverbal evidence retains unknown pitch and separately labeled uncited speech', () => {
  const set = parse(output());
  assert.deepEqual(set.semanticAssessment.observationIds, ['early', 'middle', 'ending']);
  assert.equal(set.observations.find(item => item.id === 'words').category, 'speech');
  assert.equal(audioObservationContext(set).observations.some(item => item.category === 'speech'), false);
  assert.equal(set.components[0].pitchStatus, 'unknown');
  assert.deepEqual(set.components[0].possibleRoles, ['unknown']);
  assert.equal(set.source.selectedSamples.endSample, '2688000');
  assert.equal(set.source.sampleRateHz, 44100);
  assert.equal(set.claims.exactNotesRecovered, false);
  assert.equal(set.claims.musicalAccuracyVerified, false);
});

for (const status of ['observed_development', 'no_distinct_development', 'unresolved']) {
  test(`actual speech remains excluded from ${status} citations`, () => {
    const value = output(); value.semanticAssessment.status = status;
    value.semanticAssessment.observationIds = ['early', 'words'];
    assert.throws(() => parse(value), /excluded speech evidence/);
  });
  for (const ids of [['early', 'early'], ['early', 'missing']]) test(`${status} rejects duplicate or unavailable citations ${ids.join(',')}`, () => {
    const value = output(); value.semanticAssessment.status = status; value.semanticAssessment.observationIds = ids;
    assert.throws(() => parse(value), /citations must be distinct|references missing observations/);
  });
}

for (const [name, start, end] of [['start moves backward', 0, 36], ['end moves backward', 31, 35], ['whole-window summary', 0, 2688000 / 44100], ['duplicate time range', 30, 36]]) {
  test(`development rejects ${name}, never promotes a broad summary to a late phase`, () => {
    const value = output();
    value.observations = [observation('peak', 'energy', 30, 36, 'Synthetic local change.'), observation('summary', 'structure', start, end, 'Synthetic summary.')];
    value.components = []; value.semanticAssessment.observationIds = ['peak', 'summary'];
    assert.throws(() => parse(value), /ordered in source time|Whole-window properties|distinct time-local ranges/);
  });
}

test('no distinct development can have complete analyzed coverage without observations filling every instant', () => {
  const value = output(); value.observations = [observation('stable', 'texture', 20, 36, 'Synthetic stable nonverbal texture; no distinct development resolved.')];
  value.components = []; value.semanticAssessment.status = 'no_distinct_development'; value.semanticAssessment.observationIds = ['stable'];
  const set = parse(value);
  assert.equal(set.coverage.truncation, false); assert.deepEqual(set.coverage.uncoveredWindows, []);
  value.semanticAssessment.status = 'unresolved'; value.semanticAssessment.observationIds = [];
  assert.equal(parse(value).coverage.truncation, false);
});

// The native receipt below is a structural admission fixture only. Its local
// synthetic envelope models accepted native evidence; no provider was called.
function admission(set) {
  const { id, contentHash, ...snapshot } = vocal.snapshot;
  const referenceBody = { ...snapshot, audioObservationSet: set, provenance: { perceptionSourceReferenceId: id } };
  const reference = { ...referenceBody, id, contentHash: hash(referenceBody) };
  const source = { assetId: set.source.originalAssetId, sha256: set.source.originalSha256, startSample: 0, endSample: 2688000, sampleRateHz: 44100, regionId: null };
  const binding = { songId: vocal.songId, dependencies: [{ source, semanticContext: context }] };
  const evidence = { sourceKey: hash(source), referenceId: id, referenceContentHash: reference.contentHash, observationSetSha256: set.contentHash, preparation: set.preparation, attemptId: set.execution.attemptId, requestSha256: set.execution.requestHash, responseSha256: set.execution.responseHash, observationIds: audioObservationContext(set).observations.map(item => `${id}:${item.id}`), analysisContract: { semanticContextSha256: contextSha256 } };
  const body = { version: PREDECESSOR_LISTENING_VERSION, binding, bindingSha256: hash(binding), dependencySetSha256: hash(binding.dependencies), allDeclaredPredecessorsSubmitted: true, scoreProofIsSeparate: true, originalAudioPreserved: true, waveformConditionedGeneration: false, musicalAcceptanceEstablished: false, evidence: [evidence] };
  return () => validatePredecessorListeningReceipt({ ...body, receiptSha256: hash(body) }, { songId: vocal.songId, references: [reference] });
}

test('genuinely unanalyzed ending stays incomplete and fails the existing native source admission gate', () => {
  assert.doesNotThrow(admission(parse(output(), 'app_native_provider')));
  const value = output(); value.observations = value.observations.filter(item => item.id !== 'ending');
  value.components[0].observationIds = ['early', 'middle']; value.semanticAssessment.observationIds = ['early', 'middle'];
  value.coverage = { complete: false, uncoveredRangesSeconds: [{ startSeconds: 36, endSeconds: 60.9523 }] };
  const set = parse(value, 'app_native_provider');
  assert.equal(set.coverage.truncation, true);
  assert.equal(set.coverage.uncoveredWindows[0].startSeconds, 36);
  assert.equal(set.coverage.uncoveredWindows[0].endSeconds, 60.9523);
  assert.throws(admission(set), error => error.code === 'audio_plan_listening_evidence_invalid');
  value.coverage.complete = true;
  assert.throws(() => parse(value), /Incomplete coverage requires explicit uncovered ranges/);
  value.coverage = { complete: false, uncoveredRangesSeconds: [] };
  assert.throws(() => parse(value), /Incomplete coverage requires explicit uncovered ranges/);
});

test('observations cannot fabricate evidence in a provider-declared unanalyzed interval', () => {
  const value = output(); value.coverage = { complete: false, uncoveredRangesSeconds: [{ startSeconds: 36, endSeconds: 60.9523 }] };
  assert.throws(() => parse(value), /overlaps a provider-declared uncovered range/);
});
