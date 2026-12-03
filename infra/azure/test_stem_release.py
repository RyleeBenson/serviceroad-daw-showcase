import copy
import importlib.util
from pathlib import Path
import unittest
from stem_release import configuration, wire, SIX_RUNTIME_PATH, REMOTE_RUNTIME


class StemReleaseTests(unittest.TestCase):
    def test_update_activates_both_existing_containers_without_changing_commands_or_resources(self):
        template = {'containers': [{'name': 'control-api', 'command': ['node', 'src/api.mjs'], 'resources': {'cpu': 1}}, {'name': 'control-worker', 'command': ['node', 'src/worker.mjs'], 'resources': {'cpu': 2}}]}
        old = copy.deepcopy(template)
        wire(template, configuration({'DEPLOY_MODE': 'update'}))
        for current, prior in zip(template['containers'], old['containers']):
            self.assertEqual(current['command'], prior['command'])
            self.assertEqual(current['resources'], prior['resources'])
            self.assertEqual({entry['name']: entry['value'] for entry in current['env']}, {'CONTROL_STEM_SIX_ENABLED': 'true', 'CONTROL_STEM_SIX_RUNTIME_PATH': SIX_RUNTIME_PATH, 'CONTROL_STEM_REMOTE_JSON': REMOTE_RUNTIME})

    def test_bootstrap_and_explicit_rollback_disable_without_changing_runtime_path(self):
        self.assertEqual(configuration({'DEPLOY_MODE': 'bootstrap'}), {'CONTROL_STEM_SIX_ENABLED': 'false', 'CONTROL_STEM_SIX_RUNTIME_PATH': SIX_RUNTIME_PATH})
        # The local six-stem rollback switch leaves the separate T4 job configured.
        self.assertEqual(configuration({'CONTROL_STEM_SIX_ENABLED': 'false'}), {'CONTROL_STEM_SIX_ENABLED': 'false', 'CONTROL_STEM_SIX_RUNTIME_PATH': SIX_RUNTIME_PATH, 'CONTROL_STEM_REMOTE_JSON': REMOTE_RUNTIME})

    def test_remote_runtime_pins_the_stems_job_and_image(self):
        import json
        remote = json.loads(REMOTE_RUNTIME)
        self.assertTrue(remote['jobResourceId'].endswith('/providers/Microsoft.App/jobs/sr-stems-t4'))
        self.assertTrue(remote['container']['image'].endswith('@' + remote['imageDigest']))
        for env in ({'CONTROL_STEM_SIX_ENABLED': 'yes'}, {'DEPLOY_MODE': 'bootstrap', 'CONTROL_STEM_SIX_ENABLED': 'true'}):
            with self.assertRaises(ValueError):
                configuration(env)

    def test_duplicate_or_wrong_container_pair_fails_closed(self):
        for template in ({'containers': [{'name': 'control-api'}]}, {'containers': [{'name': 'control-api'}, {'name': 'control-worker', 'env': [{'name': 'CONTROL_STEM_SIX_ENABLED', 'value': 'false'}]}]}):
            with self.assertRaises(ValueError):
                wire(template, configuration({}))

    def test_actual_renderer_calls_activation_before_returning_manifest(self):
        # Execute the actual render() with pure release-validator substitutes.
        # No Azure/service/network operation is performed.
        path = Path(__file__).with_name('render-control-app.py')
        spec = importlib.util.spec_from_file_location('render_control_stem_test', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        target = module.deployment_values()
        import json
        template = json.loads(path.with_name('control-api-containerapp.yaml').read_text())
        import re
        placeholders = set(re.findall(r'\$\{([A-Z_][A-Z0-9_]*)\}', json.dumps(template)))
        env = {key: 'synthetic-fixture' for key in placeholders}
        env.update(target)
        env.update({'DEPLOY_MODE': 'update', 'CONTROL_AZURE_CLIENT_ID': '11111111-1111-4111-8111-111111111111', 'CONTROL_CPU_COST_APPROVED': 'true', 'CONTROL_CPU_BOOTSTRAP_GATES_VERIFIED': 'true',
                    'CONTROL_PROVIDER_DISPATCH_ENABLED': 'false', 'CONTROL_COMPOSER_DISPATCH_ENABLED': 'false', 'CONTROL_PERFORMANCE_DISPATCH_ENABLED': 'false',
                    'CONTROL_IMAGE': target['CONTROL_REGISTRY_SERVER'] + '/' + target['CONTROL_IMAGE_REPOSITORY'] + '@sha256:' + 'a' * 64,
                    'CONTROL_AZURE_IDENTITY_RESOURCE_ID': target['CONTROL_AZURE_IDENTITY_RESOURCE_ID']})
        for name in ('arrangement_configuration', 'transcription_configuration', 'waveform_configuration', 'continuation_configuration', 'listener_configuration', 'renderer_job_configuration', 'aggregate_budget_configuration', 'source_development_configuration'):
            setattr(module, name, lambda env: {})
        for name in ('wire_transcription', 'wire_waveform', 'wire_continuation', 'wire_listener', 'wire_renderer_job', 'wire_aggregate_budget', 'wire_source_development', 'verify_source_development', 'verify_arrangement', 'verify_continuation', 'verify_template_execution', 'verify_execution_configuration'):
            setattr(module, name, lambda *args: None)
        for setting in (None, 'false'):
            if setting is not None:
                env['CONTROL_STEM_SIX_ENABLED'] = setting
            result = module.render(env)
            self.assertEqual(len(result['properties']['template']['containers']), 2)
            for container in result['properties']['template']['containers']:
                values = {entry['name']: entry.get('value') for entry in container['env']}
                self.assertEqual(values['CONTROL_STEM_SIX_ENABLED'], setting or 'true')
                self.assertEqual(values['CONTROL_STEM_SIX_RUNTIME_PATH'], SIX_RUNTIME_PATH)


if __name__ == '__main__':
    unittest.main()
