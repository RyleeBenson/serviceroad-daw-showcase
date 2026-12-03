#!/usr/bin/env python3
"""Pure PATCH payload: enforce the existing target, omit immutable environment fields."""
import json
import sys
from target_config import deployment_values
from execution_boundary import verify_template_execution, verify_execution_configuration


def render(current, desired):
    target = deployment_values()
    expected_id = f"/subscriptions/{target['CONTROL_SUBSCRIPTION_ID']}/resourceGroups/{target['CONTROL_RESOURCE_GROUP']}/providers/Microsoft.App/containerApps/{target['CONTROL_APP_NAME']}"
    if current.get('id', '').casefold() != expected_id.casefold():
        raise ValueError('Existing app must be the exact reviewed CPU resource before PATCH.')
    current_environment = current.get('properties', {}).get('environmentId') or current.get('properties', {}).get('managedEnvironmentId')
    if not isinstance(current_environment, str) or current_environment.casefold() != target['CONTROL_ENVIRONMENT_RESOURCE_ID'].casefold():
        raise ValueError('Existing CPU app environment differs from the approved isolated target.')
    for state in (current, desired):
        verify_template_execution(state['properties']['template'])
        verify_execution_configuration(state['properties']['configuration'])
    if desired.get('name') != target['CONTROL_APP_NAME']:
        raise ValueError('Desired app name differs from the approved isolated target.')
    result = json.loads(json.dumps(desired))
    result['properties'].pop('managedEnvironmentId', None)
    result['properties'].pop('environmentId', None)
    return result


if __name__ == '__main__':
    try:
        if len(sys.argv) != 3:
            raise ValueError('Expected current app and reviewed manifest paths.')
        print(json.dumps(render(*[json.load(open(p)) for p in sys.argv[1:]]), indent=2))
    except (ValueError, KeyError, TypeError) as error:
        sys.exit(str(error))
