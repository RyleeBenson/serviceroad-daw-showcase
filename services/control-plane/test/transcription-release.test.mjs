import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../../',import.meta.url));
test('private transcription release guards pass offline negative and synthetic-readback tests',()=>{
 const result=spawnSync('python3',['-B','-m','unittest','discover','-s',root+'infra/azure','-p','test_transcription_release.py','-v'],{encoding:'utf8',timeout:30000});
 assert.equal(result.status,0,result.stdout+result.stderr);
 const count=/\bRan ([1-9]\d*) tests\b/.exec(result.stderr);
 assert.ok(count&&Number(count[1])>=32,'Expected the full release guard suite, including execution-readback normalization tests.');
 for(const name of ['test_reviewed_arm_empty_defaults_are_semantic_not_raw_equality','test_normalization_rejects_unknown_or_nonempty_defaults','test_python_and_node_normalization_agree','test_explicit_unprovisioned_target_never_enables_or_retargets','test_committed_target_matches_its_actual_configuration_state','test_committed_target_check_accepts_configured_fixture_without_live_gates','test_execution_only_extension_preserves_raw_submitted_and_normalized_hashes','test_execution_image_type_never_relaxes_submitted_or_saved_template_validation','test_execution_image_type_exact_value_and_location_only','test_cpu_numeric_equivalence_without_boolean_string_or_fractional_rounding','test_python_and_node_execution_normalization_and_binding_agree']) assert.match(result.stderr,new RegExp(name+' \\(.*\\) \\.\\.\\. ok'));
 assert.match(result.stderr,/\nOK\s*$/);
});
test('release reads transcription admission before promotion and rereads immediately before mutation without activation or granting access',()=>{
 const workflow=readFileSync(root+'.github/workflows/deploy-azure.yml','utf8');
 const promote=workflow.indexOf('python3 scripts/release/promote_cpu.py');
 const apply=workflow.indexOf('      - name: Apply reviewed');
 assert.ok(promote>=0&&apply>promote,'retained-image promotion must precede the guarded application step');
 assert.ok(workflow.indexOf('read-transcription-release-state.py')<promote);
 assert.ok(workflow.indexOf('read-transcription-release-state.py',apply)<workflow.indexOf('az rest --method put',apply));
 assert.ok(workflow.indexOf('verify-control-update.py',apply)<workflow.indexOf('az rest --method patch',apply));
 assert.match(workflow,/CONTROL_TRANSCRIPTION_DISPATCH_ENABLED: \$\{\{ vars.CONTROL_TRANSCRIPTION_DISPATCH_ENABLED \|\| 'false' \}\}/);
 assert.doesNotMatch(workflow,/az role assignment|generate-sas|list-keys|job start|job stop/);
 const target=JSON.parse(readFileSync(root+'infra/azure/transcription-target.v1.json','utf8'));
 assert.equal(target.schemaVersion,1);
 assert.ok(Object.hasOwn(target,'configuration'));
 if(target.configuration===null) assert.equal(target.status,'unprovisioned-unqualified');
 else {
  assert.equal(typeof target.configuration,'object');
  assert.ok(!Array.isArray(target.configuration));
  assert.ok(Object.values(target.configuration).every(value=>typeof value==='string'));
  assert.ok(!Object.hasOwn(target.configuration,'CONTROL_TRANSCRIPTION_DISPATCH_ENABLED'));
  assert.ok(!Object.hasOwn(target.configuration,'CONTROL_TRANSCRIPTION_GATES_VERIFIED'));
 }
 const collector=readFileSync(root+'infra/azure/read-transcription-release-state.py','utf8');
 assert.doesNotMatch(collector,/['"]--method['"], ['"](?:post|put|patch|delete)['"]/);
 assert.match(collector,/--auth-mode.*login/);
});
