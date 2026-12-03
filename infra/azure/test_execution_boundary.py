"""Offline negative regression tests for retained ARM Merge Patch execution paths."""
import copy
import importlib.util
from pathlib import Path
import unittest
from datetime import datetime, timezone
from target_config import deployment_values

ROOT = Path(__file__).parent


def module(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), ROOT / (name + '.py'))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


app_renderer = module('render-control-app')
patch_renderer = module('render-control-update')
readback = module('verify-control-app')
update_guard = module('verify-control-update')
TARGET = deployment_values()
ENV = {
    'CONTROL_CPU_COST_APPROVED': 'true', 'CONTROL_CPU_BOOTSTRAP_GATES_VERIFIED': 'true',
    'CONTROL_PUBLIC_ORIGIN': 'https://unit.example.test', 'CONTROL_ACCESS_ISSUER': 'https://unit.cloudflareaccess.com',
    'CONTROL_ACCESS_AUDIENCE': 'unit', 'CONTROL_ACCESS_ALLOWED_EMAILS': 'owner@example.test',
    'CONTROL_AZURE_CLIENT_ID': '11111111-1111-1111-1111-111111111111',
    'CONTROL_IMAGE': TARGET['CONTROL_REGISTRY_SERVER'] + '/' + TARGET['CONTROL_IMAGE_REPOSITORY'] + '@sha256:' + 'a' * 64,
}

def clear_transcription_state():
    return {'schemaVersion': 1, 'observedAt': datetime.now(timezone.utc).isoformat(),
            'storageAccount': TARGET['CONTROL_STORAGE_ACCOUNT'], 'storageContainer': TARGET['CONTROL_STORAGE_CONTAINER'],
            'admission': {'state': 'absent', 'readVerified': True}, 'jobs': {}}


INIT = {'name': 'unreviewed-init', 'image': 'unreviewed.example/image:mutable', 'command': ['sh', '-c', 'exit 0']}


def fixture():
    wanted = app_renderer.render(ENV)
    app = copy.deepcopy(wanted)
    app['id'] = f"/subscriptions/{TARGET['CONTROL_SUBSCRIPTION_ID']}/resourceGroups/{TARGET['CONTROL_RESOURCE_GROUP']}/providers/Microsoft.App/containerApps/{TARGET['CONTROL_APP_NAME']}"
    name = TARGET['CONTROL_APP_NAME'] + '--unit'
    app['properties'].update(provisioningState='Succeeded', runningStatus='Running', latestRevisionName=name, latestReadyRevisionName=name)
    revisions = [{'name': name, 'properties': {'active': True, 'provisioningState': 'Provisioned', 'healthState': 'Healthy', 'runningState': 'Running', 'replicas': 1, 'template': copy.deepcopy(wanted['properties']['template'])}}]
    replicas = {name: [{'name': 'unit-replica', 'properties': {
        'runningState': 'Running', 'containers': [
            {'name': container['name'], 'ready': True, 'started': True, 'runningState': 'Running', 'restartCount': 0}
            for container in wanted['properties']['template']['containers']
        ]}}]}
    return app, revisions, wanted, replicas


def merge_patch(target, patch):
    """RFC 7396 local simulation, not an Azure operation."""
    if not isinstance(patch, dict):
        return copy.deepcopy(patch)
    result = copy.deepcopy(target) if isinstance(target, dict) else {}
    for key, value in patch.items():
        if value is None:
            result.pop(key, None)
        else:
            result[key] = merge_patch(result.get(key), value)
    return result


class ExecutionBoundaryTests(unittest.TestCase):
    def test_producer_model_version_pin_is_exact_optional_and_checked_in_readback(self):
        pin = 'fixture-2026-10-07'
        wanted = app_renderer.render(dict(ENV, CONTROL_COPRODUCER_MODEL_VERSION=pin))
        for container in wanted['properties']['template']['containers']:
            values = {entry['name']: entry['value'] for entry in container['env']}
            self.assertEqual(values['CONTROL_COPRODUCER_MODEL_VERSION'], pin)
            self.assertEqual(values['CONTROL_COMPOSER_DISPATCH_ENABLED'], 'false')
        blank = app_renderer.render(ENV)
        self.assertTrue(all(next(entry for entry in c['env'] if entry['name'] == 'CONTROL_COPRODUCER_MODEL_VERSION')['value'] == ''
                            for c in blank['properties']['template']['containers']))
        for invalid in ('https://model.invalid/version', 'wrong version', 'x' * 97, ' ' + pin, pin + ' ', ' '):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                app_renderer.render(dict(ENV, CONTROL_COPRODUCER_MODEL_VERSION=invalid))
        containers = wanted['properties']['template']['containers']
        readback.verify_containers(copy.deepcopy(containers), containers)
        for index in (0, 1):
            altered = copy.deepcopy(containers)
            next(entry for entry in altered[index]['env'] if entry['name'] == 'CONTROL_COPRODUCER_MODEL_VERSION')['value'] = 'other-version'
            with self.assertRaisesRegex(ValueError, 'configuration'):
                readback.verify_containers(altered, containers)

    def test_reviewed_base_passes_all_three_paths(self):
        app, revisions, wanted, replicas = fixture()
        self.assertTrue(readback.verify(app, revisions, wanted, replicas))
        update_guard.verify(app, revisions, replicas, clear_transcription_state())
        patch_renderer.render(app, wanted)

    def test_composer_only_manifest_requires_separate_gates(self):
        env = dict(ENV, CONTROL_COMPOSER_DISPATCH_ENABLED='true', DEPLOY_MODE='update')
        with self.assertRaises(ValueError): app_renderer.render(env)
        env['CONTROL_COMPOSER_GATES_VERIFIED'] = 'true'
        manifest = app_renderer.render(env)
        for container in manifest['properties']['template']['containers']:
            values = {item['name']: item.get('value') for item in container['env']}
            self.assertEqual(values['CONTROL_COMPOSER_DISPATCH_ENABLED'], 'true')
            self.assertEqual(values['CONTROL_PROVIDER_DISPATCH_ENABLED'], 'false')
        env['DEPLOY_MODE'] = 'bootstrap'
        with self.assertRaises(ValueError): app_renderer.render(env)
        env['DEPLOY_MODE'] = 'update'
        for invalid in ('', 'TRUE', '1'):
            env['CONTROL_COMPOSER_DISPATCH_ENABLED'] = invalid
            with self.assertRaises(ValueError): app_renderer.render(env)

    def test_existing_composer_enabled_revision_can_be_replaced(self):
        app, revisions, wanted, replicas = fixture()
        for container in revisions[0]['properties']['template']['containers']:
            next(item for item in container['env'] if item['name'] == 'CONTROL_COMPOSER_DISPATCH_ENABLED')['value'] = 'true'
        update_guard.verify(app, revisions, replicas, clear_transcription_state())

    def test_exact_init_merge_patch_reproduction_now_fails_closed(self):
        app, revisions, wanted, replicas = fixture()
        app['properties']['template']['initContainers'] = [INIT]
        with self.assertRaisesRegex(ValueError, 'initContainers'):
            patch_renderer.render(app, wanted)
        retained = merge_patch(app, wanted)
        self.assertEqual(retained['properties']['template']['initContainers'], [INIT])
        revisions[0]['properties']['template'] = copy.deepcopy(retained['properties']['template'])
        with self.assertRaisesRegex(ValueError, 'initContainers'):
            readback.verify(retained, revisions, wanted, replicas)
        with self.assertRaisesRegex(ValueError, 'initContainers'):
            update_guard.verify(retained, revisions, replicas, clear_transcription_state())

    def test_nonempty_or_malformed_collections_block_each_readback_and_patch(self):
        for field, value in [('initContainers', [INIT]), ('initContainers', {}), ('initContainers', False),
                             ('volumes', [{'name': 'unreviewed', 'storageType': 'AzureFile'}]),
                             ('serviceBinds', [{'name': 'unreviewed', 'serviceId': '/unreviewed'}])]:
            for location in ('app', 'revision', 'wanted'):
                with self.subTest(field=field, location=location):
                    app, revisions, wanted, replicas = fixture()
                    template = {'app': app['properties']['template'], 'revision': revisions[0]['properties']['template'], 'wanted': wanted['properties']['template']}[location]
                    template[field] = copy.deepcopy(value)
                    with self.assertRaises(ValueError):
                        readback.verify(app, revisions, wanted, replicas)
                    if location != 'revision':
                        with self.assertRaises(ValueError):
                            patch_renderer.render(app, wanted)
                    if location != 'wanted':
                        with self.assertRaises(ValueError):
                            update_guard.verify(app, revisions, replicas, clear_transcription_state())

    def test_volume_mount_and_secretref_rejected_on_both_containers_everywhere(self):
        for index in (0, 1):
            for field in ('volumeMounts', 'secretRef'):
                for location in ('app', 'revision', 'wanted'):
                    with self.subTest(index=index, field=field, location=location):
                        app, revisions, wanted, replicas = fixture()
                        template = {'app': app['properties']['template'], 'revision': revisions[0]['properties']['template'], 'wanted': wanted['properties']['template']}[location]
                        container = template['containers'][index]
                        if field == 'volumeMounts':
                            container[field] = [{'volumeName': 'unreviewed', 'mountPath': '/app'}]
                        else:
                            container['env'][0]['secretRef'] = 'unreviewed'
                        with self.assertRaises(ValueError):
                            readback.verify(app, revisions, wanted, replicas)
                        if location != 'revision':
                            with self.assertRaises(ValueError):
                                patch_renderer.render(app, wanted)

    def test_retained_configuration_features_are_not_inferred_safe(self):
        cases = [('dapr', {'enabled': True}), ('dapr', {}), ('dapr', {'enabled': 'false'}),
                 ('runtime', {'java': {}}), ('runtime', {'java': {'enableMetrics': True}}),
                 ('service', {'type': 'redis'}), ('service', {}), ('secrets', [{'name': 'unexpected'}])]
        for field, value in cases:
            for location in ('app', 'wanted'):
                with self.subTest(field=field, location=location, value=value):
                    app, revisions, wanted, replicas = fixture()
                    state = app if location == 'app' else wanted
                    state['properties']['configuration'][field] = copy.deepcopy(value)
                    with self.assertRaises(ValueError):
                        patch_renderer.render(app, wanted)
                    with self.assertRaises(ValueError):
                        readback.verify(app, revisions, wanted, replicas)

    def test_only_empty_collections_and_explicitly_disabled_dapr_are_equivalent(self):
        for empty in (None, []):
            app, revisions, wanted, replicas = fixture()
            for template in (app['properties']['template'], revisions[0]['properties']['template']):
                for field in ('initContainers', 'volumes', 'serviceBinds'):
                    template[field] = copy.deepcopy(empty)
                for container in template['containers']:
                    container['volumeMounts'] = copy.deepcopy(empty)
            app['properties']['configuration'].update(dapr={'enabled': False}, runtime={'java': None}, service=None, secrets=copy.deepcopy(empty))
            self.assertTrue(readback.verify(app, revisions, wanted, replicas))
            patch_renderer.render(app, wanted)

    def test_inactive_replicated_revision_execution_still_blocks_update(self):
        app, revisions, wanted, replicas = fixture()
        old = copy.deepcopy(revisions[0])
        old['name'] = TARGET['CONTROL_APP_NAME'] + '--old'
        old['properties']['active'] = False
        old['properties']['template']['initContainers'] = [INIT]
        revisions.append(old)
        replicas[old['name']] = [{'name': 'remaining-replica'}]
        with self.assertRaisesRegex(ValueError, 'initContainers'):
            update_guard.verify(app, revisions, replicas, clear_transcription_state())
        with self.assertRaises(ValueError):
            readback.verify(app, revisions, wanted, replicas)


class RevisionRunningStateTests(unittest.TestCase):
    def state(self, running_state='RunningAtMaxScale', maximum=1, count=1):
        app, revisions, wanted, replicas = fixture()
        for template in (app['properties']['template'], revisions[0]['properties']['template'], wanted['properties']['template']):
            template['scale']['maxReplicas'] = maximum
        revisions[0]['properties'].update(runningState=running_state, replicas=count)
        name = revisions[0]['name']
        replicas[name] = [dict(copy.deepcopy(replicas[name][0]), name=f'unit-replica-{index}') for index in range(count)]
        return app, revisions, wanted, replicas

    def test_healthy_running_and_running_at_max_are_qualified(self):
        for state, maximum, count in [('Running', 1, 1), ('Running', 3, 2), ('RunningAtMaxScale', 1, 1), ('RunningAtMaxScale', 3, 3)]:
            with self.subTest(state=state, maximum=maximum, count=count):
                self.assertTrue(readback.verify(*self.state(state, maximum, count)))

    def test_at_max_requires_reported_and_observed_counts_at_reviewed_max(self):
        for maximum, count in [(2, 1), (1, 2), (1, 0)]:
            with self.subTest(maximum=maximum, count=count):
                with self.assertRaises(ValueError):
                    readback.verify(*self.state(maximum=maximum, count=count))
        for value in [None, True, '1', 1.0, 0, -1, 2]:
            with self.subTest(reported=value):
                app, revisions, wanted, replicas = self.state()
                revisions[0]['properties']['replicas'] = value
                with self.assertRaises(ValueError):
                    readback.verify(app, revisions, wanted, replicas)

    def test_scale_bounds_must_be_explicit_integers_and_match_every_readback(self):
        for location in ('app', 'revision', 'wanted'):
            for field in ('minReplicas', 'maxReplicas'):
                for value in [None, True, '1', 1.0, -1, 2]:
                    with self.subTest(location=location, field=field, value=value):
                        app, revisions, wanted, replicas = self.state()
                        template = {'app': app['properties']['template'], 'revision': revisions[0]['properties']['template'], 'wanted': wanted['properties']['template']}[location]
                        template['scale'][field] = value
                        with self.assertRaises(ValueError):
                            readback.verify(app, revisions, wanted, replicas)
        with self.assertRaises(ValueError):
            readback.verify(*self.state(maximum=0, count=0))

    def test_nonhealthy_revision_states_are_never_qualified(self):
        for state in ['Degraded', 'Failed', 'Unknown', 'Processing', 'Stopped', 'Activating', 'Running (at max)', 'running', '', None]:
            with self.subTest(state=state):
                with self.assertRaises(ValueError):
                    readback.verify(*self.state(state))
        for field, value in [('healthState', 'Unhealthy'), ('provisioningState', 'Provisioning')]:
            app, revisions, wanted, replicas = self.state()
            revisions[0]['properties'][field] = value
            with self.assertRaises(ValueError):
                readback.verify(app, revisions, wanted, replicas)

    def test_every_replica_and_both_containers_must_be_running_started_and_ready(self):
        for state in ('Running', 'RunningAtMaxScale'):
            for replica_index in (0, 1):
                for container_index in (0, 1):
                    for field, values in [('ready', [False, None, 'true', 1]), ('started', [False, None, 'true', 1]), ('runningState', ['Terminated', 'Waiting', 'Unknown', None])]:
                        for value in values:
                            with self.subTest(state=state, replica=replica_index, container=container_index, field=field, value=value):
                                app, revisions, wanted, replicas = self.state(state, 2, 2)
                                replicas[revisions[0]['name']][replica_index]['properties']['containers'][container_index][field] = value
                                with self.assertRaises(ValueError):
                                    readback.verify(app, revisions, wanted, replicas)
            for value in ['NotRunning', 'Unknown', None]:
                app, revisions, wanted, replicas = self.state(state)
                replicas[revisions[0]['name']][0]['properties']['runningState'] = value
                with self.assertRaises(ValueError):
                    readback.verify(app, revisions, wanted, replicas)

    def test_missing_duplicate_or_unexpected_replica_evidence_fails_closed(self):
        for case in ('no-replicas', 'not-list', 'duplicate-name', 'missing-name', 'missing-properties', 'missing-container', 'duplicate-container', 'extra-container'):
            with self.subTest(case=case):
                app, revisions, wanted, replicas = self.state(maximum=2, count=2)
                name = revisions[0]['name']
                observed = replicas[name]
                containers = observed[0]['properties']['containers']
                if case == 'no-replicas': replicas[name] = []
                elif case == 'not-list': replicas[name] = {'name': 'unit-replica'}
                elif case == 'duplicate-name': observed[1]['name'] = observed[0]['name']
                elif case == 'missing-name': observed[0].pop('name')
                elif case == 'missing-properties': observed[0].pop('properties')
                elif case == 'missing-container': containers.pop()
                elif case == 'duplicate-container': containers[1] = copy.deepcopy(containers[0])
                elif case == 'extra-container': containers.append(dict(containers[0], name='unreviewed'))
                with self.assertRaises(ValueError):
                    readback.verify(app, revisions, wanted, replicas)

    def test_running_at_max_does_not_bypass_existing_release_gates(self):
        mutations = [
            lambda a, r, w, p: a['properties'].update(latestReadyRevisionName='old'),
            lambda a, r, w, p: r[0]['properties']['template']['containers'][0].update(image='wrong'),
            lambda a, r, w, p: a['identity'].update(type='SystemAssigned'),
            lambda a, r, w, p: r[0]['properties']['template'].update(initContainers=[INIT]),
            lambda a, r, w, p: r[0]['properties']['template']['containers'][0]['env'][0].update(value='wrong'),
        ]
        for mutate in mutations:
            data = self.state()
            mutate(*data)
            with self.assertRaises(ValueError):
                readback.verify(*data)
        app, revisions, wanted, replicas = self.state()
        old = copy.deepcopy(revisions[0])
        old['name'] += '-old'
        old['properties']['active'] = False
        revisions.append(old)
        replicas[old['name']] = [{'name': 'old-replica'}]
        with self.assertRaises(ValueError):
            readback.verify(app, revisions, wanted, replicas)


    def test_active_execution_commands_cannot_hide_behind_disabled_flags(self):
        for mutation in ('command','args'):
            app,revisions,wanted,replicas=fixture()
            container=revisions[0]['properties']['template']['containers'][1]
            if mutation=='command':container['command']=['node','unreviewed-worker.mjs']
            else:container['args']=['--run-something-else']
            with self.assertRaises(ValueError):update_guard.verify(app,revisions,replicas,clear_transcription_state())

    def test_active_sampled_dispatch_can_be_replaced(self):
        app,revisions,wanted,replicas=fixture()
        for container in revisions[0]['properties']['template']['containers']:
            next(e for e in container['env'] if e['name']=='CONTROL_PERFORMANCE_DISPATCH_ENABLED')['value']='true'
        update_guard.verify(app,revisions,replicas,clear_transcription_state())



if __name__ == '__main__':
    unittest.main()
