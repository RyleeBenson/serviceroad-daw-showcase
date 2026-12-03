#!/usr/bin/env python3
"""Fail closed before updating an app with potentially enabled old workers."""
import json
import sys
from transcription_release import verify_state, container_values
from execution_boundary import verify_template_execution, verify_execution_configuration


def verify(app, revisions, replicas, transcription_state, wanted=None):
    verify_state(transcription_state, app, revisions, wanted)
    props = app['properties']
    verify_template_execution(props['template'])
    verify_execution_configuration(props['configuration'])
    if props.get('provisioningState') != 'Succeeded':
        raise ValueError('Existing CPU app is not in a terminal provisioning state.')
    # In-flight GPU work is the real hazard. verify_state above already requires
    # both shared GPU admissions to be free and every GPU execution terminal, so a
    # revision with features enabled may be replaced. In-container work (composer,
    # listener, sampled parts, arrangement) is durable and recovers after a restart.
    if props.get('runningStatus') == 'Stopped':
        if any(row['name'] not in replicas or replicas[row['name']] for row in revisions):
            raise ValueError('Stopped app still has unverified or remaining revision replicas.')
        return
    if props.get('runningStatus') != 'Running':
        raise ValueError('Existing CPU app is transitioning or has unknown running state.')
    active = [row for row in revisions if row.get('properties', {}).get('active') is True]
    if not active:
        raise ValueError('No active CPU revision could be qualified before update.')
    for revision in revisions:
        if revision['name'] not in replicas:
            raise ValueError('Every existing revision needs a replica readback.')
        if revision.get('properties', {}).get('active') is not True and not replicas[revision['name']]:
            continue
        verify_template_execution(revision['properties']['template'])
        containers = revision['properties']['template']['containers']
        if len(containers) != len({c['name'] for c in containers}) or len(containers) not in (2, 3) or {c['name'] for c in containers} not in ({'control-api', 'control-worker'}, {'control-api', 'control-worker', 'sampled-worker'}):
            raise ValueError('Unexpected existing CPU containers require operator review.')
        for container in containers:
            expected_commands = {'control-api': ['node','src/api.mjs'], 'control-worker': ['node','src/worker.mjs'], 'sampled-worker': ['node','src/performance-worker.mjs']}
            if container.get('command') != expected_commands[container['name']] or container.get('args') not in (None, []):
                raise ValueError('An existing executable or argument list differs from the reviewed CPU paths.')


if __name__ == '__main__':
    try:
        if len(sys.argv) != 6:
            raise ValueError('Expected existing app, revisions, replica map, fresh transcription state and desired manifest paths.')
        verify(*[json.load(open(path)) for path in sys.argv[1:]])
        print('Existing CPU revisions pass the pre-update dispatch guard.')
    except (ValueError, KeyError, TypeError) as error:
        sys.exit(str(error))
