import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = p => readFileSync(root + p, 'utf8');
const target = JSON.parse(read('infra/azure/target.v1.json'));
const py = (path, args = [], env = {}) => spawnSync('python3', [root + path, ...args], {encoding: 'utf8', env: {...process.env, ...env}});
const valuesResult = py('infra/azure/target_config.py');
assert.equal(valuesResult.status, 0, valuesResult.stderr);
const values = JSON.parse(valuesResult.stdout);
const bootstrapResult = py('infra/azure/bootstrap/render_bootstrap.py');
assert.equal(bootstrapResult.status, 0, bootstrapResult.stderr);
const bootstrap = JSON.parse(bootstrapResult.stdout);
const nested = bootstrap.resources.find(r => r.type === 'Microsoft.Resources/deployments');
const resources = nested.properties.template.resources;
const resource = type => resources.find(r => r.type === type);

test('single CPU target is isolated and preserves the recovered data and renderer targets', () => {
  assert.equal(target.schemaVersion, 1);
  assert.equal(target.resourceGroup, '<resource-group>');
  assert.equal(target.environmentName, '<container-env>');
  assert.notEqual(target.registryName, '<registry>');
  assert.equal(new Set(Object.values(target.identities)).size, 3);
  assert.match(values.CONTROL_AZURE_IDENTITY_RESOURCE_ID, /\/<resource-group>\/.*\/id-serviceroad-daw-runtime-wus3$/);
  assert.equal(values.CONTROL_SQL_SERVER, 'srserviceroadcontrol260924.database.windows.net');
  assert.equal(values.CONTROL_STORAGE_ACCOUNT, '<storage-account>');
  assert.equal(values.CONTROL_RENDERER_IMAGE_DIGEST, 'sha256:898699c2d96c23a4120915174b81bdc25b4abcda4077151aa6a08f001406fa65');
  assert.equal(target.unverified.allocatedNatPublicIp, null);
  assert.equal(target.unverified.githubOidcSubject, null);
  assert.equal(target.unverified.runtimeGrantsAndConnectivity, true);
});

test('bootstrap declares only new isolated infrastructure with no grants, workload or existing-resource mutation', () => {
  assert.equal(bootstrap.resources.length, 2);
  assert.equal(bootstrap.resources[0].type, 'Microsoft.Resources/resourceGroups');
  assert.equal(bootstrap.resources[0].name, target.resourceGroup);
  assert.equal(nested.resourceGroup, target.resourceGroup);
  assert.equal(nested.subscriptionId, target.subscriptionId);
  assert.equal(nested.properties.mode, 'Incremental');
  assert.equal(nested.properties.expressionEvaluationOptions.scope, 'Inner');
  assert.equal(resources.length, 8);
  assert.deepEqual(resources.map(r => r.type).sort(), [
    'Microsoft.Network/publicIPAddresses', 'Microsoft.Network/natGateways', 'Microsoft.Network/virtualNetworks',
    'Microsoft.App/managedEnvironments', 'Microsoft.ContainerRegistry/registries',
    ...Array(3).fill('Microsoft.ManagedIdentity/userAssignedIdentities')
  ].sort());
  for (const r of resources) assert.equal(r.location, target.location);
  assert.doesNotMatch(bootstrapResult.stdout, /Microsoft\.Authorization|federatedIdentityCredentials|Microsoft\.Sql\/|Microsoft\.Storage\/|Microsoft\.CognitiveServices\/|Microsoft\.App\/containerApps|deploymentScripts|<registry>|<resource-group>|id-serviceroad-music-pull/);
  for (const source of ['infra/azure/bootstrap/render_bootstrap.py', 'infra/azure/target_config.py']) {
    assert.doesNotMatch(read(source), /subprocess|urllib|requests\.|az deployment|az login/);
  }
});

test('new workload-profiles environment has only Consumption and the dedicated NAT-backed SQL-endpoint subnet', () => {
  const network = resource('Microsoft.Network/virtualNetworks');
  const subnet = network.properties.subnets[0];
  assert.equal(network.properties.subnets.length, 1);
  assert.equal(subnet.properties.addressPrefix, target.network.subnetAddressPrefix);
  assert.equal(subnet.properties.delegations[0].properties.serviceName, 'Microsoft.App/environments');
  assert.deepEqual(subnet.properties.serviceEndpoints, [{service: 'Microsoft.Sql', locations: ['westus3']}]);
  assert.ok(subnet.properties.natGateway.id.endsWith('/' + target.network.natGatewayName));
  const nat = resource('Microsoft.Network/natGateways');
  assert.equal(nat.sku.name, 'Standard');
  assert.equal(nat.properties.publicIpAddresses.length, 1);
  const ip = resource('Microsoft.Network/publicIPAddresses');
  assert.equal(ip.sku.name, 'Standard');
  assert.equal(ip.properties.publicIPAllocationMethod, 'Static');
  assert.equal(ip.properties.publicIPAddressVersion, 'IPv4');
  assert.equal(ip.properties.ipAddress, undefined);
  const environment = resource('Microsoft.App/managedEnvironments');
  assert.deepEqual(environment.properties.workloadProfiles, [{name:'Consumption', workloadProfileType:'Consumption'}]);
  assert.equal(environment.properties.vnetConfiguration.internal, false);
  assert.equal(environment.properties.infrastructureResourceGroup, target.managedInfrastructureResourceGroup);
  assert.equal(environment.properties.ingressConfiguration, undefined);
  assert.equal(environment.properties.appLogsConfiguration.destination, 'azure-monitor');
});

test('CPU registry is Basic RBAC-only with admin and anonymous access disabled', () => {
  const registry = resource('Microsoft.ContainerRegistry/registries');
  assert.equal(registry.name, target.registryName);
  assert.equal(registry.sku.name, 'Basic');
  assert.equal(registry.properties.roleAssignmentMode, 'LegacyRegistryPermissions');
  assert.equal(registry.properties.adminUserEnabled, false);
  assert.equal(registry.properties.anonymousPullEnabled, false);
  assert.equal(registry.properties.policies.azureADAuthenticationAsArmPolicy.status, 'enabled');
});

test('all release operations consume the same target without legacy CPU bindings', () => {
  for (const path of ['.github/workflows/deploy-azure.yml','infra/azure/control-api-containerapp.yaml','infra/azure/assert-control-absent.py','infra/azure/read-control-replicas.py']) {
    assert.doesNotMatch(read(path), /<resource-group>|<container-env>|<registry>\.azurecr\.io|id-serviceroad-music-pull/);
  }
  const workflow = read('.github/workflows/deploy-azure.yml');
  assert.match(workflow, /target_config\.py --github-env/);
  assert.match(workflow, /runtime\['clientId'\].*CONTROL_AZURE_CLIENT_ID/);
  assert.match(workflow, /deploy\['clientId'\].*APPROVED_DEPLOY_CLIENT_ID/);
  assert.doesNotMatch(workflow, /az (deployment|network|role|sql|group create)|federated-credential|az acr build/);
  for (const line of workflow.split('\n').filter(l => l.includes('az containerapp '))) {
    assert.ok(line.includes('"$CONTROL_APP_NAME"'), line);
    assert.ok(line.includes('"$CONTROL_RESOURCE_GROUP"'), line);
    assert.ok(line.includes('"$CONTROL_SUBSCRIPTION_ID"'), line);
  }
});

test('grant proposal gives no runtime SQL delete/DDL and no Blob receipt delete or release network/GPU authority', () => {
  const plan = JSON.parse(read('infra/azure/permission-plan.v1.json'));
  assert.equal(plan.status, 'proposal-only-no-grants-applied');
  assert.equal(plan.oidc.subject, null);
  assert.equal(plan.oidc.configured, false);
  for (const actions of Object.values(plan.sql.objectPermissions)) {
    assert.ok(actions.every(a => ['SELECT','INSERT','UPDATE'].includes(a)));
  }
  assert.equal(plan.sql.objectPermissions['dbo.SchemaMigrations'], undefined);
  const blobDelete = plan.grants.find(g => g.dataActions.includes('Microsoft.Storage/storageAccounts/blobServices/containers/blobs/delete'));
  assert.match(blobDelete.condition, /StringLike 'assets\/\*'/);
  for (const grant of plan.grants.filter(g => g.principal === 'deploy')) {
    assert.doesNotMatch(grant.scope, /<resource-group>|<resource-group>|<registry>/);
    assert.ok(grant.actions.every(action => !/Network|roleAssignments|federated|managedEnvironments\/write/.test(action)));
    assert.deepEqual(grant.dataActions, []);
  }
});


test('bootstrap scope guard blocks every resource in wrong subscription or tenant', () => {
  const condition = bootstrap.variables.approvedScope;
  assert.equal(condition, `[and(equals(subscription().subscriptionId, '${target.subscriptionId}'), equals(subscription().tenantId, '${target.tenantId}'))]`);
  assert.ok(bootstrap.resources.every(r => r.condition === "[variables('approvedScope')]"));
  assert.match(bootstrap.outputs.scopeGuard.value, /BLOCKED_WRONG_SUBSCRIPTION_OR_TENANT_NO_RESOURCES_CREATED/);
  // Offline truth-table for the exact reviewed ARM expression; no ARM invocation.
  const accepted = (subscription, tenant) => subscription === target.subscriptionId && tenant === target.tenantId;
  const other = '00000000-0000-0000-0000-000000000000';
  for (const [subscription, tenant] of [[other,target.tenantId],[target.subscriptionId,other],[other,other]]) {
    assert.deepEqual(bootstrap.resources.filter(() => accepted(subscription, tenant)), []);
  }
  assert.equal(bootstrap.resources.filter(() => accepted(target.subscriptionId,target.tenantId)).length, 2);
});

test('ARM PATCH builder rejects wrong resource/environment or unexpected secrets without secret reads', () => {
  const script = `import sys, copy, importlib.util
sys.path.insert(0, ${JSON.stringify(root + 'infra/azure')})
from target_config import deployment_values
spec=importlib.util.spec_from_file_location('patch', ${JSON.stringify(root + 'infra/azure/render-control-update.py')})
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
t=deployment_values()
app_id=f"/subscriptions/{t['CONTROL_SUBSCRIPTION_ID']}/resourceGroups/{t['CONTROL_RESOURCE_GROUP']}/providers/Microsoft.App/containerApps/{t['CONTROL_APP_NAME']}"
current={'id':app_id,'properties':{'environmentId':t['CONTROL_ENVIRONMENT_RESOURCE_ID'],'configuration':{},'template':{'containers':[]}}}
desired={'name':t['CONTROL_APP_NAME'],'identity':{'type':'UserAssigned'},'properties':{'managedEnvironmentId':t['CONTROL_ENVIRONMENT_RESOURCE_ID'],'template':{'test':'preserved'},'configuration':{}}}
result=m.render(current,desired)
assert 'managedEnvironmentId' not in result['properties']
assert result['properties']['template']==desired['properties']['template']
assert result['identity']==desired['identity']
assert 'managedEnvironmentId' in desired['properties']
for mutation in ['resource','environment','secrets']:
 bad=copy.deepcopy(current)
 if mutation=='resource':bad['id']=app_id.replace(t['CONTROL_RESOURCE_GROUP'],'<resource-group>')
 if mutation=='environment':bad['properties']['environmentId']+='-wrong'
 if mutation=='secrets':bad['properties']['configuration']['secrets']=[{'name':'unexpected'}]
 try:m.render(bad,desired)
 except ValueError:pass
 else:raise AssertionError(mutation)
print('PATCH_GUARDS_PASS')`;
  const result = spawnSync('python3', ['-c', script], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PATCH_GUARDS_PASS/);
  const workflow = read('.github/workflows/deploy-azure.yml');
  assert.match(workflow, /az rest --method put --url "\$APP_URL"/);
  assert.match(workflow, /az rest --method patch --url "\$APP_URL"/);
  assert.doesNotMatch(workflow, /az containerapp (create|update)|list-secrets|provider register/);
});

test('retained executable configuration fails closed before PATCH and in app/revision qualification', () => {
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', root + 'infra/azure', '-p', 'test_execution_boundary.py', '-v'], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 19 tests/);
});
