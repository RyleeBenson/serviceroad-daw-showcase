import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source = readFileSync(new URL('../src/lib/workspace/commit-result-evidence.ts', import.meta.url), 'utf8');
const { commitResultEvidence, observedCommitStatus } = Function(stripTypeScriptTypes(source).replaceAll('export ', '') + ';return {commitResultEvidence, observedCommitStatus}')();
const panel = readFileSync(new URL('../src/lib/workspace/CommitPanel.svelte', import.meta.url), 'utf8');
function fixture() {
  const abc = 'X:1\nK:C\nC4|]';
  const options = { abc, semantic_max_tokens:4800 };
  return { commit:{manifest:{abcFragments:[], compositionProjection:{mode:'complete_score_experimental',includedInRendererRequest:true},rendererRequest:{submitted_abc_sha256:'a'.repeat(64),submitted_request_sha256:'b'.repeat(64),request:{options}}}},result:{generation:{id:'GEN-ID',effectiveReceipt:{model:'yue2-q4',client_generation_id:'gen-id',submitted_request_sha256:'b'.repeat(64),submitted_abc_sha256:'a'.repeat(64),server_parsed_values:{parsed_abc:abc,semantic_max_tokens:4800},effective_yue2_settings:{parsed_abc:abc,semantic_max_tokens:4800}}},takes:[{id:'take1',audio:{durationMs:191998.66666667}}]}};
}
test('full-score request is not falsely labeled no ABC when no linked fragments exist',()=>{
  const f=fixture(), before=structuredClone(f), e=commitResultEvidence(f);
  assert.equal(e.submitted,true);assert.equal(e.fullScore,true);assert.equal(e.receiptMatches,true);
  assert.match(e.abcLabel,/Complete score ABC submitted.*receipt hash and text match/);
  assert.deepEqual(f,before);
});
test('hash/text/identity mismatches never become verified receipt claims',()=>{
  for(const mutate of [f=>f.result.generation.effectiveReceipt.submitted_abc_sha256='c'.repeat(64),f=>f.result.generation.effectiveReceipt.effective_yue2_settings.parsed_abc='different',f=>f.result.generation.effectiveReceipt.client_generation_id='other',f=>f.result.generation.effectiveReceipt.submitted_request_sha256='d'.repeat(64)]){
    const f=fixture();mutate(f);const e=commitResultEvidence(f);assert.equal(e.receiptMatches,false);assert.equal(e.receiptMismatch,true);assert.match(e.abcLabel,/mismatch or incomplete/);
  }
});
test('absent and historical metadata stays explicitly unverified',()=>{
  assert.equal(commitResultEvidence(null).abcLabel,'ABC submission not recorded');
  assert.match(commitResultEvidence({commit:{manifest:{abcFragments:[{}]}}}).abcLabel,/Linked ABC recorded.*unavailable/);
  assert.equal(commitResultEvidence({commit:{manifest:{rendererRequest:{request:{options:{cot:'off'}}}}}}).abcLabel,'No ABC submitted');
  const f=fixture();f.result.generation.effectiveReceipt=null;assert.match(commitResultEvidence(f).abcLabel,/verification unavailable/);
});
test('per-take limit comparison uses immutable effective settings and measured duration',()=>{
  const f=fixture();f.settings={semantic_max_tokens:9999};f.plan={durationSeconds:20};
  f.result.takes.push({id:'short',audio:{durationMs:100000}},{id:'missing',audio:{durationMs:null}});
  const e=commitResultEvidence(f);assert.equal(e.durations[0].nearLimit,true);assert.equal(e.durations[0].allowanceSeconds,192);
  assert.equal(e.durations[1].nearLimit,false);assert.equal(e.durations[2].nearLimit,false);
  assert.equal('semanticTruncated' in e,false);assert.equal('musicalCompletion' in e,false);
});
test('invalid, foreign or inconsistent receipts suppress duration inference',()=>{
  for(const mutate of [f=>f.result.generation.effectiveReceipt.model='other',f=>f.result.generation.effectiveReceipt.client_generation_id='foreign',f=>f.result.generation.effectiveReceipt.effective_yue2_settings.semantic_max_tokens=2048,f=>f.result.generation.effectiveReceipt.effective_yue2_settings.semantic_max_tokens='4800']){
    const f=fixture();mutate(f);assert.equal(commitResultEvidence(f).durations[0].nearLimit,false);
  }
});
test('matching active status updates only its own list row, including UUID casing',()=>{
  const active={commit:{id:'ABC'},generation:{status:'running'}};
  assert.equal(observedCommitStatus({id:'abc',status:'starting_renderer'},active),'running');
  assert.equal(observedCommitStatus({id:'other',status:'queued'},active),'queued');
  assert.equal(observedCommitStatus({},{}),'unknown');
  assert.match(panel,/observedCommitStatus\(item, activeStatus\)/);
  assert.match(panel,/resultInputEvidence.abcLabel/);
  assert.match(panel,/not a reported truncation flag/);
});
