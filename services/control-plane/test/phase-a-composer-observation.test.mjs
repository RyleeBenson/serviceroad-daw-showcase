import test from 'node:test';
import assert from 'node:assert/strict';
import {startCompositionRun,executeCompositionRun} from '../src/phase-a-composer.mjs';

test('worker rejection and deduplication are run-correlated without logging musical input',async()=>{
  const events=[],run={id:crypto.randomUUID(),songId:crypto.randomUUID(),state:null,privateInput:'PRIVATE_LYRIC_TEXT'};
  const failures=[];
  const options={observe:event=>events.push(event),repo:{recordCompositionExecutionFailure:async input=>{failures.push(input);return {recorded:true};}}};
  const first=startCompositionRun(run,options),second=startCompositionRun(run,options);
  assert.equal(second,first);
  const outcome=await first;assert.equal(outcome.failure.code,'composition_start_failed');
  assert.equal(outcome.failurePersisted,true);assert.equal(failures.length,1);
  assert.equal(failures[0].id,run.id);assert.equal(failures[0].songId,run.songId);
  assert.deepEqual(events.map(e=>e.event),['start','start_deduplicated','preparing','execution_rejected','execution_failure_persisted','finished']);
  assert.ok(events.every(e=>e.runId===run.id&&e.songId===run.songId&&Number.isFinite(Date.parse(e.at))));
  assert.equal(JSON.stringify(events).includes('PRIVATE_LYRIC_TEXT'),false);
  assert.equal(events.find(e=>e.event==='execution_rejected').code,'composition_start_failed');
});

test('asynchronous observer rejection cannot escape the worker',async()=>{
  const result=await startCompositionRun({id:crypto.randomUUID(),songId:crypto.randomUUID(),state:null},
    {observe:async()=>{throw Error('observer rejection');}});
  assert.equal(result.failure.code,'composition_start_failed');
  await new Promise(resolve=>setImmediate(resolve));
});

function fixture(){return {id:crypto.randomUUID(),songId:crypto.randomUUID(),reviewId:crypto.randomUUID(),leaseToken:'test-lease',state:{baseRevisionId:crypto.randomUUID(),planDocument:{musicalPlan:{parts:[],motifs:[],occurrences:[],referenceUses:[],brief:'PRIVATE_LYRIC_TEXT'}},references:[],palette:{},units:[],attempts:[],failure:null}};}
const kernel={validateUnit:v=>v,assemble:()=>({schemaVersion:3,events:[]}),invoke:async()=>{throw Error('No provider expected');}};
test('checkpoint rejection is visible while stale work remains unpublished',async()=>{
  const events=[],calls=[];
  const result=await executeCompositionRun(fixture(),{...kernel,observe:e=>events.push(e),repo:{checkpointCompositionRun:async input=>{calls.push(input);return false;}}});
  assert.equal(result.failure.code,'composition_cancelled');
  assert.ok(events.some(e=>e.event==='checkpoint_started'));
  assert.ok(events.some(e=>e.event==='checkpoint_rejected'&&e.units===0));
  assert.equal(calls.length,2);
  assert.equal(JSON.stringify(events).includes('PRIVATE_LYRIC_TEXT'),false);
});
test('checkpoint errors are visible and diagnostic failures cannot change worker behavior',async()=>{
  const events=[];
  const repo={checkpointCompositionRun:async()=>{throw Object.assign(Error('private connection details'),{code:'E_TEST_CHECKPOINT'});}};
  const result=await startCompositionRun(fixture(),{...kernel,repo,observe:e=>{events.push(e);if(e.event==='checkpoint_started')throw Error('observer failure');}});
  assert.equal(result.failure.code,'E_TEST_CHECKPOINT');
  assert.ok(events.some(e=>e.event==='checkpoint_failed'&&e.code==='E_TEST_CHECKPOINT'));
  assert.ok(events.some(e=>e.event==='execution_rejected'&&e.code==='E_TEST_CHECKPOINT'));
  assert.equal(JSON.stringify(events).includes('private connection details'),false);
});

test('failure persistence errors remain explicit and never expose private diagnostics',async()=>{
  const events=[];
  const result=await startCompositionRun({id:crypto.randomUUID(),songId:crypto.randomUUID(),state:null},{observe:event=>events.push(event),repo:{recordCompositionExecutionFailure:async()=>{throw Object.assign(Error('PRIVATE_DATABASE_DIAGNOSTIC'),{code:'E_FIXTURE_PERSISTENCE'});}}});
  assert.equal(result.failure.code,'composition_start_failed');assert.equal(result.failurePersisted,false);assert.equal(result.failurePersistenceUncertain,true);
  assert.equal(events.find(event=>event.event==='execution_failure_persistence_failed').persistenceCode,'E_FIXTURE_PERSISTENCE');
  assert.equal(JSON.stringify(events).includes('PRIVATE_DATABASE_DIAGNOSTIC'),false);
});
