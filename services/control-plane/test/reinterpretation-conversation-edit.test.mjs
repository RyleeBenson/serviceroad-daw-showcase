import test from 'node:test';
import assert from 'node:assert/strict';
import { stableUuid as id, sha256Hex, stableJson, HttpError } from '../src/domain.mjs';
import { prepareAudioPlanReinterpretationMaterial } from '../src/audio-plan-reinterpretation-material.mjs';
import { reinterpretationFixture, musicalPlan, unit } from './reinterpretation-connected-fixture.mjs';
import { compileCoproducerProposal, validateCoproducerRequest } from '../src/coproducer.mjs';
import { validateStoredCompositionProposal } from '../src/composition-proposal-integrity.mjs';
import { alternativeConversationContext, alternativeConversationProviderSource } from '../src/reinterpretation-conversation-edit.mjs';
import { selectReinterpretationDraft } from '../src/composition-reinterpretation-draft.mjs';
import { buildSongRootDependencies } from '../src/song-root-dependencies.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';
import { coproducerWorkerFixture } from './helpers/coproducer-worker-fixture.mjs';
import { advanceCoproducerProposal } from '../src/coproducer-proposal-worker.mjs';
import { createCoproducerProposalStore } from '../src/coproducer-proposal-store.mjs';
import { dispatchCoproducerRoute } from '../src/coproducer-api.mjs';
import { createProductionBinding, productionOwnerBriefHash, validateProductionDecision } from '../src/production-decision.mjs';
import { materializeProductionComposition } from '../src/production-compiler.mjs';
import { operation as productionOperation } from './fixtures/production-fixture.mjs';
const hash = value => sha256Hex(stableJson(value)), clone = structuredClone;
async function fixture() {
  const authoring = reinterpretationFixture(), saved = await prepareAudioPlanReinterpretationMaterial(authoring);
  const document = saved.material.document, baseRevisionId = id('conversation-alternative-base'), songId = authoring.parentAction.songId;
  const alternativeEditSelection = { draftId: saved.generationView.draftId, materialSha256: saved.generationView.materialSha256 };
  const context = { kind: 'song', id: songId, rationalSelection: { occurrenceId: 'idea', partId: 'lead', allowedChanges: ['pitch','timing','dynamics'] } };
  const input = { baseRevisionId, mode: 'conversation', message: 'Change the first lead note up one semitone.', context, alternativeEditSelection };
  const source = { song: { id: songId }, plan: { currentRevision: { id: baseRevisionId, document } }, context };
  const event = saved.generationView.document.composition.events[0];
  const response = { summary: 'Raise the opening note', rationale: 'A small pitch change to the selected alternative.', assumptions: [], questions: [], warnings: [], keep: [], noChange: [],
    operations: [{ type: 'edit_rational_composition', occurrenceId: 'idea', partId: 'lead', changes: [{ eventId: event.id, midi: event.midi + 1 }] }] };
  const compile = (overrides = {}) => compileCoproducerProposal({ document, response, baseRevisionId, context, alternativeEditSelection, requestMode: 'conversation', idSeed: id('edit-message'), ...overrides });
  return { authoring, document, baseRevisionId, songId, alternativeEditSelection, context, input, source, response, compile };
}

test('score-only selected alternative request is explicit and cannot acquire audio authority', async () => {
  const f = await fixture();
  assert.deepEqual(validateCoproducerRequest(f.input), f.input);
  for (const change of [{ executeAudio: true }, { audioIntent: 'audition' }, { alternativeSelection: f.alternativeEditSelection },
    { alternativeAuditionMode: 'complete_score_experiment' }, { context: { kind: 'song', id: f.songId } },
    { context: { ...f.context, rationalSelection: { ...f.context.rationalSelection, alternatives: true } } }]) assert.throws(() => validateCoproducerRequest({ ...f.input, ...change }));
  assert.throws(() => validateCoproducerRequest({ ...f.input, alternativeEditSelection: { ...f.alternativeEditSelection, materialSha256: 'changed' } }));
});

test('provider view and normal compiler target the saved alternative, preserving the active locked score and recordings', async () => {
  const f = await fixture(), before = hash(f.document);
  const provider = alternativeConversationProviderSource({ source: f.source, input: f.input });
  assert.equal(provider.plan.currentRevision.document.composition.events[0].midi, 64);
  assert.equal(f.document.composition.events[0].midi, 48);
  assert.equal(provider.alternativeEditTarget.baseDocumentSha256, before);
  assert.equal(provider.context.rationalContext.events[0].midi, 64);
  const compiled = f.compile(), operation = compiled.operations[0];
  assert.equal(operation.type, 'edit_reinterpretation_alternative');
  assert.deepEqual(operation.predecessorSelection, f.alternativeEditSelection);
  assert.equal(validateStoredCompositionProposal({ ...compiled, baseRevisionId: f.baseRevisionId }), true);
  assert.equal(hash(f.document), before);
  assert.equal(compiled.afterDocument.compositionDraftMaterial.alternatives.length, 2);
  const preserved = clone(compiled.afterDocument); preserved.compositionDraftMaterial = clone(f.document.compositionDraftMaterial);
  assert.deepEqual(preserved, f.document);
  const selected = selectReinterpretationDraft(compiled.afterDocument, operation.successorSelection);
  assert.equal(selected.document.composition.events[0].midi, 65);
  assert.deepEqual(compiled, f.compile(), 'same retained response produces the same immutable successor');
  const next = f.compile({ document: compiled.afterDocument, baseRevisionId: id('next-edit-base'), alternativeEditSelection: operation.successorSelection,
    response: { ...f.response, operations: [{ ...f.response.operations[0], changes: [{ eventId: selected.document.composition.events[0].id, midi: 66 }] }] } });
  assert.equal(next.afterDocument.compositionDraftMaterial.alternatives.length, 3);
  assert.deepEqual(next.afterDocument.compositionDraftMaterial.alternatives.slice(0,2), compiled.afterDocument.compositionDraftMaterial.alternatives);
});

test('Apply replays the selected target, typed command and exact successor; retarget and unrelated mutations fail closed', async () => {
  const f = await fixture(), compiled = f.compile();
  const rejects = mutate => { const changed = clone(compiled); mutate(changed); assert.throws(() => validateStoredCompositionProposal({ ...changed, baseRevisionId: f.baseRevisionId })); };
  rejects(value => value.afterDocument.composition.events[0].midi++);
  rejects(value => value.afterDocument.arrangement.clips[0].gainDb = -3);
  rejects(value => value.operations[0].predecessorSelection.materialSha256 = 'f'.repeat(64));
  rejects(value => value.operations[0].successorSelection.draftId = id('forged-successor'));
  rejects(value => value.operations[0].edits[0].changes[0].midi++);
  rejects(value => value.operations[0].rationalSelection.partId = 'other');
  assert.throws(() => validateStoredCompositionProposal({ ...compiled, baseRevisionId: id('wrong-revision') }));
  assert.throws(() => alternativeConversationProviderSource({ source: f.source, input: { ...f.input, baseRevisionId: id('stale') } }));
  assert.throws(() => f.compile({ alternativeEditSelection: { ...f.alternativeEditSelection, draftId: id('missing') } }));
});

test('root dependency hashes rebind for the appended alternative without changing canonical declarations', async () => {
  const f = await fixture(), document = clone(f.document);
  document.rootDependencies = buildSongRootDependencies({ document, authorities: [], dependencies: [] });
  const compiled = f.compile({ document });
  validateSongPlanDocument(compiled.afterDocument);
  validateStoredCompositionProposal({ ...compiled, baseRevisionId: f.baseRevisionId });
  assert.deepEqual(compiled.afterDocument.rootDependencies.authorities, document.rootDependencies.authorities);
  assert.deepEqual(compiled.afterDocument.rootDependencies.dependencies, document.rootDependencies.dependencies);
  assert.equal(compiled.afterDocument.rootDependencies.contentBindings.compositionHash, document.rootDependencies.contentBindings.compositionHash);
  assert.notEqual(compiled.afterDocument.rootDependencies.contentBindings.planStructureHash, document.rootDependencies.contentBindings.planStructureHash);
});

test('an unrepresentable sonic request stays a clarification and cannot change the canonical Song', async () => {
  const f = await fixture();
  const compiled = f.compile({ response: { ...f.response, questions: ['Do you want to change the notes or audition a heavier sound?'], operations: [] } });
  assert.deepEqual(compiled.beforeDocument, compiled.afterDocument);
  assert.deepEqual(compiled.operations, []);
  assert.throws(() => f.compile({ response: { ...f.response, audioAction: { kind: 'generate_song' } } }));
  assert.throws(() => f.compile({ response: { ...f.response, operations: [{ type: 'set_field', target: { kind: 'plan', id: null }, field: 'notes', value: 'retarget canonical' }] } }));
});

test('normal durable proposal admission carries the exact alternative; completed and unknown requests never repeat model work', async () => {
  for (const unknown of [false, true]) {
    const f = await fixture(), messageId = id(`alternative-request-${unknown}`), thread = { id: id('alternative-thread'), songId: f.songId };
    let savedRequest = null, compiled = null, saves = 0;
    const repository = { getSong: async () => ({ id: f.songId }),
      beginCoproducerRequest: async input => {
        if (savedRequest) { if (input.requestSha256 !== savedRequest.context.requestSha256) throw new HttpError(409, 'conversation_idempotency_conflict', 'Changed input'); return { reused: true, message: clone(savedRequest) }; }
        const view = alternativeConversationContext({ document: f.document, baseRevisionId: f.baseRevisionId, selection: input.alternativeEditSelection, context: input.context });
        savedRequest = { id: messageId, threadId: thread.id, role: 'user', kind: 'request', content: input.message,
          context: { ...view.context, requestKey: input.requestKey, requestSha256: input.requestSha256, baseRevisionId: input.baseRevisionId, audioExecution: false, compositionExecution: 'planning_only', proposalExecutionVersion: 1 } };
        return { thread, message: clone(savedRequest), source: { ...f.source, context: view.context } };
      },
      saveCoproducerProposal: async input => { saves++; compiled = clone(input.compiled); return { thread, message: { id: id('proposal-message') }, proposal: { id: id('proposal'), status: 'proposed', baseRevisionId: f.baseRevisionId, ...compiled } }; },
      recordCoproducerNotice: async input => ({ message: { id: input.messageId } }) };
    const worker = coproducerWorkerFixture(repository, async ({ request, source }) => {
      assert.equal(request.executeAudio, undefined); assert.deepEqual(request.alternativeEditSelection, f.alternativeEditSelection);
      assert.equal(source.context.rationalContext.events[0].midi, 64); assert.equal(source.plan.currentRevision.document.composition.events[0].midi, 64);
      if (unknown) throw new Error('Lost provider acknowledgement');
      return { structuredProposal: f.response };
    });
    const request = { method: 'POST', pathname: `/v1/songs/${f.songId}/coproducer/proposals`, idempotencyKey: `alternative-score-request-${unknown}`, body: f.input };
    const admitted = await worker.dispatch(request);
    assert.equal(worker.providerCalls, 0); assert.equal(admitted.status, 202);
    const immutable = (await worker.store.find(f.songId, messageId)).immutable;
    assert.deepEqual(immutable.input.alternativeEditSelection, f.alternativeEditSelection);
    assert.equal(hash(immutable.started.source.plan.currentRevision.document), hash(f.document));
    if (unknown) { await assert.rejects(worker.drain(admitted), error => error.terminalStatus === 'outcome_unknown'); await assert.rejects(worker.drain(admitted), error => error.terminalStatus === 'outcome_unknown'); }
    else { const result = await worker.drain(admitted); assert.equal(result.body.proposal.operations[0].type, 'edit_reinterpretation_alternative'); validateStoredCompositionProposal({ ...compiled, baseRevisionId: f.baseRevisionId }); }
    const replay = await worker.dispatch(request); assert.equal(replay.body.reused, true);
    assert.equal(worker.providerCalls, 1); assert.equal(saves, unknown ? 0 : 1);
    await assert.rejects(worker.dispatch({ ...request, body: { ...f.input, alternativeEditSelection: { ...f.alternativeEditSelection, materialSha256: 'f'.repeat(64) } } }), error => error.code === 'conversation_idempotency_conflict');
  }
});


test('fixed-range phrase replacement reuses canonical insertion and source lineage in a saved successor', async () => {
  const f = await fixture();
  const selected = selectReinterpretationDraft(f.document, f.alternativeEditSelection);
  const context = { ...f.context, rationalSelection: { ...f.context.rationalSelection, voiceId: selected.document.composition.events[0].voiceId, startBeat: {n:0,d:1}, endBeat: {n:4,d:1} } };
  const view = alternativeConversationContext({ document: f.document, baseRevisionId: f.baseRevisionId, selection: f.alternativeEditSelection, context });
  const response = { ...f.response, operations: [{ type: 'replace_rational_phrase', occurrenceId: 'idea', partId: 'lead', voiceId: context.rationalSelection.voiceId, startBeat: {n:0,d:1}, endBeat: {n:4,d:1},
    baseCompositionSha256: view.target.baseCompositionSha256, basePhraseSha256: view.context.rationalContext.phrase.basePhraseSha256, eventIds: view.context.rationalContext.phrase.eventIds,
    events: [{kind:'note',startBeat:{n:0,d:1},durationBeats:{n:2,d:1},midi:65,velocity:90}, {kind:'rest',startBeat:{n:2,d:1},durationBeats:{n:2,d:1}}] }] };
  const compiled = f.compile({ context, response });
  assert.equal(compiled.operations[0].edits[0].type, 'replace_rational_phrase');
  validateStoredCompositionProposal({ ...compiled, baseRevisionId: f.baseRevisionId.toUpperCase() });
  assert.deepEqual(f.compile({ context, response, baseRevisionId: f.baseRevisionId.toUpperCase() }), compiled);
  const successor = selectReinterpretationDraft(compiled.afterDocument, compiled.operations[0].successorSelection);
  assert.equal(successor.document.composition.events.length, 3);
  assert.equal(successor.document.composition.events[1].kind, 'rest');
  assert.deepEqual(compiled.afterDocument.composition, f.document.composition);
});

test('lost proposal-save acknowledgement recovers one exact successor without repeating provider work', async () => {
  const f = await fixture(), messageId = id('lost-alternative-message'), thread = { id: id('lost-alternative-thread'), songId: f.songId };
  const entries = new Map(), records = []; let etag = 0, saved = null, providerCalls = 0, saveCalls = 0;
  const store = createCoproducerProposalStore({ readVersioned: async (song,key) => clone(entries.get(key) ?? null),
    compareAndSwap: async (song,key,expected,value) => { const old = entries.get(key); if ((old?.etag ?? null) !== expected) return false; entries.set(key,{etag:String(++etag),value:clone(value)}); return true; } });
  const view = alternativeConversationContext({ document:f.document,baseRevisionId:f.baseRevisionId,selection:f.alternativeEditSelection,context:f.context });
  const requestMessage = { id:messageId,threadId:thread.id,role:'user',kind:'request',content:f.input.message,context:{...view.context,baseRevisionId:f.baseRevisionId,audioExecution:false,compositionExecution:'planning_only',proposalExecutionVersion:1} };
  const repo = { getSong:async()=>({id:f.songId}),getSongPlan:async()=>f.source.plan,isCoproducerProposalCurrent:async()=>true,
    beginCoproducerRequest:async input=>{if(requestMessage.context.requestKey)return {reused:true,message:clone(requestMessage)};Object.assign(requestMessage.context,{requestKey:input.requestKey,requestSha256:input.requestSha256});return {thread,message:clone(requestMessage),source:{...f.source,context:view.context}};},
    listConversationAudioRecords:async()=>clone(records),getCoproducerHistory:async()=>({thread,proposals:saved?[saved.proposal]:[]}),
    recordCoproducerNotice:async input=>{const message={id:input.messageId,context:clone(input.context),content:input.content};records.push(message);return {message};},
    saveCoproducerProposal:async input=>{saveCalls++;if(saved){assert.deepEqual(saved.proposal.operations,input.compiled.operations);return clone(saved);}
      validateStoredCompositionProposal({...input.compiled,baseRevisionId:f.baseRevisionId});
      saved={thread,message:{id:id('lost-saved-proposal-message'),proposalId:id('lost-saved-proposal'),context:{requestMessageId:messageId}},proposal:{id:id('lost-saved-proposal'),baseRevisionId:f.baseRevisionId,status:'proposed',...clone(input.compiled)}};
      records.push(clone(saved.message));throw new Error('Lost proposal SQL acknowledgement');}
  };
  const propose=async input=>{providerCalls++;const requestBodyText=JSON.stringify({input:input.request}),requestBodySha256=sha256Hex(requestBodyText);await input.retainProviderRequest({requestBodyText,requestBodySha256});await input.beforeDispatch({requestBodySha256});const completion={structuredProposal:f.response};await input.retainProviderResponse({rawText:JSON.stringify(completion),complete:true,httpStatus:200});await input.retainProviderCompletion(completion);return completion;};
  const options={coproducerProposalStore:store,repository:repo,propose};
  const request={method:'POST',pathname:`/v1/songs/${f.songId}/coproducer/proposals`,idempotencyKey:'lost-alternative-score-request',body:f.input};
  const admitted=await dispatchCoproducerRoute(request,repo,options);assert.equal(admitted.status,202);
  await assert.rejects(advanceCoproducerProposal({songId:f.songId,requestMessageId:messageId},options),/Lost proposal SQL acknowledgement/);
  const first=clone(saved.proposal);assert.equal(providerCalls,1);assert.equal((await store.find(f.songId,messageId)).phase,'saving');
  assert.equal((await advanceCoproducerProposal({songId:f.songId,requestMessageId:messageId},options)).status,'succeeded');
  assert.equal(providerCalls,1);assert.equal(saveCalls,2);assert.deepEqual(saved.proposal,first);
  const replay=await dispatchCoproducerRoute(request,repo,options);assert.equal(replay.body.reused,true);assert.deepEqual(replay.body.proposal.operations,first.operations);
  assert.equal(first.afterDocument.compositionDraftMaterial.alternatives.length,2);
});


test('an applied production receipt is archived at its exact ancestor while musical state and pinned dependencies survive', async () => {
  const f = await fixture();
  const source = { songId:f.songId,baseRevisionId:f.baseRevisionId,document:clone(f.document),references:[] };
  const binding = createProductionBinding(source);
  const decision = { schemaVersion:1,binding,intent:{ownerBriefReference:productionOwnerBriefHash(source.document),requestedOutcome:'Raise the answer note.',hardRequirements:[],softGoals:[]},materials:[],relationships:[],alternatives:[],openIssues:[],
    operations:[productionOperation('edit_composition',{compositionTargets:['answer:entry'],requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:2,baseRevisionId:f.baseRevisionId,planHash:binding.planHash,compositionHash:binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'answer',partId:'lead',allowedChanges:['pitch'],changes:[{eventId:'answer:entry',midi:49}]}]}})] };
  const applied=clone(materializeProductionComposition({source,decision}).afterDocument);
  applied.rootDependencies=buildSongRootDependencies({document:applied,authorities:[{target:{kind:'part',id:'lead'},mode:'score_authoritative',bounds:null}],dependencies:[
    {id:'pinned-graph',kind:'processing_graph',scope:{kind:'song',id:null},state:'pinned',identity:{id:'existing-graph',version:'1',sha256:'a'.repeat(64)},requires:[],reason:null},
    {id:'pinned-instrument',kind:'instrument',scope:{kind:'part',id:'lead'},state:'pinned',identity:{id:'existing-instrument',version:'1',sha256:'b'.repeat(64)},requires:[],reason:null}
  ]});
  validateProductionDecision(applied.production,{document:applied,songId:f.songId,references:[]});
  const compiled=f.compile({document:applied});
  validateStoredCompositionProposal({...compiled,baseRevisionId:f.baseRevisionId});
  assert.equal(compiled.afterDocument.production,undefined);
  assert.deepEqual(compiled.afterDocument.productionArchive,{schemaVersion:1,sourceRevisionId:f.baseRevisionId,productionHash:hash(applied.production),applicationHash:hash(applied.production.application)});
  validateProductionDecision(applied.production,{document:applied,songId:f.songId,references:[]});
  for(const key of ['composition','arrangement','compositionConstraints','audioPlan'])assert.deepEqual(compiled.afterDocument[key],applied[key]);
  assert.deepEqual(compiled.afterDocument.rootDependencies.authorities,applied.rootDependencies.authorities);
  assert.deepEqual(compiled.afterDocument.rootDependencies.dependencies,applied.rootDependencies.dependencies);
  const {planStructureHash:beforeStructure,...beforeBindings}=applied.rootDependencies.contentBindings;
  const {planStructureHash:afterStructure,...afterBindings}=compiled.afterDocument.rootDependencies.contentBindings;
  assert.deepEqual(afterBindings,{...beforeBindings,productionHash:null});assert.notEqual(afterStructure,beforeStructure);
});

for (const multiVoice of [false, true]) test(`coincident rhythm edits preserve deterministic cross-part${multiVoice ? ' and multi-voice' : ''} order in compile and Apply`, async () => {
  const beat = n => ({ n, d: 1 }), plan = musicalPlan();
  plan.parts.push({ id: 'keys', name: 'Piano', role: 'chord support', kind: 'pitched', required: true });
  for (const occurrence of plan.occurrences) occurrence.requiredPartIds = ['lead', 'keys'];
  const authoring = reinterpretationFixture({ authoredPlan: plan }), originalRunStage = authoring.runStage;
  authoring.runStage = async args => {
    const attempt = await originalRunStage(args);
    if (args.stage.endsWith(':palette')) attempt.completion.value.partVocabulary = plan.parts.map(part => ({ partId: part.id, description: part.role }));
    else if (args.request.input.occurrenceId) {
      const authored = unit(args.request.input), occurrence = authored.occurrenceId;
      authored.events[0].durationBeats = beat(1);
      authored.events.push({ ...authored.events[0], id: `${occurrence}:lead-answer`, startBeat: beat(1), durationBeats: beat(3), midi: 67 });
      for (const voice of multiVoice ? ['a', 'z'] : ['a']) {
        const voiceId = `${occurrence}:keys-${voice}`, split = voice === 'a' ? 3 : 1;
        authored.voices.push({ id: voiceId, partId: 'keys', kind: 'pitched', name: `Piano ${voice}` });
        authored.events.push(
          { id: `${voiceId}:start`, partId: 'keys', voiceId, kind: 'note', midi: 48, startBeat: beat(0), durationBeats: beat(split) },
          { id: `${voiceId}:end`, partId: 'keys', voiceId, kind: 'note', midi: 52, startBeat: beat(split), durationBeats: beat(4 - split) });
      }
      if (authored.transition) authored.transition.eventIds = [`${occurrence}:lead-answer`, 'answer:entry'];
      attempt.completion.value = { ...authored, requiredMotifPlacements: {} };
    }
    attempt.completionSha256 = hash(attempt.completion);
    return attempt;
  };
  const saved = await prepareAudioPlanReinterpretationMaterial(authoring), document = saved.material.document;
  const alternativeEditSelection = { draftId: saved.material.alternativeDraftId, materialSha256: saved.material.alternativeMaterialSha256 };
  const before = selectReinterpretationDraft(document, alternativeEditSelection), baseRevisionId = id(`rhythm-order-base-${multiVoice}`);
  const context = { kind: 'song', id: authoring.parentAction.songId,
    rationalSelection: { occurrenceId: 'idea', partId: 'keys', allowedChanges: ['timing'] } };
  const response = { summary: 'Move piano change earlier', rationale: 'Change only selected piano rhythm.', assumptions: [], questions: [], warnings: [], keep: [], noChange: [],
    operations: [{ type: 'edit_rational_composition', occurrenceId: 'idea', partId: 'keys', changes: [
      { eventId: 'idea:keys-a:start', durationBeats: beat(1) },
      { eventId: 'idea:keys-a:end', startBeat: beat(1), durationBeats: beat(3) }] }] };
  const compiled = compileCoproducerProposal({ document, response, baseRevisionId, context, alternativeEditSelection, requestMode: 'conversation', idSeed: id(`rhythm-order-message-${multiVoice}`) });
  assert.equal(validateStoredCompositionProposal({ ...compiled, baseRevisionId }), true);
  const successor = selectReinterpretationDraft(compiled.afterDocument, compiled.operations[0].successorSelection);
  const afterEvents = successor.document.composition.events;
  assert.deepEqual(afterEvents.filter(event => event.startBeat.n === 1 && event.startBeat.d === 1).map(event => event.id),
    multiVoice ? ['idea:keys-a:end', 'idea:keys-z:end', 'idea:lead-answer'] : ['idea:keys-a:end', 'idea:lead-answer']);
  const changes = new Map(response.operations[0].changes.map(({ eventId, ...change }) => [eventId, change]));
  assert.equal(afterEvents.length, before.document.composition.events.length);
  for (const event of before.document.composition.events) assert.deepEqual(afterEvents.find(next => next.id === event.id), { ...event, ...changes.get(event.id) });
  assert.deepEqual(compiled.afterDocument.composition, document.composition);
  assert.deepEqual(compiled.afterDocument.arrangement, document.arrangement);
  assert.deepEqual(compiled.afterDocument.compositionDraftMaterial.alternatives[0], document.compositionDraftMaterial.alternatives[0]);
});
