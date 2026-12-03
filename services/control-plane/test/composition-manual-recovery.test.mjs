import test from 'node:test';
import assert from 'node:assert/strict';
import { selectCompositionRecoveryMode } from '../src/composition-manual-recovery.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const fixture = () => ({status:'review_required',state:{planDocument:{musicalPlan:{occurrences:[{id:'verse'},{id:'chorus'}]}},units:[{occurrenceId:'verse'},{occurrenceId:'chorus'}],compositionSha256:'a'.repeat(64),attempts:[],unitRecoveryDecisions:[{id:'old',status:'kept'},{id:'new',status:'kept',source:{replacesExistingUnit:true}}],unitRecoveryAttachments:[{decisionId:'old'}]}});
const select = (run, manualRecoveryOnly = true) => selectCompositionRecoveryMode({run,manualRecoveryOnly,recoveryStateSha256:sha256Hex(stableJson(run.state)),selectedAt:'2026-09-30T05:00:00.000Z'});

test('manual recovery pins one kept correction and preserves its saved source and history',()=>{
  const run=fixture(),before=stableJson(run);
  const state=select(run);
  assert.equal(stableJson(run),before);
  assert.deepEqual(state.manualRecoveryMode,{mode:'manual_only',decisionId:'new',sourceStateSha256:sha256Hex(stableJson(run.state)),selectedAt:'2026-09-30T05:00:00.000Z'});
  assert.deepEqual(state.manualRecoveryDecisions,[state.manualRecoveryMode]);
  const preserved=structuredClone(state);delete preserved.manualRecoveryMode;delete preserved.manualRecoveryDecisions;
  assert.deepEqual(preserved,run.state);
  assert.equal(selectCompositionRecoveryMode({run:{...run,state}}),state);
});
test('reselecting the same active kept correction is idempotent after the exact current-state check',()=>{
  const run=fixture();
  run.state=select(run);
  const first=structuredClone(run.state),firstHash=sha256Hex(stableJson(first));
  const repeated=selectCompositionRecoveryMode({run,manualRecoveryOnly:true,recoveryStateSha256:firstHash,selectedAt:'2026-09-30T06:00:00.000Z'});
  assert.deepEqual(repeated,first);
  assert.equal(repeated.manualRecoveryDecisions.length,1);
  assert.equal(repeated.manualRecoveryMode.selectedAt,first.manualRecoveryMode.selectedAt);
  assert.throws(()=>selectCompositionRecoveryMode({run,manualRecoveryOnly:true,recoveryStateSha256:'a'.repeat(64)}),e=>e.code==='stale_composition_recovery');
});
test('same-decision selection does not repair or extend malformed saved selection history',()=>{
  const run=fixture();run.state=select(run);run.state.manualRecoveryDecisions=[];
  assert.throws(()=>select(run),e=>e.code==='invalid_composition_recovery_history');
  assert.deepEqual(run.state.manualRecoveryDecisions,[]);

  const extraField=fixture();extraField.state=select(extraField);extraField.state.manualRecoveryMode.untrusted=true;
  extraField.state.manualRecoveryDecisions[0].untrusted=true;
  assert.throws(()=>select(extraField),e=>e.code==='invalid_composition_recovery_history');
  assert.equal(extraField.state.manualRecoveryDecisions.length,1);
});
test('manual recovery rejects stale, incomplete, active or multiple correction selections',()=>{
  const run=fixture();
  assert.throws(()=>selectCompositionRecoveryMode({run,manualRecoveryOnly:true,recoveryStateSha256:'b'.repeat(64)}),e=>e.code==='stale_composition_recovery');
  for(const changed of [r=>r.status='running',r=>r.state.units.pop(),r=>r.state.unitRecoveryDecisions.push({id:'third',status:'kept'}),r=>r.state.unitRecoveryAttachments.push({decisionId:'new'})]){
    const copy=fixture();changed(copy);assert.throws(()=>select(copy));
  }
  assert.throws(()=>selectCompositionRecoveryMode({run,manualRecoveryOnly:'true'}),e=>e.code==='invalid_composition_recovery_mode');
});
test('return to automatic recovery is deliberate and retains prior manual decisions',()=>{
  const run=fixture();run.state=select(run);run.state.unitRecoveryAttachments.push({decisionId:'new'});
  const state=select(run,false);
  assert.equal(state.manualRecoveryMode.mode,'automatic');
  assert.equal(state.manualRecoveryDecisions.length,2);
  assert.equal(state.manualRecoveryDecisions[0].mode,'manual_only');
  assert.throws(()=>select(fixture(),false),e=>e.code==='composition_recovery_selection_required');
});
test('explicit section recovery clears active arrangement review while retaining its immutable history',()=>{
  const run=fixture();run.state.reviewCurrentMode={decisionId:'review-current'};
  run.state.reviewCurrentDecisions=[{decisionId:'review-current',sourceCompositionSha256:'a'.repeat(64)}];
  const before=stableJson(run.state.reviewCurrentDecisions),state=select(run);
  assert.equal(state.reviewCurrentMode,undefined);
  assert.equal(stableJson(state.reviewCurrentDecisions),before);
  assert.deepEqual(run.state.reviewCurrentMode,{decisionId:'review-current'});
});
