import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';

const hash=value=>sha256Hex(stableJson(value));
function fixture(){
  const songId=randomUUID(),id=randomUUID(),decisionId=randomUUID(),sourceState={units:[],attempts:[]},state={units:[],attempts:[],failure:null};
  return {songId,id,decisionId,sourceState,state,pathname:`/v1/songs/${songId}/composition-runs/${id}/restore-correction-proof`};
}
test('correction proof intake calls only the dedicated locked repository operation',async()=>{
  const fx=fixture(),calls=[];
  const body={decisionId:fx.decisionId,expectedStateSha256:hash(fx.state),sourceState:fx.sourceState};
  const updated={id:fx.id,songId:fx.songId,status:'cancelled',state:{...fx.state,continuationRecoverySourceFrames:[{sourceState:fx.sourceState}]}};
  const result=await dispatchPhaseARoute({method:'POST',pathname:fx.pathname,body},{
    song:async id=>({id}),
    repo:{restoreCompositionRunCorrectionProof:async input=>{calls.push(input);return updated;}},
    invoke:async()=>{throw Error('No provider expected');},start:()=>{throw Error('No worker expected');},append:async()=>{throw Error('No revision expected');}
  });
  assert.deepEqual(calls,[{songId:fx.songId,id:fx.id,...body}]);
  assert.equal(result.status,201);assert.deepEqual(result.body.run,updated);
  assert.equal(result.body.runStateSha256,hash(updated.state));
});
test('malformed correction proof is rejected before repository writes',async()=>{
  const fx=fixture(),base={decisionId:fx.decisionId,expectedStateSha256:hash(fx.state),sourceState:fx.sourceState};
  let writes=0;
  for(const patch of [{decisionId:'bad'},{expectedStateSha256:'bad'},{sourceState:null},{sourceState:[]},{sourceState:'bad'}]){
    await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:fx.pathname,body:{...base,...patch}},
      {song:async id=>({id}),repo:{restoreCompositionRunCorrectionProof:async()=>{writes++;}}}));
  }
  assert.equal(writes,0);
});
test('repeated selection proof uses its separate locked repository operation',async()=>{
  const fx=fixture(),body={decisionId:fx.decisionId,expectedStateSha256:hash(fx.state),sourceState:fx.sourceState};
  const calls=[];
  const result=await dispatchPhaseARoute({method:'POST',pathname:fx.pathname.replace('restore-correction-proof','restore-selection-proof'),body},
    {song:async id=>({id}),repo:{restoreCompositionRunManualSelectionProof:async input=>{calls.push(input);return{id:fx.id,state:fx.state};},
      restoreCompositionRunCorrectionProof:async()=>{throw Error('Wrong restoration operation');}}});
  assert.equal(result.status,201);assert.deepEqual(calls,[{songId:fx.songId,id:fx.id,...body}]);
});
test('stale repository result cannot become a successful proof restoration',async()=>{
  const fx=fixture();
  await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:fx.pathname,
    body:{decisionId:fx.decisionId,expectedStateSha256:hash(fx.state),sourceState:fx.sourceState}},
    {song:async id=>({id}),repo:{restoreCompositionRunCorrectionProof:async()=>{throw Object.assign(Error('Changed state'),{code:'stale_composition_recovery'});}}}),
    error=>error.code==='stale_composition_recovery');
});
