import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stableJson, sha256Hex } from '../src/domain.mjs';
import { validateMusicalPlan } from '../src/musical-plan.mjs';
import { prepareAudioPlanReinterpretationMaterial } from '../src/audio-plan-reinterpretation-material.mjs';
import { sourceDerivedNativeCapabilityManifest, assertSourceDerivedNativePlanCompatibility,
  SOURCE_DERIVED_NATIVE_PLANNING_INSTRUCTIONS, SOURCE_DERIVED_NATIVE_AUTHORING_INSTRUCTIONS } from '../src/source-derived-native-preflight.mjs';
import { reinterpretationFixture } from './source-derived-stage-fixture.mjs';

const beat = n => ({ n, d: 1 });
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const message = 'Develop the complete guitar recording into a whole death metal song; closely map the complete second source\'s tempo feel, rhythm, intensity, buildup and release.';
function wholePlan({ beats = 64, bpm = 60 } = {}) {
  return { schemaVersion: 1, brief: message, style: 'Develop the complete source through a distinct death metal interpretation',
    durationSeconds: beats * 60 / bpm,
    parts: [{ id: 'lead', name: 'Primary guitar', role: 'developed source lead', kind: 'pitched', required: true }],
    occurrences: [0, 1].map(i => ({ id: i ? 'answer' : 'idea', name: i ? 'Release' : 'Build', startBeat: beat(i * beats / 2),
      durationBeats: beat(beats / 2), requiredPartIds: ['lead'], harmonicIntent: 'Retain the source harmonic meaning', recurringIdeaIds: [],
      transitionIntent: i ? 'Stop' : 'Develop into the release', sectionDefinitionId: null, sectionOverrides: [] })),
    tempoMap: [{ atBeat: beat(0), bpm }], meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
    motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [], ending: { occurrenceId: 'answer', intent: 'Resolve and stop' },
    openChoices: [], vocalTreatment: 'Instrumental', deferredLyrics: [], sectionDefinitions: [] };
}
function fixture(plan = wholePlan(), ownerMessage = message) {
  return reinterpretationFixture({ authoredPlan: plan, proposedDuration: Math.max(4, Math.min(300, plan.durationSeconds)), message: ownerMessage });
}

test('server manifest is fresh-only, cloned, exactly pinned and independent of stage-contract-v2 history', () => {
  const manifest = sourceDerivedNativeCapabilityManifest();
  assert.equal(manifest.version, 'source-derived-native-output-v1');
  assert.deepEqual(manifest.tempo, { events: 1, integerBpm: true, minimumBpm: 30, maximumBpm: 300 });
  assert.deepEqual(manifest.actualScoreDurationSeconds, { minimum: 4, maximum: 300 });
  for (const input of [{}, { sourceDerivedStageContractVersion: 2 }]) {
    assert.equal(sourceDerivedNativeCapabilityManifest({ input }), null);
    assert.equal(sourceDerivedNativeCapabilityManifest(null, { input }), null);
  }
  assert.deepEqual(sourceDerivedNativeCapabilityManifest({ input: { capabilityManifest: manifest } }), manifest);
  assert.deepEqual(sourceDerivedNativeCapabilityManifest(null, { input: { capabilityManifest: manifest } }), manifest);
  manifest.tempo.events = 9;
  assert.equal(sourceDerivedNativeCapabilityManifest().tempo.events, 1);
  assert.throws(() => sourceDerivedNativeCapabilityManifest({ input: { capabilityManifest: manifest } }), { code: 'reinterpretation_stage_unconfirmed' });
});

test('64-second whole-song Plan passes without mutation or a short chunk default', () => {
  const plan = validateMusicalPlan(wholePlan()), before = stableJson(plan);
  assertSourceDerivedNativePlanCompatibility(plan);
  assert.equal(stableJson(plan), before);
  assert.equal(plan.durationSeconds, 64);
  assert.match(SOURCE_DERIVED_NATIVE_PLANNING_INSTRUCTIONS, /never replace an explicit actual BPM-change requirement/);
  assert.match(SOURCE_DERIVED_NATIVE_AUTHORING_INSTRUCTIONS, /canonical score/);
  assert.match(SOURCE_DERIVED_NATIVE_AUTHORING_INSTRUCTIONS, /not guaranteed execution/);
});

test('native Plan admission does not impose a grid on occurrence boundaries or canonical supporting parts', () => {
  const plan = wholePlan();
  plan.occurrences[0].durationBeats = { n: 97, d: 3 };
  plan.occurrences[1].startBeat = { n: 97, d: 3 };
  plan.occurrences[1].durationBeats = { n: 95, d: 3 };
  plan.parts.push({ id: 'backing', name: 'Rich backing', role: 'non-dyadic supporting rhythms retained in the editable score', kind: 'pitched', required: true });
  plan.occurrences[0].requiredPartIds.push('backing');
  const validated = validateMusicalPlan(plan), before = stableJson(validated);
  assertSourceDerivedNativePlanCompatibility(validated);
  assert.equal(stableJson(validated), before);
});

test('route-specific BPM and duration bounds are not canonical composition restrictions', () => {
  for (const bpm of [29, 301]) {
    const plan = validateMusicalPlan(wholePlan({ bpm })), before = stableJson(plan);
    assert.throws(() => assertSourceDerivedNativePlanCompatibility(plan), /integer tempo from 30 through 300 BPM/);
    assert.equal(stableJson(plan), before);
  }
  for (const [beats, bpm] of [[4, 60], [300, 60], [32, 30], [320, 300]]) {
    assertSourceDerivedNativePlanCompatibility(validateMusicalPlan(wholePlan({ beats, bpm })));
  }
});

const unsupported = [
  ['nine actual tempo points', plan => {
    plan.tempoMap = [60, 64, 68, 72, 76, 80, 84, 88, 92].map((bpm, i) => ({ atBeat: beat(i * 4), bpm }));
    plan.durationSeconds = plan.tempoMap.reduce((sum, item, i, entries) => sum + ((entries[i + 1]?.atBeat.n ?? 64) - item.atBeat.n) * 60 / item.bpm, 0);
  }, /only one tempo/],
  ['noninteger tempo', plan => { plan.tempoMap[0].bpm = 60.5; plan.durationSeconds = 64 * 60 / 60.5; }, /integer tempo/],
  ['partial final bar', plan => { plan.occurrences[1].durationBeats = beat(34); plan.durationSeconds = 66; }, /complete bars/],
  ['partial final bar after a valid meter change', plan => { plan.meterMap.push({ atBeat: beat(32), numerator: 3, denominator: 4 }); }, /complete bars/],
  ['actual duration above 300 despite tolerated declared duration', plan => {
    plan.occurrences[0].durationBeats = beat(152); plan.occurrences[1].startBeat = beat(152); plan.occurrences[1].durationBeats = beat(152); plan.durationSeconds = 300;
  }, /4 through 300 seconds/],
  ['actual duration below four seconds', plan => {
    plan.tempoMap[0].bpm = 120; plan.occurrences[0].durationBeats = beat(2); plan.occurrences[1].startBeat = beat(2); plan.occurrences[1].durationBeats = beat(2); plan.durationSeconds = 2;
  }, /4 through 300 seconds/],
];
for (const [name, change, reason] of unsupported) test(`fresh ${name} stops after planning and preserves original inputs`, async () => {
  const plan = wholePlan(); change(plan);
  validateMusicalPlan(plan); // These remain valid canonical Plans, not narrowed globally.
  const f = fixture(plan), before = stableJson({ source: f.revision, references: f.references, transcription: f.transcription, request: f.request, plan });
  await assert.rejects(prepareAudioPlanReinterpretationMaterial(f), error => error.code === 'reinterpretation_native_plan_unsupported' && reason.test(error.message));
  assert.equal(f.calls, 1);
  assert.equal(f.attempts.size, 1);
  assert.ok([...f.attempts.keys()][0].endsWith(':planning'));
  assert.deepEqual([...f.attempts.values()][0].completion.value.musicalPlan, plan);
  assert.equal(stableJson({ source: f.revision, references: f.references, transcription: f.transcription, request: f.request, plan }), before);
});

test('an explicit actual BPM-change requirement remains exact on block and saved replay cannot dispatch', async () => {
  const exact = 'Develop the whole guitar. The tempo must actually change from 60 BPM to 120 BPM, not merely feel faster.';
  const plan = wholePlan(); plan.brief = exact; plan.openChoices = ['The native route cannot execute the required actual 60 BPM to 120 BPM change.'];
  plan.tempoMap.push({ atBeat: beat(32), bpm: 120 }); plan.durationSeconds = 48;
  const f = fixture(plan, exact);
  await assert.rejects(prepareAudioPlanReinterpretationMaterial(f), { code: 'reinterpretation_native_plan_unsupported' });
  const retained = new Map(clone([...f.attempts])); let reused = 0;
  await assert.rejects(prepareAudioPlanReinterpretationMaterial({ ...f,
    retainedStageRequest: stage => retained.get(stage)?.request ?? null,
    runStage: async ({ stage, request }) => {
      const saved = retained.get(stage); assert.ok(saved, 'No new stage dispatch is allowed');
      assert.equal(stableJson(request), stableJson(saved.request)); reused++; return clone(saved);
    },
  }), { code: 'reinterpretation_native_plan_unsupported' });
  assert.equal(reused, 1); assert.equal(f.calls, 1);
  const saved = [...retained.values()][0];
  assert.equal(saved.request.input.brief, exact);
  assert.deepEqual(saved.completion.value.musicalPlan, plan);
  assert.equal(f.request.message, exact);
});

test('fresh whole-song stages receive pinned capabilities and replay exact requests with no new dispatch', async () => {
  const f = fixture(), sourceBefore = stableJson(f.revision.document);
  const result = await prepareAudioPlanReinterpretationMaterial(f);
  assert.equal(f.calls, 4); assert.equal(result.generationView.document.musicalPlan.durationSeconds, 64);
  const saved = new Map(clone([...f.attempts])); let reused = 0;
  const manifest = sourceDerivedNativeCapabilityManifest();
  for (const [stage, attempt] of saved) {
    assert.deepEqual(attempt.request.input.capabilityManifest, manifest);
    if (stage.endsWith(':planning')) {
      assert.equal(attempt.request.input.sourceDerivedStageContractVersion, 2);
      assert.ok(attempt.request.instructions.endsWith(SOURCE_DERIVED_NATIVE_PLANNING_INSTRUCTIONS));
    } else {
      assert.ok(attempt.request.instructions.endsWith(SOURCE_DERIVED_NATIVE_AUTHORING_INSTRUCTIONS));
      assert.doesNotMatch(attempt.request.instructions, /explain the native-output gap in openChoices/);
    }
    if (stage.includes(':unit:')) assert.equal(attempt.request.outputBudgetProfile, 'audio-plan-unit-v3');
  }
  const replay = await prepareAudioPlanReinterpretationMaterial({ ...f,
    retainedStageRequest: stage => saved.get(stage)?.request ?? null,
    runStage: async ({ stage, request }) => { const attempt = saved.get(stage); assert.ok(attempt); assert.equal(stableJson(request), stableJson(attempt.request)); reused++; return clone(attempt); },
  });
  assert.equal(reused, 4); assert.equal(f.calls, 4);
  assert.equal(stableJson(replay), stableJson(result));
  assert.equal(stableJson(f.revision.document), sourceBefore);
  const additive = clone(result.material.document); delete additive.compositionDraftMaterial;
  assert.equal(stableJson(additive), sourceBefore);
});

test('historical absent-marker requests and returned material replay byte-identically', async () => {
  const legacy = JSON.parse(readFileSync(new URL('./fixtures/source-derived-v4-retained.json', import.meta.url), 'utf8'));
  const f = reinterpretationFixture(), saved = new Map(clone(legacy.attempts)); let reused = 0;
  const result = await prepareAudioPlanReinterpretationMaterial({ ...f,
    retainedStageRequest: stage => saved.get(stage)?.request ?? null,
    runStage: async ({ stage, request }) => { const attempt = saved.get(stage); assert.ok(attempt); assert.equal(stableJson(request), stableJson(attempt.request)); reused++; return clone(attempt); },
  });
  assert.equal(f.calls, 0); assert.equal(reused, 4);
  assert.equal(hash(result), legacy.resultSha256);
  assert.equal(hash(f.revision.document), legacy.sourceDocumentSha256);
  assert.deepEqual([...saved], legacy.attempts);
});

test('already-retained stage-v2 authoring remains exactly the pre-manifest wire and material', async () => {
  // These hashes were generated from the preserved, reviewed pre-manifest
  // candidate and the same synthetic fixture. No scratch source is imported.
  const oldRequestHashes = [
    '2050a6faa80288c074775208d46804a0d322c113f6a6e6ccdec5b2bb71b2fb5a',
    '64730856b332639add1a6e7c35d378529357b0b5c980ac82fabf7279ba13e575',
    '3365456c3833cc0e9a1d12dec60abcc89a6cf8c91b4faf3a31696ca26c26d485',
    '3ad8eb66c7965c5cc29f8efce96b720c6f00a00f00e91da4e04dd55aba382be1',
  ];
  const fresh = reinterpretationFixture(); await prepareAudioPlanReinterpretationMaterial(fresh);
  const [planningStage, attempt] = [...fresh.attempts][0], oldPlanning = clone(attempt.request);
  delete oldPlanning.input.capabilityManifest;
  const suffix = `\n${SOURCE_DERIVED_NATIVE_PLANNING_INSTRUCTIONS}`;
  assert.ok(oldPlanning.instructions.endsWith(suffix));
  oldPlanning.instructions = oldPlanning.instructions.slice(0, -suffix.length);
  assert.equal(oldPlanning.input.sourceDerivedStageContractVersion, 2);
  assert.equal(hash(oldPlanning), oldRequestHashes[0]);
  const old = reinterpretationFixture();
  const result = await prepareAudioPlanReinterpretationMaterial({ ...old,
    retainedStageRequest: stage => stage === planningStage ? oldPlanning : null,
  });
  assert.deepEqual([...old.attempts.values()].map(item => item.requestSha256), oldRequestHashes);
  assert.equal(hash(result), 'f936e82fac69eab49b29eda6d429757b6de1edc75818558672694595875999bb');
  let reused = 0;
  const replay = await prepareAudioPlanReinterpretationMaterial({ ...old,
    retainedStageRequest: stage => old.attempts.get(stage)?.request ?? null,
    runStage: async ({ stage, request }) => { const saved = old.attempts.get(stage); assert.ok(saved); assert.equal(stableJson(request), stableJson(saved.request)); reused++; return clone(saved); },
  });
  assert.equal(reused, 4); assert.equal(old.calls, 4); assert.equal(hash(replay), hash(result));
});
