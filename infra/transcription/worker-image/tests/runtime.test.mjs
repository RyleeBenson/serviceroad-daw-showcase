import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { fixture, config as providerConfig, raw, saved } from './fixture.mjs';
import { readWorkerConfig, executeWorker, startAuthor, readyMarker, nonInferenceProbe } from '../runtime.mjs';
import { stableJson, sha256Hex } from '../../../../services/control-plane/src/domain.mjs';

function setup() {
  const f = fixture(), bytes = f.args().manifestBytes;
  const env = { TRANSCRIPTION_MANIFEST_NAME: `transcription-dispatch/${f.manifest.identity.songId}/${f.manifest.identity.requestId}/manifest.json`,
    TRANSCRIPTION_MANIFEST_SHA256: sha256Hex(bytes), TRANSCRIPTION_JOB_RESOURCE_ID: f.manifest.jobResourceId,
    CONTAINER_APP_JOB_NAME: 'transcription-fixture', CONTAINER_APP_JOB_EXECUTION_NAME: 'transcription-fixture-abc1234',
    TRANSCRIPTION_IMAGE_DIGEST: f.manifest.imageDigest, TRANSCRIPTION_RUNTIME_COMMIT: providerConfig.runtimeCommit,
    TRANSCRIPTION_STORAGE_ACCOUNT: 'privatefixture', TRANSCRIPTION_STORAGE_CONTAINER: 'private-evidence',
    TRANSCRIPTION_MANAGED_IDENTITY_CLIENT_ID: '99999999-9999-4999-8999-999999999999' };
  const config = readWorkerConfig(env);
  f.state.set(config.manifestName, bytes);
  f.store.bindPrepared = name => assert.equal(name, f.manifest.prepared.name);
  f.store.drain = async () => {};
  return { ...f, env, config };
}
function author() {
  return { expectedExit: true, exited: new Promise(() => {}), async stop() {} };
}
function successProvider(f, outcome = { inference: 'failed', notation: 'failed', usable: false }) {
  return () => ({ configured: true, identity: f.manifest.providerIdentity, async transcribe({ preparedInput, onRawResponse }) {
    assert.deepEqual(preparedInput.wavBytes, f.wavBytes);
    await onRawResponse(raw()); return { rawAbc: null, outcome };
  } });
}

test('requires documented Azure job/runtime identity and closed canonical inputs', () => {
  const f = setup();
  for (const [key, value] of [ ['CONTAINER_APP_JOB_EXECUTION_NAME', undefined], ['CONTAINER_APP_JOB_EXECUTION_NAME', 'foreign-run'],
    ['CONTAINER_APP_JOB_NAME', 'foreign'], ['TRANSCRIPTION_MANIFEST_NAME', '../manifest.json'], ['TRANSCRIPTION_MANIFEST_SHA256', 'x'],
    ['TRANSCRIPTION_STORAGE_ACCOUNT', 'https://blob.example/?sig=secret'], ['TRANSCRIPTION_MANAGED_IDENTITY_CLIENT_ID', undefined],
    ['TRANSCRIPTION_HARD_TIMEOUT_SECONDS', '1801'], ['TRANSCRIPTION_RETENTION_GRACE_SECONDS', '15'], ['TRANSCRIPTION_STARTUP_TIMEOUT_SECONDS', '301'] ]) {
    assert.throws(() => readWorkerConfig({ ...f.env, [key]: value }));
  }
  assert.equal(f.config.executionName, f.env.CONTAINER_APP_JOB_EXECUTION_NAME);
});

test('startup runs after durable claim; raw and terminal and runtime evidence precede exit zero for unusable completed result', async () => {
  const f = setup(); let stopped = false, drained = false;
  f.store.drain = async () => { drained = true; };
  const result = await executeWorker({ config: f.config, store: f.store, start: async () => {
    assert.equal(saved(f, f.names.started).status, 'worker_started');
    return { ...author(), async stop() { stopped = true; } };
  }, provider: successProvider(f) });
  assert.deepEqual(result, { exitCode: 0, code: 'completed', workerStatus: 'complete' });
  assert.ok(stopped && drained);
  assert.ok(f.writes.indexOf(f.names.raw) < f.writes.indexOf(f.names.terminal));
  assert.match(f.writes.at(-1), /\/runtime_[a-f0-9]{64}\.json$/);
  assert.equal(saved(f, f.names.terminal).outcome.usable, false);
});

test('duplicate/replacement process reads retained completion without starting author or inference', async () => {
  const f = setup();
  await executeWorker({ config: f.config, store: f.store, start: async () => author(), provider: successProvider(f) });
  const next = { ...f.config, executionName: 'transcription-fixture-next' };
  const result = await executeWorker({ config: next, store: f.store, start: () => assert.fail('must not start model') });
  assert.equal(result.exitCode, 0);
});

test('author startup failure retains terminal before exit, without claiming inference ran', async () => {
  const f = setup();
  const result = await executeWorker({ config: f.config, store: f.store, start: async () => { throw new Error('secret private URL'); } });
  assert.equal(result.exitCode, 1);
  assert.equal(saved(f, f.names.terminal).inferenceMayHaveRun, false);
  assert.equal(saved(f, f.names.terminal).status, 'failed');
  assert.doesNotMatch([...f.state.values()].map(b => b.toString()).join('\n'), /secret private URL/);
});

test('soft deadline aborts inference and awaits durable terminal, then stops owned author', async () => {
  const f = setup(); let stopped = false;
  const result = await executeWorker({ config: f.config, store: f.store, budgetMs: 20,
    start: async () => ({ ...author(), stop: async () => { stopped = true; } }),
    provider: () => ({ configured: true, identity: f.manifest.providerIdentity, transcribe: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) }) });
  assert.equal(result.exitCode, 1); assert.equal(result.code, 'hard_deadline_reserve'); assert.ok(stopped);
  assert.equal(saved(f, f.names.terminal).status, 'cancelled');
  assert.equal(saved(f, f.names.terminal).inferenceMayHaveRun, true);
});

test('pre-existing cancellation never initializes the author', async () => {
  const f = setup();
  const cancelName = f.config.manifestName.replace('manifest.json', 'cancel_requested.json');
  f.state.set(cancelName, Buffer.from(stableJson({ schemaVersion: 1, transport: f.manifest.transport, identity: f.manifest.identity,
    inputSha256: f.manifest.inputSha256, claimNonce: f.manifest.claimNonce, manifestSha256: f.config.manifestSha256 })));
  const result = await executeWorker({ config: f.config, store: f.store, start: () => assert.fail('cancelled model startup') });
  assert.equal(result.exitCode, 1); assert.equal(saved(f, f.names.terminal).inferenceMayHaveRun, false);
});

test('manifest/pin drift fails before author startup or inference', async () => {
  for (const patch of [{ imageDigest: `sha256:${'c'.repeat(64)}` }, { runtimeCommit: 'c'.repeat(40) }, { manifestSha256: 'f'.repeat(64) }]) {
    const f = setup(); const result = await executeWorker({ config: { ...f.config, ...patch }, store: f.store, start: () => assert.fail('invalid config') });
    assert.equal(result.exitCode, 1); assert.equal(f.state.has(f.names.started), false);
  }
});

test('uncertain raw/terminal or runtime retention cannot exit zero', async () => {
  for (const target of ['raw', 'terminal', 'runtime']) {
    const f = setup(), create = f.store.create;
    f.store.create = async (name, ...args) => { if ((target === 'runtime' && /\/runtime_/.test(name)) || name === f.names[target]) throw new Error('storage down'); return create(name, ...args); };
    const result = await executeWorker({ config: f.config, store: f.store, start: async () => author(), provider: successProvider(f) });
    assert.equal(result.exitCode, 1);
  }
});

test('ready marker drops noise and oversized lines and only accepts exact author ready identity', () => {
  let calls = 0; const consume = readyMarker(() => calls++);
  consume(Buffer.from('private ' + 'x'.repeat(3000) + '\n'));
  consume(Buffer.from('{"protocol":"wrong","listening":"http://127.0.0.1:8791","privateQualificationOnly":true}\n'));
  const line = '{"protocol":"service-road-sheetsage2-author-v1","listening":"http://127.0.0.1:8791","privateQualificationOnly":true}\n';
  consume(Buffer.from(line.slice(0, 30))); consume(Buffer.from(line.slice(30)));
  assert.equal(calls, 1);
});

test('readiness probe is HEAD only and never an inference request', async () => {
  await nonInferenceProbe({ fetchImpl: async (url, args) => {
    assert.equal(url, 'http://127.0.0.1:8791/__service_road_readiness__'); assert.equal(args.method, 'HEAD'); assert.equal(args.redirect, 'error');
    return new Response(null, { status: 501, headers: { server: 'BaseHTTP/0.6 Python/3.11' } });
  } });
  await assert.rejects(nonInferenceProbe({ fetchImpl: async () => new Response(null, { status: 200 }) }));
});

test('author spawn is fixed, private, offline and strips managed identity/secrets; startup timeout kills child', async () => {
  const root = await mkdtemp(`${tmpdir()}/worker-spawn-`); const kills = [];
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.exitCode = null; child.signalCode = null;
  child.kill = signal => { kills.push(signal); child.signalCode = signal; queueMicrotask(() => child.emit('exit', null, signal)); };
  try {
    await assert.rejects(startAuthor({ config: { startupMs: 10 }, workRoot: root, env: { IDENTITY_HEADER: 'secret', AZURE_CLIENT_SECRET: 'secret', PATH: '/safe', HF_TOKEN: 'secret', PYTHONPATH: '/bad' },
      spawnImpl: (command, args, options) => { assert.equal(command, '/opt/author/bin/python'); assert.ok(args.includes('--initialize-model')); assert.equal(options.detached, false);
        assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore']); assert.equal(options.env.HF_HUB_OFFLINE, '1'); assert.equal(options.env.PATH, '/safe');
        for (const name of ['IDENTITY_HEADER', 'AZURE_CLIENT_SECRET', 'HF_TOKEN', 'PYTHONPATH']) assert.equal(options.env[name], undefined);
        return child; }, probe: () => assert.fail('not ready') }));
    assert.deepEqual(kills, ['SIGTERM']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('actual Python author HTTP boundary + existing Node provider retains synthetic failed envelope and exits zero', async () => {
  // Synthetic model output, real unmodified Python make_server + Node HTTP client.
  // This does not load a model, use a GPU, or claim inference/Blob qualification.
  const f = setup(); const root = await mkdtemp(`${tmpdir()}/worker-http-`);
  const adapterDirectory = fileURLToPath(new URL('../../', import.meta.url));
  let authorRequests = 0;
  const script = `import sys,json,hashlib\nsys.path.insert(0,${JSON.stringify(adapterDirectory)})\nfrom author_adapter import make_server,prepared_wav,MODEL,PROTOCOL\ndef run(data,output):\n r=prepared_wav(data)\n return dict(schemaVersion=1,protocol=PROTOCOL,model=MODEL,preparedWav=r,inference=dict(outcome='failed',mode='author',inputBinding='exact-prepared-wav',tokenSaturated=False),notation=dict(status='failed',originalAbc=None,candidateAbc=None,originalError='synthetic',recoveryError=None),lossReport=dict(losses=[],sourceSelectionSeconds=[0,.5],projectionExtentSeconds=None,notationLeadingQuarterNotes='0'),artifacts=[],qualification=dict(originalPassed=False,productionQualified=False,ownerAccepted=False))\ns=make_server('127.0.0.1',8791,${JSON.stringify(root)},run)\nprint(json.dumps(dict(protocol=PROTOCOL,listening='http://127.0.0.1:8791',privateQualificationOnly=True)),flush=True)\ns.serve_forever()\n`;
  try {
    const result = await executeWorker({ config: f.config, store: f.store, start: options => startAuthor({ ...options, workRoot: root,
      spawnImpl: (_command, _args, options) => { authorRequests++; return spawn('python', ['-u', '-c', script], options); } }) });
    assert.equal(result.exitCode, 0); assert.equal(authorRequests, 1);
    assert.equal(saved(f, f.names.terminal).outcome.inference, 'failed');
    assert.equal(saved(f, f.names.raw).rawResponse.status, 200);
    const body = JSON.parse(Buffer.from(saved(f, f.names.raw).rawResponse.bodyBase64, 'base64'));
    assert.equal(body.preparedWav.sha256, f.manifest.prepared.sha256);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('production worker imports and fail-closed entrypoint need no CPU Cloudflare/owner configuration', () => {
  const entrypoint = fileURLToPath(new URL('../runtime.mjs', import.meta.url));
  const env = { PATH: process.env.PATH, HOME: tmpdir(), NODE_ENV: 'production' };
  const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(new URL('../runtime.mjs', import.meta.url).href)})`], { env, encoding: 'utf8', timeout: 10000 });
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, ''); assert.equal(imported.stderr, '');
  const run = spawnSync(process.execPath, [entrypoint, '--supervised'], { env, encoding: 'utf8', timeout: 10000 });
  assert.equal(run.status, 1); assert.equal(run.stdout, ''); assert.equal(run.stderr, '');
});


test('deadline during preclaim reads stops remaining I/O and never initializes or claims inference', async () => {
  const f = setup(), controller = new AbortController(), read = f.store.read;
  let afterAbortReads = 0, cancelled = false;
  f.store.read = async (name, options) => {
    if (cancelled) afterAbortReads++;
    const result = await read(name, options);
    if (name === f.names.started && !cancelled) { cancelled = true; controller.abort(); }
    return result;
  };
  const result = await executeWorker({ config: f.config, store: f.store, signal: controller.signal, start: () => assert.fail('must not initialize') });
  assert.equal(result.exitCode, 1); assert.equal(result.code, 'termination_requested');
  assert.equal(f.state.has(f.names.started), false); assert.equal(f.state.has(f.names.terminal), false);
  assert.equal(afterAbortReads, 0);
  assert.match(f.writes.at(-1), /\/runtime_[a-f0-9]{64}\.json$/);
});

test('deadline during confirmed winning claim still permits cancelled terminal retention', async () => {
  const f = setup(), controller = new AbortController(), create = f.store.create;
  f.store.create = async (name, ...args) => { const result = await create(name, ...args); if (name === f.names.started) controller.abort(); return result; };
  const result = await executeWorker({ config: f.config, store: f.store, signal: controller.signal, start: () => assert.fail('must not initialize') });
  assert.equal(result.exitCode, 1); assert.equal(result.code, 'termination_requested');
  assert.equal(saved(f, f.names.terminal).status, 'cancelled'); assert.equal(saved(f, f.names.terminal).inferenceMayHaveRun, false);
});


test('provider timeout cannot write terminal before in-flight raw callback and its readback settle', async () => {
  const f = setup(), create = f.store.create;
  let release, began; const started = new Promise(resolve => { began = resolve; });
  f.store.create = async (name, ...args) => {
    if (name === f.names.raw) { began(); await new Promise(resolve => { release = resolve; }); }
    return create(name, ...args);
  };
  let finished = false, late;
  const execution = executeWorker({ config: f.config, store: f.store, start: async () => author(),
    provider: () => ({ configured: true, identity: f.manifest.providerIdentity, async transcribe({ onRawResponse }) {
      late = onRawResponse; void onRawResponse(raw()).catch(() => {}); throw new Error('synthetic timeout');
    } }) }).then(value => { finished = true; return value; });
  await started; await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false); assert.equal(f.state.has(f.names.terminal), false);
  release(); const result = await execution;
  assert.equal(result.exitCode, 1); assert.equal(saved(f, f.names.terminal).hasRawResponse, true);
  assert.ok(f.writes.indexOf(f.names.raw) < f.writes.indexOf(f.names.terminal));
  const count = f.writes.length; await assert.rejects(late(raw())); assert.equal(f.writes.length, count);
});

test('deadline during successful raw retention drains first and writes one cancelled terminal', async () => {
  const f = setup(), controller = new AbortController(), create = f.store.create;
  f.store.create = async (name, ...args) => { const result = await create(name, ...args); if (name === f.names.raw) controller.abort(); return result; };
  const result = await executeWorker({ config: f.config, store: f.store, signal: controller.signal, start: async () => author(), provider: successProvider(f) });
  assert.equal(result.exitCode, 1); assert.equal(saved(f, f.names.terminal).status, 'cancelled');
  assert.equal(saved(f, f.names.terminal).hasRawResponse, true);
  assert.equal(f.writes.filter(name => name === f.names.terminal).length, 1);
});
