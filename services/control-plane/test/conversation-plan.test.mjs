import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSongPlan, validateSongPlanDocument } from '../src/song-plan.mjs';
import { applyConversationPassageOperation, canProposeConversationOutline, compileConversationOutline, isConversationOutlineReplaceable, validateConversationDraft } from '../src/conversation-plan.mjs';
import { compileConversationPassage } from '../src/conversation-passage.mjs';
import { compileCoproducerProposal, invokeFoundryCoproducer, validateCoproducerRequest } from '../src/coproducer.mjs';
import { HttpError } from '../src/domain.mjs';

const messageId = 'f18a8cc9-cdb4-4d77-a61d-21a9b3e9f9dd';
const nextMessageId = 'ee80ba84-582a-4af6-8348-87a58f602e25';

function outline({ identityId = null, firstOccurrenceId = null, includeSecondOccurrence = false } = {}) {
  return {
    style: 'Slow, body-heavy groove with one rising refrain motif.',
    tempoBpm: 82,
    feltPulse: 'Half-time weight; leave room around the backbeat.',
    pinnedRequirements: [],
    unresolvedChoices: ['Whether the bridge returns to the refrain or cuts to an instrumental coda.'],
    sectionIdentities: [{
      key: 'rising_refrain',
      id: identityId,
      name: 'Rising Refrain',
      role: 'central melodic/refrain identity',
      lyricsState: 'unresolved',
      recurringIdeas: ['A three-note rise that returns in a lower register.']
    }],
    sequence: [
      {
        key: 'refrain_first',
        id: firstOccurrenceId,
        sectionKey: 'rising_refrain',
        order: 1,
        approximateBars: { min: 8, max: 12 },
        treatment: 'Introduce the rising motif with a restrained low guitar answer.'
      },
      ...(includeSecondOccurrence ? [{
        key: 'refrain_return',
        id: null,
        sectionKey: 'rising_refrain',
        order: 2,
        approximateBars: { min: 8, max: 16 },
        treatment: 'Return to the same identity with heavier drums and a longer final hold.'
      }] : [])
    ]
  };
}

function conversationResponse(outlineValue) {
  return {
    summary: 'A first reviewable outline centered on a recurring refrain.',
    rationale: 'The repeated identity lets the arrangement grow without introducing a second hook.',
    assumptions: ['The tempo and bar ranges are starting suggestions.'],
    questions: [],
    warnings: [],
    keep: [],
    noChange: [],
    operations: [{ type: 'set_outline', outline: outlineValue }]
  };
}

test('conversation mode accepts plain quoted direction and preserves exact materials outside model-authored outline fields', () => {
  const userLyrics = 'A made-up source line for this contract fixture';
  const request = validateCoproducerRequest({
    baseRevisionId: messageId,
    mode: 'conversation',
    message: 'I want a slow groove with an ending that feels "wide open".',
    materials: { lyrics: userLyrics, referenceNotes: '' }
  });
  assert.equal(request.mode, 'conversation');
  assert.equal(request.materials.lyrics, userLyrics);
  assert.equal(request.materials.referenceNotes, '');

  const compiled = compileCoproducerProposal({
    document: blankSongPlan(),
    response: conversationResponse(outline()),
    idSeed: messageId,
    requestMode: request.mode,
    materials: request.materials
  });
  const document = validateSongPlanDocument(compiled.afterDocument);
  assert.equal(document.conversationDraft.materials.lyrics, userLyrics);
  assert.equal(document.sectionDefinitions.length, 1);
  assert.equal(document.sectionDefinitions[0].status, 'open');
  assert.equal(document.sectionDefinitions[0].preserveState, 'open');
  assert.equal(document.sectionDefinitions[0].abc.state, 'none');
  assert.equal(document.sectionDefinitions[0].lyricsState, 'unresolved');
  assert.equal(document.sectionDefinitions[0].lyricsText, undefined);
  assert.equal(document.sectionInstances[0].id, document.conversationDraft.sequence[0].id);
  assert.equal(document.sectionInstances[0].sectionDefinitionId, document.conversationDraft.sectionIdentities[0].id);
  assert.deepEqual(document.conversationDraft.sequence[0].approximateBars, { min: 8, max: 12 });
  assert.equal(isConversationOutlineReplaceable(document), true);
});

test('conversation sender uses the approved max-reasoning envelope and a strict additive schema without Azure access', async () => {
  const savedLyrics = 'Private line that stays outside model-authored fields';
  const sourceDraft = compileConversationOutline({
    document: blankSongPlan(), outline: outline(), idSeed: messageId,
    materials: { lyrics: savedLyrics, referenceNotes: 'Reference: leave air around the refrain.' }
  }).afterDocument;
  const source = {
    context: null,
    song: null,
    plan: { currentRevision: { id: messageId, revisionNumber: 1, document: sourceDraft } },
    conversationMaterials: sourceDraft.conversationDraft.materials,
    conversationHistory: Array.from({ length: 14 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user', content: `saved message ${index + 1}`
    }))
  };
  let tokenScope;
  let requestBody;
  const responseProposal = conversationResponse(outline({
    identityId: sourceDraft.conversationDraft.sectionIdentities[0].id,
    firstOccurrenceId: sourceDraft.conversationDraft.sequence[0].id
  }));
  const result = await invokeFoundryCoproducer({
    request: {
      mode: 'conversation',
      message: 'Make the last chorus feel "wide open".',
      materials: { lyrics: savedLyrics, referenceNotes: 'Reference: leave air around the refrain.' }
    },
    source
  }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
    credential: { async getToken(scope) { tokenScope = scope; return { token: 'fixture-token' }; } },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://<ai-resource>.services.ai.azure.com/openai/v1/responses');
      requestBody = JSON.parse(options.body);
      return new Response(JSON.stringify({
        status: 'completed', model: 'gpt-6-luna-2026-09-22', output_text: JSON.stringify(responseProposal),
        usage: { input_tokens: 100, output_tokens: 100 }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });

  assert.equal(tokenScope, 'https://ai.azure.com/.default');
  assert.equal(result.providerUsage.requested.reasoningEffort, 'max');
  assert.equal(result.providerUsage.requested.maxOutputTokens, 32768);
  assert.equal(result.providerUsage.requested.store, false);
  assert.equal(requestBody.model, 'serviceroad-coproducer-luna');
  assert.equal(requestBody.reasoning.effort, 'max');
  assert.equal(requestBody.max_output_tokens, 32768);
  assert.equal(requestBody.store, false);
  assert.equal(requestBody.text.format.name, 'coproducer_conversation');
  assert.equal(requestBody.text.format.strict, true);

  function assertStrictObjects(schema) {
    if (!schema || typeof schema !== 'object') return;
    assert.equal(Object.hasOwn(schema, 'minItems'), false);
    assert.equal(Object.hasOwn(schema, 'maxItems'), false);
    assert.equal(Object.hasOwn(schema, 'const'), false);
    if (schema.type === 'object') {
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
    }
    if (schema.properties) Object.values(schema.properties).forEach(assertStrictObjects);
    if (schema.items) assertStrictObjects(schema.items);
    if (schema.anyOf) schema.anyOf.forEach(assertStrictObjects);
  }
  const schema = requestBody.text.format.schema;
  assertStrictObjects(schema);
  const operationTypes = schema.properties.operations.anyOf.map(item => item.properties?.type?.enum?.[0]);
  assert.ok(operationTypes.includes('set_outline'));
  assert.ok(operationTypes.includes('create_passage'));
  assert.ok(operationTypes.includes('revise_passage'));
  assert.ok(operationTypes.includes('edit_upper_acoustic_pitches'));
  const createPassageSchema = schema.properties.operations.anyOf.find(item => item.properties?.type?.enum?.[0] === 'create_passage');
  assert.ok(createPassageSchema.properties.passage.properties.key.enum.includes('Am'));
  assert.ok(createPassageSchema.properties.passage.properties.key.enum.includes('F#'));
  assert.ok(createPassageSchema.properties.passage.properties.key.enum.includes('Bbm'));
  assert.equal(createPassageSchema.properties.passage.properties.key.enum.includes('E minor'), false);

  const modelInput = JSON.parse(requestBody.input[0].content[0].text);
  assert.deepEqual(modelInput.materials, { lyrics: savedLyrics, referenceNotes: 'Reference: leave air around the refrain.' });
  assert.deepEqual(modelInput.conversationHistory, source.conversationHistory.slice(-12));
  assert.equal(Object.hasOwn(modelInput.plan.currentRevision.document.conversationDraft, 'materials'), false);
  assert.equal(modelInput.canProposeOutline, true);
  assert.equal(modelInput.canAutosaveOutline, true);
  assert.equal(modelInput.availablePassageSequenceIds[0], sourceDraft.conversationDraft.sequence[0].id);

  let legacyRequestBody;
  await invokeFoundryCoproducer({
    request: { message: 'Keep the arrangement spacious.' }, source
  }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
    credential: { async getToken() { return { token: 'fixture-token' }; } },
    fetchImpl: async (_url, options) => {
      legacyRequestBody = JSON.parse(options.body);
      return new Response(JSON.stringify({
        model: 'gpt-6-luna-2026-09-22', status: 'completed', output_text: JSON.stringify({
          summary: 'No structural change.', rationale: 'Keep the prior direction.', assumptions: [],
          questions: [], warnings: [], keep: [], noChange: [], operations: []
        }), usage: { input_tokens: 10, output_tokens: 10 }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(legacyRequestBody.text.format.name, 'coproducer_proposal');
  function containsLegacySchemaKeyword(schema, keyword) {
    if (!schema || typeof schema !== 'object') return false;
    if (Object.hasOwn(schema, keyword)) return true;
    return Object.values(schema).some(value => Array.isArray(value)
      ? value.some(item => containsLegacySchemaKeyword(item, keyword))
      : containsLegacySchemaKeyword(value, keyword));
  }
  assertStrictObjects(legacyRequestBody.text.format.schema);
  assert.equal(containsLegacySchemaKeyword(legacyRequestBody.text.format.schema, 'const'), false);
  assert.equal(containsLegacySchemaKeyword(legacyRequestBody.text.format.schema, 'maxItems'), false);
  assert.match(JSON.stringify(legacyRequestBody.text.format.schema), /Application validation requires.*maxItems=/);
});

test('passage compiler accepts its compact-key contract fixture and rejects a prose key', () => {
  const sequenceId = '8bd337b4-a864-48af-a671-8023e75f7b87';
  const passage = {
    title: 'Refrain figure', key: 'Am', tempoBpm: 82,
    meter: { numerator: 4, denominator: 4 }, barCount: 1,
    tracks: [{
      id: 'low_guitar', name: 'Low guitar', role: 'riff root',
      events: [
        { barOffset: 0, start16th: 0, duration16ths: 4, kind: 'note', midi: 40 },
        { barOffset: 0, start16th: 4, duration16ths: 12, kind: 'rest', midi: null }
      ]
    }],
    harmony: [{ barOffset: 0, start16th: 0, duration16ths: 16, symbol: 'Am(add9)', voicingMidi: [45, 52, 57] }]
  };
  assert.doesNotThrow(() => compileConversationPassage({ type: 'create_passage', sequenceId, passage }));
  assert.throws(() => compileConversationPassage({
    type: 'create_passage', sequenceId, passage: { ...passage, key: 'E minor' }
  }), error => error instanceof HttpError && /supported major or minor key/.test(error.message));
});

test('outline revisions retain server IDs, pinned requirements, and exact materials while adding a recurrence', () => {
  const first = compileConversationOutline({
    document: blankSongPlan(),
    outline: outline(),
    idSeed: messageId,
    materials: { lyrics: 'Exact retained source material.', referenceNotes: 'Roomy reference mix.' }
  });
  first.afterDraft.pinnedRequirements.push('Keep the slow half-time pulse.');
  const identityId = first.afterDraft.sectionIdentities[0].id;
  const occurrenceId = first.afterDraft.sequence[0].id;

  const second = compileConversationOutline({
    document: first.afterDocument,
    outline: outline({ identityId, firstOccurrenceId: occurrenceId, includeSecondOccurrence: true }),
    idSeed: nextMessageId
  });
  assert.equal(second.afterDraft.sectionIdentities[0].id, identityId);
  assert.equal(second.afterDraft.sequence[0].id, occurrenceId);
  assert.notEqual(second.afterDraft.sequence[1].id, occurrenceId);
  assert.deepEqual(second.afterDraft.sequence.map(item => item.sectionId), [identityId, identityId]);
  assert.deepEqual(second.afterDraft.pinnedRequirements, ['Keep the slow half-time pulse.']);
  assert.deepEqual(second.afterDraft.materials, first.afterDraft.materials);
  assert.equal(validateSongPlanDocument(second.afterDocument).sectionInstances[1].occurrence, 2);
});

test('conversation outline replacement fails closed after a passage or a user-authored section change', () => {
  const first = compileConversationOutline({ document: blankSongPlan(), outline: outline(), idSeed: messageId });
  const sequenceId = first.afterDraft.sequence[0].id;
  const withPassage = applyConversationPassageOperation(first.afterDocument, {
    type: 'create_passage',
    sequenceId,
    passage: {
      title: 'Refrain seed', key: 'Am', tempoBpm: 82, meter: { numerator: 4, denominator: 4 }, barCount: 2,
      tracks: [{
        id: 'low_guitar', name: 'Low guitar', role: 'root-and-fifth pulse',
        events: [
          { barOffset: 0, start16th: 0, duration16ths: 4, kind: 'note', midi: 45 },
          { barOffset: 0, start16th: 4, duration16ths: 12, kind: 'rest', midi: null },
          { barOffset: 1, start16th: 0, duration16ths: 16, kind: 'note', midi: 52 }
        ]
      }],
      harmony: [
        { barOffset: 0, start16th: 0, duration16ths: 16, symbol: 'Am', voicingMidi: [45, 52, 57] },
        { barOffset: 1, start16th: 0, duration16ths: 16, symbol: 'F', voicingMidi: [41, 53, 57] }
      ]
    }
  });
  assert.equal(isConversationOutlineReplaceable(withPassage.afterDocument), false);
  assert.equal(canProposeConversationOutline(withPassage.afterDocument), true);
  assert.equal(withPassage.afterDocument.composition, undefined);
  assert.equal(validateSongPlanDocument(withPassage.afterDocument).conversationDraft.passages.length, 1);

  const outlineAfterPassage = outline({
    identityId: first.afterDraft.sectionIdentities[0].id,
    firstOccurrenceId: sequenceId
  });
  outlineAfterPassage.sequence[0].approximateBars = { min: 1, max: 12 };
  const keptDirection = compileConversationOutline({
    document: withPassage.afterDocument,
    outline: outlineAfterPassage,
    idSeed: nextMessageId
  });
  assert.deepEqual(keptDirection.afterDraft.passages, withPassage.afterDraft.passages);
  assert.equal(keptDirection.afterDraft.sequence[0].id, sequenceId);
  assert.equal(isConversationOutlineReplaceable(keptDirection.afterDocument), false);
  const tooShort = outlineAfterPassage;
  tooShort.sequence[0].approximateBars = { min: 1, max: 1 };
  assert.throws(() => compileConversationOutline({ document: withPassage.afterDocument, outline: tooShort, idSeed: 'b4d8edca-cf81-4c58-a7db-018c22eac9b9' }), error =>
    error instanceof HttpError && error.code === 'coproducer_response_invalid' && /at least as long/.test(error.message));

  const manuallyChanged = structuredClone(first.afterDocument);
  manuallyChanged.sectionDefinitions[0].musicalNotes = 'A human changed this note after the draft was saved.';
  assert.equal(isConversationOutlineReplaceable(manuallyChanged), false);
  assert.throws(() => compileConversationOutline({ document: manuallyChanged, outline: outline(), idSeed: nextMessageId }), error =>
    error instanceof HttpError && error.code === 'conversation_outline_not_replaceable');
});

test('conversation updates preserve existing legacy symbolic edit handling and legacy request shape', () => {
  const legacy = validateCoproducerRequest({ baseRevisionId: messageId, message: 'Change the rhythm section.' });
  assert.deepEqual(legacy, { baseRevisionId: messageId, message: 'Change the rhythm section.', context: null });

  const document = {
    schemaVersion: 1,
    sectionDefinitions: [{
      id: 'db0a5b5d-80f5-4f29-92e8-c90e4b32a478', name: 'Verse', kind: 'verse', status: 'open',
      lyricsState: 'unresolved', musicalNotes: 'Leave space for the vocal.', preserveState: 'open', abc: { state: 'none' }
    }],
    sectionInstances: [{
      id: '9f162d52-2788-4df8-a506-7d64e67a2345', sectionDefinitionId: 'db0a5b5d-80f5-4f29-92e8-c90e4b32a478',
      order: 1, occurrence: 1, treatment: 'sparse first entrance'
    }],
    notes: 'Keep the existing form.'
  };
  const response = {
    summary: 'Keep the arrangement direction in the Plan notes.',
    rationale: 'This remains a bounded Plan-field update.',
    assumptions: [], questions: [], warnings: [], keep: [], noChange: [],
    operations: [{ type: 'set_field', target: { kind: 'plan', id: null }, field: 'notes', value: 'Keep the existing form and leave room before the refrain.', preserveMelody: null }]
  };
  const compiled = compileCoproducerProposal({ document, response, idSeed: messageId, requestMode: 'conversation' });
  assert.equal(compiled.operations[0].type, 'set_field');
  assert.equal(compiled.afterDocument.notes, response.operations[0].value);
});
