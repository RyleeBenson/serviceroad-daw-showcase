#!/usr/bin/env python3
"""Offline nonsecret ACR readback gate before any proprietary CPU image push."""
import json
import sys
from target_config import deployment_values


def verify(registry):
    target = deployment_values()
    expected_id = f"/subscriptions/{target['CONTROL_SUBSCRIPTION_ID']}/resourceGroups/{target['CONTROL_RESOURCE_GROUP']}/providers/Microsoft.ContainerRegistry/registries/{target['CONTROL_REGISTRY_NAME']}"
    props = registry.get('properties', {})
    checks = [
        registry.get('id', '').casefold() == expected_id.casefold(),
        registry.get('location', '').casefold() == target['CONTROL_LOCATION'],
        registry.get('sku', {}).get('name') == 'Basic',
        props.get('provisioningState') == 'Succeeded',
        props.get('loginServer') == target['CONTROL_REGISTRY_SERVER'],
        props.get('adminUserEnabled') is False,
        props.get('anonymousPullEnabled') is False,
        props.get('roleAssignmentMode') == 'LegacyRegistryPermissions',
        props.get('publicNetworkAccess') == 'Enabled',
        props.get('policies', {}).get('azureADAuthenticationAsArmPolicy', {}).get('status') == 'enabled',
    ]
    if not all(checks):
        raise ValueError('CPU registry target/SKU/readiness/authentication policy is missing or differs. No image may be pushed; inspect the current API readback without enabling admin credentials or broadening grants.')


if __name__ == '__main__':
    try:
        if len(sys.argv) != 2:
            raise ValueError('Expected registry ARM JSON readback path.')
        verify(json.load(open(sys.argv[1])))
        print('Exact CPU registry and explicit private-image authentication policies qualified.')
    except (ValueError, KeyError, TypeError) as error:
        sys.exit(str(error))
