import test from 'node:test';
import assert from 'node:assert/strict';
import { createSharedGpuExecutionSlot, createSharedGpuSlotStore, sharedGpuSlotPath } from '../src/shared-gpu-execution-slot.mjs';
import { stableUuid, sha256Hex } from '../src/domain.mjs';
import { memoryGpuSlotStore } from './helpers/shared-gpu-slot-fixture.mjs';

const resource = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/private-studio/providers/Microsoft.App/jobs/shared-existing';
const normalizeTemplate = x => { if (!x?.containers?.length) throw new Error('Missing execution template'); return structuredClone(x); };
function owner(lane = 'waveform', label = lane) {
  return { lane, jobId: stableUuid(label), requestSha256: sha256Hex(label), executionTemplate: { containers: [{ name: 'worker', image: `existing.azurecr.io/${lane}@sha256:${'a'.repeat(64)}`, command: ['python3', `/${lane}.py`], env: [{ name: 'REQUEST_SHA256', value: sha256Hex(label) }] }] } };
}
function fixture({ store = memoryGpuSlotStore() } = {}) {
  const executions = new Map(), calls = []; let list = null, offline = false;
  const arm = async (method, target) => {
    calls.push({ method, target }); assert.equal(method, 'GET', 'Reconciliation never dispatches or stops');
    if (offline) throw new Error('ARM unavailable');
    return target.endsWith('/executions') ? { value: list ?? [...executions.values()] } : executions.get(target);
  };
  const make = (jobResourceId = resource) => createSharedGpuExecutionSlot({ store, jobResourceId, arm, normalizeTemplate });
  return { store, calls, make, slot: make(), set offline(x) { offline = x; }, set list(x) { list = x; },
    execution(binding, status = 'Running', name = 'execution-1') { const execution = { id: `${resource}/executions/${name}`, name, properties: { template: binding.executionTemplate, status } }; executions.set(execution.id, execution); return execution; } };
}
async function occupy(f, binding = owner()) { const ticket = await f.slot.claim(binding); assert.ok(ticket); assert.equal(await f.slot.armStart(ticket), true); return ticket; }
const active = async f => JSON.parse((await f.store.readVersioned(sharedGpuSlotPath(resource))).bytes).owner;

test('two lane processes racing on the same canonical ARM resource admit exactly one start', async () => {
  const f = fixture(), left = f.make(), right = f.make(resource.toUpperCase());
  const results = await Promise.all([left.claim(owner()), right.claim(owner('continuation'))]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await (results[0] ? left : right).armStart(results.find(Boolean)), true);
  assert.equal(await f.slot.claim(owner('continuation', 'third')), null);
  assert.equal((await active(f)).phase, 'armed');
});

test('lost Start ACK and restart hold one armed owner indefinitely without replay or TTL release', async () => {
  const f = fixture(), ticket = await occupy(f);
  const restarted = f.make();
  for (let i = 0; i < 3; i++) { assert.equal((await restarted.reconcile()).outcomeUnknown, true); assert.equal(await restarted.claim(owner('continuation')), null); }
  assert.equal((await active(f)).token, ticket.token);
  assert.ok(f.calls.every(call => call.method === 'GET'));
});

test('lost ACK resolves only exact ARM execution GET terminal template proof, including after result saving', async () => {
  const f = fixture(), binding = owner(), ticket = await occupy(f, binding);
  const execution = f.execution(binding);
  assert.equal((await f.make().reconcile()).released, false);
  // Result existence and endTime have no authority in the slot API.
  execution.properties.endTime = '2000-01-01T00:00:00Z'; execution.properties.resultReceived = true;
  assert.equal(await f.slot.claim(owner('continuation')), null);
  execution.properties.status = 'Succeeded';
  assert.equal((await f.slot.reconcile()).released, true);
  assert.equal(await active(f), null);
  const next = await f.slot.claim(owner('continuation'));
  assert.ok(next); assert.equal(await f.slot.suppress(ticket), false); assert.equal((await active(f)).token, next.token);
});

test('known ACK avoids history ambiguity but exact GET identity, template and terminal status remain required', async () => {
  for (const mutation of ['id', 'name', 'template', 'missing_template', 'status']) {
    const f = fixture(), binding = owner(), ticket = await occupy(f, binding), execution = f.execution(binding, 'Succeeded');
    await f.slot.acknowledge(ticket, execution);
    if (mutation === 'id') execution.id = `${resource}/executions/foreign`;
    if (mutation === 'name') execution.name = 'foreign';
    if (mutation === 'template') execution.properties.template = owner('continuation').executionTemplate;
    if (mutation === 'missing_template') delete execution.properties.template;
    if (mutation === 'status') execution.properties.status = 'Unknown';
    if (mutation === 'status') assert.equal((await f.slot.reconcile()).released, false);
    else await assert.rejects(f.slot.reconcile());
    assert.equal((await active(f)).token, ticket.token);
    assert.equal(f.calls.some(call => call.target.endsWith('/executions')), false);
  }
});

test('multiple exact-template execution matches cannot release admission', async () => {
  const f = fixture(), binding = owner(); await occupy(f, binding);
  f.execution(binding, 'Succeeded', 'one'); f.execution(binding, 'Succeeded', 'two');
  await assert.rejects(f.slot.reconcile(), /Multiple GPU executions/);
  assert.equal((await active(f)).phase, 'armed');
});

test('crash between reservation and arming is safely fenced by same-job recovery', async () => {
  const f = fixture(), binding = owner(), ticket = await f.slot.claim(binding);
  assert.equal(await f.slot.suppressReserved({ lane: 'continuation', jobId: binding.jobId }), false);
  assert.equal(await f.make().suppressReserved(binding), true);
  assert.equal(await f.slot.armStart(ticket), false);
  assert.ok(await f.slot.claim(owner('continuation')));
  assert.equal(f.calls.length, 0);
});

test('only explicit no-Start suppression can clear an armed intent without terminal proof', async () => {
  const f = fixture(), binding = owner(), ticket = await occupy(f, binding);
  assert.equal(await f.slot.suppressReserved(binding), false);
  assert.equal(await f.slot.suppress(ticket), true);
  assert.equal(await active(f), null);
  assert.equal(f.calls.length, 0);
});

test('known execution cannot be relabeled as no-Start suppression', async () => {
  const f = fixture(), binding = owner(), ticket = await occupy(f, binding);
  await f.slot.acknowledge(ticket, f.execution(binding));
  await assert.rejects(f.slot.suppress(ticket), /cannot be suppressed/);
  assert.equal((await active(f)).phase, 'armed');
});

test('reservation CAS lost acknowledgement recovers exact committed token', async () => {
  const store = memoryGpuSlotStore(), cas = store.compareAndSwap; let lose = true;
  store.compareAndSwap = async (...args) => { const result = await cas(...args); if (lose) { lose = false; throw new Error('CAS ACK lost'); } return result; };
  const f = fixture({ store }), ticket = await f.slot.claim(owner());
  assert.equal(ticket.token, (await active(f)).token);
  assert.equal(await f.slot.armStart(ticket), true);
});

test('uncertain reservation CAS and failed readback explicitly require recovery', async () => {
  const store = memoryGpuSlotStore(), cas = store.compareAndSwap, read = store.readVersioned; let unreadable = false;
  store.compareAndSwap = async (...args) => { await cas(...args); unreadable = true; throw new Error('CAS ACK lost'); };
  store.readVersioned = async (...args) => { if (unreadable) throw new Error('Blob unavailable'); return read(...args); };
  const f = fixture({ store });
  await assert.rejects(f.slot.claim(owner()), error => error.reservationUncertain === true);
  unreadable = false; store.compareAndSwap = cas;
  assert.equal(await f.make().suppressReserved(owner()), true);
  assert.equal(await active(f), null);
});

test('persisted terminal proof survives release CAS outage and later ARM outage', async () => {
  const f = fixture(), binding = owner(), ticket = await occupy(f, binding), execution = f.execution(binding, 'Failed');
  await f.slot.acknowledge(ticket, execution);
  const original = f.store.compareAndSwap; let fail = true;
  f.store.compareAndSwap = async (...args) => { if (fail) { fail = false; throw new Error('release CAS unavailable'); } return original(...args); };
  await assert.rejects(f.slot.reconcile(), /CAS unavailable/);
  f.offline = true;
  assert.equal((await f.make().reconcile()).released, true);
  assert.equal(await active(f), null);
});

test('terminal proof and racing late start ACK preserve the same immutable owner binding', async () => {
  const f = fixture(), binding = owner(), ticket = await occupy(f, binding), execution = f.execution(binding, 'Succeeded');
  const create = f.store.create; let race = true;
  f.store.create = async (...args) => { await create(...args); if (race) { race = false; await f.slot.acknowledge(ticket, execution); } };
  assert.equal((await f.slot.reconcile()).released, false);
  f.offline = true;
  assert.equal((await f.slot.reconcile()).released, true);
});

test('durable shared slot is mandatory at dispatch while construction stays side-effect-free', async () => {
  const slot = createSharedGpuExecutionSlot({ jobResourceId: resource, arm: async () => { throw new Error('unexpected network'); }, normalizeTemplate });
  await assert.rejects(slot.claim(owner()), /durable shared GPU execution slot/);
});

test('Blob adapter restricts CAS to admission and retains bounded ETag bodies without local fallback', async () => {
  const objects = new Map(); let sequence = 0;
  const store = createSharedGpuSlotStore({ getBlockBlobClient: name => ({
    async download() { const old = objects.get(name); if (!old) throw { statusCode: 404, code: 'BlobNotFound' }; return { etag: old.etag, contentLength: old.bytes.length, readableStreamBody: { async *[Symbol.asyncIterator]() { yield old.bytes; } } }; },
    async uploadData(value, { conditions }) { const old = objects.get(name); if ((conditions.ifNoneMatch && old) || (conditions.ifMatch && old?.etag !== conditions.ifMatch)) throw { statusCode: 412, code: 'ConditionNotMet' }; const etag = String(++sequence); objects.set(name, { bytes: Buffer.from(value), etag }); return { etag }; }
  }) });
  const name = sharedGpuSlotPath(resource);
  assert.equal((await store.compareAndSwap(name, null, Buffer.from('{}'))).swapped, true);
  assert.equal((await store.compareAndSwap(name, null, Buffer.from('{}'))).swapped, false);
  const old = await store.readVersioned(name); assert.equal((await store.compareAndSwap(name, old.etag, Buffer.from('{"owner":null}'))).swapped, true);
  await assert.rejects(store.compareAndSwap('waveform-jobs/v1/anything/admission.json', null, Buffer.from('{}')), /path/);
  await assert.rejects(store.create(name, Buffer.from('{}')), /release receipt/);
});
