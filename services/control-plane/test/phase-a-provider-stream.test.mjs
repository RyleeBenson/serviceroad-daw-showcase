import test from 'node:test';
import assert from 'node:assert/strict';
import { invokePhaseALuna } from '../src/phase-a-provider.mjs';
import { HttpError, sha256Hex, stableJson } from '../src/domain.mjs';

const endpoint = 'https://<ai-resource>.services.ai.azure.com/openai/v1';
const deployment = 'serviceroad-coproducer-luna';
const encoder = new TextEncoder();

function sseEvent(type, payload) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: 0, ...payload })}\n\n`;
}

function byteResponse(text, { status = 200, headers = {} } = {}) {
  const bytes = encoder.encode(text);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 13) chunks.push(bytes.slice(offset, offset + 13));
  if (chunks.length === 0) chunks.push(new Uint8Array());
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  });
  return new Response(body, { status, headers });
}

function completedResponse({ id = 'resp-complete', model = deployment, value = { phrase: 'final structured response' }, status = 'completed', extra = {} } = {}) {
  return {
    id,
    status,
    model,
    output: [{
      id: 'msg-1',
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: JSON.stringify(value) }]
    }],
    usage: { input_tokens: 12, output_tokens: 34, total_tokens: 46 },
    error: null,
    incomplete_details: null,
    ...extra
  };
}

function streamFor(response, { delta = 'THIS MUST NOT BE ACCEPTED', extraEvents = [] } = {}) {
  return [
    sseEvent('response.created', { response: { id: response.id, status: 'in_progress' }, sequence_number: 0 }),
    sseEvent('response.output_text.delta', { delta, sequence_number: 1 }),
    ...extraEvents,
    sseEvent(`response.${response.status}`, { response, sequence_number: extraEvents.length + 2 })
  ].join('');
}

function mockedProvider(responseFactory) {
  const calls = [];
  const feedback = [];
  const released = [];
  let markCount = 0;
  let credentialCalls = 0;
  let deploymentChecks = 0;

  const invoke = (input, overrides = {}) => invokePhaseALuna(input, {
    endpoint,
    deployment,
    timeoutMs: 60_000,
    credential: { getToken: async scope => {
      credentialCalls += 1;
      assert.equal(scope, 'https://ai.azure.com/.default');
      return { token: 'test-only-token' };
    } },
    verifyDeployment: async () => {
      deploymentChecks += 1;
      return { model: 'gpt-6-luna', version: '2026-09-22', checkedAt: Date.now() };
    },
    acquireSlot: async () => {
      const release = async value => { released.push(value); };
      release.markDispatched = async ({ beforeDispatch } = {}) => {
        markCount += 1;
        if (beforeDispatch) await beforeDispatch();
      };
      release.markDispatched.supportsFinalCheck = true;
      release.observeResponse = async value => { feedback.push(value); };
      return release;
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return responseFactory(calls.at(-1));
    },
    ...overrides
  });

  return {
    invoke,
    calls,
    feedback,
    released,
    get markCount() { return markCount; },
    get credentialCalls() { return credentialCalls; },
    get deploymentChecks() { return deploymentChecks; }
  };
}

const requestArgs = {
  instructions: 'Compose the approved unit.',
  input: { occurrenceId: 'opening', reference: 'fixture' },
  schema: { type: 'object', properties: { phrase: { type: 'string' } }, required: ['phrase'], additionalProperties: false }
};

test('every response form verifies the deployment inside the final dispatch gate before inference', async t => {
  for (const stream of [true, false]) {
    for (const model of [deployment, 'gpt-6-luna', 'gpt-6-luna-2026-09-22']) {
      await t.test(`${stream ? 'stream' : 'JSON'} response identifying ${model}`, async () => {
        const order = [];
        const verified = { model: 'gpt-6-luna', version: '2026-09-22', checkedAt: Date.now() };
        const response = completedResponse({ model });
        const mock = mockedProvider(() => {
          order.push('inference');
          return byteResponse(stream ? streamFor(response) : JSON.stringify(response));
        });
        const result = await mock.invoke({ ...requestArgs, stream, beforeDispatch: async () => { order.push('checkpoint'); } }, {
          verifyDeployment: async () => {
            assert.equal(mock.markCount, 1, 'verification runs after admission waiting');
            order.push('verify');
            return verified;
          }
        });
        assert.deepEqual(order, ['verify', 'checkpoint', 'inference']);
        assert.equal(mock.calls.length, 1);
        assert.equal(mock.calls[0].body.model, deployment);
        assert.equal(mock.calls[0].body.reasoning.effort, 'max');
        assert.equal(mock.calls[0].body.store, false);
        assert.deepEqual(result.value, { phrase: 'final structured response' });
        assert.equal(result.evidence.model, model);
        assert.equal(result.evidence.resolvedModel, model === deployment ? verified.model : model);
        assert.equal(result.evidence.resolvedModelVersion, verified.version);
        assert.equal(result.evidence.deploymentVerifiedAt, new Date(verified.checkedAt).toISOString());
        assert.equal(mock.released.length, 1);
      });
    }
  }
});

test('deployment verification failure is not dispatched, releases admission and never retries inference', async t => {
  const failures = [
    ['different model', async () => ({ model: 'other-model', checkedAt: Date.now() }), 'composer_model_mismatch'],
    ['missing model', async () => null, 'composer_model_mismatch'],
    ['unavailable verification', async () => { throw new HttpError(503, 'composer_verification_unavailable', 'Deployment verification unavailable.'); }, 'composer_verification_unavailable'],
    ['invalid verification configuration', async () => { throw new HttpError(503, 'composer_verification_not_configured', 'Deployment verification not configured.'); }, 'composer_verification_not_configured']
  ];
  for (const [name, verify, code] of failures) {
    for (const stream of [true, false]) {
      await t.test(`${name}, ${stream ? 'stream' : 'JSON'}`, async () => {
        let checks = 0;
        const response = completedResponse({ model: 'gpt-6-luna' });
        const mock = mockedProvider(() => byteResponse(stream ? streamFor(response) : JSON.stringify(response)));
        await assert.rejects(mock.invoke({ ...requestArgs, stream }, {
          verifyDeployment: async () => { checks += 1; return verify(); }
        }), error => {
          assert.equal(error.code, code);
          assert.equal(error.details.evidence.outcome, 'not_dispatched');
          assert.equal(error.details.evidence.status, 'not_dispatched');
          assert.equal(error.details.evidence.dispatchedAt, undefined);
          assert.equal(error.details.evidence.httpStatus, undefined);
          assert.equal(error.details.evidence.output, undefined);
          assert.equal(error.details.evidence.resolvedModel, undefined);
          assert.ok(error.details.evidence.completedAt);
          return true;
        });
        assert.equal(checks, 1);
        assert.equal(mock.calls.length, 0);
        assert.equal(mock.feedback.length, 0);
        assert.deepEqual(mock.released, [null]);
      });
    }
  }
});

test('a repeated final admission check re-verifies before dispatch rather than reusing an invocation-local result', async () => {
  let checks = 0;
  const mock = mockedProvider(() => byteResponse(streamFor(completedResponse())));
  const release = async feedback => { mock.released.push(feedback); };
  release.markDispatched = async ({ beforeDispatch }) => {
    await beforeDispatch();
    // A shared cooldown can require another final check after a new admission wait.
    await beforeDispatch();
  };
  release.markDispatched.supportsFinalCheck = true;
  await assert.rejects(mock.invoke(requestArgs, {
    acquireSlot: async () => release,
    verifyDeployment: async () => ({ model: ++checks === 1 ? 'gpt-6-luna' : 'other-model', version:'2026-09-22', checkedAt: Date.now() })
  }), error => error.code === 'composer_model_mismatch' && error.details.evidence.outcome === 'not_dispatched');
  assert.equal(checks, 2);
  assert.equal(mock.calls.length, 0);
  assert.deepEqual(mock.released, [null]);
});

test('cancellation during verification or credential refresh is rechecked before inference', async t => {
  for (const cancelDuring of ['verification', 'credential refresh']) {
    await t.test(cancelDuring, async () => {
      let cancelled = false, credentials = 0, checkpoints = 0;
      const token = { token: 'test-only-token', expiresOnTimestamp: Date.now() + 60_000 };
      const mock = mockedProvider(() => byteResponse(streamFor(completedResponse())));
      await assert.rejects(mock.invoke({ ...requestArgs, beforeDispatch: async () => {
        checkpoints += 1;
        if (cancelled) throw new HttpError(409, 'composition_lease_lost', 'Composition was cancelled.');
      } }, {
        credential: { getToken: async () => {
          credentials += 1;
          if (credentials === 1) return token;
          cancelled = true;
          return { token: 'refreshed-test-only-token', expiresOnTimestamp: Date.now() + 60_000 };
        } },
        verifyDeployment: async () => {
          if (cancelDuring === 'verification') cancelled = true;
          else token.expiresOnTimestamp = Date.now() - 1;
          return { model: 'gpt-6-luna', version: '2026-09-22', checkedAt: Date.now() };
        }
      }), error => error.code === 'composition_lease_lost'
        && error.details.evidence.outcome === 'not_dispatched'
        && error.details.evidence.status === 'not_dispatched'
        && error.details.evidence.dispatchedAt === undefined);
      assert.equal(checkpoints, 1);
      assert.equal(credentials, cancelDuring === 'verification' ? 1 : 2);
      assert.equal(mock.calls.length, 0);
      assert.deepEqual(mock.released, [null]);
    });
  }
});

test('defaults to stream true and parses the full terminal response rather than output deltas', async () => {
  const value = { phrase: 'final structured response' };
  const response = completedResponse({ value });
  const mock = mockedProvider(() => byteResponse(streamFor(response), { headers: { 'content-type': 'text/event-stream' } }));

  const result = await mock.invoke(requestArgs);

  assert.deepEqual(result.value, value);
  assert.notDeepEqual(result.value, { phrase: 'THIS MUST NOT BE ACCEPTED' });
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.markCount, 1);
  assert.equal(mock.credentialCalls, 1);
  assert.equal(mock.deploymentChecks, 1);
  assert.equal(mock.released.length, 1);
  assert.equal(mock.released[0].status, 200);

  const request = mock.calls[0].body;
  assert.equal(mock.calls[0].url, `${endpoint}/responses`);
  assert.equal(request.model, deployment);
  assert.equal(request.reasoning.effort, 'max');
  assert.equal(request.max_output_tokens, 128000);
  assert.equal(request.store, false);
  assert.equal(request.stream, true);
  assert.deepEqual(request.text.format.schema, requestArgs.schema);
  assert.equal(result.evidence.responseStream, true);
  assert.equal(result.evidence.status, 'completed');
  assert.equal(result.evidence.responseId, response.id);
  assert.deepEqual(result.evidence.output, response.output);
  assert.equal(result.evidence.requestSha256, sha256Hex(stableJson(request)));
});

test('explicit stream false preserves the legacy JSON response path', async () => {
  const value = { phrase: 'legacy JSON path' };
  const response = completedResponse({ id: 'resp-legacy', model: 'gpt-6-luna', value });
  const mock = mockedProvider(() => byteResponse(JSON.stringify(response), { headers: { 'content-type': 'application/json' } }));

  const result = await mock.invoke({ ...requestArgs, stream: false });

  assert.deepEqual(result.value, value);
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].body.stream, false);
  assert.equal(mock.calls[0].body.store, false);
  assert.equal(result.evidence.responseStream, false);
  assert.equal(result.evidence.requestSha256, sha256Hex(stableJson(mock.calls[0].body)));
  assert.equal(mock.released.length, 1);
});

test('failed and incomplete terminal responses are retained as evidence and rejected', async () => {
  const failed = completedResponse({
    id: 'resp-failed', status: 'failed', value: { should: 'not parse' },
    extra: { error: { code: 'server_error', message: 'unit failed' } }
  });
  const incomplete = completedResponse({
    id: 'resp-incomplete', status: 'incomplete', value: { partial: true },
    extra: { error: null, incomplete_details: { reason: 'max_output_tokens' } }
  });

  for (const [response, expectedError, expectedOutcome] of [
    [failed, 'unit failed', 'failed'],
    [incomplete, null, 'incomplete']
  ]) {
    const mock = mockedProvider(() => byteResponse(streamFor(response), { headers: { 'content-type': 'text/event-stream' } }));
    await assert.rejects(mock.invoke(requestArgs), error => {
      assert.equal(error.code, 'composer_incomplete');
      const evidence = error.details.evidence;
      assert.equal(evidence.responseStream, true);
      assert.equal(evidence.responseId, response.id);
      assert.equal(evidence.status, response.status);
      assert.equal(evidence.outcome, expectedOutcome);
      assert.deepEqual(evidence.output, response.output);
      if (expectedError) assert.equal(evidence.providerError.message, expectedError);
      else assert.deepEqual(evidence.incompleteDetails, { reason: 'max_output_tokens' });
      return true;
    });
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.released.length, 1);
  }
});

test('unterminated stream stays outcome unknown, does not return a candidate, and is fetched once', async () => {
  const partial = [
    sseEvent('response.created', { response: { id: 'resp-open', status: 'in_progress' }, sequence_number: 0 }),
    sseEvent('response.output_text.delta', { delta: '{"phrase":"partial"}', sequence_number: 1 })
  ].join('');
  const mock = mockedProvider(() => byteResponse(partial, { headers: { 'content-type': 'text/event-stream' } }));

  await assert.rejects(mock.invoke(requestArgs), error => {
    assert.equal(error.code, 'composer_stream_interrupted');
    assert.equal(error.details.evidence.outcome, 'unknown');
    assert.equal(error.details.evidence.responseId, 'resp-open');
    assert.equal(error.details.evidence.streamEventCount, 2);
    assert.equal(error.details.evidence.stream.partialText, partial);
    return true;
  });
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.released.length, 1);
});

test('completed response from an unexpected model is retained and rejected', async () => {
  const response = completedResponse({ id: 'resp-wrong-model', model: 'untrusted-other-model' });
  const mock = mockedProvider(() => byteResponse(streamFor(response), { headers: { 'content-type': 'text/event-stream' } }));

  await assert.rejects(mock.invoke(requestArgs), error => {
    assert.equal(error.code, 'composer_model_mismatch');
    assert.equal(error.details.evidence.model, 'untrusted-other-model');
    assert.equal(error.details.evidence.resolvedModel, undefined);
    assert.equal(error.details.evidence.status, 'completed');
    assert.deepEqual(error.details.evidence.output, response.output);
    return true;
  });
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.released.length, 1);
});

test('HTTP 429 JSON remains available in evidence and releases admission without retry', async () => {
  const json = {
    id: 'resp-throttled',
    status: 'failed',
    model: deployment,
    output: [],
    error: { code: 'rate_limit_exceeded', message: 'mock throttled' }
  };
  const mock = mockedProvider(() => byteResponse(JSON.stringify(json), {
    status: 429,
    headers: {
      'content-type': 'application/json',
      'retry-after': '3',
      'retry-after-ms': '3000',
      'x-ratelimit-remaining-tokens': '0',
      'x-ratelimit-reset-tokens': '8'
    }
  }));

  await assert.rejects(mock.invoke(requestArgs), error => {
    assert.equal(error.code, 'composer_provider_rejected');
    assert.equal(error.details.evidence.httpStatus, 429);
    assert.equal(error.details.evidence.responseId, json.id);
    assert.deepEqual(error.details.evidence.output, []);
    assert.deepEqual(error.details.evidence.providerError, json.error);
    return true;
  });
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.feedback.length, 1);
  assert.equal(mock.feedback[0].status, 429);
  assert.equal(mock.feedback[0].retryAfter, '3');
  assert.equal(mock.released.length, 1);
  assert.equal(mock.released[0].status, 429);
});
