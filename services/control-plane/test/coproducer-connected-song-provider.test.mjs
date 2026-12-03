import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.mjs';
import { blankSongPlan } from '../src/song-plan.mjs';
import { invokeFoundryCoproducer, requestsConnectedSongDraft } from '../src/coproducer.mjs';


function assertRequestedUsage(actual, expected) {
  const { requestCapacity, ...requested } = actual;
  assert.deepEqual(requested, expected);
  assert.equal(requestCapacity.version, 'luna-request-capacity-v1');
  assert.equal(requestCapacity.maxOutputTokens, expected.maxOutputTokens);
  assert.equal(requestCapacity.requestedInputTargetTokens, 900000);
  assert.equal(requestCapacity.inputTokenCountVerified, false);
  assert.equal(requestCapacity.inputTargetEnforced, false);
  assert.equal(requestCapacity.bytesAreTokens, false);
  assert.equal(requestCapacity.endToEndInputTargetSupport, 'unqualified');
  assert.ok(requestCapacity.requestEnvelopeBytes > 0);
  assert.ok(requestCapacity.requestEnvelopeBytes <= requestCapacity.requestEnvelopeMaxBytes);
}

const revisionId = 'f18a8cc9-cdb4-4d77-a61d-21a9b3e9f9dd';

const providerIdea = {
  proposalId: '2db33a12-9a42-43f7-9dcb-6e47543c0a3f',
  baseRevisionId: revisionId,
  status: 'stale',
  userAccepted: false,
  passage: {
    id: 'b726f2ad-ccdc-42f4-849a-1746b0d62791',
    sequenceId: 'ddc1002b-f9cb-4c5f-8f4b-631645c5d53f',
    title: 'Offered picked chords',
    key: 'Em',
    tempoBpm: 78,
    meter: { numerator: 4, denominator: 4 },
    barCount: 1,
    contentSha256: 'a'.repeat(64),
    abc: { format: 'test-only', text: 'private derived ABC omitted from provider input', sha256: 'b'.repeat(64) },
    tracks: [{
      id: 'picked', name: 'Picked guitar', role: 'picked_guitar',
      events: [{ eventId: 'event-private-id', barOffset: 0, start16th: 0, duration16ths: 4, kind: 'note', midi: 52 }]
    }],
    harmony: [{ eventId: 'chord-private-id', barOffset: 0, start16th: 0, duration16ths: 16, symbol: 'Em(add9)', voicingMidi: [52, 59, 62, 64] }]
  }
};

function countSchemaProperties(schema) {
  let count = 0;
  let maximumObjectDepth = 0;
  const unsupportedKeywords = new Set();
  const walk = (node, depth = 0) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child, depth);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (Object.hasOwn(node, 'minItems')) unsupportedKeywords.add('minItems');
    if (Object.hasOwn(node, 'maxItems')) unsupportedKeywords.add('maxItems');
    if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) {
      depth += 1;
      maximumObjectDepth = Math.max(maximumObjectDepth, depth);
    }
    if (node.properties && typeof node.properties === 'object') {
      count += Object.keys(node.properties).length;
      for (const child of Object.values(node.properties)) walk(child, depth);
    }
    if (node.items) walk(node.items, depth);
    for (const key of ['anyOf', 'oneOf', 'allOf']) if (node[key]) walk(node[key], depth);
  };
  walk(schema);
  return { count, maximumObjectDepth, unsupportedKeywords };
}

async function sendConversation(message, { onResponseCreated, ...invokeOptions } = {}) {
  let requestBody;
  let providerResponse;
  const result = await invokeFoundryCoproducer({
    request: { mode: 'conversation', message },
    source: {
      context: null,
      song: null,
      plan: { currentRevision: { id: revisionId, revisionNumber: 1, document: blankSongPlan() } },
      conversationHistory: [],
      conversationIdeas: [providerIdea]
    }
  }, {
    endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment: 'serviceroad-coproducer-luna',
    credential: { async getToken() { return { token: 'offline-test-token' }; } },
    acquireSlot: async () => async () => {},
    verifyDeployment: async () => ({ model: 'gpt-6-luna', version: '2026-09-22', checkedAt: Date.now() }),
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      providerResponse = new Response(JSON.stringify({
        status: 'completed',
        id: 'resp_connected_song_contract_test',
        model: 'serviceroad-coproducer-luna',
        output_text: JSON.stringify({
          summary: 'No connected-song operation without a conversational outline.',
          rationale: 'The source remains a blank Song Plan.',
          assumptions: [], questions: ['Create the outline first.'], warnings: [], keep: [], noChange: [], operations: []
        }),
        usage: { input_tokens: 90, output_tokens: 30, total_tokens: 120 }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
      onResponseCreated?.(providerResponse);
      return providerResponse;
    },
    ...invokeOptions
  });
  return { requestBody, result, providerResponse };
}

test('whole-song intent selects a dedicated bounded strict schema and sends pending passage notes without derived ABC', async () => {
  assert.equal(requestsConnectedSongDraft('Develop the rest into a draft so I can hear where this is going.'), true);
  assert.equal(requestsConnectedSongDraft('Give me a connected draft of the whole thing.'), true);
  assert.equal(requestsConnectedSongDraft('I want to hear how the whole thing develops before deciding.'), true);
  assert.equal(requestsConnectedSongDraft('Make the picked chord darker.'), false);
  assert.equal(requestsConnectedSongDraft('Give me a playable passage for the opening.'), false);

  const signalDeadlines = [];
  const dispatcherConfigs = [];
  let providerResponse;
  let dispatcherClosedAfterBody = false;
  const { requestBody, result } = await sendConversation('Develop the rest into a draft so I can hear where this is going.', {
    onResponseCreated(response) { providerResponse = response; },
    timeoutSignal(timeoutMs) {
      signalDeadlines.push(timeoutMs);
      return new AbortController().signal;
    },
    dispatcherFactory(options) {
      dispatcherConfigs.push(options);
      return { async close() { dispatcherClosedAfterBody = providerResponse.bodyUsed; } };
    }
  });
  assert.equal(requestBody.reasoning.effort, 'max');
  assert.equal(requestBody.max_output_tokens, 65536);
  assert.equal(requestBody.store, false);
  assert.equal(requestBody.text.format.name, 'coproducer_connected_song');
  assert.equal(requestBody.text.format.strict, true);

  const schema = requestBody.text.format.schema;
  const metrics = countSchemaProperties(schema);
  assert.ok(metrics.count <= 100, `schema has ${metrics.count} object properties`);
  assert.ok(metrics.maximumObjectDepth <= 5, `schema nests ${metrics.maximumObjectDepth} objects deep`);
  assert.deepEqual([...metrics.unsupportedKeywords], []);
  const operationSchema = schema.properties.operations.anyOf.find(branch => branch.properties?.type?.enum?.includes('develop_connected_song'));
  assert.ok(operationSchema);
  assert.ok(schema.properties.operations.anyOf.some(branch => branch.type === 'null'));
  assert.deepEqual(operationSchema.properties.type.enum, ['develop_connected_song']);
  assert.deepEqual(operationSchema.required, ['type', 'song']);
  assert.equal(operationSchema.additionalProperties, false);
  const phraseVariants = operationSchema.properties.song.properties.phrases.items.anyOf;
  assert.equal(phraseVariants.length, 2);
  const nullRelatedPhrase = phraseVariants.find(variant => variant.properties.relation.enum.includes('transition'));
  const keyedRelatedPhrase = phraseVariants.find(variant => variant.properties.relation.enum.includes('picked_connection'));
  assert.ok(nullRelatedPhrase);
  assert.deepEqual(nullRelatedPhrase.properties.relation.enum, ['none', 'transition']);
  assert.deepEqual(nullRelatedPhrase.properties.relatedPhraseKey, { type: ['string', 'null'], enum: [null] });
  assert.deepEqual(nullRelatedPhrase.required, [
    'key', 'name', 'trackKey', 'role', 'lengthBars', 'relatedPhraseKey', 'relation'
  ]);
  assert.equal(nullRelatedPhrase.additionalProperties, false);
  assert.ok(keyedRelatedPhrase);
  assert.deepEqual(keyedRelatedPhrase.properties.relation.enum, ['picked_connection', 'development']);
  const {description: relatedKeyDescription, ...relatedKeyShape} = keyedRelatedPhrase.properties.relatedPhraseKey;
  assert.deepEqual(relatedKeyShape, { type: 'string' });
  assert.match(relatedKeyDescription, /compiler limit 1–32 characters/);
  assert.match(relatedKeyDescription, /These bounds are not provider-enforced/);
  assert.deepEqual(keyedRelatedPhrase.required, [
    'key', 'name', 'trackKey', 'role', 'lengthBars', 'relatedPhraseKey', 'relation'
  ]);
  assert.equal(keyedRelatedPhrase.additionalProperties, false);
  assert.match(requestBody.instructions, /relatedPhraseKey=null for relation none or transition/);

  const providerInput = JSON.parse(requestBody.input[0].content[0].text);
  assert.equal(providerInput.canDevelopConnectedSong, false);
  assert.equal(providerInput.conversationIdeas[0].status, 'stale');
  assert.equal(providerInput.conversationIdeas[0].userAccepted, false);
  assert.equal(providerInput.conversationIdeas[0].contentSha256, 'a'.repeat(64));
  assert.equal(providerInput.conversationIdeas[0].passage.tracks[0].events[0].midi, 52);
  assert.equal(providerInput.conversationIdeas[0].passage.tracks[0].id, 'picked');
  assert.equal(providerInput.conversationIdeas[0].passage.tracks[0].events[0].eventId, 'event-private-id');
  assert.equal(providerInput.conversationIdeas[0].passage.harmony[0].eventId, 'chord-private-id');
  assert.equal(providerInput.conversationIdeas[0].passage.harmony[0].symbol, 'Em(add9)');
  assert.equal(Object.hasOwn(providerInput.conversationIdeas[0].passage, 'abc'), false);
  assert.equal(JSON.stringify(providerInput).includes('private derived ABC'), false);
  assert.equal(result.providerUsage.reported.responseId, 'resp_connected_song_contract_test');
  assert.equal(result.providerUsage.reported.model, 'serviceroad-coproducer-luna');
  assert.equal(result.providerUsage.requested.maxOutputTokens, 65536);
  assert.deepEqual(signalDeadlines, [600000]);
  assert.deepEqual(dispatcherConfigs, [{ headersTimeout: 630000, bodyTimeout: 630000 }]);
  assert.equal(dispatcherClosedAfterBody, true);
  assertRequestedUsage(result.providerUsage.requested, {
    deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max', maxOutputTokens: 65536, store: false,
    providerTimeoutMs: 600000, headersTimeoutMs: 630000, bodyTimeoutMs: 630000
  });
  assert.equal(result.providerUsage.diagnostics.providerTimeoutMs, 600000);
  assert.equal(result.providerUsage.diagnostics.headersTimeoutMs, 630000);
  assert.equal(result.providerUsage.diagnostics.bodyTimeoutMs, 630000);
  assert.equal(result.providerUsage.diagnostics.providerResponseId, 'resp_connected_song_contract_test');
  assert.equal(result.providerUsage.diagnostics.providerModel, 'serviceroad-coproducer-luna');
});

test('ordinary conversation directions retain the existing conversation schema', async () => {
  const signalDeadlines = [];
  let dispatcherBuilds = 0;
  const { requestBody, result } = await sendConversation('Make the picked chord darker.', {
    timeoutSignal(timeoutMs) {
      signalDeadlines.push(timeoutMs);
      return new AbortController().signal;
    },
    dispatcherFactory() {
      dispatcherBuilds += 1;
      return { async close() {} };
    }
  });
  assert.equal(requestBody.text.format.name, 'coproducer_conversation');
  assert.equal(requestBody.max_output_tokens, 32768);
  assert.equal(result.providerUsage.requested.maxOutputTokens, 32768);
  assert.deepEqual(signalDeadlines, [config.coproducerTimeoutMs]);
  assert.equal(dispatcherBuilds, 1);
  assertRequestedUsage(result.providerUsage.requested, {
    deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max', maxOutputTokens: 32768, store: false
  });
  assert.equal(Object.hasOwn(result.providerUsage.diagnostics, 'providerTimeoutMs'), false);
  const variants = requestBody.text.format.schema.properties.operations.anyOf.filter(branch => branch.properties);
  assert.ok(requestBody.text.format.schema.properties.operations.anyOf.some(branch => branch.type === 'null'));
  assert.ok(variants.some(item => item.properties.type.enum?.includes('set_outline')));
  assert.ok(variants.some(item => item.properties.type.enum?.includes('create_passage')));
});

test('connected-song transport timeout keeps the selected deadline receipt and makes one attempt', async () => {
  const signalDeadlines = [];
  const dispatcherConfigs = [];
  let dispatcherCloses = 0;
  let attempts = 0;
  await assert.rejects(sendConversation('Develop the rest into a draft so I can hear where this is going.', {
    timeoutSignal(timeoutMs) {
      signalDeadlines.push(timeoutMs);
      return new AbortController().signal;
    },
    dispatcherFactory(options) {
      dispatcherConfigs.push(options);
      return { async close() { dispatcherCloses += 1; } };
    },
    fetchImpl: async () => {
      attempts += 1;
      throw new DOMException('simulated transport deadline', 'TimeoutError');
    }
  }), error => {
    assert.equal(error.code, 'coproducer_timeout');
    assert.equal(error.details.attemptCount, 1);
    assertRequestedUsage(error.details.requested, {
      deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max', maxOutputTokens: 65536, store: false,
      providerTimeoutMs: 600000, headersTimeoutMs: 630000, bodyTimeoutMs: 630000
    });
    return true;
  });
  assert.equal(attempts, 1);
  assert.equal(dispatcherCloses, 1);
  assert.deepEqual(signalDeadlines, [600000]);
  assert.deepEqual(dispatcherConfigs, [{ headersTimeout: 630000, bodyTimeout: 630000 }]);
});
