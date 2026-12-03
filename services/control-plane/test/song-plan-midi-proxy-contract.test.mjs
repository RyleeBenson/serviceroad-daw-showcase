import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dispatchSongPlanMidiRoute } from '../src/song-plan-midi-api.mjs';
import { proxyControl } from '../../../apps/web/functions/control/[[path]].js';
import { verifyCompositionMidiResponse } from '../../../apps/web/src/lib/workspace/plan-midi-export.js';

const songId = '11111111-1111-4111-8111-111111111111';
const revisionId = '22222222-2222-4222-8222-222222222222';
const revisionNumber = 7;
const env = {
  CONTROL_API_ORIGIN: 'https://test-app.test-region.azurecontainerapps.io',
  CONTROL_PUBLIC_ORIGIN: 'https://workstation.example.test'
};
const receiptHeaders = ['x-plan-revision-id', 'x-plan-revision-number', 'x-content-sha256'];
const privateHeaders = {
  'set-cookie': 'session=upstream-test-secret; Secure; HttpOnly',
  authorization: 'Bearer upstream-test-secret',
  'cf-access-jwt-assertion': 'upstream-test-assertion',
  'x-session-token': 'upstream-test-session',
  'x-internal-secret': 'upstream-test-secret'
};

// In-memory data and an injected fetch keep the real API -> proxy -> web
// verification contract offline, without SQL, Access, or provider requests.
async function upstreamMidi() {
  const composition = {
    schemaVersion: 2,
    title: 'Proxy contract',
    meter: { numerator: 4, denominator: 4, unit: 'quarter-note' },
    barCount: 1,
    tempoMap: [{ bar: 1, bpm: 108 }],
    score: {
      format: 'service-road-event-grid-v2', barCount: 1, ticksPerBar: 16,
      tracks: [{ partId: 'piano', name: 'Piano', role: 'keys' }],
      events: [{
        eventId: 'piano-note', partId: 'piano', bar: 1, start16th: 0, duration16ths: 4,
        kind: 'note', midi: 60, drumName: null, voicingMidi: null, symbol: null
      }]
    }
  };
  const repository = {
    async getSong(id) {
      assert.equal(id, songId);
      return { id, name: 'Proxy contract' };
    },
    async getSongPlan(id) {
      assert.equal(id, songId);
      return { currentRevision: {
        id: revisionId, revisionNumber, schemaVersion: 2,
        document: { schemaVersion: 2, composition }
      } };
    }
  };
  const result = await dispatchSongPlanMidiRoute({
    method: 'GET', pathname: `/v1/songs/${songId}/plan/midi`, revisionId
  }, repository);
  assert.equal(result.status, 200);
  return new Response(result.body, {
    status: result.status,
    headers: { ...result.headers, ...privateHeaders }
  });
}

async function throughProxy(upstream) {
  const route = `/v1/songs/${songId}/plan/midi?revisionId=${revisionId}`;
  const request = new Request(`${env.CONTROL_PUBLIC_ORIGIN}/control${route}`, {
    headers: {
      accept: 'audio/midi',
      'cf-access-jwt-assertion': 'unit-test-assertion',
      cookie: 'session=caller-test-secret',
      authorization: 'Bearer caller-test-secret',
      'x-session-token': 'caller-test-session',
      'x-content-sha256': 'caller-cannot-supply-receipt'
    }
  });
  let calls = 0;
  const response = await proxyControl(request, env, async (url, init) => {
    calls += 1;
    assert.equal(url, `${env.CONTROL_API_ORIGIN}${route}`);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'manual');
    assert.deepEqual([...init.headers.keys()].sort(), ['accept', 'cf-access-jwt-assertion']);
    assert.equal(init.headers.get('cf-access-jwt-assertion'), 'unit-test-assertion');
    return upstream;
  });
  assert.equal(calls, 1);
  return response;
}

test('actual MIDI API receipts survive the proxy and pass the unchanged web verifier', async () => {
  const upstream = await upstreamMidi();
  const originalBytes = new Uint8Array(await upstream.clone().arrayBuffer());
  const response = await throughProxy(upstream);
  assert.equal(response.status, 200);
  for (const name of receiptHeaders) assert.equal(response.headers.get(name), upstream.headers.get(name), name);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="Proxy-contract-revision-7.mid"');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  for (const name of Object.keys(privateHeaders)) assert.equal(response.headers.get(name), null, name);
  assert.deepEqual([...response.headers.keys()].sort(), [
    'cache-control', 'content-disposition', 'content-length', 'content-type',
    'x-content-type-options', ...receiptHeaders
  ].sort());
  const verified = await verifyCompositionMidiResponse(response, revisionId, revisionNumber);
  assert.deepEqual(verified.bytes, originalBytes);
  assert.equal(verified.byteCount, originalBytes.byteLength);
  assert.equal(verified.revisionId, revisionId);
  assert.equal(verified.revisionNumber, revisionNumber);
  assert.equal(verified.sha256, createHash('sha256').update(originalBytes).digest('hex'));
});

const invalidReceipts = [
  ['x-plan-revision-id', null, /different Song Plan revision/],
  ['x-plan-revision-id', 'not-a-revision', /different Song Plan revision/],
  ['x-plan-revision-id', '33333333-3333-4333-8333-333333333333', /different Song Plan revision/],
  ['x-plan-revision-number', null, /revision number does not match/],
  ['x-plan-revision-number', 'invalid', /revision number does not match/],
  ['x-plan-revision-number', String(revisionNumber + 1), /revision number does not match/],
  ['x-content-sha256', null, /no valid SHA-256 receipt/],
  ['x-content-sha256', 'not-a-sha256', /no valid SHA-256 receipt/],
  ['x-content-sha256', '0'.repeat(64), /SHA-256 does not match/]
];
for (const [name, value, message] of invalidReceipts) {
  test(`proxy does not repair an invalid MIDI receipt: ${name}=${value}`, async () => {
    const upstream = await upstreamMidi();
    if (value === null) upstream.headers.delete(name);
    else upstream.headers.set(name, value);
    const response = await throughProxy(upstream);
    assert.equal(response.headers.get(name), value);
    await assert.rejects(verifyCompositionMidiResponse(response, revisionId, revisionNumber), message);
  });
}

test('proxied MIDI still rejects bytes altered after the API produced its receipt', async () => {
  const upstream = await upstreamMidi();
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  // Keep the format-1 header and byte count intact so the digest must catch it.
  bytes[bytes.length - 1] ^= 1;
  const response = await throughProxy(new Response(bytes, { headers: upstream.headers }));
  await assert.rejects(verifyCompositionMidiResponse(response, revisionId, revisionNumber), /SHA-256 does not match/);
});

test('proxied MIDI still rejects truncated bytes against the API byte-count receipt', async () => {
  const upstream = await upstreamMidi();
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  const response = await throughProxy(new Response(bytes.subarray(0, bytes.length - 1), { headers: upstream.headers }));
  await assert.rejects(verifyCompositionMidiResponse(response, revisionId, revisionNumber), /byte count does not match/);
});
