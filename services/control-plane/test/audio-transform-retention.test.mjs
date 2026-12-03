import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { stableUuid, sha256Hex } from '../src/domain.mjs';
import { audioTransformHash, assertTransformSourceSnapshot } from '../src/audio-transform-contract.mjs';
import { encodeTransformWav } from '../src/audio-transform-runtime.mjs';
import { createAudioTransformPerformer, finalizeAudioTransform } from '../src/audio-transform-api.mjs';
import { createStemJobs } from '../src/stem-jobs.mjs';

import { fixture } from './helpers/audio-transform-retention-fixture.mjs';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

for (const stage of ['audio', 'receipt']) test(`cancellation during ${stage} save retains complete saved asset identities before reporting recovery`, async t => {
  const f = await fixture(t, { mode: `${stage}_held` }), { job } = await f.jobs.start(f.input); await f.barrier;
  const during = await f.jobs.get(f.input.songId, job.id); assert.equal(during.partialEvidence.savingAsset.state, 'upload_or_registration_unconfirmed'); assert.ok(during.partialEvidence.savingAsset.id);
  await f.jobs.cancel(f.input.songId, job.id); f.release(); await f.jobs.wait(job.id);
  const saved = await f.reopen().get(f.input.songId, job.id); assert.equal(saved.status, 'recovery_required'); assert.equal(saved.retained.outputs.length, 1); assert.ok(saved.retained.receiptAssetId); assert.equal(f.imports, 0); assert.equal(f.renderCalls, 1);
  const recovered = await f.reopen().reconcile(f.input.songId, job.id, (job, retained) => finalizeAudioTransform(job, retained, f.deps)); assert.equal(recovered.status, 'succeeded'); assert.equal(f.imports, 1); assert.equal(f.renderCalls, 1);
});

test('linked cancellation retains the first saved output without claiming a complete group or offering registration', async t => {
  const f = await fixture(t, { mode: 'audio_held', count: 2 }), { job } = await f.jobs.start(f.input); await f.barrier; await f.jobs.cancel(f.input.songId, job.id); f.release(); await f.jobs.wait(job.id);
  const saved = await f.reopen().get(f.input.songId, job.id); assert.equal(saved.status, 'recovery_required'); assert.equal(saved.partialEvidence.outputs.length, 1); assert.ok(saved.partialEvidence.outputs[0].assetId); assert.equal(saved.retained, undefined); assert.equal(f.imports, 0); assert.equal(f.saves, 1);
  await assert.rejects(f.reopen().reconcile(f.input.songId, job.id, () => assert.fail('Partial group cannot finalize')), error => error.code === 'audio_transform_recovery_unavailable');
});

for (const stage of ['audio', 'receipt']) test(`lost ${stage} save acknowledgment retains upload identity and registration uncertainty on reopen`, async t => {
  const f = await fixture(t, { mode: `${stage}_lost` }), { job } = await f.jobs.start(f.input); await f.jobs.wait(job.id);
  const saved = await f.reopen().get(f.input.songId, job.id); assert.equal(saved.status, 'recovery_required'); assert.equal(saved.partialEvidence.savingAsset.state, 'insert_outcome_unconfirmed_bytes_retained'); assert.ok(saved.partialEvidence.savingAsset.id); assert.ok(saved.partialEvidence.savingAsset.sha256); assert.equal(saved.partialEvidence.outputs.length, stage === 'receipt' ? 1 : 0); assert.equal(f.imports, 0);
  const disk = JSON.parse(await readFile(path.join(f.root, job.id, 'job.json'))); assert.deepEqual(disk.partialEvidence, saved.partialEvidence);
  assert.equal((await f.jobs.start(f.input)).reused, true); assert.equal(f.renderCalls, 1);
});

test('lost Take registration acknowledgement remains uncertain and reconciles committed result without duplicate import', async t => {
  const f = await fixture(t, { mode: 'import_lost' }), { job } = await f.jobs.start(f.input); await f.jobs.wait(job.id);
  const saved = await f.reopen().get(f.input.songId, job.id); assert.equal(saved.status, 'recovery_required'); assert.equal(saved.partialEvidence.registration, 'outcome_unknown'); assert.ok(saved.retained.receiptAssetId); assert.equal(f.imports, 1);
  const reconciled = await f.reopen().reconcile(f.input.songId, job.id, (job, retained) => finalizeAudioTransform(job, retained, f.deps)); assert.equal(reconciled.status, 'succeeded'); assert.equal(reconciled.partialEvidence.registration, 'confirmed'); assert.equal(f.imports, 1); assert.equal(f.renderCalls, 1);
});

test('cancel before asset persistence remains cancelled with no false saved-audio claim', async t => {
  const f = await fixture(t, { mode: 'render_held' }), { job } = await f.jobs.start(f.input); await f.barrier; await f.jobs.cancel(f.input.songId, job.id); f.release(); await f.jobs.wait(job.id);
  const saved = await f.reopen().get(f.input.songId, job.id); assert.equal(saved.status, 'cancelled'); assert.equal(saved.partialEvidence, undefined); assert.equal(saved.retained, undefined); assert.equal(f.saves, 0);
});


for (const stage of ['audio','receipt','import']) test(`actual process death during ${stage} save reopens durable identities without rerender`, { timeout: 10000 }, async t => {
 const child=fork(fileURLToPath(new URL('./helpers/audio-transform-retention-crash-child.mjs',import.meta.url)),[stage],{stdio:['ignore','ignore','pipe','ipc']});
 t.after(()=>child.kill('SIGKILL'));
 const [checkpoint]=await once(child,'message'); assert.equal(checkpoint.stage,stage);
 t.after(()=>rm(checkpoint.root,{recursive:true,force:true}));
 const exited=once(child,'exit');child.kill('SIGKILL');await exited;
 const jobs=createStemJobs({root:checkpoint.root,jobKind:'audio_transform',capability:async()=>({available:true}),perform:async()=>assert.fail('A crash never authorizes rerender')});
 const saved=await jobs.get(checkpoint.songId,checkpoint.jobId);assert.equal(saved.status,'recovery_required');
 if(stage==='import'){assert.ok(saved.retained.receiptAssetId);assert.equal(saved.partialEvidence.registration,'outcome_unknown');}
 else{assert.ok(saved.partialEvidence.savingAsset.id);assert.ok(saved.partialEvidence.savingAsset.sha256);assert.equal(saved.partialEvidence.savingAsset.state,'upload_or_registration_unconfirmed');}
 assert.equal((await jobs.get(checkpoint.songId,checkpoint.jobId)).status,'recovery_required');
 const lock=JSON.parse(await readFile(path.join(checkpoint.root,'active.lock')));assert.equal(lock.id,checkpoint.jobId,'Crash lock stays held for explicit native-process review');
});
