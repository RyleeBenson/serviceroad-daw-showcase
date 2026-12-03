#!/usr/bin/env python3
"""Render isolated-resource ARM bootstrap only. No cloud calls, grants or application."""
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from target_config import load_target, resource_id

ARM_SCHEMA = 'https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#'
SUBSCRIPTION_SCHEMA = 'https://schema.management.azure.com/schemas/2018-05-01/subscriptionDeploymentTemplate.json#'


def render():
    t = load_target()
    n = t['network']
    tags = {'application': 'ServiceRoadDAW', 'component': 'isolated-cpu', 'targetVersion': t['targetId']}
    def resource(kind, version, name, **kwargs):
        return {'type': kind, 'apiVersion': version, 'name': name, 'location': t['location'], 'tags': tags, **kwargs}
    def rid(kind, name):
        return resource_id(t, kind, name)
    ip_id = rid('Microsoft.Network/publicIPAddresses', n['publicIpName'])
    nat_id = rid('Microsoft.Network/natGateways', n['natGatewayName'])
    vnet_id = rid('Microsoft.Network/virtualNetworks', n['vnetName'])
    subnet_id = vnet_id + '/subnets/' + n['subnetName']
    resources = [
        resource('Microsoft.Network/publicIPAddresses', '2024-05-01', n['publicIpName'], sku={'name': 'Standard', 'tier': 'Regional'}, properties={'publicIPAllocationMethod': 'Static', 'publicIPAddressVersion': 'IPv4', 'idleTimeoutInMinutes': 4}),
        resource('Microsoft.Network/natGateways', '2024-05-01', n['natGatewayName'], sku={'name': 'Standard'}, dependsOn=[ip_id], properties={'idleTimeoutInMinutes': 4, 'publicIpAddresses': [{'id': ip_id}]}),
        resource('Microsoft.Network/virtualNetworks', '2024-05-01', n['vnetName'], dependsOn=[nat_id], properties={
            'addressSpace': {'addressPrefixes': [n['vnetAddressPrefix']]},
            'subnets': [{'name': n['subnetName'], 'properties': {
                'addressPrefix': n['subnetAddressPrefix'], 'natGateway': {'id': nat_id},
                'delegations': [{'name': 'container-apps', 'properties': {'serviceName': 'Microsoft.App/environments'}}],
                'serviceEndpoints': [{'service': 'Microsoft.Sql', 'locations': [t['location']]}],
            }}],
        }),
        resource('Microsoft.App/managedEnvironments', '2025-07-01', t['environmentName'], dependsOn=[vnet_id], properties={
            'infrastructureResourceGroup': t['managedInfrastructureResourceGroup'],
            'vnetConfiguration': {'infrastructureSubnetId': subnet_id, 'internal': False},
            'publicNetworkAccess': 'Enabled', 'zoneRedundant': False,
            'workloadProfiles': [{'name': 'Consumption', 'workloadProfileType': 'Consumption'}],
            'appLogsConfiguration': {'destination': 'azure-monitor'},
        }),
        resource('Microsoft.ContainerRegistry/registries', '2025-11-01', t['registryName'], sku={'name': 'Basic'}, properties={
            'adminUserEnabled': False, 'publicNetworkAccess': 'Enabled', 'anonymousPullEnabled': False,
            'roleAssignmentMode': 'LegacyRegistryPermissions',
            'policies': {'azureADAuthenticationAsArmPolicy': {'status': 'enabled'}},
        }),
        *[resource('Microsoft.ManagedIdentity/userAssignedIdentities', '2023-01-31', name) for name in t['identities'].values()],
    ]
    outputs = {
        'targetId': {'type': 'string', 'value': t['targetId']},
        'environmentResourceId': {'type': 'string', 'value': rid('Microsoft.App/managedEnvironments', t['environmentName'])},
        'subnetResourceId': {'type': 'string', 'value': subnet_id},
        'registryResourceId': {'type': 'string', 'value': rid('Microsoft.ContainerRegistry/registries', t['registryName'])},
        'natPublicIp': {'type': 'string', 'value': f"[reference('{ip_id}', '2024-05-01').ipAddress]"},
    }
    for purpose, name in t['identities'].items():
        identity_id = rid('Microsoft.ManagedIdentity/userAssignedIdentities', name)
        outputs[purpose + 'IdentityResourceId'] = {'type': 'string', 'value': identity_id}
        for field in ('clientId', 'principalId'):
            outputs[purpose + field[0].upper() + field[1:]] = {'type': 'string', 'value': f"[reference('{identity_id}', '2023-01-31').{field}]"}
    nested = {'$schema': ARM_SCHEMA, 'contentVersion': '1.0.0.0', 'resources': resources, 'outputs': outputs}
    return {
        '$schema': SUBSCRIPTION_SCHEMA, 'contentVersion': '1.0.0.0',
        'variables': {'approvedScope': f"[and(equals(subscription().subscriptionId, '{t['subscriptionId']}'), equals(subscription().tenantId, '{t['tenantId']}'))]"},
        'outputs': {'scopeGuard': {'type': 'string', 'value': "[if(variables('approvedScope'), 'APPROVED_SCOPE_CHECK_RESOURCE_RESULTS', 'BLOCKED_WRONG_SUBSCRIPTION_OR_TENANT_NO_RESOURCES_CREATED')]"}},
        'metadata': {'description': 'Source-only isolated CPU infrastructure. Review and explicit owner approval required before applying. No existing resource changes, role grants, federation or CPU app.'},
        'resources': [
            resource('Microsoft.Resources/resourceGroups', '2022-09-01', t['resourceGroup'], properties={}, condition="[variables('approvedScope')]"),
            {'condition': "[variables('approvedScope')]", 'type': 'Microsoft.Resources/deployments', 'apiVersion': '2022-09-01', 'name': 'serviceroad-isolated-cpu-v1', 'subscriptionId': t['subscriptionId'], 'resourceGroup': t['resourceGroup'],
             'dependsOn': [f"[subscriptionResourceId('Microsoft.Resources/resourceGroups', '{t['resourceGroup']}')]"],
             'properties': {'mode': 'Incremental', 'expressionEvaluationOptions': {'scope': 'Inner'}, 'template': nested}},
        ],
    }


if __name__ == '__main__':
    print(json.dumps(render(), indent=2))
