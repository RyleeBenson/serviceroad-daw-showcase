import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createGenerationResponseEvidence, generationResponseBinding, retainAndParseGenerationResponse } from '../src/generation-response-evidence.mjs';
import { HttpError } from '../src/domain.mjs';
const id = digit => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const claim = { attemptId: id('1'), generation: { id: id('2'), songId: id('3'), projectId: id('4'), submittedRequestHash: 'a'.repeat(64),
  rendererConfiguration: { modelId: 'model', backend: 'cuda', revision: 'revision', imageDigest: `sha256:${'b'.repeat(64)}` }, request: {} } };
const binding = generationResponseBinding(claim);
function fixture({ lostAck = false, corruptRead = false, manifestFail = false, maxBytes = 1024 } = {}) {
  const blobs = new Map(), writes = [];
  const blobStore = {
    async putBuffer(name, bytes) {
      writes.push(name);
      if (manifestFail && name.endsWith('/response.json')) throw new Error('manifest unavailable');
      if (blobs.has(name)) throw Object.assign(new Error('exists'), { statusCode: 412, code: 'ConditionNotMet' });
      blobs.set(name, Buffer.from(bytes));
      if (lostAck) throw new Error('lost upload acknowledgement');
    },
    async downloadBlob(name) {
      if (!blobs.has(name)) throw Object.assign(new Error('missing'), { statusCode: 404, code: 'BlobNotFound' });
      const bytes = corruptRead && name.endsWith('/response.bin') ? Buffer.from('corrupt') : blobs.get(name);
      return { contentLength: bytes.length, readableStreamBody: Readable.from([bytes]) };
    }
  };
  return { blobs, writes, evidence: createGenerationResponseEvidence({ blobStore, maxBytes }) };
}
const response = (text, status = 200) => ({ status, body: Readable.from([Buffer.from(text)]) });
test('exact original bytes and claim survive immutable write/readback and ACK loss', async () => {
  const f = fixture({ lostAck: true }); await f.evidence.start(binding);
  assert.deepEqual(await retainAndParseGenerationResponse(response(' {"ok":true}\n'), binding, f.evidence), { ok: true });
  const saved = await f.evidence.read(binding);
  assert.equal(saved.bytes.toString(), ' {"ok":true}\n'); assert.equal(saved.receipt.byteCount, 13);
  assert.deepEqual(saved.receipt.binding, binding);
  await f.evidence.start(binding); // Exact immutable retries reconcile, never overwrite.
});
test('different response bytes or claim binding cannot overwrite retained evidence', async () => {
  const f = fixture(); await f.evidence.start(binding);
  await f.evidence.retain(response('{}'), binding);
  await assert.rejects(f.evidence.retain(response('{"different":true}'), binding));
  await assert.rejects(f.evidence.read({ ...binding, submittedRequestSha256: 'c'.repeat(64) }), /another immutable request/);
});
test('corrupt readback is not successful retention', async () => {
  const f = fixture({ corruptRead: true }); await f.evidence.start(binding);
  await assert.rejects(f.evidence.retain(response('{}'), binding), /readback differs/);
});
test('malformed JSON remains fully retrievable before parse rejection', async () => {
  const f = fixture(); await f.evidence.start(binding);
  await assert.rejects(retainAndParseGenerationResponse(response('{broken'), binding, f.evidence), /invalid JSON/);
  assert.equal((await f.evidence.read(binding)).bytes.toString(), '{broken');
});
test('byte cap preserves exact incomplete prefix and never parses it', async () => {
  const f = fixture({ maxBytes: 4 }); await f.evidence.start(binding);
  await assert.rejects(retainAndParseGenerationResponse(response('{}extra'), binding, f.evidence), /incomplete/);
  const saved = await f.evidence.read(binding);
  assert.equal(saved.status, 'incomplete_response_retained'); assert.equal(saved.bytes.toString(), '{}ex');
  assert.equal(saved.receipt.failureCode, 'response_byte_limit');
});
test('truncated or cancelled response preserves incomplete bytes without parser admission', async () => {
  for (const reason of ['connection reset', 'cancelled']) {
    const f = fixture(); await f.evidence.start(binding);
    const body = (async function* () { yield Buffer.from('{'); throw new Error(reason); })();
    await assert.rejects(retainAndParseGenerationResponse({ status: 200, body }, binding, f.evidence), /incomplete/);
    const saved = await f.evidence.read(binding);
    assert.equal(saved.bytes.toString(), '{'); assert.equal(saved.receipt.complete, false);
  }
});
test('body-before-manifest failure has a discoverable incomplete journal and no completion claim', async () => {
  const f = fixture({ manifestFail: true }); await f.evidence.start(binding);
  await assert.rejects(f.evidence.retain(response('{}'), binding), /manifest unavailable/);
  const saved = await f.evidence.read(binding);
  assert.equal(saved.status, 'response_unconfirmed'); assert.ok(f.blobs.has(saved.paths.body));
});
test('unsafe identifiers and unbound/malformed claim fields are rejected before storage', async () => {
  const f = fixture();
  await assert.rejects(f.evidence.start({ ...binding, attemptId: '../escape' }), /UUID/);
  await assert.rejects(f.evidence.start({ ...binding, songId: '../escape' }), /UUID/);
  await assert.rejects(f.evidence.start({ ...binding, schemaVersion: 2 }), /Invalid generation/);
  assert.equal(f.writes.length, 0);
});

// Execute the actual runClaim body with fail-closed injected dependencies. This
// is orchestration coverage only, not execution of worker startup, SQL or GPU.
const workerSource = await readFile(new URL('../src/worker.mjs', import.meta.url), 'utf8');
const runClaimSource = workerSource.slice(workerSource.indexOf('async function runClaim('), workerSource.indexOf('\nasync function pump()'));
for (const failure of ['invalid_receipt', 'decode_failure', 'lease_loss', 'cancelled_stream', 'success_ack_loss', 'http_rejected', 'journal_start_failure']) {
  test(`runClaim ${failure} preserves dispatch certainty and never submits a second inference`, async () => {
    const f = fixture(), counts = { posts: 0, completed: 0, failed: 0 }, failures = [];
    const context = {
      config: { rendererModelId: 'model', rendererRevision: 'revision', rendererImageDigest: 'digest' },
      stopping: false, leaseLost: false, activeInferenceAbort: undefined,
      assertRendererSnapshot() {}, waitRendererReady: async () => ({ readyAt: new Date() }),
      rendererRequest: () => ({ submitted_request_sha256: claim.generation.submittedRequestHash }),
      setJobRunning: async () => {}, generationResponseBinding, generationResponseEvidence: failure === 'journal_start_failure' ? { ...f.evidence, start: async () => { throw new Error('journal start unconfirmed'); } } : f.evidence,
      HttpError, AbortController, AbortSignal, process: { stdout: { write() {} }, stderr: { write() {} } },
      rendererJson: async (_url, init) => {
        counts.posts++;
        const result = failure === 'cancelled_stream'
          ? { status: 200, body: (async function* () { yield Buffer.from('{'); throw new Error('cancelled'); })() }
          : response('{"receipt":true}', failure === 'http_rejected' ? 503 : 200);
        const data = await retainAndParseGenerationResponse(result, init.responseEvidence, f.evidence);
        return { response: { ok: failure !== 'http_rejected', status: result.status }, data };
      },
      parseRendererResponse(data) { if (failure === 'invalid_receipt') throw new Error('receipt rejected'); return data; },
      saveResultAssets: async () => { if (failure === 'decode_failure') throw new Error('decode failed'); return { takes: [{}] }; },
      completeJob: async () => { counts.completed++; if (failure === 'lease_loss') throw new Error('lease lost'); if (failure === 'success_ack_loss') throw new Error('lost success ACK'); },
      failJob: async (_claim, input) => { counts.failed++; failures.push(input); return { noOp: failure === 'success_ack_loss' }; }
    };
    vm.createContext(context); vm.runInContext(`${runClaimSource}; globalThis.runClaim = runClaim;`, context);
    await context.runClaim(structuredClone(claim));
    assert.equal(counts.posts, failure === 'journal_start_failure' ? 0 : 1);
    assert.equal(counts.failed, 1); assert.equal(failures[0].outcomeUnknown, failure !== 'journal_start_failure');
    const retained = await f.evidence.read(binding);
    if (failure === 'journal_start_failure') assert.equal(retained, null);
    else {
      assert.ok(['response_retained', 'incomplete_response_retained'].includes(retained.status));
      if (failure === 'http_rejected') assert.equal(retained.receipt.httpStatus, 503);
    }
  });
}

test('empty response is retained without Azure range-on-empty and then fails JSON parsing', async () => {
  const stored = new Map();
  const evidence = createGenerationResponseEvidence({ maxBytes: 1024, blobStore: {
    async putBuffer(name, bytes) { stored.set(name, Buffer.from(bytes)); },
    async downloadBlob(name, offset) {
      const bytes = stored.get(name);
      if (bytes.length === 0 && offset !== undefined) throw new Error('Azure empty-blob range 416');
      return { contentLength: bytes.length, readableStreamBody: Readable.from(bytes.length ? [bytes] : []) };
    }
  } });
  await evidence.start(binding);
  await assert.rejects(retainAndParseGenerationResponse(response(''), binding, evidence), /invalid JSON/);
  assert.equal((await evidence.read(binding)).receipt.byteCount, 0);
});
test('unbounded renderer fields and invalid response status fail before body persistence', async () => {
  const f = fixture();
  await assert.rejects(f.evidence.start({ ...binding, renderer: { ...binding.renderer, revision: 'x'.repeat(201) } }), /Invalid generation/);
  await f.evidence.start(binding);
  await assert.rejects(f.evidence.retain(response('{}', 0), binding), /HTTP status/);
  assert.equal(f.writes.filter(name => name.endsWith('response.bin')).length, 0);
});
