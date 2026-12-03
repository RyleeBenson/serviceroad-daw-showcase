// Production authoring/publication/native compiler and generation adapter.
// External authoring/storage/queue/render boundaries are explicitly synthetic.
// These tests prove contracts and request bytes, never acoustic acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reinterpretationFixture } from './source-derived-stage-fixture.mjs';
import { prepareAudioPlanReinterpretationMaterial } from '../src/audio-plan-reinterpretation-material.mjs';
import { publishAudioPlanReinterpretationMaterial } from '../src/audio-plan-reinterpretation-publication.mjs';
import { compileReinterpretationRecording, assertReinterpretationGeneration } from '../src/conversation-reinterpretation-recording.mjs';
import { selectReinterpretationDraft } from '../src/composition-reinterpretation-draft.mjs';
import { validateNativeYue2Abc } from '../src/native-yue2-abc-validation.mjs';
import { assertDelegatedCompositionPublicationInTransaction } from '../src/delegated-composition-publication.mjs';
import { createPlanAudioState } from '../src/plan-audio-steps.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';
import * as sourceListening from '../src/audio-plan-source-listening.mjs';
import * as semanticUses from '../src/audio-plan-semantic-sources.mjs';
import { createAudioObservationSet } from '../src/audio-perception-contract.mjs';
import { semanticSourceMappingContext, semanticSourceRenderDirection } from '../src/semantic-source-mapping.mjs';
import { stableUuid as id, stableJson, sha256Hex } from '../src/domain.mjs';
const clone = value => structuredClone(value), hash = value => sha256Hex(stableJson(value)), q = n => ({ n, d: 1 });

function wholePlan() {
  const plan = clone(reinterpretationFixture().revision.document.musicalPlan);
  plan.brief = 'Develop the complete retained guitar source into a separate whole-song metal interpretation.';
  plan.style = 'Instrumental death metal; a clear primary guitar motif develops from spacious opening to dense pressure and deliberate release.';
  plan.durationSeconds = 64;
  plan.parts = [
    { id: 'lead', name: 'Primary guitar', role: 'primary lead melody', kind: 'pitched', required: true },
    { id: 'support', name: 'Rhythm guitar', role: 'harmonic support', kind: 'pitched', required: true },
    { id: 'bass', name: 'Bass', role: 'low foundation', kind: 'pitched', required: true },
    { id: 'drums', name: 'Drums', role: 'percussive propulsion', kind: 'percussion', required: true }
  ];
  plan.occurrences = ['opening', 'pressure', 'peak', 'release'].map((name, index) => ({
    id: name, name, startBeat: q(index * 32), durationBeats: q(32),
    requiredPartIds: plan.parts.map(part => part.id), harmonicIntent: 'Em, F, B7, Em with full contiguous harmony.',
    recurringIdeaIds: [], transitionIntent: index === 3 ? 'Resolve and stop.' : 'Develop the same motif into the next section.',
    sectionDefinitionId: null, sectionOverrides: []
  }));
  plan.tempoMap = [{ atBeat: q(0), bpm: 120 }];
  plan.ending = { occurrenceId: 'release', intent: 'Resolve the primary guitar motif and stop deliberately.' };
  return plan;
}

function authoredUnit(input, mutate = null) {
  const { runId, planRevisionId, planSha256, occurrenceId, plan } = input;
  const index = plan.occurrences.findIndex(item => item.id === occurrenceId), length = plan.occurrences[index].durationBeats.n;
  const voices = [
    { id: `${occurrenceId}:lead`, partId: 'lead', name: 'Primary monophonic lead', kind: 'pitched' },
    { id: `${occurrenceId}:lead-chords`, partId: 'lead', name: 'Retained guitar chord layer', kind: 'pitched' },
    ...plan.parts.slice(1).map(part => ({ id: `${occurrenceId}:${part.id}`, partId: part.id, name: part.name, kind: part.kind }))
  ];
  const events = [], step = index === 2 ? 1 : index === 1 ? 2 : 4;
  for (let beat = 0; beat < length; beat += step) events.push({ id: beat ? `${occurrenceId}:lead:${beat}` : `${occurrenceId}:entry`,
    partId: 'lead', voiceId: voices[0].id, startBeat: q(beat), durationBeats: q(Math.min(step, length - beat)),
    kind: 'note', midi: [64, 67, 66, 59][(beat / step) % 4], velocity: [70, 90, 110, 65][index] });
  for (const [partId, voiceId] of [['lead', voices[1].id], ['support', `${occurrenceId}:support`]]) events.push({
    id: `${occurrenceId}:${partId}:chord`, partId, voiceId, startBeat: q(0), durationBeats: q(length),
    kind: 'chord', pitchesMidi: [40, 47, 55], velocity: 80
  });
  for (let beat = 0; beat < length; beat += 4) events.push({ id: `${occurrenceId}:bass:${beat}`, partId: 'bass', voiceId: `${occurrenceId}:bass`,
    startBeat: q(beat), durationBeats: q(Math.min(4, length - beat)), kind: 'note', midi: 40, velocity: 85 });
  for (let beat = 0; beat < length; beat++) events.push({ id: `${occurrenceId}:drums:${beat}`, partId: 'drums', voiceId: `${occurrenceId}:drums`,
    startBeat: q(beat), durationBeats: q(1), kind: 'percussion', hitMidi: beat % 2 ? 38 : 36, velocity: 100 });
  const value = { schemaVersion: 1, runId, planRevisionId, planSha256, occurrenceId, voices, events,
    harmony: [0, 8, 16, 24].filter(beat => beat < length).map((beat, chord) => ({ id: `${occurrenceId}:harmony:${beat}`, startBeat: q(beat),
      durationBeats: q(Math.min(8, length - beat)), symbol: ['Em', 'F', 'B7', 'Em'][chord], role: 'Full native harmonic backbone', bassMidi: 40, voicingMidi: [40, 47, 55] })),
    motifs: [], grooveMap: [], requiredMotifPlacements: {},
    ...(index === plan.occurrences.length - 1 ? { ending: { intent: plan.ending.intent, eventIds: null } }
      : { transition: { toOccurrenceId: plan.occurrences[index + 1].id, eventIds: null } })
  };
  mutate?.(value, input);
  return value;
}

function fixture({ plan = wholePlan(), mutateUnit = null, message = 'Develop the complete guitar source into a separate whole-song instrumental death metal interpretation.' } = {}) {
  const base = reinterpretationFixture({ authoredPlan: plan, proposedDuration: plan.durationSeconds, message });
  const attempts = new Map();
  let calls = 0;
  const runStage = async ({ stage, request }) => {
    const retained = attempts.get(stage);
    if (retained) { assert.equal(stableJson(request), stableJson(retained.request), 'Replay never changes retained request bytes.'); return clone(retained); }
    calls++;
    const value = stage.endsWith(':planning') ? { musicalPlan: clone(plan), draftLyrics: null }
      : stage.endsWith(':palette') ? { motifs: [], harmonicVocabulary: [], partVocabulary: plan.parts.map(part => ({ partId: part.id, description: part.role })), developmentStrategy: 'Develop the motif through pressure and release.' }
        : authoredUnit(request.input, mutateUnit);
    const completion = { value, evidence: { status: 'completed', outcome: 'complete', input: clone(request.input), instructions: request.instructions } };
    const retainedAttempt = { status: 'completed', attemptId: id(stage), request: clone(request), requestSha256: hash(request), completion, completionSha256: hash(completion) };
    attempts.set(stage, retainedAttempt);
    return clone(retainedAttempt);
  };
  return { ...base, runStage, attempts, retainedStageRequest: stage => attempts.get(stage)?.request ?? null, get authoringCalls() { return calls; } };
}

async function authorAndPublish(f) {
  const prepared = await prepareAudioPlanReinterpretationMaterial(f);
  const input = { action: f.parentAction, admission: f.admission, plan: f.revision.document.audioPlan.plan, expectedRevision: f.revision,
    previousTransition: { actionId: f.parentAction.id, authoritySha256: f.admission.authority.authoritySha256, publishedRevisionId: f.revision.id, publishedDocumentSha256: hash(f.revision.document) },
    stepId: f.stepId, prepared };
  let saved = null, writes = 0;
  const Sql = { UniqueIdentifier: 'uuid', Request: class {
    input() { return this; }
    async query(sql) {
      if (sql.includes('MusicReferenceSnapshots')) return { recordset: f.references.map(({ id: referenceId, contentHash, ...snapshot }) => ({ ReferenceId: referenceId, ContentHash: contentHash, SnapshotJson: stableJson(snapshot) })) };
      if (sql.includes('CoproducerMessages')) return { recordset: [{ MessageId: f.admission.authority.requestMessageId, ThreadId: f.admission.authority.threadId, Role: 'user', Kind: 'request', Content: f.request.message, ContextJson: stableJson(f.ownerContext) }] };
      assert.fail(`Unexpected synthetic SQL boundary: ${sql}`);
    }
  } };
  const deps = { getSongPlanPublication: async () => clone(saved), appendSongPlanRevision: async (value, { publication, delegatedCompositionCheckpoint }) => {
    await assertDelegatedCompositionPublicationInTransaction({ tx: {}, Sql, songId: f.parentAction.songId, currentPlan: { currentRevision: f.revision }, document: value.document, checkpoint: delegatedCompositionCheckpoint });
    writes++;
    const revision = { id: id('native-connected-published'), document: clone(value.document) };
    saved = { publishedRevision: revision, currentRevision: clone(revision), publication: { ...publication, status: 'saved' } };
    return clone(saved);
  } };
  const publication = await publishAudioPlanReinterpretationMaterial(input, deps);
  const replay = await publishAudioPlanReinterpretationMaterial(input, deps);
  assert.deepEqual(replay, publication); assert.equal(writes, 1);
  const revision = publication.plan.currentRevision;
  const selection = { draftId: prepared.material.alternativeDraftId, materialSha256: prepared.material.alternativeMaterialSha256 };
  const compilerInput = { raw: revision.document.audioPlan.plan.steps[0].operation, song: { id: f.parentAction.songId, projectId: id('native-connected-project') },
    revision, request: { ...f.request, baseRevisionId: revision.id, requestKey: 'native-connected-child' }, requestMessageId: id('native-connected-child'), selection };
  return { prepared, publication, compilerInput, selected: selectReinterpretationDraft(revision.document, selection) };
}

test('fresh 64-second multipart source-derived material publishes once and compiles the complete native backbone without rewriting original material', async () => {
  const f = fixture(), before = clone({ document: f.revision.document, references: f.references, source: f.transcription });
  const built = await authorAndPublish(f), child = compileReinterpretationRecording(built.compilerInput);
  assertReinterpretationGeneration(child);
  assert.equal(f.authoringCalls, 6);
  const requests = [...f.attempts.values()].map(attempt => attempt.request);
  assert.equal(requests[0].input.capabilityManifest.version, 'source-derived-native-output-v1');
  for (const request of requests) assert.deepEqual(request.input.capabilityManifest, requests[0].input.capabilityManifest);
  assert.deepEqual({ document: f.revision.document, references: f.references, source: f.transcription }, before);
  for (const key of ['composition', 'arrangement', 'compositionConstraints']) assert.deepEqual(built.publication.plan.currentRevision.document[key], before.document[key]);
  assert.equal(child.durationSeconds, 64);
  const { abc, style, semantic_min_tokens, semantic_max_tokens } = child.input.body.request.options;
  const checked = validateNativeYue2Abc(abc);
  assert.equal(checked.status, 'validated');
  assert.equal(checked.barCount, 32);
  assert.deepEqual(checked.durationBeats, q(128));
  assert.deepEqual(checked.nominalDurationSeconds, q(64));
  assert.equal(semantic_min_tokens, 1575); assert.equal(semantic_max_tokens, 1600);
  assert.equal(child.input.compositionProjection.version, 'shared-score-to-native-yue2-realization-v1');
  assert.doesNotMatch(abc, /V:\s*F\d|\[Q:|%%MIDI/);
  assert.deepEqual(child.scoreCoverage.nativeParts.map(part => part.id), ['lead']);
  assert.equal(child.scoreCoverage.fullScorePerformed, false); assert.equal(child.scoreCoverage.musicalAdherence, 'unreviewed');
  assert.equal(child.reinterpretation.waveformConsumed, false); assert.equal(child.reinterpretation.sourceConsumedBy, 'transcription');
  const timeline = child.input.scoreRealizationSnapshot.timeline, coverage = child.input.scoreRealizationCoverage;
  assert.equal(timeline.durationBeats.n / timeline.durationBeats.d, 128);
  assert.equal(timeline.durationSeconds.n / timeline.durationSeconds.d, 64);
  assert.equal(timeline.events.length, built.selected.document.composition.events.length);
  const native = coverage.parts.find(part => part.partId === 'lead');
  const intended = timeline.events.filter(event => event.partId === 'lead' && event.voiceId === `${event.occurrenceId}:lead`).map(event => event.id);
  assert.deepEqual(new Set(native.transmittedEventIds), new Set(intended));
  assert.equal(native.omittedEventIds.length, 4); assert.equal(native.allPartEventsTransmitted, false);
  assert.deepEqual(new Set(child.input.compositionProjection.eventLineage.filter(item => !item.padding).map(item => item.sourceEventId)), new Set(intended));
  for (const part of coverage.parts.filter(part => part.partId !== 'lead')) {
    assert.equal(part.delivery, 'generative_arrangement_direction'); assert.equal(part.transmittedEventIds.length, 0);
    assert.equal(part.omittedEventIds.length, timeline.events.filter(event => event.partId === part.partId).length);
  }
  assert.equal(child.input.compositionProjection.harmonyLineage.length, 16);
  assert.equal(child.scoreCoverage.harmonySymbolCount, 16);
  for (const occurrence of timeline.occurrences) { assert.ok(abc.includes(`% ${occurrence.name} (${occurrence.id})`)); assert.ok(style.includes(occurrence.name)); }
  for (const part of timeline.parts) assert.ok(style.includes(part.name));
  assert.match(style, /death metal/); assert.match(style, /Resolve the primary guitar motif and stop deliberately/);
  assert.ok(style.length <= 16000);
  const recorded = clone([...f.attempts]);
  const replay = await prepareAudioPlanReinterpretationMaterial(f);
  assert.deepEqual(replay, built.prepared); assert.equal(f.authoringCalls, 6); assert.deepEqual([...f.attempts], recorded);
});

test('historical V4 requests remain exact and gain neither capability manifest nor fresh output policy', async () => {
  const f = reinterpretationFixture(), legacy = JSON.parse(readFileSync(new URL('./fixtures/source-derived-v4-retained.json', import.meta.url), 'utf8'));
  const retained = new Map(clone(legacy.attempts)); let reuses = 0;
  const result = await prepareAudioPlanReinterpretationMaterial({ ...f, retainedStageRequest: stage => retained.get(stage)?.request ?? null,
    runStage: async ({ stage, request }) => { const attempt = retained.get(stage); assert.ok(attempt); assert.equal(stableJson(request), stableJson(attempt.request)); reuses++; return clone(attempt); } });
  assert.equal(reuses, 4); assert.equal(f.calls, 0); assert.equal(hash(result), legacy.resultSha256);
  assert.deepEqual([...retained], legacy.attempts);
  for (const attempt of retained.values()) assert.equal(Object.hasOwn(attempt.request.input, 'capabilityManifest'), false);
});

async function assertOneGenerationDispatch(built, child) {
  const { executeConversationAudioAction } = await import('../src/conversation-audio-api.mjs');
  let generation = null, dispatches = 0, wakes = 0, submitted = null;
  const deps = { config: { production: false, providerDispatchEnabled: true, rendererUrl: 'http://offline.invalid', rendererRevision: 'synthetic-contract-test', rendererImageDigest: `sha256:${'c'.repeat(64)}`, rendererModelId: 'YuE2' },
    getSongPlan: async () => clone(built.publication.plan), getSongPlanPublication: async () => null,
    getGenerationResult: async () => clone(generation), getJobForGeneration: async () => null,
    createGeneration: async input => { dispatches++; assert.equal(generation, null); submitted = clone(input); generation = { generation: { id: input.generationId, songId: child.songId, requestHash: input.input.requestHash, status: 'queued' }, takes: [] }; return clone(generation); },
    notifyWorker: async () => { wakes++; return { state: 'synthetic-test-only' }; }
  };
  const first = await executeConversationAudioAction(child, deps), second = await executeConversationAudioAction(child, deps);
  assert.equal(first.status, 'queued'); assert.equal(second.status, 'queued'); assert.equal(dispatches, 1); assert.equal(wakes, 1);
  assert.deepEqual(submitted.requestJson, child.input.body.request);
  assert.equal(submitted.input.requestHash, child.input.requestSha256);
  assert.equal(submitted.submittedAbcSha256, sha256Hex(child.input.body.request.options.abc));
  assert.equal(submitted.submittedSettings.request_style_policy, 'compiled_native_song_v1');
  assert.equal(submitted.submittedSettings.score_realization_coverage_sha256, child.input.scoreRealizationCoverage.coverageSha256);
  return submitted;
}

test('default generation adapter submits exact native request once and replay does not submit again', async () => {
  const built = await authorAndPublish(fixture()), child = compileReinterpretationRecording(built.compilerInput);
  await assertOneGenerationDispatch(built, child);
});

// Synthetic native-shaped receipts validated by current production contracts.
// They contain no owner audio, provider calls, private observations or listening proof.
function completedSyntheticListening(f,{semanticStatuses=null}={}){
  const source = sourceListening, range = value => ({ startSample: value.startSample, endSample: value.endSample, sampleRateHz: value.sampleRateHz });
  const scope=source.audioPlanSourceListeningScope(f.step),nativeSources=scope.sources.flatMap(item=>item.windows.map(window=>({
    descriptor:{kind:'semantic_source',sourceKey:item.use.sourceKey,use:clone(item.use),scopeSha256:scope.scopeSha256,window:{index:window.index,...range(window.source)}},source:clone(window.source)})));
  const projected={...clone(f.step),source:nativeSources[0].descriptor,operation:{kind:'perform_composed_part',scope:'compose_new_part',musicalContextSources:nativeSources.slice(1).map(item=>item.descriptor)},
    sourceListeningAdapter:{version:source.SOURCE_LISTENING_VERSION,purpose:'reinterpretation_source_understanding',originalStepSha256:hash(f.step),requireCompleteSourcePreflight:true}};
  const dependencies=nativeSources.map(item=>({descriptor:item.descriptor,source:{assetId:item.source.assetId,sha256:item.source.sha256,regionId:item.source.regionId,...range(item.source)}}));
  const binding={songId:f.songId,planId:f.planId,stepId:f.step.id,stepSha256:hash(projected),dependencies},references=clone(f.references);
  let semanticIndex=0;
  const evidence=nativeSources.map((item,index)=>{
    const s=item.source,referenceId=id('heard'+index),attemptId=id('native'+index),duration=(s.endSample-s.startSample)/s.sampleRateHz,offset=s.startSample/s.sampleRateHz;
    const observations=[{id:'same_local_id',category:'melody',sourceWindowId:'selection',description:'Synthetic bounded observation, not provider evidence.',
      sourceTimeEstimate:{startSeconds:offset+duration/4,endSeconds:offset+duration/2,origin:'source',precision:'model_estimate'},timingToleranceMs:500,confidence:{value:0.5,calibrated:false},alternatives:[]}];
    let set={schemaVersion:3,identity:{songId:f.songId,observationSetId:id('set'+index)},source:{originalAssetId:s.assetId,originalSha256:s.sha256,
      selectedSamples:{startSample:String(s.startSample),endSample:String(s.endSample)},sampleRateHz:s.sampleRateHz},
      execution:{evidenceClass:'app_native_provider',attemptId,requestHash:hash(['request',index]),responseHash:hash(['response',index])},
      qualification:'app_native_receipt_musically_unqualified',claims:{nativeAudioRequestAccepted:true,audioBytesSubmittedToProvider:true},
      preparation:{receiptHash:hash(['prepared',index])},coverage:{truncation:false,uncoveredWindows:[]},observations,
      components:[{id:'same_component_id',pitchStatus:s.assetId===f.guitar?'pitched':'unpitched',observationIds:['same_local_id']}]};
    let semanticContextSha256=null;
    if(s.assetId===f.aac&&semanticStatuses){const semanticContext={version:'audio-perception-semantic-context-v1',ownerRequest:'Use the complete original progression.',sourceRole:'semantic_progression'};
      dependencies[index].semanticContext=semanticContext;semanticContextSha256=hash(semanticContext);
      const status=semanticStatuses[semanticIndex++];
      if(status==='observed_development')observations.push({...clone(observations[0]),id:'later',sourceTimeEstimate:{startSeconds:offset+duration*0.6,endSeconds:offset+duration*0.8,origin:'source',precision:'model_estimate'}});
      set.semanticAssessment={version:'audio-perception-semantic-assessment-v1',contextSha256:semanticContextSha256,status,
        observationIds:status==='unresolved'?[]:observations.map(item=>item.id),summary:'Synthetic temporal finding.',uncertainty:['Only a focused structural check.']};}
    // Synthetic native-shaped receipts, constructed and validated by the actual contract.
    const preparation={schemaVersion:1,kind:'native_audio_perception_input',sourceReferenceId:referenceId,sourceReferenceContentHash:hash(['snapshot',index]),source:{songId:f.songId,originalAssetId:s.assetId,originalSha256:s.sha256,originalByteCount:'1',selectedSamples:{startSample:String(s.startSample),endSample:String(s.endSample)},sampleRateHz:s.sampleRateHz},decoded:{sampleRateHz:s.sampleRateHz,channels:1,sampleCount:String(s.endSample),pcmFormat:'f32le',sha256:hash(['pcm',index])},sourceCrop:{sha256:hash(['crop',index])},prepared:{sha256:hash(['pcm-window',index]),sampleCount:String(s.endSample-s.startSample),sampleRateHz:s.sampleRateHz,channels:1},conversions:[],losses:[],tool:{version:'inert-no-decoder'}};preparation.contentHash=hash(preparation);
    const usage={prompt_tokens:10,completion_tokens:10,total_tokens:20,prompt_tokens_details:{audio_tokens:8,text_tokens:2},completion_tokens_details:{text_tokens:10,audio_tokens:0}};
    // This production-pinned identity is required by the native receipt validator.
    // All receipt contents remain synthetic and no endpoint is contacted.
    const execution={schemaVersion:3,origin:'app_native_attempt',evidenceClass:'app_native_provider',attemptId,baseRevisionId:id('downstream-revision'),provider:'azure-openai',deployment:'serviceroad-audio-perception',modelVersion:'2026-02-23',api:'openai-v1-chat-completions',transport:'azure-native-input-audio',endpoint:'https://sr-serviceroad-perception-eus2.openai.azure.com/openai/v1/chat/completions',model:'gpt-audio-1.5',startedAt:'2026-10-21T00:00:00Z',finishedAt:'2026-10-21T00:00:01Z',dispatchAdmissionHash:hash('admission'),budgetReservationHash:hash('reservation'),budgetSettlementHash:hash('settlement'),requestHash:hash(['request',index]),responseHash:hash(['response',index]),rawEvidenceRef:{namespace:'perception-provider-evidence',songId:f.songId,attemptId,eventType:'raw_response'},usage,usageHash:hash(usage)};
    const providerOutput={observations:observations.map(o=>({id:o.id,category:o.category,description:o.description,alternatives:o.alternatives,confidence:o.confidence.value,timeRangeSeconds:{startSeconds:o.sourceTimeEstimate.startSeconds-offset,endSeconds:o.sourceTimeEstimate.endSeconds-offset},timingToleranceMs:o.timingToleranceMs})),components:[{id:'component',observationIds:['same_local_id'],observedSound:'Synthetic contract fixture only.',possibleRoles:[s.assetId===f.guitar?'melody':'texture'],pitchStatus:s.assetId===f.guitar?'pitched':'unpitched',articulations:[],uncertainty:['No live sound was heard.']}],coverage:{complete:true,uncoveredRangesSeconds:[]},...(semanticContextSha256?{semanticAssessment:{status:set.semanticAssessment.status,observationIds:set.semanticAssessment.observationIds,summary:set.semanticAssessment.summary,uncertainty:set.semanticAssessment.uncertainty}}:{})};
    set=createAudioObservationSet({providerOutput,receipt:preparation,execution,observationSetId:id('set'+index),semanticContextSha256});
    const snapshot={schemaVersion:1,songId:f.songId,kind:'audio',assetId:s.assetId,sha256:s.sha256,contentType:'audio/wav',byteCount:1,startSample:s.startSample,endSample:s.endSample,sampleRateHz:s.sampleRateHz,intendedRole:'general',observations:'',reviewState:'needs_review',audioObservationSet:clone(set)},reference={...snapshot,id:referenceId,contentHash:hash(snapshot)};references.push(reference);
    return {sourceKey:hash(dependencies[index].source),source:clone(set.source),referenceId,referenceContentHash:reference.contentHash,
      observationSetId:set.identity.observationSetId,observationSetSha256:set.contentHash,attemptId,requestSha256:set.execution.requestHash,responseSha256:set.execution.responseHash,
      preparation:clone(set.preparation),...(semanticContextSha256?{analysisContract:{semanticContextSha256}}:{}),observationIds:observations.map(item=>`${referenceId}:${item.id}`),uncertainty:{coverage:clone(set.coverage)}};
  });
  const nativeBody={version:'audio-plan-predecessor-listening-v1',binding,bindingSha256:hash(binding),dependencySetSha256:hash(dependencies),evidence,
    allDeclaredPredecessorsSubmitted:true,scoreProofIsSeparate:true,originalAudioPreserved:true,waveformConditionedGeneration:false,musicalAcceptanceEstablished:false};
  const nativeReceipt={...nativeBody,receiptSha256:hash(nativeBody)};let index=0;
  const sources=scope.sources.map(item=>{const windows=item.windows.map(window=>{const e=evidence[index++];return {...clone(window),referenceId:e.referenceId,referenceContentHash:e.referenceContentHash,
    observationSetId:e.observationSetId,observationSetSha256:e.observationSetSha256,evidence:clone(e)};});
    return {...clone(item),windows,referenceIds:windows.map(window=>window.referenceId),coverage:{...clone(item.coverage),
      listenedWindows:windows.map(window=>({index:window.index,...range(window.source),referenceId:window.referenceId,observationSetSha256:window.observationSetSha256})),
      uncoveredWindows:[],completeOriginalSelection:true,coverageMeaning:'exact_submitted_frames_and_provider_report_not_verified_perceptual_accuracy'}};});
  const body={version:source.FULL_SOURCE_LISTENING_VERSION,scope,scopeSha256:scope.scopeSha256,songId:f.songId,planId:f.planId,stepId:f.step.id,sources,nativeReceipt,
    requiredReferenceIds:sources.filter(item=>item.use.semanticProgression).flatMap(item=>item.referenceIds),allReferenceIds:sources.flatMap(item=>item.referenceIds),
    completeOriginalSelections:true,originalAudioPreserved:true,waveformConditionedGeneration:false,exactAudioTiming:false,musicalAcceptanceEstablished:false};
  return {receipt:{...body,receiptSha256:hash(body)},references};
}

function semanticFixture() {
  const plan = wholePlan(), f = fixture({ plan, message: 'Develop the complete guitar source into instrumental death metal using the second complete source as a tentative sparse-to-dense development reference; the release is an independent compositional choice.' });
  const songId = f.parentAction.songId, guitar = f.transcription.source.assetId, aac = id('synthetic-semantic-source');
  f.audioContext.sources[0].channels = 2;
  f.audioContext.sources.push({ id: aac, sha256: hash('synthetic-second-audio'), sampleCount: 64 * 48000, sampleRateHz: 48000, channels: 2 });
  const raw = { schemaVersion: 1, songId, kind: 'audio', assetId: aac, sha256: hash('synthetic-second-audio'), contentType: 'audio/wav', byteCount: 1,
    startSample: 0, endSample: 64 * 48000, sampleRateHz: 48000, intendedRole: 'general', observations: '', reviewState: 'needs_review' };
  f.references.push({ ...raw, id: id('synthetic-semantic-original-reference'), contentHash: hash(raw) });
  const authority = clone(f.admission.authority); delete authority.authoritySha256;
  authority.sourceContextSha256 = hash(f.audioContext);
  authority.referenceSetSha256 = hash(f.references.map(reference => ({ id: reference.id, contentHash: reference.contentHash })));
  f.admission = { ...f.admission, authority: { ...authority, authoritySha256: hash(authority) }, references: clone(f.references), sourceSelection: { context: { kind: 'song', id: songId } } };
  const options = { admission: f.admission, audioContext: f.audioContext, sourcePreparationPolicy: semanticUses.AUDIO_PLAN_FULL_SOURCE_PREPARATION_POLICY };
  const declarations = semanticUses.buildAudioPlanSemanticSourceCatalog(options).map(item => ({ version: semanticUses.AUDIO_PLAN_SEMANTIC_SOURCE_USE_VERSION, sourceKey: item.sourceKey,
    role: item.assetId === guitar ? 'musical_material' : 'semantic_progression', semanticProgression: item.assetId !== guitar, coverage: 'full_source',
    transcription: item.assetId === guitar ? 'required' : 'not_required', binding: null }));
  const audioPlan = clone(f.revision.document.audioPlan.plan); audioPlan.schemaVersion = 5;
  audioPlan.steps[0].operation.semanticSourceUses = semanticUses.compileAudioPlanSemanticSourceUses(declarations, options);
  f.revision = { ...f.revision, document: validateSongPlanDocument({ ...clone(f.admission.sourceDocument), audioPlan: createPlanAudioState({ action: f.parentAction, admission: f.admission, plan: audioPlan }) }) };
  const step = audioPlan.steps[0], completed = completedSyntheticListening({ songId, planId: f.parentAction.id, guitar, aac, step, references: f.references }, { semanticStatuses: ['observed_development'] });
  f.references = completed.references;
  f.semanticSourceListening = completed.receipt;
  const primary = completed.receipt.sources.find(item => item.use.transcription === 'required');
  const selectionBody = { version: sourceListening.WHOLE_SOURCE_SELECTION_VERSION, planId: f.parentAction.id, stepId: f.stepId,
    listeningReceiptSha256: completed.receipt.receiptSha256, sourceKey: primary.use.sourceKey, originalSource: clone(primary.originalSource), source: clone(primary.originalSource), referenceIds: clone(primary.referenceIds),
    windowEvidence: primary.windows.map(window => ({ index: window.index, source: clone(window.source), referenceId: window.referenceId, referenceContentHash: window.referenceContentHash,
      observationSetId: window.observationSetId, observationSetSha256: window.observationSetSha256 })), phrase: null, stageReceipt: null, regionInput: null,
    selectionOrigin: primary.use.binding.selectionOrigin, originalAudioPreserved: true, exactAudioTiming: false, completeSelectionTranscriptionRequested: true, fullSourceTranscriptionRequested: true };
  f.sourceListeningSelection = { ...selectionBody, selectionSha256: hash(selectionBody) };
  const context = sourceListening.audioPlanSourceListeningContext(completed.receipt, { step, references: f.references, songId });
  const mappingContext = semanticSourceMappingContext({ references: f.references, referenceIds: completed.receipt.requiredReferenceIds, sourceListeningContext: context });
  const referenceId = mappingContext.requiredReferenceIds[0], range = (minimum, maximum, intent) => ({ minimum, maximum, intent });
  plan.referenceUses = [{ referenceId, role: 'Tentative complete-source temporal development, not waveform conditioning.', exact: false, placements: [] }];
  plan.semanticSourceMapping = { version: 'semantic-source-mapping-v2', exact: false, timingMode: 'relative', binding: null, limitations: null, contentHash: null,
    sourceAssessments: [{ sourceKey: mappingContext.sourceGroups[0].sourceKey, status: 'observed_development', observationCitations: [{ referenceId, observationIds: ['same_local_id', 'later'] }],
      rationale: 'Synthetic coarse sparse-to-dense contrast only.', uncertainties: ['No measured stable pulse or exact timing; release is a compositional choice.'] }],
    stages: [0, 1].map(index => ({ id: index ? 'building' : 'baseline', semanticInterpretation: index ? 'Tentative increasing pressure.' : 'Tentative sparse baseline.',
      uncertainty: ['Synthetic fallible interpretation, not live evidence.'], source: { referenceId, observationIds: [index ? 'later' : 'same_local_id'] }, sourceEvidence: null,
      destinations: (index ? ['pressure', 'peak'] : ['opening']).map(name => { const occurrence = plan.occurrences.find(item => item.id === name); return { occurrenceId: name,
        startBeat: clone(occurrence.startBeat), endBeat: q(occurrence.startBeat.n + occurrence.durationBeats.n), partIds: ['lead'] }; }),
      targets: { rhythm: range(index ? 0.78 : 0.28, index ? 0.79 : 0.29, index ? 'Denser written attacks.' : 'Sparse written attacks.'), tempo: range(120, 120, 'Delegated constant compositional pulse, not measured source tempo.'),
        articulation: range(index ? 2.5 : 7, index ? 2.6 : 7.2, index ? 'Shorter written sounding events.' : 'Long written sounding events.'), intensity: range(index ? 102 : 71, index ? 103 : 72, index ? 'Higher written velocity.' : 'Lower written velocity.') },
      development: { fromStageId: index ? 'baseline' : null, changes: index ? [{ dimension: 'rhythm', direction: 'increase' }, { dimension: 'articulation', direction: 'decrease' }, { dimension: 'intensity', direction: 'increase' }] : [],
        intent: index ? 'Develop the tentative source contrast across ordered sections.' : 'Establish a sparse baseline.' }
    })) };
  return f;
}

test('complete synthetic semantic source evidence survives publication into native direction and exact source proof', async () => {
  const f = semanticFixture(), before = clone({ sources: f.audioContext, references: f.references, listening: f.semanticSourceListening });
  const built = await authorAndPublish(f), child = compileReinterpretationRecording(built.compilerInput), mapping = built.selected.document.musicalPlan.semanticSourceMapping;
  assertReinterpretationGeneration(child);
  assert.equal(built.prepared.semanticScoreConformance.scoreStatus, 'met_in_score');
  assert.equal(built.prepared.semanticScoreConformance.audioStatus, 'not_evaluated');
  assert.equal(built.prepared.semanticScoreConformance.ownerAcceptance, 'not_evaluated');
  assert.equal(mapping.version, 'semantic-source-mapping-v2');
  assert.equal(child.reinterpretation.semanticSourceMapping.contentHash, mapping.contentHash);
  assert.deepEqual(child.reinterpretation.semanticSourceMapping.sourceObservationSets, mapping.binding.references.map(item => ({ referenceId: item.referenceId, referenceContentHash: item.contentHash, observationSetHash: item.observationSetHash })));
  assert.equal(child.reinterpretation.semanticSourceMapping.sourceAudioUsedForListening, true);
  assert.equal(child.reinterpretation.semanticSourceMapping.sourceAudioUsedForWaveformConditioning, false);
  assert.equal(child.reinterpretation.semanticSourceMapping.exactAudioAlignmentEnforced, false);
  assert.ok(child.input.body.request.options.style.includes(semanticSourceRenderDirection(built.selected.document.musicalPlan)));
  assert.match(child.input.body.request.options.style, /1\. opening:/);
  assert.match(child.input.body.request.options.style, /2\. pressure, peak:/);
  assert.match(child.input.body.request.options.style, /release is an independent compositional choice/);
  assert.deepEqual({ sources: f.audioContext, references: f.references, listening: f.semanticSourceListening }, before);
  for (const attempt of f.attempts.values()) assert.equal(attempt.request.input.semanticSourceListeningSha256, f.semanticSourceListening.receiptSha256);
  const altered = clone(child); altered.reinterpretation.semanticSourceMapping.contentHash = '0'.repeat(64);
  assert.throws(() => assertReinterpretationGeneration(altered), { code: 'reinterpretation_generation_changed' });
  const replay = await prepareAudioPlanReinterpretationMaterial(f);
  assert.deepEqual(replay, built.prepared); assert.equal(f.authoringCalls, 6);
  await assertOneGenerationDispatch(built, child);
});

test('unsupported primary first voice is retained and rejected, never silently substituted with bass', async () => {
  const f = fixture({ mutateUnit: unit => {
    const first = unit.events.find(event => event.id === `${unit.occurrenceId}:entry`), chord = unit.events.find(event => event.id === `${unit.occurrenceId}:lead:chord`);
    first.id = `${unit.occurrenceId}:lead:0`; chord.id = `${unit.occurrenceId}:entry`;
    [unit.voices[0], unit.voices[1]] = [unit.voices[1], unit.voices[0]];
  } });
  const built = await authorAndPublish(f), before = hash(built.publication.plan.currentRevision.document);
  assert.throws(() => compileReinterpretationRecording(built.compilerInput), error => error.code === 'conversation_score_projection_unavailable' && /primary authored melody/.test(error.message));
  assert.equal(hash(built.publication.plan.currentRevision.document), before);
  assert.ok(built.selected.document.composition.events.some(event => event.kind === 'chord'));
  assert.equal(f.authoringCalls, 6);
});

for (const [name, mutateUnit, expected] of [
  ['fifth-only harmony', unit => { unit.harmony[0].symbol = 'E5'; }, /outside the native chord vocabulary/],
  ['harmonic gaps', unit => { unit.harmony[0].durationBeats = q(4); }, /cover the complete timeline contiguously/],
  ['non-dyadic lead timing', unit => { unit.events[0].durationBeats = { n: 1, d: 3 }; unit.events.push({ ...clone(unit.events[0]), id: `${unit.occurrenceId}:tuplet-remainder`, startBeat: { n: 1, d: 3 }, durationBeats: { n: 11, d: 3 } }); }, /outside the native power-of-two grid/]
]) test(`native compiler rejects retained ${name} without flattening or substitution`, async () => {
  const f = fixture({ mutateUnit: (unit, input) => { if (input.occurrenceId === 'opening') mutateUnit(unit); } });
  const built = await authorAndPublish(f), before = hash(built.publication.plan.currentRevision.document);
  assert.throws(() => compileReinterpretationRecording(built.compilerInput), error => error.code === 'conversation_score_projection_unavailable' && expected.test(error.message));
  assert.equal(hash(built.publication.plan.currentRevision.document), before);
});

test('oversized complete native direction is rejected intact rather than silently truncated', async () => {
  const plan = wholePlan(); plan.style = 'Heavy coherent guitar timbre. '.repeat(34).slice(0, 980);
  for (let index = 0; index < 50; index++) plan.parts.push({ id: `extra${index}`, name: `Supporting texture ${index} ${'layer '.repeat(18)}`.slice(0, 118), role: 'Retain a distinguishable supporting musical texture and coherent interplay. '.repeat(3).slice(0, 158), kind: 'pitched', required: true });
  for (const occurrence of plan.occurrences) occurrence.requiredPartIds = plan.parts.map(part => part.id);
  for (const occurrence of plan.occurrences) { occurrence.name = `${occurrence.id} ${'musical contrast '.repeat(8)}`.slice(0, 118); occurrence.transitionIntent = 'Continue the fully authored musical development. '.repeat(4).slice(0, 158); }
  const f = fixture({ plan, message: 'Develop the complete source into an instrumental metal interpretation. ' + 'Maintain a strong expressive sonic identity. '.repeat(90).slice(0, 3600),
    mutateUnit: unit => { for (const voice of unit.voices.filter(voice => voice.partId.startsWith('extra'))) unit.events.push({ id: `${unit.occurrenceId}:${voice.partId}:note`, partId: voice.partId, voiceId: voice.id,
      startBeat: q(0), durationBeats: q(32), kind: 'note', midi: 64 }); } });
  const built = await authorAndPublish(f), before = hash(built.publication.plan.currentRevision.document);
  assert.throws(() => compileReinterpretationRecording(built.compilerInput), error => error.code === 'conversation_score_projection_unavailable' && /complete scored roster, form and musical direction exceed/.test(error.message));
  assert.equal(hash(built.publication.plan.currentRevision.document), before);
  assert.equal(f.authoringCalls, 6);
});
