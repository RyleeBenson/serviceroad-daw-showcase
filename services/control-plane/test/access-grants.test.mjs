import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const read=p=>readFileSync(root+p,'utf8');
const observed=JSON.parse(read('infra/azure/access/observed-inputs.2026-10-02.json'));
function render(stage){const r=spawnSync('python3',[root+'infra/azure/access/render_access.py',stage],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return stage==='sql-runtime'?r.stdout:JSON.parse(r.stdout);}
const nested=t=>t.resources.filter(r=>r.type==='Microsoft.Resources/deployments');
// Resolve the intended ARM effective scope from the RG deployment plus relative extension scope.
const assignments=t=>nested(t).flatMap(d=>d.properties.template.resources.map(r=>({...r,scope:`/subscriptions/${d.subscriptionId}/resourceGroups/${d.resourceGroup}`+(r.scope?'/providers/'+r.scope:'')})));
const roles=t=>t.resources.filter(r=>r.type==='Microsoft.Authorization/roleDefinitions');

test('IAM extension assignments run only inside explicit guarded RG deployments with relative scopes',()=>{
 for(const stage of ['cpu-iam-bootstrap','cpu-iam-steady','runtime-data-iam','provider-iam']){
  const t=render(stage);assert.equal(t.resources.filter(r=>r.type==='Microsoft.Authorization/roleAssignments').length,0);
  assert.equal(nested(t).length,1);
  const d=nested(t)[0], group=stage.startsWith('cpu-')?'<resource-group>':'<resource-group>';
  assert.equal(d.resourceGroup,group);assert.equal(d.subscriptionId,'a4211249-b721-479a-be91-2df04ba5dfe8');
  assert.equal(d.condition,"[variables('approvedScope')]");assert.equal(d.properties.mode,'Incremental');
  assert.deepEqual(d.properties.expressionEvaluationOptions,{scope:'Inner'});
  assert.equal(d.properties.template.$schema,'https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#');
  assert.ok(d.properties.template.variables.approvedScope.includes(`equals(resourceGroup().name, '${group}')`));
  assert.ok(d.properties.template.variables.approvedScope.includes('3a90e527-7993-406a-b98f-bd6afd16e869'));
  const roleIds=roles(t).map(r=>`/subscriptions/${d.subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${r.name}`);
  assert.deepEqual(new Set(d.dependsOn),new Set(roleIds));
  for(const a of d.properties.template.resources){
   assert.equal(a.type,'Microsoft.Authorization/roleAssignments');assert.equal(a.condition,"[variables('approvedScope')]");
   assert.ok(!('dependsOn' in a));
   if('scope' in a)assert.match(a.scope,/^Microsoft\.[^/]+\/[^/]+\/[^/]+/);
   else assert.equal(stage,'cpu-iam-bootstrap');
   assert.ok(!a.scope?.startsWith('/'));assert.ok(roleIds.includes(a.properties.roleDefinitionId));
  }
  const effective=assignments(t);
  assert.deepEqual(effective.map(a=>a.scope+'/providers/Microsoft.Authorization/roleAssignments/'+a.name),t.outputs.assignmentManifest.value.map(r=>r.assignmentId));
 }
});

test('CPU grants bind actual principals only to dedicated CPU resources and carry no IAM/network/GPU authority',()=>{
 assert.match(read('.github/workflows/deploy-azure.yml'), /az acr login --name "\$CONTROL_REGISTRY_NAME" --resource-group "\$CONTROL_RESOURCE_GROUP"/);
 const template=render('cpu-iam-bootstrap');
 assert.equal(assignments(template).length,7);
 for(const r of template.resources)assert.equal(r.condition,"[variables('approvedScope')]");
 for(const r of roles(template)){
  assert.deepEqual(r.properties.assignableScopes,['/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>']);
  assert.ok(r.properties.permissions[0].actions.every(a=>!/(Network|Authorization|\/delete$|listsecrets|stop\/|start\/|exec\/)/i.test(a)));
  assert.deepEqual(r.properties.permissions[0].dataActions,[]);
 }
 for(const r of assignments(template)){
  assert.match(r.scope,/\/<resource-group>(?:\/|$)/);
  assert.ok([observed.identities.pull.principalId,observed.identities.deploy.principalId].includes(r.properties.principalId));
  assert.equal(r.properties.principalType,'ServicePrincipal');
 }
 const pull=assignments(template).find(r=>r.properties.principalId===observed.identities.pull.principalId);
 assert.ok(pull.scope.endsWith('/srdawcpua4211249wus3'));
 const steady=render('cpu-iam-steady');
 assert.ok(assignments(steady).every(r=>r.scope.includes('/providers/')));
 assert.ok(assignments(steady).some(r=>r.scope.endsWith('/containerApps/ca-serviceroad-control-api')));
 assert.ok(assignments(template).some(r=>r.scope.endsWith('/<resource-group>')));
});
test('Blob deletion has a separate assets-only condition and other runtime stages remain separate',()=>{
 const data=render('runtime-data-iam');assert.equal(assignments(data).length,2);
 for(const r of assignments(data)){assert.equal(r.properties.principalId,observed.identities.runtime.principalId);assert.ok(r.scope.endsWith('/blobServices/default/containers/service-road-assets'));}
 const cleanup=assignments(data).find(r=>r.properties.condition);
 assert.equal(cleanup.properties.conditionVersion,'2.0');assert.match(cleanup.properties.condition,/StringLike 'assets\/\*'/);
 const deleteRole=roles(data).find(r=>cleanup.properties.roleDefinitionId.endsWith(r.name));
 assert.deepEqual(deleteRole.properties.permissions[0].dataActions,['Microsoft.Storage/storageAccounts/blobServices/containers/blobs/delete']);
 const provider=render('provider-iam');assert.equal(assignments(provider).length,2);
 assert.ok(roles(provider).some(r=>r.properties.permissions[0].dataActions[0]==='Microsoft.CognitiveServices/accounts/OpenAI/responses/write'));
 assert.doesNotMatch(JSON.stringify(provider),/\/responses\/delete|OpenAI\/\*/);
});
test('SQL network additions touch only an exact subnet rule or temporary single browser IPv4',()=>{
 const subnet=render('sql-network');assert.equal(subnet.resources.length,1);
 assert.equal(subnet.resources[0].type,'Microsoft.Sql/servers/virtualNetworkRules');assert.equal(subnet.resources[0].properties.ignoreMissingVnetServiceEndpoint,false);
 assert.ok(subnet.resources[0].properties.virtualNetworkSubnetId.endsWith('/subnets/snet-serviceroad-daw-cpu'));
 const temp=render('sql-admin-firewall');assert.equal(temp.resources.length,1);
 assert.equal(temp.resources[0].properties.startIpAddress,'90.96.186.111');assert.equal(temp.resources[0].properties.endIpAddress,'90.96.186.111');
 assert.doesNotMatch(JSON.stringify(temp.resources),/0\.0\.0\.0|query-editor-c31f98|muse-vm-egress|workstation-egress-20260924/);
 const cleanup=render('cleanup-requests');assert.equal(cleanup.length,2);assert.ok(cleanup.every(r=>r.method==='DELETE'&&r.preconditions.length===3));
});
test('SQL security script uses verified client SID, exact objects, drift checks and transaction rollback',()=>{
 const sql=render('sql-runtime');
 assert.match(sql,/WITH SID = 0x59658ac5794cae448f28604310c00b49, TYPE = E/);
 assert.match(sql,/DB_NAME\(\) <> N'service-road-control'/);
 assert.match(sql,/Existing principal identity mismatch/);assert.match(sql,/Unexpected existing direct permission/);
 assert.match(sql,/ROLLBACK TRANSACTION/);
 assert.match(sql,/IF @@TRANCOUNT <> 0 BEGIN RAISERROR/);
 assert.ok(sql.indexOf('IF @@TRANCOUNT')<sql.indexOf('SET XACT_ABORT ON'));
 assert.match(sql,/@serverName IS NULL OR @serverName NOT IN/);
 for(const view of ['sys.databases','sys.schemas','sys.objects','sys.database_principals']) assert.ok(sql.includes('SELECT 1 FROM '+view));
 assert.match(sql,/owner_sid=@expectedSid/);assert.match(sql,/owning_principal_id=USER_ID/);
 // Offline truth table for the SQL ownership EXISTS predicates, not a SQL execution.
 const hasOwnership=rows=>rows.some(r=>r.databaseOwner||r.schemaOwner||r.objectOwner||r.roleOwner);
 for(const field of ['databaseOwner','schemaOwner','objectOwner','roleOwner']) assert.equal(hasOwnership([{[field]:true}]),true);
 assert.equal(hasOwnership([{}]),false);
 assert.equal([...sql.matchAll(/GRANT .* ON OBJECT::dbo\./g)].length,36);
 for(const table of ['SongPlanPublications','SongRecordingCaptures']) {
  const statements=sql.split('\n').filter(line=>line.startsWith('GRANT ')&&line.includes('ON OBJECT::dbo.'+table+' '));
  assert.deepEqual(statements,['GRANT SELECT, INSERT ON OBJECT::dbo.'+table+' TO [id-serviceroad-daw-runtime-wus3];']);
 }
 for(const table of ['SongPartPerformances','SongPartPerformanceAttempts']) assert.ok(sql.includes('GRANT SELECT, INSERT, UPDATE ON OBJECT::dbo.'+table+' TO [id-serviceroad-daw-runtime-wus3];'));
 assert.doesNotMatch(sql,/GRANT (DELETE|ALTER|CONTROL|EXECUTE)|CREATE TABLE|ALTER ROLE|FROM EXTERNAL PROVIDER/);
});

test('T4 patch requires complete correct ARM baseline and federation never guesses an absent subject',()=>{
 const script=`import importlib.util, json, copy, sys
sys.path.insert(0,${JSON.stringify(root+'infra/azure')})
spec=importlib.util.spec_from_file_location('access',${JSON.stringify(root+'infra/azure/access/render_access.py')});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
t,o=m.observed_inputs()
for receipt in [{},{'signatureVerified':False},{'signatureVerified':True,'selectedClaims':{}}]:
 try:m.federation_template(receipt)
 except ValueError:pass
 else:raise AssertionError('unverified subject accepted')
# Local synthetic subject: it is never a live trust value.
claims={'iss':'https://token.actions.githubusercontent.com','aud':'api://AzureADTokenExchange','repository':'SelfMadeSE/ServiceRoadDAW','repository_owner_id':'273175456','actor_id':'273175456','environment':'cpu-production','ref':'refs/heads/main','workflow_ref':'SelfMadeSE/ServiceRoadDAW/.github/workflows/deploy-azure.yml@refs/heads/main','sub':'unit-fixture-never-deploy'}
f=m.federation_template({'signatureVerified':True,'selectedClaims':claims})
assert f['resources'][0]['properties']['subject']=='unit-fixture-never-deploy'
current={'id':o['rendererResourceId'],'properties':{'latestReadyRevisionName':t['preserved']['rendererRevision'],'latestRevisionName':t['preserved']['rendererRevision'],'template':{'containers':[{'image':'<registry>.azurecr.io/audio-cpp-yue2@'+t['preserved']['rendererImageDigest']}]},'configuration':{'ingress':{'external':True,'allowInsecure':False,'targetPort':8080,'ipSecurityRestrictions':[{'name':'owner-current-ip','description':'retain this exact metadata','action':'Allow','ipAddressRange':'170.203.218.97/32'}]}}}}
before=copy.deepcopy(current)
p=m.t4_patch(current)
r=p['properties']['configuration']['ingress']['ipSecurityRestrictions']
assert r[0]==current['properties']['configuration']['ingress']['ipSecurityRestrictions'][0]
assert r[1]['ipAddressRange']=='172.182.241.107/32'
assert current==before
assert list(p['properties'])==['configuration']
assert list(p['properties']['configuration']['ingress'])==['ipSecurityRestrictions']
for bad in [{},{'resource_id':o['rendererResourceId'],'ingress':current['properties']['configuration']['ingress']}]:
 try:m.t4_patch(bad)
 except (ValueError,KeyError):pass
 else:raise AssertionError('partial UI readback accepted')
print('ACCESS_RENDERER_GUARDS_PASS')`;
 const r=spawnSync('python3',['-c',script],{encoding:'utf8'});assert.equal(r.status,0,r.stdout+r.stderr);assert.match(r.stdout,/ACCESS_RENDERER_GUARDS_PASS/);
});


test('current-version CPU registry gate fails closed before any proprietary image push',()=>{
 const script=`import copy, importlib.util, sys
sys.path.insert(0,${JSON.stringify(root+'infra/azure')})
from target_config import deployment_values
spec=importlib.util.spec_from_file_location('registry',${JSON.stringify(root+'infra/azure/verify-cpu-registry.py')});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
t=deployment_values();r={'id':f"/subscriptions/{t['CONTROL_SUBSCRIPTION_ID']}/resourceGroups/{t['CONTROL_RESOURCE_GROUP']}/providers/Microsoft.ContainerRegistry/registries/{t['CONTROL_REGISTRY_NAME']}",'location':'westus3','sku':{'name':'Basic'},'properties':{'provisioningState':'Succeeded','loginServer':t['CONTROL_REGISTRY_SERVER'],'adminUserEnabled':False,'anonymousPullEnabled':False,'roleAssignmentMode':'LegacyRegistryPermissions','publicNetworkAccess':'Enabled','policies':{'azureADAuthenticationAsArmPolicy':{'status':'enabled'}}}}
m.verify(r)
for field in ['adminUserEnabled','anonymousPullEnabled','roleAssignmentMode','policies','loginServer','provisioningState']:
 bad=copy.deepcopy(r);bad['properties'].pop(field)
 try:m.verify(bad)
 except ValueError:pass
 else:raise AssertionError(field)
for field,value in [('adminUserEnabled',True),('anonymousPullEnabled',True),('roleAssignmentMode','AbacRepositoryPermissions'),('policies',{'azureADAuthenticationAsArmPolicy':{'status':'disabled'}})]:
 bad=copy.deepcopy(r);bad['properties'][field]=value
 try:m.verify(bad)
 except ValueError:pass
 else:raise AssertionError(field)
print('REGISTRY_GUARDS_PASS')`;
 const r=spawnSync('python3',['-c',script],{encoding:'utf8'});assert.equal(r.status,0,r.stdout+r.stderr);
 const workflow=read('.github/workflows/deploy-azure.yml');
 assert.match(workflow,/registries\/\$CONTROL_REGISTRY_NAME\?api-version=2025-11-01/);
 const gate=workflow.indexOf('verify-cpu-registry.py'),promote=workflow.indexOf('python3 scripts/release/promote_cpu.py');
 assert.ok(gate>=0&&promote>gate,'the registry policy gate must precede the trusted promotion script');
 const promotion=read('scripts/release/promote_cpu.py');
 assert.match(promotion,/command\('push', tag\)/);
 assert.doesNotMatch(workflow,/docker push/,'all pushes must go through the checked retained-image promotion path');
});
