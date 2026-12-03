import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStemRemoteJob, stemRemoteConfig } from '../src/stem-remote-job.mjs';
import { inspectStemWav } from '../src/stem-runtime.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = `sha256:${'b'.repeat(64)}`;
const settings = { jobResourceId: `/subscriptions/${'a'.repeat(8)}-0000-0000-0000-000000000000/resourceGroups/rg/providers/Microsoft.App/jobs/sr-stems-t4`,
  imageDigest: digest, container: { name: 'stems', image: `reg.azurecr.io/stems@${digest}`, env: [{ name: 'STEMS_STORAGE_ACCOUNT', value: 'x' }] }, pollMs: 1 };
const names = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];

function fakes({ corrupt = null, loseStartReply = 0, rejectStart = false, startStatus = 403 } = {}) {
  const blobs = new Map(), calls = [], executions = []; let finish = null;
  const container = { getBlockBlobClient: name => ({
    downloadToBuffer: async () => { if (!blobs.has(name)) throw Object.assign(new Error('missing'), { statusCode: 404 }); return blobs.get(name); },
    uploadData: async bytes => { if (blobs.has(name)) throw Object.assign(new Error('exists'), { statusCode: 409 }); blobs.set(name, Buffer.from(bytes)); },
    deleteIfExists: async () => { blobs.delete(name); }
  }) };
  // The "GPU job": on start, writes every stem and then the receipt, like entrypoint.py.
  const fetchImpl = async (url, init) => {
    calls.push(`${init.method} ${new URL(url).pathname.split('/jobs/')[1]}`);
    if (init.method === 'GET' && url.includes('/executions?')) return { ok: true, json: async () => ({ value: executions }) };
    // Like the real job, outputs and the receipt appear while the run is observed, not at start.
    if (init.method === 'GET') { finish?.(); finish = null; }
    // A 4xx means Azure refused; a 5xx here means it started the run but the gateway failed the reply.
    if (init.method === 'POST' && rejectStart && startStatus < 500) return { ok: false, status: startStatus, json: async () => ({}) };
    if (init.method === 'POST') {
      const containers = JSON.parse(init.body).containers, env = Object.fromEntries(containers[0].env.map(item => [item.name, item.value]));
      executions.push({ name: `sr-stems-t4-${executions.length}`, properties: { status: 'Running', template: { containers } } });
      finish = () => {
      const request = JSON.parse(blobs.get(env.STEMS_REQUEST_BLOB)), prefix = env.STEMS_OUTPUT_PREFIX, artifacts = {};
      assert.equal(sha(blobs.get(env.STEMS_REQUEST_BLOB)), env.STEMS_REQUEST_SHA256);
      for (const name of names) {
        const body = Buffer.from(`${name}-audio`); blobs.set(`${prefix}/${name}.wav`, body);
        artifacts[name] = { path: `${prefix}/${name}.wav`, byteCount: body.length, sha256: name === corrupt ? '0'.repeat(64) : sha(body) };
      }
      blobs.set(`${prefix}/receipt.json`, Buffer.from(JSON.stringify({ version: 1, jobId: request.jobId, requestSha256: env.STEMS_REQUEST_SHA256, status: 'succeeded', execution: 'sr-stems-t4-abc', separation: { separateSeconds: 18 }, artifacts })));
      };
      // The run started, but its reply never reached the worker.
      if (loseStartReply-- > 0) throw new Error('socket hang up');
      if (rejectStart) return { ok: false, status: startStatus, json: async () => ({}) };
      return { ok: true, json: async () => ({ name: 'sr-stems-t4-abc' }) };
    }
    return { ok: true, json: async () => ({ properties: { status: 'Running' } }) };
  };
  return { blobs, calls, executions, container, fetchImpl, credential: { getToken: async () => ({ token: 't' }) } };
}

async function input() {
  const dir = await mkdtemp(path.join(tmpdir(), 'stems-remote-')), file = path.join(dir, 'in.wav');
  await writeFile(file, Buffer.from('float32-wav')); return { dir, file };
}

test('one start per input; a retried pass reuses the saved receipt and never restarts the GPU job', async () => {
  const f = fakes(), job = createStemRemoteJob(settings, f), { dir, file } = await input();
  const first = await job.separate({ inputPath: file, outputDir: dir, names });
  assert.equal(first.execution, 'sr-stems-t4-abc');
  assert.equal((await readFile(path.join(dir, 'guitar.wav'))).toString(), 'guitar-audio');
  await job.separate({ inputPath: file, outputDir: dir, names });
  assert.deepEqual(f.calls.filter(call => call.startsWith('POST')), ['POST sr-stems-t4/start']);
});

test('a stem whose bytes do not match the receipt is rejected', async () => {
  const f = fakes({ corrupt: 'guitar' }), { dir, file } = await input();
  await assert.rejects(createStemRemoteJob(settings, f).separate({ inputPath: file, outputDir: dir, names }), error => error.code === 'stem_remote_output_invalid');
});

test('config must pin the job, the image digest and keep per-request env out of the template', () => {
  assert.equal(stemRemoteConfig(''), null);
  assert.equal(stemRemoteConfig(JSON.stringify(settings)).jobResourceId, settings.jobResourceId);
  assert.throws(() => stemRemoteConfig(JSON.stringify({ ...settings, container: { ...settings.container, image: 'reg/stems:latest' } })));
  assert.throws(() => stemRemoteConfig(JSON.stringify({ ...settings, container: { ...settings.container, env: [{ name: 'STEMS_OUTPUT_PREFIX', value: 'x' }] } })));
});

test('the T4 variant reports a fully defined runtime identity (admission hashes it as JSON)', async () => {
  const { stemCapability } = await import('../src/stem-runtime.mjs');
  const previous = process.env.CONTROL_STEM_REMOTE_JSON;
  process.env.CONTROL_STEM_REMOTE_JSON = JSON.stringify(settings);
  try {
    const capability = await stemCapability({ modelName: 'bs_roformer_sw' });
    assert.equal(capability.available, true);
    for (const field of ['model', 'runtime', 'qualification']) assert.ok(capability[field] && typeof capability[field] === 'object', field);
    assert.doesNotThrow(() => JSON.parse(JSON.stringify({ model: capability.model, runtime: capability.runtime, qualification: capability.qualification })));
  } finally { if (previous === undefined) delete process.env.CONTROL_STEM_REMOTE_JSON; else process.env.CONTROL_STEM_REMOTE_JSON = previous; }
});

test('a float32 stem in the extensible WAV header the T4 job writes is accepted; integer PCM is not', () => {
  const wav = (tag, subformat) => {
    const samples = Buffer.alloc(4 * 2 * 3); [0.5, -0.5, 0.25, -0.25, 0, 0].forEach((value, i) => samples.writeFloatLE(value, i * 4));
    const fmt = Buffer.alloc(40); fmt.writeUInt16LE(tag, 0); fmt.writeUInt16LE(2, 2); fmt.writeUInt32LE(44100, 4); fmt.writeUInt32LE(44100 * 8, 8);
    fmt.writeUInt16LE(8, 12); fmt.writeUInt16LE(32, 14); fmt.writeUInt16LE(22, 16); fmt.writeUInt16LE(32, 18); fmt.writeUInt32LE(3, 20); fmt.writeUInt16LE(subformat, 24);
    const chunk = (id, body) => Buffer.concat([Buffer.from(id), Buffer.from(new Uint32Array([body.length]).buffer), body]);
    const body = Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt), chunk('data', samples)]);
    return Buffer.concat([Buffer.from('RIFF'), Buffer.from(new Uint32Array([body.length]).buffer), body]);
  };
  const stem = inspectStemWav(wav(0xfffe, 3));
  assert.equal(stem.sampleCount, 3); assert.equal(stem.peak, 0.5);
  assert.throws(() => inspectStemWav(wav(0xfffe, 1)), /float32/);
});

const starts = f => f.calls.filter(call => call.startsWith('POST')).length;

test('a lost start reply never causes a second GPU run: the next pass finds the run by its request hash', async () => {
  const f = fakes({ loseStartReply: 1 }), job = createStemRemoteJob(settings, f), { dir, file } = await input();
  await assert.rejects(job.separate({ inputPath: file, outputDir: dir, names }), /socket hang up/);
  const second = await job.separate({ inputPath: file, outputDir: dir, names });
  assert.equal(starts(f), 1);
  assert.equal(second.execution, 'sr-stems-t4-abc');
  const dispatch = [...f.blobs.keys()].find(name => name.endsWith('/dispatch.json'));
  assert.equal(JSON.parse(f.blobs.get(dispatch)).execution, 'sr-stems-t4-0', 'dispatch records the run that was actually found');
});

test('an intent with no matching run stays unresolved and is never started again', async () => {
  const f = fakes({ loseStartReply: 1 }), job = createStemRemoteJob(settings, f), { dir, file } = await input();
  await assert.rejects(job.separate({ inputPath: file, outputDir: dir, names }));
  f.executions.length = 0;
  await assert.rejects(job.separate({ inputPath: file, outputDir: dir, names }), error => error.code === 'stem_remote_outcome_unknown');
  assert.equal(starts(f), 1);
});

test('when Azure answers no, nothing started, so a later pass may start', async () => {
  const f = fakes({ rejectStart: true }), { dir, file } = await input();
  await assert.rejects(createStemRemoteJob(settings, f).separate({ inputPath: file, outputDir: dir, names }), error => error.code === 'stem_remote_arm_failed');
  assert.equal([...f.blobs.keys()].some(name => name.endsWith('dispatch-intent.json')), false);
});

test('a new image digest never reuses results made by the old one', async () => {
  const f = fakes(), { dir, file } = await input();
  const first = await createStemRemoteJob(settings, f).separate({ inputPath: file, outputDir: dir, names });
  const updated = { ...settings, imageDigest: `sha256:${'d'.repeat(64)}`, container: { ...settings.container, image: `reg.azurecr.io/stems@sha256:${'d'.repeat(64)}` } };
  const second = await createStemRemoteJob(updated, f).separate({ inputPath: file, outputDir: dir, names });
  assert.notEqual(first.jobId, second.jobId); assert.equal(starts(f), 2);
});

test('a receipt that does not match its exact request is refused', async () => {
  const f = fakes(), job = createStemRemoteJob(settings, f), { dir, file } = await input();
  const done = await job.separate({ inputPath: file, outputDir: dir, names });
  const key = `stems-jobs/v1/outputs/${done.jobId}/receipt.json`, receipt = JSON.parse(f.blobs.get(key));
  f.blobs.set(key, Buffer.from(JSON.stringify({ ...receipt, requestSha256: '0'.repeat(64) })));
  await assert.rejects(job.separate({ inputPath: file, outputDir: dir, names }), error => error.code === 'stem_remote_receipt_invalid');
});

test('a 502/504 from Azure keeps the intent: the next pass finds the run instead of starting again', async () => {
  for (const startStatus of [502, 504]) {
    const f = fakes({ rejectStart: true, startStatus }), job = createStemRemoteJob(settings, f), { dir, file } = await input();
    await assert.rejects(job.separate({ inputPath: file, outputDir: dir, names }), error => error.code === 'stem_remote_arm_failed');
    assert.equal([...f.blobs.keys()].some(name => name.endsWith('dispatch-intent.json')), true, String(startStatus));
    await job.separate({ inputPath: file, outputDir: dir, names }).catch(() => {});
    assert.equal(starts(f), 1, `${startStatus}: no second start`);
    const dispatch = [...f.blobs.keys()].find(name => name.endsWith('/dispatch.json'));
    assert.equal(JSON.parse(f.blobs.get(dispatch)).execution, 'sr-stems-t4-0');
  }
});
