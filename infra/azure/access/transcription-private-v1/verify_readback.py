#!/usr/bin/env python3
"""Verify exact IAM request/readback parity offline; not inherited effective access."""
import argparse
import json
from render import ACRPULL

ACRPULL_GLOBAL = '/providers/Microsoft.Authorization/roleDefinitions/7f951dda-4ed3-4680-a7ca-43fe172d538d'


def verify(manifest, definitions, assignments):
    assert manifest['workerIdentity'] is not None, 'Unresolved worker identity'
    assert len(definitions) == 4 and len(assignments) == 6, 'Incomplete or duplicate readback set'
    actual_defs = {x['id'].casefold(): x['properties'] for x in definitions}
    actual_assign = {x['id'].casefold(): x['properties'] for x in assignments}
    assert len(actual_defs) == 4 and len(actual_assign) == 6, 'Duplicate readback ID'
    assert set(actual_defs) == {x['id'].casefold() for x in manifest['roleDefinitions']}, 'Role ID set differs'
    assert set(actual_assign) == {x['id'].casefold() for x in manifest['roleAssignments']}, 'Assignment ID set differs'
    for expected in manifest['roleDefinitions']:
        actual = actual_defs[expected['id'].casefold()]
        for k, v in expected['request']['properties'].items():
            assert actual.get(k) == v, 'Definition mismatch: ' + expected['key'] + '/' + k
    for expected in manifest['roleAssignments']:
        actual = actual_assign[expected['id'].casefold()]
        for k, v in expected['request']['properties'].items():
            # Azure can return this built-in role without its subscription prefix.
            # Keep the exception pinned to the reviewed role and assignment only.
            if (expected['key'] == 'worker-registry-pull' and k == 'roleDefinitionId'
                    and v == ACRPULL and actual.get(k) == ACRPULL_GLOBAL):
                continue
            assert actual.get(k) == v, 'Assignment mismatch: ' + expected['key'] + '/' + k
        assert actual.get('scope', '').casefold() == expected['scope'].casefold(), 'Assignment scope differs'
        if 'condition' not in expected['request']['properties']:
            assert actual.get('condition') in (None, ''), 'Unexpected condition'
            assert actual.get('conditionVersion') in (None, ''), 'Unexpected condition version'
        assert actual.get('delegatedManagedIdentityResourceId') in (None, ''), 'Unexpected delegated identity'
    return True


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('manifest', 'definitions', 'assignments'):
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args()
    verify(*(json.load(open(getattr(args, k))) for k in ('manifest', 'definitions', 'assignments')))
    print('Exact 4 custom definitions and 6 assignments match. Inherited/effective access and runtime qualification remain separate.')
