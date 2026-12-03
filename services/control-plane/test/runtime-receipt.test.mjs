import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../../../',import.meta.url));
test('qualified CPU runtime artifact is noncredential, exact-run and emitted only after ARM qualification',()=>{
 const result=spawnSync('python3',['-B','-m','unittest','discover','-s',root+'infra/azure','-p','test_runtime_receipt.py','-v'],{encoding:'utf8'});
 assert.equal(result.status,0,result.stdout+result.stderr);assert.match(result.stderr,/Ran 10 tests/);
 assert.match(result.stderr,/test_arrangement_enablement_receipt_is_configuration_not_runtime_readiness[^\n]+\.\.\. ok/);
 assert.match(result.stderr,/^OK$/m);
 const workflow=readFileSync(root+'.github/workflows/deploy-azure.yml','utf8');
 assert.ok(workflow.indexOf('Record the ARM-qualified CPU origin')>workflow.indexOf('CPU release is NOT qualified'));
 assert.match(workflow,/name: qualified-cpu-runtime-\$\{\{ github.run_id \}\}-\$\{\{ github.run_attempt \}\}/);
 assert.match(workflow,/path: \.release\/runtime\/cpu-runtime.json/);
 assert.match(workflow,/Record the ARM-qualified CPU origin and release provenance\n        if: env.DEPLOY_MODE != 'qualify-oidc'/);
});
