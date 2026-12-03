import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { HttpError } from '../src/domain.mjs';
import { readPhaseAResponseStream } from '../src/phase-a-response-stream.mjs';

const encoder = new TextEncoder();

function encoded(text) {
  return encoder.encode(text);
}

function byteReadable(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  });
}

function responseFor(text, { status = 200, chunkSizes = [] } = {}) {
  const bytes = encoded(text);
  const chunks = [];
  let offset = 0;
  for (const size of chunkSizes) {
    if (offset >= bytes.length) break;
    chunks.push(bytes.slice(offset, Math.min(bytes.length, offset + size)));
    offset += size;
  }
  if (offset < bytes.length || chunks.length === 0) chunks.push(bytes.slice(offset));
  return { status, ok: status >= 200 && status < 300, body: byteReadable(chunks) };
}

function frame(type, payload, { newline = '\n', multiline = false } = {}) {
  const json = JSON.stringify({ type, sequence_number: 0, ...payload });
  const dataLines = multiline
    ? json.replace(/,(?=\"(?:response|output|status|usage|id|model|type)\")/, ',\n')
        .split('\n').map(line => `data: ${line}`).join(newline)
    : `data: ${json}`;
  return `event: ${type}${newline}${dataLines}${newline}${newline}`;
}

function terminalResponse(id = 'resp-1', status = 'completed', extra = {}) {
  return {
    id,
    status,
    model: 'gpt-6-luna',
    output: [{
      id: 'msg-1',
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: '{"riff":"café 🎸"}' }]
    }],
    usage: { input_tokens: 10, output_tokens: 22, total_tokens: 32 },
    ...extra
  };
}

function assertStreamError(error, code) {
  assert.ok(error instanceof HttpError);
  assert.equal(error.status, 502);
  assert.equal(error.code, code);
  assert.ok(error.details?.evidence);
}

test('reads chunked UTF-8 SSE, ignores comments, and returns the full completed response', async () => {
  const response = terminalResponse();
  const text = [
    ': heartbeat comment\r\n\r\n',
    frame('response.created', { response: { id: response.id, status: 'in_progress' }, sequence_number: 0 }, { newline: '\r\n' }),
    frame('response.output_text.delta', { delta: 'café 🎸', sequence_number: 1 }, { newline: '\r\n' }),
    frame('response.completed', { response, sequence_number: 2 }, { newline: '\r\n' })
  ].join('');
  const bytes = encoded(text);
  const guitarOffset = text.indexOf('🎸');
  const splitAt = encoded(text.slice(0, guitarOffset)).length + 2;
  const evidence = {};

  const result = await readPhaseAResponseStream({ status: 200, ok: true, body: byteReadable([
    bytes.slice(0, 17), bytes.slice(17, splitAt), bytes.slice(splitAt, splitAt + 3), bytes.slice(splitAt + 3)
  ]) }, { evidence });

  assert.deepEqual(result, response);
  assert.equal(result.output[0].content[0].text, '{"riff":"café 🎸"}');
  assert.equal(evidence.responseId, response.id);
  assert.equal(evidence.status, 'completed');
  assert.equal(evidence.outcome, 'completed');
  assert.equal(evidence.streamEventCount, 3);
  assert.equal(evidence.stream.terminalEventType, 'response.completed');
});

test('joins multiline data fields before parsing a terminal event', async () => {
  const response = terminalResponse();
  const event = frame('response.completed', { response, sequence_number: 7 }, { multiline: true });
  const result = await readPhaseAResponseStream(responseFor(event));
  assert.deepEqual(result, response);
});

test('returns full failed and incomplete terminal response objects with error details intact', async () => {
  const failed = terminalResponse('resp-failed', 'failed', {
    error: { code: 'server_error', message: 'generation failed' }
  });
  const incomplete = terminalResponse('resp-incomplete', 'incomplete', {
    error: null,
    incomplete_details: { reason: 'max_output_tokens' }
  });
  const failedEvidence = {};
  const incompleteEvidence = {};

  const failedResult = await readPhaseAResponseStream(responseFor(frame('response.failed', { response: failed })), { evidence: failedEvidence });
  const incompleteResult = await readPhaseAResponseStream(responseFor(frame('response.incomplete', { response: incomplete })), { evidence: incompleteEvidence });

  assert.deepEqual(failedResult, failed);
  assert.equal(failedEvidence.outcome, 'failed');
  assert.deepEqual(failedEvidence.providerError, failed.error);
  assert.deepEqual(incompleteResult, incomplete);
  assert.equal(incompleteEvidence.outcome, 'incomplete');
  assert.deepEqual(incompleteEvidence.incompleteDetails, incomplete.incomplete_details);
});

// A provider error is only terminal when bound to a complete failed response.
function failedErrorSequence(providerError, {nested = true, sequence = true} = {}) {
  const response = terminalResponse('resp-error-bound', 'failed', {output: [], error: providerError});
  const event = {type:'error', ...(nested ? {error:providerError} : providerError), ...(sequence ? {sequence_number:1} : {})};
  const text = frame('response.created', {response:{id:response.id,status:'in_progress'},sequence_number:0})
    + `event: error\ndata: ${JSON.stringify(event)}\n\n`
    + frame('response.failed', {response,sequence_number:sequence?2:1});
  return {text,response};
}
test('HTTP 200 error retains exact bytes and only accepts the following bound failed terminal', async () => {
  const providerError={type:'server_error',code:'upstream_failed',message:'try later',param:null};
  const {text,response}=failedErrorSequence(providerError),evidence={};
  assert.deepEqual(await readPhaseAResponseStream(responseFor(text),{evidence}),response);
  assert.equal(evidence.outcome,'failed');assert.equal(evidence.streamEventCount,3);
  assert.equal(evidence.responseId,response.id);assert.equal(evidence.stream.partialText,text);
  assert.equal(evidence.stream.partialByteCount,encoded(text).byteLength);
  assert.equal(evidence.stream.partialSha256,createHash('sha256').update(text).digest('hex'));
  assert.deepEqual(evidence.providerError,providerError);
});
test('bound flat and nested error forms retain complete failed responses without inventing error sequence',async()=>{
  for(const [providerError,options] of [
    [{code:'server_error',message:'flat failure',param:null},{nested:false}],
    [{type:'too_many_requests',code:'no_capacity',headers:{'skip-error-remapping':'true'},message:'nested failure',param:null},{nested:true,sequence:false}]
  ]){
    const {text,response}=failedErrorSequence(providerError,options),evidence={};
    assert.deepEqual(await readPhaseAResponseStream(responseFor(text),{evidence}),response);
    assert.deepEqual(evidence.providerError,providerError);assert.equal(evidence.streamEventCount,3);
    assert.equal(evidence.stream.errorEvents[0].sequenceNumber,options.sequence===false?null:1);
    assert.equal(evidence.terminalSequenceNumber,options.sequence===false?1:2);
  }
});
test('isolated, unbound and malformed error frames cannot establish a terminal provider outcome',async()=>{
  const frames=[
    frame('error',{error:{type:'server_error',code:'upstream_failed',message:'try later',param:null}}),
    'event: error\ndata: {"type":"error","code":"server_error","message":"flat failure","param":null,"sequence_number":4}\n\n',
    'event: error\ndata: {"type":"error","error":{"type":"too_many_requests","code":"no_capacity","message":"nested failure","param":null}}\n\n',
    'event: error\ndata: {"type":"error","code":"server_error","message":"missing sequence","param":null}\n\n',
    'event: error\ndata: {"type":"error","error":{"message":"missing required code and type","param":null}}\n\n'
  ];
  for(const text of frames)await assert.rejects(readPhaseAResponseStream(responseFor(text)),error=>{assertStreamError(error,'composer_stream_protocol_error');return true;});
});

test('HTTP 200 and partial deltas without a terminal event are outcome unknown', async () => {
  const evidence = {};
  const partial = [
    frame('response.created', { response: { id: 'resp-partial', status: 'in_progress' } }),
    frame('response.output_text.delta', { delta: '{"incomplete":' })
  ].join('');

  await assert.rejects(readPhaseAResponseStream(responseFor(partial, { status: 200 }), { evidence }), error => {
    assertStreamError(error, 'composer_stream_interrupted');
    const saved = error.details.evidence;
    assert.equal(saved.outcome, 'unknown');
    assert.equal(saved.responseId, 'resp-partial');
    assert.equal(saved.streamEventCount, 2);
    assert.equal(saved.stream.partialText, partial);
    assert.equal(saved.stream.partialByteCount, encoded(partial).byteLength);
    assert.equal(saved.stream.partialTruncated, false);
    assert.equal(saved.stream.partialSha256, createHash('sha256').update(partial).digest('hex'));
    assert.equal(evidence.streamEventCount, 2);
    return true;
  });
});

test('stream read interruption is outcome unknown and does not leak the transport error', async () => {
  const evidence = {};
  const prefix = frame('response.created', { response: { id: 'resp-cut', status: 'in_progress' } });
  const bytes = encoded(prefix);
  const body = {
    async *[Symbol.asyncIterator]() {
      yield bytes;
      throw Object.assign(new Error('private transport detail'), {
        code: 'ECONNRESET',
        cause: Object.assign(new Error('private cause detail'), { code: 'UND_ERR_SOCKET' })
      });
    }
  };

  await assert.rejects(readPhaseAResponseStream({ status: 200, body }, { evidence }), error => {
    assertStreamError(error, 'composer_stream_interrupted');
    assert.match(error.message, /ended before a terminal/);
    assert.doesNotMatch(error.message, /private transport detail/);
    assert.equal(error.details.evidence.responseId, 'resp-cut');
    assert.equal(error.details.evidence.outcome, 'unknown');
    assert.deepEqual(error.details.evidence.transportError, { name: 'Error', code: 'ECONNRESET', causeName: 'Error', causeCode: 'UND_ERR_SOCKET' });
    assert.doesNotMatch(JSON.stringify(error.details.evidence), /private transport detail|private cause detail/);
    return true;
  });
});

test('rejects malformed event data and event-name/payload disagreement', async () => {
  const malformed = 'event: response.completed\ndata: {"type":"response.completed", bad json}\n\n';
  const mismatched = 'event: response.completed\ndata: {"type":"response.failed","response":{"id":"resp-x","status":"failed"}}\n\n';

  await assert.rejects(readPhaseAResponseStream(responseFor(malformed)), error => {
    assertStreamError(error, 'composer_stream_protocol_error');
    return true;
  });
  await assert.rejects(readPhaseAResponseStream(responseFor(mismatched)), error => {
    assertStreamError(error, 'composer_stream_protocol_error');
    return true;
  });
});

test('rejects terminal events without an identity or with an unexpected response status', async () => {
  const missingId = { status: 'completed', output: [] };
  const emptyId = { id: '  ', status: 'completed', output: [] };
  const wrongStatus = terminalResponse('resp-wrong', 'failed');

  await assert.rejects(readPhaseAResponseStream(responseFor(frame('response.completed', { response: missingId }))), error => {
    assertStreamError(error, 'composer_stream_protocol_error');
    return true;
  });
  await assert.rejects(readPhaseAResponseStream(responseFor(frame('response.completed', { response: emptyId }))), error => {
    assertStreamError(error, 'composer_stream_protocol_error');
    return true;
  });
  await assert.rejects(readPhaseAResponseStream(responseFor(frame('response.completed', { response: wrongStatus }))), error => {
    assertStreamError(error, 'composer_stream_protocol_error');
    return true;
  });
});

test('rejects conflicting response identities and duplicate terminal events', async () => {
  const first = terminalResponse('resp-first');
  const second = terminalResponse('resp-second');
  const conflicting = [
    frame('response.created', { response: { id: first.id, status: 'in_progress' } }),
    frame('response.completed', { response: second })
  ].join('');
  const duplicate = [
    frame('response.completed', { response: first }),
    frame('response.completed', { response: first })
  ].join('');
  const conflictingTerminals = [
    frame('response.completed', { response: first }),
    frame('response.failed', { response: second })
  ].join('');

  await assert.rejects(readPhaseAResponseStream(responseFor(conflicting)), error => {
    assertStreamError(error, 'composer_stream_protocol_error');
    return true;
  });
  await assert.rejects(readPhaseAResponseStream(responseFor(duplicate)), error => {
    assertStreamError(error, 'composer_stream_protocol_error');
    return true;
  });
  await assert.rejects(readPhaseAResponseStream(responseFor(conflictingTerminals)), error => {
    assertStreamError(error, 'composer_stream_protocol_error');
    return true;
  });
});

test('caps partial evidence at 8 MiB while retaining total byte count and full-stream hash', async () => {
  const limit = 8 * 1024 * 1024;
  const partial = `:${'x'.repeat(limit + 32)}\n`;
  const evidence = {};

  await assert.rejects(readPhaseAResponseStream(responseFor(partial), { evidence }), error => {
    assertStreamError(error, 'composer_stream_interrupted');
    const saved = error.details.evidence.stream;
    assert.equal(saved.partialText.length, limit);
    assert.equal(saved.partialTruncated, true);
    assert.equal(saved.partialByteCount, encoded(partial).byteLength);
    assert.equal(saved.partialSha256, createHash('sha256').update(partial).digest('hex'));
    return true;
  });
  assert.equal(evidence.stream.partialText.length, limit);
});
