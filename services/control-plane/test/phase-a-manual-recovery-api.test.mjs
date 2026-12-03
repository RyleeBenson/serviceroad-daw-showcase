import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchPhaseARoute } from '../src/phase-a-api.mjs';

const songId='e7e94142-1c1c-497e-96b5-103afc1c440d',runId='88d34579-a68a-4b09-bffd-6fa4bfb1e6b3';
const pathname=`/v1/songs/${songId}/composition-runs/${runId}/resume`;
test('manual correction review forwards exact recovery identity to the atomic lease claim',async()=>{
  for(const manualRecoveryOnly of [true,false]){
    let claimed,started;
    const run={id:runId,state:{units:[],attempts:[]}};
    const result=await dispatchPhaseARoute({method:'POST',pathname,body:{acknowledgeUnknownOutcome:true,manualRecoveryOnly,recoveryStateSha256:'a'.repeat(64)}},{song:async()=>({id:songId}),repo:{claimCompositionRun:async input=>{claimed=input;return run;}},start:async input=>{started=input;}});
    assert.equal(result.status,202);
    assert.deepEqual(claimed,{songId,id:runId,resume:true,acknowledgeUnknownOutcome:true,manualRecoveryOnly,recoveryStateSha256:'a'.repeat(64)});
    assert.equal(started,run);
  }
});
test('invalid manual review mode cannot claim or start a composition',async()=>{
  let called=false;
  await assert.rejects(dispatchPhaseARoute({method:'POST',pathname,body:{manualRecoveryOnly:'yes'}},{song:async()=>({id:songId}),repo:{claimCompositionRun:async()=>{called=true;}},start:async()=>{called=true;}}),e=>e.code==='invalid_composition_recovery_mode');
  assert.equal(called,false);
});
