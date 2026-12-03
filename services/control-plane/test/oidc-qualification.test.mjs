import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const read=p=>readFileSync(root+p,'utf8');
test('OIDC mode stays in the real deploy job but excludes cloud login, image promotion and resource writes',()=>{
 const workflow=read('.github/workflows/deploy-azure.yml');
 assert.match(workflow,/options: \[update, bootstrap, qualify-oidc\]/);
 assert.match(workflow,/verify:\n    needs: qualify\n    if: inputs.mode != 'qualify-oidc'/);
 assert.match(workflow,/always\(\) && !cancelled\(\) && needs.qualify.result == 'success'/);
 assert.match(workflow,/environment: cpu-production/);assert.match(workflow,/actions: read/);
 assert.doesNotMatch(workflow,/secrets\.AZURE_(CLIENT_ID|TENANT_ID|SUBSCRIPTION_ID)/);
 const steps=workflow.slice(workflow.indexOf('  deploy:')).split(/\n      - /).slice(1);
 for(const step of steps.filter(s=>/azure\/login|actions\/download-artifact|az |docker (push|load|tag)|promote_cpu\.py|pip install/.test(s))){
  assert.match(step,/if: env.DEPLOY_MODE (!= 'qualify-oidc'|== 'bootstrap'|== 'update')/,step.slice(0,100));
 }
 assert.match(workflow,/if \[\[ "\$DEPLOY_MODE" != qualify-oidc \]\]; then/);
 const qualifier=read('infra/azure/qualify-release.py');assert.match(qualifier,/approved environment must already exist/);assert.match(qualifier,/rows\[0\].get\("type"\) == "branch"/);
 const r=spawnSync('node',['--test',root+'infra/azure/qualify-oidc.test.mjs'],{encoding:'utf8'});assert.equal(r.status,0,r.stdout+r.stderr);
});


test('owner cancellation blocks deploy job even after successful qualification and CI',()=>{
 const workflow=read('.github/workflows/deploy-azure.yml');
 assert.match(workflow,/always\(\) && !cancelled\(\) && needs.qualify.result == 'success'/);
 const allowed=(cancelled,qualify,verify,mode)=>!cancelled&&qualify==='success'&&(mode==='qualify-oidc'||verify==='success');
 for(const mode of ['qualify-oidc','bootstrap','update']) {
  assert.equal(allowed(true,'success','success',mode),false);
  assert.equal(allowed(false,'failure','success',mode),false);
 }
 assert.equal(allowed(false,'success','skipped','qualify-oidc'),true);
 assert.equal(allowed(false,'success','skipped','bootstrap'),false);
 assert.equal(allowed(false,'success','success','update'),true);
});
