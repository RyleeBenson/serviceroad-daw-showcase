#!/usr/bin/env python3
"""Offline release qualification from explicit ARM readbacks; never calls Azure."""
import json
from decimal import Decimal
import re
import sys
from execution_boundary import verify_template_execution, verify_execution_configuration
from arrangement_release import verify as verify_arrangement
from continuation_release import verify as verify_continuation
from aggregate_stage_budget_release import verify as verify_aggregate_budget
from renderer_job_release import verify as verify_renderer_job
from source_development_release import verify as verify_source_development


def require(condition, message):
    if not condition:
        raise ValueError(message)


def identity_keys(identity):
    require(identity.get('type') == 'UserAssigned', 'Only the approved user-assigned identities may be attached.')
    raw = list(identity.get('userAssignedIdentities', {}))
    keys = {value.casefold() for value in raw}
    require(len(raw) == len(keys) == 2, 'Two distinct user-assigned identities are required.')
    return keys


def identity_settings(configuration):
    raw = configuration.get('identitySettings', [])
    values = {entry['identity'].casefold(): entry['lifecycle'] for entry in raw}
    require(len(raw) == len(values) == 2, 'Identity lifecycle settings must be complete and duplicate-free.')
    return values


def numeric_cpu(value):
    require(type(value) in (int, float), 'CPU must be an explicit numeric resource amount.')
    amount = Decimal(str(value))
    require(amount.is_finite() and amount > 0, 'CPU resource amount is invalid.')
    return amount


def memory_quantity(value):
    # Normalize decimal spelling only, never round or guess a different unit.
    require(isinstance(value, str), 'Memory must be an explicit resource quantity.')
    match = re.fullmatch(r'([0-9]+(?:\.[0-9]+)?)([A-Za-z]+)', value)
    require(match is not None, 'Memory resource quantity is invalid.')
    amount = Decimal(match[1])
    require(amount > 0, 'Memory resource quantity must be positive.')
    return amount, match[2]


def without_nulls(value):
    # ARM/CLI may serialize absent optional fields as null. Other values survive.
    if isinstance(value, dict):
        return {key: without_nulls(item) for key, item in value.items() if item is not None}
    if isinstance(value, list):
        return [without_nulls(item) for item in value]
    return value


def probe_settings(raw):
    if raw is None:
        raw = []
    require(isinstance(raw, list), 'Container probes must be a list.')
    values = {}
    # Only defaults explicitly documented for ContainerAppProbe in API 2025-07-01.
    # https://learn.microsoft.com/en-us/rest/api/resource-manager/containerapps/container-apps/get?view=rest-resource-manager-containerapps-2025-07-01#containerappprobe
    defaults = {'failureThreshold': 3, 'periodSeconds': 10, 'successThreshold': 1, 'timeoutSeconds': 1}
    for entry in raw:
        require(isinstance(entry, dict), 'Container probe must be an object.')
        value = without_nulls(entry)
        kind = value.get('type')
        require(kind in ('Startup', 'Liveness', 'Readiness') and kind not in values, 'Unexpected or duplicate container probe type.')
        for key, default in defaults.items():
            value.setdefault(key, default)
        for key in (*defaults, 'initialDelaySeconds', 'terminationGracePeriodSeconds'):
            if key in value:
                require(type(value[key]) is int, f'Probe {key} must be an integer.')
        # Blank and absent TCP host both mean the container's own address.
        if isinstance(value.get('tcpSocket'), dict) and value['tcpSocket'].get('host') == '':
            del value['tcpSocket']['host']
        values[kind] = value
    return values


def registry_settings(raw):
    if raw is None:
        raw = []
    require(isinstance(raw, list), 'Registry configuration must be a list.')
    values = {}
    for entry in raw:
        require(isinstance(entry, dict), 'Registry configuration must be an object.')
        value = without_nulls(entry)
        server = value.get('server')
        identity = value.get('identity')
        require(isinstance(server, str) and bool(server), 'Registry server is required.')
        require(isinstance(identity, str) and bool(identity), 'Registry pull identity is required.')
        value['server'] = server.casefold()
        value['identity'] = identity.casefold()
        for key in ('username', 'passwordSecretRef'):
            if value.get(key) == '':
                del value[key]
        require(value['server'] not in values, 'Duplicate registry server configuration.')
        values[value['server']] = value
    return values


def verify_containers(actual, expected):
    verify_source_development({'containers': actual})
    verify_source_development({'containers': expected})
    verify_renderer_job({'containers': actual})
    verify_renderer_job({'containers': expected})
    verify_aggregate_budget({'containers': actual})
    verify_aggregate_budget({'containers': expected})
    verify_continuation({'containers': actual})
    verify_continuation({'containers': expected})
    verify_arrangement({'containers': actual})
    verify_arrangement({'containers': expected})
    names = {container['name'] for container in expected}
    require(names == {'control-api', 'control-worker'} and len(actual) == len(expected) == len(names), 'Expected only reviewed CPU execution containers.')
    for container in expected:
        values = {entry['name']: entry.get('value') for entry in container.get('env', [])}
        performance = values.get('CONTROL_PERFORMANCE_DISPATCH_ENABLED', 'false')
        require(performance in ('true', 'false'), 'Invalid source performance dispatch setting.')
        require(values.get('CONTROL_PERFORMANCE_WORKER_MODE', 'disabled') == ('supervised_single_flight_v1' if performance == 'true' else 'disabled'), 'Source performance must use the bounded existing-worker mode.')
        require(numeric_cpu(container['resources']['cpu']) == 1 and memory_quantity(container['resources']['memory']) == memory_quantity('2Gi'), 'Source performers cannot expand the existing per-container resource allocation.')
    wanted = {container['name']: container for container in expected}
    require({container['name'] for container in actual} == set(wanted), 'Unexpected container names.')
    for container in actual:
        target = wanted[container['name']]
        for key in ('image', 'command'):
            require(container.get(key) == target.get(key), f'Container {key} does not match the qualified release.')
        require(container.get('args', []) == target.get('args', []), 'Unexpected container arguments.')
        resources = container.get('resources')
        require(isinstance(resources, dict), 'Container resource readback is required.')
        wanted_resources = target['resources']
        require(numeric_cpu(resources.get('cpu')) == numeric_cpu(wanted_resources['cpu']), 'Container CPU differs from the reviewed manifest.')
        require(memory_quantity(resources.get('memory')) == memory_quantity(wanted_resources['memory']), 'Container memory differs from the reviewed manifest.')
        require(probe_settings(container.get('probes')) == probe_settings(target.get('probes')), 'Container probes differ from the reviewed manifest.')
        pairs = container.get('env', [])
        values = {entry['name']: entry.get('value') for entry in pairs}
        wanted_values = {entry['name']: entry.get('value') for entry in target['env']}
        require(len(values) == len(pairs), 'Duplicate environment variable names.')
        require(values == wanted_values, 'Container configuration does not match the reviewed manifest.')


def verify_revision_running(revision, target_template, observed):
    state = revision.get('runningState')
    require(state in ('Running', 'RunningAtMaxScale'), 'Active revision is not running.')
    scale = revision['template'].get('scale', {})
    wanted_scale = target_template['scale']
    for key in ('minReplicas', 'maxReplicas'):
        require(type(scale.get(key)) is int and type(wanted_scale.get(key)) is int
                and scale[key] == wanted_scale[key], f'Active revision scale {key} differs.')
    minimum, maximum = scale['minReplicas'], scale['maxReplicas']
    require(0 <= minimum <= maximum and maximum > 0, 'Active revision scale bounds are invalid.')
    require(isinstance(observed, list) and bool(observed), 'The ready CPU revision has no observed replicas.')
    count = revision.get('replicas')
    require(type(count) is int and max(1, minimum) <= count <= maximum and count == len(observed),
            'Active revision replica count does not match the observed replicas and reviewed scale.')
    # ARM reports RunningAtMaxScale for a healthy revision at its replica limit.
    # https://learn.microsoft.com/en-us/azure/container-apps/revisions#running-status
    if state == 'RunningAtMaxScale':
        require(count == maximum, 'Running-at-max revision has not reached the reviewed replica maximum.')
    names = set()
    expected_containers = {container['name'] for container in target_template['containers']}
    for replica in observed:
        require(isinstance(replica, dict), 'Replica readback must be an object.')
        name = replica.get('name')
        require(isinstance(name, str) and bool(name) and name not in names, 'Replica names must be explicit and distinct.')
        names.add(name)
        props = replica.get('properties')
        require(isinstance(props, dict) and props.get('runningState') == 'Running', 'Observed replica is not running.')
        containers = props.get('containers')
        require(isinstance(containers, list) and len(containers) == len(expected_containers)
                and all(isinstance(container, dict) for container in containers), 'Replica container readback is incomplete.')
        require({container.get('name') for container in containers} == expected_containers, 'Unexpected or duplicate replica containers.')
        for container in containers:
            require(container.get('ready') is True and container.get('started') is True
                    and container.get('runningState') == 'Running', 'Replica container is not running, started and ready.')


def verify(app, revisions, wanted, replicas):
    require(identity_keys(app['identity']) == identity_keys(wanted['identity']), 'Unexpected attached identity.')
    props = app['properties']
    target = wanted['properties']
    for state in (props, target):
        verify_template_execution(state['template'])
        verify_execution_configuration(state['configuration'])
    require(identity_settings(props['configuration']) == identity_settings(target['configuration']), 'Identity availability differs from the reviewed manifest.')
    require(registry_settings(props['configuration'].get('registries')) == registry_settings(target['configuration'].get('registries')), 'Registry pull configuration differs from the reviewed manifest.')
    for key in ('managedEnvironmentId', 'workloadProfileName'):
        require(props.get(key, '').casefold() == target[key].casefold(), f'Unexpected {key}.')
    require(props.get('provisioningState') == 'Succeeded', 'CPU app provisioning is not succeeded.')
    require(props.get('runningStatus') == 'Running', 'CPU app is not running.')
    require(props['configuration'].get('activeRevisionsMode') == 'Single', 'Expected single-revision mode.')
    for key in ('external', 'targetPort', 'allowInsecure'):
        require(props['configuration']['ingress'].get(key) == target['configuration']['ingress'][key], f'Ingress {key} differs.')
    for key in ('minReplicas', 'maxReplicas'):
        require(type(props['template']['scale'].get(key)) is int
                and props['template']['scale'][key] == target['template']['scale'][key], f'Scale {key} differs.')
    verify_containers(props['template']['containers'], target['template']['containers'])
    latest = props.get('latestRevisionName')
    require(bool(latest) and latest == props.get('latestReadyRevisionName'), 'Latest revision is not the ready revision.')
    active = [row for row in revisions if row.get('properties', {}).get('active') is True]
    require(len(active) == 1 and active[0].get('name') == latest, 'An old or unexpected revision remains active.')
    for row in revisions:
        require(row['name'] in replicas, 'Every revision needs a replica readback.')
        if row['name'] != latest:
            require(not replicas[row['name']], 'An old revision still has replicas; release is not qualified.')
    require(bool(replicas[latest]), 'The ready CPU revision has no observed replicas.')
    revision = active[0]['properties']
    verify_template_execution(revision['template'])
    require(revision.get('provisioningState') == 'Provisioned', 'Active revision is not provisioned.')
    require(revision.get('healthState') == 'Healthy', 'Active revision is not healthy.')
    verify_revision_running(revision, target['template'], replicas[latest])
    verify_containers(revision['template']['containers'], target['template']['containers'])
    return latest


if __name__ == '__main__':
    try:
        if len(sys.argv) != 5:
            raise ValueError('Expected app readback, revision list, reviewed manifest, and replica map paths.')
        values = [json.load(open(path)) for path in sys.argv[1:]]
        print('Qualified CPU revision: ' + verify(*values))
    except (ValueError, KeyError, TypeError) as error:
        sys.exit(str(error))
