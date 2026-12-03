#!/usr/bin/env python3
"""One reviewed CPU target. Pure local configuration; never authenticates or calls Azure."""
import ipaddress
import json
from pathlib import Path
import re
import sys


def load_target():
    target = json.loads(Path(__file__).with_name('target.v1.json').read_text())
    if target['schemaVersion'] != 1:
        raise ValueError('Unsupported CPU target version.')
    for key in ('subscriptionId', 'tenantId'):
        if not re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', target[key]):
            raise ValueError(f'Invalid {key}.')
    for key in ('resourceGroup', 'managedInfrastructureResourceGroup', 'environmentName', 'appName'):
        if not re.fullmatch(r'[a-z][a-z0-9-]{2,62}', target[key]):
            raise ValueError(f'Invalid target {key}.')
    if not re.fullmatch(r'[a-z][a-z0-9]{4,49}', target['registryName']):
        raise ValueError('Invalid ACR name; syntax does not establish availability.')
    if target['registryName'] == '<registry>':
        raise ValueError('CPU releases cannot target the existing GPU registry.')
    if target['resourceGroup'] in ('<resource-group>', target['preserved']['resourceGroup']):
        raise ValueError('CPU infrastructure requires its own resource group.')
    identities = list(target['identities'].values())
    if len(identities) != 3 or len(set(identities)) != 3 or any(not re.fullmatch(r'id-serviceroad-daw-[a-z0-9-]+', name) for name in identities):
        raise ValueError('Three distinct CPU-only identities are required.')
    network = target['network']
    vnet = ipaddress.ip_network(network['vnetAddressPrefix'])
    subnet = ipaddress.ip_network(network['subnetAddressPrefix'])
    reserved = ['169.254.0.0/16', '172.30.0.0/16', '172.31.0.0/16', '192.0.2.0/24', '100.100.0.0/16']
    if vnet.version != 4 or not subnet.subnet_of(vnet) or subnet.prefixlen > 27 or any(vnet.overlaps(ipaddress.ip_network(cidr)) for cidr in reserved):
        raise ValueError('Invalid workload-profiles network range; live overlap remains a separate check.')
    return target


def resource_id(target, resource_type, name, group=None):
    return f"/subscriptions/{target['subscriptionId']}/resourceGroups/{group or target['resourceGroup']}/providers/{resource_type}/{name}"


def deployment_values(target=None):
    t = target or load_target()
    p = t['preserved']
    return {
        'CONTROL_SUBSCRIPTION_ID': t['subscriptionId'],
        'CONTROL_LOCATION': t['location'],
        'CONTROL_RESOURCE_GROUP': t['resourceGroup'],
        'CONTROL_APP_NAME': t['appName'],
        'CONTROL_ENVIRONMENT_RESOURCE_ID': resource_id(t, 'Microsoft.App/managedEnvironments', t['environmentName']),
        'CONTROL_REGISTRY_NAME': t['registryName'],
        'CONTROL_REGISTRY_SERVER': t['registryName'] + '.azurecr.io',
        'CONTROL_IMAGE_REPOSITORY': t['imageRepository'],
        'CONTROL_PULL_IDENTITY_RESOURCE_ID': resource_id(t, 'Microsoft.ManagedIdentity/userAssignedIdentities', t['identities']['pull']),
        'CONTROL_AZURE_IDENTITY_RESOURCE_ID': resource_id(t, 'Microsoft.ManagedIdentity/userAssignedIdentities', t['identities']['runtime']),
        'CONTROL_DEPLOY_IDENTITY_RESOURCE_ID': resource_id(t, 'Microsoft.ManagedIdentity/userAssignedIdentities', t['identities']['deploy']),
        'CONTROL_SQL_SERVER': p['sqlServer'] + '.database.windows.net',
        'CONTROL_SQL_DATABASE': p['sqlDatabase'],
        'CONTROL_STORAGE_ACCOUNT': p['storageAccount'],
        'CONTROL_STORAGE_CONTAINER': p['storageContainer'],
        'CONTROL_RENDERER_URL': p['rendererUrl'],
        'CONTROL_RENDERER_MODEL_ID': p['rendererModelId'],
        'CONTROL_RENDERER_REVISION': p['rendererRevision'],
        'CONTROL_RENDERER_IMAGE_DIGEST': p['rendererImageDigest'],
        'CONTROL_COPRODUCER_ENDPOINT': p['foundryEndpoint'],
        'CONTROL_COPRODUCER_DEPLOYMENT': p['foundryDeployment'],
        'CONTROL_COPRODUCER_DEPLOYMENT_RESOURCE_ID': resource_id(t, 'Microsoft.CognitiveServices/accounts', p['foundryAccount'], p['resourceGroup']) + '/deployments/' + p['foundryDeployment'],
    }


if __name__ == '__main__':
    values = deployment_values()
    if sys.argv[1:] == ['--github-env']:
        # Exact validated values only. No caller-provided shell or multiline input.
        print('\n'.join(f'{name}={value}' for name, value in values.items()))
    elif not sys.argv[1:]:
        print(json.dumps(values, indent=2))
    else:
        sys.exit('Usage: target_config.py [--github-env]')
